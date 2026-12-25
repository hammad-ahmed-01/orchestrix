import { Router } from "express";
import { parseRunWorkflowBody } from "../execution/execution.schema.js";
import { acceptWorkflowRun } from "../execution/execution.service.js";
import { enqueueRun } from "../execution/run.queue.js";
import { listRunsForWorkflow } from "../execution/run.service.js";
import { WorkflowNotFoundError } from "./workflow.errors.js";
import { parseCreateWorkflowBody } from "./workflow.schema.js";
import {
  createWorkflow,
  getWorkflow,
  listWorkflows,
} from "./workflow.service.js";

export const workflowRouter = Router();

workflowRouter.post("/workflows", (req, res, next) => {
  try {
    const input = parseCreateWorkflowBody(req.body as unknown);
    res.status(201).json(createWorkflow(input));
  } catch (error) {
    next(error);
  }
});

workflowRouter.get("/workflows", (_req, res, next) => {
  try {
    res.status(200).json(listWorkflows());
  } catch (error) {
    next(error);
  }
});

workflowRouter.post("/workflows/:id/run", (req, res, next) => {
  try {
    const run = acceptWorkflowRun(
      readWorkflowId(req.params.id),
      parseRunWorkflowBody(req.body as unknown),
    );
    enqueueRun(run.id);
    res.status(202).json(run);
  } catch (error) {
    next(error);
  }
});

workflowRouter.get("/workflows/:id/runs", (req, res, next) => {
  try {
    const runs = listRunsForWorkflow(readWorkflowId(req.params.id)).map(
      (run) => {
        const summary: {
          id: string;
          status: string;
          startedAt: string;
          completedAt?: string;
          durationMs?: number;
        } = {
          id: run.id,
          status: run.status,
          startedAt: run.startedAt,
        };

        if (run.completedAt !== undefined) {
          summary.completedAt = run.completedAt;
        }

        if (run.durationMs !== undefined) {
          summary.durationMs = run.durationMs;
        }

        return summary;
      },
    );
    res.status(200).json(runs);
  } catch (error) {
    next(error);
  }
});

workflowRouter.get("/workflows/:id", (req, res, next) => {
  try {
    res.status(200).json(getWorkflow(readWorkflowId(req.params.id)));
  } catch (error) {
    next(error);
  }
});

function readWorkflowId(value: string | readonly string[] | undefined): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new WorkflowNotFoundError();
  }

  return value;
}
