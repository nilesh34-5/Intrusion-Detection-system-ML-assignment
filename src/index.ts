#!/usr/bin/env node
/**
 * CLI entry point.
 *
 *   npm run scan
 *   npm run replay:raw       honest baseline, memory NOT consulted
 *   npm run replay:memory    same strategy with the adaptive filter enabled
 *   npm run memory:reset     empty data/ledger.csv and data/learnings.md
 *
 * Flags (append after --):
 *   --symbols RELIANCE,TCS      explicit symbol list, skips the NSE download
 *   --symbols-file <path>       one symbol per line
 *   --limit <n>                 only scan the first n symbols
 *   --years <n>                 history depth, default 5
 *   --capital <n>               paper capital, default 400000
 *   --max-position <n>          max value per position, default 80000
 *   --qty <n>                   fixed quantity, overrides allocation sizing
 *   --tp <pct>                  take profit percent, default 15
 *   --source <yahoo|openalgo>   where candles come from, default yahoo
 */

import { promises as fs } from "fs";
import { DEFAULT_CONFIG, runBrokerCheck, runBrokerPreview, runReplay, runScan } from "./bot";
import { Memory } from "./memory";
import { setDataSource } from "./config";
import { MarketDataError } from "./market";
import type { BotConfig } from "./types";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

function num(argv: string[], name: string): number | undefined {
  const raw = flag(argv, name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`--${name} expects a number, got "${raw}"`);
  return n;
}

async function buildConfig(argv: string[]): Promise<BotConfig> {
  const cfg: BotConfig = { ...DEFAULT_CONFIG };

  const list = flag(argv, "symbols");
  if (list) cfg.symbols = list.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);

  const file = flag(argv, "symbols-file");
  if (file) {
    const text = await fs.readFile(file, "utf8");
    cfg.symbols = text.split(/\r?\n/).map((s) => s.trim().toUpperCase()).filter(Boolean);
  }

  const src = flag(argv, "source");
  if (src === "openalgo" || src === "yahoo") setDataSource(src);
  else if (src !== undefined) throw new Error(`--source expects yahoo or openalgo, got "${src}"`);

  cfg.years = num(argv, "years") ?? cfg.years;
  cfg.capital = num(argv, "capital") ?? cfg.capital;
  cfg.maxPositionValue = num(argv, "max-position") ?? cfg.maxPositionValue;
  cfg.takeProfitPct = num(argv, "tp") ?? cfg.takeProfitPct;
  const qty = num(argv, "qty");
  if (qty !== undefined) cfg.fixedQuantity = qty;

  const limit = num(argv, "limit");
  if (limit !== undefined && cfg.symbols.length > 0) cfg.symbols = cfg.symbols.slice(0, limit);
  if (limit !== undefined && cfg.symbols.length === 0) (cfg as BotConfig & { _limit?: number })._limit = limit;

  return cfg;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (!command || command === "--help" || command === "-h") {
    console.log("Usage: node dist/index.js <scan|replay:raw|replay:memory|memory:reset> [flags]");
    console.log("  npm run scan");
    console.log("  npm run replay:raw       honest baseline, ignores memory");
    console.log("  npm run replay:memory    adaptive filter enabled");
    console.log("  npm run memory:reset     wipe ledger.csv and learnings.md");
    console.log("  npm run scan -- --symbols RELIANCE,TCS,INFY");
    console.log("  npm run replay:raw -- --symbols RELIANCE --years 5");
    process.exit(command ? 0 : 1);
  }

  const cfg = await buildConfig(argv);
  const limit = (cfg as BotConfig & { _limit?: number })._limit;

  if (limit !== undefined && cfg.symbols.length === 0) {
    const { loadNifty500 } = await import("./market");
    cfg.symbols = (await loadNifty500()).slice(0, limit);
  }

  switch (command) {
    case "scan":
      await runScan(cfg);
      break;
    case "replay:raw":
      await runReplay(cfg, "raw");
      break;
    case "replay:memory":
      await runReplay(cfg, "memory");
      break;
    case "broker:check":
      await runBrokerCheck();
      break;
    case "broker:preview":
      await runBrokerPreview(cfg);
      break;
    case "memory:reset": {
      const mem = new Memory();
      await mem.reset();
      console.log("Memory reset. data/ledger.csv now holds only its header row and");
      console.log("data/learnings.md holds no lessons. Nothing was seeded.");
      break;
    }
    default:
      console.error(`Unknown command "${command}". Use scan, replay:raw, replay:memory, memory:reset, broker:check or broker:preview.`);
      process.exit(1);
  }
}

main().catch((err) => {
  if (err instanceof MarketDataError) {
    console.error(`\nMarket data unavailable.\n  ${err.message}\n`);
    console.error("Nothing was simulated. No results are being reported, because");
    console.error("there is no real data to report on.\n");
    process.exit(2);
  }
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
