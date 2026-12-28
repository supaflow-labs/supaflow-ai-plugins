import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EDITOR_SKILL_URI, McpRetryableError, McpRpcError } from './test-hosted-mcp-oauth.mjs';

const executeFile = promisify(execFile);

export async function expectedInspectorSkills() {
  const script = fileURLToPath(new URL('./inspector_skill_manifest.py', import.meta.url));
  try {
    const { stdout } = await executeFile('python3', ['-B', script]);
    return JSON.parse(stdout);
  } catch {
    throw new Error('Cannot build the hosted skill manifest. Run inspector_skill_manifest.py with PyYAML in the active virtual environment.');
  }
}

// Match by URI regardless of order. A duplicated entry cannot replace a missing one.
function matchByUri(actual, expected, label) {
  const byUri = new Map(expected.map(item => [item.uri, item]));
  if (!Array.isArray(actual) || !expected.length || actual.length !== expected.length ||
      byUri.size !== expected.length || new Set(actual.map(item => item?.uri)).size !== expected.length ||
      actual.some(item => !byUri.has(item?.uri))) {
    throw new Error('Unexpected, missing or duplicate ' + label);
  }
  return byUri;
}

export async function checkInspectorSkills(rpc, toolNames, manifest) {
  const covered = new Set(manifest.workflowTools);
  if (toolNames.some(name => !covered.has(name))) throw new Error('Missing hosted tool guidance');
  const listing = await rpc('skills/list');
  if (listing?.nextCursor != null) throw new Error('Incomplete Inspector skill listing');
  const skills = matchByUri(listing?.skills, manifest.skills, 'hosted skills');
  for (const listed of listing.skills) {
    const expected = skills.get(listed.uri);
    if (!isDeepStrictEqual(listed.frontmatter, expected.frontmatter)) {
      throw new Error('Stale skill metadata for ' + expected.frontmatter.name);
    }
    const files = matchByUri(listed.resources, expected.resources, 'listed skill files');
    for (const { uri, digest, size } of listed.resources) {
      if (files.get(uri).digest !== digest || files.get(uri).size !== size) {
        throw new Error('Stale skill resource: ' + files.get(uri).uri);
      }
    }
  }

  // Only request URIs from the trusted source. Inspector verifies the returned
  // frontmatter and reads every declared resource. Compare the bytes it saw
  // against the release too, since a stale catalog can verify against itself.
  let resourceCount = 0;
  for (const skill of manifest.skills) {
    const report = await rpc('skills/get', { uri: skill.uri });
    if (report?.uri !== skill.uri || report.name !== skill.frontmatter.name ||
        report.ok !== true || report.outcome !== 'verified') {
      throw new Error('Inspector could not verify ' + skill.frontmatter.name);
    }
    const files = matchByUri(report.files, skill.resources, 'verified skill files');
    for (const file of report.files) {
      const expected = files.get(file.uri);
      if (file.status !== 'verified' || file.expectedDigest !== expected.digest ||
          file.actualDigest !== expected.digest || file.expectedSize !== expected.size ||
          file.actualSize !== expected.size) {
        throw new Error('Skill resource verification failed for ' + expected.uri);
      }
      resourceCount++;
    }
  }
  return { status: 'passed', skills: skills.size, resources: resourceCount, tools_covered: toolNames.length };
}

// Inspector owns OAuth and its secret store. Never accept bearer tokens or
// client secrets as arguments, print subprocess output, or persist tool payloads.
export function createInspectorClient(mcpUrl, {
  binary = process.env.SUPAFLOW_INSPECTOR_BIN || 'mcp-inspector',
  clientId = process.env.SUPAFLOW_OAUTH_CLIENT_ID,
  timeoutMs = Number(process.env.SUPAFLOW_RPC_TIMEOUT_MS || 90_000),
  execute = executeFile,
} = {}) {
  if (!clientId) throw new Error('SUPAFLOW_OAUTH_CLIENT_ID is required');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid Inspector timeout');
  const invoked = new Set();
  const calls = [];
  let schemaWarnings = [];
  let skillCheck;

  async function rpc(method, params = {}) {
    if (method === 'resources/read') {
      if (params.uri !== EDITOR_SKILL_URI) throw new Error('Unsupported Inspector resource');
    } else if (!['tools/list', 'tools/call', 'skills/list', 'skills/get'].includes(method)) {
      throw new Error('Unsupported Inspector method');
    }
    const args = ['--cli', '--server-url', mcpUrl, '--transport', 'http',
      '--client-id', clientId, '--stored-auth-only', '--method', method, '--format', 'json', '--quiet'];
    if (method === 'tools/list') args.push('--strict');
    if (method === 'resources/read') args.push('--uri', EDITOR_SKILL_URI);
    // Single-skill verification emits one JSON report, even for multiple files.
    if (method === 'skills/get') args.push('--uri', params.uri, '--verify', '--require-digests');
    if (method === 'tools/call') args.push('--tool-name', params.name, '--tool-args-json', JSON.stringify(params.arguments));
    let output;
    let failed = false;
    try {
      output = await execute(binary, args, {
        env: { ...process.env, MCP_AUTO_OPEN_ENABLED: 'false' },
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch (error) {
      failed = true;
      output = error;
    }
    let envelope;
    try {
      // Inspector JSON output wraps results; accept direct payloads too.
      // CLI failures can put their JSON error envelope on stderr instead.
      envelope = JSON.parse(output.stdout?.trim() || output.stderr?.trim());
    } catch {
      throw new Error(`Inspector ${method} failed without a JSON response; check Inspector authentication and connectivity`);
    }
    if (!envelope || typeof envelope !== 'object') throw new Error('Invalid Inspector response');
    if (envelope.error?.code === 'auth_required') {
      throw new Error(`Inspector ${method} requires a stored OAuth login for the selected endpoint and client`);
    }
    if (Number.isSafeInteger(envelope.error?.code)) throw new McpRpcError(method, envelope.error.code);
    if (envelope.error) throw new Error(`Inspector ${method} returned an error; check Inspector authentication and connectivity`);
    if (method === 'tools/list') {
      // Retain only schema locations/rules, never arbitrary payloads or messages.
      schemaWarnings = (envelope.schemaFindings || []).flatMap(({ toolName, findings }) =>
        findings.map(({ rule, severity, schema, path }) => ({ tool: toolName, rule, severity, schema, path })));
      // Inspector --strict still exits zero on these two client-facing warnings.
      const invalid = schemaWarnings.find(({ rule, schema }) =>
        schema === 'inputSchema' && (rule === 'untyped-schema' || rule === 'type-union'));
      if (invalid) throw new Error(`Inspector rejected ${invalid.rule} in ${invalid.tool} input at ${invalid.path}`);
    }
    const result = envelope.result ?? envelope;
    // Inspector exits 5 for a typed tool error while still returning its result.
    // Preserve that result for allowError and the shared polling retry handling.
    if (failed && !(output.code === 5 && method === 'tools/call' && result?.isError === true)) {
      throw new Error(`Inspector ${method} exited unsuccessfully`);
    }
    if (method === 'tools/list' && !Array.isArray(result.tools)) throw new Error('Inspector returned no tool catalog');
    if (method === 'tools/call' && (!result || (!Array.isArray(result.content) && !result.structuredContent))) {
      throw new Error('Inspector returned no tool result');
    }
    return result;
  }

  async function verifySkills(toolNames) {
    skillCheck = { status: 'failed' };
    skillCheck = await checkInspectorSkills(rpc, toolNames, await expectedInspectorSkills());
    return skillCheck;
  }

  async function callTool(name, args, { quiet = false, allowError = false } = {}) {
    const started = Date.now();
    let status = 'failed';
    try {
      const result = await rpc('tools/call', { name, arguments: args });
      if (result.isError) {
        if (!quiet) console.log(`FAIL ${name}`);
        if (allowError) return result;
        if (result.structuredContent?.error?.retryable === true) {
          throw new McpRetryableError(`${name} returned a retryable tool error`, Number(result.structuredContent.error.retry_after_ms) || 0);
        }
        throw new Error(`${name} returned a tool error`);
      }
      invoked.add(name);
      status = 'passed';
      if (!quiet) console.log(`PASS ${name}`);
      return result;
    } finally {
      calls.push({ tool: name, status, duration_ms: Date.now() - started });
    }
  }

  async function writeReport(path, expectedTools, completed) {
    const passed = [...invoked].sort();
    const missing = expectedTools.filter(name => !invoked.has(name));
    const report = {
      client: 'MCP Inspector', generated_at: new Date().toISOString(),
      status: completed && missing.length === 0 ? 'passed' : 'incomplete',
      lifecycle_completed: completed, expected_tool_count: expectedTools.length,
      skill_check: skillCheck,
      passed_tools: passed, missing_tools: missing, calls, schema_warnings: schemaWarnings,
      destination_cleanup: 'Control-plane cleanup does not delete destination tables or rows.',
    };
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    return report;
  }
  return { clientType: 'inspector', rpc, callTool, invoked, verifySkills, writeReport };
}
