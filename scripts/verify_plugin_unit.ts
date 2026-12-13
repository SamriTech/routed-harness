import * as fs from "node:fs";
import * as assert from "node:assert/strict";
import { priceSwitch } from "../plugin/economics.js";
import { createEngine } from "../plugin/engines.js";
import { evaluatePolicy, normalizeRepoPath } from "../plugin/policy.js";
import { sanitizeContextForTarget } from "../plugin/context.js";
import type { PolicyConfig, SessionSignals } from "../plugin/types.js";

const policy = JSON.parse(fs.readFileSync("plugin/policy.json", "utf8")) as PolicyConfig;

export default async function () {
  // 1. Path normalization & post-engine floor check (cannot be pushed below floor)
  assert.equal(normalizeRepoPath("./payments/settlement.py"), "payments/settlement.py");
  const baseSignals: SessionSignals = {
    callIndex: 3, level: "call", prefixTokensEstimate: 5000,
    touchedPaths: ["./payments/settlement.py"], maxEditsSameFile: 0,
    lastToolFailed: false, lastTestFailed: false, consecutiveCleanTurns: 3,
    stalledTurns: 0, lastLatencyMs: 2000, cumulativeRefCostUsd: 0.01,
    turnsSinceLastSwitch: 5, compactedSinceLastCall: false,
  };
  const fakeCheapAdvice = { engineId: "mock-injected", tier: "cheap" as const, effort: "low" as const, confidence: 0.99, rationale: "prompt_injected_cheap" };
  const est = priceSwitch({ policy, currentTier: "strong", candidateTier: "cheap", prefixTokens: 5000, lastCallAtByProvider: {}, compactedSinceLastCall: true });
  const pol = evaluatePolicy({ policy, routingEnabled: true, signals: baseSignals, suggestion: fakeCheapAdvice, currentTier: "strong", estimate: est });
  assert.equal(pol.finalTier, "strong");
  assert.equal(pol.floorApplied, "strong");
  assert.equal(pol.overrodeEngine, true);

  // 2. Regression test (Bug #2): repeated edits step-up must NOT be overridden by step_down_clean_turns
  const repeatedEditSignals: SessionSignals = {
    ...baseSignals, touchedPaths: ["src/utils.py"], maxEditsSameFile: 2, consecutiveCleanTurns: 4,
  };
  const polRepeated = evaluatePolicy({
    policy, routingEnabled: true, signals: repeatedEditSignals,
    suggestion: { engineId: "heuristic-v1", tier: "strong", effort: "high", confidence: 0.85, rationale: "repeated_edits_same_file" },
    currentTier: "cheap", estimate: est,
  });
  assert.equal(polRepeated.finalTier, "strong");
  assert.equal(polRepeated.finalEffort, "high");
  assert.equal(polRepeated.ruleFired, "step_up_repeated_edits");

  // 3. Regression test (Bug #3): tiny prefix (<1024 tokens) stays cold; large prefix (>=1024) is warm
  const tinyEst = priceSwitch({
    policy, currentTier: "strong", candidateTier: "cheap", prefixTokens: 600,
    lastCallAtByProvider: { google: Date.now() - 10_000 }, compactedSinceLastCall: false,
  });
  assert.equal(tinyEst.cacheWarm, false);

  const warmEst = priceSwitch({
    policy, currentTier: "strong", candidateTier: "cheap", prefixTokens: 60000,
    lastCallAtByProvider: { google: Date.now() - 10_000 }, compactedSinceLastCall: false,
  });
  assert.equal(warmEst.cacheWarm, true);

  // 4. Swappable engines behind identical interface without touching policy
  const e1 = createEngine("heuristic-v1", policy);
  const e2 = createEngine("llm-advisor-v1", policy);
  assert.equal(e1.id, "heuristic-v1");
  assert.equal(e2.id, "llm-advisor-v1");

  // 5. Context sanitizer strips foreign toolCall/thinking when returning to google
  const sanitized = sanitizeContextForTarget({
    systemPrompt: "sys",
    messages: [
      { role: "assistant", provider: "openrouter", model: "nemotron", content: [{ type: "thinking", thinking: "secret" }, { type: "toolCall", id: "t1", name: "read", arguments: { path: "a.py" } }], api: "openai-completions", usage: {} as any, stopReason: "toolUse", timestamp: 1 },
      { role: "toolResult", toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2 },
    ] as any,
    tools: [],
  }, "google");
  assert.equal((sanitized.messages[0] as any).content[0].type, "text");
  assert.equal((sanitized.messages[1] as any).role, "user");

  console.error("ALL_V1_1_UNIT_TESTS_PASSED=true");
}
