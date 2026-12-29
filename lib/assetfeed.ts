/** Optional crowd attention from the AssetFeed market data API: how much an
 *  asset is being posted about, and how bullish those posts are. It gives the
 *  agent one more thing to weigh when it ranks setups, and nothing else — no
 *  sizing, order or validation path reads it.
 *
 *  Off unless ASSETFEED_API_KEY is set. Like the market pulse, it is a bonus:
 *  any failure returns null and the scan carries on without it.
 *
 *  Values are daily and can arrive up to a couple of days late, so every line
 *  carries its own date. The window is 7 days; ASSETFEED_DAYS changes it.
 *  API: https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=trading-terminal */

import { assetClass, baseTicker } from "./market-categories";

const BASE = "https://api.assetfeed.com/api/v2";
const DEFAULT_DAYS = 7;
const ALLOWED_DAYS = [3, 7, 14, 30, 90, 180, 365];
/** Daily data: no reason to ask again on every scan of the same chart. */
const CACHE_MS = 3_600_000;
/** A scan must not wait long for optional context. */
const TIMEOUT_MS = 4_000;
/** Fewer earlier days than this is not a "usual" level. */
const MIN_PEERS = 2;

export function assetFeedEnabled(): boolean {
  return Boolean(process.env.ASSETFEED_API_KEY?.trim());
}

/** ASSETFEED_DAYS, or 7 when unset or not a supported number. */
function historyDays(): number {
  const days = Number(process.env.ASSETFEED_DAYS?.trim());
  return ALLOWED_DAYS.includes(days) ? days : DEFAULT_DAYS;
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`AssetFeed HTTP ${status}`);
  }
}

/** The failures the owner of the key can act on, in plain words. */
function keyProblem(error: unknown): string | null {
  const status = error instanceof HttpError ? error.status : 0;
  if (status === 401) return "the API key was rejected";
  if (status === 403) return `the key does not allow ${historyDays()} days of history`;
  if (status === 402 || status === 429) return "the request limit of the key is reached";
  return null;
}

function notice(problem: string): string {
  console.warn(`AssetFeed: ${problem}`);
  return `AssetFeed crowd data is unavailable: ${problem}. Tell the user this in one line.`;
}

interface Asset {
  cls: "crypto" | "stock";
  ticker: string;
}

/** Chart symbol → asset, or null when we would have to guess. Only native
 *  crypto markets and the equities on the `xyz` dex are read. */
function assetFor(symbol: string): Asset | null {
  const pair = symbol.trim().replace(/[-/](USD|USDC)(:USDC)?$/i, "");
  const dex = pair.includes(":") ? pair.split(":")[0] : null;
  const base = baseTicker(pair).replace(/^k(?=[A-Z])/, "").toUpperCase();
  if (!/^[A-Z0-9]{1,15}$/.test(base)) return null;
  if (dex === null) {
    return assetClass(base) === "Crypto" ? { cls: "crypto", ticker: base } : null;
  }
  if (dex === "xyz" && assetClass(pair, dex) === "Stocks") {
    return { cls: "stock", ticker: base };
  }
  return null;
}

async function get(path: string, params: Record<string, string>): Promise<unknown> {
  const res = await fetch(`${BASE}/${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${process.env.ASSETFEED_API_KEY?.trim()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new HttpError(res.status);
  const body = (await res.json()) as { success?: boolean; data?: unknown };
  if (!body.success) throw new Error("AssetFeed request refused");
  return body.data;
}

/** The search is ranked, so the first exact symbol match is the coin a chart
 *  ticker means. Its name is kept to check the chart reply against. */
async function coinName(ticker: string): Promise<string | null> {
  const coins = (await get("search_cryptos", { query: ticker })) as Array<{
    symbol?: string;
    name?: string;
  }>;
  return coins.find((c) => c.symbol?.toUpperCase() === ticker)?.name ?? null;
}

interface Point {
  date: string;
  value: number | null;
}

async function series(
  asset: Asset,
  name: string | null,
  kind: "mentions" | "index",
): Promise<Point[]> {
  const data = (await get("get_chart_data", {
    class: asset.cls,
    identifier: asset.ticker,
    kind,
    days: String(historyDays()),
  })) as {
    asset?: { name?: string };
    series?: Array<{ date?: unknown; value?: unknown }>;
  };
  // The API resolves the symbol itself: never show another coin's numbers.
  if (name !== null && data.asset?.name !== name) {
    throw new Error("AssetFeed answered for another coin");
  }
  return (data.series ?? [])
    .filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(String(p.date)))
    .map((p) => ({
      date: String(p.date),
      // null is "too few posts to tell", and must stay distinct from 0.
      value: typeof p.value === "number" && Number.isFinite(p.value) ? p.value : null,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const weekday = (date: string) =>
  ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${date}T00:00:00Z`).getUTCDay()];
const isWeekend = (date: string) => ["Sat", "Sun"].includes(weekday(date));
const num = (n: number) => Math.round(n).toLocaleString("en-US");

/** The earlier days a day can fairly be compared with. Equities are talked
 *  about far less at weekends, so for them a weekday is measured against
 *  weekdays and a weekend day against weekend days. */
function baseline(points: Point[], asset: Asset) {
  const latest = points[points.length - 1];
  const stock = asset.cls === "stock";
  const peers = points
    .slice(0, -1)
    .filter((p) => !stock || isWeekend(p.date) === isWeekend(latest.date))
    .flatMap((p) => (p.value === null ? [] : [p.value]));
  const kind = !stock ? "days" : isWeekend(latest.date) ? "weekend days" : "weekdays";
  const usual =
    peers.length >= MIN_PEERS ? peers.reduce((s, v) => s + v, 0) / peers.length : null;
  return { latest, kind, usual, count: peers.length };
}

const tooFew = (kind: string) =>
  `no usual level (fewer than ${MIN_PEERS} earlier ${kind} to compare with)`;

function mentionsLine(points: Point[], asset: Asset): string | null {
  const known = points.filter((p) => p.value !== null);
  if (!known.length) return null;
  const { latest, kind, usual, count } = baseline(known, asset);
  const compared =
    usual === null
      ? tooFew(kind)
      : usual === 0
        ? `after none on ${count} earlier ${kind}`
        : `${(latest.value! / usual).toFixed(2)}x the average of ${num(usual)} over ${count} earlier ${kind}`;
  return `Mentions on ${latest.date} (${weekday(latest.date)}): ${num(latest.value!)}, ${compared}.`;
}

function sentimentLine(points: Point[], asset: Asset): string | null {
  if (points.every((p) => p.value === null)) return null;
  const { latest, kind, usual, count } = baseline(points, asset);
  const day = `Sentiment index on ${latest.date} (${weekday(latest.date)})`;
  const average =
    usual === null ? tooFew(kind) : `average of ${num(usual)} over ${count} earlier ${kind}`;
  if (latest.value === null) {
    return `${day}: no reading (too few posts to tell); ${average}.`;
  }
  const against = usual === null ? average : `against an ${average}`;
  return `${day}: ${num(latest.value)} (0 very bearish, 100 very bullish), ${against}.`;
}

const cache = new Map<string, { at: number; text: string }>();

/** A few dated lines about the asset on a chart, or null when there is no key,
 *  the symbol is not covered, or the API has nothing to say. */
export async function crowdAttention(symbol: string): Promise<string | null> {
  const asset = assetFeedEnabled() ? assetFor(symbol) : null;
  if (!asset) return null;
  const key = `${asset.cls}:${asset.ticker}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;

  try {
    const name = asset.cls === "crypto" ? await coinName(asset.ticker) : null;
    if (asset.cls === "crypto" && !name) return null;
    const [mentions, index] = await Promise.allSettled([
      series(asset, name, "mentions"),
      series(asset, name, "index"),
    ]);
    const lines = [
      mentions.status === "fulfilled" ? mentionsLine(mentions.value, asset) : null,
      index.status === "fulfilled" ? sentimentLine(index.value, asset) : null,
    ].filter(Boolean);
    if (!lines.length) {
      const problem = mentions.status === "rejected" ? keyProblem(mentions.reason) : null;
      return problem ? notice(problem) : null;
    }

    const text = [
      `Crowd attention for ${asset.ticker} (AssetFeed, counted from posts; daily and delayed, not live):`,
      ...lines,
      "Extra context for comparing setups only: not a trading signal, and never a source for entry, stop, target or size.",
    ].join("\n");
    // A half answer is worth asking for again.
    if (mentions.status === "fulfilled" && index.status === "fulfilled") {
      cache.set(key, { at: Date.now(), text });
    }
    return text;
  } catch (error) {
    const problem = keyProblem(error);
    return problem ? notice(problem) : null; // context is a bonus, never a blocker
  }
}
