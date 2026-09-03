/**
 * Two-file memory.
 *
 *   data/ledger.csv    every action the bot took, with real outcomes
 *   data/learnings.md  plain-English lessons derived from those outcomes
 *
 * Rules enforced here:
 *   - Nothing is ever seeded. An empty ledger means an empty memory.
 *   - Lessons are written only from closed trades that actually lost.
 *   - No candle data, no simulated outcomes, no placeholder rows.
 */

import { promises as fs } from "fs";
import * as path from "path";
import type { ClosedTrade, Learning, LedgerRow, SetupSignature } from "./types";

export const DATA_DIR = "data";
export const LEDGER_PATH = path.join(DATA_DIR, "ledger.csv");
export const LEARNINGS_PATH = path.join(DATA_DIR, "learnings.md");

export const LEDGER_HEADER =
  "timestamp,symbol,action,price,quantity,reason,mode,outcome,pnl";

const LEARNINGS_PREAMBLE = `# Learnings

Lessons written by the bot from **real replay outcomes only**. Nothing here is
seeded, assumed, or hand-written. If this file has no lessons, the bot has not
yet seen a losing setup repeat often enough to draw one.

Each lesson carries a machine-readable key so \`adaptiveFilter.ts\` can match a
live signal against it. Delete a lesson to forget it; run \`npm run memory:reset\`
to forget everything.

`;

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

function csvEscape(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function csvSplit(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === "," && !quoted) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function rowToCsv(r: LedgerRow): string {
  return [
    r.timestamp, r.symbol, r.action,
    r.price === 0 ? "" : r.price.toFixed(2),
    r.quantity === 0 ? "" : String(r.quantity),
    csvEscape(r.reason), r.mode, r.outcome,
    r.pnl === "" ? "" : Number(r.pnl).toFixed(2),
  ].join(",");
}

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

export class Memory {
  private rows: LedgerRow[] = [];
  private learnings: Learning[] = [];

  static signatureOf(sig: SetupSignature): string {
    return `macd-cross-${sig.crossZone.replace(" ", "-")}`;
  }

  static symbolKey(sig: SetupSignature): string {
    return `${sig.symbol}|${Memory.signatureOf(sig)}`;
  }

  async load(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    this.rows = await this.readLedger();
    this.learnings = await this.readLearnings();
  }

  get ledgerRows(): readonly LedgerRow[] { return this.rows; }
  get lessons(): readonly Learning[] { return this.learnings; }

  private async readLedger(): Promise<LedgerRow[]> {
    let text: string;
    try { text = await fs.readFile(LEDGER_PATH, "utf8"); }
    catch { return []; }
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length <= 1) return [];
    const out: LedgerRow[] = [];
    for (const line of lines.slice(1)) {
      const c = csvSplit(line);
      if (c.length < 9) continue;
      out.push({
        timestamp: c[0] ?? "",
        symbol: c[1] ?? "",
        action: (c[2] ?? "SKIP") as LedgerRow["action"],
        price: Number(c[3] ?? 0) || 0,
        quantity: Number(c[4] ?? 0) || 0,
        reason: c[5] ?? "",
        mode: (c[6] ?? "raw") as LedgerRow["mode"],
        outcome: (c[7] ?? "") as LedgerRow["outcome"],
        pnl: c[8] === "" || c[8] === undefined ? "" : Number(c[8]),
      });
    }
    return out;
  }

  private async readLearnings(): Promise<Learning[]> {
    let text: string;
    try { text = await fs.readFile(LEARNINGS_PATH, "utf8"); }
    catch { return []; }
    const out: Learning[] = [];
    // Lessons are stored as: - [key=... scope=... signature=... losses=N samples=N avg=X] text
    const re = /^- \[key=([^\s\]]+) scope=(symbol|global) signature=([^\s\]]+) losses=(\d+) samples=(\d+) avg=(-?[\d.]+)\]\s*(.*)$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push({
        key: m[1]!, scope: m[2] as Learning["scope"], signature: m[3]!,
        losses: Number(m[4]), samples: Number(m[5]),
        avgNetPct: Number(m[6]), text: m[7] ?? "",
      });
    }
    return out;
  }

  async ensureFiles(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    try { await fs.access(LEDGER_PATH); }
    catch { await fs.writeFile(LEDGER_PATH, LEDGER_HEADER + "\n", "utf8"); }
    try { await fs.access(LEARNINGS_PATH); }
    catch { await fs.writeFile(LEARNINGS_PATH, LEARNINGS_PREAMBLE, "utf8"); }
  }

  async append(rows: LedgerRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.ensureFiles();
    await fs.appendFile(LEDGER_PATH, rows.map(rowToCsv).join("\n") + "\n", "utf8");
    this.rows.push(...rows);
  }

  /** Prior REAL losses for this symbol on this setup signature. */
  priorLossesForSymbol(sig: SetupSignature): LedgerRow[] {
    const signature = Memory.signatureOf(sig);
    return this.rows.filter(
      (r) => r.symbol === sig.symbol && r.outcome === "LOSS" &&
             r.action === "SELL" && r.reason.includes(signature)
    );
  }

  findLesson(sig: SetupSignature): Learning | undefined {
    const symKey = Memory.symbolKey(sig);
    const bySymbol = this.learnings.find((l) => l.key === symKey);
    if (bySymbol) return bySymbol;
    return this.learnings.find(
      (l) => l.scope === "global" && l.signature === Memory.signatureOf(sig)
    );
  }

  hasAnyRealLoss(): boolean {
    return this.rows.some((r) => r.outcome === "LOSS");
  }

  /**
   * Derive lessons from closed trades that really lost. Writes nothing when
   * there is nothing to write.
   */
  async learnFrom(trades: ClosedTrade[], opts = { minSymbolLosses: 2, minGlobalSamples: 5, globalLossRate: 0.6 }): Promise<Learning[]> {
    const losses = trades.filter((t) => t.netPct <= 0);
    if (losses.length === 0) return [];

    const fresh: Learning[] = [];

    // Per symbol + zone
    const bySymbol = new Map<string, ClosedTrade[]>();
    for (const t of trades) {
      const k = Memory.symbolKey({ symbol: t.symbol, crossZone: t.crossZone });
      const arr = bySymbol.get(k); if (arr) arr.push(t); else bySymbol.set(k, [t]);
    }
    for (const [key, group] of bySymbol) {
      const lost = group.filter((t) => t.netPct <= 0);
      if (lost.length < opts.minSymbolLosses) continue;
      const avg = lost.reduce((s, t) => s + t.netPct, 0) / lost.length;
      const first = group[0]!;
      fresh.push({
        key, scope: "symbol",
        signature: Memory.signatureOf({ symbol: first.symbol, crossZone: first.crossZone }),
        losses: lost.length, samples: group.length, avgNetPct: avg,
        text: `${first.symbol} has lost ${lost.length} of ${group.length} times entering on a MACD cross ${first.crossZone}, averaging ${avg.toFixed(2)}% per loss. Treat a fresh cross ${first.crossZone} in ${first.symbol} as a known bad setup until it proves otherwise.`,
      });
    }

    // Global by zone
    const byZone = new Map<string, ClosedTrade[]>();
    for (const t of trades) {
      const arr = byZone.get(t.crossZone); if (arr) arr.push(t); else byZone.set(t.crossZone, [t]);
    }
    for (const [zone, group] of byZone) {
      if (group.length < opts.minGlobalSamples) continue;
      const lost = group.filter((t) => t.netPct <= 0);
      const rate = lost.length / group.length;
      if (rate < opts.globalLossRate) continue;
      const avg = lost.reduce((s, t) => s + t.netPct, 0) / Math.max(lost.length, 1);
      const signature = Memory.signatureOf({ symbol: "*", crossZone: zone as SetupSignature["crossZone"] });
      fresh.push({
        key: `GLOBAL|${signature}`, scope: "global", signature,
        losses: lost.length, samples: group.length, avgNetPct: avg,
        text: `Across the replayed universe, entries on a MACD cross ${zone} lost ${lost.length} of ${group.length} times (${(rate * 100).toFixed(0)}%), averaging ${avg.toFixed(2)}% per loss. This setup is weak in the tested window.`,
      });
    }

    if (fresh.length === 0) return [];
    await this.writeLearnings(fresh);
    return fresh;
  }

  private async writeLearnings(fresh: Learning[]): Promise<void> {
    await this.ensureFiles();
    const merged = new Map<string, Learning>();
    for (const l of this.learnings) merged.set(l.key, l);
    for (const l of fresh) merged.set(l.key, l);   // newest wins
    this.learnings = [...merged.values()];

    const body = this.learnings
      .sort((a, b) => b.losses - a.losses)
      .map((l) =>
        `- [key=${l.key} scope=${l.scope} signature=${l.signature} losses=${l.losses} samples=${l.samples} avg=${l.avgNetPct.toFixed(2)}] ${l.text}`
      )
      .join("\n");

    const stamp = `_Last updated ${new Date().toISOString()} from real replay outcomes._\n\n`;
    await fs.writeFile(LEARNINGS_PATH, LEARNINGS_PREAMBLE + stamp + "## Lessons\n\n" + body + "\n", "utf8");
  }

  async reset(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(LEDGER_PATH, LEDGER_HEADER + "\n", "utf8");
    await fs.writeFile(LEARNINGS_PATH, LEARNINGS_PREAMBLE, "utf8");
    this.rows = [];
    this.learnings = [];
  }
}
