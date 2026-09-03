/**
 * Strategy: weekly MACD crossover, long only.
 * Pure functions. Decides only - never places or simulates anything.
 *
 * Entry : MACD(12,26) crosses above its 9-period SMA signal line, on a
 *         completed bar, with price and turnover filters passed.
 * Exit  : close <= swing-low stop, OR close >= entry x 1.15, OR MACD
 *         crosses below the signal line. First match wins.
 */

import type { BotConfig, Candle, Position, Signal } from "./types";

export function ema(values: number[], period: number): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(values.length).fill(undefined);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  let prev = values[0]!;
  out[0] = prev;
  for (let i = 1; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function sma(values: (number | undefined)[], period: number): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(values.length).fill(undefined);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === undefined) { sum = 0; count = 0; continue; }
    sum += v; count++;
    const drop = values[i - period];
    if (count > period && drop !== undefined) { sum -= drop; count--; }
    if (count === period) out[i] = sum / period;
  }
  return out;
}

export interface MacdSeries {
  macd: (number | undefined)[];
  signal: (number | undefined)[];
}

export function macdSeries(candles: Candle[], cfg: BotConfig): MacdSeries {
  const src = candles.map((c) => c.adjClose);
  const fast = ema(src, cfg.macdFast);
  const slow = ema(src, cfg.macdSlow);
  const macd = src.map((_, i) => {
    const f = fast[i], s = slow[i];
    return f === undefined || s === undefined ? undefined : f - s;
  });
  const signal =
    cfg.signalMaType === "ema"
      ? ema(macd.map((v) => v ?? 0), cfg.macdSignal).map((v, i) =>
          macd[i] === undefined ? undefined : v
        )
      : sma(macd, cfg.macdSignal);
  return { macd, signal };
}

/** Rolling mean of close x volume, expressed in INR crore. */
export function turnoverCrSeries(candles: Candle[], len: number): (number | undefined)[] {
  const vals = candles.map((c) => c.close * c.volume);
  const out: (number | undefined)[] = new Array(candles.length).fill(undefined);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i]!;
    if (i >= len) sum -= vals[i - len]!;
    if (i >= len - 1) out[i] = sum / len / 1e7;
  }
  return out;
}

/**
 * Most recent CONFIRMED pivot low at or before index `i`.
 * A pivot at j needs `left` lower bars before and `right` after it, so it is
 * only knowable at j+right. That delay is what keeps this lookahead-free.
 */
export function lastConfirmedPivotLow(
  candles: Candle[], i: number, left: number, right: number
): number | undefined {
  for (let j = i - right; j >= left; j--) {
    const pivot = candles[j];
    if (!pivot) continue;
    let ok = true;
    for (let k = j - left; k <= j + right; k++) {
      if (k === j) continue;
      const other = candles[k];
      if (!other) { ok = false; break; }
      if (other.low < pivot.low) { ok = false; break; }
    }
    if (ok) return pivot.low;
  }
  return undefined;
}

export function stopForEntry(
  candles: Candle[], i: number, entryPrice: number, cfg: BotConfig
): number {
  let base = lastConfirmedPivotLow(candles, i, cfg.pivotLeft, cfg.pivotRight);
  if (base === undefined) {
    const from = Math.max(0, i - cfg.stopFallbackLen + 1);
    base = Math.min(...candles.slice(from, i + 1).map((c) => c.low));
  }
  const nearest = entryPrice * (1 - cfg.minStopPct / 100);
  const farthest = entryPrice * (1 - cfg.maxStopPct / 100);
  return Math.max(Math.min(base, nearest), farthest);
}

function crossedUp(a: (number | undefined)[], b: (number | undefined)[], i: number): boolean {
  const a0 = a[i - 1], b0 = b[i - 1], a1 = a[i], b1 = b[i];
  if (a0 === undefined || b0 === undefined || a1 === undefined || b1 === undefined) return false;
  return a1 > b1 && a0 <= b0;
}

function crossedDown(a: (number | undefined)[], b: (number | undefined)[], i: number): boolean {
  const a0 = a[i - 1], b0 = b[i - 1], a1 = a[i], b1 = b[i];
  if (a0 === undefined || b0 === undefined || a1 === undefined || b1 === undefined) return false;
  return a1 < b1 && a0 >= b0;
}

const inr = (n: number) => n.toFixed(2);

/**
 * Decide on bar `i`, which must be a completed bar.
 * Returns BUY / SELL / HOLD, always with a plain-English reason.
 */
export function evaluate(
  symbol: string,
  candles: Candle[],
  i: number,
  position: Position | null,
  cfg: BotConfig,
  series?: { macd: MacdSeries; turnover: (number | undefined)[] }
): Signal {
  const s = series ?? {
    macd: macdSeries(candles, cfg),
    turnover: turnoverCrSeries(candles, cfg.turnoverLen),
  };
  const bar = candles[i]!;
  const base = {
    symbol,
    barTime: bar.time,
    price: bar.close,
    macd: s.macd.macd[i],
    signalLine: s.macd.signal[i],
    turnoverCr: s.turnover[i],
  };

  if (position) {
    if (bar.close <= position.stopPrice) {
      return { ...base, kind: "SELL",
        reason: `Weekly close ${inr(bar.close)} fell to or below the stop at ${inr(position.stopPrice)} (set from the swing low at entry).` };
    }
    if (bar.close >= position.takeProfitPrice) {
      return { ...base, kind: "SELL",
        reason: `Weekly close ${inr(bar.close)} reached the ${cfg.takeProfitPct}% take-profit at ${inr(position.takeProfitPrice)}.` };
    }
    if (crossedDown(s.macd.macd, s.macd.signal, i)) {
      return { ...base, kind: "SELL",
        reason: `MACD crossed below its signal line, so the move that triggered this position has turned.` };
    }
    return { ...base, kind: "HOLD",
      reason: `Holding. Close ${inr(bar.close)} is between the stop ${inr(position.stopPrice)} and the target ${inr(position.takeProfitPrice)}, and MACD is still above its signal line.` };
  }

  if (!crossedUp(s.macd.macd, s.macd.signal, i)) {
    return { ...base, kind: "HOLD", reason: `No fresh MACD crossover on this bar.` };
  }
  if (bar.close < cfg.minPrice) {
    return { ...base, kind: "HOLD",
      reason: `MACD crossed up, but the close ${inr(bar.close)} is below the ${inr(cfg.minPrice)} minimum price filter.` };
  }
  const turn = s.turnover[i];
  if (turn === undefined || turn < cfg.minTurnoverCr) {
    return { ...base, kind: "HOLD",
      reason: `MACD crossed up, but ${cfg.turnoverLen}-week average turnover ${turn === undefined ? "could not be computed" : turn.toFixed(2) + " Cr"} is under the ${cfg.minTurnoverCr} Cr liquidity floor.` };
  }

  const stopPrice = stopForEntry(candles, i, bar.close, cfg);
  const takeProfitPrice = bar.close * (1 + cfg.takeProfitPct / 100);
  const zone = (s.macd.macd[i] ?? 0) > 0 ? "above" : "below";
  return { ...base, kind: "BUY", stopPrice, takeProfitPrice,
    reason: `MACD crossed above its signal line ${zone} the zero line, with turnover ${turn.toFixed(2)} Cr. Stop ${inr(stopPrice)} (${((1 - stopPrice / bar.close) * 100).toFixed(1)}% away), target ${inr(takeProfitPrice)}.` };
}
