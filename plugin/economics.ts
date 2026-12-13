import type { PolicyConfig, SwitchEstimate, Tier } from "./types.js";

const EXPECTED_NEW_INPUT_PER_CALL = 600;
const EXPECTED_OUTPUT_PER_CALL = 350;

export function estimatePrefixTokens(context: {
  systemPrompt?: string;
  messages?: any[];
  tools?: any[];
}): number {
  let chars = (context.systemPrompt ?? "").length;
  for (const t of context.tools ?? []) {
    chars += JSON.stringify(t).length;
  }
  for (const m of context.messages ?? []) {
    if (typeof m.content === "string") {
      chars += m.content.length;
    } else if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b?.type === "text" && typeof b.text === "string") chars += b.text.length;
        else chars += JSON.stringify(b).length;
      }
    }
  }
  return Math.max(250, Math.round(chars / 4));
}

export function computeReferenceCostUsd(
  spec: PolicyConfig["allowedModels"][Tier],
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number },
  useActualSpend = false,
): number {
  const p = useActualSpend && spec.actualSpendPerMillion ? spec.actualSpendPerMillion : spec.pricingPerMillion;
  return (
    (usage.input * p.input +
      usage.output * p.output +
      usage.cacheRead * p.cacheRead +
      usage.cacheWrite * p.cacheWrite) /
    1_000_000
  );
}

export function priceSwitch(params: {
  policy: PolicyConfig;
  currentTier: Tier;
  candidateTier: Tier;
  prefixTokens: number;
  lastCallAtByProvider: Record<string, number>;
  compactedSinceLastCall: boolean;
  nowMs?: number;
}): SwitchEstimate {
  const { policy, currentTier, candidateTier, prefixTokens, lastCallAtByProvider, compactedSinceLastCall } = params;
  const now = params.nowMs ?? Date.now();
  const currentSpec = policy.allowedModels[currentTier];
  const candidateSpec = policy.allowedModels[candidateTier];

  const lastAt = lastCallAtByProvider[currentSpec.provider];
  const secSince = lastAt ? (now - lastAt) / 1000 : null;
  const MIN_CACHEABLE_PREFIX_TOKENS = 1024;
  const cacheWarm = !compactedSinceLastCall && prefixTokens >= MIN_CACHEABLE_PREFIX_TOKENS && secSince !== null && secSince < currentSpec.cacheTtlSeconds;

  const stayNextCallUsd = computeReferenceCostUsd(currentSpec, {
    input: cacheWarm ? EXPECTED_NEW_INPUT_PER_CALL : prefixTokens,
    output: EXPECTED_OUTPUT_PER_CALL,
    cacheRead: cacheWarm ? Math.max(0, prefixTokens - EXPECTED_NEW_INPUT_PER_CALL) : 0,
    cacheWrite: cacheWarm ? 0 : prefixTokens,
  });

  // Switching to another model/provider starts cold (cannot read prior provider's cache)
  const sameTier = currentTier === candidateTier;
  const candLastAt = lastCallAtByProvider[candidateSpec.provider];
  const candSecSince = candLastAt ? (now - candLastAt) / 1000 : null;
  const candWarm = sameTier && cacheWarm && candSecSince !== null && candSecSince < candidateSpec.cacheTtlSeconds;

  const switchNextCallUsd = sameTier
    ? stayNextCallUsd
    : computeReferenceCostUsd(candidateSpec, {
        input: prefixTokens,
        output: EXPECTED_OUTPUT_PER_CALL,
        cacheRead: 0,
        cacheWrite: prefixTokens,
      });

  const H = policy.noSwitchRules.breakEvenHorizonTurns;
  const cachedPrefixForSubsequent = Math.max(0, prefixTokens - EXPECTED_NEW_INPUT_PER_CALL);
  const staySubsequentUsd = computeReferenceCostUsd(currentSpec, {
    input: EXPECTED_NEW_INPUT_PER_CALL,
    output: EXPECTED_OUTPUT_PER_CALL,
    cacheRead: cachedPrefixForSubsequent,
    cacheWrite: 0,
  });
  const switchSubsequentUsd = computeReferenceCostUsd(candidateSpec, {
    input: EXPECTED_NEW_INPUT_PER_CALL,
    output: EXPECTED_OUTPUT_PER_CALL,
    cacheRead: cachedPrefixForSubsequent,
    cacheWrite: 0,
  });

  const stayHorizonUsd = stayNextCallUsd + Math.max(0, H - 1) * staySubsequentUsd;
  const switchHorizonUsd = sameTier
    ? stayHorizonUsd
    : switchNextCallUsd + Math.max(0, H - 1) * switchSubsequentUsd;

  const ratio = switchHorizonUsd > 0 ? stayHorizonUsd / switchHorizonUsd : 1;
  const switchRecommendedByEconomics =
    sameTier ||
    !cacheWarm ||
    ratio >= policy.noSwitchRules.minSavingsRatio;

  const reason = sameTier
    ? "no_model_change"
    : !cacheWarm
      ? "cache_cold_cheap_to_switch"
      : switchRecommendedByEconomics
        ? `warm_cache_paid_back_over_${H}_turns (ratio=${ratio.toFixed(2)})`
        : `warm_cache_stay_cheaper_over_${H}_turns (stay=$${stayHorizonUsd.toFixed(5)} vs switch=$${switchHorizonUsd.toFixed(5)})`;

  return {
    currentTier,
    candidateTier,
    prefixTokens,
    cacheWarm,
    secondsSinceLastProviderCall: secSince !== null ? Math.round(secSince * 10) / 10 : null,
    stayNextCallUsd,
    switchNextCallUsd,
    stayHorizonUsd,
    switchHorizonUsd,
    horizonTurns: H,
    switchRecommendedByEconomics,
    reason,
  };
}
