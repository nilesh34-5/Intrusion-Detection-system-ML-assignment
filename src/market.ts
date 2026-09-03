/**
 * Market data. Read-only public endpoints, no API keys, no authentication.
 *
 * Candles come from Yahoo's public chart endpoint as DAILY bars and are
 * resampled to weekly here, using the same convention as the Python scanner:
 * a week is [Monday, next Monday) and is labelled with its opening Monday.
 * The in-progress week is dropped before anything downstream sees it, which
 * is what keeps the strategy free of lookahead.
 */

import { promises as fs } from "fs";
import * as path from "path";
import type { Candle } from "./types";
import { BROKER, DATA_SOURCE, DOTENV_PATH } from "./config";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const NSE_NIFTY500 =
  "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv";
const CACHE_DIR = ".cache";

export class MarketDataError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = "MarketDataError";
  }
}

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/122.0 Safari/537.36",
  Accept: "text/csv,application/json,text/plain,*/*",
  "Accept-Language": "en-US,en;q=0.9",
};

async function getText(url: string, headers: Record<string, string> = {}): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { ...BROWSER_HEADERS, ...headers } });
  } catch (err) {
    const host = new URL(url).host;
    throw new MarketDataError(
      `Could not reach ${host}. Check your network connection or proxy. ` +
        `This bot only reads public endpoints, so no credentials are involved.`,
      err
    );
  }
  if (!res.ok) {
    throw new MarketDataError(
      `${new URL(url).host} returned HTTP ${res.status} ${res.statusText}.`
    );
  }
  return res.text();
}

/* ------------------------------------------------------------------ */
/* Universe                                                            */
/* ------------------------------------------------------------------ */

/**
 * NIFTY 500 constituents from NSE's own published list, cached locally for a
 * week. NSE only serves the CSV after a visit to the main site sets cookies,
 * so warm the session first.
 */
export async function loadNifty500(refresh = false): Promise<string[]> {
  const cacheFile = path.join(CACHE_DIR, "nifty500.csv");

  if (!refresh) {
    try {
      const stat = await fs.stat(cacheFile);
      const ageDays = (Date.now() - stat.mtimeMs) / 86_400_000;
      if (ageDays < 7) {
        return parseSymbolCsv(await fs.readFile(cacheFile, "utf8"));
      }
    } catch {
      /* no cache yet - fall through to download */
    }
  }

  try {
    await getText("https://www.nseindia.com").catch(() => "");
    const csv = await getText(NSE_NIFTY500, {
      Referer: "https://www.nseindia.com/market-data/live-equity-market",
    });
    const symbols = parseSymbolCsv(csv);
    if (symbols.length === 0) throw new MarketDataError("NSE list parsed to zero symbols.");
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(cacheFile, csv, "utf8");
    return symbols;
  } catch (err) {
    try {
      return parseSymbolCsv(await fs.readFile(cacheFile, "utf8"));
    } catch {
      throw new MarketDataError(
        `Could not download the NIFTY 500 list from NSE and no cache exists.\n` +
          `  NSE blocks many datacentre and VPN addresses - try a home connection,\n` +
          `  or pass your own list with --symbols-file <path> (one symbol per line).`,
        err
      );
    }
  }
}

function parseSymbolCsv(csv: string): string[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = (lines[0] ?? "").split(",").map((h) => h.trim().toLowerCase());
  const idx = header.findIndex((h) => h.includes("symbol"));
  if (idx < 0) return [];
  const out = new Set<string>();
  for (const line of lines.slice(1)) {
    const cell = splitCsvLine(line)[idx];
    const sym = (cell ?? "").trim().toUpperCase();
    if (sym && sym !== "NAN") out.add(sym);
  }
  return [...out].sort();
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/* ------------------------------------------------------------------ */
/* Candles                                                             */
/* ------------------------------------------------------------------ */

interface YahooChart {
  chart: {
    result?: Array<{
      timestamp?: number[];
      indicators: {
        quote: Array<{
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
          volume?: (number | null)[];
        }>;
        adjclose?: Array<{ adjclose?: (number | null)[] }>;
      };
    }>;
    error?: { code: string; description: string } | null;
  };
}

/** Daily candles for an NSE symbol. `symbol` is the bare NSE code, e.g. "RELIANCE". */
export async function fetchDailyCandles(symbol: string, years: number): Promise<Candle[]> {
  const end = Math.floor(Date.now() / 1000);
  const start = end - Math.ceil(years * 365.25 * 86_400);
  const url =
    `${YAHOO_CHART}/${encodeURIComponent(symbol)}.NS` +
    `?interval=1d&period1=${start}&period2=${end}&events=div%2Csplit`;

  const raw = await getText(url);
  let parsed: YahooChart;
  try {
    parsed = JSON.parse(raw) as YahooChart;
  } catch (err) {
    throw new MarketDataError(`Malformed JSON from Yahoo for ${symbol}.`, err);
  }
  if (parsed.chart.error) {
    throw new MarketDataError(
      `Yahoo rejected ${symbol}: ${parsed.chart.error.description}`
    );
  }
  const res = parsed.chart.result?.[0];
  if (!res || !res.timestamp) return [];

  const q = res.indicators.quote[0];
  const adj = res.indicators.adjclose?.[0]?.adjclose;
  if (!q) return [];

  const out: Candle[] = [];
  for (let i = 0; i < res.timestamp.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    const v = q.volume?.[i], t = res.timestamp[i];
    if (t == null || o == null || h == null || l == null || c == null) continue;
    out.push({
      time: t * 1000,
      open: o, high: h, low: l, close: c,
      adjClose: adj?.[i] ?? c,
      volume: v ?? 0,
    });
  }
  return out;
}

/** Monday 00:00 UTC of the week containing `ms`. */
function weekStart(ms: number): number {
  const d = new Date(ms);
  const day = d.getUTCDay();               // 0 Sun .. 6 Sat
  const back = day === 0 ? 6 : day - 1;    // days since Monday
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back);
}

/**
 * Daily -> weekly. Bins are [Monday, next Monday) labelled by the Monday.
 * The final bin is dropped unless the week looks complete, so an in-progress
 * week can never produce a signal.
 */
export function toWeekly(daily: Candle[]): Candle[] {
  if (daily.length === 0) return [];
  const buckets = new Map<number, Candle[]>();
  for (const c of daily) {
    const k = weekStart(c.time);
    const arr = buckets.get(k);
    if (arr) arr.push(c);
    else buckets.set(k, [c]);
  }

  const weeks: Candle[] = [];
  for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
    const days = buckets.get(key)!;
    const first = days[0]!;
    const last = days[days.length - 1]!;
    weeks.push({
      time: key,
      open: first.open,
      high: Math.max(...days.map((d) => d.high)),
      low: Math.min(...days.map((d) => d.low)),
      close: last.close,
      adjClose: last.adjClose,
      volume: days.reduce((s, d) => s + d.volume, 0),
    });
  }

  // Drop the in-progress week: the last daily bar has not reached Friday.
  const lastDaily = daily[daily.length - 1]!.time;
  const lastWeek = weeks[weeks.length - 1];
  if (lastWeek && lastDaily < lastWeek.time + 4 * 86_400_000) weeks.pop();
  return weeks;
}

/* ------------------------------------------------------------------ */
/* OpenAlgo as a data source (local, read-only)                        */
/* ------------------------------------------------------------------ */

/**
 * Daily candles from a locally running OpenAlgo instance.
 *
 * Uses POST /api/v1/history with interval "D". Daily rather than "W" on
 * purpose: OpenAlgo's own intervals endpoint reports that weekly support
 * varies by broker, so we ask for the interval every broker has and resample
 * here with the same convention used for Yahoo.
 *
 * This is a READ of price history. It cannot place an order.
 */
export async function fetchDailyCandlesOpenAlgo(symbol: string, years: number): Promise<Candle[]> {
  if (!BROKER.apiKey) {
    throw new MarketDataError(
      "Data source is OpenAlgo but OPENALGO_API_KEY is not set.\n" +
        (DOTENV_PATH
          ? `  Found .env at ${DOTENV_PATH} but the key line is empty.`
          : "  No .env file found. Run: copy .env.example .env, then edit it.") +
        "\n  Or switch source with: --source yahoo"
    );
  }
  const end = new Date();
  const start = new Date(end.getTime() - Math.ceil(years * 365.25 * 86_400_000));
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  const url = `${BROKER.host.replace(/\/$/, "")}/api/v1/history`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apikey: BROKER.apiKey, symbol, exchange: "NSE",
        interval: "D", start_date: ymd(start), end_date: ymd(end),
      }),
    });
  } catch (err) {
    throw new MarketDataError(
      `Could not reach OpenAlgo at ${BROKER.host}. Is it running? ` +
        `Start it with \`uv run app.py\` in your openalgo folder.`,
      err
    );
  }
  if (!res.ok) throw new MarketDataError(`OpenAlgo returned HTTP ${res.status} for /api/v1/history.`);

  const body = (await res.json()) as {
    status?: string;
    data?: Array<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number }>;
    message?: string;
  };
  if (body.status !== "success" || !Array.isArray(body.data)) {
    throw new MarketDataError(`OpenAlgo history failed for ${symbol}: ${body.message ?? "unexpected response"}`);
  }

  return body.data
    .filter((r) => r && Number.isFinite(r.close))
    .map((r) => ({
      time: r.timestamp * 1000,
      open: r.open, high: r.high, low: r.low, close: r.close,
      // OpenAlgo history is not split/dividend adjusted, so indicators run on
      // the raw close here. See the README note on corporate actions.
      adjClose: r.close,
      volume: r.volume ?? 0,
    }))
    .sort((a, b) => a.time - b.time);
}

/** Daily candles from whichever source is configured. */
export async function fetchDaily(symbol: string, years: number): Promise<Candle[]> {
  return DATA_SOURCE === "openalgo"
    ? fetchDailyCandlesOpenAlgo(symbol, years)
    : fetchDailyCandles(symbol, years);
}

export async function fetchWeeklyCandles(symbol: string, years: number): Promise<Candle[]> {
  return toWeekly(await fetchDaily(symbol, years));
}
