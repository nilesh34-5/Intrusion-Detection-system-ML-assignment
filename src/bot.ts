/**
 * Orchestration. Wires market -> strategy -> risk -> paper execution and
 * prints the report. No memory: nothing is written to disk except the
 * NIFTY 500 universe cache in .cache/.
 */

import { fetchWeeklyCandles, loadNifty500, MarketDataError } from "./market";
import { assess } from "./risk";
import { evaluate } from "./strategy";
import { PaperExecution } from "./execution";
import { findRepeatedWeakSetups, replaySymbol, summarise } from "./replay";
import { Memory } from "./memory";
import { assertPaperMode, BrokerError, funds } from "./broker";
import { BROKER, DEFAULT_CONFIG, DOTENV_PATH } from "./config";
export { DEFAULT_CONFIG };
import type { BotConfig, ClosedTrade, LedgerMode, LedgerRow, Position, ReplaySummary, Signal } from "./types";


const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const pad = (s: string, n: number) => s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length);
const padL = (s: string, n: number) => s.length >= n ? s : " ".repeat(n - s.length) + s;

interface Funnel {
  requested: number;
  dataOk: number;
  enoughHistory: number;
  crossedUp: number;
  passedFilters: number;
  approvedByRisk: number;
}

function printFunnel(f: Funnel): void {
  console.log("\nFILTER FUNNEL");
  console.log("-".repeat(52));
  const rows: Array<[string, number]> = [
    ["Symbols requested", f.requested],
    ["Price data returned", f.dataOk],
    ["Enough weekly history", f.enoughHistory],
    ["MACD crossed up this week", f.crossedUp],
    ["Passed price + turnover", f.passedFilters],
    ["Approved by risk", f.approvedByRisk],
  ];
  let prev = f.requested;
  for (const [label, n] of rows) {
    const drop = n < prev ? `  (-${prev - n})` : "";
    console.log(`  ${pad(label, 30)}${padL(String(n), 6)}${drop}`);
    prev = n;
  }
  console.log("-".repeat(52));
}

async function resolveSymbols(cfg: BotConfig): Promise<string[]> {
  if (cfg.symbols.length > 0) return cfg.symbols;
  return loadNifty500();
}

/** One decision per symbol on the latest completed weekly bar. */
export async function runScan(cfg: BotConfig): Promise<void> {
  console.log("=".repeat(72));
  console.log("NIFTY 500 WEEKLY MACD SCAN  -  PAPER SIMULATION ONLY");
  console.log("=".repeat(72));
  console.log(`Rules      : MACD(${cfg.macdFast},${cfg.macdSlow}) x ${cfg.signalMaType.toUpperCase()}(${cfg.macdSignal}) on weekly closes`);
  console.log(`Exits      : ${cfg.takeProfitPct}% take profit | swing-low stop | MACD cross down`);
  console.log(`Risk       : capital INR ${cfg.capital.toLocaleString("en-IN")}, max ${cfg.maxConcurrentPositions} positions, INR ${cfg.maxPositionValue.toLocaleString("en-IN")} cap each`);
  console.log(`Execution  : local simulation. No broker, no API keys, no orders leave this machine.`);

  const symbols = await resolveSymbols(cfg);
  const f: Funnel = { requested: symbols.length, dataOk: 0, enoughHistory: 0, crossedUp: 0, passedFilters: 0, approvedByRisk: 0 };
  const warmup = Math.max(cfg.macdSlow + cfg.macdSignal, cfg.turnoverLen) + 2;

  const buys: Array<{ signal: Signal; qty: number; reason: string }> = [];
  const openPositions: Position[] = [];
  const exec = new PaperExecution(cfg);
  const errors: string[] = [];

  console.log(`\nScanning ${symbols.length} symbols...\n`);
  for (const symbol of symbols) {
    let candles;
    try {
      candles = await fetchWeeklyCandles(symbol, cfg.years);
    } catch (err) {
      errors.push(`${symbol}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (candles.length === 0) continue;
    f.dataOk++;
    if (candles.length < warmup) continue;
    f.enoughHistory++;

    const i = candles.length - 1;
    const signal = evaluate(symbol, candles, i, null, cfg);
    if (signal.reason.startsWith("No fresh MACD")) continue;
    f.crossedUp++;
    if (signal.kind !== "BUY") continue;
    f.passedFilters++;

    const decision = assess(signal, openPositions, cfg);
    if (decision.verdict !== "APPROVE") {
      console.log(`  SKIP  ${pad(symbol, 14)} ${decision.reason}`);
      continue;
    }
    f.approvedByRisk++;
    const { position } = exec.buy(signal, decision.quantity, decision.reason);
    openPositions.push(position);
    buys.push({ signal, qty: decision.quantity, reason: signal.reason });
    console.log(`  BUY   ${pad(symbol, 14)} ${signal.reason}`);
  }

  printFunnel(f);

  if (errors.length > 0) {
    console.log(`\n${errors.length} symbol(s) could not be fetched. First few:`);
    for (const e of errors.slice(0, 3)) console.log(`  - ${e}`);
  }

  if (buys.length === 0) {
    console.log("\nNo BUY signals this week. Nothing simulated.");
    console.log("The funnel above shows which stage removed the candidates.");
  } else {
    console.log(`\nSIMULATED PAPER ORDERS (${buys.length})`);
    console.log("-".repeat(72));
    console.log(`  ${pad("SYMBOL", 14)}${padL("QTY", 8)}${padL("PRICE", 12)}${padL("STOP", 12)}${padL("TARGET", 12)}`);
    for (const b of buys) {
      console.log(
        `  ${pad(b.signal.symbol, 14)}${padL(String(b.qty), 8)}` +
        `${padL(b.signal.price.toFixed(2), 12)}${padL((b.signal.stopPrice ?? 0).toFixed(2), 12)}` +
        `${padL((b.signal.takeProfitPrice ?? 0).toFixed(2), 12)}`
      );
    }
  }

  console.log("\nNo orders were sent anywhere. This build has no broker connection.");
}

/** Historical replay across the universe. `mode` selects the raw or memory path. */
export async function runReplay(cfg: BotConfig, mode: LedgerMode = "raw"): Promise<ReplaySummary | null> {
  const title = mode === "raw"
    ? "REPLAY (RAW)  -  honest baseline, memory is NOT consulted"
    : "REPLAY (MEMORY)  -  same strategy, adaptive filter enabled";
  console.log("=".repeat(72));
  console.log(title);
  console.log("=".repeat(72));

  const memory = new Memory();
  await memory.load();

  if (mode === "memory") {
    if (!memory.hasAnyRealLoss()) {
      console.log("Memory is empty: no real losing trade has ever been recorded.");
      console.log("");
      console.log("Run `npm run replay:raw` first. That path replays real candles and,");
      console.log("if it finds genuine losing setups, records them in data/ledger.csv");
      console.log("and writes lessons to data/learnings.md. Only then does this path");
      console.log("have anything true to filter on.");
      console.log("");
      console.log("Nothing was skipped and nothing was invented.");
      return null;
    }
    console.log(`Memory     : ${memory.ledgerRows.length} ledger rows, ${memory.lessons.length} lesson(s) loaded`);
  }

  const symbols = await resolveSymbols(cfg);
  console.log(`Universe   : ${symbols.length} symbols, ${cfg.years} years of weekly bars`);
  console.log(`Costs      : ${cfg.costPctPerSide}% per side (${(cfg.costPctPerSide * 2).toFixed(2)}% round trip)`);
  console.log(`Note       : each symbol is replayed independently, one position at a time.\n`);

  const all: ClosedTrade[] = [];
  const ledger: LedgerRow[] = [];
  let withData = 0;
  let skippedByMemory = 0;
  const errors: string[] = [];

  for (const symbol of symbols) {
    let candles;
    try {
      candles = await fetchWeeklyCandles(symbol, cfg.years);
    } catch (err) {
      errors.push(`${symbol}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (candles.length === 0) continue;
    withData++;
    const res = replaySymbol(symbol, candles, cfg, { mode, memory, ledger });
    all.push(...res.trades);
    skippedByMemory += res.skipped;
  }

  if (ledger.length > 0) {
    await memory.append(ledger);
    console.log(`Ledger     : appended ${ledger.length} row(s) to data/ledger.csv\n`);
  }

  if (errors.length > 0) {
    console.log(`${errors.length} symbol(s) could not be fetched. First few:`);
    for (const e of errors.slice(0, 3)) console.log(`  - ${e}`);
    console.log("");
  }

  if (withData === 0) {
    console.log("NO DATA. Not a single symbol returned candles, so nothing was replayed.");
    console.log(`Symbols attempted: ${symbols.length}. Fetch failures: ${errors.length}.`);
    console.log("This is a data availability problem, not a strategy result.");
    console.log("No metrics are being reported, because there is nothing to measure.");
    return null;
  }

  if (all.length === 0) {
    console.log("NO TRADES in the lookback window.");
    console.log(`Symbols with usable data: ${withData} of ${symbols.length}.`);
    console.log("Data was fetched successfully, but no setup completed: either no MACD");
    console.log("crossover occurred, or none passed the price and turnover filters.");
    console.log("Not enough setups to report on.");
    return null;
  }

  const sorted = [...all].sort((a, b) => a.exitTime - b.exitTime);
  console.log(`TRADES (${sorted.length})`);
  console.log("-".repeat(104));
  console.log(
    `  ${pad("SYMBOL", 14)}${pad("ENTRY", 12)}${pad("EXIT", 12)}` +
    `${padL("IN", 10)}${padL("OUT", 10)}${padL("NET %", 9)}${padL("BARS", 6)}  EXIT REASON`
  );
  console.log("-".repeat(104));
  for (const t of sorted) {
    console.log(
      `  ${pad(t.symbol, 14)}${pad(fmtDate(t.entryTime), 12)}${pad(fmtDate(t.exitTime), 12)}` +
      `${padL(t.entryPrice.toFixed(2), 10)}${padL(t.exitPrice.toFixed(2), 10)}` +
      `${padL(t.netPct.toFixed(2), 9)}${padL(String(t.barsHeld), 6)}  ${t.exitReason}`
    );
  }
  console.log("-".repeat(104));

  const s = summarise(all, symbols.length, withData);
  console.log("\nSUMMARY METRICS");
  console.log("-".repeat(52));
  const row = (k: string, v: string) => console.log(`  ${pad(k, 28)}${padL(v, 16)}`);
  row("Symbols scanned", String(s.symbolsScanned));
  row("Symbols with data", String(s.symbolsWithData));
  row("Closed trades", String(s.trades));
  row("Wins / losses", `${s.wins} / ${s.losses}`);
  row("Win rate", `${s.winRatePct.toFixed(2)} %`);
  row("Total net (compounded)", `${s.totalNetPct.toFixed(2)} %`);
  row("Profit factor", Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(3) : "inf (no losses)");
  row("Max drawdown", `${s.maxDrawdownPct.toFixed(2)} %`);
  row("Average win", `${s.avgWinPct.toFixed(2)} %`);
  row("Average loss", `${s.avgLossPct.toFixed(2)} %`);
  row("Average bars held", s.avgBarsHeld.toFixed(1));
  console.log("-".repeat(52));
  console.log("  Exit reasons:");
  for (const [k, v] of Object.entries(s.exitBreakdown)) console.log(`    ${pad(k, 26)}${padL(String(v), 6)}`);

  const breakEven = (2 * cfg.costPctPerSide + Math.abs(s.avgLossPct)) /
                    (Math.abs(s.avgLossPct) + Math.max(s.avgWinPct, 0.0001)) * 100;
  if (s.wins > 0 && s.losses > 0) {
    console.log(`\n  Break-even win rate at these averages: ${breakEven.toFixed(2)} %`);
    console.log(`  Actual win rate:                       ${s.winRatePct.toFixed(2)} %`);
  }

  console.log("\nSETUP QUALITY");
  console.log("-".repeat(52));
  if (s.trades < 30) {
    console.log(`  Only ${s.trades} closed trades in this window. That is too few to`);
    console.log(`  support any conclusion about the strategy. Treat every metric`);
    console.log(`  above as descriptive of this sample, not predictive.`);
  }
  if (s.losses === 0) {
    console.log(`  No losing trades in the lookback window, so there is nothing to`);
    console.log(`  analyse for repeated weakness.`);
  } else {
    const weak = findRepeatedWeakSetups(all, 3);
    if (weak.length === 0) {
      console.log(`  ${s.losses} losing trade(s), but no loss pattern repeated 3 or more`);
      console.log(`  times. No repeated weak setup to flag.`);
    } else {
      console.log(`  Loss patterns that repeated at least 3 times:`);
      for (const w of weak) {
        console.log(`    ${pad(w.label, 34)}${padL(String(w.count), 4)} losses  avg ${w.avgNetPct.toFixed(2)}%`);
      }
      console.log(`  These are observations from this sample only. Nothing is being`);
      console.log(`  filtered out automatically - this build has no adaptive logic.`);
    }
  }

  if (mode === "memory") {
    console.log("\nADAPTIVE FILTER");
    console.log("-".repeat(52));
    if (skippedByMemory === 0) {
      console.log("  No entry was skipped. Nothing in memory matched any signal in this");
      console.log("  window, so the memory path behaved exactly like the raw baseline.");
      console.log("  Keep paper testing to build more history.");
    } else {
      console.log(`  ${skippedByMemory} entry/entries skipped because memory recognised the setup.`);
      console.log("  Each skip is recorded in data/ledger.csv with its reason.");
    }
  }

  if (mode === "raw") {
    const learned = await memory.learnFrom(all);
    console.log("\nLEARNING");
    console.log("-".repeat(52));
    if (learned.length === 0) {
      console.log("  No lesson written. Either there were no losing trades, or no losing");
      console.log("  setup repeated often enough to be worth recording. Nothing was seeded.");
    } else {
      console.log(`  ${learned.length} lesson(s) written to data/learnings.md:`);
      for (const l of learned) console.log(`    - ${l.text}`);
    }
  }

  console.log("\nSimulation only. No broker was contacted and no order was placed.");
  return s;
}

/* ------------------------------------------------------------------ */
/* Broker commands - READ ONLY                                         */
/* ------------------------------------------------------------------ */

/** Verify the OpenAlgo instance is in paper mode. Reads only; places nothing. */
export async function runBrokerCheck(): Promise<void> {
  console.log("=".repeat(72));
  console.log("BROKER CHECK  -  read-only paper-mode verification");
  console.log("=".repeat(72));
  console.log(`Host       : ${BROKER.host}`);
  console.log(`API key    : ${BROKER.apiKey ? "loaded (not shown, not stored)" : "NOT SET"}`);
  console.log(`.env       : ${DOTENV_PATH ?? "not found in this folder"}`);
  console.log("");

  try {
    const st = await assertPaperMode();
    console.log(`  analyze_mode : ${st.analyzeMode}   <- must be true`);
    console.log(`  mode         : ${st.mode}`);
    console.log(`  total_logs   : ${st.totalLogs}`);
    console.log("\n  PASS. OpenAlgo is in Analyzer (paper) mode.");
    try {
      const f = await funds();
      const cash = f.availablecash ?? "unknown";
      console.log(`  Sandbox cash : INR ${cash}`);
      console.log("\n  If that figure looks like your REAL balance rather than sandbox");
      console.log("  capital, stop and re-check Analyzer Mode in the OpenAlgo dashboard.");
    } catch {
      console.log("  (funds endpoint unavailable - not required for this check)");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`  BLOCKED: ${msg}`);
    console.log("\n  Nothing was read and nothing was sent. This command only ever reads.");
    process.exitCode = 2;
    return;
  }
  console.log("\nThis command cannot place, modify or cancel an order. There is no");
  console.log("such code in src/broker.ts.");
}

/** Show the order payloads a scan WOULD build. Sends nothing, needs no network. */
export async function runBrokerPreview(cfg: BotConfig): Promise<void> {
  console.log("=".repeat(72));
  console.log("BROKER PREVIEW  -  what a scan would send, if sending existed");
  console.log("=".repeat(72));
  console.log("This is a dry render. No network call is made by this command and");
  console.log("the bot has no order-placing code path at all.\n");

  const symbols = await resolveSymbols(cfg);
  const openPositions: Position[] = [];
  let shown = 0;
  const errors: string[] = [];

  for (const symbol of symbols) {
    let candles;
    try { candles = await fetchWeeklyCandles(symbol, cfg.years); }
    catch (err) { errors.push(`${symbol}: ${err instanceof Error ? err.message : String(err)}`); continue; }
    if (candles.length === 0) continue;
    const i = candles.length - 1;
    const signal = evaluate(symbol, candles, i, null, cfg);
    if (signal.kind !== "BUY") continue;
    const decision = assess(signal, openPositions, cfg);
    if (decision.verdict !== "APPROVE") continue;
    shown++;
    console.log(JSON.stringify({
      endpoint: "POST /api/v1/placeorder   (NOT IMPLEMENTED - shown for review only)",
      body: {
        strategy: "weekly-macd-paper",
        symbol, exchange: "NSE", action: "BUY", product: "CNC",
        pricetype: "MARKET", quantity: decision.quantity,
      },
      stop: Number((signal.stopPrice ?? 0).toFixed(2)),
      target: Number((signal.takeProfitPrice ?? 0).toFixed(2)),
    }, null, 2));
  }

  if (errors.length > 0) {
    console.log(`${errors.length} symbol(s) could not be fetched. First: ${errors[0]}`);
  }
  if (shown === 0) {
    console.log("No order would be sent: no symbol produced an approved BUY signal.");
  }
  console.log("\nNothing was sent. Placing these would require code that does not exist.");
}
