/** Shared types. No broker types here on purpose - see execution.ts. */

export interface Candle {
  /** Bar open time, UTC ms. For weekly bars this is that week's Monday. */
  time: number;
  open: number;
  high: number;
  low: number;
  /** Raw close - the price actually traded. Used for orders and filters. */
  close: number;
  /** Split/dividend-adjusted close. Used for indicators. */
  adjClose: number;
  volume: number;
}

export type SignalKind = "BUY" | "SELL" | "HOLD";

export interface Signal {
  kind: SignalKind;
  symbol: string;
  /** Bar the decision was made on (a completed bar, never the live one). */
  barTime: number;
  price: number;
  /** Plain English. Always populated, including for HOLD. */
  reason: string;
  /** Populated on BUY so risk and execution can carry them forward. */
  stopPrice?: number;
  takeProfitPrice?: number;
  /** Diagnostics for the scan funnel. */
  macd?: number;
  signalLine?: number;
  turnoverCr?: number;
}

export type RiskVerdict = "APPROVE" | "SKIP";

export interface RiskDecision {
  verdict: RiskVerdict;
  quantity: number;
  notional: number;
  /** Plain English. Always populated. */
  reason: string;
}

export interface PaperOrder {
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  notional: number;
  /** Simulated cost for this leg. */
  cost: number;
  time: number;
  reason: string;
}

export interface Position {
  symbol: string;
  entryTime: number;
  entryPrice: number;
  quantity: number;
  stopPrice: number;
  takeProfitPrice: number;
}

export interface ClosedTrade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  barsHeld: number;
  exitReason: string;
  /** Percent, after both legs of cost. */
  netPct: number;
  netInr: number;
  /** Was the MACD cross above or below the zero line at entry. */
  crossZone: "above zero" | "below zero";
}

export interface ReplaySummary {
  symbolsScanned: number;
  symbolsWithData: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalNetPct: number;
  totalNetInr: number;
  profitFactor: number;
  maxDrawdownPct: number;
  avgWinPct: number;
  avgLossPct: number;
  avgBarsHeld: number;
  exitBreakdown: Record<string, number>;
}

export interface BotConfig {
  // universe / data
  symbols: string[];
  years: number;
  // indicator
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  signalMaType: "sma" | "ema";
  // entry filters
  minPrice: number;
  minTurnoverCr: number;
  turnoverLen: number;
  // exits
  takeProfitPct: number;
  pivotLeft: number;
  pivotRight: number;
  stopFallbackLen: number;
  maxStopPct: number;
  minStopPct: number;
  // risk
  capital: number;
  maxConcurrentPositions: number;
  allocationPct: number;
  /** Optional fixed quantity. When set it overrides allocation sizing. */
  fixedQuantity?: number;
  maxPositionValue: number;
  // costs
  costPctPerSide: number;
}

/* ------------------------------------------------------------------ */
/* Memory                                                              */
/* ------------------------------------------------------------------ */

export type LedgerAction = "BUY" | "SELL" | "SKIP";
export type LedgerMode = "raw" | "memory";
export type LedgerOutcome = "WIN" | "LOSS" | "OPEN" | "";

export interface LedgerRow {
  timestamp: string;
  symbol: string;
  action: LedgerAction;
  price: number;
  quantity: number;
  reason: string;
  mode: LedgerMode;
  outcome: LedgerOutcome;
  pnl: number | "";
}

/**
 * A setup signature is what "a similar setup" means. Two trades share a
 * signature when they were entered under the same observable conditions.
 * Deliberately coarse - a signature so specific that it never repeats
 * teaches nothing.
 */
export interface SetupSignature {
  symbol: string;
  crossZone: "above zero" | "below zero";
}

export interface Learning {
  /** Stable key so a lesson can be found and updated rather than duplicated. */
  key: string;
  scope: "symbol" | "global";
  signature: string;
  losses: number;
  samples: number;
  avgNetPct: number;
  text: string;
}

export interface MemoryVerdict {
  allow: boolean;
  /** Plain English, always populated. */
  reason: string;
  /** Which lesson triggered a block, when one did. */
  matchedKey?: string;
}
