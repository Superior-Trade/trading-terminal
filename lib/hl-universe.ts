// Server-side snapshot of the LIVE Hyperliquid perp + HIP-3 market universe,
// as the set of canonical freqtrade pairs ("BTC/USDC:USDC", "XYZ-TSLA/USDC:USDC").
//
// Used at compile time to REJECT a strategy whose pair doesn't resolve to a
// real, listed market — the deterministic backstop for every dead-pair class
// (malformed quote/settle, dropped HIP-3 dex prefix, delisted, spot-only).
// A funded bot on an unresolvable pair silently trades nothing; failing the
// compile surfaces it before any money moves.

const HL_INFO = "https://api.hyperliquid.xyz/info";
const TTL_MS = 5 * 60 * 1000;

let cache: { at: number; pairs: Set<string> } | null = null;

/** Clear the cached universe snapshot (for deterministic unit tests). */
export function resetHlPairsCache(): void {
  cache = null;
}

async function post(body: unknown): Promise<unknown> {
  const r = await fetch(HL_INFO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    // compile is not latency-critical; keep it snappy but not hair-trigger
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`HL info ${r.status}`);
  return r.json();
}

/** Canonical pair set for all live HL perps (main dex) + HIP-3 builder dexes.
 *  Cached for TTL_MS. Throws if the base perp meta can't be fetched (caller
 *  should treat a throw as "can't validate" and skip the gate, never block). */
export async function liveHlPairs(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.pairs;
  const pairs = new Set<string>();
  const meta = (await post({ type: "meta" })) as {
    universe?: Array<{ name: string; isDelisted?: boolean }>;
  };
  for (const u of meta.universe ?? [])
    if (!u.isDelisted) pairs.add(`${u.name.toUpperCase()}/USDC:USDC`);
  // HIP-3 builder-deployed dexes (best-effort; a failure here still leaves the
  // main-perp set usable).
  try {
    const dexs = (await post({ type: "perpDexs" })) as Array<{ name?: string }>;
    for (const d of Array.isArray(dexs) ? dexs : []) {
      if (!d?.name) continue;
      try {
        const m = (await post({ type: "meta", dex: d.name })) as {
          collateralToken?: number;
          universe?: Array<{ name: string; isDelisted?: boolean }>;
        };
        // Superior deployments force stake_currency="USDC"; non-zero collateralToken
        // dexes settle in USDH/USDE/USDT0 (listed in ccxt under /USDH:USDH etc.,
        // never /USDC:USDC), so admitting them here would pass compile and drop
        // the pair at Freqtrade startup.
        if (typeof m.collateralToken === "number" && m.collateralToken !== 0)
          continue;
        const dexUpper = d.name.toUpperCase();
        const colonPrefix = `${dexUpper}:`;
        for (const u of m.universe ?? []) {
          if (u.isDelisted) continue;
          // Hyperliquid meta(dex) returns u.name already prefixed ("xyz:TSLA").
          // Strip "<DEX>:" before joining with "-" so we emit "XYZ-TSLA/USDC:USDC"
          // rather than "XYZ-XYZ:TSLA/USDC:USDC".
          const rawUpper = u.name.toUpperCase();
          const coin = rawUpper.startsWith(colonPrefix)
            ? rawUpper.slice(colonPrefix.length)
            : rawUpper;
          pairs.add(`${dexUpper}-${coin}/USDC:USDC`);
        }
      } catch {
        /* skip this dex */
      }
    }
  } catch {
    /* no HIP-3 markets this refresh — main perps still validated */
  }
  cache = { at: Date.now(), pairs };
  return pairs;
}
