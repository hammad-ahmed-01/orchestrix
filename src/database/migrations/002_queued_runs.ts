export const version = 2;

export const sql = `
CREATE TABLE workflow_runs_v2 (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  input_json TEXT NOT NULL,
  output_json TEXT,
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
);

INSERT INTO workflow_runs_v2 (
  id, workflow_id, status, input_json, output_json,
  error_code, error_message, started_at, completed_at
)
SELECT
  id, workflow_id, status, input_json, output_json,
  error_code, error_message, started_at, completed_at
FROM workflow_runs;

DROP TABLE workflow_runs;

ALTER TABLE workflow_runs_v2 RENAME TO workflow_runs;

CREATE INDEX idx_workflow_runs_started_at ON workflow_runs(started_at DESC);
CREATE INDEX idx_workflow_runs_workflow_id ON workflow_runs(workflow_id);
`;
