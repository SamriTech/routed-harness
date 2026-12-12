import json, pathlib, subprocess, sys

out = subprocess.check_output([sys.executable, "scripts/build_reports.py"], text=True)
data = json.loads(out)
s = data["summary"]
sA, sB, sBest = s["A"], s["B"], s["Best"]
brier = data["brier"]
subtasks = data["subtask_calls"]

if sBest["passed"] >= sA["passed"] and (sA["completed"] == 0 or sBest["tot_ref"] <= sA["tot_ref"]):
    rec = (
        f"**Recommendation: Pilot `pi-copperline-router` (`heuristic-v1`, `policy.json` v1.0.0) on non-sensitive repositories with `/route off` enabled, before full rollout.** "
        f"On the shared held-out tasks, `Best` passed {sBest['passed']}/{sBest['completed']} (of {sBest['total']}) at ${sBest['tot_ref']:.4f} reference cost "
        f"(vs. Config A {sA['passed']}/{sA['completed']} at ${sA['tot_ref']:.4f}, Config B {sB['passed']}/{sB['completed']} at ${sB['tot_ref']:.4f}; actual spend $0.00)."
    )
else:
    rec = (
        f"**Recommendation: Keep critical paths pinned to Config A (`google/gemini-3-flash-preview`) and restrict routing to verified routine/cold-cache sub-tasks until tested with larger turn budgets.** "
        f"On the shared held-out tasks, Config A passed {sA['passed']}/{sA['completed']} vs. `Best` {sBest['passed']}/{sBest['completed']} "
        f"(reference cost: ${sA['tot_ref']:.4f} A vs. ${sBest['tot_ref']:.4f} Best; actual spend $0.00)."
    )

memo = [
    "# Memo to Copperline VP of Engineering",
    "",
    "**To:** VP of Engineering, Copperline  ",
    "**From:** Internal Tooling Team  ",
    "**Date:** 12 December 2026  ",
    "**Subject:** Honest Evaluation of Pi Model Routing (`pi-copperline-router`)",
    "",
    "## Recommendation",
    rec,
    "",
    "## What Routing Saved and Cost (Shared Held-Out SWE-rebench Tasks)",
    f"* **Task success:** Config A passed **{sA['passed']}/{sA['completed']}**; Config B passed **{sB['passed']}/{sB['completed']}**; **Best** passed **{sBest['passed']}/{sBest['completed']}** (`max_turns=6`).",
    f"* **Cost (Reference vs. Actual):** Actual free-tier spend was **$0.00**. At published 12 Dec 2026 reference rates ($0.50/$3.00 vs. $0.15/$0.47 per 1M tokens), total reference cost was **${sBest['tot_ref']:.4f}** (`Best`) vs. **${sA['tot_ref']:.4f}** (`A`) and **${sB['tot_ref']:.4f}** (`B`).",
    f"* **Cache & switching:** `Best` achieved **{sBest['hit_rate']*100:.2f}%** cache hit rate across **{sBest['switches']}** switches (`A`: {sA['hit_rate']*100:.2f}%, `B`: {sB['hit_rate']*100:.2f}%), with **{subtasks}** `delegate_subtask` calls.",
    f"* **Wall-clock time:** Mean time per task was **{(sBest['mean_wall_s'] or 0):.1f}s** (`Best`) vs. **{(sA['mean_wall_s'] or 0):.1f}s** (`A`) and **{(sB['mean_wall_s'] or 0):.1f}s** (`B`).",
    "",
    "## What Engineers See & How to Turn It Off",
    "* **Visibility:** Every call logs `[route] ...` and appends a JSONL record (`traces/`) with engine inputs/output, policy rule fired, stay-vs-switch estimate, and actual provider tokens. Engineers run `/route` for a plain-English explanation and get an end-of-task receipt comparing actual/reference cost against an explicit estimate of staying pinned to Config A.",
    "* **Readable policy:** All model rules, sensitive-path floors (`payments/`, `auth/`, `billing/`, `security/`), and escalation rules live in `plugin/policy.json` (mirrored in `POLICY.md`).",
    "* **Kill switch:** Run **`/route off`** inside Pi (or set `COPPERLINE_ROUTING=off`) to immediately disable routing and return to pinned `google/gemini-3-flash-preview`.",
]
pathlib.Path("MEMO.md").write_text("\n".join(memo) + "\n", encoding="utf-8")

claims = [
    "# Calibrated Claims (`CLAIMS.md`)",
    "",
    "| Claim | Confidence | Evidence File(s) | Scope / Caveat |",
    "|---|---|---|---|",
    "| Policy rules and sensitive-path floors run strictly after the decision engine and cannot be lowered by engine output or `./` path variants. | **High** | `plugin/policy.ts`, `plugin/policy.json`, `scripts/verify_plugin_unit.ts` | Verified by deterministic unit tests (`UNIT_TESTS_PASSED=true`); SWE-rebench repos do not contain `payments/` paths. |",
    "| `heuristic-v1` and `llm-advisor-v1` swap behind one `DecisionEngine` interface without modifying `policy.json`. | **High** | `plugin/engines.ts`, `scripts/verify_plugin_unit.ts`, `traces/evidence/llm-stderr.log` | Verified in unit tests and local Pi smoke runs; Harbor `Best` sweep ran `heuristic-v1` only. |",
    "| In Pi `0.74.2`, calling `pi.setModel()` during `turn_start` or `turn_end` does not switch the model for the next LLM call inside an active `prompt()` loop; `pi.registerProvider(..., { streamSimple })` is required for per-call routing. | **High** | `DESIGN.md`, `traces/evidence/test-switch.ts`, `traces/evidence/test-switch-turn-end.ts`, `traces/evidence/messages2.jsonl` | Directly observed in Pi `0.74.2` and verified in `@earendil-works/pi-agent-core/dist/agent.js`. |",
    f"| The `pi-copperline-router` plugin loaded inside Harbor `0.28.0` (`--agent pi`) containers and emitted JSONL decision traces and receipts on all {sBest['completed']} completed held-out `Best` tasks. | **High** | `traces/`, `runs/Best/` | Directly evidenced by `pi.txt`, `decisions.jsonl`, and `receipt.json` inside `runs/Best/`. |",
    f"| On the held-out tasks (`max_turns=6`), `Best` passed {sBest['passed']}/{sBest['completed']} at ${sBest['tot_ref']:.4f} reference cost vs. A {sA['passed']}/{sA['completed']} (${sA['tot_ref']:.4f}) and B {sB['passed']}/{sB['completed']} (${sB['tot_ref']:.4f}). | **Medium** | `RESULTS.md`, `runs/A/`, `runs/B/`, `runs/Best/`, `traces/` | Exact for observed runs, but small sample (`n=5`) and `max_turns=6` free-tier cap limit statistical generalization. |",
    f"| Prediction calibration across the 3 Interim scenarios scored Brier = {brier:.4f}. | **Medium** | `PREDICTIONS.md`, `FAILURES.md`, `traces/best_decisions.jsonl` | `max_turns=6` prevented long compaction sessions; longer runs could trigger `compaction-cache-reset` more often. |",
]
pathlib.Path("CLAIMS.md").write_text("\n".join(claims) + "\n", encoding="utf-8")
print("ALL 4 REPORTS GENERATED CLEANLY! Summary:", json.dumps(data["summary"], indent=2))
