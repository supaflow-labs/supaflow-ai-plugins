import assert from 'node:assert/strict';
import test from 'node:test';
import { createInspectorClient } from './hosted-mcp-inspector-client.mjs';
import { stdioClient, createCliCall } from './test-local-dbt-sdlc.mjs';

// Read-only integration check. Supply an existing job in the selected test workspace.
const id = process.env.SUPAFLOW_E2E_POLL_JOB_ID;
test('CLI summary, stdio MCP and hosted Inspector expose the same job polling contract', {
  skip: !id && 'Set SUPAFLOW_E2E_POLL_JOB_ID to enable live comparison',
}, async t => {
  const workspace = process.env.SUPAFLOW_E2E_WORKSPACE_ID;
  const url = process.env.SUPAFLOW_MCP_URL;
  assert(workspace && url && process.env.SUPAFLOW_APP_URL);
  const executable = process.env.SUPAFLOW_CLI_BIN || 'supaflow';
  const stdio = await stdioClient(workspace, executable);
  t.after(stdio.close);
  const hosted = createInspectorClient(url);
  const reference = (await hosted.callTool('jobs_status', { workspace_id: workspace, id },
    { quiet: true })).structuredContent;
  const summary = await createCliCall(workspace, executable)('jobs_status', { id });
  const local = await stdio.call('jobs_status', { id });
  for (const result of [reference, summary, local]) {
    assert.deepEqual(Object.keys(result), ['job']);
    assert.deepEqual(Object.keys(result.job).sort(), ['id', 'status', 'statusMessage', 'updatedAt']);
    assert.equal(result.job.id, id);
    assert.equal(typeof result.job.status, 'string');
    for (const field of ['statusMessage', 'updatedAt']) {
      assert(result.job[field] === null || typeof result.job[field] === 'string');
    }
  }
});
