import { McpRpcError } from './test-hosted-mcp-oauth.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { checkInspectorSkills, createInspectorClient, expectedInspectorSkills } from './hosted-mcp-inspector-client.mjs';
import { checkCatalog, checkMemberAccess, checkHostedIdentity, checkToolScopes, createMcpClient, McpRetryableError, runLiveParity } from './test-hosted-mcp-oauth.mjs';

const result = { content: [{ type: 'text', text: 'private response' }], structuredContent: { private: 'private response' } };
const options = { clientId: 'public-test-client', binary: '/test/inspector' };

test('validates Inspector SDK scope metadata and both copies on the direct wire response', () => {
  const schemes = [{ type: 'oauth2', scopes: ['user:org:read', 'supaflow:write'] }];
  const tool = { name: 'datasources_edit', _meta: { securitySchemes: schemes } };
  checkToolScopes(tool, 'inspector');
  assert.throws(() => checkToolScopes(tool, 'direct'), /missing/);
  checkToolScopes({ ...tool, securitySchemes: schemes }, 'direct');
  for (const type of ['inspector', 'direct']) {
    assert.throws(() => checkToolScopes({ ...tool, securitySchemes: [] }, type), /missing/);
    assert.throws(() => checkToolScopes({ ...tool, _meta: {}, securitySchemes: schemes }, type), /missing/);
    assert.throws(() => checkToolScopes({ ...tool, annotations: { readOnlyHint: true } }, type), /supaflow:read/);
  }
});

test('uses Inspector argv without a shell and requires preauthenticated OAuth', async () => {
  const client = createInspectorClient('https://app.test/mcp', { ...options,
    execute: async (binary, args, config) => {
      assert.equal(binary, options.binary);
      assert.ok(args.includes('--stored-auth-only'));
      assert.ok(!args.includes('--client-secret'));
      assert.equal(config.env.MCP_AUTO_OPEN_ENABLED, 'false');
      assert.equal(args[args.indexOf('--tool-args-json') + 1], JSON.stringify({name:'literal $(command)'}));
      return { stdout: JSON.stringify({ result }) };
    },
  });
  assert.deepEqual(await client.callTool('datasources_create', {name:'literal $(command)'}, {quiet:true}), result);
  assert.deepEqual([...client.invoked], ['datasources_create']);
});

test('tool errors, including allowed errors, never count as successful coverage', async () => {
  const client = createInspectorClient('https://app.test/mcp', { ...options,
    execute: async () => { throw {code:5,stdout:JSON.stringify({result:{...result,isError:true}})}; },
  });
  assert.equal((await client.callTool('jobs_cancel', {}, {allowError:true,quiet:true})).isError, true);
  await assert.rejects(client.callTool('jobs_cancel', {}, {quiet:true}), /tool error/);
  assert.equal(client.invoked.size, 0);
});

test('preserves typed transient tool failures for the existing polling retry logic', async () => {
  const client = createInspectorClient('https://app.test/mcp', { ...options,
    execute: async () => { throw {code:5,stdout:JSON.stringify({result:{...result,isError:true,structuredContent:{error:{retryable:true,retry_after_ms:12}}}})}; },
  });
  await assert.rejects(client.callTool('jobs_status', {}, {quiet:true}), e => e instanceof McpRetryableError && e.retryAfterMs === 12);
});

test('does not replay ambiguous writes or expose subprocess errors', async () => {
  let calls = 0;
  const client = createInspectorClient('https://app.test/mcp', { ...options,
    execute: async () => { calls++; throw Object.assign(new Error('credential-like private text'), {stderr:'credential-like private text'}); },
  });
  await assert.rejects(client.callTool('pipelines_create', {}, {quiet:true}), e => !e.message.includes('private text'));
  assert.equal(calls, 1);
  assert.equal(client.invoked.size, 0);
});

test('reports missing Inspector login without printing the authorization prompt', async () => {
  const client = createInspectorClient('https://app.test/mcp', { ...options,
    execute: async () => { throw { code: 3, stderr: JSON.stringify({
      error: { code: 'auth_required', message: 'private login URL' },
    }) }; },
  });
  await assert.rejects(client.rpc('tools/list'), error =>
    error.message.includes('stored OAuth login') && !error.message.includes('private'));
  assert.equal(client.invoked.size, 0);
});

test('rejects CLI errors, nonzero exits and malformed success results', async () => {
  for (const execute of [
    async () => ({stdout:JSON.stringify({error:{message:'private text'}})}),
    async () => { throw {stderr:JSON.stringify({error:{message:'private text'}})}; },
    async () => { throw {stdout:JSON.stringify({result})}; },
    async () => ({stdout:'{}'}),
  ]) {
    const client = createInspectorClient('https://app.test/mcp', {...options,execute});
    await assert.rejects(client.callTool('auth_status',{}, {quiet:true}));
    assert.equal(client.invoked.size,0);
  }
});

test('Inspector stops before calls on unconstrained or incompatible input schemas', async () => {
  for (const rule of ['untyped-schema', 'type-union']) {
    const client = createInspectorClient('https://app.test/mcp', { ...options,
      execute: async () => ({stdout: JSON.stringify({
        result: {tools:[{name:'pipelines_create'}]},
        schemaFindings:[{toolName:'pipelines_create', findings:[
          {rule, severity:'warning', schema:'inputSchema', path:'properties.config', issue:'private text'},
        ]}],
      })}),
    });
    await assert.rejects(client.rpc('tools/list'), error =>
      error.message.includes(rule) && !error.message.includes('private'));
    assert.equal(client.invoked.size, 0);
  }
});

test('reports missing tools and lifecycle failure without persisting raw data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inspector-report-test-'));
  try {
    const client = createInspectorClient('https://app.test/mcp', {...options,
      execute:async (_binary,args) => ({stdout:JSON.stringify(args.includes('tools/list') ? {
        tools:[{name:'auth_status'}], schemaFindings:[{toolName:'auth_status',findings:[{rule:'untyped-schema',severity:'warning',schema:'outputSchema',path:'properties.config',issue:'private text'}]}],
      } : {result})}),
    });
    assert.equal((await client.rpc('tools/list')).tools.length,1);
    await client.callTool('auth_status',{}, {quiet:true});
    const path=join(dir,'report.json');
    let report=await client.writeReport(path,['auth_status','docs'],true);
    assert.equal(report.status,'incomplete');
    assert.deepEqual(report.missing_tools,['docs']);
    report=await client.writeReport(path,['auth_status'],false);
    assert.equal(report.status,'incomplete'); // includes cleanup failures
    report=await client.writeReport(path,['auth_status'],true);
    assert.equal(report.status,'passed');
    assert.equal(report.schema_warnings.length,1);
    const saved=await readFile(path,'utf8');
    assert.ok(!saved.includes('private'));
    assert.ok(!saved.includes('public-test-client'));
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('live lifecycle refuses writes without both opt-ins and validates fixture selection before calls', async () => {
  const original={...process.env};
  let called=false;
  const client={callTool:async()=>{called=true;throw Error('must not connect');}};
  try {
    delete process.env.SUPAFLOW_LIVE_MUTATIONS;
    await assert.rejects(runLiveParity(client,{},100,'source','project',['Account','AccountContactRole'],'SALESFORCE'), /SUPAFLOW_LIVE_MUTATIONS/);
    process.env.SUPAFLOW_LIVE_MUTATIONS='true';
    delete process.env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK;
    await assert.rejects(runLiveParity(client,{},100,'source','project',['Account','AccountContactRole'],'SALESFORCE'), /DESTINATION_WRITES_ACK/);
    process.env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK='I_ACCEPT_TEST_DESTINATION_WRITES';
    await assert.rejects(runLiveParity(client,{},100,'source','project',['Account','Account'],'SALESFORCE'), /distinct/);
    await assert.rejects(runLiveParity(client,{},100,'source','project',['Account','Contact'],'UNKNOWN'), /Unsupported/);
    assert.equal(called,false);
  } finally {process.env=original;}
});

const contract = JSON.parse(await readFile(new URL('../contracts/hosted-tools.json', import.meta.url), 'utf8'));
const destructive = ['dbt_run'];
function fixtureTools() {
  return contract.tools.map(name => {
    const required = contract.dbtRequiredFields[name] ?? [];
    const fields = [...required, ...(contract.dbtCommandOptionalFields[name] ?? [])];
    const readOnlyHint = !destructive.includes(name);
    return {
      name,
      inputSchema: { type: 'object', required, additionalProperties: false,
        properties: Object.fromEntries(fields.map(field => [field, {}])) },
      annotations: { readOnlyHint, destructiveHint: !readOnlyHint },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['user:org:read', readOnlyHint ? 'supaflow:read' : 'supaflow:write'] }] },
    };
  });
}

test('checks advertised destructive annotations and command-specific dbt options', () => {
  const tools = fixtureTools();
  const run = tools.find(tool => tool.name === 'dbt_run');
  const verify = () => checkCatalog(tools, contract, 'inspector', destructive);
  verify();
  run.annotations.destructiveHint = false;
  assert.throws(verify, /Destructive annotations/);
  run.annotations.destructiveHint = true;
  run.inputSchema.additionalProperties = true;
  assert.throws(verify, /Command options/);
  run.inputSchema.additionalProperties = false;
  run.inputSchema.properties.command = {};
  assert.throws(verify, /Command options/);
  delete run.inputSchema.properties.command;
  delete run.inputSchema.properties.full_refresh;
  assert.throws(verify, /Command options/);
  const missing = fixtureTools();
  delete missing[0].annotations.destructiveHint;
  assert.throws(() => checkCatalog(missing, contract, 'inspector', destructive), /Invalid destructive/);
});

const workspace = { id: 'w', name: 'private workspace', apiName: null, environment: 'dev', accessLevel: 'viewer' };
const account = { authenticated: true, user_id: 'private user', organization_id: 'org_fixture',
  organization_name: 'private org', workspaces: [workspace] };
const reply = data => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] });

test('identity accepts personal accounts, missing org names and reordered workspace lists', async () => {
  for (const auth of [
    { ...account, organization_id: null, organization_name: null, workspaces: [] },
    { ...account, organization_name: null },
    { ...account, workspaces: [workspace, { ...workspace, id: 'second' }] },
  ]) {
    const calls = [];
    await checkHostedIdentity({ async callTool(name) {
      calls.push(name);
      return reply(name === 'auth_status' ? auth : { workspaces: [...auth.workspaces].reverse() });
    } }, fixtureTools());
    assert.deepEqual(calls, ['auth_status', 'workspaces_list']);
  }
});

test('identity fails closed before further calls without leaking malformed account data', async () => {
  const calls = [];
  const tools = fixtureTools();
  for (const bad of [
    { ...account, authenticated: false }, { ...account, user_id: ' ' },
    { ...account, organization_id: null }, { ...account, organization_name: undefined },
    { ...account, token: 'private' }, { ...account, workspaces: [workspace, workspace] },
    { ...account, workspaces: [{ ...workspace, token: 'private' }] },
  ]) {
    calls.length = 0;
    await assert.rejects(checkHostedIdentity({ async callTool(name) {
      calls.push(name);
      return reply(bad);
    } }, tools), error => !error.message.includes('private'));
    assert.deepEqual(calls, ['auth_status']);
  }
  await assert.rejects(checkHostedIdentity({ callTool: () => ({
    ...reply(account), content: [{ type: 'text', text: 'private' }],
  }) }, tools), /Unexpected identity response from auth_status$/);
  await assert.rejects(checkHostedIdentity({ callTool: name =>
    reply(name === 'auth_status' ? account : { workspaces: [] }) }, tools), /disagree/);
  tools.find(tool => tool.name === 'workspaces_list').annotations.readOnlyHint = false;
  await assert.rejects(checkHostedIdentity({ callTool: () => assert.fail('must not call') }, tools), /read-only/);
});

test('direct identity checks suppress tool error text and malformed JSON fragments', async t => {
  const client = createMcpClient('https://app.test/mcp', { accessToken: () => 'fixture' });
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const body of [
    JSON.stringify({ result: { isError: true, content: [{ type: 'text', text: 'private account' }] } }),
    'private account, invalid JSON',
  ]) {
    fetch.mock.mockImplementation(async () => new Response(body));
    await assert.rejects(checkHostedIdentity(client, fixtureTools()),
      { message: 'Identity request failed for auth_status' });
  }
  assert.equal(fetch.mock.callCount(), 2);
});

// Inspector emits a bare verification report for skills/get --verify, including
// the sizes and digests it actually read, separately from the advertised ones.
function verifiedSkill(skill) {
  return {
    uri: skill.uri, name: skill.frontmatter.name, ok: true, outcome: 'verified',
    files: skill.resources.map(({ uri, size, digest }) => ({
      uri, status: 'verified', actualDigest: digest, expectedDigest: digest,
      actualSize: size, expectedSize: size,
    })),
  };
}

test('discovery rejects missing, duplicate, local-only or stale skills before following any URI', async () => {
  const manifest = await expectedInspectorSkills();
  for (const change of [
    list => { list.nextCursor = 'more'; },
    list => { list.skills.pop(); },
    list => { list.skills[1] = list.skills[0]; },
    list => { list.skills[0].uri = 'skill://manage-supaflow-agent/SKILL.md'; },
    list => { list.skills[0].frontmatter.description = 'private stale text'; },
    list => { list.skills[0].resources = 'dynamic'; },
    list => { list.skills[0].resources.pop(); },
    list => { list.skills[0].resources[1] = list.skills[0].resources[0]; },
    list => { list.skills[0].resources[0].uri = 'file:///private'; },
    list => { list.skills[0].resources[0].size++; },
    list => { list.skills[0].resources[0].digest = 'sha256:' + '0'.repeat(64); },
  ]) {
    const list = { skills: structuredClone(manifest.skills) };
    change(list);
    const methods = [];
    await assert.rejects(checkInspectorSkills(method => {
      methods.push(method);
      return list;
    }, contract.tools, manifest), e => /Stale|Unexpected|Incomplete/.test(e.message) && !e.message.includes('private'));
    assert.deepEqual(methods, ['skills/list']);
  }
  await assert.rejects(checkInspectorSkills(assert.fail, [...contract.tools, 'new_tool'], manifest),
    /Missing hosted tool guidance/);
});

test('verification catches partial reads and self-consistent but outdated content behind a current listing', async () => {
  const manifest = await expectedInspectorSkills();
  for (const change of [
    report => { report.ok = false; },
    report => { report.outcome = 'incomplete'; },
    report => { report.name = 'private'; },
    report => { report.uri = 'skill://private/SKILL.md'; },
    report => { report.files.pop(); },
    report => { report.files[1] = report.files[0]; },
    report => { report.files[0].status = 'unverifiable'; },
    report => { report.files[0].actualSize++; },
    report => { report.files[0].expectedSize--; },
    report => { report.files[0].actualDigest = 'private'; },
    report => { report.files[0].actualDigest = report.files[0].expectedDigest = 'sha256:' + '1'.repeat(64); },
  ]) {
    await assert.rejects(checkInspectorSkills((method, params) => {
      if (method === 'skills/list') return { skills: manifest.skills };
      const report = verifiedSkill(manifest.skills.find(skill => skill.uri === params.uri));
      change(report);
      return report;
    }, contract.tools, manifest), e => /verify|verification|Unexpected/.test(e.message) && !e.message.includes('private'));
  }
});

test('Inspector verification errors cannot leak raw payloads or count toward coverage', async () => {
  for (const code of [7, 8, 9]) {
    const client = createInspectorClient('https://app.test/mcp', { ...options,
      execute: async () => { throw { code, stdout: JSON.stringify({ ok: true, detail: 'private' }) }; },
    });
    await assert.rejects(client.rpc('skills/get', { uri: 'skill://setup/SKILL.md' }),
      e => /exited unsuccessfully/.test(e.message) && !e.message.includes('private'));
    assert.equal(client.invoked.size, 0);
  }
});

test('shared entrypoint verifies the hosted skills before any lifecycle without claiming tool execution', async () => {
  const dir=await mkdtemp(join(tmpdir(),'inspector-entry-test-'));
  try {
    const tools = fixtureTools();
    const binary=join(dir,'inspector');
    const { skills } = await expectedInspectorSkills();
    const list = { skills: skills.reverse() };
    const reports = Object.fromEntries(skills.map(skill => [skill.uri, verifiedSkill(skill)]));
    await writeFile(join(dir, 'skills.json'), JSON.stringify({ list, reports }));
    const fixture = join(dir, 'destructive.json');
    await writeFile(fixture, JSON.stringify(destructive));
    await writeFile(binary, `#!/usr/bin/env node
      if (!process.argv.includes('--stored-auth-only')) process.exit(2);
      const { list, reports } = require('./skills.json');
      if (process.argv.includes('skills/list')) {
        console.log(JSON.stringify({result: list}));
        process.exitCode = 0;
        return;
      }
      if (process.argv.includes('skills/get')) {
        if (!process.argv.includes('--verify') || !process.argv.includes('--require-digests')) process.exit(2);
        const report = reports[process.argv[process.argv.indexOf('--uri') + 1]];
        if (!report) process.exit(2);
        console.log(JSON.stringify(report));
        return;
      }
      const replies = ${JSON.stringify({ auth_status: reply(account), workspaces_list: reply({ workspaces: account.workspaces }) })};
      const value = process.argv.includes('tools/list') ? ${JSON.stringify({tools})}
        : replies[process.argv[process.argv.indexOf('--tool-name') + 1]];
      if (!value) process.exit(1);
      console.log(JSON.stringify({result: value}));
    `, { mode: 0o700 });
    const report=join(dir,'report.json');
    const env={...process.env,SUPAFLOW_MCP_TEST_CLIENT:'inspector',SUPAFLOW_INSPECTOR_BIN:binary,SUPAFLOW_OAUTH_CLIENT_ID:'public-fixture',SUPAFLOW_MCP_URL:'https://app.test/mcp',SUPAFLOW_OAUTH_ONLY:'true',SUPAFLOW_MCP_TEST_REPORT:report};
    delete env.SUPAFLOW_OAUTH_REDIRECT_URI;
    delete env.SUPAFLOW_IDENTITY_ONLY;
    env.SUPAFLOW_DESTRUCTIVE_TOOLS_CONTRACT = fixture;
    const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./test-hosted-mcp-oauth.mjs',import.meta.url))],{env});
    assert.ok(stdout.includes(`PASS tools/list count=${tools.length}`));
    const saved=JSON.parse(await readFile(report,'utf8'));
    assert.equal(saved.status,'incomplete');
    assert.deepEqual(saved.skill_check, {status:'passed', skills:15, resources:73, tools_covered:83});
    assert.deepEqual(saved.calls, []);
    assert.equal(saved.missing_tools.length,tools.length);
    delete env.SUPAFLOW_OAUTH_ONLY;
    env.SUPAFLOW_IDENTITY_ONLY = 'true';
    env.SUPAFLOW_DBT_SDLC = 'true';
    const verified = await promisify(execFile)(process.execPath,
      [fileURLToPath(new URL('./test-hosted-mcp-oauth.mjs',import.meta.url))], {env});
    const raw = await readFile(report, 'utf8');
    const identityReport = JSON.parse(raw);
    assert.equal(identityReport.status, 'incomplete');
    assert.deepEqual(identityReport.skill_check, saved.skill_check);
    assert.deepEqual(identityReport.calls.map(call => call.tool), ['auth_status', 'workspaces_list']);
    assert.doesNotMatch(verified.stdout + verified.stderr + raw, /private/);
    assert.doesNotMatch(raw, /skill:\/\/|sha256:|frontmatter/);

    // Even with a writable lifecycle selected, stop at the first stale guide.
    delete env.SUPAFLOW_IDENTITY_ONLY;
    reports[skills[0].uri].files[0].actualDigest = 'private response';
    await writeFile(join(dir, 'skills.json'), JSON.stringify({ list, reports }));
    await assert.rejects(promisify(execFile)(process.execPath,
      [fileURLToPath(new URL('./test-hosted-mcp-oauth.mjs',import.meta.url))], {env}),
      e => /resource verification failed/.test(e.stderr) && !e.stderr.includes('private'));
    const failed = JSON.parse(await readFile(report, 'utf8'));
    assert.deepEqual(failed.skill_check, {status:'failed'});
    assert.equal(failed.status, 'incomplete');
    assert.deepEqual(failed.calls, []);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('Inspector preserves individual dbt job outcomes and fails the fixture on a missing or failing test', async () => {
  const { verifyResults } = await import('./dbt-sdlc.mjs');
  const nodes = Array.from({ length: 30 }, (_, i) => ({
    unique_id: (i < 27 ? 'test' : 'unit_test') + '.fixture.check_' + i,
    status: 'pass',
    failures: 0,
  }));
  const client = createInspectorClient('https://app.test/mcp', {
    ...options,
    execute: async (_binary, args) => {
      assert.equal(args[args.indexOf('--tool-name') + 1], 'dbt_run_results');
      assert.deepEqual(JSON.parse(args[args.indexOf('--tool-args-json') + 1]), {
        workspace_id: 'workspace',
        job_id: 'test-job',
      });
      return {
        stdout: JSON.stringify({
          result: { structuredContent: { job_id: 'test-job', nodes } },
        }),
      };
    },
  });
  const response = await client.callTool(
    'dbt_run_results',
    { workspace_id: 'workspace', job_id: 'test-job' },
    { quiet: true },
  );
  verifyResults('test', response.structuredContent);
  assert.throws(() => verifyResults('test', { nodes: nodes.slice(1) }));
  assert.throws(() =>
    verifyResults('test', {
      nodes: [...nodes.slice(1), { ...nodes[0], status: 'fail', failures: 1 }],
    }),
  );
});

test('replays all eleven SQL Server fixture operations through the Inspector adapter', async () => {
  const { commands, fixtureRef, modelPath, runDbtSdlc } =
    await import('./dbt-sdlc.mjs');
  const queued = [];
  const namespace = 'fixture_ci';
  const common = { status: 'success', compiled_sql: 'select 1' };
  const nodeList = (length, type, status = 'success') =>
    Array.from({ length }, (_, i) => ({
      ...common,
      unique_id: type + '.demo.n' + i,
      status,
      failures: 0,
    }));
  function fixtureResults(command) {
    let nodes = [];
    const result = { job_id: command };
    let text = 'dbt=1.12.5 sqlserver=1.12.1';
    switch (command) {
      case 'list':
        text += ' jaffle_shop.marts.orders';
        break;
      case 'snapshot':
        text += ' Nothing to do';
        break;
      case 'compile':
      case 'docs_generate':
        text +=
          ' 13 models 6 seeds 27 data tests 3 unit tests 6 sources 6 semantic models 3 saved queries';
        nodes = nodeList(46, 'model');
        result.compiled = [
          { unique_id: 'model.demo.orders', compiled_sql: 'select 1' },
        ];
        break;
      case 'seed':
        nodes = nodeList(6, 'seed').map((n, i) => ({
          ...n,
          adapter_response: { rows_affected: i === 0 ? 153864 : 0 },
        }));
        text += ' ' + namespace + '_raw.raw_orders';
        break;
      case 'run':
        nodes = nodeList(13, 'model');
        text += ' ' + namespace + '.orders';
        break;
      case 'test':
        nodes = [
          ...nodeList(27, 'test', 'pass'),
          ...nodeList(3, 'unit_test', 'pass'),
        ];
        break;
      case 'build':
        nodes = [
          ...nodeList(19, 'model'),
          ...nodeList(30, 'test', 'pass'),
          ...nodeList(3, 'saved_query', 'no-op'),
        ];
        break;
      case 'source_freshness':
        result.freshness = [
          ...nodeList(4, 'source', 'pass'),
          { unique_id: 'source.demo.raw_orders', status: 'warn' },
          { unique_id: 'source.demo.raw_stores', status: 'warn' },
        ];
        break;
      case 'show':
        result.preview = {
          model: { path: modelPath },
          rows: Array(100).fill([1]),
          limit: 100,
        };
        break;
    }
    return {
      ...result,
      nodes,
      logs: [{ file: '001-' + command + '-dbt.log', content: text }],
    };
  }
  const client = createInspectorClient('https://app.test/mcp', {
    ...options,
    execute: async (_binary, argv) => {
      const tool = argv[argv.indexOf('--tool-name') + 1];
      const arg = JSON.parse(argv[argv.indexOf('--tool-args-json') + 1]);
      assert.equal(arg.workspace_id, 'w');
      let value;
      switch (tool) {
        case 'dbt_projects_import':
          assert.equal(arg.default_ref, fixtureRef);
          value = { project_id: 'p', import_job_id: 'import' };
          break;
        case 'dbt_projects_list':
          value = { projects: [{ id: 'p' }] };
          break;
        case 'dbt_projects_get':
          value = { project: { target_namespace: namespace } };
          break;
        case 'jobs_status':
          value = arg.id === 'build-slot-timeout'
            ? { job: { status: 'failed', statusMessage: 'Timed out waiting for a transformation runtime slot' } }
            : { job: { status: 'completed' } };
          break;
        case 'jobs_logs':
          value = {
            job: {
              response: {
                job_metadata: { revision: 1, resolved_commit_sha: fixtureRef },
                steps: [
                  'resolve_dependencies',
                  'install_dependencies',
                  'publish_source',
                ].map((step_name) => ({ step_name, step_status: 'completed' })),
              },
            },
          };
          break;
        case 'dbt_files_list':
          value = { revision: 1, files: [{ path: modelPath }] };
          break;
        case 'dbt_files_get':
          value = { content: 'name: jaffle_shop' };
          break;
        case 'dbt_parse':
        case 'dbt_list':
        case 'dbt_compile':
        case 'dbt_seed':
        case 'dbt_run':
        case 'dbt_test':
        case 'dbt_snapshot':
        case 'dbt_build':
        case 'dbt_docs_generate':
        case 'dbt_source_freshness':
          assert.equal(arg.select, undefined);
          assert.equal(
            arg.full_refresh,
            ['run', 'build', 'seed'].includes(tool.slice(4)) || undefined,
          );
          queued.push(tool.slice(4));
          value = { job_id: tool.slice(4) };
          break;
        case 'dbt_preview':
          assert.equal(arg.model_path, modelPath);
          queued.push('show');
          value = { job_id: 'show' };
          break;
        case 'dbt_run_results':
          assert.equal(arg.include_logs, true);
          value = fixtureResults(arg.job_id);
          break;
        case 'dbt_docs_get':
          value = { model: { name: 'orders', columns: [{ name: 'id' }] } };
          break;
        case 'dbt_lineage':
          value = { edges: [{}] };
          break;
        case 'dbt_catalog':
          value = {
            catalogs: [],
            publication: {
              job_id: arg.job_id,
              models: { orders: { path: modelPath } },
            },
          };
          break;
        case 'dbt_runs_list':
          value = { jobs: [
            { id: 'import' },
            { id: 'build-slot-timeout', job_status: 'failed', job_command: 'build' },
            ...queued.map((job_command) => ({ id: job_command, job_command })),
          ] };
          break;
        default:
          throw Error('unexpected ' + tool);
      }
      return {
        stdout: JSON.stringify({ result: { structuredContent: value } }),
      };
    },
  });
  const call = async (name, args) => (
    await client.callTool(name, { ...args, workspace_id: 'w' }, { quiet: true })
  ).structuredContent;
  const fixture = { default_ref: fixtureRef, target_namespace: namespace };
  await runDbtSdlc(call, fixture, () => {});
  assert.deepEqual(queued, commands);

  // A resumed suite reuses completed jobs and recognizes the earlier slot timeout.
  const events = [];
  await runDbtSdlc(call, fixture, (...args) => events.push(args), {
    project_id: 'p', import_job_id: 'import',
  });
  assert.deepEqual(queued, commands);
  assert(events.some(([phase, command, id]) =>
    phase === 'slot timeout before execution' && command === 'build' && id === 'build-slot-timeout'
  ));
});

test('member catalog excludes all admin tools even with write scope', () => {
  const tools = contract.memberTools.map(name => {
    const write = ['jobs_cancel','metric_query'].includes(name);
    return { name, annotations: {readOnlyHint: !write, destructiveHint: name === 'jobs_cancel'},
      _meta: {securitySchemes: [{ type:'oauth2', scopes:['user:org:read',write ? 'supaflow:write' : 'supaflow:read'] }] } };
  });
  const verify = list => checkCatalog(list, contract, 'inspector', undefined, true);
  verify(tools);
  assert.throws(() => verify([...tools, {name:'query_execute'}]), /tools.list/);
  assert.throws(() => verify(tools.slice(1)), /tools.list/);
  assert.throws(() => checkCatalog(tools, contract, 'inspector'), /tools.list/);
});

test('member probes require a tool denial, not a missing resource or transient failure', async () => {
  const calls = [];
  const client = {
    async callTool(name, args) {
      calls.push(name);
      if (name === 'workspaces_list') return reply({ workspaces: [workspace] });
      assert.equal(args.workspace_id, workspace.id);
      throw new McpRpcError('tools/call', -32602);
    },
  };
  await checkMemberAccess(client);
  assert.deepEqual(calls, ['workspaces_list', 'jobs_get', 'query_execute']);
  for (const result of [reply({}), { isError: true, ...reply({ error: { code: 'NOT_FOUND' } }) },
    { isError: true, ...reply({ error: { code: 'ACCESS_DENIED' } }) }]) {
    await assert.rejects(checkMemberAccess({
      callTool: name => name === 'workspaces_list' ? reply({ workspaces: [workspace] }) : result,
    }), /denial/);
  }
});

test('direct member probes require server denials for both unavailable tools', async t => {
  const calls = [];
  let denial = -32602;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { params: { name } } = JSON.parse(body);
    calls.push(name);
    if (name === 'workspaces_list') return Response.json({ result: reply({ workspaces: [workspace] }) });
    return Response.json({ error: { code: name === 'jobs_get' ? -32601 : denial } });
  });
  const client = createMcpClient('https://app.test/mcp', { accessToken: () => 'fixture' });
  await checkMemberAccess(client);
  assert.deepEqual(calls, ['workspaces_list', 'jobs_get', 'query_execute']);
  for (denial of [-32603, 'tool_not_found', 'auth_required', '-32601']) {
    await assert.rejects(checkMemberAccess(client), /denial for query_execute/);
  }
});

test('Inspector distinguishes numeric RPC errors from local tool lookup failures', async () => {
  const probe = code => createInspectorClient('https://app.test/mcp', { ...options,
    execute: async () => {
      throw {code:1,stderr:JSON.stringify({error:{code,message:'private failure'}})};
    },
  });
  for (const code of [-32601, -32602, 'tool_not_found', 'auth_required', '-32601']) {
    await assert.rejects(probe(code).callTool('jobs_get', {}, {quiet:true}), error =>
      error.rpcCode === (Number.isInteger(code) ? code : undefined) && !error.message.includes('private'));
  }
});

function authoringFixture() {
  const tools = fixtureTools();
  const hints = [...destructive, 'models_save_draft', 'models_revert_draft', 'models_archive', 'models_publish', 'models_publish_to_warehouse'];
  const models = contract.authoringTools.map(name => {
    const readOnlyHint = ['models_list','models_get','models_prepare_draft'].includes(name);
    const required = ['workspace_id'];
    const properties = {};
    if (name !== 'models_list') required.push('model','datasource');
    if (name === 'models_save_draft') required.push('approval','confirm');
    if (name === 'models_revert_draft') required.push('action');
    if (name === 'models_publish_to_warehouse') required.push('schema');
    if (['models_prepare_draft','models_validate','models_publish','models_revert_draft'].includes(name))
      properties.preview_cursor = { type: 'string' };
    if (name === 'models_validate') {
      properties.mode = {type:'string', enum:['missing','all','poll'], default:'missing'};
      properties.job_id = {type:'string', format:'uuid'};
    }
    if (name === 'models_get') {
      properties.section = { type: 'string', enum: ['datasets','relationships','metrics','review','ossie'] };
      properties.names = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 255 } };
      properties.page = { type: 'integer', exclusiveMinimum: 0, maximum: 1000000 };
    }
    if (['models_prepare_draft','models_save_draft'].includes(name)) {
      const field = { type: 'string', minLength: 1, maxLength: 255 };
      const batch = items => ({ type: 'array', items, default: [], maxItems: 200 });
      const sections = ['datasets','relationships','metrics'];
      const change = (section, action) => ({
        type:'object', additionalProperties:false, required:['section','name', ...Object.keys(action)],
        properties:{ section, name:field, ...action },
      });
      const update = (section, properties) => change({type:'string', const:section}, {
        patch:{ type:'object', additionalProperties:false, properties },
      });
      properties.ossie_yaml = { type: 'string', minLength: 1 };
      properties.changes = batch({anyOf:[
        change({type:'string', enum:sections}, {remove:{type:'boolean', const:true}}),
        update('datasets', {fields:{type:'array', items:{type:'object'}}}),
        update('relationships', {from_columns:{type:'array', items:field}}),
        update('metrics', {description:{anyOf:[{type:'string'}, {type:'null'}]}}),
      ]});
      properties.decisions = batch({
        type: 'object', additionalProperties: false, required: ['path', 'decision'],
        properties: {
          path: { type: 'array', items: { anyOf: [{type:'string'}, {type:'array',items:{type:'string'}}] } },
          decision: { type: 'string', enum: ['accepted','declined','pending'] },
          options: {
            type: 'object', additionalProperties: false,
            properties: {
              confirmed: { type: 'boolean' },
              name: field,
              description: { type: 'string', maxLength: 2000 },
              exclude: { type: 'array', items: { ...field } },
              add_dimensions: { type: 'array', items: { ...field } },
            },
          },
        },
      });
      properties.reviewed_catalog_ids = { type: 'array', items: { type: 'string', format: 'uuid' } };
    }
    if (name === 'models_save_draft') {
      properties.confirm = { type: 'boolean', const: true };
      properties.approval = { type: 'string', minLength: 64, maxLength: 64 };
    }
    return { name, inputSchema:{type:'object',additionalProperties:false,required,properties}, annotations: {readOnlyHint, destructiveHint: hints.includes(name)},
      _meta: {securitySchemes: [{type:'oauth2', scopes:['user:org:read',readOnlyHint ? 'supaflow:read' : 'supaflow:write']}] } };
  });
  return { tools, hints, models };
}

test('optional model workflows require complete editor access and owner-only validation', () => {
  const { tools, hints, models } = authoringFixture();
  const verify = extra => checkCatalog([...tools.slice(0,2), ...extra, ...tools.slice(2)], contract, 'inspector', hints);
  verify([]);
  verify(models);
  for (const tool of ['models_prepare_draft','models_validate','models_publish','models_revert_draft']) {
    const broken = structuredClone(models);
    delete broken.find(t => t.name === tool).inputSchema.properties.preview_cursor;
    assert.throws(() => verify(broken), /Unexpected model tool schema/);
  }
  for (const corrupt of [
    p => { delete p.job_id; },
    p => { p.job_id.format = 'date'; },
    p => { p.mode.enum.pop(); },
  ]) {
    const broken = structuredClone(models);
    corrupt(broken.find(t => t.name === 'models_validate').inputSchema.properties);
    assert.throws(() => verify(broken), /Unexpected model tool schema/);
  }
  const acceptsCursor = structuredClone(models);
  acceptsCursor.find(t => t.name === 'models_save_draft').inputSchema.properties.preview_cursor = {type:'string'};
  assert.throws(() => verify(acceptsCursor), /Unexpected model tool schema/);
  verify(models.slice(0,7));
  verify(models.filter(t => t.name !== 'models_validate'));
  const preview = models.find(t=>t.name==='models_prepare_draft');
  preview.inputSchema.required.push('decisions');
  assert.throws(()=>verify(models), /schema/);
  preview.inputSchema.required.pop();
  assert.throws(() => verify(models.slice(1)), /Incomplete/);
  assert.throws(() => verify(models.slice(0,-1)), /Incomplete/);
});

function editorFixture(metrics) {
  const { tools, models } = authoringFixture();
  const expected = new Set(['workspaces_list','datasources_list','datasources_catalog', ...(metrics ? contract.memberTools : [])]);
  const base = structuredClone(tools.filter(t => expected.has(t.name)));
  const editor = [base[0], ...models.slice(0,7), ...base.slice(1)];
  for (const tool of editor.filter(t => ['metric_query', 'jobs_cancel'].includes(t.name))) {
    tool.annotations = { destructiveHint: tool.name === 'jobs_cancel', readOnlyHint: false };
    tool._meta.securitySchemes[0].scopes[1] = 'supaflow:write';
  }
  return { tools, editor };
}

test('Inspector rejects missing review discovery and incomplete draft decisions on either tool', () => {
  const { editor } = editorFixture(false);
  const verify = tools => checkCatalog(tools, contract, 'inspector', undefined, false, true);
  verify(editor);
  const rejects = (name, mutate) => {
    const tools = structuredClone(editor);
    mutate(tools.find(t => t.name === name).inputSchema.properties);
    assert.throws(() => verify(tools), new RegExp('schema.*' + name), name + ' ' + mutate);
  };
  rejects('models_get', p => delete p.section);
  rejects('models_get', p => p.section.enum.pop());
  for (const field of ['names', 'page']) {
    rejects('models_get', p => delete p[field]);
    rejects('models_get', p => p[field].type = 'string');
    rejects('models_get', p => p[field].default = field === 'names' ? [] : 1);
    const required = structuredClone(editor);
    required.find(t => t.name === 'models_get').inputSchema.required.push(field);
    assert.throws(() => verify(required), /schema.*models_get/);
  }
  rejects('models_get', p => p.names.items.type = 'number');
  rejects('models_get', p => p.names.items.minLength--);
  rejects('models_get', p => p.names.items.maxLength--);
  rejects('models_get', p => p.page.exclusiveMinimum--);
  rejects('models_get', p => p.page.maximum = 1);
  for (const name of ['models_prepare_draft','models_save_draft']) {
    for (const field of ['changes', 'decisions']) {
      rejects(name, p => p[field].maxItems--);
      rejects(name, p => delete p[field].default);
    }
    rejects(name, p => delete p.reviewed_catalog_ids);
    rejects(name, p => p.changes.items = {type:'object'});
    rejects(name, p => p.changes.items.anyOf.pop());
    rejects(name, p => p.changes.items.anyOf[0].properties.remove.const = false);
    rejects(name, p => p.changes.items.anyOf[1].properties.patch = {});
    rejects(name, p => p.changes.items.anyOf[2].properties.patch.additionalProperties = true);
    rejects(name, p => p.changes.items.anyOf[3].properties.patch.properties.description.anyOf[0].type = 'number');
    rejects(name, p => p.decisions.items.required.push('options'));
    rejects(name, p => p.decisions.items.properties.path.items.anyOf.shift());
    rejects(name, p => p.decisions.items.properties.decision.enum.pop());
    rejects(name, p => delete p.decisions.items.properties.options);
    const option = mutate => rejects(name, p => mutate(p.decisions.items.properties.options));
    option(o => o.required = ['confirmed']);
    option(o => o.additionalProperties = true);
    for (const field of ['confirmed', 'name', 'description', 'exclude', 'add_dimensions']) {
      option(o => delete o.properties[field]);
      option(o => o.properties[field].type = 'number');
    }
    option(o => o.properties.name.maxLength++);
    option(o => o.properties.description.maxLength--);
    option(o => o.properties.confirmed.default = true);
    option(o => o.properties.exclude.items.type = 'number');
    option(o => o.properties.add_dimensions.items.maxLength--);
    // Omission defers a scope decision. Supplying [] marks all dimensions reviewed.
    option(o => o.properties.add_dimensions.default = []);
  }
  rejects('models_save_draft', p => delete p.confirm.const);
  rejects('models_save_draft', p => p.approval.minLength--);
});

for (const [authoring, metrics] of [[false, true], [true, false], [true, true]]) {
  const role = `authoring=${authoring} metrics=${metrics}`;
  function restrictedFixture() {
    const { tools, editor } = editorFixture(metrics);
    const scoped = authoring ? editor : editor.filter(t => contract.memberTools.includes(t.name));
    const guidance = scoped.map(t => t.name).join(' ') + (metrics ? ' explicit confirmation' : '');
    return { tools, scoped, guidance };
  }
  test(`Inspector verifies scoped member access without calling absent tools with ${role}`, async () => {
    const { tools, scoped, guidance } = restrictedFixture();
    const check = ts=>checkCatalog(ts, contract,'inspector',undefined,metrics,authoring);
    const uri = 'skill://using-supaflow/SKILL.md';
    const calls = [];
    let text = guidance;
    let listed = scoped;
    let returnedUri = uri;
    const client = createInspectorClient('https://app.test/mcp', { ...options,
      execute: async (_, args) => {
        const method = args[args.indexOf('--method') + 1];
        const tool = args[args.indexOf('--tool-name') + 1];
        calls.push(method === 'tools/call' ? tool : method);
        const ok = result => ({stdout: JSON.stringify({result})});
        if (method === 'tools/list') return ok({tools:listed});
        if (method === 'skills/list') return ok({skills:[{uri}]});
        if (method === 'resources/read') {
          assert.deepEqual(args.slice(-2), ['--uri',uri]);
          return ok({contents:[{uri:returnedUri,text}]});
        }
        if (tool === 'workspaces_list') return ok(reply({workspaces:[workspace]}));
        throw {code:5,stderr:JSON.stringify({error:{code:'tool_not_found'}})};
      },
    });
    async function probe() {
      check((await client.rpc('tools/list')).tools);
      await checkMemberAccess(client, {editor:authoring, member:metrics});
    }
    await probe();
    assert.deepEqual(calls, ['tools/list','skills/list','resources/read','workspaces_list']);
    const before = calls.length;
    await assert.rejects(client.rpc('resources/read',{uri:'skill://unexpected/SKILL.md'}));
    assert.equal(calls.length,before);
    returnedUri = 'skill://unexpected/SKILL.md';
    await assert.rejects(probe(), /skill/);
    returnedUri = uri;
    for (const {name} of scoped) {
      text = guidance.replace(name, name + '_missing');
      await assert.rejects(probe(), /skill/, name);
    }
    for (const name of ['models_publish', 'auth_status', 'jobs_status', 'query_execute',
      ...(!authoring ? ['models_get', 'datasources_catalog'] : []), ...(!metrics ? ['metric_query'] : [])]) {
      text = guidance + ' ' + name;
      await assert.rejects(probe(), /skill/, name);
    }
    if (metrics) {
      text = guidance.replace('explicit confirmation', '');
      await assert.rejects(probe(), /skill/);
    }
    listed = [...scoped,tools.find(t=>t.name==='jobs_status')];
    await assert.rejects(probe(),/tools.list/);
    assert.throws(()=>check([...scoped,tools[0]]),/tools.list/);
    assert.throws(()=>check(scoped.filter(t=>t.name!==(authoring ? 'models_get' : 'metric_query'))),/tools.list/);
  });

  test(`real Inspector checks the restricted member with ${role}`, {
    skip: !process.env.SUPAFLOW_INSPECTOR_BIN && 'Set SUPAFLOW_INSPECTOR_BIN for the offline CLI test',
  }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'restricted-inspector-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { scoped, guidance } = restrictedFixture();
    for (const tool of scoped) {
      tool.inputSchema.type = 'object';
      for (const key of tool.inputSchema.required) tool.inputSchema.properties[key] ??= { type: 'string' };
    }
    const uri = 'skill://using-supaflow/SKILL.md';
    const responses = {
      'tools/list': { tools: scoped },
      'skills/list': { skills: [{ uri, frontmatter: { name: 'using-supaflow' }, resources: [{ uri }] }] },
      'resources/read': { contents: [{ uri, text: guidance }] },
      workspaces_list: reply({ workspaces: [workspace] }),
    };
    await writeFile(join(dir, 'responses.json'), JSON.stringify(responses));
    const server = fileURLToPath(new URL('./fixtures/restricted-member-stdio.mjs', import.meta.url));
    const client = createInspectorClient('https://mock.invalid/mcp', {
      clientId: options.clientId,
      // Replace only the HTTP/OAuth connection. Inspector still does discovery,
      // argument checks, strict schema validation and tool selection.
      execute: (bin, args) => promisify(execFile)(bin, [
        '--cli', '--transport', 'stdio', ...args.slice(args.indexOf('--method')),
        '--', process.execPath, server, dir,
      ], { timeout: 20_000, env: { HOME: dir, PATH: process.env.PATH } }),
    });
    const { tools } = await client.rpc('tools/list');
    checkCatalog(tools, contract, 'inspector', undefined, metrics, authoring);
    await checkMemberAccess(client, { editor: authoring, member: metrics });
    assert.deepEqual([...client.invoked], ['workspaces_list']);
    // Reproduce the client-side rejection. The fixture would log any real call.
    for (const name of ['jobs_get', 'query_execute']) {
      await assert.rejects(client.callTool(name, {}, {quiet:true}), /Inspector tools\/call returned an error/);
    }
    assert.equal(await readFile(join(dir, 'calls.txt'), 'utf8'), 'workspaces_list\n');
  });
}
