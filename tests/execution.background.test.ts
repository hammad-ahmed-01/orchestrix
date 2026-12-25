import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetExecutionState, waitForHttpRun } from "./run-helpers.js";

let appBaseUrl = "";
let closeApp: () => Promise<void> = async () => {};
let slowApiBaseUrl = "";
let closeSlowApi: () => Promise<void> = async () => {};

beforeAll(async () => {
  const appServer = await listen(createApp());
  appBaseUrl = appServer.url;
  closeApp = appServer.close;

  const slowApi = await listenSlowApi();
  slowApiBaseUrl = slowApi.url;
  closeSlowApi = slowApi.close;
});

afterAll(async () => {
  await closeApp();
  await closeSlowApi();
});

beforeEach(async () => {
  await resetExecutionState();
});

describe("background workflow execution", () => {
  it("accepts a run immediately and finishes it in the background", async () => {
    const workflowId = await createSlowWorkflow();
    const startedAt = Date.now();

    const response = await fetch(`${appBaseUrl}/workflows/${workflowId}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    const accepted: unknown = await response.json();
    const acceptDurationMs = Date.now() - startedAt;

    expect(response.status).toBe(202);
    expect(acceptDurationMs).toBeLessThan(250);
    expect(accepted).toMatchObject({
      workflowId,
      status: "queued",
      input: {},
      nodeResults: [],
    });

    if (!isRecord(accepted) || typeof accepted.id !== "string") {
      throw new Error("Expected an accepted run id.");
    }

    const finished = await waitForHttpRun(appBaseUrl, accepted.id);
    expect(finished).toMatchObject({
      id: accepted.id,
      status: "completed",
      output: {
        status: 200,
        body: { ok: true },
      },
    });
  });

  it("keeps a second run queued while the worker is busy", async () => {
    const workflowId = await createSlowWorkflow();

    const firstResponse = await fetch(
      `${appBaseUrl}/workflows/${workflowId}/run`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { n: 1 } }),
      },
    );
    const firstAccepted: unknown = await firstResponse.json();

    const secondResponse = await fetch(
      `${appBaseUrl}/workflows/${workflowId}/run`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { n: 2 } }),
      },
    );
    const secondAccepted: unknown = await secondResponse.json();

    expect(firstResponse.status).toBe(202);
    expect(secondResponse.status).toBe(202);

    if (
      !isRecord(firstAccepted) ||
      typeof firstAccepted.id !== "string" ||
      !isRecord(secondAccepted) ||
      typeof secondAccepted.id !== "string"
    ) {
      throw new Error("Expected accepted run ids.");
    }

    const secondDuringFirst = await fetch(
      `${appBaseUrl}/runs/${secondAccepted.id}`,
    );
    expect(secondDuringFirst.status).toBe(200);
    expect(await secondDuringFirst.json()).toMatchObject({
      id: secondAccepted.id,
      status: "queued",
    });

    expect(await waitForHttpRun(appBaseUrl, firstAccepted.id)).toMatchObject({
      status: "completed",
    });
    expect(await waitForHttpRun(appBaseUrl, secondAccepted.id)).toMatchObject({
      status: "completed",
      input: { n: 2 },
    });
  });

  it("exposes in-progress node results while a run is still executing", async () => {
    const workflowId = await createWorkflow({
      name: "Visible Progress",
      nodes: [
        { id: "start", type: "trigger", name: "Start", config: {} },
        {
          id: "slow",
          type: "http",
          name: "Slow",
          config: {
            method: "GET",
            url: `${slowApiBaseUrl}/slow`,
            timeoutMs: 5_000,
          },
        },
      ],
      edges: [{ id: "e1", source: "start", target: "slow" }],
    });

    const accepted = await acceptAndWaitForRunStart(workflowId);
    const observed = await waitForNodeResult(accepted.id, "start");

    expect(observed).toMatchObject({
      id: accepted.id,
      status: "running",
      nodeResults: [
        {
          nodeId: "start",
          status: "completed",
        },
      ],
    });

    expect(await waitForHttpRun(appBaseUrl, accepted.id)).toMatchObject({
      status: "completed",
    });
  });
});

async function createSlowWorkflow(): Promise<string> {
  return createWorkflow({
    name: "Slow HTTP",
    nodes: [
      { id: "start", type: "trigger", name: "Start", config: {} },
      {
        id: "slow",
        type: "http",
        name: "Slow",
        config: {
          method: "GET",
          url: `${slowApiBaseUrl}/slow`,
          timeoutMs: 5_000,
        },
      },
    ],
    edges: [{ id: "e1", source: "start", target: "slow" }],
  });
}

async function acceptAndWaitForRunStart(
  workflowId: string,
): Promise<{ id: string }> {
  const response = await fetch(`${appBaseUrl}/workflows/${workflowId}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: {} }),
  });
  const accepted: unknown = await response.json();

  expect(response.status).toBe(202);

  if (!isRecord(accepted) || typeof accepted.id !== "string") {
    throw new Error("Expected an accepted run id.");
  }

  return { id: accepted.id };
}

async function waitForNodeResult(
  runId: string,
  nodeId: string,
): Promise<unknown> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < 2_000) {
    const response = await fetch(`${appBaseUrl}/runs/${runId}`);
    const body: unknown = await response.json();

    if (
      isRecord(body) &&
      Array.isArray(body.nodeResults) &&
      body.nodeResults.some(
        (result) => isRecord(result) && result.nodeId === nodeId,
      )
    ) {
      return body;
    }

    await delay(15);
  }

  throw new Error(`Node ${nodeId} was not persisted in time.`);
}

async function createWorkflow(body: unknown): Promise<string> {
  const response = await fetch(`${appBaseUrl}/workflows`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  expect(response.status).toBe(201);
  const payload: unknown = await response.json();

  if (!isRecord(payload) || typeof payload.id !== "string") {
    throw new Error("Expected a created workflow id.");
  }

  return payload.id;
}

function listen(app: ReturnType<typeof createApp>): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: Server = app.listen(0, "127.0.0.1");

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      const address = server.address();

      if (!isAddressInfo(address)) {
        reject(new Error("Expected the test server to listen on a TCP port."));
        return;
      }

      resolve({
        url: `http://127.0.0.1:${String(address.port)}`,
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((error) => {
              if (error) {
                closeReject(error);
                return;
              }

              closeResolve();
            });
          }),
      });
    });
  });
}

function listenSlowApi(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = createServer((req, res) => {
    handleSlowApiRequest(req, res);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (!isAddressInfo(address)) {
        reject(new Error("Expected the slow API to listen on a TCP port."));
        return;
      }

      resolve({
        url: `http://127.0.0.1:${String(address.port)}`,
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((error) => {
              if (error) {
                closeReject(error);
                return;
              }

              closeResolve();
            });
          }),
      });
    });
  });
}

function handleSlowApiRequest(
  req: IncomingMessage,
  res: import("node:http").ServerResponse,
): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/slow") {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    }, 400);
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAddressInfo(
  value: AddressInfo | string | null,
): value is AddressInfo {
  return typeof value === "object" && value !== null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
