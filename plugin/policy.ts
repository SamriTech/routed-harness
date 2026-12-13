import * as path from "node:path";
import type { EngineSuggestion, PolicyConfig, PolicyEvaluation, SessionSignals, SwitchEstimate, Tier } from "./types.js";

/**
 * Normalize paths cleanly (POSIX + strip leading ./) so `./payments/x.py` or `payments\\x.py`
 * cannot slip past `payments/` floor rules.
 */
export function normalizeRepoPath(p: string): string {
  const posix = p.replace(/\\/g, "/").trim();
  return path.posix.normalize(posix).replace(/^\.\//, "").replace(/^\/+/, "");
}

export function findPathFloor(touchedPaths: string[], policy: PolicyConfig): Tier | null {
  for (const raw of touchedPaths) {
    const norm = normalizeRepoPath(raw);
    for (const rule of policy.sensitivePathFloors) {
      const prefix = normalizeRepoPath(rule.prefix);
      if (norm.startsWith(prefix) || norm.includes(`/${prefix}`)) {
        if (rule.minTier === "strong") return "strong";
      }
    }
  }
  return null;
}

/**
 * Policy evaluator runs strictly AFTER the engine suggestion.
 * Nothing in the engine output or prompt text can lower a hard floor.
 */
export function evaluatePolicy(params: {
  policy: PolicyConfig;
  routingEnabled: boolean;
  signals: SessionSignals;
  suggestion: EngineSuggestion;
  currentTier: Tier;
  estimate: SwitchEstimate;
}): PolicyEvaluation {
  const { policy, routingEnabled, signals, suggestion, currentTier, estimate } = params;

  if (!routingEnabled) {
    return {
      finalTier: "strong",
      finalEffort: "medium",
      ruleFired: "kill_switch_pinned_baseline",
      floorApplied: "strong",
      overrodeEngine: suggestion.tier !== "strong",
      switchBlockedByCache: false,
    };
  }

  let tier: Tier = suggestion.tier;
  let effort = suggestion.effort;
  let ruleFired = `engine_advice:${suggestion.rationale}`;
  let overrode = false;

  // 1. Sensitive path floor (hard floor — cannot be lowered)
  const floor = findPathFloor(signals.touchedPaths, policy);
  if (floor === "strong" && tier !== "strong") {
    tier = "strong";
    effort = policy.stepUpRules.effortOnStepUp;
    ruleFired = "floor_sensitive_path";
    overrode = true;
  }

  // 2. Deterministic run-signal step-up rules
  if (policy.stepUpRules.onFailedToolOrTest && (signals.lastTestFailed || signals.lastToolFailed)) {
    if (tier !== "strong") {
      tier = "strong";
      overrode = true;
    }
    effort = policy.stepUpRules.effortOnStepUp;
    ruleFired = signals.lastTestFailed ? "step_up_test_failure" : "step_up_tool_failure";
  } else if (signals.maxEditsSameFile >= policy.stepUpRules.repeatedFileEditThreshold) {
    if (tier !== "strong") {
      tier = "strong";
      overrode = true;
    }
    effort = "high";
    ruleFired = "step_up_repeated_edits";
  } else if (signals.stalledTurns >= policy.stepUpRules.stalledTurnsThreshold) {
    if (tier !== "strong") {
      tier = "strong";
      overrode = true;
    }
    effort = "high";
    ruleFired = "step_up_stalled_turns";
  }

  // 3. Cost ceiling & latency target guardrails (cannot violate sensitive-path floor)
  if (signals.cumulativeRefCostUsd >= policy.limits.taskCostCeilingUsd && floor !== "strong") {
    tier = "cheap";
    effort = "low";
    ruleFired = "cost_ceiling_clamp";
    overrode = tier !== suggestion.tier;
  } else if (
    signals.lastLatencyMs !== null &&
    signals.lastLatencyMs > policy.limits.latencyTargetMs &&
    !signals.lastTestFailed &&
    !signals.lastToolFailed &&
    floor !== "strong" &&
    signals.consecutiveCleanTurns >= 1
  ) {
    effort = "low";
    if (ruleFired.startsWith("engine_advice:")) {
      ruleFired = "latency_target_effort_clamp";
    }
  }

  // 4. Explicit step-down rule (never overrides an active step-up rule)
  if (
    tier === "strong" &&
    floor !== "strong" &&
    !ruleFired.startsWith("step_up_") &&
    !signals.lastTestFailed &&
    !signals.lastToolFailed &&
    signals.maxEditsSameFile < policy.stepUpRules.repeatedFileEditThreshold &&
    signals.stalledTurns < policy.stepUpRules.stalledTurnsThreshold &&
    signals.consecutiveCleanTurns >= policy.stepDownRules.consecutiveCleanTurnsRequired
  ) {
    tier = "cheap";
    effort = policy.stepDownRules.effortOnStepDown;
    ruleFired = "step_down_clean_turns";
  }

  // 5. No-switch rules: cooldown OR warm-cache penalty makes downgrade unprofitable
  let switchBlockedByCache = false;
  if (tier !== currentTier && signals.callIndex > 0) {
    const isStepUp = currentTier === "cheap" && tier === "strong";
    if (!isStepUp && signals.turnsSinceLastSwitch < policy.noSwitchRules.cooldownTurns) {
      tier = currentTier;
      ruleFired = "no_switch_cooldown";
      overrode = true;
    } else if (!isStepUp && !estimate.switchRecommendedByEconomics) {
      tier = currentTier;
      ruleFired = "no_switch_warm_cache_stay_cheaper";
      switchBlockedByCache = true;
      overrode = true;
    }
  }

  return {
    finalTier: tier,
    finalEffort: effort,
    ruleFired,
    floorApplied: floor,
    overrodeEngine: overrode,
    switchBlockedByCache,
  };
}
