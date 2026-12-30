import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';

export const metricCalls = ['metrics_search', 'metrics_describe', 'metric_query', 'query_results'];
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const pending = status => ['queued', 'picked', 'running'].includes(status);
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

// Discovery must include warehouse publication. The managed Lake fixture
// publishes only in Supaflow and must never request native view creation.
export function lakeLifecycleCalls(contract) {
  return ['workspaces_list', ...contract.authoringTools.filter(name => name !== 'models_publish_to_warehouse'), ...metricCalls];
}

export function modelFixture(mode, env = process.env) {
  check(['cli', 'stdio', 'hosted'].includes(mode), 'Choose hosted, cli or stdio');
  check(env.SUPAFLOW_APP_URL === 'http://localhost:3000' &&
    (mode !== 'hosted' || env.SUPAFLOW_MCP_URL === env.SUPAFLOW_APP_URL + '/mcp'), 'Explicit local DEV endpoint required');
  check(env.SUPAFLOW_LIVE_MUTATIONS === 'true' &&
    env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK === 'I_ACCEPT_TEST_DESTINATION_WRITES', 'Both live write opt-ins required');
  const workspace = env.SUPAFLOW_E2E_WORKSPACE_ID;
  const datasource = env.SUPAFLOW_E2E_MODEL_DATASOURCE;
  const schema = env.SUPAFLOW_E2E_MODEL_SCHEMA;
  check(uuid.test(workspace) && uuid.test(datasource) && schema && /^[a-z0-9_]+$/.test(schema),
    'Specify fixture workspace and datasource UUIDs and physical schema');
  return { workspace, datasource, schema };
}

export function hostedCall(client, workspace_id) {
  return async (name, args) => {
    const result = await client.callTool(name, { ...args, workspace_id }, { quiet: true, allowError: true });
    if (result.isError) throw Error(result.structuredContent?.error?.code || result.content?.[0]?.text);
    return result.structuredContent;
  };
}

export async function runModelAuthoring(call, { datasource, schema }, { log = console.log, intervalMs = 1500 } = {}) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const model = 'authoring_e2e_' + suffix;
  const metric = 'paid_usd_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const target = { datasource, model };
  const selection = { model, metric };
  const table = 'expansion_audience';
  const dimension = table + '.customer_name';
  const total = [['24000.00']];
  const grouped = [['Northstar Demo Labs', '12200.00'], ['Orchard Demo Industries', '11800.00']];
  const jobs = new Set();
  let attempted = false, created = false;
  let failure;

  async function invoke(name, args, denial) {
    const read = name === 'models_list' || name === 'models_get' || name === 'query_results' ||
      (name === 'models_validate' && args.mode === 'poll') || (name === 'models_archive' && !args.confirm);
    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await call(name, args);
        break;
      } catch (error) {
        const code = error.message.match(/\b(REVIEW_CHANGED|INVALID_UNDO|ARCHIVE_REQUIRED|ACCESS_DENIED|UNKNOWN_MODEL|TEMPORARY_UPSTREAM_FAILURE|MODEL_REQUIRED|DRAFT_REQUIRED|CHECKS_REQUIRED|STALE_BINDING|INSUFFICIENT_CREDITS|INVALID_REQUEST|INVALID_DEFINITION)\b/)?.[1];
        if (denial && code === denial) {
          log('PASS ' + name + ' rejected ' + denial);
          return;
        }
        if (read && attempt < 2 && (code === 'TEMPORARY_UPSTREAM_FAILURE' || error.retryAfterMs != null ||
            /transport failed|timed out|ECONNRESET|Model operation unavailable/.test(error.message))) {
          await sleep(Math.max(intervalMs, error.retryAfterMs || 0));
          continue;
        }
        const failure = Error(name + ' failed' + (code ? ' ' + code : '') + (denial ? ' expecting ' + denial : ''));
        throw Object.assign(failure, { code });
      }
    }
    check(!denial, name + ' unexpectedly accepted ' + denial);
    return result;
  }
  function approved(input, preview) {
    check(preview.approval, 'Missing approval');
    return { ...input, confirm: true, approval: preview.approval };
  }
  // Follow read cursors only. Never replay a confirmed submission to get another page.
  async function review(name, args) {
    const first = await invoke(name, args);
    if (!('next_cursor' in first)) return first;
    const validation = name === 'models_validate';
    const summary = validation ? first.status_counts : first.counts;
    const counts = new Map(Object.keys(summary).map(k => [k, 0]));
    const count = key => {
      check(counts.has(key), 'Unexpected review entry');
      counts.set(key, counts.get(key) + 1);
    };
    const checks = [], seen = new Set();
    let page = first, after;
    for (;;) {
      check(page.editing_revision_id === first.editing_revision_id &&
        same(validation ? page.status_counts : page.counts, summary), 'Changed review');
      if (validation) {
        check(!page.submitted.length && !page.failures.length && !page.previews.length,
          'Unexpected work, failure or samples in validation summary');
        checks.push(...page.checks);
        for (const c of page.checks) count(c.status);
      } else {
        check(!page.approval || page.next_cursor === null, 'Premature approval');
        for (const {section, value} of page.items) {
          count(section);
          if (section === 'after') after = value;
          if (section === 'checks') checks.push(value);
        }
      }
      if (page.next_cursor === null) break;
      check(page.next_cursor && !seen.has(page.next_cursor), 'Invalid review cursor');
      seen.add(page.next_cursor);
      page = await invoke(name, { ...args, preview_cursor: page.next_cursor });
    }
    for (const [key, count] of Object.entries(summary))
      check(counts.get(key) === count, 'Incomplete review');
    // The fixture only consumes the draft name and publication check IDs.
    if (validation) return { ...first, checks };
    return { ...first, after, checks, approval: page.approval };
  }
  async function find(archived) {
    for (let page = 1; page <= 1000; page++) {
      const result = await invoke('models_list', { datasource, page, archived });
      const row = result.models.find(m => m.model === model);
      if (row) {
        check(row.datasource_id === datasource && row.archived === archived, 'Wrong model scope');
        return row;
      }
      if (result.has_more === false) return;
    }
    throw Error('Incomplete model inventory');
  }
  async function discover(visible) {
    const result = await invoke('metrics_search', { keywords: metric });
    check(result.has_more === false && result.metrics.some(m => m.model === model && m.metric === metric) === visible,
      'Unexpected published metric visibility');
  }
  async function save(changes, expected) {
    const args = { ...target, changes };
    const preview = await review('models_prepare_draft', args);
    check(preview.model === model && preview.after.name === model && preview.editing_revision_id === expected &&
      preview.generation_id === null, 'Unexpected editing head');
    const input = approved(args, preview);
    attempted = true;
    const saved = await invoke('models_save_draft', input);
    created = true;
    check(saved.model === model && saved.revision_id && saved.revision_id !== expected, 'Missing new draft');
    if (!expected) await invoke('models_save_draft', input, 'REVIEW_CHANGED');
    const head = await invoke('models_get', { ...target, section: 'datasets', names: [table] });
    check(head.status === 'draft' && head.revision_id === saved.revision_id &&
      same(head.datasets[0].primary_key, [expected ? 'customer_key' : 'as_of_date']), 'Wrong saved draft');
    return head.revision_id;
  }
  function record(id, kind) {
    check(id && !jobs.has(id), 'Missing or duplicate job');
    jobs.add(id);
    log('JOB ' + kind + ' ' + id);
  }
  async function poll(read, busy) {
    const until = Date.now() + 180000;
    for (;;) {
      const result = await read();
      if (!busy(result)) return result;
      check(Date.now() < until, 'Polling timed out');
      await sleep(intervalMs);
    }
  }
  async function validate(bad, revision) {
    const args = target;
    const plan = await invoke('models_validate', args);
    check(plan.editing_revision_id === revision && plan.estimated_jobs === 2 && !plan.submitted.length, 'Wrong validation plan');
    async function submit(preview) {
      const { submitted, interrupted } = await invoke('models_validate', approved(args, preview));
      for (const id of submitted) record(id, 'validation');
      check(!interrupted, 'Validation interrupted');
      return submitted;
    }
    const submitted = await submit(plan);
    const read = () => poll(async () => {
      let r;
      try {
        r = await review('models_validate', { ...target, mode: 'poll' });
      } catch (error) {
        // A job can finish between pages. Drop the partial set and restart
        // the read within the existing timeout, never the submission.
        if (error.code === 'REVIEW_CHANGED') return null;
        throw error;
      }
      check(!r.submitted.length && !r.failures.length && r.editing_revision_id === revision, 'Unexpected validation work or failure');
      return r;
    }, r => !r || r.checks.some(c => pending(c.status)));
    let result = await read();
    // The server may return after the key's time budget, before starting the metric.
    const onlyMetricMissing = r => r.checks.length === 2 &&
      r.checks.some(c => c.kind === 'key' && c.status === 'pass' && c.job_id === submitted[0]) &&
      r.checks.some(c => c.kind === 'metric' && c.status === 'missing' && !c.job_id);
    if (!bad && submitted.length === 1 && onlyMetricMissing(result)) {
      const remaining = await review('models_validate', args);
      check(remaining.editing_revision_id === revision && remaining.estimated_jobs === 1 &&
        !remaining.submitted.length && onlyMetricMissing(remaining), 'Validation plan changed');
      const next = await submit(remaining);
      check(next.length === 1, 'Unexpected remaining work');
      submitted.push(...next);
      result = await read();
    }
    const key = result.checks.find(c => c.kind === 'key');
    const measure = result.checks.find(c => c.kind === 'metric');
    if (result.status_counts) {
      for (const job_id of submitted) {
        const detail = await invoke('models_validate', { ...target, mode: 'poll', job_id });
        check(detail.editing_revision_id === revision && !detail.submitted.length && !detail.failures.length &&
          same(detail.checks, result.checks.filter(c => c.job_id === job_id)) &&
          detail.previews.length === 1 && detail.previews[0].job_id === job_id, 'Wrong validation detail');
        result.previews.push(detail.previews[0]);
      }
    }
    const rows = c => result.previews.find(p => p.job_id === c.job_id)?.rows;
    check(result.ready === !bad && key.status === (bad ? 'failed' : 'pass') &&
      measure.status === (bad ? 'blocked' : 'pass') && same(rows(key), [[0, 2, 0, bad ? 1 : 0]]) &&
      same(submitted, bad ? [key.job_id] : [key.job_id, measure.job_id]) &&
      (bad ? !measure.job_id : same(rows(measure), total)), 'Unexpected validation outcome');
    if (bad) await invoke('query_results', { job_id: key.job_id }, 'ACCESS_DENIED');
    log(bad ? 'PASS duplicate key blocked the metric' : 'PASS repaired key and metric');
    return submitted;
  }
  async function transition(name, header) {
    const preview = await invoke(name, target);
    check(preview.model.model === model && preview.model.datasource_id === datasource &&
      preview.model.state_version === header.state_version && preview.model.publication_id === header.publication_id &&
      preview.model.draft_id === header.draft_id, 'Model changed before transition');
    const input = approved(target, preview);
    const result = await invoke(name, input);
    check(result.archived === (name === 'models_archive') && result.publication === header.publication,
      'Unexpected archive or restore outcome');
    return input;
  }
  async function cleanup() {
    const live = await find(false);
    if (!created) {
      // A lost first save response is ambiguous. Check the independently
      // generated metric before archiving a draft we never saw acknowledged.
      if (!live) return;
      const head = await invoke('models_get', { ...target, section: 'metrics', names: [metric] });
      check(live.draft_id && !live.publication_id && head.metrics.some(m => m.name === metric),
        'Cannot verify ownership of draft');
    }
    if (live) await transition('models_archive', live);
    check(await find(true), 'Archive cleanup unverified');
    log('PASS final archive ' + model);
  }
  log('MODEL ' + model);
  try {
    check(!await find(false) && !await find(true), 'Model name already exists');
    const first = await save([
      { section: 'datasets', name: table, patch: {
        source: { datasource_id: datasource, catalog: 'lake', schema, table },
        fields: ['paid_invoice_amount', 'customer_name', 'customer_key', 'as_of_date'].map(name => ({ name })),
        primary_key: ['as_of_date'],
      } },
      { section: 'metrics', name: metric, patch: { dataset: table, expression: { sql: 'SUM(expansion_audience.paid_invoice_amount)' },
        allowed_dimensions: [dimension], allowed_joins: [] } },
    ], null);
    await invoke('models_revert_draft', { ...target, action: 'undo' }, 'INVALID_UNDO');
    await invoke('models_revert_draft', { ...target, action: 'discard' }, 'ARCHIVE_REQUIRED');
    await validate(true, first);
    const blocked = await review('models_publish', target);
    check(blocked.ready === false && !blocked.approval, 'Blocked publication offered approval');
    await discover(false);
    const repaired = await save([{ section: 'datasets', name: table, patch: { primary_key: ['customer_key'] } }], first);
    const ids = await validate(false, repaired);
    const previous = await review('models_publish', target);
    const wording = description => [{ section: 'metrics', name: metric, patch: { description } }];
    const edited = await save(wording('Synthetic validation trial'), repaired);
    await invoke('models_publish', approved(target, previous), 'REVIEW_CHANGED');
    const publish = await review('models_publish', target);
    check(publish.ready && publish.editing_revision_id === edited && same(publish.checks.map(c => c.job_id), ids),
      'Wording edit lost validated evidence');
    const { publication_id, publication } = await invoke('models_publish', approved(target, publish));
    check(publication_id && publication, 'Missing publication');
    log('PUBLICATION ' + publication + ' ' + publication_id);
    await discover(true);
    const description = await invoke('metrics_describe', selection);
    const revision = description.revision;
    check(revision && description.publication === publication, 'Wrong published revision');
    const query = { ...selection, revision };
    for (const dimensions of [[], [dimension]]) {
      const { job_id } = await invoke('metric_query', { ...query, dimensions });
      record(job_id, dimensions.length ? 'by_customer' : 'total');
      const { status, result } = await poll(() => invoke('query_results', { job_id }), r => pending(r.status));
      check(status === 'completed' && result.job_id === job_id && result.governance === 'governed' &&
        result.revision === revision && result.truncated === false && result.has_more === false &&
        same(result.rows.slice().sort(), dimensions.length ? grouped : total), 'Wrong, failed or partial query result');
    }
    log('PASS USD 24000, Northstar 12200, Orchard 11800');
    const temporary = await save(wording('Temporary draft'), publication_id);
    const discard = { ...target, action: 'discard' };
    const preview = await review('models_revert_draft', discard);
    check(preview.editing_revision_id === temporary && preview.action === 'discard', 'Wrong discard target');
    await invoke('models_revert_draft', approved(discard, preview));
    const live = await find(false);
    check(live.publication_id === publication_id && live.draft_id === null, 'Discard changed publication');
    const stale = await transition('models_archive', live);
    await discover(false);
    await invoke('metric_query', query, 'UNKNOWN_MODEL');
    const archived = await find(true);
    check(archived.publication_id === publication_id, 'Archive changed publication');
    await transition('models_restore', archived);
    await invoke('models_archive', stale, 'REVIEW_CHANGED');
    await discover(true);
    check((await invoke('metrics_describe', selection)).revision === revision &&
      (await find(false)).publication_id === publication_id, 'Restore changed publication');
    log('PASS discarded draft, archived and restored original publication');
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (attempted) {
      try {
        await cleanup();
      } catch (error) {
        throw Error((failure ? failure.message + ', ' : '') + 'cleanup failed for ' + model + ' ' + error.message);
      }
    }
  }
}
