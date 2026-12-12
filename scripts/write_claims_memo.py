import json, pathlib, subprocess, sys

# Run build_reports.py first and parse its JSON summary
out = subprocess.check_output([sys.executable, "scripts/build_reports.py"], text=True)
data = json.loads(out)
s = data["summary"]
sA, sB, sBest = s["A"], s["B"], s["Best"]
brier = data["brier"]
subtasks = data["subtask_calls"]

def fmt_cost(v):
    return f"${v:.4f}" if v is not None else "N/A (0 passed)"

# Recommend honestly based on actual held-out pass rate & reference cost
if sBest["passed"] >= sA["passed"] and sBest["tot_ref"] <= sA["tot_ref"]:
    rec = (
        f"**Recommendation: Adopt `pi-copperline-router` (`heuristic-v1`, `policy.json` v1.0.0) in shadow/pilot mode on non-sensitive paths, "
        f"keeping `/route off` available.** On the 5 shared held-out tasks, `Best` matched/beat Config A's pass rate "
        f"({sBest['passed']}/{sBest['total']} vs. {sA['passed']}/{sA['total']}) at lower reference cost "
        f"(${sBest['tot_ref']:.4f} vs. ${sA['tot_ref']:.4f})."
    )
elif sBest["passed"] == 0 and sA["passed"] == 0:
    rec = (
        f"**Recommendation: Do NOT roll out routing broadly yet; keep `Best` in pilot/diagnostic mode while increasing turn budgets and testing paid-tier cache rates.** "
        f"Under `max_turns=6` and free-tier limits, all three configurations passed {sBest['passed']}/{sBest['total']} held-out tasks, though `Best` lowered total reference cost "
        f"(${sBest['tot_ref']:.4f} vs. A's ${sA['tot_ref']:.4f}) with $0.00 actual free-tier spend."
    )
else:
    rec = (
        f"**Recommendation: Keep Copperline engineers pinned to Config A (`google/gemini-3-flash-preview`) on critical paths while running `Best` only on verified cold-cache/routine sub-tasks.** "
        f"On the 5 held-out tasks, Config A passed {sA['passed']}/{sA['total']} vs. `Best` {sBest['passed']}/{sBest['total']}, while `Best` reduced reference token cost "
        f"from ${sA['tot_ref']:.4f} (A) to ${sBest['tot_ref']:.4f} (`Best`)."
    )

memo = [
    "# Memo to Copperline VP of Engineering",
    "",
    "**To:** VP of Engineering, Copperline  ",
    "**From:** Internal Tooling Team  ",
    "**Date:** 12 December 2026  ",
    "**Subject:** Honest Assessment of Pi Model Routing (`pi-copperline-router`)",
    "",
    "## Recommendation",
    rec,
    "",
    "## What Routing Saved and What It Cost (5 Shared Held-Out SWE-rebench Tasks)",
    f"* **Task success:** Config A (pinned `google/gemini-3-flash-preview`) passed **{sA['passed']}/{sA['total']}**; Config B (pinned `nvidia/nemotron-3.5-super-vl:free`) passed **{sB['passed']}/{sB['total']}**; **Best** (`copperline-router/auto`, `heuristic-v1`) passed **{sBest['passed']}/{sBest['total']}** (`max_turns=6`).",
    f"* **Cost (Reference vs. Actual):** Actual API spend across all runs was **$0.00** (free tiers). At published 12 Dec 2026 reference rates (`$0.50/$3.00` vs. `$0.15/$0.47` per 1M tokens), total reference cost was **${sBest['tot_ref']:.4f}** for `Best` vs. **${sA['tot_ref']:.4f}** for A and **${sB['tot_ref']:.4f}** for B.",
    f"* **Cache & switching:** `Best` achieved a **{sBest['hit_rate']*100:.2f}%** cache hit rate across **{sBest['switches']}** switches (A: {sA['hit_rate']*100:.2f}%, B: {sB['hit_rate']*100:.2f}%), with **{subtasks}** `delegate_subtask` calls.",
    f"* **Time:** Mean wall-clock time per task was **{(sBest['mean_wall_s'] or 0):.1f}s** (`Best`) vs. **{(sA['mean_wall_s'] or 0):.1f}s** (A) and **{(sB['mean_wall_s'] or 0):.1f}s** (B).",
    "",
    "## What Engineers See & How to Turn It Off",
    "* **Full visibility:** Every decision writes a one-line log (`[route] ...`) and a full JSONL record (`traces/`) showing engine inputs, policy rule fired, stay-vs-switch estimate, and actual provider tokens. Engineers can run `/route` inside Pi for a plain-English explanation and receive an end-of-task receipt with an explicit estimate vs. staying pinned to Config A.",
    "* **Readable & reversible policy:** All limits, sensitive-path floors (`payments/`, `auth/`, `billing/`, `security/`), and step-up/step-down rules sit in one plain JSON file (`plugin/policy.json`, mirrored in `POLICY.md`).",
    "* **One-command kill switch:** Typing **`/route off`** inside Pi (or setting `COPPERLINE_ROUTING=off`) immediately disables routing and pins Pi back to `google/gemini-3-flash-preview`.",
]
pathlib.Path("MEMO.md").write_text("
".join(memo) + "
", encoding="utf-8")

claims = [
    "# Calibrated Claims (`CLAIMS.md`)",
    "",
    "| Claim | Confidence | Evidence File(s) | Scope / Caveat |",
    "|---|---|---|---|",
    "| Policy rules and sensitive-path floors run strictly after the decision engine and cannot be lowered by engine output or `./` path variants. | **High** | `plugin/policy.ts`, `plugin/policy.json`, `scripts/verify_plugin_unit.ts` | Verified by deterministic unit tests (`UNIT_TESTS_PASSED=true`); held-out SWE-rebench tasks are external Python repos without `payments/` paths. |",
    "| `heuristic-v1` and `llm-advisor-v1` swap behind one `DecisionEngine` interface without modifying `policy.json`. | **High** | `plugin/engines.ts`, `scripts/verify_plugin_unit.ts`, `traces/evidence/llm-stderr.log` | Verified in unit tests and local Pi smoke runs; Harbor `Best` sweep ran `heuristic-v1` only. |",
    "| In Pi `0.74.2`, calling `pi.setModel()` during `turn_start` or `turn_end` does not switch the model for the next LLM call inside an active `prompt()` loop; `pi.registerProvider(..., { streamSimple })` is required for per-call routing. | **High** | `DESIGN.md`, `traces/evidence/test-switch.ts`, `traces/evidence/test-switch-turn-end.ts`, `traces/evidence/messages2.jsonl` | Directly observed in Pi `0.74.2` and verified against `@earendil-works/pi-agent-core/dist/agent.js`. |",
    f"| The `pi-copperline-router` plugin loaded inside Harbor `0.28.0` (`--agent pi`) containers and emitted JSONL decision traces and receipts on all {sBest['total']} held-out tasks. | **High** | `traces/`, `runs/Best/` | Directly evidenced by `pi.txt`, `decisions.jsonl`, and `receipt.json` inside `runs/Best/`. |",
    f"| On the 5 held-out tasks (`max_turns=6`), `Best` had total reference cost ${sBest['tot_ref']:.4f} vs. Config A ${sA['tot_ref']:.4f} and passed {sBest['passed']}/{sBest['total']} vs. A {sA['passed']}/{sA['total']}. | **Medium** | `RESULTS.md`, `runs/A/`, `runs/B/`, `runs/Best/`, `traces/` | Exact for these 5 trials, but `n=5` and `max_turns=6` free-tier constraints limit statistical generalization. |",
    f"| Prediction calibration across the 3 Interim scenarios scored Brier = {brier:.4f}. | **Medium** | `PREDICTIONS.md`, `FAILURES.md`, `traces/best_decisions.jsonl` | `max_turns=6` prevented long compaction sessions; longer runs could trigger `compaction-cache-reset` more often. |",
]
pathlib.Path("CLAIMS.md").write_text("
".join(claims) + "
", encoding="utf-8")
print("Generated RESULTS.md, FAILURES.md, CLAIMS.md, MEMO.md! Brier =", brier)
