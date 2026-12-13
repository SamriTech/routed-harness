import * as fs from "node:fs";
import * as path from "node:path";
import {
  createAssistantMessageEventStream,
  streamSimple as piAiStreamSimple,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { sanitizeContextForTarget } from "./context.js";
import { computeReferenceCostUsd, estimatePrefixTokens, priceSwitch } from "./economics.js";
import { createEngine } from "./engines.js";
import { evaluatePolicy, normalizeRepoPath } from "./policy.js";
import { runIsolatedSubtask } from "./subtask.js";
import type { DecisionTraceRecord, Effort, PolicyConfig, SessionSignals, Tier } from "./types.js";

const POLICY_PATH = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "policy.json");

function loadPolicy(): PolicyConfig {
  return JSON.parse(fs.readFileSync(POLICY_PATH, "utf8")) as PolicyConfig;
}

function resolveTraceDir(cwd: string): string {
  if (process.env.COPPERLINE_TRACE_DIR) return process.env.COPPERLINE_TRACE_DIR;
  if (fs.existsSync("/logs/agent")) return "/logs/agent/copperline-traces";
  return path.join(cwd, "traces");
}

function extractPathsFromInput(input: Record<string, unknown> | undefined): string[] {
  if (!input) return [];
  const found: string[] = [];
  for (const key of ["path", "file", "filePath", "target"]) {
    if (typeof input[key] === "string") found.push(input[key] as string);
  }
  if (typeof input.command === "string") {
    const matches = (input.command as string).match(/[A-Za-z0-9_.\-/]+\.(py|ts|js|json|yaml|yml|md|sh)\b/g);
    if (matches) found.push(...matches);
  }
  return found;
}

function isTestCommand(toolName: string, input: Record<string, unknown> | undefined): boolean {
  if (toolName !== "bash" || typeof input?.command !== "string") return false;
  return /\b(pytest|unittest|nose|npm test|vitest|jest|tox|make test|python -m pytest)\b/i.test(input.command);
}

let googleKeyIdx = 0;
function getApiKeyForProvider(provider: string, rotate = false): string | undefined {
  if (provider === "google") {
    const keys = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_2].filter(Boolean) as string[];
    if (keys.length === 0) return undefined;
    if (rotate && keys.length > 1) googleKeyIdx = (googleKeyIdx + 1) % keys.length;
    return keys[googleKeyIdx % keys.length];
  }
  if (provider === "openrouter") return process.env.OPENROUTER_API_KEY;
  return undefined;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export default function copperlineRouter(pi: ExtensionAPI) {
  const policy = loadPolicy();
  let routingEnabled = (process.env.COPPERLINE_ROUTING ?? "on").toLowerCase() !== "off";
  let engine = createEngine(process.env.COPPERLINE_ENGINE ?? "heuristic-v1", policy);

  let currentTier: Tier = "strong";
  let currentEffort: Effort = "low";
  let callIndex = 0;
  let turnsSinceLastSwitch = 99;
  let lastToolFailed = false;
  let lastTestFailed = false;
  let consecutiveCleanTurns = 0;
  let stalledTurns = 0;
  let lastLatencyMs: number | null = null;
  let cumulativeRefCostUsd = 0;
  let cumulativeActualSpendUsd = 0;
  let compactedSinceLastCall = false;
  let editsSinceLastTurn = 0;
  let sessionId = `session-${Date.now()}`;
  const taskId = process.env.COPPERLINE_TASK_ID || path.basename(process.cwd());

  const fileEditCounts = new Map<string, number>();
  const pendingTestToolCalls = new Set<string>();
  const touchedPaths = new Set<string>();
  const lastCallAtByProvider: Record<string, number> = {};
  const records: DecisionTraceRecord[] = [];
  let promptSnippet = "";

  let traceDir = resolveTraceDir(process.cwd());

  function appendTrace(rec: DecisionTraceRecord) {
    fs.mkdirSync(traceDir, { recursive: true });
    fs.appendFileSync(path.join(traceDir, "decisions.jsonl"), JSON.stringify(rec) + "\n", "utf8");
  }

  function buildReceipt(outcome = "completed") {
    const modelMix: Record<string, number> = {};
    let totalIn = 0;
    let totalOut = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalRefUsd = 0;
    let totalActualUsd = 0;
    let switches = 0;

    for (const r of records) {
      modelMix[r.chosenModel] = (modelMix[r.chosenModel] ?? 0) + 1;
      if (r.switchedFrom && r.switchedFrom !== r.chosenModel) switches++;
      if (r.actualUsage) {
        totalIn += r.actualUsage.input;
        totalOut += r.actualUsage.output;
        totalCacheRead += r.actualUsage.cacheRead;
        totalCacheWrite += r.actualUsage.cacheWrite;
        totalRefUsd += r.actualUsage.referenceCostUsd;
        totalActualUsd += r.actualUsage.actualSpendUsd;
      }
    }

    const totalPromptToks = totalIn + totalCacheRead + totalCacheWrite;
    const cacheHitRate = totalPromptToks > 0 ? totalCacheRead / totalPromptToks : 0;

    // Estimate staying pinned to Config A (strong model) on the observed token volume
    const strongSpec = policy.allowedModels.strong;
    const estPinnedACostUsd = computeReferenceCostUsd(strongSpec, {
      input: totalIn,
      output: totalOut,
      cacheRead: totalCacheRead,
      cacheWrite: totalCacheWrite,
    });

    return {
      schema: "copperline-receipt-v1",
      taskId,
      sessionId,
      engineId: engine.id,
      policyVersion: policy.version,
      routingEnabled,
      calls: records.length,
      switches,
      modelMix,
      tokens: {
        uncachedInput: totalIn,
        cacheRead: totalCacheRead,
        cacheWrite: totalCacheWrite,
        output: totalOut,
      },
      cacheHitRate: Number(cacheHitRate.toFixed(4)),
      actualSpendUsd: Number(totalActualUsd.toFixed(6)),
      referenceCostUsd: Number(totalRefUsd.toFixed(6)),
      estimatedPinnedConfigACostUsd: Number(estPinnedACostUsd.toFixed(6)),
      estimatedConfigASavingsNote: "Estimated from observed tokens at Config A published rates (label: estimate).",
      outcome,
    };
  }

  // Register Copperline virtual routed provider so per-call routing runs on EVERY LLM call
  const strongSpec = policy.allowedModels.strong;
  pi.registerProvider("copperline-router", {
    baseUrl: "https://router.copperline.local",
    apiKey: "GEMINI_API_KEY",
    api: "copperline-routed-api",
    models: [
      {
        id: "auto",
        name: "Copperline Routed Harness (auto)",
        reasoning: true,
        input: ["text", "image"],
        cost: strongSpec.pricingPerMillion,
        contextWindow: strongSpec.contextWindow,
        maxTokens: strongSpec.maxTokens,
      },
    ],
    streamSimple: (model: Model<any>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream => {
      const outStream = createAssistantMessageEventStream();

      (async () => {
        const startMs = Date.now();
        const myCallIndex = callIndex++;
        const prefixTokens = estimatePrefixTokens(context);
        const maxEditsSameFile = Math.max(0, ...fileEditCounts.values());

        const signals: SessionSignals = {
          callIndex: myCallIndex,
          level: "call",
          prefixTokensEstimate: prefixTokens,
          touchedPaths: [...touchedPaths],
          maxEditsSameFile,
          lastToolFailed,
          lastTestFailed,
          consecutiveCleanTurns,
          stalledTurns,
          lastLatencyMs,
          cumulativeRefCostUsd,
          turnsSinceLastSwitch,
          compactedSinceLastCall,
        };

        const suggestion = await engine.suggest({
          signals,
          currentTier,
          currentEffort,
          promptSnippet,
        });

        const estimate = priceSwitch({
          policy,
          currentTier,
          candidateTier: suggestion.tier,
          prefixTokens,
          lastCallAtByProvider,
          compactedSinceLastCall,
          nowMs: startMs,
        });

        const decision = evaluatePolicy({
          policy,
          routingEnabled,
          signals,
          suggestion,
          currentTier,
          estimate,
        });

        const prevModelStr =
          myCallIndex === 0
            ? null
            : `${policy.allowedModels[currentTier].provider}/${policy.allowedModels[currentTier].id}`;
        const switched = myCallIndex > 0 && decision.finalTier !== currentTier;
        if (switched) turnsSinceLastSwitch = 0;
        else turnsSinceLastSwitch++;

        currentTier = decision.finalTier;
        currentEffort = decision.finalEffort;

        let chosenSpec = policy.allowedModels[currentTier];
        const chosenModelStr = `${chosenSpec.provider}/${chosenSpec.id}`;

        console.error(
          `[route] call=${myCallIndex} model=${chosenModelStr} effort=${currentEffort} rule=${decision.ruleFired} ` +
            `engine=${suggestion.engineId}(${suggestion.tier}:${suggestion.confidence.toFixed(2)}) ` +
            `stay=$${estimate.stayNextCallUsd.toFixed(5)} switch=$${estimate.switchNextCallUsd.toFixed(5)} ` +
            `warm=${estimate.cacheWarm} prefix~${prefixTokens}`,
        );

        const traceRecord: DecisionTraceRecord = {
          timestamp: new Date(startMs).toISOString(),
          taskId,
          sessionId,
          callIndex: myCallIndex,
          level: "call",
          routingEnabled,
          engine: { id: suggestion.engineId, inputs: signals, output: suggestion },
          policyVersion: policy.version,
          policyRule: decision.ruleFired,
          floorApplied: decision.floorApplied,
          chosenModel: chosenModelStr,
          chosenEffort: currentEffort,
          switchedFrom: switched ? prevModelStr : null,
          estimate,
          actualUsage: null,
        };

        const runAttempt = async (spec: PolicyConfig["allowedModels"][Tier], effort: Effort) => {
          const targetModel: Model<any> = {
            id: spec.id,
            name: spec.id,
            api: spec.api as any,
            provider: spec.provider as any,
            baseUrl: spec.baseUrl,
            reasoning: true,
            input: ["text"],
            cost: spec.pricingPerMillion,
            contextWindow: spec.contextWindow,
            maxTokens: spec.maxTokens,
          };
          const sanitized = sanitizeContextForTarget(context, spec.provider);
          const apiKey = getApiKeyForProvider(spec.provider, false);
          const inner = piAiStreamSimple(targetModel, sanitized, {
            ...options,
            apiKey,
            reasoning: effort as any,
          });

          let doneMsg: AssistantMessage | null = null;
          let errMsg: AssistantMessage | null = null;
          const buffered: any[] = [];
          for await (const ev of inner) {
            if (ev.type === "done") {
              doneMsg = ev.message;
              break;
            }
            if (ev.type === "error") {
              errMsg = ev.error;
              break;
            }
            buffered.push(ev);
            // Stream immediately once we see actual content/tool deltas
            if (ev.type !== "start") {
              if (buffered.length === 2 && buffered[0]?.type === "start") outStream.push(buffered[0]);
              outStream.push(ev);
            }
          }
          return { doneMsg, errMsg, buffered };
        };

        let fallbackUsed: string | undefined;
        let finalAttempt = await runAttempt(chosenSpec, currentEffort);

        // Guardrails for 413 / 429 / 503 free-tier errors: respect hard sensitive-path floors!
        if (finalAttempt.errMsg) {
          const errStr = finalAttempt.errMsg.errorMessage ?? "";
          if (/(429|503|413|rate|overload|quota)/i.test(errStr)) {
            const altTier: Tier = currentTier === "cheap" ? "strong" : "cheap";
            if (decision.floorApplied === "strong" && altTier === "cheap") {
              // Never downgrade below a hard sensitive-path floor: rotate key on strong tier or fail closed
              console.error(`[route] guardrail on ${chosenModelStr} blocked downgrade (floor=strong); rotating key on strong tier`);
              await sleep(1500);
              getApiKeyForProvider(chosenSpec.provider, true);
              const retrySame = await runAttempt(chosenSpec, currentEffort);
              if (retrySame.doneMsg) {
                fallbackUsed = `guardrail_key_rotation_floor_preserved:${chosenSpec.provider}/${chosenSpec.id}`;
                finalAttempt = retrySame;
              }
            } else {
              const altSpec = policy.allowedModels[altTier];
              console.error(`[route] guardrail triggered on ${chosenModelStr} (${errStr.slice(0, 80)}), retrying on ${altSpec.provider}/${altSpec.id}`);
              await sleep(1500);
              getApiKeyForProvider(altSpec.provider, true);
              const retry = await runAttempt(altSpec, currentEffort);
              if (retry.doneMsg) {
                traceRecord.switchedFrom = chosenModelStr;
                turnsSinceLastSwitch = 0;
                chosenSpec = altSpec;
                currentTier = altTier;
                fallbackUsed = `guardrail_failover_to_${altSpec.provider}/${altSpec.id}`;
                finalAttempt = retry;
              }
            }
          }
        }

        const latencyMs = Date.now() - startMs;
        lastLatencyMs = latencyMs;

        if (finalAttempt.doneMsg) {
          const msg = finalAttempt.doneMsg;
          const u = msg.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
          const refCostUsd = computeReferenceCostUsd(chosenSpec, u, false);
          const actualSpendUsd = computeReferenceCostUsd(chosenSpec, u, true);
          cumulativeRefCostUsd += refCostUsd;
          cumulativeActualSpendUsd += actualSpendUsd;
          lastCallAtByProvider[chosenSpec.provider] = Date.now();
          compactedSinceLastCall = false;

          traceRecord.chosenModel = `${chosenSpec.provider}/${chosenSpec.id}`;
          traceRecord.actualUsage = {
            input: u.input ?? 0,
            output: u.output ?? 0,
            cacheRead: u.cacheRead ?? 0,
            cacheWrite: u.cacheWrite ?? 0,
            totalTokens: u.totalTokens ?? 0,
            latencyMs,
            referenceCostUsd: Number(refCostUsd.toFixed(6)),
            actualSpendUsd: Number(actualSpendUsd.toFixed(6)),
            fallbackUsed,
          };
          records.push(traceRecord);
          appendTrace(traceRecord);

          if (finalAttempt.buffered.length === 1 && finalAttempt.buffered[0]?.type === "start") {
            outStream.push(finalAttempt.buffered[0]);
          }
          outStream.push({ type: "done", reason: msg.stopReason as any, message: msg });
          outStream.end();
        } else {
          const err = finalAttempt.errMsg ?? {
            role: "assistant" as const,
            content: [{ type: "text" as const, text: "" }],
            api: chosenSpec.api as any,
            provider: chosenSpec.provider as any,
            model: chosenSpec.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "error" as const,
            errorMessage: "Unknown provider error",
            timestamp: Date.now(),
          };
          traceRecord.actualUsage = {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            latencyMs,
            referenceCostUsd: 0,
            actualSpendUsd: 0,
            error: err.errorMessage,
          };
          records.push(traceRecord);
          appendTrace(traceRecord);
          outStream.push({ type: "error", reason: "error", error: err });
          outStream.end();
        }
      })();

      return outStream;
    },
  });

  // Session & signal hooks (never mutate systemPrompt or message prefix!)
  pi.on("session_start", async (_ev, ctx) => {
    traceDir = resolveTraceDir(ctx.cwd);
    sessionId = ctx.sessionManager.getSessionId?.() ?? sessionId;
    console.error(`[copperline-router] loaded policy=v${policy.version} engine=${engine.id} mode=${routingEnabled ? "routed" : "pinned"} traceDir=${traceDir}`);
  });

  pi.on("before_agent_start", async (ev) => {
    promptSnippet = ev.prompt ?? "";
  });

  pi.on("session_compact", async () => {
    compactedSinceLastCall = true;
    // Clear provider cache timestamps because Pi's compaction rewrites prefix
    for (const k of Object.keys(lastCallAtByProvider)) delete lastCallAtByProvider[k];
    console.error("[route] session_compact detected -> cache reset");
  });

  pi.on("tool_call", async (ev) => {
    for (const p of extractPathsFromInput(ev.input)) touchedPaths.add(p);
    if (isTestCommand(ev.toolName, ev.input)) pendingTestToolCalls.add(ev.toolCallId);
    if (ev.toolName === "edit" || ev.toolName === "write") {
      editsSinceLastTurn++;
      const target = typeof ev.input?.path === "string" ? normalizeRepoPath(ev.input.path) : "unknown";
      fileEditCounts.set(target, (fileEditCounts.get(target) ?? 0) + 1);
    }
  });

  pi.on("tool_execution_end", async (ev) => {
    const failed = Boolean(ev.isError);
    lastToolFailed = failed;
    if (pendingTestToolCalls.delete(ev.toolCallId)) {
      lastTestFailed = failed;
    } else if (!failed) {
      lastTestFailed = false;
    }
  });

  pi.on("turn_end", async () => {
    if (lastToolFailed || lastTestFailed) {
      consecutiveCleanTurns = 0;
    } else {
      consecutiveCleanTurns++;
    }
    if (editsSinceLastTurn === 0 && lastToolFailed) {
      stalledTurns++;
    } else if (editsSinceLastTurn > 0 && !lastToolFailed) {
      stalledTurns = 0;
    }
    editsSinceLastTurn = 0;
  });

  pi.on("agent_end", async () => {
    const receipt = buildReceipt("agent_end");
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(path.join(traceDir, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", "utf8");
    console.error(
      `[route-receipt] calls=${receipt.calls} switches=${receipt.switches} hitRate=${(receipt.cacheHitRate * 100).toFixed(1)}% ` +
        `actual=$${receipt.actualSpendUsd.toFixed(4)} ref=$${receipt.referenceCostUsd.toFixed(5)} estPinnedA=$${receipt.estimatedPinnedConfigACostUsd.toFixed(5)}`,
    );
  });

  // Level-2 Sub-task tool (fresh isolated context with written spec)
  pi.registerTool({
    name: "delegate_subtask",
    label: "Delegate Sub-Task",
    description:
      "Delegate a focused, self-contained sub-task (e.g. searching files, inspecting a test module, or summarizing diagnostics) to a fresh context with a written spec instead of sending full session history.",
    parameters: Type.Object({
      spec: Type.String({ description: "Self-contained written specification for the child agent" }),
      targetPaths: Type.Optional(Type.Array(Type.String(), { description: "Relevant repo paths" })),
      tierHint: Type.Optional(Type.Union([Type.Literal("cheap"), Type.Literal("strong")])),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const targetPaths = params.targetPaths ?? [];
      const subSignals: SessionSignals = {
        callIndex: callIndex++,
        level: "subtask",
        prefixTokensEstimate: Math.max(400, Math.round(params.spec.length / 4) + 500),
        touchedPaths: targetPaths,
        maxEditsSameFile: 0,
        lastToolFailed: false,
        lastTestFailed: false,
        consecutiveCleanTurns: 0,
        stalledTurns: 0,
        lastLatencyMs: null,
        cumulativeRefCostUsd,
        turnsSinceLastSwitch: 99,
        compactedSinceLastCall: true,
      };
      const suggestion = await engine.suggest({
        signals: subSignals,
        currentTier,
        currentEffort: "low",
        promptSnippet: params.spec,
      });
      if (params.tierHint === "strong") suggestion.tier = "strong";
      const estimate = priceSwitch({
        policy,
        currentTier,
        candidateTier: suggestion.tier,
        prefixTokens: subSignals.prefixTokensEstimate,
        lastCallAtByProvider: {},
        compactedSinceLastCall: true,
      });
      const decision = evaluatePolicy({
        policy,
        routingEnabled,
        signals: subSignals,
        suggestion,
        currentTier,
        estimate,
      });
      const spec = policy.allowedModels[decision.finalTier];
      const res = await runIsolatedSubtask({
        spec: params.spec,
        targetPaths,
        modelSpec: spec,
        effort: decision.finalEffort,
        cwd: ctx.cwd,
      });

      const refUsd = computeReferenceCostUsd(spec, res.usage, false);
      const actUsd = computeReferenceCostUsd(spec, res.usage, true);
      cumulativeRefCostUsd += refUsd;
      cumulativeActualSpendUsd += actUsd;

      const rec: DecisionTraceRecord = {
        timestamp: new Date().toISOString(),
        taskId,
        sessionId,
        callIndex: subSignals.callIndex,
        level: "subtask",
        routingEnabled,
        engine: { id: suggestion.engineId, inputs: subSignals, output: suggestion },
        policyVersion: policy.version,
        policyRule: decision.ruleFired,
        floorApplied: decision.floorApplied,
        chosenModel: res.chosenModel,
        chosenEffort: decision.finalEffort,
        switchedFrom: null,
        estimate,
        actualUsage: {
          ...res.usage,
          totalTokens: res.usage.input + res.usage.output + res.usage.cacheRead + res.usage.cacheWrite,
          referenceCostUsd: Number(refUsd.toFixed(6)),
          actualSpendUsd: Number(actUsd.toFixed(6)),
        },
      };
      records.push(rec);
      appendTrace(rec);

      return {
        content: [{ type: "text", text: `[subtask routed to ${res.chosenModel} (${decision.ruleFired})]\n${res.output}` }],
        details: rec,
      };
    },
  });

  // Engineer visibility & kill switch: /route [off|on|engine <name>|receipt]
  pi.registerCommand("route", {
    description: "Inspect routing decisions, swap engine, show receipt, or disable routing (/route off)",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();

      if (sub === "off") {
        routingEnabled = false;
        const pinned = ctx.modelRegistry.find(strongSpec.provider, strongSpec.id);
        if (pinned) await pi.setModel(pinned);
        ctx.ui.notify(`Copperline routing OFF — pinned to ${policy.baselinePinModel}`, "info");
        return;
      }
      if (sub === "on") {
        routingEnabled = true;
        ctx.ui.notify(`Copperline routing ON (engine=${engine.id})`, "info");
        return;
      }
      if (sub === "engine" && parts[1]) {
        engine = createEngine(parts[1], policy);
        ctx.ui.notify(`Swapped decision engine to ${engine.id} (policy v${policy.version} unchanged)`, "info");
        return;
      }
      if (sub === "receipt") {
        ctx.ui.notify(JSON.stringify(buildReceipt("interactive"), null, 2), "info");
        return;
      }

      const recent = records.slice(-5).map(
        (r) =>
          `#${r.callIndex} [${r.level}] -> ${r.chosenModel} (${r.chosenEffort}) | rule=${r.policyRule} | stay=$${r.estimate.stayNextCallUsd.toFixed(5)} vs switch=$${r.estimate.switchNextCallUsd.toFixed(5)}`,
      );
      const summary = [
        `Copperline Router | enabled=${routingEnabled} | engine=${engine.id} | policy=v${policy.version}`,
        recent.length ? recent.join("\n") : "No routed calls recorded yet.",
        "Commands: /route off | /route on | /route engine heuristic-v1|llm-advisor-v1 | /route receipt",
      ].join("\n");
      ctx.ui.notify(summary, "info");
    },
  });
}
