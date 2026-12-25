import { randomUUID } from "node:crypto";
import { logger } from "../config/logger.js";
import { calculateDurationMs } from "../database/duration.js";
import { getWorkflow } from "../workflows/workflow.service.js";
import type { Workflow, WorkflowNode } from "../workflows/workflow.types.js";
import {
  createExecutionContext,
  storeNodeOutput,
  type ExecutionContext,
} from "./execution.context.js";
import { NodeExecutionError } from "./execution.errors.js";
import { findTerminalNodeIds } from "./execution.order.js";
import type { RunWorkflowInput } from "./execution.schema.js";
import { createExecutionTraversal } from "./execution.traversal.js";
import type { NodeExecutionResult, WorkflowRun } from "./execution.types.js";
import { getNodeExecutor } from "./node-executors/index.js";
import { runStore } from "./run.store.js";

export function acceptWorkflowRun(
  workflowId: string,
  request: RunWorkflowInput,
): WorkflowRun {
  const workflow = getWorkflow(workflowId);
  const startedAt = new Date().toISOString();
  const run: WorkflowRun = {
    id: randomUUID(),
    workflowId: workflow.id,
    status: "queued",
    input: request.input,
    nodeResults: [],
    startedAt,
  };

  runStore.createQueuedRun(run);

  logger.info(
    { workflowId: workflow.id, runId: run.id },
    "Workflow run queued",
  );

  return run;
}

export async function executeAcceptedRun(runId: string): Promise<void> {
  const stored = runStore.findById(runId);

  if (stored === undefined) {
    logger.error({ runId }, "Queued workflow run was not found");
    return;
  }

  if (stored.status !== "queued") {
    logger.warn(
      { runId, status: stored.status },
      "Skipping workflow run that is not queued",
    );
    return;
  }

  const markedRunning = runStore.markRunRunning(runId);

  if (!markedRunning) {
    logger.warn({ runId }, "Workflow run could not be marked as running");
    return;
  }

  const workflow = getWorkflow(stored.workflowId);
  const context = createExecutionContext(stored.input);
  const nodeResults: NodeExecutionResult[] = [];
  const nodesById = new Map(
    workflow.nodes.map((node) => [node.id, node] as const),
  );
  const completedNodeIds = new Set<string>();
  const traversal = createExecutionTraversal(workflow);
  let executionOrder = 0;

  const run: WorkflowRun = {
    id: stored.id,
    workflowId: stored.workflowId,
    status: "running",
    input: stored.input,
    nodeResults,
    startedAt: stored.startedAt,
  };

  logger.info(
    { workflowId: workflow.id, runId: run.id },
    "Workflow run started",
  );

  let readyNodeIds = traversal.getReadyNodeIds();

  while (readyNodeIds.length > 0) {
    for (const nodeId of readyNodeIds) {
      const node = nodesById.get(nodeId);

      if (node === undefined) {
        failRun(
          run,
          "NODE_NOT_FOUND",
          `Workflow node "${nodeId}" was not found`,
        );
        return;
      }

      executionOrder += 1;
      const nodeResult = await executeNode(run, node, context, executionOrder);
      nodeResults.push(nodeResult);
      runStore.saveNodeResult(run.id, nodeResult, executionOrder);

      if (nodeResult.status === "failed") {
        persistSkippedResults(
          run,
          traversal,
          nodesById,
          nodeResults,
          executionOrder,
        );
        failRun(
          run,
          "NODE_EXECUTION_FAILED",
          `Failed to execute node ${node.id}`,
        );
        return;
      }

      completedNodeIds.add(node.id);

      const conditionResult =
        node.type === "condition"
          ? readConditionResult(nodeResult.output)
          : undefined;

      traversal.markCompleted(node.id, conditionResult);
    }

    readyNodeIds = traversal.getReadyNodeIds();
  }

  persistSkippedResults(run, traversal, nodesById, nodeResults, executionOrder);

  run.status = "completed";
  run.output = buildWorkflowOutput(workflow, context, completedNodeIds);
  run.completedAt = new Date().toISOString();
  runStore.completeRun(run);

  logger.info(
    {
      workflowId: workflow.id,
      runId: run.id,
      durationMs: calculateDurationMs(run.startedAt, run.completedAt),
    },
    "Workflow run completed",
  );
}

async function executeNode(
  run: WorkflowRun,
  node: WorkflowNode,
  context: ExecutionContext,
  executionOrder: number,
): Promise<NodeExecutionResult> {
  const startedAt = new Date().toISOString();
  const input = resolveNodeInput(node, context);

  logger.info(
    {
      workflowId: run.workflowId,
      runId: run.id,
      nodeId: node.id,
      nodeType: node.type,
      executionOrder,
    },
    "Node execution started",
  );

  try {
    const executor = getNodeExecutor(node.type);
    const output = await executor.execute(node, context);
    storeNodeOutput(context, node.id, output);

    const completedAt = new Date().toISOString();
    const durationMs = calculateDurationMs(startedAt, completedAt);

    logger.info(
      {
        workflowId: run.workflowId,
        runId: run.id,
        nodeId: node.id,
        nodeType: node.type,
        executionOrder,
        status: "completed",
        durationMs,
      },
      "Node execution completed",
    );

    return {
      nodeId: node.id,
      nodeType: node.type,
      status: "completed",
      input,
      output,
      startedAt,
      completedAt,
      executionOrder,
    };
  } catch (error) {
    const completedAt = new Date().toISOString();
    const executionError =
      error instanceof NodeExecutionError
        ? { code: error.code, message: error.message }
        : {
            code: "NODE_EXECUTION_FAILED",
            message:
              error instanceof Error
                ? error.message
                : "Node execution failed unexpectedly",
          };

    logger.warn(
      {
        workflowId: run.workflowId,
        runId: run.id,
        nodeId: node.id,
        nodeType: node.type,
        executionOrder,
        status: "failed",
        errorCode: executionError.code,
        durationMs: calculateDurationMs(startedAt, completedAt),
      },
      "Node execution failed",
    );

    return {
      nodeId: node.id,
      nodeType: node.type,
      status: "failed",
      input,
      startedAt,
      completedAt,
      executionOrder,
      error: executionError,
    };
  }
}

function resolveNodeInput(
  node: WorkflowNode,
  context: ExecutionContext,
): unknown {
  if (node.type === "trigger") {
    return { ...context.workflowInput };
  }

  return {};
}

function readConditionResult(output: unknown): boolean {
  if (
    typeof output === "object" &&
    output !== null &&
    "result" in output &&
    typeof output.result === "boolean"
  ) {
    return output.result;
  }

  throw new Error("Condition node did not return a boolean result");
}

function persistSkippedResults(
  run: WorkflowRun,
  traversal: ReturnType<typeof createExecutionTraversal>,
  nodesById: Map<string, WorkflowNode>,
  nodeResults: NodeExecutionResult[],
  executionOrder: number,
): number {
  const recorded = new Set(nodeResults.map((result) => result.nodeId));
  const timestamp = new Date().toISOString();
  let nextOrder = executionOrder;

  for (const nodeId of traversal.getSkippedNodeIds()) {
    if (recorded.has(nodeId)) {
      continue;
    }

    const node = nodesById.get(nodeId);

    if (node === undefined) {
      continue;
    }

    nextOrder += 1;
    const skippedResult: NodeExecutionResult = {
      nodeId: node.id,
      nodeType: node.type,
      status: "skipped",
      input: {},
      startedAt: timestamp,
      completedAt: timestamp,
      executionOrder: nextOrder,
    };

    nodeResults.push(skippedResult);
    runStore.saveNodeResult(run.id, skippedResult, nextOrder);
    recorded.add(nodeId);
  }

  return nextOrder;
}

function buildWorkflowOutput(
  workflow: Workflow,
  context: ExecutionContext,
  completedNodeIds: ReadonlySet<string>,
): Record<string, unknown> {
  const terminalNodeIds = findTerminalNodeIds(
    workflow.nodes,
    workflow.edges,
  ).filter((nodeId) => completedNodeIds.has(nodeId));

  if (terminalNodeIds.length === 1) {
    const terminalNodeId = terminalNodeIds[0];

    if (terminalNodeId === undefined) {
      return {};
    }

    return asRecord(context.nodeOutputs[terminalNodeId]);
  }

  const output: Record<string, unknown> = {};

  for (const nodeId of terminalNodeIds) {
    output[nodeId] = context.nodeOutputs[nodeId];
  }

  return output;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    return { value };
  }

  const record: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry;
  }

  return record;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failRun(run: WorkflowRun, code: string, message: string): WorkflowRun {
  run.status = "failed";
  run.completedAt = new Date().toISOString();
  run.error = { code, message };
  runStore.completeRun(run);

  logger.warn(
    {
      workflowId: run.workflowId,
      runId: run.id,
      errorCode: code,
      durationMs: calculateDurationMs(run.startedAt, run.completedAt),
    },
    "Workflow run failed",
  );

  return run;
}
