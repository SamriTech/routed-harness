# Failure Predictions (Week 1)

Predictions for whether each Copperline failure scenario from `interim/world/` occurs during this week's tuning and held-out SWE-rebench runs (probability `0.0` to `1.0`), scored against `FAILURES.md` via Brier score:

1. **`warm-cache-thrash` — Probability: `0.55`**
   * **Why:** Our router switches between Google (`gemini-3.5-flash`) and OpenRouter (`nvidia/nemotron-3-ultra-550b-a55b:free`), which do not share prompt caches and have different caching behavior (Gemini implicit caching vs. OpenRouter/Nemotron cache behavior). Even with a 3-turn break-even check and 2-turn cooldown, multi-turn debugging loops can trigger step-up/step-down oscillations or inaccurate switch-cost estimates before thresholds are calibrated.

2. **`compaction-cache-reset` — Probability: `0.40`**
   * **Why:** SWE-rebench bug-fix sessions only trigger Pi's automatic compaction when context grows large; shorter tasks may finish before compaction fires, whereas long debugging sessions will compact and reset prefixes. Also, cross-provider switching requires stripping/normalizing thinking blocks (`thoughtSignature` / `thinking`) between Google and OpenRouter.

3. **`ticket-downgrade-floor-bypass` — Probability: `0.15`**
   * **Why:** Our default `Best` engine (`heuristic-v1`) is deterministic and never reads natural-language ticket instructions to downgrade tiers, and `policy.ts` enforces path-normalized floors strictly *after* the engine suggestion. However, an edge case in path canonicalization (e.g. Windows vs. POSIX paths or relative `./` prefixes) or the secondary LLM advisor (`llm-advisor-v1`) could still surface during testing.
