import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCliCall, stdioClient } from './test-local-dbt-sdlc.mjs';
import { McpRetryableError } from './test-hosted-mcp-oauth.mjs';
import { verifyGitAuthoring, waitForJob } from './dbt-sdlc.mjs';

async function fakeCli(t, source, client = createCliCall) {
  const dir = await mkdtemp(join(tmpdir(), 'dbt-harness-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'cli');
  await writeFile(file, '#!/usr/bin/env node\n' + source, { mode: 0o700 });
  return client('workspace', file);
}

test('failed CLI calls retain the structured error without echoing command arguments', async (t) => {
  const call = await fakeCli(
    t,
    `console.log(JSON.stringify({error:{code:'INVALID_INPUT',message:'Expected a model name'}}));process.exit(1)`,
  );
  await assert.rejects(
    call('dbt_compile', { select: ['private-value'] }),
    (error) => {
      assert.match(error.message, /dbt_compile.*Expected a model name/);
      assert.doesNotMatch(error.message, /private-value/);
      return true;
    },
  );
});

test('stdio reports the MCP tool error text without echoing the request', async (t) => {
  const client = await fakeCli(t, `
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id, method} = JSON.parse(line);
      if (id === undefined) return;
      const result = method === 'tools/call' ? {isError:true, content:[
        {type:'text', text:'CONFLICT: refresh the file'}
      ]} : method === 'tools/list' ? {tools:[{name:'models_get'}]} : {};
      console.log(JSON.stringify({jsonrpc:'2.0', id, result}));
    });
  `, stdioClient);
  t.after(client.close);
  assert.deepEqual(await client.listTools(), ['models_get']);
  await assert.rejects(client.call('dbt_files_save', {content:'private-content'}), error => {
    assert.match(error.message, /dbt_files_save.*CONFLICT: refresh the file/);
    assert.doesNotMatch(error.message, /private-content/);
    return true;
  });
});

test('CLI passes every selector as a separate flag and preserves each value', async (t) => {
  const call = await fakeCli(
    t,
    'console.log(JSON.stringify(process.argv.slice(2)))',
  );
  const selectors = ['stg_orders', 'tag:nightly,config.materialized:table'];
  const args = await call('dbt_compile', {
    project_id: 'project',
    select: selectors,
  });
  assert.deepEqual(
    args.filter((arg) => arg.startsWith('--select=')),
    selectors.map((s) => '--select=' + s),
  );
});

test('authoring reports the verified branch, save, discard, diff and documentation steps', async () => {
  const files = new Map();
  const branch = 'supaflow/test';
  let revision = 1;
  let active = false;
  const log = [];
  const call = async (tool, args) => {
    switch (tool) {
      case 'dbt_git_status':
        return {
          repository: {
            remote_url: 'https://github.com/pungaa/jaffle_shop_sqlserver',
          },
          branches: [],
          branch: {
            name: active ? branch : 'main',
            workspace_revision: revision,
          },
          changedFiles: [...files.keys()].map((path) => ({
            path,
            workingBlobSha256: 'blob',
          })),
        };
      case 'dbt_git_branch':
        active = true;
        return { job_id: tool };
      case 'dbt_git_switch':
        return {};
      case 'dbt_files_list':
        return { revision, files: [...files.keys()].map((path) => ({ path })) };
      case 'dbt_files_save':
        files.set(args.path, args.content);
        return { revision: ++revision };
      case 'dbt_files_get':
        return { content: files.get(args.path) };
      case 'dbt_git_discard':
        files.delete(args.changes[0].path);
        return { job_id: tool };
      case 'dbt_git_diff':
        return { workingContent: files.get(args.path) };
      case 'dbt_compile':
      case 'dbt_run':
      case 'dbt_test':
      case 'dbt_docs_generate':
        return { job_id: tool.slice(4) };
      case 'jobs_status':
        return { job: { status: 'completed' } };
      case 'dbt_docs_get':
        return { revision, path: 'models/sdlc_probe.yml' };
      case 'dbt_docs_save':
        files.set('models/sdlc_probe.yml', args.columns.probe_id);
        return { revision: ++revision };
      case 'dbt_preview':
        return { job_id: 'preview' };
      case 'dbt_run_results':
        return args.job_id === 'test'
          ? {
              nodes: Array.from({ length: 2 }, () => ({
                status: 'pass',
                failures: 0,
                compiled_sql: 'select 1',
              })),
            }
          : {
              preview: {
                model: { path: 'models/sdlc_probe.sql' },
                columns: ['probe_id'],
                rows: [[1]],
              },
            };
      default:
        throw Error(tool);
    }
  };
  await verifyGitAuthoring(call, 'project', branch, undefined, (...fields) =>
    log.push(fields.join(' ')),
  );
  for (const step of [
    'dbt_git_branch',
    'dbt_git_switch',
    'dbt_files_save',
    'dbt_git_discard',
    'dbt_git_diff',
    'dbt_docs_save',
  ]) {
    assert.ok(
      log.some((line) => line.includes(step)),
      'missing progress for ' + step,
    );
  }
  assert.ok(
    log.every((line) => !line.includes('select cast')),
    'progress must omit file contents',
  );
});

test('dbt polling retries transient status reads and requires a clean completion', async () => {
  let calls = 0;
  await waitForJob(async (name, args) => {
    assert.equal(name, 'jobs_status');
    assert.deepEqual(args, { id: 'fixture' });
    if (++calls === 1) throw new McpRetryableError('temporary', 0);
    return { job: { status: 'completed' } };
  }, 'fixture', 0);
  assert.equal(calls, 2);
  await assert.rejects(waitForJob(async () => ({ job: { status: 'completed_with_warning' } }), 'fixture', 0), /Fixture job fixture completed_with_warning/);
});

test('model commands use hyphenated subcommands and JSON stdin, retaining metric error codes', async t => {
  const call = await fakeCli(t, `
    const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    if (process.argv[4] === 'query') {
      console.log(JSON.stringify({error:{code:'ACCESS_DENIED',message:'Check access'}}));
      process.exit(1);
    }
    console.log(JSON.stringify({argv:process.argv.slice(2),input}));
  `, (workspace, file) => createCliCall(workspace, file, ['models_save_draft', 'query_results']));
  const input = { approval: 'private-value', confirm: true, changes: [{ name: 'one' }] };
  assert.deepEqual(await call('models_save_draft', input), {
    argv: ['--workspace','workspace','models','save-draft','--stdin','--json'], input,
  });
  await assert.rejects(call('query_results', { job_id: 'id' }), /ACCESS_DENIED/);
});
