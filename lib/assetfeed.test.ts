import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Seven daily values, Wednesday to Tuesday: the newest one is the day before
 *  "today" minus one, which is as late as the data can arrive. Invented. */
const DATES = [
  "2026-03-04", // Wed
  "2026-03-05",
  "2026-03-06",
  "2026-03-07", // Sat
  "2026-03-08", // Sun
  "2026-03-09",
  "2026-03-10", // Tue
];

type Values = Array<number | null>;

function seriesBody(dates: string[], values: Values, name: string) {
  return {
    success: true,
    data: {
      asset: { name },
      series: dates.map((date, i) => ({ date, value: values[i] })),
    },
    meta: null,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

interface Fake {
  dates?: string[];
  mentions?: Values | number;
  index?: Values | number;
  coins?: Array<{ symbol: string; name: string }>;
  /** Name of the asset the chart endpoint resolves the symbol to. */
  chartName?: string;
}

/** Stubs fetch; a number instead of a series means "answer with this status". */
function fakeApi({
  dates = DATES,
  mentions = [100, 100, 100, 100, 100, 100, 150],
  index = [40, 40, 40, 40, 40, 40, 55],
  coins = [{ symbol: "BTC", name: "Bitcoin" }],
  chartName = "Bitcoin",
}: Fake = {}) {
  const calls: URL[] = [];
  const headers: Array<Record<string, string>> = [];
  const fn = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    headers.push((init?.headers ?? {}) as Record<string, string>);
    if (url.pathname.endsWith("/search_cryptos"))
      return json({ success: true, data: coins });
    const values = url.searchParams.get("kind") === "index" ? index : mentions;
    return typeof values === "number"
      ? json({ success: false }, values)
      : json(seriesBody(dates, values, chartName));
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls, headers };
}

async function load() {
  return import("./assetfeed");
}

beforeEach(() => {
  vi.resetModules(); // fresh response cache per test
  vi.stubEnv("ASSETFEED_API_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("crowdAttention", () => {
  it("does nothing without a key", async () => {
    vi.stubEnv("ASSETFEED_API_KEY", "");
    const api = fakeApi();
    const { crowdAttention, assetFeedEnabled } = await load();
    expect(assetFeedEnabled()).toBe(false);
    expect(await crowdAttention("BTC/USD")).toBeNull();
    expect(api.fn).not.toHaveBeenCalled();
  });

  it("asks for 7 days only, by symbol, with the key in the header", async () => {
    const api = fakeApi();
    const { crowdAttention } = await load();
    await crowdAttention("BTC/USD");

    const [search, ...charts] = api.calls;
    expect(search.href).toBe(
      "https://api.assetfeed.com/api/v2/search_cryptos?query=BTC",
    );
    expect(charts.map((u) => u.pathname)).toEqual([
      "/api/v2/get_chart_data",
      "/api/v2/get_chart_data",
    ]);
    expect(charts.map((u) => Object.fromEntries(u.searchParams))).toEqual([
      { class: "crypto", identifier: "BTC", kind: "mentions", days: "7" },
      { class: "crypto", identifier: "BTC", kind: "index", days: "7" },
    ]);
    expect(api.headers.map((h) => h.Authorization)).toEqual(
      Array(3).fill("Bearer test-key"),
    );
  });

  it("compares the latest day that arrived with the days before it", async () => {
    fakeApi();
    const { crowdAttention } = await load();
    const text = await crowdAttention("BTC/USD");
    expect(text).toContain(
      "Mentions on 2026-03-10 (Tue): 150, 1.50x the average of 100 over 6 earlier days.",
    );
    expect(text).toContain(
      "Sentiment index on 2026-03-10 (Tue): 55 (0 very bearish, 100 very bullish), against an average of 40 over 6 earlier days.",
    );
    expect(text).toContain("not a trading signal");
    expect(text).not.toContain("test-key");
  });

  it("shows numbers only for the first coin with exactly that symbol", async () => {
    // The search answers best ranked first.
    const coins = [
      { symbol: "PEPECOIN", name: "PepeCoin" },
      { symbol: "PEPE", name: "Pepe" },
      { symbol: "PEPE", name: "Pepe Clone" },
    ];
    const api = fakeApi({ coins, chartName: "Pepe" });
    const { crowdAttention } = await load();
    expect(await crowdAttention("kPEPE/USD")).toContain("Mentions on");
    expect(api.calls[0].searchParams.get("query")).toBe("PEPE");
    expect(api.calls[1].searchParams.get("identifier")).toBe("PEPE");

    vi.resetModules();
    fakeApi({ coins, chartName: "PepeCoin" });
    const fresh = await load();
    expect(await fresh.crowdAttention("kPEPE/USD")).toBeNull();
  });

  it("returns nothing for a coin the search does not know", async () => {
    const api = fakeApi({ coins: [] });
    const { crowdAttention } = await load();
    expect(await crowdAttention("ZZZ/USD")).toBeNull();
    expect(api.calls).toHaveLength(1);
  });

  it("reads xyz equities as stocks and compares weekdays with weekdays", async () => {
    // A quiet weekend in the window must not make Tuesday look like a spike.
    const api = fakeApi({ mentions: [1000, 1000, 1000, 200, 200, 1000, 1000] });
    const { crowdAttention } = await load();
    const text = await crowdAttention("xyz:TSLA");
    expect(api.calls.map((u) => u.searchParams.get("class"))).toEqual([
      "stock",
      "stock",
    ]);
    expect(api.calls[0].searchParams.get("identifier")).toBe("TSLA");
    expect(text).toContain(
      "Mentions on 2026-03-10 (Tue): 1,000, 1.00x the average of 1,000 over 4 earlier weekdays.",
    );
  });

  it("gives no comparison for a stock weekend with too few weekend days", async () => {
    // Window ends on Sunday: only one earlier weekend day to compare with.
    const dates = [
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
    ];
    fakeApi({ dates, mentions: [1000, 1000, 1000, 1000, 1000, 250, 250] });
    const { crowdAttention } = await load();
    const text = await crowdAttention("xyz:TSLA");
    expect(text).toContain(
      "Mentions on 2026-03-08 (Sun): 250, no usual level (fewer than 2 earlier weekend days to compare with).",
    );
    expect(text).not.toMatch(/\dx the average/);
  });

  it.each([
    ["2026-03-04", "Wed"],
    ["2026-03-05", "Thu"],
    ["2026-03-06", "Fri"],
    ["2026-03-07", "Sat"],
    ["2026-03-08", "Sun"],
    ["2026-03-09", "Mon"],
    ["2026-03-10", "Tue"],
  ])(
    "never reads an ordinary stock week as unusual, window ending %s (%s)",
    async (end) => {
      const dates = Array.from({ length: 7 }, (_, i) =>
        new Date(Date.parse(`${end}T00:00:00Z`) - (6 - i) * 86_400_000)
          .toISOString()
          .slice(0, 10),
      );
      const values = dates.map((d) =>
        [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) ? 200 : 1000,
      );
      fakeApi({ dates, mentions: values });
      const { crowdAttention } = await load();
      const text = (await crowdAttention("xyz:TSLA"))!;
      const ratio = text.match(/([\d.]+)x the average/)?.[1];
      if (ratio) expect(ratio).toBe("1.00");
      else expect(text).toContain("no usual level");
    },
  );

  it("never counts a null sentiment day as zero", async () => {
    fakeApi({ index: [40, 40, null, 40, 40, 40, 55] });
    const { crowdAttention } = await load();
    expect(await crowdAttention("BTC/USD")).toContain(
      "against an average of 40 over 5 earlier days.",
    );
  });

  it("says when the latest day has no sentiment reading", async () => {
    fakeApi({ index: [40, 40, 40, 40, 40, 40, null] });
    const { crowdAttention } = await load();
    const text = await crowdAttention("BTC/USD");
    expect(text).toContain(
      "Sentiment index on 2026-03-10 (Tue): no reading (too few posts to tell); average of 40 over 6 earlier days.",
    );
  });

  it("leaves sentiment out when every day is null", async () => {
    fakeApi({ index: [null, null, null, null, null, null, null] });
    const { crowdAttention } = await load();
    const text = await crowdAttention("BTC/USD");
    expect(text).toContain("Mentions on");
    expect(text).not.toContain("Sentiment index");
  });

  it("keeps the mentions when the index is refused", async () => {
    fakeApi({ index: 422 });
    const { crowdAttention } = await load();
    const text = await crowdAttention("BTC/USD");
    expect(text).toContain("Mentions on");
    expect(text).not.toContain("Sentiment index");
  });

  it.each([500])("returns nothing when the API answers %i", async (s) => {
    fakeApi({ mentions: s, index: s });
    const { crowdAttention } = await load();
    expect(await crowdAttention("BTC/USD")).toBeNull();
  });

  it("returns nothing when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { crowdAttention } = await load();
    expect(await crowdAttention("BTC/USD")).toBeNull();
  });

  it.each(["xyz:GOLD", "xyz:JPY", "xyz:SP500", "para:BTCD", "flx:NVDA", "@107", ""])(
    "does not guess an asset for %j",
    async (symbol) => {
      const api = fakeApi();
      const { crowdAttention } = await load();
      expect(await crowdAttention(symbol)).toBeNull();
      expect(api.fn).not.toHaveBeenCalled();
    },
  );

  it("reuses a reading for an hour, then asks again", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const { crowdAttention } = await load();
    const first = await crowdAttention("BTC/USD");
    expect(await crowdAttention("BTC/USD")).toBe(first);
    expect(api.fn).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(3_600_001);
    await crowdAttention("BTC/USD");
    expect(api.fn).toHaveBeenCalledTimes(6);
  });
});

describe("crowd_pulse agent tool", () => {
  const call = async (symbol: string) => {
    const { serverTools } = await import("./agent-tools");
    const tools = serverTools(async () => "unused") as Record<
      string,
      { execute?: (i: { symbol: string }, o: never) => Promise<unknown> }
    >;
    return tools.crowd_pulse?.execute?.({ symbol }, {} as never);
  };

  it("is not offered to the agent without a key", async () => {
    vi.stubEnv("ASSETFEED_API_KEY", "");
    const { serverTools } = await import("./agent-tools");
    expect(Object.keys(serverTools(async () => "unused"))).not.toContain(
      "crowd_pulse",
    );
  });

  it("returns the reading when a key is set", async () => {
    fakeApi();
    expect(await call("BTC/USD")).toEqual({
      crowd: expect.stringContaining("1.50x the average"),
    });
  });

  it("returns an error the agent can read when there is no data", async () => {
    fakeApi({ coins: [] });
    expect(await call("ZZZ/USD")).toEqual({
      error: "no crowd data for ZZZ/USD",
    });
  });
});

describe("key problems and the days setting", () => {
  it.each([
    [401, "the API key was rejected"],
    [402, "the request limit of the key is reached"],
    [403, "the key does not allow 7 days of history"],
    [429, "the request limit of the key is reached"],
  ])("says so plainly on HTTP %i", async (status, text) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeApi({ mentions: status, index: status });
    const { crowdAttention } = await load();

    expect(await crowdAttention("BTC/USD")).toBe(
      `AssetFeed crowd data is unavailable: ${text}. Tell the user this in one line.`,
    );
    expect(warn).toHaveBeenCalledWith(`AssetFeed: ${text}`);
    warn.mockRestore();
  });

  it.each([
    ["30", "30"],
    ["11", "7"],
    ["abc", "7"],
  ])("reads ASSETFEED_DAYS=%s", async (value, days) => {
    vi.stubEnv("ASSETFEED_DAYS", value);
    const { calls } = fakeApi();
    const { crowdAttention } = await load();

    await crowdAttention("BTC/USD");

    const charts = calls.filter((u) => u.pathname.endsWith("/get_chart_data"));
    expect(charts.map((u) => u.searchParams.get("days"))).toEqual([days, days]);
  });
});
