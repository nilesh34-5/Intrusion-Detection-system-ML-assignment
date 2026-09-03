/**
 * Historical replay over real candles.
 *
 * Two paths, deliberately separate:
 *   raw    - the honest baseline. Memory is never consulted. Real outcomes
 *            may be appended to the ledger so the memory path has something
 *            true to learn from.
 *   memory - the same strategy, with adaptiveFilter allowed to skip entries
 *            that repeat a recorded losing setup.
 *
 * Memory is read as it stood BEFORE the run starts. A memory run never learns
 * from its own trades mid-flight; that would be lookahead by another name.
 */

import { consultMemory, DEFAULT_ADAPTIVE } from "./adaptiveFilter";
import { PaperExecution } from "./execution";
import { Memory } from "./memory";
import { assess } from "./risk";
import { evaluate, macdSeries, turnoverCrSeries } from "./strategy";
import type {
  BotConfig, Candle, ClosedTrade, LedgerMode, LedgerRow, Position, ReplaySummary,
} from "./types";

export interface ReplayOptions {
  mode: LedgerMode;
  memory?: Memory;
  /** Collected here, written by the caller once the run finishes. */
  ledger?: LedgerRow[];
}

export interface SymbolReplay {
  trades: ClosedTrade[];
  skipped: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function replaySymbol(
  symbol: string, candles: Candle[], cfg: BotConfig,
  opts: ReplayOptions = { mode: "raw" }
): SymbolReplay {
  const warmup = Math.max(cfg.macdSlow + cfg.macdSignal, cfg.turnoverLen, cfg.stopFallbackLen) + 2;
  if (candles.length <= warmup + 2) return { trades: [], skipped: 0 };

  const series = { macd: macdSeries(candles, cfg), turnover: turnoverCrSeries(candles, cfg.turnoverLen) };
  const exec = new PaperExecution(cfg);
  const trades: ClosedTrade[] = [];
  const ledger = opts.ledger;
  let skipped = 0;

  let position: Position | null = null;
  let entryIndex = -1;
  let entryZone: ClosedTrade["crossZone"] = "above zero";

  for (let i = warmup; i < candles.length - 1; i++) {
    const signal = evaluate(symbol, candles, i, position, cfg, series);
    const fill = candles[i + 1]!;      // decide on close of i, fill at open of i+1

    // ---- exits always execute. Memory is never consulted here. ----
    if (position && signal.kind === "SELL") {
      const netPct = exec.netPct(position.entryPrice, fill.open);
      const netInr = (netPct / 100) * position.quantity * position.entryPrice;
      const reason = shortReason(signal.reason);
      trades.push({
        symbol, entryTime: position.entryTime, exitTime: fill.time,
        entryPrice: position.entryPrice, exitPrice: fill.open,
        quantity: position.quantity, barsHeld: i + 1 - entryIndex,
        exitReason: reason, netPct, netInr, crossZone: entryZone,
      });
      ledger?.push({
        timestamp: iso(fill.time), symbol, action: "SELL",
        price: fill.open, quantity: position.quantity,
        reason: `${reason} | ${Memory.signatureOf({ symbol, crossZone: entryZone })}`,
        mode: opts.mode, outcome: netPct > 0 ? "WIN" : "LOSS", pnl: netInr,
      });
      position = null;
      continue;
    }

    // ---- entries ----
    if (!position && signal.kind === "BUY") {
      const zone: ClosedTrade["crossZone"] = (signal.macd ?? 0) > 0 ? "above zero" : "below zero";

      if (opts.mode === "memory" && opts.memory) {
        const verdict = consultMemory(signal, zone, opts.memory, DEFAULT_ADAPTIVE);
        if (!verdict.allow) {
          skipped++;
          ledger?.push({
            timestamp: iso(candles[i]!.time), symbol, action: "SKIP",
            price: candles[i]!.close, quantity: 0,
            reason: verdict.reason, mode: "memory", outcome: "", pnl: "",
          });
          continue;
        }
      }

      const decision = assess(signal, [], cfg);
      if (decision.verdict !== "APPROVE") continue;

      const stopScale = fill.open / signal.price;
      const entrySignal = {
        ...signal, price: fill.open,
        stopPrice: (signal.stopPrice ?? 0) * stopScale,
        takeProfitPrice: fill.open * (1 + cfg.takeProfitPct / 100),
      };
      const { position: p } = exec.buy(entrySignal, decision.quantity, decision.reason);
      position = p;
      entryIndex = i + 1;
      entryZone = zone;
      ledger?.push({
        timestamp: iso(fill.time), symbol, action: "BUY",
        price: fill.open, quantity: decision.quantity,
        reason: `MACD cross ${zone} | ${Memory.signatureOf({ symbol, crossZone: zone })}`,
        mode: opts.mode, outcome: "OPEN", pnl: "",
      });
    }
  }

  // Close anything still open so every trade is measurable.
  if (position) {
    const last = candles[candles.length - 1]!;
    const netPct = exec.netPct(position.entryPrice, last.close);
    const netInr = (netPct / 100) * position.quantity * position.entryPrice;
    trades.push({
      symbol, entryTime: position.entryTime, exitTime: last.time,
      entryPrice: position.entryPrice, exitPrice: last.close,
      quantity: position.quantity, barsHeld: candles.length - 1 - entryIndex,
      exitReason: "still open at end of data", netPct, netInr, crossZone: entryZone,
    });
    ledger?.push({
      timestamp: iso(last.time), symbol, action: "SELL",
      price: last.close, quantity: position.quantity,
      reason: `end of data | ${Memory.signatureOf({ symbol, crossZone: entryZone })}`,
      mode: opts.mode, outcome: netPct > 0 ? "WIN" : "LOSS", pnl: netInr,
    });
  }

  return { trades, skipped };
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

  let equity = 1, peak = 1, maxDd = 0;
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    equity *= 1 + t.netPct / 100;
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, (equity / peak - 1) * 100);
  }

  const exitBreakdown: Record<string, number> = {};
  for (const t of trades) exitBreakdown[t.exitReason] = (exitBreakdown[t.exitReason] ?? 0) + 1;

  return {
    symbolsScanned, symbolsWithData,
    trades: trades.length, wins: wins.length, losses: losses.length,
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

export interface WeakSetup { label: string; count: number; avgNetPct: number; }

export function findRepeatedWeakSetups(trades: ClosedTrade[], minOccurrences = 3): WeakSetup[] {
  const losses = trades.filter((t) => t.netPct <= 0);
  const groups = new Map<string, number[]>();
  const add = (label: string, pct: number) => {
    const arr = groups.get(label); if (arr) arr.push(pct); else groups.set(label, [pct]);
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
