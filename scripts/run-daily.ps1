<#
  run-daily.ps1  -  scheduled entry point for the paper-trading bot.

  What it does, in order:
    1. Verifies OpenAlgo is in Analyzer (paper) mode. If not, it ABORTS and
       runs nothing else. This is the guardrail - no scan happens against a
       live account.
    2. Runs the scan and tees everything to logs\run-<timestamp>.log
    3. Commits data\ and logs\ to your GitHub branch, so the record lives in
       the cloud rather than only on this machine.

  It never places an order. The bot has no order-placing code.

  Usage:
    powershell -ExecutionPolicy Bypass -File C:\path\to\scripts\run-daily.ps1
#>

param(
  [string]$BotDir = (Split-Path -Parent $PSScriptRoot),
  [string]$Branch = "claude/broker-exchange-mcp-setup-ryce33",
  [string]$Symbols = ""
)

$ErrorActionPreference = "Continue"
Set-Location -LiteralPath $BotDir

$stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
New-Item -ItemType Directory -Force -Path "logs" | Out-Null
$log = Join-Path "logs" "run-$stamp.log"

function Say($msg) { $msg | Tee-Object -FilePath $log -Append }

"================================================================" | Out-File $log
Say "RUN $stamp"
Say "Folder: $BotDir"
Say "================================================================"

# ---- 1. paper-mode guard -------------------------------------------------
Say ""
Say "--- broker:check ---"
$check = & node dist/index.js broker:check 2>&1
$checkCode = $LASTEXITCODE
$check | Tee-Object -FilePath $log -Append

if ($checkCode -ne 0) {
  Say ""
  Say "ABORTED. broker:check did not pass, so no scan was run."
  Say "Most likely: OpenAlgo is not running, the Paytm session expired, or"
  Say "Analyzer Mode is off. Nothing was scanned and nothing was sent."
} else {
  # ---- 2. scan ----------------------------------------------------------
  Say ""
  Say "--- scan ---"
  $args = @("dist/index.js", "scan")
  if ($Symbols -ne "") { $args += @("--symbols", $Symbols) }
  & node $args 2>&1 | Tee-Object -FilePath $log -Append
}

# ---- 3. publish to GitHub ------------------------------------------------
Say ""
Say "--- publishing logs and memory ---"
try {
  & git add data logs 2>&1 | Out-Null
  $dirty = & git status --porcelain -- data logs
  if ($dirty) {
    & git commit -q -m "Bot run $stamp" 2>&1 | Out-Null
    $push = & git push origin $Branch 2>&1
    if ($LASTEXITCODE -eq 0) { Say "Pushed to $Branch." }
    else { Say "Push FAILED: $push"; Say "Commit is saved locally and will go up on the next successful push." }
  } else {
    Say "Nothing changed. No commit made."
  }
} catch {
  Say "Git step failed: $_"
}

Say ""
Say "Done. Log: $log"
