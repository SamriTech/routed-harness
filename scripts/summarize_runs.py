import json, pathlib, statistics, shutil
from datetime import datetime

heldout = [l.strip() for l in pathlib.Path("HELDOUT.md").read_text().splitlines() if l.strip()]
heldout_slugs = [t.split("/", 1)[-1] for t in heldout]

REF_RATES = {
    "google/gemini-3-flash-preview": {"input": 0.50, "output": 3.00, "cacheRead": 0.125, "cacheWrite": 0.50},
    "openrouter/nvidia/nemotron-3.5-super-vl:free": {"input": 0.15, "output": 0.47, "cacheRead": 0.0375, "cacheWrite": 0.15},
}

def calc_ref_cost(model, inp, cr, cw, out):
    r = REF_RATES.get(model)
    if not r:
        r = REF_RATES["openrouter/nvidia/nemotron-3.5-super-vl:free"] if "nemotron" in str(model).lower() else REF_RATES["google/gemini-3-flash-preview"]
    return (inp * r["input"] + cr * r["cacheRead"] + cw * r["cacheWrite"] + out * r["output"]) / 1_000_000.0

traces_dir = pathlib.Path("traces")
traces_dir.mkdir(exist_ok=True)
combined_traces = []
summary = {}

for cfg in ["A", "B", "Best"]:
    cfg_dir = pathlib.Path("runs") / cfg
    if not cfg_dir.exists():
        print(f"MISSING runs/{cfg}")
        continue
    trials = []
    for slug in heldout_slugs:
        tdir = None
        for d in cfg_dir.iterdir():
            if d.is_dir() and slug[:18] in d.name:
                tdir = d
                break
        if tdir is None:
            print(f"[{cfg}] Missing trial dir for {slug}")
            continue

        res = json.loads((tdir / "result.json").read_text(encoding="utf-8")) if (tdir / "result.json").exists() else {}
        reward = None
        vr = res.get("verifier_result") or {}
        if isinstance(vr.get("rewards"), dict):
            reward = vr["rewards"].get("reward", 0.0)
        if reward is None and (tdir / "verifier" / "reward.txt").exists():
            try:
                reward = float((tdir / "verifier" / "reward.txt").read_text().strip())
            except Exception:
                reward = 0.0
        passed = (reward or 0.0) >= 1.0

        wall_s = None
        if res.get("started_at") and res.get("finished_at"):
            t0 = datetime.fromisoformat(res["started_at"].replace("Z", "+00:00"))
            t1 = datetime.fromisoformat(res["finished_at"].replace("Z", "+00:00"))
            wall_s = (t1 - t0).total_seconds()

        in_tok = cr_tok = cw_tok = out_tok = 0
        ref_cost = 0.0
        latencies = []
        switches = 0

        dec_path = tdir / "agent" / "copperline-traces" / "decisions.jsonl"
        if cfg == "Best" and dec_path.exists():
            shutil.copy2(dec_path, traces_dir / f"{slug}.jsonl")
            for line in dec_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                rec = json.loads(line)
                rec["taskOutcome"] = "passed" if passed else "failed"
                combined_traces.append(rec)
                if rec.get("switchedFrom") and rec["switchedFrom"] != rec.get("chosenModel"):
                    switches += 1
                u = rec.get("actualUsage") or {}
                in_tok += u.get("input", 0)
                cr_tok += u.get("cacheRead", 0)
                cw_tok += u.get("cacheWrite", 0)
                out_tok += u.get("output", 0)
                ref_cost += u.get("referenceCostUsd", 0.0)
                if u.get("latencyMs"):
                    latencies.append(u["latencyMs"])
        else:
            pi_txt = tdir / "agent" / "pi.txt"
            default_model = "google/gemini-3-flash-preview" if cfg == "A" else "openrouter/nvidia/nemotron-3.5-super-vl:free"
            prev_ts = None
            if pi_txt.exists():
                for line in pi_txt.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if not line.strip().startswith("{"):
                        continue
                    try:
                        ev = json.loads(line)
                    except Exception:
                        continue
                    if ev.get("type") == "message_end":
                        msg = ev.get("message") or {}
                        if msg.get("role") == "assistant":
                            u = msg.get("usage") or {}
                            mi, mc, mw, mo = u.get("input", 0), u.get("cacheRead", 0), u.get("cacheWrite", 0), u.get("output", 0)
                            in_tok += mi; cr_tok += mc; cw_tok += mw; out_tok += mo
                            mname = f"{msg.get('provider','')}/{msg.get('model','')}" if msg.get("model") else default_model
                            ref_cost += calc_ref_cost(mname, mi, mc, mw, mo)
                            ts = msg.get("timestamp")
                            if prev_ts and ts and ts > prev_ts:
                                latencies.append(ts - prev_ts)
                            if ts:
                                prev_ts = ts
                        elif msg.get("role") == "toolResult" and msg.get("timestamp"):
                            prev_ts = msg.get("timestamp")

        trials.append({
            "slug": slug, "passed": passed, "wall_s": wall_s,
            "in": in_tok, "cr": cr_tok, "cw": cw_tok, "out": out_tok,
            "ref_cost": ref_cost, "latencies": latencies, "switches": switches,
            "exc": (res.get("exception_info") or {}).get("exception_type")
        })

    n_pass = sum(1 for t in trials if t["passed"])
    tot_in = sum(t["in"] for t in trials)
    tot_cr = sum(t["cr"] for t in trials)
    tot_cw = sum(t["cw"] for t in trials)
    tot_out = sum(t["out"] for t in trials)
    tot_ref = sum(t["ref_cost"] for t in trials)
    all_lats = [x for t in trials for x in t["latencies"]]
    walls = [t["wall_s"] for t in trials if t["wall_s"] is not None]
    prompt_tot = tot_in + tot_cr + tot_cw
    summary[cfg] = {
        "trials": trials, "passed": n_pass, "total": len(trials),
        "actual_spend": 0.0, "tot_ref": tot_ref,
        "ref_per_passed": (tot_ref / n_pass) if n_pass else None,
        "cr": tot_cr, "uncached": tot_in + tot_cw, "out": tot_out,
        "hit_rate": (tot_cr / prompt_tot) if prompt_tot else 0.0,
        "med_lat_ms": statistics.median(all_lats) if all_lats else None,
        "mean_wall_s": statistics.mean(walls) if walls else None,
        "switches": sum(t["switches"] for t in trials),
    }

if combined_traces:
    (traces_dir / "best_decisions.jsonl").write_text("\n".join(json.dumps(r) for r in combined_traces) + "\n", encoding="utf-8")

print(json.dumps(summary, indent=2))
