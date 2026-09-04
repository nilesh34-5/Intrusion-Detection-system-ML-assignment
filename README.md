# Weekly MACD Paper-Trading Bot

A **paper-trading simulator** for a weekly MACD crossover strategy on NSE
equities. It scans, decides, sizes, and simulates fills entirely on your
machine. It has **no code that can place a real order**.

> **Read this first.** The strategy this bot runs has not been validated. On the
> one symbol it was backtested against (RELIANCE, weekly, 2021–2025) it returned
> **+11.48%** while simply holding the share returned **+54.19%**, across only
> **10 trades**. Treat this as an instrument for learning how the strategy
> behaves, not as something that makes money.

---

## What it does

1. Downloads daily candles for a universe of NSE stocks and resamples them to
   weekly bars, dropping the in-progress week so no signal can use future data.
2. Computes MACD(12,26) against a 9-period **SMA** signal line.
3. On a completed weekly close, enters when MACD crosses above the signal and
   the stock passes price and turnover filters.
4. Exits on whichever comes first: a 15% take-profit, a swing-low stop, or a
   MACD cross back below the signal.
5. Simulates the fill locally and reports what happened.

Two paths exist and stay separate:

| Path | Memory | Purpose |
|---|---|---|
| `replay:raw` | not consulted | the honest baseline |
| `replay:memory` | consulted | same strategy, plus skips for setups that have really lost before |

---

## Install

Requires **Node 18+**.

```bash
npm install
cp .env.example .env       # then put your OpenAlgo key in it
```

The default data source is your local OpenAlgo instance, so it needs to be
running with the broker connected. To run with no key and no OpenAlgo at all,
add `--source yahoo` to any command.

---

## Commands

```bash
npm run scan            # one decision per symbol on the latest completed week
npm run replay:raw      # historical baseline; memory is ignored
npm run replay:memory   # same strategy with the adaptive filter enabled
npm run memory:reset    # empty ledger.csv and learnings.md
```

Optional, read-only, and never required:

```bash
npm run broker:check    # ask OpenAlgo whether it is in paper mode
npm run broker:preview  # print the order payloads a scan WOULD build
```

Flags go after `--`:

```bash
npm run scan       -- --symbols RELIANCE,TCS,INFY
npm run replay:raw -- --symbols RELIANCE --years 5
npm run scan       -- --limit 50
npm run replay:raw -- --capital 400000 --max-position 80000 --tp 15
```

---

## Where candles come from

Two sources. Neither can place an order.

| `--source` | What it uses | Needs |
|---|---|---|
| `openalgo` (default) | your local OpenAlgo, `POST /api/v1/history` | OpenAlgo running + `OPENALGO_API_KEY` |
| `yahoo` | public Yahoo chart endpoint | nothing |

```bash
npm run scan       -- --symbols RELIANCE,TCS      # uses OpenAlgo
npm run scan       -- --source yahoo --symbols RELIANCE   # fall back to Yahoo
```

Set `BOT_DATA_SOURCE=yahoo` in `.env` to flip the default back.

**Before the first run:** OpenAlgo must be running (`uv run app.py`), the broker
connected, and `OPENALGO_API_KEY` set in `.env`. Confirm with
`npm run broker:check` — it verifies Analyzer Mode is on before anything else.

**Why OpenAlgo is often the better choice:** it runs on `127.0.0.1`, so it works
on networks that block Yahoo, and it returns the same data your broker sees.

**Two caveats.**

1. The bot requests interval `"D"` (daily) and resamples to weekly itself.
   OpenAlgo's own intervals endpoint reports that weekly support varies by
   broker, so daily is the interval every broker has.
2. **OpenAlgo history is not split/dividend adjusted.** Yahoo's is. On the
   OpenAlgo source, indicators run on the raw close, so a stock split will look
   like a crash and can fire a false MACD cross. For symbols with recent
   corporate actions, prefer `--source yahoo`.

## How paper execution works

`src/execution.ts` contains **no network code**. It cannot place an order
because there is nothing in it that talks to anything. A fill is arithmetic:
quantity × price, minus a cost assumption of 0.15% per side.

`src/broker.ts` is the only file that touches a network broker, and it exposes
exactly three **read-only** endpoints — analyzer status, funds, position book.
There is no `placeorder`, no `modify`, no `cancel`, and deliberately no
`analyzer_toggle`. Toggling paper mode from code is how a paper bot becomes a
live one by accident, so that capability is absent by design.

### Optional paper MCP/API mode

Only worth setting up if you already run OpenAlgo locally **and have verified it
is in Analyzer Mode**.

```bash
cp .env.example .env
# put your OpenAlgo key in .env, then:
npm run broker:check
```

`broker:check` calls `assertPaperMode()`, which **refuses to continue** if
`analyze_mode` is anything but `true`. If the funds figure looks like your real
balance rather than sandbox capital, stop — paper mode is off.

---

## Memory

Two files, both under `data/`:

- **`data/ledger.csv`** — every action, appended, never rewritten.
  `timestamp,symbol,action,price,quantity,reason,mode,outcome,pnl`
- **`data/learnings.md`** — plain-English lessons the bot wrote for itself from
  **real losing trades only**.

Nothing is ever seeded. If `replay:raw` finds no losing setups, no lesson is
written. If memory holds no real loss, `replay:memory` refuses to run and tells
you to run `replay:raw` first, rather than inventing something to filter on.

Memory can only **block a new entry**. It is never consulted for exits —
refusing to sell because memory dislikes a setup would trap you in a losing
position.

`npm run memory:reset` empties both files.

---

## Changing things

Everything lives in **`src/config.ts`**, and every value can be overridden with
an environment variable from `.env` (see `.env.example`).

| What | Setting | Default |
|---|---|---|
| Symbols | `symbols` / `BOT_SYMBOLS` | empty = full NIFTY 500 |
| History depth | `years` / `BOT_YEARS` | 5 |
| MACD periods | `macdFast/Slow/Signal` | 12 / 26 / 9 |
| Signal MA type | `signalMaType` / `BOT_SIGNAL_MA` | `sma` |
| Take profit | `takeProfitPct` / `BOT_TP_PCT` | 15% |
| Stop bounds | `minStopPct` / `maxStopPct` | 2% / 15% |
| Capital | `capital` / `BOT_CAPITAL` | ₹4,00,000 |
| Max positions | `maxConcurrentPositions` | 5 |
| Quantity | `allocationPct`, or `--qty` | 20% of capital |
| Max position value | `maxPositionValue` | ₹80,000 |
| Costs | `costPctPerSide` | 0.15% per side |

**Interval note.** The strategy is weekly by construction — the 15% target and
swing-low stop are calibrated for weekly bars. Resampling lives in
`market.ts:toWeekly()`; changing the interval means changing those exit
parameters too, or the target will never trigger.

### Trying a different strategy

`src/strategy.ts` is pure: it takes candles and returns `BUY` / `SELL` / `HOLD`
with a plain-English reason, and knows nothing about data sources, risk, or
execution. Swap the body of `evaluate()` and everything downstream keeps
working. Run `replay:raw` before and after to compare honestly.

---

## Running it on a schedule, with logs in the cloud

The bot runs **locally**, because OpenAlgo is bound to `127.0.0.1` and only
your machine can reach it. The **logs** go to the cloud — committed to your
GitHub branch after every run.

`scripts/run-daily.ps1` does three things in order:

1. Runs `broker:check`. **If Analyzer Mode is not on, it aborts and scans
   nothing.** This is the guardrail that keeps a scheduled run from touching a
   live account.
2. Runs the scan, teeing all output to `logs/run-<timestamp>.log`.
3. Commits `data/` and `logs/` and pushes to your branch.

Test it by hand first:

```powershell
cd "C:\path\to\macd-bot"
powershell -ExecutionPolicy Bypass -File scripts\run-daily.ps1
```

### Schedule it (Windows Task Scheduler)

1. Start menu → **Task Scheduler** → **Create Task** (not "Basic Task")
2. **General**: name it `MACD Paper Bot`. Tick **Run whether user is logged on
   or not** and **Run with highest privileges**.
3. **Triggers** → New → Daily, pick a time after market close (e.g. 18:00).
4. **Actions** → New → Start a program:
   - Program: `powershell.exe`
   - Arguments: `-ExecutionPolicy Bypass -File "C:\path\to\macd-bot\scripts\run-daily.ps1"`
   - Start in: `C:\path\to\macd-bot`
5. **Conditions** → untick *Start the task only if the computer is on AC power*
   if you are on a laptop.
6. **Settings** → tick *Run task as soon as possible after a scheduled start is
   missed*.

### What this cannot do

**It is not unattended.** Paytm access tokens expire daily and renewing one is
a browser login. Each morning you still need to: start OpenAlgo, reconnect
Paytm, and confirm Analyzer Mode is on. If you skip that, the scheduled run
aborts at step 1 and logs why — which is the correct behaviour, not a failure.

**A 24/7 process would add nothing.** The strategy makes one decision per
completed weekly bar. A daily run already sees every signal it can act on.

**Git must be able to push without prompting.** Run one `git push` by hand
first so Windows Credential Manager stores the credential; otherwise the
scheduled task will hang waiting for a login box nobody can see.

## Safety rules

- No live trading. There is no order-placing code anywhere in this project.
- No secrets in source. The only key read is `OPENALGO_API_KEY`, from the
  environment, used solely by `broker:check`, never logged or written to disk.
- `.env` is git-ignored.
- Broker access is read-only, and gated on `analyze_mode === true`.
- Never act on the in-progress weekly bar.
- Memory learns only from real outcomes. No seeded losses, no invented candles.

## Limitations

- **The strategy is unvalidated.** 10 trades on one symbol, beaten by
  buy-and-hold. Anything you conclude from a small sample is noise.
- **The stop has never triggered** in any test — the MACD cross-down exit always
  fired first. Do not assume the stop caps your loss.
- **Universe survivorship.** The NIFTY 500 list is today's membership; stocks
  are in it partly *because* they performed. Historical replay on it is
  biased upward.
- **No portfolio-level replay.** Each symbol is replayed independently, one
  position at a time, so the 5-slot limit is not modelled historically.
- **Yahoo data is unofficial** and can gap or revise without notice.
