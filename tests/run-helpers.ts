import {
  resetRunQueue,
  waitForRunWorkerIdle,
} from "../src/execution/run.queue.js";
import { resetDatabase } from "../src/database/database.js";

const DEFAULT_TIMEOUT_MS = 5_000;

export async function resetExecutionState(): Promise<void> {
  await waitForRunWorkerIdle();
  resetRunQueue();
  resetDatabase();
}

export async function waitForHttpRun(
  baseUrl: string,
  runId: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<unknown> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const response = await fetch(`${baseUrl}/runs/${runId}`);

    if (response.status !== 200) {
      throw new Error(`Expected run ${runId} to be readable.`);
    }

    const body: unknown = await response.json();

    if (isFinishedRun(body)) {
      return body;
    }

    await delay(15);
  }

  throw new Error(`Run ${runId} did not finish within ${String(timeoutMs)}ms.`);
}

export async function acceptAndWaitForRun(
  baseUrl: string,
  workflowId: string,
  body: unknown,
): Promise<{ status: number; accepted: unknown; body: unknown }> {
  const response = await fetch(`${baseUrl}/workflows/${workflowId}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const accepted: unknown = await response.json();

  if (response.status !== 202) {
    return {
      status: response.status,
      accepted,
      body: accepted,
    };
  }

  if (!isRecord(accepted) || typeof accepted.id !== "string") {
    throw new Error("Expected an accepted run id.");
  }

  return {
    status: response.status,
    accepted,
    body: await waitForHttpRun(baseUrl, accepted.id),
  };
}

function isFinishedRun(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.status === "completed" || value.status === "failed")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
