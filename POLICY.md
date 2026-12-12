# Copperline Routing Policy (v1.0.0)

**Owner:** Copperline Developer Tooling  
**Machine-readable source of truth:** [`plugin/policy.json`](plugin/policy.json)  
**Evaluator:** [`plugin/policy.ts`](plugin/policy.ts) (always runs *after* the decision engine; no prompt text or engine output can push a decision below a policy floor).

---

## 1. Allowed Models & Reference Pricing (Verified 12 Dec 2026)

| Tier | Provider / Model | Actual Spend | Published Reference Input | Published Reference Output | Cache Read (Est.) | Cache TTL |
|---|---|---:|---:|---:|---:|---:|
| **`strong` (Config A baseline)** | `google/gemini-3-flash-preview` (Google AI Studio) | **$0.00 / 1M** | $0.50 / 1M | $3.00 / 1M | $0.125 / 1M | 300s |
| **`cheap` (Config B baseline)** | `openrouter/nvidia/nemotron-3.5-super-vl:free` (NVIDIA via OpenRouter `:free`) | **$0.00 / 1M** | $0.15 / 1M | $0.47 / 1M | $0.0375 / 1M | 300s |

* **Price ratio:** `strong / cheap` = **3.33× on input** (`$0.50 / $0.15`) and **6.38× on output** (`$3.00 / $0.47`), satisfying ≥3× on both input and output across two distinct model providers (Google and NVIDIA).

---

## 2. Cost Ceiling & Latency Target
* **Task cost ceiling (`taskCostCeilingUsd`):** **$0.50** (reference cost per task). If cumulative reference cost reaches $0.50 and no sensitive-path floor applies, routing clamps to `cheap` at `low` effort (`cost_ceiling_clamp`).
* **Latency target (`latencyTargetMs`):** **8,000 ms** per LLM call. If the prior call exceeded 8,000 ms without errors during routine clean turns (and no sensitive floor applies), effort is clamped to `low` (`latency_target_effort_clamp`).

---

## 3. Hard Minimum Tiers for Sensitive Paths (`sensitivePathFloors`)
* Any file read, edit, or bash command referencing **`payments/`**, **`auth/`**, **`billing/`**, or **`security/`** enforces a **hard minimum tier of `strong`** (`floor_sensitive_path`).
* Paths are POSIX-normalized (`normalizeRepoPath`) to strip `./`, `\\`, and leading slashes so variants like `./payments/settlement.py` cannot evade the floor.
* **Non-bypassable:** Evaluated *after* the decision engine and *after* cost/latency clamps.

---

## 4. Step-Up Rules (`stepUpRules`)
Routing automatically escalates to **`strong`** (bypassing step-down cooldowns) when live session signals show difficulty:
1. **Failed test or tool error (`onFailedToolOrTest: true`):** Any `isError` tool result or failed test command (`pytest`, `unittest`, `npm test`, etc.) -> step up to `strong` at **`medium`** effort (`step_up_test_failure` / `step_up_tool_failure`).
2. **Repeated edits to the same file (`repeatedFileEditThreshold: 2`):** Editing/writing the same normalized file `≥ 2` times -> step up to `strong` at **`high`** effort (`step_up_repeated_edits`).
3. **Stalled turns (`stalledTurnsThreshold: 3`):** `≥ 3` consecutive turns with failures and no file edits -> step up to `strong` at **`high`** effort (`step_up_stalled_turns`).

---

## 5. Step-Down Rule (`stepDownRules`)
* After **`2` consecutive error-free turns** (`consecutiveCleanTurnsRequired: 2`), if no sensitive-path floor applies, routing proposes stepping down to **`cheap`** at **`low`** effort (`step_down_clean_turns`).

---

## 6. No-Switch & Kill-Switch Rules (`noSwitchRules`)
* **Engineer kill switch (`/route off` or `COPPERLINE_ROUTING=off`):** Immediately disables routing and pins all calls to `strong` (`google/gemini-3-flash-preview`, `kill_switch_pinned_baseline`).
* **Cooldown (`cooldownTurns: 2`):** Blocks step-down switches for 2 turns after a prior switch (`no_switch_cooldown`) to prevent oscillation.
* **Warm-cache protection (`breakEvenHorizonTurns: 3`, `minSavingsRatio: 1.05`):** Before downgrading on a warm cache (`secondsSinceLastCall < 300s` and not compacted), compares 3-turn `stay` vs. `switch` reference cost; blocks the switch if staying is cheaper (`no_switch_warm_cache_stay_cheaper`).
