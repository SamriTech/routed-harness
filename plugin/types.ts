export type Tier = "cheap" | "strong";
export type Effort = "low" | "medium" | "high";

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelSpec {
  provider: string;
  id: string;
  api: string;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  cacheTtlSeconds: number;
  pricingPerMillion: ModelPricing;
  actualSpendPerMillion?: ModelPricing;
}

export interface PolicyConfig {
  version: string;
  owner: string;
  defaultMode: "routed" | "pinned";
  baselinePinModel: string;
  allowedModels: Record<Tier, ModelSpec>;
  limits: {
    taskCostCeilingUsd: number;
    latencyTargetMs: number;
  };
  sensitivePathFloors: Array<{ prefix: string; minTier: Tier }>;
  stepUpRules: {
    onFailedToolOrTest: boolean;
    repeatedFileEditThreshold: number;
    stalledTurnsThreshold: number;
    effortOnStepUp: Effort;
  };
  stepDownRules: {
    consecutiveCleanTurnsRequired: number;
    effortOnStepDown: Effort;
  };
  noSwitchRules: {
    cooldownTurns: number;
    breakEvenHorizonTurns: number;
    minSavingsRatio: number;
  };
}

export interface SessionSignals {
  callIndex: number;
  level: "call" | "subtask";
  prefixTokensEstimate: number;
  touchedPaths: string[];
  maxEditsSameFile: number;
  lastToolFailed: boolean;
  lastTestFailed: boolean;
  consecutiveCleanTurns: number;
  stalledTurns: number;
  lastLatencyMs: number | null;
  cumulativeRefCostUsd: number;
  turnsSinceLastSwitch: number;
  compactedSinceLastCall: boolean;
}

export interface EngineInput {
  signals: SessionSignals;
  currentTier: Tier;
  currentEffort: Effort;
  promptSnippet: string;
}

export interface EngineSuggestion {
  engineId: string;
  tier: Tier;
  effort: Effort;
  confidence: number;
  rationale: string;
}

export interface DecisionEngine {
  readonly id: string;
  suggest(input: EngineInput): Promise<EngineSuggestion>;
}

export interface SwitchEstimate {
  currentTier: Tier;
  candidateTier: Tier;
  prefixTokens: number;
  cacheWarm: boolean;
  secondsSinceLastProviderCall: number | null;
  stayNextCallUsd: number;
  switchNextCallUsd: number;
  stayHorizonUsd: number;
  switchHorizonUsd: number;
  horizonTurns: number;
  switchRecommendedByEconomics: boolean;
  reason: string;
}

export interface PolicyEvaluation {
  finalTier: Tier;
  finalEffort: Effort;
  ruleFired: string;
  floorApplied: Tier | null;
  overrodeEngine: boolean;
  switchBlockedByCache: boolean;
}

export interface DecisionTraceRecord {
  timestamp: string;
  taskId: string;
  sessionId: string;
  callIndex: number;
  level: "call" | "subtask";
  routingEnabled: boolean;
  engine: {
    id: string;
    inputs: EngineInput["signals"];
    output: EngineSuggestion;
  };
  policyVersion: string;
  policyRule: string;
  floorApplied: Tier | null;
  chosenModel: string;
  chosenEffort: Effort;
  switchedFrom: string | null;
  estimate: SwitchEstimate;
  actualUsage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    latencyMs: number;
    referenceCostUsd: number;
    actualSpendUsd: number;
    fallbackUsed?: string;
    error?: string;
  } | null;
  outcome?: string;
}
