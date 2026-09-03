/**
 * THE ONE PLACE TO CHANGE SETTINGS.
 *
 * Edit the values below, or override any of them with environment variables
 * (see .env.example). Command-line flags beat both.
 *
 * Nothing here is a secret. The only secret this project can read is
 * OPENALGO_API_KEY, and that is used exclusively by the read-only
 * `broker:check` command - never by the strategy, never written to disk.
 */

import { readFileSync } from "fs";
import * as path from "path";
import type { BotConfig } from "./types";

/**
 * Minimal .env loader. Node does not read .env files on its own and this
 * project has no runtime dependencies, so we parse it here.
 *
 * Real environment variables always win, so `set KEY=... && npm run ...`
 * overrides the file. Values are never logged.
 */
function loadDotEnv(): string | undefined {
  for (const dir of [process.cwd(), path.resolve(__dirname, "..")]) {
    const file = path.join(dir, ".env");
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (val.length >= 2 &&
          ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
        val = val.slice(1, -1);
      }
      if (key && val !== "" && process.env[key] === undefined) process.env[key] = val;
    }
    return file;
  }
  return undefined;
}

/** Absolute path of the .env that was loaded, or undefined if none was found. */
export const DOTENV_PATH = loadDotEnv();

const envNum = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

const envList = (name: string): string[] => {
  const raw = process.env[name];
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
};

export const DEFAULT_CONFIG: BotConfig = {
  // ---- universe -----------------------------------------------------
  /** Empty = download the full NIFTY 500 list from NSE. */
  symbols: envList("BOT_SYMBOLS"),
  /** Years of history to pull per symbol. */
  years: envNum("BOT_YEARS", 5),

  // ---- indicator ----------------------------------------------------
  macdFast: envNum("BOT_MACD_FAST", 12),
  macdSlow: envNum("BOT_MACD_SLOW", 26),
  macdSignal: envNum("BOT_MACD_SIGNAL", 9),
  /** "sma" matches the ChrisMoody variant; "ema" is the classic MACD. */
  signalMaType: (process.env.BOT_SIGNAL_MA === "ema" ? "ema" : "sma"),

  // ---- entry filters -------------------------------------------------
  minPrice: envNum("BOT_MIN_PRICE", 50),
  minTurnoverCr: envNum("BOT_MIN_TURNOVER_CR", 3),
  turnoverLen: envNum("BOT_TURNOVER_LEN", 20),

  // ---- exits ---------------------------------------------------------
  takeProfitPct: envNum("BOT_TP_PCT", 15),
  pivotLeft: envNum("BOT_PIVOT_LEFT", 4),
  pivotRight: envNum("BOT_PIVOT_RIGHT", 2),
  stopFallbackLen: envNum("BOT_STOP_FALLBACK_LEN", 20),
  maxStopPct: envNum("BOT_MAX_STOP_PCT", 15),
  minStopPct: envNum("BOT_MIN_STOP_PCT", 2),

  // ---- risk ----------------------------------------------------------
  capital: envNum("BOT_CAPITAL", 400_000),
  maxConcurrentPositions: envNum("BOT_MAX_POSITIONS", 5),
  allocationPct: envNum("BOT_ALLOCATION_PCT", 20),
  maxPositionValue: envNum("BOT_MAX_POSITION_VALUE", 80_000),

  // ---- costs ---------------------------------------------------------
  /** 0.15% per side = 0.30% round trip: STT both legs, brokerage, GST, stamp. */
  costPctPerSide: envNum("BOT_COST_PCT_PER_SIDE", 0.15),
};

/**
 * Where candles come from.
 *   "openalgo" your local OpenAlgo instance, read-only history endpoint (DEFAULT)
 *   "yahoo"    public Yahoo chart endpoint, no key needed
 *
 * OpenAlgo is the default because the broker is already connected to it: the
 * data matches what you would actually trade on, and it is served from
 * 127.0.0.1 so no external network is involved.
 * Override with BOT_DATA_SOURCE or --source.
 */
export let DATA_SOURCE: "yahoo" | "openalgo" =
  process.env.BOT_DATA_SOURCE === "yahoo" ? "yahoo" : "openalgo";

export function setDataSource(src: "yahoo" | "openalgo"): void {
  DATA_SOURCE = src;
}

/** Read-only broker settings. Used by `broker:check` and the OpenAlgo data source. */
export const BROKER = {
  host: process.env.OPENALGO_HOST ?? "http://127.0.0.1:5000",
  /** Never logged, never written to disk, never sent anywhere but the host above. */
  apiKey: process.env.OPENALGO_API_KEY ?? "",
};
