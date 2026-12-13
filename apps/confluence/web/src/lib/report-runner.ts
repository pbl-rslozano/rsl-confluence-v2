/**
 * report-runner.ts — v2.3: run buildReport in a Web Worker, with a main-thread
 * fallback when workers are unavailable or fail to load. Same numbers either way.
 * v2.8 (WP22): the same worker also runs the Scenarios simulation, with the same fallback.
 */
import { buildReport, ftSign, type LedgerReport, type LedgerRow, type Outcome } from "./ledger-metrics";
import type { WorkerResponse } from "./report-handlers";
import { runScenarios, type ScenarioRequest, type ScenarioResult } from "./scenarios";
import { runBacktestRequest, type BacktestRequest } from "./strategy-run";
import type { BacktestResult } from "./strategy";

type ScenariosOut = ScenarioResult | { na: "history" };
type Pending =
  | { kind: "report"; resolve: (r: LedgerReport) => void; reject: (e: Error) => void }
  | { kind: "scenarios"; resolve: (r: ScenariosOut) => void; reject: (e: Error) => void }
  | { kind: "backtest"; resolve: (r: BacktestResult) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let broken = false;
let seq = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (broken || typeof Worker === "undefined") return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./report.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const p = pending.get(event.data.id);
      if (!p) return;
      pending.delete(event.data.id);
      if (p.kind === "report") {
        if (event.data.error || !event.data.report) p.reject(new Error(event.data.error ?? "report failed"));
        else p.resolve(event.data.report);
      } else if (p.kind === "backtest") {
        if (event.data.error || !event.data.backtest) p.reject(new Error(event.data.error ?? "backtest failed"));
        else p.resolve(event.data.backtest);
      } else if (event.data.error || !event.data.scenarios) p.reject(new Error(event.data.error ?? "scenarios failed"));
      else p.resolve(event.data.scenarios);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      broken = true;
      worker?.terminate();
      worker = null;
      for (const [, p] of pending) p.reject(new Error("report worker unavailable"));
      pending.clear();
    };
    return worker;
  } catch {
    broken = true;
    return null;
  }
}

export interface ReportInput {
  rows: LedgerRow[];
  outcomes: Map<number, Outcome[]>;
  costBps: number;
  trials: number;
  intervalMs: number;
  momentum: Map<string, -1 | 0 | 1>;
}

const onMainThread = (x: ReportInput) =>
  buildReport(x.rows, x.outcomes, x.costBps, x.trials, x.intervalMs, { momentumOf: (r) => x.momentum.get(r.id) ?? 0, fundTrendOf: ftSign });

export async function buildReportAsync(x: ReportInput): Promise<LedgerReport> {
  const w = getWorker();
  if (!w) return onMainThread(x);
  const id = ++seq;
  try {
    return await new Promise<LedgerReport>((resolve, reject) => {
      pending.set(id, { kind: "report", resolve, reject });
      w.postMessage({ id, rows: x.rows, outcomes: [...x.outcomes], costBps: x.costBps, trials: x.trials, intervalMs: x.intervalMs, momentum: [...x.momentum] });
    });
  } catch {
    return onMainThread(x);
  }
}

/** v2.8 (WP22): the Scenarios simulation off the main thread; on no worker, a worker error or a rejected message, on it. */
export async function runScenariosAsync(req: ScenarioRequest): Promise<ScenariosOut> {
  const w = getWorker();
  if (!w) return runScenarios(req);
  const id = ++seq;
  try {
    return await new Promise<ScenariosOut>((resolve, reject) => {
      pending.set(id, { kind: "scenarios", resolve, reject });
      w.postMessage({ kind: "scenarios", id, req });
    });
  } catch {
    return runScenarios(req);
  }
}

/**
 * v2.9 (WP34): a Strategy Lab backtest off the main thread; on no worker or a worker failure, on it (same numbers).
 * v2.10 (WP40): with `signal`, the request runs in a worker of its own that is terminated on abort (the shared worker
 * and its other requests are untouched), and the promise rejects with an AbortError; without a worker it is not
 * started once aborted.
 */
export async function runBacktestAsync(req: BacktestRequest, opts: { signal?: AbortSignal } = {}): Promise<BacktestResult> {
  if (opts.signal) return runBacktestStoppable(req, opts.signal);
  const w = getWorker();
  if (!w) return runBacktestRequest(req);
  const id = ++seq;
  try {
    return await new Promise<BacktestResult>((resolve, reject) => {
      pending.set(id, { kind: "backtest", resolve, reject });
      w.postMessage({ kind: "backtest", id, req });
    });
  } catch {
    return runBacktestRequest(req);
  }
}

const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });

async function runBacktestStoppable(req: BacktestRequest, signal: AbortSignal): Promise<BacktestResult> {
  if (signal.aborted) throw abortError();
  let w: Worker | null = null;
  if (!broken && typeof Worker !== "undefined") {
    try { w = new Worker(new URL("./report.worker.ts", import.meta.url), { type: "module" }); } catch { w = null; }
  }
  if (!w) {
    // Main thread: it cannot be interrupted once started, so give an abort one turn to land first.
    await new Promise((ok) => setTimeout(ok, 0));
    if (signal.aborted) throw abortError();
    return runBacktestRequest(req);
  }
  const worker = w;
  return new Promise<BacktestResult>((resolve, reject) => {
    const done = () => { signal.removeEventListener("abort", onAbort); worker.terminate(); };
    const onAbort = () => { done(); reject(abortError()); };
    signal.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      done();
      if (event.data.error || !event.data.backtest) {
        try { resolve(runBacktestRequest(req)); } catch (e) { reject(e); }
      } else resolve(event.data.backtest);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      done();
      try { resolve(runBacktestRequest(req)); } catch (e) { reject(e); }
    };
    worker.postMessage({ kind: "backtest", id: 1, req });
  });
}
