import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { lakeLifecycleCalls, modelFixture, runModelAuthoring, hostedCall } from './model-authoring.mjs';
import { checkUndoPreview, declinedDescription } from './fixtures/model-undo.mjs';

test('undo restores only the declined physical column description to pending', () => {
  const source = { schema: 'demo', table: 'payments' };
  const definition = { datasets: [{ name: 'receipts', source, fields: [{ name: 'amount' }] }] };
  const decision = declinedDescription(source, 'amount', 'generation');
  const current = { editing_revision_id: 'draft', definition, decisions: [decision] };
  const preview = {
    editing_revision_id: 'draft', action: 'undo', decisions_before: [decision], decisions_after: [],
    decision_changes: [{ path: decision.path, before: 'declined', after: 'pending' }],
    shared_draft: definition, after: definition,
  };
  checkUndoPreview(current, preview);
  const review = { editing_revision_id: 'draft', decisions: [decision] };
  checkUndoPreview(review, preview, current);
  checkUndoPreview(review, preview, { editing_revision_id: 'draft', definition });
  assert.throws(() => checkUndoPreview(review, { ...preview, decisions_before: [] },
    { editing_revision_id: 'draft', definition }));
  assert.throws(() => checkUndoPreview(review, preview));
  assert.throws(() => checkUndoPreview({ ...current, editing_revision_id: undefined },
    { ...preview, editing_revision_id: undefined }));
  assert.throws(() => checkUndoPreview(review, preview, { ...current, editing_revision_id: 'stale' }));
  // A matching but malformed path in both responses used to pass.
  const short = ['description', 'payments', 'amount'];
  const malformed = [{ ...decision, path: short }];
  const changes = [{ ...preview.decision_changes[0], path: short }];
  assert.throws(() => checkUndoPreview({ ...current, decisions: malformed },
    { ...preview, decisions_before: malformed, decision_changes: changes }));
  assert.throws(() => checkUndoPreview(current, { ...preview, decision_changes: changes }));
  assert.throws(() => checkUndoPreview(current, { ...preview, after: { datasets: [] } }));
});

const contract = JSON.parse(readFileSync(new URL('../contracts/hosted-tools.json', import.meta.url)));
const env = {
  SUPAFLOW_LIVE_MUTATIONS: 'true',
  SUPAFLOW_E2E_DESTINATION_WRITES_ACK: 'I_ACCEPT_TEST_DESTINATION_WRITES',
  SUPAFLOW_E2E_WORKSPACE_ID: '11111111-1111-4111-8111-111111111111',
  SUPAFLOW_E2E_MODEL_DATASOURCE: '22222222-2222-4222-8222-222222222222',
  SUPAFLOW_E2E_MODEL_SCHEMA: 'synthetic',
  SUPAFLOW_APP_URL: 'http://localhost:3000',
  SUPAFLOW_MCP_URL: 'http://localhost:3000/mcp',
};
test('requires explicit DEV, workspace, physical fixture and both write opt-ins', () => {
  for (const mode of ['cli', 'stdio', 'hosted']) {
    for (const key of Object.keys(env)) {
      if (key === 'SUPAFLOW_MCP_URL' && mode !== 'hosted') continue;
      assert.throws(() => modelFixture(mode, { ...env, [key]: '' }));
    }
    assert.throws(() => modelFixture(mode, { ...env, SUPAFLOW_APP_URL: 'https://example.org' }));
  }
  assert.throws(() => modelFixture('hosted', { ...env, SUPAFLOW_MCP_URL: 'https://example.org/mcp' }));
  assert.throws(() => modelFixture('unknown', env));
});

test('hosted adapter pins the workspace and surfaces expected tool errors', async () => {
  const call = hostedCall({ async callTool(name, args, options) {
    assert.equal(args.workspace_id, 'dev');
    assert.ok(options.quiet && options.allowError);
    if (name === 'models_get') return { structuredContent: { model: 'demo' } };
    return { isError: true, content: [{ type: 'text', text: 'REVIEW_CHANGED. Read again.' }] };
  } }, 'dev');
  assert.deepEqual(await call('models_get', {}), { model: 'demo' });
  await assert.rejects(call('models_save_draft', {}), /REVIEW_CHANGED/);
});

function scenario(change = () => {}, slow = false) {
  const calls = [], log = [];
  let saved = 0, archived = false, draft = null, publication_id = null, model, metric;
  let checks = [], previews = [], job = 0, reads = 0, state = 1;
  const current = () => ({ model, draft_id: draft, archived, state_version: state,
    datasource_id: env.SUPAFLOW_E2E_MODEL_DATASOURCE, publication_id, publication: publication_id ? 4 : null });
  const review = () => ({ approval: 'approval-' + saved + '-' + state, editing_revision_id: draft ?? publication_id });
  const description = () => ({ model, metric, publication: 4, revision: 'pinned' });
  const call = async (name, a) => {
    calls.push([name, a]);
    if (name === 'models_prepare_draft' || name === 'models_save_draft') assert.equal(a.decisions, undefined);
    if (name === 'models_validate' && a.mode !== 'poll') assert.equal(a.mode, undefined);
    if (a.confirm && a.approval !== review().approval) throw Error('REVIEW_CHANGED');
    switch (name) {
      case 'models_list':
        return { models: saved && archived === a.archived && a.page === 2 ? [current()] : [], has_more: a.page === 1 };
      case 'models_prepare_draft':
        model = a.model;
        metric ??= a.changes[1].name;
        return { ...review(), model, generation_id: null, after: { name: model } };
      case 'models_save_draft':
        assert.equal(a.confirm, true);
        draft = 'draft' + ++saved;
        return { model, revision_id: draft };
      case 'models_get':
        if (a.section === 'metrics') return { metrics: [{ name: metric }] };
        return { ...review(), revision_id: draft ?? publication_id, publication_id, status: draft ? 'draft' : 'published',
          datasets: [{ primary_key: [saved === 1 ? 'as_of_date' : 'customer_key'] }] };
      case 'models_revert_draft':
        if (a.action === 'undo') throw Error('INVALID_UNDO');
        if (!publication_id) throw Error('ARCHIVE_REQUIRED');
        if (!a.confirm) return { ...review(), action: 'discard' };
        draft = null;
        return { revision_id: publication_id };
      case 'models_validate': {
        const remaining = slow && checks[1]?.status === 'missing';
        if (a.mode !== 'poll' && !a.confirm)
          return { ...review(), checks, estimated_jobs: remaining ? 1 : 2, submitted: [] };
        const bad = saved === 1;
        const submitted = [];
        if (a.confirm) {
          const id = bad ? 'bad' : 'key';
          submitted.push(id);
          checks = [{ kind: 'key', status: bad ? 'failed' : 'pass', job_id: id },
            { kind: 'metric', status: bad ? 'blocked' : 'pass' }];
          previews = [{ job_id: id, rows: [[0, 2, 0, bad ? 1 : 0]] }];
          if (remaining) submitted.pop();
          if (slow && !bad && !remaining) checks[1].status = 'missing';
          else if (!bad) {
            submitted.push('metric');
            checks[1].job_id = 'metric';
            previews.push({ job_id: 'metric', rows: [['24000.00']] });
          }
        }
        return { ...review(), checks, previews, failures: [], submitted, ready: !bad };
      }
      case 'models_publish':
        if (saved === 1) return { ready: false, checks };
        if (!a.confirm) return { ...review(), ready: true, checks };
        draft = null;
        publication_id = 'published';
        return { publication_id, publication: 4 };
      case 'metrics_search':
        return { metrics: publication_id && !archived ? [description()] : [], has_more: false };
      case 'metrics_describe': return description();
      case 'metric_query':
        if (archived) throw Error('UNKNOWN_MODEL');
        assert.equal(a.revision, 'pinned');
        reads = 0;
        return { job_id: 'query' + ++job };
      case 'query_results':
        if (!a.job_id.startsWith('query')) throw Error('ACCESS_DENIED');
        assert.equal(a.job_id, 'query' + job);
        if (!reads++) return { status: 'running' };
        return { status: 'completed', result: { ...description(), job_id: a.job_id, governance: 'governed',
          truncated: false, has_more: false, rows: job === 1 ? [['24000.00']] :
            [['Orchard Demo Industries','11800.00'], ['Northstar Demo Labs','12200.00']] } };
      case 'models_archive':
      case 'models_restore':
        if (!a.confirm) return { ...review(), model: current() };
        archived = name === 'models_archive';
        state++;
        return { archived, model, publication: current().publication };
      default: throw Error('Unexpected tool ' + name);
    }
  };
  const run = () => runModelAuthoring(async (name, a) => {
    const result = await call(name, a);
    change(name, a, result);
    return result;
  }, modelFixture('cli', env), { log: line => log.push(line), intervalMs: 0 });
  return { calls, log, run, current };
}

test('publishes in Supaflow without creating warehouse views, polls original jobs and finishes archived', async () => {
  const { calls, current, run } = scenario();
  await run();
  const count = name => calls.filter(([tool]) => tool === name);
  assert.deepEqual(new Set(calls.map(([n]) => n).filter(n => n.startsWith('models_'))), new Set(contract.authoringTools.filter(name => name !== 'models_publish_to_warehouse')));
  assert.equal(count('models_publish_to_warehouse').length, 0);
  assert.deepEqual(new Set(lakeLifecycleCalls(contract)), new Set(['workspaces_list', ...calls.map(([name]) => name)]));
  assert.equal(count('models_validate').filter(([, a]) => a.confirm).length, 2);
  assert.equal(count('metric_query').length, 3); // includes archived rejection
  assert.equal(count('query_results').length, 5);
  assert.equal(current().state_version, 4);
  assert.equal(current().archived, true);
  assert.equal(current().publication_id, 'published');
  assert.equal(current().draft_id, null);
});

for (const [reason, change] of [
  ['partial result', (name, a, r) => { if (r.result) r.result.truncated = true; }],
  ['wrong total', (name, a, r) => { if (r.result) r.result.rows = [['0']]; }],
  ['wrong revision', (name, a, r) => { if (r.result) r.result.revision = 'other'; }],
  ['failed job', (name, a, r) => { if (r.status === 'running') r.status = 'failed'; }],
  ['validation mismatch', (name, a, r) => { if (name === 'models_validate' && a.mode === 'poll') r.failures = [{}]; }],
  ['lost restore response', (name, a) => { if (name === 'models_restore' && a.confirm) throw Error('private-value'); }],
]) {
  test('stops and archives after ' + reason, async () => {
    const { current, run, log } = scenario(change);
    await assert.rejects(run(), error => !error.message.includes('private-value'));
    assert.equal(current().archived, true);
    assert.doesNotMatch(log.join(' '), /private-value/);
  });
}

test('records interrupted validation IDs and stops without submitting more work', async () => {
  const { calls, run, current, log } = scenario((name, a, r) => {
    if (name === 'models_validate' && a.confirm) r.interrupted = true;
  });
  await assert.rejects(run(), /Validation interrupted/);
  assert.ok(log.includes('JOB validation bad'));
  assert.equal(calls.filter(([n, a]) => n === 'models_validate' && a.confirm).length, 1);
  assert.equal(current().archived, true);
});

test('refuses to save or clean up a pre-existing head', async () => {
  const { calls, run } = scenario((name, a, r) => {
    if (name === 'models_prepare_draft') r.editing_revision_id = 'existing';
  });
  await assert.rejects(run());
  assert.ok(!calls.some(([, a]) => a.confirm));
});

test('checks ownership and archives after losing the first save response', async () => {
  const { run, current, calls } = scenario(name => {
    if (name === 'models_save_draft') throw Error('transport failed');
  });
  await assert.rejects(run(), /models_save_draft failed/);
  assert.equal(calls.filter(([name]) => name === 'models_save_draft').length, 1);
  assert.equal(current().archived, true);
});

test('never archives a different draft after a rejected initial save', async () => {
  const { run, current } = scenario((name, a, r) => {
    if (name === 'models_save_draft') throw Error('REVIEW_CHANGED');
    if (name === 'models_get') r.metrics = [];
  });
  await assert.rejects(run(), /REVIEW_CHANGED/);
  assert.equal(current().archived, false);
});

test('a slow key permits exactly one submission of the still-missing metric', async () => {
  const { run, calls } = scenario(undefined, true);
  await run();
  assert.equal(calls.filter(([n, a]) => n === 'models_validate' && a.confirm).length, 3);
});

// Force two pages on the tiny Lake fixture. Give only the last diff page
// approval, but put validation approval on the first plan summary.
function paged(name, a, r) {
  if (a.confirm) return;
  if (name === 'models_validate') {
    if (a.job_id) {
      r.checks = r.checks.filter(c => c.job_id === a.job_id);
      r.previews = r.previews.filter(p => p.job_id === a.job_id);
      return;
    }
    r.failures ??= [];
    r.status_counts = {};
    for (const c of r.checks) r.status_counts[c.status] = (r.status_counts[c.status] ?? 0) + 1;
    r.checks = a.preview_cursor ? r.checks.slice(1) : r.checks.slice(0, 1);
    r.previews = [];
    if (a.mode === 'poll' || a.preview_cursor) delete r.approval;
  } else if (['models_prepare_draft', 'models_publish', 'models_revert_draft'].includes(name)) {
    const second = !!a.preview_cursor;
    r.counts = { after: 1, checks: r.checks?.length ?? 0 };
    r.items = second ? (r.checks ?? []).map(value => ({ section: 'checks', value }))
      : [{ section: 'after', value: r.after ?? {name: a.model} }];
    delete r.after;
    delete r.checks;
    if (!second) delete r.approval;
  } else return;
  r.next_cursor = a.preview_cursor ? null : 'second-page';
}

test('uses complete draft reviews, first-page validation approval and only the submitted jobs for samples', async () => {
  const { run, calls, current } = scenario(paged, true);
  await run();
  const validation = calls.filter(([tool]) => tool === 'models_validate').map(([,a]) => a);
  assert.equal(validation.filter(a => a.confirm).length, 3);
  assert.deepEqual(validation.filter(a => a.job_id).map(a => a.job_id), ['bad','key','metric']);
  assert.ok(validation.every(a => !a.job_id || (a.mode === 'poll' && !a.confirm && !a.preview_cursor)));
  assert.ok(calls.every(([,a]) => !a.preview_cursor || (!a.confirm && !a.approval)));
  assert.ok(calls.some(([name,a]) => name === 'models_prepare_draft' && a.preview_cursor));
  assert.equal(current().archived, true);
});

for (const [reason, corrupt] of [
  ['early approval', r => { r.approval = 'too early'; }],
  ['missing entries', r => { r.items = []; }],
  ['looping cursor', r => { r.next_cursor = 'second-page'; delete r.approval; }],
  ['changed head', r => { if (!r.next_cursor) r.editing_revision_id = 'changed'; }],
]) {
  test('rejects a paged draft before saving on ' + reason, async () => {
    const {run, calls} = scenario((name,a,r) => {
      paged(name,a,r);
      if (name === 'models_prepare_draft') corrupt(r);
    });
    await assert.rejects(run(), /Premature approval|Incomplete review|Invalid review cursor|Changed review/);
    assert.ok(!calls.some(([,a]) => a.confirm));
  });
}

test('a job finishing between validation pages restarts only the poll and discards stale rows', async () => {
  let stale = true;
  const { run, calls, current } = scenario((name, a, r) => {
    paged(name, a, r);
    if (name !== 'models_validate' || a.mode !== 'poll' || !stale) return;
    if (a.preview_cursor) {
      stale = false;
      throw Error('REVIEW_CHANGED');
    }
    r.checks = [{ kind: 'key', status: 'running', job_id: 'bad' }];
    r.status_counts = { running: 1, blocked: 1 };
  });
  await run();
  assert.equal(stale, false);
  assert.equal(calls.filter(([n, a]) => n === 'models_validate' && a.confirm).length, 2);
  assert.equal(current().archived, true);
});

test('rejects a validation sample for a different job without resubmission', async () => {
  const {run, calls, current} = scenario((name,a,r) => {
    paged(name,a,r);
    if (name === 'models_validate' && a.job_id) r.previews = [{job_id:'other'}];
  });
  await assert.rejects(run(), /Wrong validation detail/);
  assert.equal(calls.filter(([name,a]) => name === 'models_validate' && a.confirm).length, 1);
  assert.equal(current().archived, true);
});

test('transient result reads are retried without submitting another query', async () => {
  let interrupted = false;
  const { run, calls } = scenario((name, a, r) => {
    if (r.status === 'running' && !interrupted) {
      interrupted = true;
      throw Error('TEMPORARY_UPSTREAM_FAILURE');
    }
  });
  await run();
  assert.equal(calls.filter(([n]) => n === 'metric_query').length, 3);
});

test('reports both the job failure and the cleanup failure without raw diagnostics', async () => {
  const { run } = scenario((name, a, r) => {
    if (r.status === 'running') r.status = 'failed';
    if (name === 'models_archive') throw Error('ACCESS_DENIED private-value');
  });
  await assert.rejects(run(), error => /query result.*cleanup.*ACCESS_DENIED/.test(error.message) &&
    !error.message.includes('private-value'));
});

test('a transient model read in cleanup retries the read only', async () => {
  let lost = false, retries = 0;
  const { run, current } = scenario((name, a) => {
    if (name === 'models_restore' && a.confirm) {
      lost = true;
      throw Error('response lost');
    }
    if (lost && name === 'models_list' && !retries++) throw Error('Model operation unavailable. Check access.');
  });
  await assert.rejects(run(), /models_restore failed/);
  assert.equal(current().archived, true);
});
