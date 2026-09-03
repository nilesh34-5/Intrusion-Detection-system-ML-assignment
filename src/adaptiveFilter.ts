/**
 * Adaptive filter. The only place memory is allowed to change a decision.
 *
 * It answers three questions before an entry, exactly as specified:
 *   1. Has this symbol lost on a similar setup before?
 *   2. Does learnings.md warn about this setup?
 *   3. Is this signal repeating a known bad trade?
 *
 * It can only ever BLOCK AN ENTRY. It is never consulted for exits: refusing
 * to sell because memory dislikes the setup would trap capital in a losing
 * position, which is the opposite of risk control.
 */

import { Memory } from "./memory";
import type { MemoryVerdict, SetupSignature, Signal } from "./types";

export interface AdaptiveOptions {
  /** Prior real losses on the same symbol+signature needed to block. */
  minSymbolLosses: number;
}

export const DEFAULT_ADAPTIVE: AdaptiveOptions = { minSymbolLosses: 2 };

export function consultMemory(
  signal: Signal,
  crossZone: SetupSignature["crossZone"],
  memory: Memory,
  opts: AdaptiveOptions = DEFAULT_ADAPTIVE
): MemoryVerdict {
  if (signal.kind !== "BUY") {
    return { allow: true, reason: "Memory is only consulted before opening a position." };
  }

  const sig: SetupSignature = { symbol: signal.symbol, crossZone };
  const signature = Memory.signatureOf(sig);

  // 1. Has this symbol lost on a similar setup before?
  const priorLosses = memory.priorLossesForSymbol(sig);
  if (priorLosses.length >= opts.minSymbolLosses) {
    const avg = priorLosses.reduce((s, r) => s + (typeof r.pnl === "number" ? r.pnl : 0), 0) / priorLosses.length;
    return {
      allow: false,
      matchedKey: Memory.symbolKey(sig),
      reason: `${signal.symbol} has already lost ${priorLosses.length} time(s) on a MACD cross ${crossZone} (average INR ${avg.toFixed(2)} per loss). This is the same setup, so it is being skipped.`,
    };
  }

  // 2. Does learnings.md warn about this setup?
  const lesson = memory.findLesson(sig);
  if (lesson) {
    return {
      allow: false,
      matchedKey: lesson.key,
      reason: `learnings.md warns about ${signature}: ${lesson.text}`,
    };
  }

  // 3. Nothing matched.
  if (priorLosses.length === 1) {
    return {
      allow: true,
      reason: `${signal.symbol} lost once before on a cross ${crossZone}, which is not yet enough to call it a pattern. Allowing, and watching.`,
    };
  }
  return {
    allow: true,
    reason: `No prior loss recorded for ${signal.symbol} on a MACD cross ${crossZone}, and no lesson warns about it.`,
  };
}
