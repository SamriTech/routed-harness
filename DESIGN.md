# Design: Copperline Routed Harness (`pi-copperline-router`)

## 1. Platform & Pinned Versions
* **Pi coding agent:** `@earendil-works/pi-coding-agent` **`0.74.2`**
* **Harbor:** **`0.28.0`**, agent adapter **`harbor.agents.installed.pi:Pi`** (`--agent pi`)
* **Model pool:** `google/gemini-3-flash-preview` (Strong, Google) and `openrouter/nvidia/nemotron-3.5-super-vl:free` (Cheap, NVIDIA via OpenRouter `:free`)

### Does `pi.setModel()` Take Effect on the Next LLM Call Mid-Run? (Tested & Observed)
**No — not inside an active `agentLoop` run in Pi `0.74.2`.**  
We tested this directly in multi-turn `--print --mode json` runs:
1. Calling `await pi.setModel(nemotron)` inside `turn_start` (`turnIndex=1`) returned `true` and updated `ctx.model`, yet Call 2 (`msg 4`) still executed on `google/gemini-3-flash-preview` (`traces/evidence/stderr.log`, `traces/evidence/messages.jsonl`).
2. Calling `await pi.setModel(nemotron)` inside `turn_end` (`turnIndex=0`, before Turn 1 started) also updated `ctx.model` (`turn_end` index 1 reported `nemotron`), yet Call 2 (`msg 4`) **still** executed on `google/gemini-3-flash-preview` (`traces/evidence/stderr2.log`, `traces/evidence/messages2.jsonl`).
3. **Root cause in Pi `0.74.2` source:** `@earendil-works/pi-agent-core`'s `agent.js` snapshots `this._state.model` once per `prompt()` unless `prepareNextTurn` is supplied, and `dist/core/agent-session.js` constructs `Agent` without `prepareNextTurn`. Thus `pi.setModel()` only takes effect on the *next* user `prompt()` (or a fresh child process).
4. **Design consequence:** To achieve **true per-LLM-call routing** within a single Harbor `--print` run without modifying Pi's source code, our plugin uses Pi's official **`pi.registerProvider("copperline-router", { streamSimple })`** API (`plugin/index.ts`), routing every outgoing call immediately before `pi-ai`'s `streamSimple()` executes.

---

## 2. Engines & Shared Interface (`plugin/engines.ts`, `plugin/types.ts`)
Both engines implement one `DecisionEngine` interface: `suggest(EngineInput) -> Promise<EngineSuggestion>` (`tier`, `effort`, `confidence`, `rationale`).
1. **`heuristic-v1` (default, no LLM):** Deterministic feature scorer using `callIndex`, `level`, `lastTestFailed`, `lastToolFailed`, `maxEditsSameFile`, `stalledTurns`, and `consecutiveCleanTurns`. Adds 0 ms / $0 overhead and is immune to prompt injection.
2. **`llm-advisor-v1` (hosted decision model):** Calls `nvidia/nemotron-3.5-super-vl:free` with a strict JSON prompt and `12s` timeout, safely falling back to `heuristic-v1` on timeout/error. Swappable at runtime via `COPPERLINE_ENGINE=llm-advisor-v1` or `/route engine <id>` without touching `policy.json`.

---

## 3. Two Levels of Routing
1. **Level 1 — Per-LLM-Call (Main Session):** Executed inside `streamSimple` before every provider call (`level: "call"`). Receives full Pi conversation history (subject to cross-provider sanitization).
2. **Level 2 — Sub-Task with Fresh Context (`delegate_subtask`, `plugin/subtask.ts`):** Adapted from Pi's `examples/extensions/subagent/index.ts`. Receives **only** a concise written spec (`spec`, `targetPaths`) and runs an isolated `pi --no-session --no-extensions` child process. Because a sub-task starts with a **cold cache** (~900–1,500 tokens vs. 10k–40k+ parent prefix), routing exploration/summary sub-tasks to `cheap` incurs zero warm-cache switch penalty.

---

## 4. Switch-Cost Model (`plugin/economics.ts`)
Before every call, `priceSwitch()` estimates:
* **Prefix size (`prefixTokens`):** `ceil(chars / 4)` across `systemPrompt`, `tools`, and `messages`.
* **Cache warmth (`cacheWarm`):** `true` iff `!compactedSinceLastCall` and elapsed time since the last call to `currentSpec.provider` is `< 300s`.
* **Stay vs. Switch:** Computes next-call and `H = 3`-turn horizon reference cost (`stayHorizonUsd` vs. `switchHorizonUsd`). Staying on a warm cache charges `cacheRead` on the existing prefix (`0.25×` base input), whereas switching providers starts cold (`1.0×` input/write on full prefix). Policy blocks downgrades if `stayHorizonUsd / switchHorizonUsd < 1.05`. Post-call actual `input`, `cacheRead`, `cacheWrite`, and `output` tokens from the provider are logged alongside the estimate in `decisions.jsonl`.

---

## 5. Context Integrity & Compaction (`plugin/context.ts`, `plugin/index.ts`)
* **No prompt mutation:** The plugin never edits `systemPrompt` or message prefixes outside `delegate_subtask`.
* **What each switch loses & cross-provider sanitization:** Pi's `google-shared.js` checks `msg.provider === model.provider && msg.model === model.id` and strips `thoughtSignature` across providers, causing Google Gemini 3.5 Flash to reject foreign `toolCall` parts with HTTP 400 (`missing thought_signature`). `sanitizeContextForTarget()` strips foreign `thinking` blocks/signatures across providers and, when switching back to `google`, converts prior OpenRouter `toolCall`/`toolResult` pairs into plain-text summary turns so Gemini accepts the history cleanly.
* **Compaction:** `pi.on("session_compact")` sets `compactedSinceLastCall = true` and clears `lastCallAtByProvider` so the next call prices the cache as cold.
