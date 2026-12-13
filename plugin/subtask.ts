import { spawn } from "node:child_process";
import type { ModelSpec, PolicyConfig, Tier } from "./types.js";

export interface SubtaskResult {
  output: string;
  chosenModel: string;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; latencyMs: number };
  exitCode: number;
}

/**
 * Level-2 Sub-task runner (adapted from Pi's examples/extensions/subagent/index.ts).
 * Sends ONLY the concise written spec into a fresh isolated `pi` process (cold cache = zero switch penalty).
 */
export async function runIsolatedSubtask(params: {
  spec: string;
  targetPaths: string[];
  modelSpec: ModelSpec;
  effort: string;
  cwd: string;
}): Promise<SubtaskResult> {
  const { spec, targetPaths, modelSpec, effort, cwd } = params;
  const start = Date.now();
  const fullSpec = [
    "Sub-task specification (isolated fresh context — no parent history):",
    spec.trim(),
    targetPaths.length > 0 ? `Target paths: ${targetPaths.join(", ")}` : "",
    "Be concise. Return exact file paths, line numbers, symbols, and verification output.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const args = [
    "--no-session",
    "--no-extensions",
    "--mode",
    "json",
    "--provider",
    modelSpec.provider,
    "--model",
    modelSpec.id,
    "--thinking",
    effort,
    "--tools",
    "read,bash,grep,find,ls",
    "-p",
    fullSpec,
  ];

  return await new Promise((resolve) => {
    const child = spawn("pi", args, { cwd, env: process.env, shell: process.platform === "win32" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

    child.on("close", (code: number | null) => {
      const latencyMs = Date.now() - start;
      let finalText = "";
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, latencyMs };

      for (const line of stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "message_end" && ev.message?.role === "assistant") {
            const u = ev.message.usage ?? {};
            usage.input += u.input ?? 0;
            usage.output += u.output ?? 0;
            usage.cacheRead += u.cacheRead ?? 0;
            usage.cacheWrite += u.cacheWrite ?? 0;
            for (const b of ev.message.content ?? []) {
              if (b.type === "text" && b.text) finalText = b.text;
            }
          }
        } catch {
          // ignore non-JSON diagnostics
        }
      }

      resolve({
        output: finalText || stderr.trim() || "(subtask produced no output)",
        chosenModel: `${modelSpec.provider}/${modelSpec.id}`,
        usage,
        exitCode: code ?? 1,
      });
    });
  });
}
