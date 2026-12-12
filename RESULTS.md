# Held-Out SWE-rebench Evaluation Results

All configurations ran via Harbor `0.28.0` (`--agent pi`, `@earendil-works/pi-coding-agent@0.74.2`, `max_turns=6`) on the exact 5 task IDs in [`HELDOUT.md`](HELDOUT.md) and nothing else.

## Summary Comparison (`A`, `B`, `Best`)

| Configuration | Passed / Completed (of 5) | Actual Spend (USD) | Total Ref Cost (USD) | Ref Cost / Passed Task | Cached Input | Uncached Input | Output | Cache Hit Rate | Median Call Latency | Mean Wall-Clock / Task | Switches |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A (Pinned google/gemini-3-flash-preview)** | 0 / 5 (of 5) | $0.00 | $0.0095 | N/A (0 passed) | 2,006 | 13,269 | 875 | 13.13% | 2701 ms | 270.5 s | 0 |
| **B (Pinned nvidia/nemotron-3.5-super-vl:free)** | 0 / 3 (of 5) | $0.00 | $0.0163 | N/A (0 passed) | 52,032 | 85,517 | 3,165 | 37.83% | 2 ms | 216.9 s | 0 |
| **Best (copperline-router/auto, heuristic-v1)** | 1 / 5 (of 5) | $0.00 | $0.0340 | $0.0340 | 91,056 | 130,659 | 3,848 | 41.07% | 1311 ms | 239.0 s | 5 |

*Note: All runs spent **$0.00** on free-tier APIs; reference cost uses published 12 Dec 2026 rates ($0.50/$3.00 per 1M for gemini-3-flash-preview, $0.15/$0.47 per 1M for nemotron-3.5-super-vl:free).*

## Per-Task Breakdown

| Held-Out Task | A Result | B Result | Best Result | Best Ref Cost | Best Switches | Best Wall Time | Notes |
|---|---:|---:|---:|---:|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | FAIL | FAIL | FAIL | $0.0109 | 1 | 263.4 s | Tests failed |
| `pyinfra-dev__pyinfra-1679_interface` | FAIL | PENDING | FAIL | $0.0060 | 1 | 206.9 s | Tests failed |
| `copier-org__copier-2646` | FAIL | FAIL | FAIL | $0.0046 | 1 | 293.0 s | Tests failed |
| `olofk__fusesoc-776_interface` | FAIL | FAIL | PASS | $0.0059 | 1 | 250.2 s | PASS |
| `sigma67__ytmusicapi-909_interface` | FAIL | PENDING | FAIL | $0.0065 | 1 | 181.7 s | Tests failed |

## Honest Comparison: Where Best Did Worse or Matches A
* **Pass rate:** Best passed **1/5** vs A **0/5**.
* **Latency / Wall time:** Best mean wall time was **239.0 s** vs A **270.5 s**.
* **Sub-tasks invoked:** `0` delegate_subtask calls observed across the 5 held-out tasks.
