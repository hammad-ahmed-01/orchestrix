import { logger } from "../config/logger.js";
import { executeAcceptedRun } from "./execution.service.js";
import { runStore } from "./run.store.js";

const pendingRunIds: string[] = [];
const idleWaiters: Array<() => void> = [];

let workerStarted = false;
let processing = false;

export function startRunWorker(): void {
  if (workerStarted) {
    return;
  }

  workerStarted = true;
  logger.info("In-process run worker started");
}

export function enqueueRun(runId: string): void {
  pendingRunIds.push(runId);
  void pumpQueue();
}

export function resetRunQueue(): void {
  pendingRunIds.length = 0;
}

export function isRunWorkerIdle(): boolean {
  return !processing && pendingRunIds.length === 0;
}

export function waitForRunWorkerIdle(): Promise<void> {
  if (isRunWorkerIdle()) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    idleWaiters.push(resolve);
  });
}

async function pumpQueue(): Promise<void> {
  if (processing) {
    return;
  }

  processing = true;

  try {
    while (pendingRunIds.length > 0) {
      const runId = pendingRunIds.shift();

      if (runId === undefined) {
        break;
      }

      try {
        await executeAcceptedRun(runId);
      } catch (error) {
        logger.error({ err: error, runId }, "Background workflow run failed");
        failRunAfterWorkerError(runId);
      }
    }
  } finally {
    processing = false;

    if (pendingRunIds.length > 0) {
      void pumpQueue();
    } else {
      notifyIdleWaiters();
    }
  }
}

function failRunAfterWorkerError(runId: string): void {
  try {
    const stored = runStore.findById(runId);

    if (
      stored === undefined ||
      stored.status === "completed" ||
      stored.status === "failed"
    ) {
      return;
    }

    runStore.completeRun({
      ...stored,
      status: "failed",
      completedAt: new Date().toISOString(),
      error: {
        code: "RUN_EXECUTION_FAILED",
        message: "Workflow run failed during background execution",
      },
    });
  } catch (error) {
    logger.error(
      { err: error, runId },
      "Failed to persist background run failure",
    );
  }
}

function notifyIdleWaiters(): void {
  if (!isRunWorkerIdle()) {
    return;
  }

  while (idleWaiters.length > 0) {
    const waiter = idleWaiters.shift();
    waiter?.();
  }
}
