import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { assertSequentialSchemaPages } from './schema-pagination-contract.mjs';

const root = new URL('../plugins/supaflow/skills/', import.meta.url);
const read = relative => fs.readFileSync(new URL(relative, root), 'utf8');
const entry = read('using-supaflow/SKILL.md');
const setup = read('setup/SKILL.md');
const safe = read('using-supaflow/safety.md');
const contracts = read('using-supaflow/response-contracts.md');
const pipelines = read('supaflow-pipelines/SKILL.md');
const jobs = read('supaflow-jobs/SKILL.md');
const datasources = read('supaflow-datasources/SKILL.md');
const schedules = read('supaflow-schedules/SKILL.md');
const fixture = JSON.parse(fs.readFileSync(new URL('fixtures/hosted-results.json', import.meta.url), 'utf8'));

function contains(name, source, pattern) { test(name, () => assert.match(source, pattern)); }
function documentedFields(tool, keys) {
  const row = contracts.split('\n').find(line => line.startsWith('| `' + tool + '` |'));
  assert(row, `missing response contract for ${tool}`);
  for (const key of keys) assert(row.includes('`' + key + '`'), `undocumented ${tool} field: ${key}`);
}
contains('setup identifies the connected account', setup, /auth_status[\s\S]*user_id[\s\S]*organization_name[\s\S]*organization_id/);
contains('connection inventory uses the confirmed workspace', setup,
  /`workspaces_list`.*`workspace_id`.*`datasources_list`/);
contains('a null organization ID identifies a personal account', setup,
  /null organization ID[^.]*personal account/i);
contains('workspace choice is explicit', entry, /ask the user to choose and stop/);
contains('all scoped calls pass a workspace ID', entry, /workspace_id` explicitly on every scoped call/);
contains('host-prefixed names are resolved', entry, /actual tool names.*host prefix/);
contains('reconnect invalidates previous identity/workspace assumptions', entry, /reconnecting or changing accounts, discard cached IDs/);
test('hosted workspace selection is never a local mutation', () => {
  assert.match(entry, /no implicit selected workspace/);
  assert.doesNotMatch(entry + setup, /\bworkspaces_select\b/);
});
contains('host approvals are not packaged grants', entry, /Do not change the host's tool permissions/);
contains('local agent lifecycle stays outside hosted', entry, /hosted server cannot install, start, stop, upgrade/);
for (const [skill, command] of [['manage-supaflow-agent', 'agent'], ['build-supaflow-connector', 'connectors']]) {
  test(`local requests route to bundled ${skill} and check access on the intended host`, () => {
    for (const source of [entry, setup]) assert(source.includes(`(../${skill}/SKILL.md)`));
    const guide = read(`${skill}/SKILL.md`);
    assert.match(guide, /intended (?:machine|host)/);
    assert(guide.includes(`supaflow ${command} --help`));
  });
}
contains('normal sync can be authorized by the direct request', entry, /clear request to run one normal sync authorizes that run/);
contains('mutation retries reconcile first', safe, /Never blindly repeat create, edit, sync/);
contains('read retries require an explicit retryable error', entry, /only when `retryable: true`/);
contains('read retries respect backoff', entry, /retry_after_ms/);
contains('destructive actions require immediate confirmation', safe, /explicit confirmation immediately before the call/);
contains('plaintext credentials never go through the client', entry, /Never send plaintext credentials/);
contains('encrypted envelopes must not be fabricated', safe, /fabricate encrypted envelopes/);

test('dbt authoring waits for setup before editing and binds discard to confirmed paths and hashes', () => {
  assert.match(entry, /poll the returned `init_job_id`.*before listing or editing files/);
  assert.match(entry, /Before `dbt_git_discard`[^.]*explicit confirmation/);
  for (const field of ['expected_working_blob_sha256', 'expected_head_blob_sha256']) {
    assert(entry.includes(`\`${field}\``));
  }
});

contains('datasource init comes before creation', datasources, /datasources_init\(connector, role\)/);
const createDatasource = read('create-datasource/SKILL.md');
for (const [name, source] of [['task', createDatasource], ['guide', datasources]]) {
  contains(`datasource ${name} resolves both connection roles`, source, /role: "SOURCE"[\s\S]*role: "DESTINATION"/);
  contains(`datasource ${name} carries the explicit role into init and create`, source, /same explicit role[\s\S]*datasources_create|same explicit role to both `datasources_init` and `datasources_create`/);
  contains(`datasource ${name} preserves explicit configuration choices`, source, /preserve explicit choices/);
}
contains('server-side datasource copy is supported', datasources, /copy_from_identifier/);
contains('catalog inspection does not refresh', datasources, /refresh: false/);
contains('catalog reset waits for restoration, not job terminal alone', datasources, /catalog_reset\.maintenance_active` is false[\s\S]*terminal job alone is insufficient/);

contains('pipeline duplicates use hosted ID fields', pipelines, /sourceDatasourceId.*destinationDatasourceId/);
contains('pipeline plans use actual config, not local config_summary', pipelines, /actual `config`, `object_count_total`, `objects_preview`, and `object_preview_truncated`/);
contains('truncated plan subset names come from catalog pages', pipelines, /Page `datasources_catalog` to resolve exact/);
contains('pipeline creation is explicitly confirmed', pipelines, /confirmed: true` only after that final approval/);
contains('signed plans cannot cross account/workspace or expiry', pipelines, /expired or different-user\/workspace plan/);
contains('creation requires live verification, not invented verification wrapper', pipelines, /Reread `pipelines_get` and the complete selected-object pages/);
contains('saved config is not guessed from init', contracts, /Do not call `pipelines_init` to pretend/);
contains('sparse schema pages cannot terminate early', contracts, /while `has_more` is true, even if `objects` is empty or shorter than limit/);
contains('schema offsets advance by raw page size', contracts, /Advance offset by limit/);
test('inventory cursors require schema support and advance by the last returned ID', () => {
  const inventory = contracts.split('\n').find(line => line.includes('`after_id`'));
  assert(inventory, 'missing cursor instructions');
  assert.match(inventory, /when the loaded .*`datasources_list`.*`pipelines_list`.*schema supports/i);
  assert.match(inventory, /`sort: "id"`.*last returned ID.*`after_id`.*empty page/i);
});
contains('ordinary sync never full-resyncs or resets', pipelines, /full_resync: false`.*reset_target: false/);
contains('full resync or reset is not automatic recovery', pipelines, /Never turn these flags on as an automatic failure-recovery step/);

contains('job monitoring uses exact ID and status tool', jobs, /Call `jobs_status\(id\)` and read `job.status`/);
contains('terminal details are required', jobs, /Once terminal, call `jobs_get\(id\)` before the final summary/);
contains('skipped jobs stop polling and are not automatically retried', jobs,
  /A skipped job[\s\S]*report its returned reason[\s\S]*stop polling[\s\S]*do not automatically rerun/);
contains('jobs and pipelines are not conflated', jobs, /Do not count jobs as pipelines/);
contains('null response does not invent logs', jobs, /Null response means no further stored detail/);
contains('missing rows are unavailable, not zero', jobs, /Missing row counts are unavailable, not zero/);
contains('empty details do not prove zero rows', jobs, /empty details list alone does not prove/);
contains('cancellation requires current state and confirmation', jobs, /explicit confirmation immediately before `jobs_cancel`/);
contains('schedule timing uses UTC', schedules, /five-field UTC cron expression/);
contains('schedule timezone is reviewed', schedules, /do not silently assume the user's local timezone or UTC/);
contains('schedule create/list cron names remain distinct', schedules, /schedule.cron`.*`cron_schedule`/);
contains('schedule history baseline is captured before triggering', schedules,
  /Before triggering, read `schedules_history[\s\S]*record the existing `execution_id` values as a baseline/);
contains('schedule trigger response is not a job-ID response', schedules,
  /schedule.status: "triggered"`[\s\S]*does not return a job ID/);
contains('schedule/execution IDs cannot be passed to job tools', schedules,
  /Never pass the schedule ID or an execution ID to `jobs_status`, `jobs_get`, or `jobs_logs`/);
contains('new execution is correlated with the pre-trigger baseline', schedules,
  /actual `execution_id` and `triggered_at`, comparing with the pre-trigger baseline/);
contains('monitoring follows the resolved execution, not the latest job', schedules,
  /monitor that same execution through `schedules_history`, matching its `execution_id` on every poll/);
contains('job polling requires an explicit execution/job association', schedules,
  /Poll job tools only if an actual returned response explicitly links a real job ID to that resolved execution/);
contains('missing or concurrent execution history is reported as unresolved', schedules,
  /no new execution, multiple new executions cannot be correlated unambiguously[\s\S]*cannot be resolved\/monitored/);
contains('unresolved schedule monitoring never retriggers or claims completion', schedules,
  /do not claim completion, invent an associated job, widen to another workspace, or rerun the schedule/);
contains('safety guidance does not imply every schedule returns a job ID', safe,
  /Schedule runs return only a trigger acknowledgement[\s\S]*only for an explicitly associated job ID/);
contains('response reference documents the trigger and history wrappers', contracts,
  /`schedules_run`[^\n]*no job ID[\s\S]*`schedules_history`[^\n]*`schedule_id`, `executions`/);

test('fixture: personal identity and datasource/project linkage', () => {
  assert.equal(fixture.auth_status.organization_id, null);
  assert.equal(fixture.auth_status.organization_name, null);
  assert.equal(fixture.datasources_list.total, fixture.datasources_list.datasources.length);
  assert.equal(fixture.projects_list.projects[0].destinationDatasourceId,
    fixture.datasources_list.datasources[1].id);
  documentedFields('auth_status', ['organization_id', 'organization_name']);
  documentedFields('projects_list', ['destinationDatasourceId']);
});
test('fixture: hosted inventory is not the CLI data/nested contract', () => {
  const p = fixture.pipelines_list.pipelines[0];
  assert.equal(fixture.pipelines_list.total, 1);
  assert.equal(p.sourceDatasourceId, fixture.datasources_list.datasources[0].id);
  assert.equal(p.destinationDatasourceId, fixture.datasources_list.datasources[1].id);
  assert.equal(p.source, undefined);
  assert.equal(fixture.pipelines_list.data, undefined);
  documentedFields('pipelines_list', ['pipelines', 'sourceDatasourceId', 'destinationDatasourceId']);
});
test('fixture: truncated preview has no local plan files or old count keys', () => {
  const p = fixture.pipelines_prepare_create;
  assert(p.object_preview_truncated && p.object_count_returned < p.object_count_total);
  assert.equal(p.host_files, undefined);
  assert.equal(p.config_summary, undefined);
  documentedFields('pipelines_prepare_create', Object.keys(p));
});
test('compact schema traversal reads past an empty middle page without assuming saved fields', () => {
  const pages = fixture.pipelines_schema_pages;
  assertSequentialSchemaPages(pages.map(response => ({
    request: {
      workspace_id: fixture.auth_status.workspaces[0].id,
      identifier: fixture.pipelines_list.pipelines[0].id,
      limit: response.limit,
      offset: response.offset,
      with_fields: false,
    },
    response,
  })));
  assert.equal(pages[1].objects.length, 0);
  assert.equal(pages[1].has_more, true);
  const objects = pages.flatMap(page => page.objects);
  assert.deepEqual(objects.map(object => object.fully_qualified_name), ['Account', 'Contact']);
  assert(objects.every(object => !Object.hasOwn(object, 'fields')));
  assert.match(pipelines, /with_fields: false.*compact view cannot show exclusions/);
});
test('selection edits distinguish explicit null, excluded fields and empty field arrays', () => {
  const [account, contact, opportunity] = fixture.pipelines_schema_with_fields.objects;
  assert.equal(account.fields, null);
  assert.deepEqual(contact.fields.filter(field => !field.selected).map(field => field.name), ['Email']);
  assert.deepEqual(opportunity.fields, []);
  assert.equal(opportunity.selected, false);
  assert.match(pipelines, /with_fields: true.*all: true.*exclusions/);
  assert.match(pipelines, /approval before `pipelines_schema_select` or `pipelines_schema_add`/);
});
test('fixture: enqueue ID matches monitored job', () => {
  const id = fixture.pipelines_sync.job_id;
  for (const key of ['jobs_status', 'jobs_get', 'jobs_logs']) assert.equal(fixture[key].job.id, id);
  assert.equal(fixture.pipelines_sync.status, 'queued');
  assert.equal(fixture.jobs_status.job.status, 'completed');
  assert.equal(fixture.jobs_status.job_status, undefined);
  documentedFields('jobs_status', ['job.status', 'job.statusMessage']);
  documentedFields('jobs_get', ['executionDurationMs']);
});
test('terminal totals are available directly on jobs_get alongside separate per-object metrics', () => {
  const { job_response: totals, object_details: [object] } = fixture.jobs_get.job;
  assert.equal(object.ingestion_metrics.output_row_count, 12);
  assert.deepEqual(totals, { total_rows_source: 12, total_rows_destination: 12 });
  documentedFields('jobs_get', Object.keys(totals).map(field => `job.job_response.${field}`));
  for (const key of ['object_details', 'fully_qualified_source_object_name', 'output_row_count']) assert(jobs.includes(key));
});
test('one recorded zero count does not imply a second zero count', () => {
  const totals = fixture.partial_jobs_get.job.job_response;
  assert.equal(totals.total_rows_source, 0);
  assert(!Object.hasOwn(totals, 'total_rows_destination'));
  assert.match(jobs, /total_rows_source.*total_rows_destination.*independently/);
});
test('fixture: failed/no-metric response stays unavailable and preserves zero duration', () => {
  assert.equal(fixture.failed_jobs_get.job.executionDurationMs, 0);
  assert.deepEqual(fixture.failed_jobs_get.job.object_details, []);
  assert(!Object.hasOwn(fixture.failed_jobs_get.job, 'job_response'));
  assert.equal(fixture.failed_jobs_logs.job.response, null);
});
test('fixture: a skipped status terminates monitoring and preserves its actual reason', () => {
  const status = fixture.skipped_jobs_status.job;
  assert.equal(status.status, 'skipped');
  assert.match(jobs, /Terminal states are [^.]*`skipped`/);
  for (const name of ['skipped_jobs_get', 'skipped_jobs_logs']) {
    assert.equal(fixture[name].job.id, status.id);
    assert.equal(fixture[name].job.status, status.status);
  }
  assert.equal(fixture.skipped_jobs_get.job.statusMessage, status.statusMessage);
  assert.equal(fixture.skipped_jobs_logs.job.response, null);
});
test('fixture: schedule creation is reconciled with inventory by ID and cron', () => {
  const created = fixture.schedules_create.schedule;
  const saved = fixture.schedules_list.schedules[0];
  assert.equal(created.id, saved.id);
  assert.equal(created.cron, saved.cron_schedule);
  assert.equal(created.target_id, saved.target_id);
});
test('fixture: schedule trigger has neither a job ID nor an execution ID', () => {
  const run = fixture.schedules_run;
  assert.deepEqual(run, { schedule: { id: fixture.schedules_list.schedules[0].id, status: 'triggered' } });
  assert.equal(run.job_id, undefined);
  assert.equal(run.schedule.job_id, undefined);
  assert.equal(run.schedule.execution_id, undefined);
});
test('fixture: baseline separates the new execution from older completed history', () => {
  const before = fixture.schedules_history_before;
  const after = fixture.schedules_history_after;
  assert.equal(before.schedule_id, fixture.schedules_run.schedule.id);
  assert.equal(after.schedule_id, before.schedule_id);
  const oldIds = new Set(before.executions.map((row) => row.execution_id));
  const fresh = after.executions.filter((row) => !oldIds.has(row.execution_id));
  assert.equal(fresh.length, 1);
  assert(fresh[0].triggered_at > before.executions[0].triggered_at);
  assert.equal(fresh[0].status, 'running');
  const completed = fixture.schedules_history_completed.executions.find((row) => row.execution_id === fresh[0].execution_id);
  assert.equal(completed.status, 'completed');
  assert(completed.completed_at);
  assert.notEqual(fresh[0].execution_id, fixture.schedules_run.schedule.id);
});
test('fixture: history monitoring can complete without inventing a linked job ID', () => {
  const history = fixture.schedules_history_completed;
  assert.equal(history.schedule_id, fixture.schedules_run.schedule.id);
  const execution = history.executions[0];
  assert.equal(execution.job_id, undefined);
  assert.equal(execution.status, 'completed');
  assert.equal(execution.entries_completed, execution.entries_total);
  assert.notEqual(execution.execution_id, fixture.jobs_get.job.id);
});
test('fixture: missing and concurrent new executions cannot establish one monitored run', () => {
  assert.deepEqual(fixture.schedules_history_empty.executions, []);
  const oldIds = new Set(fixture.schedules_history_before.executions.map((row) => row.execution_id));
  const candidates = fixture.schedules_history_ambiguous.executions.filter((row) => !oldIds.has(row.execution_id));
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].triggered_at, candidates[1].triggered_at);
  assert(candidates.every((row) => row.job_id === undefined));
});
