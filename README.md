# Copperline Routed Harness (`pi-copperline-router`)

A policy-separated, cache-aware model router plugin for the **Pi** coding agent (`@earendil-works/pi-coding-agent` **`0.74.2`**), evaluated on **SWE-rebench** via **Harbor** **`0.28.0`** (`harbor.agents.installed.pi:Pi`).

## Platform Versions
* **Pi:** `@earendil-works/pi-coding-agent@0.74.2`
* **Harbor:** `0.28.0`
* **Agent adapter:** `harbor.agents.installed.pi:Pi` (`--agent pi`)

## One-Command Plugin Install
Installs the plugin directly into Pi's global extensions directory (`~/.pi/agent/extensions/pi-copperline-router`):
```bash
mkdir -p ~/.pi/agent/extensions/pi-copperline-router && cp -r plugin/* ~/.pi/agent/extensions/pi-copperline-router/
```

## One-Command Harbor Run
Runs configuration `A` (pinned `google/gemini-3-flash-preview`), `B` (pinned `openrouter/nvidia/nemotron-3.5-super-vl:free`), or `Best` (`copperline-router/auto` with `heuristic-v1`) on any task ID list (e.g., `HELDOUT.md`):
```bash
./scripts/run_harbor.sh Best HELDOUT.md
```
*(Requires `GEMINI_API_KEY` and `OPENROUTER_API_KEY` in `.env` or environment; never commit `.env`.)*

## Engineer Commands Inside Pi
* `/route` — plain-English summary of recent decisions, policy rules, and switch-cost estimates
* `/route off` — kill switch returning Pi to pinned `google/gemini-3-flash-preview`
* `/route on` — re-enable routing
* `/route engine heuristic-v1|llm-advisor-v1` — swap decision engine without changing `plugin/policy.json`
* `/route receipt` — print current session receipt

## Credits & Attribution
* Sub-task spawning architecture (`plugin/subtask.ts`) is adapted from Pi's official `examples/extensions/subagent/` (`@earendil-works/pi-coding-agent@0.74.2`, MIT).
* Problem framing and prior-art comparison informed by `pi-jev-router` (MIT, once-per-session Jev routing).
* All routing policy (`plugin/policy.json`, `plugin/policy.ts`), engines (`plugin/engines.ts`), switch-cost estimator (`plugin/economics.ts`), context sanitizer (`plugin/context.ts`), main extension (`plugin/index.ts`), Harbor runner (`scripts/run_harbor.sh`), and evaluation scripts/docs are original work for this project.
