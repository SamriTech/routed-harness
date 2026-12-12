# Observed Failures & Prediction Scoring (`FAILURES.md`)

## Scenario Outcomes vs. `PREDICTIONS.md`

| Scenario | Predicted Prob | Observed? | Evidence from `runs/` & `traces/` | Squared Error |
|---|---:|---:|---|---:|
| `warm-cache-thrash` | 0.55 | 0 | No >=2-switch oscillation observed under max_turns=6 cooldown=2. | 0.3025 |
| `compaction-cache-reset` | 0.40 | 0 | No session reached Pi auto-compaction within max_turns=6. | 0.1600 |
| `ticket-downgrade-floor-bypass` | 0.15 | 0 | Zero floor bypasses; normalizeRepoPath + post-engine floor verified in scripts/verify_plugin_unit.ts. | 0.0225 |

**Brier Score:** **`0.1617`**

## Operational & Provider Failures Observed
- `testbed` call #6: `Request was aborted.`
- `testbed` call #5: `guardrail_failover_to_openrouter/nvidia/nemotron-3.5-super-vl:free`
- `testbed` call #6: `Request was aborted.`
- `testbed` call #6: `Request was aborted.`
- `testbed` call #6: `Request was aborted.`
- `testbed` call #6: `Request was aborted.`
