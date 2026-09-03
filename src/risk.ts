/**
 * Risk. Approves or rejects what the strategy proposes and sizes the order.
 * Knows nothing about data sources or execution.
 */

import type { BotConfig, Position, RiskDecision, Signal } from "./types";

const inr = (n: number) =>
  n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

export function assess(
  signal: Signal,
  openPositions: Position[],
  cfg: BotConfig
): RiskDecision {
  if (signal.kind !== "BUY") {
    return { verdict: "SKIP", quantity: 0, notional: 0,
      reason: `No entry to size - the strategy returned ${signal.kind}.` };
  }

  if (openPositions.some((p) => p.symbol === signal.symbol)) {
    return { verdict: "SKIP", quantity: 0, notional: 0,
      reason: `Already holding ${signal.symbol}. This bot never averages down or adds to an open position.` };
  }

  if (openPositions.length >= cfg.maxConcurrentPositions) {
    return { verdict: "SKIP", quantity: 0, notional: 0,
      reason: `All ${cfg.maxConcurrentPositions} position slots are in use, so this signal cannot be taken.` };
  }

  const price = signal.price;
  if (!(price > 0)) {
    return { verdict: "SKIP", quantity: 0, notional: 0,
      reason: `Price ${price} is not usable for sizing.` };
  }

  const quantity =
    cfg.fixedQuantity !== undefined
      ? cfg.fixedQuantity
      : Math.floor((cfg.capital * (cfg.allocationPct / 100)) / price);

  if (quantity < 1) {
    return { verdict: "SKIP", quantity: 0, notional: 0,
      reason: `Allocation of INR ${inr(cfg.capital * (cfg.allocationPct / 100))} cannot buy even one share at INR ${inr(price)}.` };
  }

  const notional = quantity * price;

  if (notional > cfg.maxPositionValue) {
    return { verdict: "SKIP", quantity, notional,
      reason: `Order of ${quantity} x INR ${inr(price)} = INR ${inr(notional)} exceeds the maximum position value of INR ${inr(cfg.maxPositionValue)}.` };
  }

  return { verdict: "APPROVE", quantity, notional,
    reason: `Approved: ${quantity} shares at INR ${inr(price)} = INR ${inr(notional)}, within the INR ${inr(cfg.maxPositionValue)} cap, using ${openPositions.length + 1} of ${cfg.maxConcurrentPositions} slots.` };
}
