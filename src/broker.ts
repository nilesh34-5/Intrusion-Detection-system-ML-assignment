/**
 * READ-ONLY OpenAlgo adapter.
 *
 * This file has NO order-placing code and never will without a deliberate
 * change. It can call exactly three endpoints, all of which only read:
 *
 *   POST /api/v1/analyzer     is the instance in paper (analyzer) mode?
 *   POST /api/v1/funds        available cash
 *   POST /api/v1/positionbook open positions
 *
 * There is no placeorder, no modify, no cancel, and no analyzer_toggle.
 * Toggling analyzer mode from code is exactly how a paper bot becomes a live
 * one by accident, so that capability is absent by design.
 */

import { BROKER, DOTENV_PATH } from "./config";

export interface AnalyzerStatus {
  analyzeMode: boolean;
  mode: string;
  totalLogs: number;
}

export class BrokerError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = "BrokerError";
  }
}

async function post(pathname: string): Promise<unknown> {
  if (!BROKER.apiKey) {
    throw new BrokerError(
      "OPENALGO_API_KEY is not set.\n" +
        (DOTENV_PATH
          ? `  A .env was found at ${DOTENV_PATH}, but OPENALGO_API_KEY in it is empty.\n` +
            "  Open that file and put your key straight after the '=' with no spaces or quotes."
          : "  No .env file was found in this folder.\n" +
            "  Run: copy .env.example .env    then edit .env and add your key.") +
        "\n  The key is only ever read - this bot never writes it anywhere."
    );
  }
  const url = `${BROKER.host.replace(/\/$/, "")}${pathname}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey: BROKER.apiKey }),
    });
  } catch (err) {
    throw new BrokerError(
      `Could not reach OpenAlgo at ${BROKER.host}. Is it running? ` +
        `Start it with \`uv run app.py\` in your openalgo folder.`,
      err
    );
  }
  if (!res.ok) {
    throw new BrokerError(`OpenAlgo returned HTTP ${res.status} for ${pathname}.`);
  }
  return res.json();
}

export async function analyzerStatus(): Promise<AnalyzerStatus> {
  const raw = (await post("/api/v1/analyzer")) as {
    status?: string;
    data?: { analyze_mode?: boolean; mode?: string; total_logs?: number };
  };
  if (raw.status !== "success" || !raw.data) {
    throw new BrokerError("OpenAlgo did not return a usable analyzer status.");
  }
  return {
    analyzeMode: raw.data.analyze_mode === true,
    mode: raw.data.mode ?? "unknown",
    totalLogs: raw.data.total_logs ?? 0,
  };
}

export async function funds(): Promise<Record<string, string>> {
  const raw = (await post("/api/v1/funds")) as { data?: Record<string, string> };
  return raw.data ?? {};
}

/**
 * The guardrail. Any future code path that talks to a broker must call this
 * first and stop when it returns false.
 */
export async function assertPaperMode(): Promise<AnalyzerStatus> {
  const st = await analyzerStatus();
  if (!st.analyzeMode) {
    throw new BrokerError(
      "REFUSING TO CONTINUE: OpenAlgo reports analyze_mode = false, which means " +
        "it is wired to a LIVE broker account. Turn Analyzer Mode on in the OpenAlgo " +
        "dashboard before using any broker command."
    );
  }
  return st;
}
