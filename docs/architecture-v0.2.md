# Orchestrix V0.2 Architecture

## Architecture

```text
Express
+
In-process queue
+
Single in-process worker
+
SQLite
```

V0.2 is still a single Node.js process. The HTTP API accepts runs, an in-memory queue holds them, and one worker executes them against the same SQLite database.

## Why background execution?

V0.1 executed the whole workflow inside `POST /workflows/:id/run`. Slow HTTP nodes kept that request open for the entire run. Accepting the run first and executing it afterwards removes that coupling without introducing Redis, BullMQ, or a separate worker process.

## Why an in-process queue?

Once runs are accepted asynchronously, the process needs a place to put work and a worker to take it. An in-memory queue is enough for one process and one worker. A durable broker becomes relevant when work must survive process restarts or move across processes.

## Why one worker?

A single worker keeps execution easy to reason about. Concurrent runs wait in `queued` until the worker is free. Multiple workers, locking, and horizontal scaling belong to a later stage.

## Persistent history ≠ durable execution

Runs move through `queued`, `running`, `completed`, and `failed`. Node results are written as execution progresses.

If the process stops, queued or running rows remain incomplete. The in-memory queue is lost. Startup logs a warning and does not resume those runs.

## Known limitation

An execution interrupted by process termination cannot yet resume, and a crash also drops any run that was only sitting in the in-memory queue.
