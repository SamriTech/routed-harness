# Memo to Copperline VP of Engineering

**To:** VP of Engineering, Copperline  
**From:** Internal Tooling Team  
**Date:** 12 December 2026  
**Subject:** Honest Evaluation of Pi Model Routing (`pi-copperline-router`)

## Recommendation
**Recommendation: Keep critical paths pinned to Config A (`google/gemini-3-flash-preview`) and restrict routing to verified routine/cold-cache sub-tasks until tested with larger turn budgets.** On the shared held-out tasks, Config A passed 0/5 vs. `Best` 1/5 (reference cost: $0.0095 A vs. $0.0340 Best; actual spend $0.00).

## What Routing Saved and Cost (Shared Held-Out SWE-rebench Tasks)
* **Task success:** Config A passed **0/5**; Config B passed **0/5**; **Best** passed **1/5** (`max_turns=6`).
* **Cost (Reference vs. Actual):** Actual free-tier spend was **$0.00**. At published 12 Dec 2026 reference rates ($0.50/$3.00 vs. $0.15/$0.47 per 1M tokens), total reference cost was **$0.0340** (`Best`) vs. **$0.0095** (`A`) and **$0.0163** (`B`).
* **Cache & switching:** `Best` achieved **41.07%** cache hit rate across **5** switches (`A`: 13.13%, `B`: 37.83%), with **0** `delegate_subtask` calls.
* **Wall-clock time:** Mean time per task was **239.0s** (`Best`) vs. **270.5s** (`A`) and **213.2s** (`B`).

## What Engineers See & How to Turn It Off
* **Visibility:** Every call logs `[route] ...` and appends a JSONL record (`traces/`) with engine inputs/output, policy rule fired, stay-vs-switch estimate, and actual provider tokens. Engineers run `/route` for a plain-English explanation and get an end-of-task receipt comparing actual/reference cost against an explicit estimate of staying pinned to Config A.
* **Readable policy:** All model rules, sensitive-path floors (`payments/`, `auth/`, `billing/`, `security/`), and escalation rules live in `plugin/policy.json` (mirrored in `POLICY.md`).
* **Kill switch:** Run **`/route off`** inside Pi (or set `COPPERLINE_ROUTING=off`) to immediately disable routing and return to pinned `google/gemini-3-flash-preview`.
