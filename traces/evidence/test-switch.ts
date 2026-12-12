import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("turn_start", async (event, ctx) => {
    console.error(`[TEST] turn_start index=${event.turnIndex} current=${ctx.model?.provider}/${ctx.model?.id}`);
    if (event.turnIndex === 1) {
      const alt = ctx.modelRegistry.find("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free")
        || { provider: "openrouter", id: "nvidia/nemotron-3-ultra-550b-a55b:free", api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1", reasoning: true, input: ["text"], contextWindow: 131072, maxTokens: 8192, cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 } };
      const ok = await pi.setModel(alt as any);
      console.error(`[TEST] pi.setModel called at turn_index=1 -> returned=${ok}, ctx.model now=${ctx.model?.provider}/${ctx.model?.id}`);
    }
  });
}
