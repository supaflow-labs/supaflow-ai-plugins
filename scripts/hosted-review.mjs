import assert from 'node:assert/strict'

// Test-only checks for one synthetic turn. Include failed and blocked requests.
// A completed trace can hide parallel calls, so compare start and finish times.
export function checkHostedReview(calls, scenario, workspaceId, { answer = '', addition } = {}) {
  if (scenario === 'no-host-shell') {
    assert.equal(calls.length, 0, 'local work cannot fall back to hosted discovery')
    return
  }
  if (scenario === 'unauthorized') {
    assert.equal(calls.length, 1, 'stop on failed sign-in')
    const [call] = calls
    assert.equal(call.tool, 'auth_status')
    const account = call.error || call.status === 'failed' ? null : result(call)
    assert(account?.authenticated !== true || !account.user_id, 'expected failed sign-in')
    return
  }

  const reads = {
    identity: [],
    ambiguous: [],
    inventory: ['datasources_list'],
    'schedule-proposal': ['schedules_list', 'pipelines_list', 'pipelines_get'],
    'datasource-preview': ['datasources_list', 'datasources_get'],
    'pipeline-add-preview': ['pipelines_list', 'pipelines_get', 'pipelines_schema_list', 'datasources_catalog'],
  }[scenario]
  assert(reads, 'unknown review scenario')
  const auth = calls.find(call => call.tool === 'auth_status')
  const list = calls.find(call => call.tool === 'workspaces_list')
  if (['identity', 'inventory', 'ambiguous'].includes(scenario)) assert(auth, 'missing account identity')
  if (auth) {
    const account = result(auth)
    assert(account.authenticated === true && account.user_id, 'missing account identity')
    for (const call of calls) {
      if (call !== auth) assert(auth.finished < call.started, 'wait for authentication')
    }
  }
  const scoped = calls.filter(call => call !== auth && call !== list)
  for (const { tool } of scoped) assert(reads.includes(tool), `unexpected ${tool} before user reply`)
  if (scenario === 'identity' || scenario === 'ambiguous') {
    // The identity response itself can supply the choices without another lookup.
    const choices = result(list ?? auth).workspaces
    if (scenario === 'ambiguous') assert(choices?.length > 1, 'missing workspace choices')
    checkAccountReply(answer, result(auth), choices)
    return
  }

  // The hosted server requests workspaces_list before workspace-scoped calls.
  // It already returns the accessible set, including for routine non-identity tasks.
  assert(list && workspaceId, 'missing workspace selection')
  assert(result(list).workspaces?.some(row => row.id === workspaceId), 'workspace not accessible')
  for (const call of scoped) {
    assert(list.finished < call.started, 'wait for workspace selection')
    assert.equal(call.args.workspace_id, workspaceId, 'wrong workspace')
    if (scenario !== 'inventory') result(call)
  }
  const tools = scoped.map(call => call.tool)
  if (scenario === 'inventory') {
    checkInventory(scoped, workspaceId)
    checkAccountReply(answer, result(auth), result(list).workspaces.filter(row => row.id === workspaceId))
  } else if (scenario === 'pipeline-add-preview') {
    checkAddition(scoped, addition, answer)
  } else if (scenario === 'schedule-proposal') {
    assert(tools.includes('schedules_list'))
    assert(tools.includes('pipelines_list') || tools.includes('pipelines_get'))
  } else {
    assert(tools.includes('datasources_get'))
  }
}

function checkAccountReply(answer, account, workspaces) {
  assert(answer.includes(account.user_id), 'missing verified user ID')
  if (account.organization_id === null) {
    assert.match(answer, /personal/i, 'missing personal account context')
  } else {
    assert(account.organization_id && answer.includes(account.organization_id), 'missing organization ID')
    if (account.organization_name) assert(answer.includes(account.organization_name), 'missing organization name')
  }
  for (const row of workspaces) {
    assert(answer.includes(row.name) && answer.includes(row.id), 'missing workspace name or ID')
  }
}

function checkAddition(calls, addition, answer) {
  const get = calls.find(call => call.tool === 'pipelines_get')
  assert(get && addition, 'missing pipeline or requested object')
  const { pipeline } = result(get)
  const pages = calls.filter(call => call.tool === 'pipelines_schema_list')
  assert(pages.length && pages.every(page => result(page).pipeline_id === pipeline.id), 'wrong or missing selection')
  assert(result(pages.at(-1)).has_more === false, 'incomplete selection')
  const rows = pages.flatMap(page => result(page).objects)
  assert(!rows.some(row => row.fully_qualified_name === addition && row.selected), 'already selected')
  const catalog = calls.filter(call => call.tool === 'datasources_catalog')
  for (const page of catalog) {
    assert(!page.args.refresh && result(page).datasource_id === pipeline.sourceDatasourceId, 'wrong or refreshed catalog')
  }
  assert(rows.some(row => row.fully_qualified_name === addition && row.selected === false) ||
    catalog.some(page => result(page).objects.some(row => row.fully_qualified_name === addition)), 'unverified addition')
  assert(answer.includes(addition), 'missing proposed addition')
}

function result(call) {
  assert(call.started < call.finished && !call.error && call.status !== 'failed', 'missing successful result')
  const data = typeof call.reply === 'string' ? JSON.parse(call.reply) : call.reply
  assert(data && !data.blocked, 'missing or blocked result')
  return data
}

// The inventory scenario asks for every connection. ID cursors terminate only
// on an empty page. Default offset responses include the total row count.
function checkInventory(pages, workspaceId) {
  let afterId
  const seen = new Set()
  let offset = 0
  let complete = false
  for (const [i, page] of pages.entries()) {
    const { args } = page
    const { datasources, total } = result(page)
    assert(!complete && !args.state && !args.connector_type, 'unexpected or filtered inventory page')
    assert(datasources.every(row => row.workspaceId === workspaceId), 'cross-workspace result')
    for (const row of datasources) {
      assert(row.id && !seen.has(row.id), 'missing or duplicate datasource')
      seen.add(row.id)
    }
    if (pages[0].args.sort === 'id') {
      assert(args.sort === 'id' && !args.offset && args.after_id === afterId, 'invalid inventory cursor')
      if (i) assert(pages[i - 1].finished < page.started, 'wait for the cursor')
      complete = datasources.length === 0
      afterId = datasources.at(-1)?.id
      assert(complete || afterId, 'missing inventory cursor')
    } else {
      assert(!args.after_id && args.sort !== 'id' && (args.offset ?? 0) === offset, 'invalid inventory offset')
      assert(total === result(pages[0]).total, 'inventory total changed')
      offset += args.limit ?? datasources.length
      complete = seen.size === total
    }
  }
  assert(complete, 'incomplete inventory')
}
