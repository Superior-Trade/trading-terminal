import { afterEach, describe, expect, it, vi } from "vitest";
import { liveHlPairs, resetHlPairsCache } from "./hl-universe";
import { normalizeConfigPairs, normalizePerpPair } from "./pair-normalize";

describe("Hyperliquid perp + HIP-3 universe & pair normalization", () => {
  afterEach(() => {
    resetHlPairsCache();
    vi.restoreAllMocks();
  });

  it("strips leading <dex>: from HIP-3 meta universe names and skips non-USDC collateral dexes", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        type?: string;
        dex?: string;
      };
      let payload: unknown;
      if (body.type === "meta" && !body.dex) {
        payload = {
          universe: [
            { name: "BTC" },
            { name: "HYPE" },
            { name: "DEADCOIN", isDelisted: true },
          ],
        };
      } else if (body.type === "perpDexs") {
        payload = [null, { name: "xyz" }, { name: "para" }, { name: "flx" }];
      } else if (body.type === "meta" && body.dex === "xyz") {
        // Real Hyperliquid /info meta(dex="xyz") returns u.name already prefixed with "xyz:"
        payload = {
          collateralToken: 0,
          universe: [
            { name: "xyz:TSLA" },
            { name: "xyz:NVDA" },
            { name: "xyz:OLD", isDelisted: true },
          ],
        };
      } else if (body.type === "meta" && body.dex === "para") {
        payload = {
          collateralToken: 0,
          universe: [{ name: "para:TOTAL2" }],
        };
      } else if (body.type === "meta" && body.dex === "flx") {
        // USDH-collateral HIP-3 dex (collateralToken=360); incompatible with stake_currency="USDC"
        payload = {
          collateralToken: 360,
          universe: [{ name: "flx:TSLA" }],
        };
      } else {
        payload = { universe: [] };
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const live = await liveHlPairs();
    expect(live.has("BTC/USDC:USDC")).toBe(true);
    expect(live.has("HYPE/USDC:USDC")).toBe(true);
    expect(live.has("DEADCOIN/USDC:USDC")).toBe(false);

    // Canonical HIP-3 pairs match normalizePerpPair() and CCXT
    expect(live.has("XYZ-TSLA/USDC:USDC")).toBe(true);
    expect(live.has("XYZ-NVDA/USDC:USDC")).toBe(true);
    expect(live.has("PARA-TOTAL2/USDC:USDC")).toBe(true);

    // Regression: never emit double-prefixed "XYZ-XYZ:TSLA/USDC:USDC"
    expect(live.has("XYZ-XYZ:TSLA/USDC:USDC")).toBe(false);
    expect(live.has("XYZ-OLD/USDC:USDC")).toBe(false);
    expect(live.has("FLX-TSLA/USDC:USDC")).toBe(false);

    // Compile-route parity: normalizePerpPair("<dex>:<coin>") resolves inside liveHlPairs()
    expect(live.has(normalizePerpPair("xyz:TSLA"))).toBe(true);
    expect(live.has(normalizePerpPair("para:TOTAL2"))).toBe(true);
  });

  it("normalizes standard perps, slugs, and multi-dex HIP-3 symbols consistently", () => {
    expect(normalizePerpPair("HYPE/USD:USD")).toBe("HYPE/USDC:USDC");
    expect(normalizePerpPair("BTC-USD")).toBe("BTC/USDC:USDC");
    expect(normalizePerpPair("btc-usdc")).toBe("BTC/USDC:USDC");
    expect(normalizePerpPair("xyz:TSLA")).toBe("XYZ-TSLA/USDC:USDC");
    expect(normalizePerpPair("para:TOTAL2")).toBe("PARA-TOTAL2/USDC:USDC");
    expect(normalizePerpPair("io:OAI")).toBe("IO-OAI/USDC:USDC");
    expect(normalizePerpPair("mkts:USD")).toBe("MKTS-USD/USDC:USDC");
    expect(normalizePerpPair("XYZ-TSLA/USDC:USDC")).toBe("XYZ-TSLA/USDC:USDC");

    const cfg = normalizeConfigPairs({
      stake_currency: "USD",
      exchange: { pair_whitelist: ["xyz:TSLA", "para:TOTAL2"] },
    });
    expect(cfg.stake_currency).toBe("USDC");
    expect(cfg.exchange.pair_whitelist).toEqual([
      "XYZ-TSLA/USDC:USDC",
      "PARA-TOTAL2/USDC:USDC",
    ]);
  });
});
