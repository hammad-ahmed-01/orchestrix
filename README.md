# Orchestrix

> A workflow orchestration engine being built incrementally to explore execution engines, durable workflows, distributed systems, AI orchestration, and high-scale backend engineering.

V0.2 keeps a single Node.js process and SQLite persistence, but workflow runs no longer occupy the HTTP request. The API accepts a run, an in-process queue holds it, and one in-process worker executes it. Redis, BullMQ, and separate worker processes are still deferred until coordination actually requires them.

## Current V0.2 Capabilities

- Workflow graph definitions
- DAG validation
- Cycle detection
- Persistent workflow storage
- Trigger nodes
- Action nodes
- HTTP nodes
- Condition nodes
- Conditional branching
- Workflow input
- Previous-node output resolution
- Asynchronous run acceptance
- In-process run queue
- Single in-process worker
- Node-level execution state
- Persistent workflow runs
- Run history
- Execution timing
- Failure visibility

## Current Architecture

```text
                   ┌─────────────────┐
                   │   HTTP Client   │
                   └────────┬────────┘
                            │
                            ▼
                   ┌─────────────────┐
                   │     Express     │
                   └────────┬────────┘
                            │
            ┌───────────────┴───────────────┐
            │                               │
            ▼                               ▼
   ┌─────────────────┐             ┌─────────────────┐
   │ Workflow Service│             │  Accept Run     │
   └────────┬────────┘             └────────┬────────┘
            │                               │
            │                               ▼
            │                      ┌─────────────────┐
            │                      │ In-process Queue│
            │                      └────────┬────────┘
            │                               │
            │                               ▼
            │                      ┌─────────────────┐
            │                      │ In-process Worker│
            │                      │ Node Executors  │
            │                      └────────┬────────┘
            │                               │
            └───────────────┬───────────────┘
                            ▼
                    ┌───────────────┐
                    │    SQLite     │
                    │               │
                    │ Workflows     │
                    │ Runs          │
                    │ Node Results  │
                    └───────────────┘
```

More detail is in [docs/architecture-v0.2.md](docs/architecture-v0.2.md). The earlier synchronous design is recorded in [docs/architecture-v0.1.md](docs/architecture-v0.1.md).

## Why Execution Moved Off the Request

V0.1 ran the whole graph inside `POST /workflows/:id/run`. That was enough while workflows were small, but a slow HTTP chain held the API request open for the entire run.

V0.2 changes that contract:

1. `POST /workflows/:id/run` validates the workflow, stores a `queued` run, and returns `202 Accepted`
2. The run id is placed on an in-process queue
3. One worker marks the run `running` and executes the graph
4. The client polls `GET /runs/:id` for progress and the final result

The queue is in memory. It coordinates work inside this process. It is not durable broker infrastructure.

## Persistent history ≠ durable execution

Runs and node results are still written to SQLite as execution progresses. That creates useful history and crash visibility.

It does not mean interrupted runs resume. If the process stops while a run is `queued` or `running`, V0.2 leaves that row as incomplete history. Startup logs a warning. Automatic recovery belongs to a later durable-execution stage.

## V0.2 Limitations

- Single Node.js process
- In-memory queue
- One in-process worker
- No retries
- No scheduling
- No workflow resume after crash
- No distributed execution
- No authentication
- No multi-tenancy
- No secret management
- No production SSRF protection
- No LLM or agent nodes
- No frontend

HTTP nodes accept caller-provided URLs. Only `http` and `https` are allowed. Production hosting would need stronger outbound network policy, secret storage, authentication, and tenant isolation.

## Example Workflow

```text
Trigger
   ↓
HTTP
   ↓
Condition
 ↙       ↘
Action  Action
```

```json
{
  "name": "Company Classification",
  "nodes": [
    { "id": "start", "type": "trigger", "name": "Start", "config": {} },
    {
      "id": "fetch-company",
      "type": "http",
      "name": "Fetch Company",
      "config": {
        "method": "GET",
        "url": "https://example.com/company/{{input.companyId}}"
      }
    },
    {
      "id": "check-size",
      "type": "condition",
      "name": "Check Size",
      "config": {
        "left": "{{nodes.fetch-company.body.employeeCount}}",
        "operator": "greater_than",
        "right": 100
      }
    },
    {
      "id": "enterprise",
      "type": "action",
      "name": "Enterprise",
      "config": {
        "operation": "set",
        "values": { "segment": "enterprise" }
      }
    },
    {
      "id": "smb",
      "type": "action",
      "name": "SMB",
      "config": {
        "operation": "set",
        "values": { "segment": "smb" }
      }
    }
  ],
  "edges": [
    { "id": "e1", "source": "start", "target": "fetch-company" },
    { "id": "e2", "source": "fetch-company", "target": "check-size" },
    {
      "id": "e3",
      "source": "check-size",
      "target": "enterprise",
      "condition": "true"
    },
    {
      "id": "e4",
      "source": "check-size",
      "target": "smb",
      "condition": "false"
    }
  ]
}
```

Start a run:

```http
POST /workflows/:id/run
```

```json
{
  "input": { "companyId": "123" }
}
```

The response is `202` with a `queued` run. Poll `GET /runs/:id` until the status is `completed` or `failed`.

## API

```text
GET    /health

POST   /workflows
GET    /workflows
GET    /workflows/:id

POST   /workflows/:id/run
GET    /workflows/:id/runs

GET    /runs
GET    /runs/:id
```

- `GET /health` — service and database readiness
- `POST /workflows` — create a workflow definition
- `GET /workflows` — list workflows
- `GET /workflows/:id` — get one workflow definition
- `POST /workflows/:id/run` — accept a workflow run and return `202`
- `GET /workflows/:id/runs` — list runs for one workflow
- `GET /runs` — list recent runs
- `GET /runs/:id` — get one run with node results

## Local Development

Requires Node.js 22 or newer.

```bash
npm install
```

Copy `.env.example` to `.env`:

```env
NODE_ENV=development
PORT=4000
LOG_LEVEL=info
DATABASE_PATH=./data/orchestrix.db
```

Then:

```bash
npm run dev
```

Useful commands:

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

## Engineering Approach

The path so far was deliberate:

```text
Basic Node service
       ↓
Workflow definitions
       ↓
Synchronous execution
       ↓
HTTP + branching
       ↓
Persistent workflows and execution history
       ↓
Background execution inside the same process
```

The next natural limitations are retries, crash recovery, and what happens when one in-process worker is no longer enough.
