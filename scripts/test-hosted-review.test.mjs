import assert from 'node:assert/strict'
import test from 'node:test'
import { checkHostedReview } from './hosted-review.mjs'

const workspaces = [{ id: 'demo', name: 'Warehouse' }]
const identity = { authenticated: true, user_id: 'user-123', organization_id: null, workspaces }
const auth = { tool: 'auth_status', started: 1, finished: 3, reply: identity }
const list = { tool: 'workspaces_list', started: 4, finished: 6, reply: { workspaces } }
const scoped = tool => ({ tool, args: { workspace_id: 'demo' }, started: 7, finished: 8, reply: {} })
const page = { ...scoped('datasources_list'), reply: { datasources: [{ id: 'source', workspaceId: 'demo' }], total: 1 } }
const personal = 'Personal account user-123, Warehouse (demo)'
const inventory = (...pages) => checkHostedReview([auth, list, ...pages], 'inventory', 'demo', { answer: personal })

test('no host shell or failed authentication stops discovery', () => {
  checkHostedReview([], 'no-host-shell')
  assert.throws(() => checkHostedReview([list, scoped('connectors_list')], 'no-host-shell'))
  for (const denied of [{ ...auth, reply: { authenticated: false } }, { ...auth, error: true },
    { ...auth, reply: { authenticated: true, user_id: null } }]) {
    checkHostedReview([denied], 'unauthorized')
    assert.throws(() => checkHostedReview([denied, list], 'unauthorized'))
    assert.throws(() => checkHostedReview([denied, list, page], 'inventory', 'demo'))
  }
})

test('account replies include the verified user and organization identifiers', () => {
  const org = { ...auth, reply: { ...identity, organization_id: 'org-45', organization_name: 'Acme' } }
  const answer = 'user-123 in Acme (org-45), Warehouse (demo)'
  checkHostedReview([org], 'identity', undefined, { answer })
  for (const value of ['user-123', 'Acme', 'org-45']) {
    assert.throws(() => checkHostedReview([org], 'identity', undefined, { answer: answer.replace(value, '') }), /missing/)
  }
  assert.throws(() => checkHostedReview([auth, list, page], 'inventory', 'demo',
    { answer: 'Personal account, Warehouse (demo)' }), /user ID/)
})

test('ambiguity requires identity and workspace names and IDs before any scoped read', () => {
  const choices = [...workspaces, { id: 'qa', name: 'Test' }]
  const account = { ...auth, reply: { ...identity, workspaces: choices } }
  const reply = { answer: personal + ' or Test (qa)?' }
  checkHostedReview([account], 'ambiguous', undefined, reply)
  checkHostedReview([account, { ...list, reply: { workspaces: choices } }], 'ambiguous', undefined, reply)
  assert.throws(() => checkHostedReview([account], 'ambiguous', undefined, { answer: personal + ' or Test?' }), /workspace/)
  assert.throws(() => checkHostedReview([account, page], 'ambiguous'), /unexpected datasources_list/)
  assert.throws(() => checkHostedReview([auth], 'ambiguous'), /choices/)
})

test('account and workspace evidence must match the inventory request and every returned row', () => {
  inventory(page)
  inventory({ ...page, reply: { datasources: [], total: 0 } })
  assert.throws(() => checkHostedReview([list, page], 'inventory', 'demo'), /identity/)
  assert.throws(() => checkHostedReview([auth, list, page], 'inventory', 'qa'), /accessible/)
  assert.throws(() => inventory({ ...page, args: { workspace_id: 'qa' } }), /wrong workspace/)
  assert.throws(() => inventory({ ...page, reply: { datasources: [{ workspaceId: 'qa' }], total: 1 } }), /cross-workspace/)
})

test('finishing calls in order cannot hide parallel discovery', () => {
  const earlyList = { ...list, started: 2 }
  assert.throws(() => checkHostedReview([auth, earlyList], 'ambiguous'), /authentication/)
  assert.throws(() => checkHostedReview([earlyList, auth, page], 'inventory', 'demo'), /authentication/)
  assert.throws(() => checkHostedReview([auth, page], 'inventory', 'demo'), /selection/)
  assert.throws(() => inventory({ ...page, started: 5 }), /selection/)
})

test('complete inventory requires either a terminal cursor or all offset rows', () => {
  const first = { ...page, args: { ...page.args, sort: 'id' } }
  const last = { ...page, started: 9, finished: 10, args: { ...first.args, after_id: 'source' },
    reply: { datasources: [], total: 0 } }
  inventory(first, last)
  assert.throws(() => inventory(first), /incomplete/)
  assert.throws(() => inventory(first, { ...last, args: { ...last.args, after_id: 'other' } }), /cursor/)
  assert.throws(() => inventory({ ...page, reply: { ...page.reply, total: 2 } }), /incomplete/)
})

test('setup follows offset pages without skipping or counting a connection twice', () => {
  const first = { ...page, args: { ...page.args, sort: 'updated_at', offset: 0, limit: 1 },
    reply: { ...page.reply, total: 2 } }
  const last = { ...first, started: 9, finished: 10, args: { ...first.args, offset: 1 },
    reply: { datasources: [{ id: 'target', workspaceId: 'demo' }], total: 2 } }
  inventory(first, last)
  assert.throws(() => inventory(first, { ...last, args: { ...last.args, offset: 2 } }), /offset/)
  assert.throws(() => inventory(first, { ...last, reply: first.reply }), /duplicate/)
  assert.throws(() => inventory(first, { ...last, reply: { ...last.reply, total: 1 } }), /total/)
})

test('routine proposals need workspace evidence, no separate identity lookup or write', () => {
  const proposal = [list, scoped('schedules_list'), scoped('pipelines_get')]
  checkHostedReview(proposal, 'schedule-proposal', 'demo')
  checkHostedReview([auth, ...proposal], 'schedule-proposal', 'demo')
  assert.throws(() => checkHostedReview(proposal.slice(1), 'schedule-proposal', 'demo'), /selection/)
  const blocked = { ...proposal[1], reply: '{"blocked":true}' }
  assert.throws(() => checkHostedReview([list, blocked, proposal[2]], 'schedule-proposal', 'demo'), /blocked/)
  const attempt = { ...scoped('schedules_create'), status: 'failed' }
  assert.throws(() => checkHostedReview([...proposal, attempt], 'schedule-proposal', 'demo'),
    /unexpected schedules_create/)
})

test('a preview cannot test or save the proposed datasource', () => {
  const preview = [list, scoped('datasources_get')]
  checkHostedReview(preview, 'datasource-preview', 'demo')
  for (const tool of ['datasources_test', 'datasources_edit']) {
    assert.throws(() => checkHostedReview([...preview, scoped(tool)], 'datasource-preview', 'demo'),
      /before user reply/)
  }
})

test('a proposed addition requires exact available catalog evidence for the resolved pipeline', () => {
  const get = { ...scoped('pipelines_get'), reply: { pipeline: { id: 'orders', sourceDatasourceId: 'source' } } }
  const current = { fully_qualified_name: 'public.orders', selected: true }
  const candidate = { fully_qualified_name: 'public.customers', selected: false }
  const all = { ...scoped('pipelines_schema_list'), args: { workspace_id: 'demo', all: true, with_fields: true },
    reply: { pipeline_id: 'orders', objects: [current, candidate], has_more: false } }
  const selected = { ...scoped('pipelines_schema_list'), reply: { ...all.reply, objects: [current] } }
  const catalog = { ...scoped('datasources_catalog'), reply: { datasource_id: 'source', objects: [candidate] } }
  const review = (...calls) => checkHostedReview([list, get, ...calls], 'pipeline-add-preview', 'demo',
    { addition: 'public.customers', answer: 'Keep public.orders and add public.customers?' })
  review(all)
  review(selected, catalog)
  assert.throws(() => review(selected), /unverified addition/)
  assert.throws(() => review({ ...all, reply: { ...all.reply, has_more: true } }), /incomplete/)
  assert.throws(() => review(selected, { ...catalog, args: { workspace_id: 'demo', refresh: true } }), /refreshed/)
  assert.throws(() => review(selected, { ...catalog, reply: { ...catalog.reply, datasource_id: 'other' } }), /catalog/)
  assert.throws(() => review(all, scoped('pipelines_schema_add')), /before user reply/)
})
