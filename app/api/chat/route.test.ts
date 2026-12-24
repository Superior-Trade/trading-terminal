import { afterEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ messages: unknown }> = [];

vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  streamText: vi.fn((args: { messages: unknown }) => {
    sent.push(args);
    return { toUIMessageStreamResponse: () => new Response("ok") };
  }),
}));
vi.mock("../../../lib/account", () => ({
  currentAccount: async () => ({ id: "local" }),
  requireSuperiorAuth: async () => ({ key: "unused" }),
}));
vi.mock("../../../lib/agent-memory", () => ({
  renderMemory: async () => "",
  maybeCompact: async () => {},
}));
vi.mock("../../../lib/analytics", () => ({ track: () => {} }));
vi.mock("../../../lib/rate-limit", () => ({
  consumeRate: async () => ({ ok: true }),
  rateLimitBody: () => ({}),
}));
vi.mock("../../../lib/market-context", () => ({
  marketContext: async () => ({ text: "", rangeBound: false }),
}));
vi.mock("../../../lib/assetfeed", () => ({
  assetFeedEnabled: () => true,
  crowdAttention: async (symbol: string) => `crowd reading for ${symbol}`,
}));

import { POST } from "./route";

async function promptFor(detect: boolean): Promise<string> {
  sent.length = 0;
  await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({
        message: {
          id: "1",
          role: "user",
          parts: [{ type: "text", text: "scan" }],
        },
        chartContext: { symbol: "BTC/USD", timeframe: "1h" },
        detect,
      }),
    }),
  );
  return JSON.stringify(sent[0].messages);
}

afterEach(() => vi.clearAllMocks());

describe("/api/chat crowd attention", () => {
  it("adds the reading to the context of a Detect turn", async () => {
    const prompt = await promptFor(true);
    expect(prompt).toContain("CROWD ATTENTION (AssetFeed, optional");
    expect(prompt).toContain("crowd reading for BTC/USD");
  });

  it("leaves other turns as they are", async () => {
    expect(await promptFor(false)).not.toContain("CROWD ATTENTION");
  });
});
