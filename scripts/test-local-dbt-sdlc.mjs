import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { runDbtSdlc, fixtureRef, commands } from './dbt-sdlc.mjs';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + ' is required');
  return value;
}
const cliCommands = {
  dbt_projects_import: ['dbt', 'projects', 'import'],
  dbt_projects_list: ['dbt', 'projects', 'list'],
  dbt_projects_get: ['dbt', 'projects', 'get'],
  jobs_status: ['jobs', 'status', '--summary'],
  jobs_logs: ['jobs', 'logs'],
  dbt_catalog: ['dbt', 'catalog'],
  dbt_files_list: ['dbt', 'files', 'list'],
  ...Object.fromEntries(commands.filter(cmd => cmd !== 'show').map(cmd => ['dbt_' + cmd, ['dbt', cmd.replaceAll('_', '-')]])),
  dbt_preview: ['dbt', 'preview'],
  dbt_run_results: ['dbt', 'runs', 'results'],
  dbt_docs_get: ['dbt', 'docs', 'get'],
  dbt_lineage: ['dbt', 'lineage'],
  dbt_runs_list: ['dbt', 'runs', 'list'],
};
for (const operation of [
  'status',
  'branch',
  'switch',
  'commit',
  'discard',
  'diff',
  'pull',
  'push',
])
  cliCommands['dbt_git_' + operation] = ['dbt', 'git', operation];
cliCommands.dbt_files_get = ['dbt', 'files', 'get'];
cliCommands.dbt_files_save = ['dbt', 'files', 'save'];
cliCommands.dbt_docs_save = ['dbt', 'docs', 'save'];
export function createCliCall(workspace, executable, jsonCommands = []) {
  return async function cliCall(name, input) {
    const stdin = jsonCommands.includes(name);
    const [group, ...action] = name.split('_');
    const command = stdin ? [group, action.join('-'), '--stdin'] : cliCommands[name];
    const argv = ['--workspace', workspace, ...command];
    for (const [field, value] of Object.entries(stdin ? {} : input)) {
      if (field === 'content') {
        argv.push('--file=-');
        continue;
      }
      if (
        (field === 'path' && name.startsWith('dbt_files_')) ||
        field === 'project_id' ||
        field === 'id' ||
        (field === 'job_id' && name === 'dbt_run_results')
      )
        argv.push(value);
      else if (
        Array.isArray(value) &&
        (field === 'select' || field === 'exclude')
      ) {
        for (const selector of value) argv.push('--' + field + '=' + selector);
      } else if (value === true) argv.push('--' + field.replaceAll('_', '-'));
      else
        argv.push(
          '--' +
            field.replaceAll('_', '-') +
            '=' +
            (typeof value === 'object' ? JSON.stringify(value) : value),
        );
    }
    try {
      const pending = promisify(execFile)(executable, [...argv, '--json'], {
        maxBuffer: 32 * 1024 * 1024,
        timeout: 90000,
      });
      if (stdin) pending.child.stdin.end(JSON.stringify(input));
      else if (name === 'dbt_files_save') pending.child.stdin.end(input.content);
      const { stdout } = await pending;
      return JSON.parse(stdout);
    } catch (error) {
      // execFile's message includes argv. Use the CLI's diagnostic instead.
      let detail;
      try {
        const diagnostic = JSON.parse(error.stdout).error;
        detail = stdin ? [diagnostic?.code, diagnostic?.message].filter(Boolean).join(' ') : diagnostic?.message;
      } catch {
        detail = error.stderr
          ?.trim()
          .split('\n')
          .find((line) => /^error:/i.test(line));
      }
      const fallback = error.signal || error.code || 'invalid CLI response';
      throw new Error(
        name + ' failed through the CLI: ' + (detail || fallback),
      );
    }
  };
}
export async function stdioClient(workspace, executable) {
  const child = spawn(executable, ['--workspace', workspace, 'mcp'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const messages = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let nextId = 0;
  async function rpc(method, params) {
    const id = ++nextId;
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
    );
    for (;;) {
      const line = await messages.next();
      if (line.done) throw new Error('stdio MCP disconnected');
      const message = JSON.parse(line.value);
      if (message.id !== id) continue;
      if (message.error) throw new Error(method + ' failed: ' + message.error.message);
      return message.result;
    }
  }
  const close = () => child.stdin.end();
  try {
    await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'dbt-fixture', version: '1' },
    });
    child.stdin.write(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
    );
    return {
      close,
      listTools: async () => (await rpc('tools/list', {})).tools.map(tool => tool.name),
      call: async (name, args) => {
        const response = await rpc('tools/call', { name, arguments: args });
        if (response.isError) {
          const detail = response.content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
          throw new Error(name + ' failed through stdio MCP' + (detail ? ': ' + detail : ''));
        }
        return JSON.parse(response.content[0].text);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const mode = process.argv[2];
  if (!['cli', 'stdio'].includes(mode)) throw new Error('Choose cli or stdio');
  if (
    process.env.SUPAFLOW_LIVE_MUTATIONS !== 'true' ||
    process.env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK !==
      'I_ACCEPT_TEST_DESTINATION_WRITES'
  )
    throw new Error(
      'The SQL Server fixture requires both mutation and destination-write opt-ins.',
    );
  required('SUPAFLOW_APP_URL');
  const workspace = required('SUPAFLOW_E2E_WORKSPACE_ID');
  const namespace = required('SUPAFLOW_DBT_NAMESPACE');
  if (!/^[a-z][a-z0-9_]{1,90}$/.test(namespace))
    throw new Error('Invalid fixture namespace');
  const fixture = {
    name: namespace,
    api_name: namespace,
    warehouse_datasource_id: required('SUPAFLOW_DBT_WAREHOUSE_ID'),
    remote_url: 'https://github.com/pungaa/jaffle_shop_sqlserver',
    default_ref: fixtureRef,
    target_namespace: namespace,
  };
  const executable = process.env.SUPAFLOW_CLI_BIN || 'supaflow';
  const client =
    mode === 'stdio'
      ? await stdioClient(workspace, executable)
      : { call: createCliCall(workspace, executable), close() {} };
  try {
    await runDbtSdlc(client.call, fixture);
  } finally {
    client.close();
  }
}
