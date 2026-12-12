import type { Context } from "@earendil-works/pi-ai";

/**
 * Context integrity:
 * 1. Never rewrite systemPrompt or message prefix outside sub-tasks.
 * 2. When routing across providers (e.g. Google <-> OpenRouter):
 *    - Strip foreign thinking blocks and provider-specific signatures.
 *    - When switching back TO Google (`google-generative-ai`), Pi's own google-shared.js strips
 *      thoughtSignature whenever msg.provider !== "google", causing Gemini 3.x to reject foreign
 *      toolCall/functionCall parts with HTTP 400. Convert foreign toolCall + toolResult history
 *      into plain text summary turns so Gemini accepts the context cleanly.
 */
export function sanitizeContextForTarget(context: Context, targetProvider: string): Context {
  const foreignToolCallIds = new Set<string>();
  const sanitizedMessages: any[] = [];

  for (const msg of context.messages ?? []) {
    if (msg.role === "assistant") {
      if (msg.provider === targetProvider) {
        sanitizedMessages.push(msg);
        continue;
      }

      const content = Array.isArray(msg.content) ? msg.content : [];
      const textParts: string[] = [];

      if (targetProvider === "google") {
        for (const block of content) {
          if (block?.type === "text" && block.text) {
            textParts.push(block.text);
          } else if (block?.type === "toolCall") {
            if (block.id) foreignToolCallIds.add(block.id);
            textParts.push(`[Prior ${msg.provider ?? "other"}/${msg.model ?? ""} tool call: ${block.name}(${JSON.stringify(block.arguments ?? {})})]`);
          }
        }
        sanitizedMessages.push({
          ...msg,
          content: [{ type: "text", text: textParts.join("\n").trim() || "(continued)" }],
        });
      } else {
        const cleaned = content
          .filter((block: any) => block?.type !== "thinking")
          .map((block: any) => {
            if (!block || typeof block !== "object") return block;
            const copy = { ...block };
            delete copy.thoughtSignature;
            delete copy.textSignature;
            delete copy.thinkingSignature;
            return copy;
          });
        sanitizedMessages.push({
          ...msg,
          content: cleaned.length > 0 ? cleaned : [{ type: "text", text: "(continued)" }],
        });
      }
      continue;
    }

    if (msg.role === "toolResult" && targetProvider === "google" && foreignToolCallIds.has(msg.toolCallId)) {
      const txt = Array.isArray(msg.content)
        ? msg.content.map((c: any) => c?.text ?? "").join("\n")
        : String(msg.content ?? "");
      sanitizedMessages.push({
        role: "user",
        content: [{ type: "text", text: `[Tool result (${msg.toolName}, isError=${Boolean(msg.isError)}): ${txt.slice(0, 4000)}]` }],
        timestamp: msg.timestamp ?? Date.now(),
      });
      continue;
    }

    sanitizedMessages.push(msg);
  }

  return {
    systemPrompt: context.systemPrompt,
    messages: sanitizedMessages,
    tools: context.tools,
  };
}
