/**
 * Execution. Simulation only.
 *
 * There is deliberately NO broker code in this file and no network access.
 * Nothing here can place a real order, because there is nothing here that
 * talks to anyone. When a broker is added it goes behind the Broker
 * interface below, and only after being verified in paper/test mode.
 */

import type { BotConfig, PaperOrder, Position, Signal } from "./types";

/**
 * Future adapter boundary. Not implemented, and intentionally not wired up.
 * A real implementation must refuse to act unless its venue reports that it
 * is in paper/sandbox mode.
 */
export interface Broker {
  readonly name: string;
  isPaperMode(): Promise<boolean>;
  placeOrder(order: PaperOrder): Promise<{ orderId: string }>;
}

export class PaperExecution {
  constructor(private readonly cfg: BotConfig) {}

  readonly venue = "local-simulation";

  buy(signal: Signal, quantity: number, reason: string): { order: PaperOrder; position: Position } {
    const price = signal.price;
    const notional = quantity * price;
    const cost = notional * (this.cfg.costPctPerSide / 100);
    const order: PaperOrder = {
      symbol: signal.symbol, side: "BUY", quantity, price, notional, cost,
      time: signal.barTime, reason,
    };
    const position: Position = {
      symbol: signal.symbol,
      entryTime: signal.barTime,
      entryPrice: price,
      quantity,
      stopPrice: signal.stopPrice ?? price * (1 - this.cfg.maxStopPct / 100),
      takeProfitPrice: signal.takeProfitPrice ?? price * (1 + this.cfg.takeProfitPct / 100),
    };
    return { order, position };
  }

  sell(position: Position, price: number, time: number, reason: string): PaperOrder {
    const notional = position.quantity * price;
    return {
      symbol: position.symbol, side: "SELL", quantity: position.quantity,
      price, notional, cost: notional * (this.cfg.costPctPerSide / 100),
      time, reason,
    };
  }

  /** Net percent return of a round trip, after both legs of cost. */
  netPct(entryPrice: number, exitPrice: number): number {
    const gross = (exitPrice / entryPrice - 1) * 100;
    return gross - 2 * this.cfg.costPctPerSide;
  }
}
