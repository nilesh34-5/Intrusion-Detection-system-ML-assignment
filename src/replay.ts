/**
 * Historical replay over real candles.
 *
 * Walks completed weekly bars in order, asking the strategy for a decision on
 * each one, passing BUY signals through risk, and simulating fills. It never
 * looks at a bar the strategy has not reached.
 */

import { PaperExecution } from "./execution";
import { assess } from "./risk";
import { evaluate, macdSeries, turnoverCrSeries } from "./strategy";
import type { BotConfig, Candle, ClosedTrade, Position, ReplaySummary } from "./types";

export function replaySymbol(
  symbol: string, candles: Candle[], cfg: BotConfig
): ClosedTrade[] {
  const warmup = Math.max(cfg.macdSlow + cfg.macdSignal, cfg.turnoverLen, cfg.stopFallbackLen) + 2;
  if (candles.length <= warmup + 2) return [];

  const series = { macd: macdSeries(candles, cfg), turnover: turnoverCrSeries(candles, cfg.turnoverLen) };
  const exec = new PaperExecution(cfg);
  const trades: ClosedTrade[] = [];

  let position: Position | null = null;
  let entryIndex = -1;
  let entryZone: "above zero" | "below zero" = "above zero";

  for (let i = warmup; i < candles.length - 1; i++) {
    const signal = evaluate(symbol, candles, i, position, cfg, series);
    const fill = candles[i + 1]!;          // decide on close of i, fill at open of i+1

    if (position && signal.kind === "SELL") {
      const netPct = exec.netPct(position.entryPrice, fill.open);
      trades.push({
        symbol,
        entryTime: position.entryTime,
        exitTime: fill.time,
        entryPrice: position.entryPrice,
        exitPrice: fill.open,
        quantity: position.quantity,
        barsHeld: i + 1 - entryIndex,
        exitReason: shortReason(signal.reason),
        netPct,
        netInr: (netPct / 100) * position.quantity * position.entryPrice,
        crossZone: entryZone,
      });
      position = null;
      continue;
    }

    if (!position && signal.kind === "BUY") {
      const decision = assess(signal, [], cfg);
      if (decision.verdict !== "APPROVE") continue;
      const entrySignal = { ...signal, price: fill.open };
      const stopScale = fill.open / signal.price;
      entrySignal.stopPrice = (signal.stopPrice ?? 0) * stopScale;
      entrySignal.takeProfitPrice = fill.open * (1 + cfg.takeProfitPct / 100);
      const { position: p } = exec.buy(entrySignal, decision.quantity, decision.reason);
      position = p;
      entryIndex = i + 1;
      entryZone = (signal.macd ?? 0) > 0 ? "above zero" : "below zero";
    }
  }

  // Close anything still open at the end of the data, so every trade is measurable.
  if (position) {
    const last = candles[candles.length - 1]!;
    const netPct = exec.netPct(position.entryPrice, last.close);
    trades.push({
      symbol,
      entryTime: position.entryTime,
      exitTime: last.time,
      entryPrice: position.entryPrice,
      exitPrice: last.close,
      quantity: position.quantity,
      barsHeld: candles.length - 1 - entryIndex,
      exitReason: "still open at end of data",
      netPct,
      netInr: (netPct / 100) * position.quantity * position.entryPrice,
      crossZone: entryZone,
    });
  }

  return trades;
}

function shortReason(reason: string): string {
  if (reason.includes("stop at")) return "stop";
  if (reason.includes("take-profit")) return "take profit";
  if (reason.includes("crossed below")) return "MACD cross down";
  return "other";
}

export function summarise(
  trades: ClosedTrade[], symbolsScanned: number, symbolsWithData: number
): ReplaySummary {
  const wins = trades.filter((t) => t.netPct > 0);
  const losses = trades.filter((t) => t.netPct <= 0);
  const grossWin = wins.reduce((s, t) => s + t.netPct, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPct, 0));

  // Equity curve across trades in exit order, for drawdown.
  let equity = 1;
  let peak = 1;
  let maxDd = 0;
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    equity *= 1 + t.netPct / 100;
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, (equity / peak - 1) * 100);
  }

  const exitBreakdown: Record<string, number> = {};
  for (const t of trades) exitBreakdown[t.exitReason] = (exitBreakdown[t.exitReason] ?? 0) + 1;

  return {
    symbolsScanned,
    symbolsWithData,
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    totalNetPct: (equity - 1) * 100,
    totalNetInr: trades.reduce((s, t) => s + t.netInr, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : Number.POSITIVE_INFINITY,
    maxDrawdownPct: maxDd,
    avgWinPct: wins.length ? grossWin / wins.length : 0,
    avgLossPct: losses.length ? -grossLoss / losses.length : 0,
    avgBarsHeld: trades.length ? trades.reduce((s, t) => s + t.barsHeld, 0) / trades.length : 0,
    exitBreakdown,
  };
}

export interface WeakSetup {
  label: string;
  count: number;
  avgNetPct: number;
}

/**
 * Look for loss patterns that actually repeat. Returns an empty list when
 * nothing repeats - the caller says so plainly rather than inventing a finding.
 */
export function findRepeatedWeakSetups(trades: ClosedTrade[], minOccurrences = 3): WeakSetup[] {
  const losses = trades.filter((t) => t.netPct <= 0);
  const groups = new Map<string, number[]>();

  const add = (label: string, pct: number) => {
    const arr = groups.get(label);
    if (arr) arr.push(pct);
    else groups.set(label, [pct]);
  };

  for (const t of losses) {
    add(`entry with MACD ${t.crossZone}`, t.netPct);
    add(`exit by ${t.exitReason}`, t.netPct);
    add(t.barsHeld <= 2 ? "closed within 2 bars" : "held more than 2 bars", t.netPct);
  }

  const out: WeakSetup[] = [];
  for (const [label, pcts] of groups) {
    if (pcts.length >= minOccurrences) {
      out.push({ label, count: pcts.length, avgNetPct: pcts.reduce((a, b) => a + b, 0) / pcts.length });
    }
  }
  return out.sort((a, b) => b.count - a.count);
}
