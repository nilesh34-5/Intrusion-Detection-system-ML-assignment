# Quickstart

Everything needed to run and test the paper bot, in order.
Nothing here can place a real order.

---

## A. One-time setup

Do this once. Skip to section B afterwards.

**A1. Check Node.js** — need v18+
```powershell
node --version
```
No output or "not recognized"? Install the LTS build from nodejs.org, then
close and reopen PowerShell.

**A2. Get the bot**
```powershell
cd "C:\Users\Nilesh Mane\Downloads"
git clone https://github.com/nilesh34-5/Intrusion-Detection-system-ML-assignment.git macd-bot
cd macd-bot
git checkout claude/broker-exchange-mcp-setup-ryce33
npm install
npm run build
```

**A3. Add your OpenAlgo key**
```powershell
copy .env.example .env
notepad .env
```
Find `OPENALGO_API_KEY=` and paste your key straight after the `=`.
No spaces, no quotes. Save, close.

**A4. Store your git credential** — so the scheduled task never hangs on a
hidden login box.
```powershell
git push origin claude/broker-exchange-mcp-setup-ryce33
```
Sign in if Windows asks. It only asks once.

---

## B. Every session

The Paytm token dies overnight and on every restart, so this runs each morning.

**B1. Start OpenAlgo** — PowerShell window 1. Leave it open.
```powershell
cd C:\openalgo
uv run app.py
```

**B2. Reconnect the broker.** Browser to `http://127.0.0.1:5000`, log in,
select **Paytm**, click **Connect**.

**B3. Turn Analyzer Mode ON** in the dashboard, immediately.

---

## C. Test it

PowerShell window 2.

```powershell
cd "C:\Users\Nilesh Mane\Downloads\macd-bot"
```

**C1. Paper-mode check — always first**
```powershell
node dist/index.js broker:check
```
Wanted:
```
  analyze_mode : true
  PASS. OpenAlgo is in Analyzer (paper) mode.
  Sandbox cash : INR 1,00,00,000
```
`analyze_mode: false`, or cash matching your real Paytm balance -> STOP.
Fix Analyzer Mode before anything else.

**C2. Does data flow?**
```powershell
node dist/index.js scan --symbols RELIANCE,TCS,INFY
```
Look at one line: `Price data returned`. It should say `3`.

**C3. The real run** — 30 symbols, takes a few minutes
```powershell
node dist/index.js replay:raw --limit 30
```
Prints a trade table and summary metrics, then writes any lessons it can
justify from real losses.

**C4. Memory path**
```powershell
node dist/index.js replay:memory --limit 30
```
If C3 found no losing setups this correctly refuses to run and says so.

**C5. Wipe memory** (whenever you want a clean slate)
```powershell
node dist/index.js memory:reset
```

**C6. Full scheduled run, by hand**
```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-daily.ps1
```
Checks paper mode, scans, writes `logs\run-<timestamp>.log`, commits and
pushes. Run this successfully once before scheduling it.

---

## D. Schedule it

Task Scheduler -> **Create Task** (not "Basic Task")

- **General**: name `MACD Paper Bot`. Tick *Run whether user is logged on or
  not* and *Run with highest privileges*.
- **Triggers** -> New -> Daily, 18:00 (after market close).
- **Actions** -> New -> Start a program
  - Program: `powershell.exe`
  - Arguments: `-ExecutionPolicy Bypass -File "C:\Users\Nilesh Mane\Downloads\macd-bot\scripts\run-daily.ps1"`
  - Start in: `C:\Users\Nilesh Mane\Downloads\macd-bot`
- **Settings**: tick *Run task as soon as possible after a scheduled start is
  missed*.

Logs land in `logs\` and are pushed to your GitHub branch each run.

---

## E. When something breaks

| Symptom | Cause | Fix |
|---|---|---|
| `'tsc' is not recognized` | TypeScript not installed locally | `npm install` |
| `.env : not found in this folder` | wrong directory | `cd` to the bot folder |
| `API key : NOT SET` with a .env path | key line still blank | edit `.env`, add the key |
| `Could not reach OpenAlgo` | app not running | window 1: `uv run app.py` |
| `analyze_mode : false` | paper mode off | toggle it in the dashboard, re-check |
| `Price data returned: 0` | broker session expired | redo B2 and B3 |
| Scheduled task hangs | git credential not stored | do A4 by hand |

---

## F. What this cannot do

- **Not unattended.** Paytm tokens expire daily; renewing one is a browser
  login. Section B is manual, every day.
- **Not cloud-hosted.** OpenAlgo listens on `127.0.0.1`. The bot runs on your
  PC; only the logs go to the cloud.
- **Not validated.** The strategy returned +11.48% against buy-and-hold's
  +54.19% on its only backtest, across 10 trades. Paper only.
