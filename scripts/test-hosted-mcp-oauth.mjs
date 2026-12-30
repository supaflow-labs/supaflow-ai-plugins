#!/usr/bin/env node

import crypto from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const DEFAULT_MCP_URL = 'http://localhost:3000/mcp';
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_JOB_TIMEOUT_MS = 900_000;
const PROTOCOL_VERSION = '2025-11-25';
const OAUTH_SCOPES = [
  'offline_access',
  'user:org:read',
  'supaflow:read',
  'supaflow:write',
];
const TERMINAL_JOB_STATES = new Set([
  'completed',
  'completed_with_warning',
  'failed',
  'cancelled',
  'aborted',
  'error',
  'timed_out',
  'skipped',
]);
const SUCCESS_JOB_STATES = new Set(['completed', 'completed_with_warning']);
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520]);

export class McpRpcError extends Error {
  constructor(method, code) {
    const numeric = Number.isSafeInteger(code) ? code : undefined;
    super(method + ' returned JSON-RPC error ' + (numeric ?? 'unknown'));
    this.rpcCode = numeric;
  }
}

export class McpTransportError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'McpTransportError';
  }
}

export class McpRetryableError extends Error {
  constructor(message, retryAfterMs = 1_000, options) {
    super(message, options);
    this.name = 'McpRetryableError';
    this.retryAfterMs = Math.max(0, retryAfterMs);
  }
}

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

function decodeJwtPayload(token) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('OAuth access token is not a JWT');
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('OAuth access token JWT payload is malformed');
  }
}

export function assertResourceBoundAccessToken(token, { clientId, issuer, resource }) {
  const payload = decodeJwtPayload(token);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (payload.iss !== issuer || !audiences.includes(resource)) {
    throw new Error('OAuth access token is not bound to the advertised MCP resource');
  }
  // Direct Clerk OAuth tokens do not carry the legacy Supaflow token_use claim.
  // The resource server verifies the signature; this probe checks grant binding.
  if (payload.client_id !== clientId) {
    throw new Error('OAuth access token has the wrong client');
  }
  const scopes = new Set(
    typeof payload.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : [],
  );
  for (const scope of OAUTH_SCOPES.filter((value) => value !== 'offline_access')) {
    if (!scopes.has(scope)) {
      throw new Error(`OAuth access token is missing ${scope}`);
    }
  }
  if (typeof payload.exp !== 'number' || payload.exp <= Date.now() / 1000) {
    throw new Error('OAuth access token is expired or missing exp');
  }
  if ('email' in payload || 'name' in payload) {
    throw new Error('External MCP access token contains unnecessary profile claims');
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryAfterMilliseconds(response) {
  const value = response.headers.get('retry-after');
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

async function readJson(response, label) {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} did not return JSON`);
  }
}

function authorizationMetadataUrl(issuer) {
  const url = new URL(issuer);
  const issuerPath = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  url.pathname = `/.well-known/oauth-authorization-server${issuerPath}`;
  url.search = '';
  url.hash = '';
  return url;
}

export function assertCanonicalProtectedResourceMetadata(resourceMetadata, mcpUrl) {
  const expectedResource = new URL(mcpUrl).toString();
  if (resourceMetadata.resource !== expectedResource) {
    throw new Error(
      `Protected-resource metadata must identify the exact MCP endpoint (${expectedResource})`,
    );
  }
  return expectedResource;
}

function waitForAuthorizationCode(redirectUri, expectedState, timeoutMs) {
  const redirect = new URL(redirectUri);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(redirect.hostname)) {
    throw new Error('SUPAFLOW_OAUTH_REDIRECT_URI must use a loopback hostname');
  }
  if (!redirect.port) throw new Error('SUPAFLOW_OAUTH_REDIRECT_URI must include a port');

  let timer;
  let settled = false;
  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  const server = http.createServer((request, response) => {
    const received = new URL(request.url || '/', redirect.origin);
    if (received.pathname !== redirect.pathname) {
      response.writeHead(404).end('Not found');
      return;
    }
    const state = received.searchParams.get('state');
    const code = received.searchParams.get('code');
    const oauthError = received.searchParams.get('error');
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    if (oauthError) {
      response.end('<h1>Supaflow authorization failed</h1><p>You can close this tab.</p>');
      if (!settled) {
        settled = true;
        rejectCode(new Error(`Authorization server returned ${oauthError}`));
      }
      return;
    }
    if (state !== expectedState || !code) {
      response.end('<h1>Invalid OAuth callback</h1><p>You can close this tab.</p>');
      if (!settled) {
        settled = true;
        rejectCode(new Error('OAuth callback failed state or code validation'));
      }
      return;
    }
    response.end('<h1>Supaflow authorization complete</h1><p>You can close this tab.</p>');
    if (!settled) {
      settled = true;
      resolveCode(code);
    }
  });
  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(redirect.port), redirect.hostname, resolve);
  });
  timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectCode(new Error('Timed out waiting for the OAuth callback'));
    }
  }, timeoutMs);
  return {
    listening,
    code: codePromise.finally(() => {
      clearTimeout(timer);
      server.close();
    }),
  };
}

function parseMcpPayload(text, contentType) {
  if (contentType.includes('text/event-stream')) {
    const payloads = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice('data: '.length));
    if (payloads.length === 0) throw new Error('MCP returned an empty event stream');
    return JSON.parse(payloads.at(-1));
  }
  return JSON.parse(text);
}

async function authorize({ clientId, redirectUri, mcpUrl, timeoutMs }) {
  const mcp = new URL(mcpUrl);
  const resourceMetadata = await readJson(
    await fetch(new URL('/.well-known/oauth-protected-resource/mcp', mcp), {
      headers: { Accept: 'application/json' },
    }),
    'Protected-resource metadata',
  );
  const resource = assertCanonicalProtectedResourceMetadata(resourceMetadata, mcpUrl);
  const issuer = resourceMetadata.authorization_servers?.[0];
  if (typeof issuer !== 'string') {
    throw new Error('Protected-resource metadata has no authorization server');
  }
  const authorizationMetadata = await readJson(
    await fetch(authorizationMetadataUrl(issuer), {
      headers: { Accept: 'application/json' },
    }),
    'Authorization-server metadata',
  );
  if (!authorizationMetadata.authorization_endpoint || !authorizationMetadata.token_endpoint) {
    throw new Error('Authorization-server metadata is incomplete');
  }
  if (!authorizationMetadata.code_challenge_methods_supported?.includes('S256')) {
    throw new Error('Authorization server does not advertise PKCE S256');
  }

  const state = base64Url(crypto.randomBytes(24));
  const verifier = base64Url(crypto.randomBytes(48));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  const callback = waitForAuthorizationCode(redirectUri, state, timeoutMs);
  await callback.listening;

  const authorizationUrl = new URL(authorizationMetadata.authorization_endpoint);
  authorizationUrl.searchParams.set('response_type', 'code');
  authorizationUrl.searchParams.set('client_id', clientId);
  authorizationUrl.searchParams.set('redirect_uri', redirectUri);
  authorizationUrl.searchParams.set('scope', OAUTH_SCOPES.join(' '));
  authorizationUrl.searchParams.set('state', state);
  authorizationUrl.searchParams.set('code_challenge', challenge);
  authorizationUrl.searchParams.set('code_challenge_method', 'S256');
  authorizationUrl.searchParams.set('resource', resource);
  console.log(`AUTHORIZATION_URL=${authorizationUrl}`);
  console.log('Waiting for browser authorization...');

  const code = await callback.code;
  const tokens = await readJson(
    await fetch(authorizationMetadata.token_endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource,
      }),
    }),
    'Token exchange',
  );
  if (typeof tokens.access_token !== 'string' || !tokens.access_token) {
    throw new Error('Token exchange did not return an access token');
  }
  assertResourceBoundAccessToken(tokens.access_token, {
    clientId,
    issuer,
    resource,
  });
  console.log(
    `PASS oauth_authorization_code_pkce refresh_token=${typeof tokens.refresh_token === 'string'}`,
  );
  let accessToken = tokens.access_token;
  let refreshToken =
    typeof tokens.refresh_token === 'string' && tokens.refresh_token ? tokens.refresh_token : null;

  return {
    accessToken: () => accessToken,
    canRefresh: () => refreshToken !== null,
    async refresh() {
      if (!refreshToken) throw new Error('OAuth token response did not include a refresh token');
      const refreshed = await readJson(
        await fetch(authorizationMetadata.token_endpoint, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: clientId,
            refresh_token: refreshToken,
            resource,
          }),
        }),
        'Token refresh',
      );
      if (typeof refreshed.access_token !== 'string' || !refreshed.access_token) {
        throw new Error('Token refresh did not return an access token');
      }
      assertResourceBoundAccessToken(refreshed.access_token, {
        clientId,
        issuer,
        resource,
      });
      accessToken = refreshed.access_token;
      if (typeof refreshed.refresh_token === 'string' && refreshed.refresh_token) {
        refreshToken = refreshed.refresh_token;
      }
      console.log('PASS oauth_refresh_token');
    },
  };
}

export function createMcpClient(
  mcpUrl,
  oauthSession,
  { requestTimeoutMs = Number(process.env.SUPAFLOW_RPC_TIMEOUT_MS || 25_000) } = {},
) {
  let requestId = 0;
  async function rpc(method, params) {
    requestId += 1;
    const body = JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params });
    const send = async () => {
      try {
        return await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${oauthSession.accessToken()}`,
            'Content-Type': 'application/json',
            'MCP-Protocol-Version': PROTOCOL_VERSION,
          },
          body,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown network error';
        throw new McpTransportError(`${method} transport failed: ${message}`, { cause: error });
      }
    };

    let response = await send();
    if (response.status === 401 && oauthSession.canRefresh()) {
      await oauthSession.refresh();
      response = await send();
    }
    if (!response.ok) {
      if (
        RETRYABLE_HTTP_STATUSES.has(response.status) ||
        (response.status >= 500 && response.status <= 599)
      ) {
        throw new McpRetryableError(
          `${method} returned temporary HTTP ${response.status}`,
          retryAfterMilliseconds(response),
        );
      }
      throw new Error(`${method} returned HTTP ${response.status}`);
    }
    const payload = parseMcpPayload(
      await response.text(),
      response.headers.get('content-type') || '',
    );
    if (payload.error) throw new McpRpcError(method, payload.error.code);
    return payload.result;
  }

  const invoked = new Set();
  async function callTool(name, args, { quiet = false, allowError = false } = {}) {
    const result = await rpc('tools/call', { name, arguments: args });
    if (result?.isError && !allowError) {
      const message = result.content?.find((item) => item.type === 'text')?.text;
      const publicError = result.structuredContent?.error;
      if (publicError?.retryable === true) {
        throw new McpRetryableError(
          `${name} returned a retryable tool error${message ? `: ${message}` : ''}`,
          Number(publicError.retry_after_ms) || 0,
        );
      }
      throw new Error(`${name} returned a tool error${message ? `: ${message}` : ''}`);
    }
    if (!result?.isError) invoked.add(name);
    if (!quiet) console.log(`${result?.isError ? 'FAIL' : 'PASS'} ${name}`);
    return result;
  }
  return { rpc, callTool, invoked };
}

function content(result) {
  return result?.structuredContent || {};
}

export function checkToolScopes(tool, clientType) {
  const required = tool.annotations?.readOnlyHint === true ? 'supaflow:read' : 'supaflow:write';
  const schemes = [tool._meta?.securitySchemes];
  // Inspector's SDK removes non-standard top-level Tool properties during decoding.
  if (clientType !== 'inspector' || tool.securitySchemes !== undefined) schemes.push(tool.securitySchemes);
  for (const entries of schemes) {
    const oauth = entries?.find(entry => entry.type === 'oauth2');
    if (!oauth?.scopes?.includes('user:org:read') || !oauth.scopes.includes(required)) {
      throw new Error(`${tool.name} is missing its ${required} OAuth security scheme`);
    }
  }
}

const sameNames = (values, names) => Array.isArray(values) &&
  isDeepStrictEqual([...values].sort(), [...names].sort());

// Defaulting names to [] would hide all tables. Review and metrics reads accept a page number.
function hasReviewSchema({ section, names, page } = {}) {
  return section?.type === 'string' && sameNames(section.enum, ['datasets','relationships','metrics','review','ossie']) &&
    names?.type === 'array' && names.default === undefined && names.items?.type === 'string' &&
    names.items.minLength === 1 && names.items.maxLength === 255 &&
    page?.type === 'integer' && page.default === undefined && page.exclusiveMinimum === 0 && page.maximum === 1000000;
}

// A delete takes no patch. Each edit must advertise its own section's fields.
function hasDraftChanges({ anyOf } = {}) {
  const sections = ['datasets','relationships','metrics'];
  if (!Array.isArray(anyOf) || anyOf.length !== sections.length + 1 ||
      !anyOf.every(s => s.type === 'object' && s.additionalProperties === false)) return false;
  const deletion = anyOf.find(s => s.properties?.remove?.const === true);
  if (!sameNames(deletion?.required, ['section','name','remove']) ||
      !sameNames(deletion.properties.section?.enum, sections)) return false;
  return sections.every(section => {
    const edit = anyOf.find(s => s.properties?.section?.const === section);
    const patch = edit?.properties.patch;
    if (!sameNames(edit?.required, ['section','name','patch']) ||
        patch?.type !== 'object' || patch.additionalProperties !== false) return false;
    const props = patch.properties;
    if (section === 'datasets') return props?.fields?.type === 'array';
    if (section === 'relationships') return props?.from_columns?.type === 'array';
    return sameNames(props?.description?.anyOf?.map(s => s.type), ['string','null']);
  });
}

// Prepare and save must both support the same reviewed proposal. In particular,
// defaulting add_dimensions to [] would turn a deferred choice into a decision.
function hasDraftSchema({ ossie_yaml, changes, decisions, reviewed_catalog_ids: catalogs } = {}) {
  const batch = schema => schema?.type === 'array' && schema.maxItems === 200 &&
    isDeepStrictEqual(schema.default, []);
  const item = decisions?.items;
  const { path, decision, options } = item?.properties ?? {};
  const field = { type: 'string', minLength: 1, maxLength: 255 };
  const fields = { type: 'array', items: field };
  return ossie_yaml?.type === 'string' && ossie_yaml.minLength === 1 && batch(changes) && hasDraftChanges(changes.items) && batch(decisions) && item?.type === 'object' &&
    catalogs?.type === 'array' && catalogs.items?.type === 'string' && catalogs.items.format === 'uuid' &&
    item.additionalProperties === false && sameNames(item.required, ['path','decision']) &&
    path?.type === 'array' && path.items?.anyOf?.some(variant => variant.type === 'string') &&
    path.items.anyOf.some(variant => variant.type === 'array' && variant.items?.type === 'string') &&
    decision?.type === 'string' && sameNames(decision.enum, ['accepted','declined','pending']) &&
    options?.type === 'object' && options.additionalProperties === false &&
    !options.required?.length && options.default === undefined &&
    isDeepStrictEqual(options.properties, {
      confirmed: { type: 'boolean' },
      name: field,
      description: { type: 'string', maxLength: 2000 },
      exclude: fields,
      add_dimensions: fields,
    });
}

async function readHostedContract() {
  return JSON.parse(await readFile(new URL('../contracts/hosted-tools.json', import.meta.url), 'utf8'));
}

function restrictedTools(contract, member, editor) {
  if (!editor) return contract.memberTools;
  const names = new Set(['workspaces_list','datasources_list','datasources_catalog', ...(member ? contract.memberTools : [])]);
  const expected = contract.tools.filter(name => names.has(name));
  expected.splice(1, 0, ...contract.authoringTools.filter(name => !['models_validate','models_publish','models_publish_to_warehouse'].includes(name)));
  return expected;
}

export function checkCatalog(tools, contract, clientType, destructiveTools, member = false, editor = false) {
  if (editor || member) contract = { ...contract, tools: restrictedTools(contract, member, editor) };
  if (editor) {
    destructiveTools = ['models_save_draft','models_archive','models_revert_draft', ...(member ? ['jobs_cancel'] : [])];
  } else if (member) {
    destructiveTools = ['jobs_cancel'];
  } else {
    const offered = new Set(tools?.map(t => t.name));
    const extra = (contract.authoringTools ?? []).filter(name => offered.has(name));
    const core = (contract.authoringTools ?? []).filter(n => !['models_validate','models_publish','models_publish_to_warehouse'].includes(n));
    if (extra.length && (core.some(n => !offered.has(n)) ||
        offered.has('models_publish') !== offered.has('models_publish_to_warehouse') ||
        (offered.has('models_validate') && !offered.has('models_publish')))) {
      throw new Error('Incomplete model authoring permissions in tools/list');
    }
    const expected = [...contract.tools];
    expected.splice(2, 0, ...extra);
    contract = { ...contract, tools: expected };
    if (Array.isArray(destructiveTools)) destructiveTools = destructiveTools.filter(n => !n.startsWith('models_') || offered.has(n));
  }
  if (!isDeepStrictEqual(tools?.map(tool => tool.name), contract.tools)) {
    throw new Error('tools/list does not match contracts/hosted-tools.json');
  }
  if (destructiveTools !== undefined && (!Array.isArray(destructiveTools) ||
      !isDeepStrictEqual(tools.filter(tool => tool.annotations?.destructiveHint === true)
        .map(tool => tool.name).sort(), [...destructiveTools].sort()))) {
    throw new Error('Destructive annotations differ from the CLI contract');
  }
  for (const tool of tools) {
    const { name, annotations, inputSchema } = tool;
    if (name.startsWith('agent_')) throw new Error('Hosted MCP advertised a forbidden local-agent tool');
    checkToolScopes(tool, clientType);
    if (destructiveTools && (typeof annotations?.destructiveHint !== 'boolean' ||
        (annotations.destructiveHint && annotations.readOnlyHint !== false))) {
      throw new Error('Invalid destructive annotation for ' + name);
    }
    if (name.startsWith('models_')) {
      const required = name === 'models_list' ? ['workspace_id'] : ['workspace_id','datasource','model'];
      if (name === 'models_save_draft') required.push('confirm','approval');
      if (name === 'models_revert_draft') required.push('action');
      if (name === 'models_publish_to_warehouse') required.push('schema');
      const properties = inputSchema?.properties;
      if (!sameNames(inputSchema?.required, required) ||
          (name === 'models_get' && !hasReviewSchema(properties)) ||
          (['models_prepare_draft','models_validate','models_publish','models_revert_draft'].includes(name) &&
            properties?.preview_cursor?.type !== 'string') ||
          (name === 'models_validate' && (properties?.mode?.default !== 'missing' ||
            !sameNames(properties.mode.enum, ['missing','all','poll']) ||
            properties.job_id?.type !== 'string' || properties.job_id.format !== 'uuid')) ||
          (['models_save_draft','models_prepare_draft'].includes(name) && !hasDraftSchema(properties)) ||
          (name === 'models_save_draft' && (properties.preview_cursor || annotations?.destructiveHint !== true ||
            properties.confirm?.type !== 'boolean' || properties.confirm.const !== true ||
            properties.approval?.type !== 'string' || properties.approval.minLength !== 64 ||
            properties.approval.maxLength !== 64)))
        throw Error('Unexpected model tool schema or annotations for ' + name);
    }
    if (!name.startsWith('dbt_')) continue;
    const required = contract.dbtRequiredFields[name];
    if (!required || !isDeepStrictEqual([...required].sort(), [...(inputSchema.required ?? [])].sort())) {
      throw new Error('Required fields differ from hosted-tools.json for ' + name);
    }
    const optional = contract.dbtCommandOptionalFields[name];
    if (optional && (inputSchema.additionalProperties !== false ||
        !isDeepStrictEqual(Object.keys(inputSchema.properties ?? {}).sort(), [...required, ...optional].sort()))) {
      throw new Error('Command options differ from hosted-tools.json for ' + name);
    }
  }
}

const nonblank = value => typeof value === 'string' && value.trim().length > 0;

// Keep account data out of assertion messages, including failures in text-only clients.
async function readIdentityResult(client, name, fields) {
  let result;
  try {
    result = await client.callTool(name, {}, { quiet: true });
  } catch {
    // Direct OAuth errors and JSON parse failures can include response text.
    throw new Error('Identity request failed for ' + name);
  }
  const data = result?.structuredContent;
  let text;
  try { text = JSON.parse(result?.content?.[0]?.text); } catch { /* Reject below without echoing data. */ }
  if (!data || result.isError || !isDeepStrictEqual(Object.keys(data).sort(), fields) ||
      result.content?.length !== 1 || result.content[0].type !== 'text' || !isDeepStrictEqual(data, text)) {
    throw new Error('Unexpected identity response from ' + name);
  }
  return data;
}

function workspaceIndex(rows) {
  if (!Array.isArray(rows)) throw new Error('Missing workspace list');
  const index = new Map();
  for (const row of rows) {
    if (!nonblank(row?.id) || index.has(row.id) || !nonblank(row.name) ||
        !nonblank(row.accessLevel) || !nonblank(row.environment) ||
        !(row.apiName === null || typeof row.apiName === 'string') ||
        !isDeepStrictEqual(Object.keys(row).sort(), ['accessLevel', 'apiName', 'environment', 'id', 'name'])) {
      throw new Error('Invalid or duplicate workspace');
    }
    index.set(row.id, row);
  }
  return index;
}

export const EDITOR_SKILL_URI = 'skill://using-supaflow/SKILL.md';

export async function checkMemberAccess(client, { editor = false, member = false, contract } = {}) {
  if (editor || member) {
    const { skills, nextCursor } = await client.rpc('skills/list', {});
    if (nextCursor != null || skills?.length !== 1 || skills[0]?.uri !== EDITOR_SKILL_URI) {
      throw Error('Missing scoped member skill');
    }
    const { contents } = await client.rpc('resources/read', { uri: EDITOR_SKILL_URI });
    const text = contents?.[0]?.text;
    if (contents?.length !== 1 || contents[0]?.uri !== EDITOR_SKILL_URI || typeof text !== 'string' ||
        (member && !/explicit confirmation/i.test(text))) throw Error('Invalid scoped member skill');
    contract ??= await readHostedContract();
    const expected = new Set(restrictedTools(contract, member, editor));
    const words = new Set(text.match(/\w+/g));
    for (const name of [...contract.tools, ...contract.authoringTools]) {
      if (words.has(name) !== expected.has(name)) throw Error('Wrong member skill capabilities for ' + name);
    }
  }
  const listed = await readIdentityResult(client, 'workspaces_list', ['workspaces']);
  const [workspace_id] = workspaceIndex(listed.workspaces).keys();
  if (!workspace_id) throw new Error('Member probe requires a workspace');
  // Inspector checks tools/list before tools/call. Its local tool_not_found
  // cannot prove that a server rejected a request. Only direct RPC can.
  if (client.clientType === 'inspector') return;
  // Random identifiers cannot target a real job or submit work even if admission regresses.
  for (const [name, args] of [
    ['jobs_get', { workspace_id, id: crypto.randomUUID() }],
    ['query_execute', { workspace_id, datasource: crypto.randomUUID(), sql: 'SELECT 1' }],
  ]) {
    try {
      await client.callTool(name, args, { quiet: true, allowError: true });
    } catch (error) {
      if (error instanceof McpRpcError && [-32601, -32602].includes(error.rpcCode)) continue;
    }
    throw new Error('Expected direct member denial for ' + name);
  }
}

export async function checkHostedIdentity(client, tools) {
  for (const name of ['auth_status', 'workspaces_list']) {
    const flags = tools.find(tool => tool.name === name)?.annotations;
    if (flags?.readOnlyHint !== true || flags.destructiveHint !== false) {
      throw new Error(name + ' must be read-only');
    }
  }
  const auth = await readIdentityResult(client, 'auth_status',
    ['authenticated', 'organization_id', 'organization_name', 'user_id', 'workspaces']);
  if (auth.authenticated !== true || !nonblank(auth.user_id) ||
      (auth.organization_id === null ? auth.organization_name !== null :
        !nonblank(auth.organization_id) || !(auth.organization_name === null || nonblank(auth.organization_name)))) {
    throw new Error('auth_status did not return a valid identity');
  }
  const visible = workspaceIndex(auth.workspaces);
  const listed = await readIdentityResult(client, 'workspaces_list', ['workspaces']);
  if (!isDeepStrictEqual(visible, workspaceIndex(listed.workspaces))) {
    throw new Error('auth_status and workspaces_list disagree');
  }
}

export function assertKeylessDefault(result, toolName) {
  assertKeylessPolicy(content(result).config, 'UUID', toolName);
}

export function assertKeylessPolicy(config, expected, toolName) {
  if (config?.keyless_object_handling !== expected) {
    throw new Error(`${toolName} did not return the expected keyless policy (${expected})`);
  }
  console.log(`PASS ${toolName} keyless_policy=${expected}`);
}

export async function editPolicyWithoutSync(client, base, pipelineId, patch) {
  const args = { ...base, pipeline_id: pipelineId, limit: 200, offset: 0 };
  const before = content(await client.callTool('jobs_list', args, { quiet: true })).jobs;
  if (!Array.isArray(before)) throw new Error('jobs_list returned no job inventory before policy edit');
  const known = new Set(before.map(job => job.id));
  await client.callTool('pipelines_edit', {
    ...base, identifier: pipelineId, config_patch: patch,
  });
  const after = content(await client.callTool('jobs_list', args, { quiet: true })).jobs;
  if (!Array.isArray(after) || after.some(job => !known.has(job.id))) {
    throw new Error('Policy edit unexpectedly enqueued a sync or returned no job inventory');
  }
  console.log('PASS policy_edit_did_not_enqueue_sync');
}

// Keep unexpected successful creates in the lifecycle's existing cleanup list.
// Tool error text is deliberately not logged: hosted validation may be redacted.
export async function expectKeylessPolicyRejection(client, toolName, args, trackPipeline) {
  const result = await client.callTool(toolName, args, { allowError: true, quiet: true });
  const pipeline = content(result).pipeline;
  if (pipeline?.id) trackPipeline(pipeline.id);
  const message = result?.content?.find(item => item.type === 'text')?.text;
  // Typed configs fail in the SDK before the handler. An error about another
  // field (such as the plan identifier) must not count as policy validation.
  const field = toolName === 'pipelines_create' ? 'config' : 'config_patch';
  const validationResponse = message === 'keyless_object_handling must be UUID or ROW_HASH' ||
    message === `Input validation error: Invalid arguments for tool ${toolName}: ${field}.keyless_object_handling: Invalid option: expected one of "UUID"|"ROW_HASH"` ||
    message === `Supaflow could not complete ${toolName}`;
  if (result?.isError !== true || result._meta?.['mcp/www_authenticate'] ||
      content(result).error?.retryable === true || !validationResponse) {
    throw new Error(`${toolName} did not reject the invalid keyless policy as a non-authentication, non-retryable tool error`);
  }
  console.log(`PASS ${toolName} invalid_keyless_policy_rejected`);
}

export async function pollJob(
  client,
  workspaceId,
  jobId,
  options,
) {
  return pollJobStatus(async () => {
    const result = await client.callTool('jobs_status', { workspace_id: workspaceId, id: jobId }, { quiet: true });
    return content(result).job?.status;
  }, options);
}

export async function pollJobStatus(readStatus, { requireSuccess = true, timeoutMs, intervalMs = 2_000 }) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = null;
  let transientRetries = 0;
  while (Date.now() < deadline) {
    let status;
    try {
      status = await readStatus();
    } catch (error) {
      if (!(error instanceof McpTransportError || error instanceof McpRetryableError)) {
        throw error;
      }
      transientRetries += 1;
      console.warn(`WARN jobs_status transient retry=${transientRetries}`);
      await sleep(Math.max(intervalMs, error.retryAfterMs || 0));
      continue;
    }
    if (status !== lastStatus) {
      console.log(`INFO jobs_status status=${status || 'unknown'}`);
      lastStatus = status;
    }
    if (TERMINAL_JOB_STATES.has(status)) {
      if (requireSuccess && !SUCCESS_JOB_STATES.has(status)) {
        throw new Error(`Job reached terminal status ${status}`);
      }
      console.log(`PASS jobs_status terminal=${status}`);
      return status;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out polling a live Supaflow job (last_status=${lastStatus || 'unknown'}, transient_retries=${transientRetries})`,
  );
}

export async function pollCatalogReset(
  client,
  workspaceId,
  jobId,
  { requireSuccess = true, timeoutMs, intervalMs = 2_000 },
) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;
  let transientRetries = 0;
  while (Date.now() < deadline) {
    let result;
    try {
      result = await client.callTool(
        'datasources_catalog_reset_status',
        { workspace_id: workspaceId, id: jobId },
        { quiet: true },
      );
    } catch (error) {
      if (!(error instanceof McpTransportError || error instanceof McpRetryableError)) {
        throw error;
      }
      transientRetries += 1;
      console.warn(`WARN datasources_catalog_reset_status transient retry=${transientRetries}`);
      await sleep(Math.max(intervalMs, error.retryAfterMs || 0));
      continue;
    }
    const reset = content(result).catalog_reset;
    const state = reset?.catalog_state;
    if (state !== lastState) {
      console.log(
        `INFO datasources_catalog_reset_status state=${state || 'unknown'} maintenance_active=${String(reset?.maintenance_active)}`,
      );
      lastState = state;
    }
    if (reset?.maintenance_active === false) {
      const safelySettled = ['completed', 'restored', 'unchanged'].includes(state);
      if (!safelySettled || (requireSuccess && state !== 'completed')) {
        throw new Error(`Catalog reset finished with unexpected state ${state || 'unknown'}`);
      }
      console.log(`${state === 'completed' ? 'PASS' : 'INFO'} datasources_catalog_reset_status terminal=${state}`);
      return;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out polling catalog-reset restoration (last_state=${lastState || 'unknown'}, transient_retries=${transientRetries})`,
  );
}

async function listJobsThroughMcp(client) {
  const workspaces = content(await client.callTool('workspaces_list', {})).workspaces || [];
  if (workspaces.length === 0) throw new Error('No accessible workspace is available');
  const preferredWorkspace = process.env.SUPAFLOW_E2E_WORKSPACE_ID?.trim();
  const workspace = workspaces.find((item) => item.id === preferredWorkspace) || workspaces[0];
  const createdAfterValue = process.env.SUPAFLOW_JOBS_CREATED_AFTER?.trim();
  const createdAfter = createdAfterValue ? Date.parse(createdAfterValue) : null;
  if (createdAfterValue && !Number.isFinite(createdAfter)) {
    throw new Error('SUPAFLOW_JOBS_CREATED_AFTER must be an ISO-8601 timestamp');
  }

  const jobs = [];
  for (let offset = 0; offset <= 10_000; offset += 200) {
    const page = content(
      await client.callTool(
        'jobs_list',
        { workspace_id: workspace.id, limit: 200, offset },
        { quiet: true },
      ),
    );
    const pageJobs = page.jobs || [];
    jobs.push(...pageJobs);
    if (jobs.length >= page.total || pageJobs.length < 200) break;
  }

  const filteredJobs = jobs.filter((job) => {
    if (createdAfter === null) return true;
    const createdAt = Date.parse(job.createdAt || '');
    return Number.isFinite(createdAt) && createdAt >= createdAfter;
  });
  console.log(
    JSON.stringify(
      {
        workspace: { id: workspace.id, name: workspace.name },
        returned: filteredJobs.length,
        jobs: filteredJobs,
      },
      null,
      2,
    ),
  );
}

export async function listInventoryById(
  client,
  workspaceId,
  toolName,
  field,
  { limit = 200 } = {},
) {
  const items = [];
  const seenIds = new Set();
  let afterId;
  let pages = 0;
  let previousId;

  for (;;) {
    const result = await client.callTool(
      toolName,
      {
        workspace_id: workspaceId,
        limit,
        sort: 'id',
        ...(afterId ? { after_id: afterId } : {}),
      },
      { quiet: true },
    );
    const payload = content(result);
    const page = Array.isArray(payload[field]) ? payload[field] : [];
    pages += 1;

    if (page.length > limit) {
      throw new Error(`${toolName} returned more than the requested ${limit} rows`);
    }
    for (const item of page) {
      const id = typeof item?.id === 'string' ? item.id : '';
      if (!id) throw new Error(`${toolName} returned an item without an id`);
      if (seenIds.has(id)) throw new Error(`${toolName} repeated id ${id}`);
      if (previousId && id <= previousId) {
        throw new Error(`${toolName} returned non-ascending id ${id} after ${previousId}`);
      }
      seenIds.add(id);
      items.push(item);
      previousId = id;
    }

    if (page.length === 0) break;
    afterId = page.at(-1).id;
  }

  return {
    items,
    pages,
    digest: crypto
      .createHash('sha256')
      .update(items.map((item) => item.id).join('\n'))
      .digest('hex'),
  };
}

async function runInventoryPagination(client) {
  const workspaces = content(await client.callTool('workspaces_list', {})).workspaces || [];
  if (workspaces.length === 0) throw new Error('No accessible workspace is available');
  const preferredWorkspace = process.env.SUPAFLOW_E2E_WORKSPACE_ID?.trim();
  const workspace = workspaces.find((item) => item.id === preferredWorkspace) || workspaces[0];

  const [datasources, pipelines] = await Promise.all([
    listInventoryById(client, workspace.id, 'datasources_list', 'datasources'),
    listInventoryById(client, workspace.id, 'pipelines_list', 'pipelines'),
  ]);
  console.log(
    `PASS inventory_id_pagination ${JSON.stringify({
      workspace_id: workspace.id,
      datasources: {
        count: datasources.items.length,
        pages: datasources.pages,
        digest: datasources.digest,
      },
      pipelines: {
        count: pipelines.items.length,
        pages: pipelines.pages,
        digest: pipelines.digest,
      },
    })}`,
  );
}

export async function runLiveParity(
  client,
  contract,
  jobTimeoutMs,
  sourceDatasourceId,
  destinationProjectId,
  requestedObjectNames,
  sourceConnectorType = 'MYSQL',
) {
  if (process.env.SUPAFLOW_LIVE_MUTATIONS !== 'true') {
    throw new Error('Set SUPAFLOW_LIVE_MUTATIONS=true to authorize isolated live resource mutations');
  }

  if (!['MYSQL', 'SALESFORCE'].includes(sourceConnectorType)) throw new Error('Unsupported E2E source connector');
  if (process.env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK !== 'I_ACCEPT_TEST_DESTINATION_WRITES') {
    throw new Error('Set SUPAFLOW_E2E_DESTINATION_WRITES_ACK=I_ACCEPT_TEST_DESTINATION_WRITES');
  }
  if (requestedObjectNames.length < 2 || requestedObjectNames.length > 5 || new Set(requestedObjectNames).size !== requestedObjectNames.length) {
    throw new Error('Select two to five distinct E2E objects');
  }

  const cleanup = { workspaceId: null, datasourceId: null, projectId: null, pipelines: [], scheduleId: null };
  const createdFixtures = {
    datasourceIds: new Set(),
    projectIds: new Set(),
    pipelineIds: new Set(),
    scheduleIds: new Set(),
  };
  const activeJobs = new Set();
  const activeCatalogResetJobs = new Set();
  try {
    const auth = content(await client.callTool('auth_status', {}));
    const workspaces = content(await client.callTool('workspaces_list', {})).workspaces || [];
    if (workspaces.length === 0) throw new Error('No accessible workspace is available');
    const preferredWorkspace = process.env.SUPAFLOW_E2E_WORKSPACE_ID?.trim();
    const workspace = preferredWorkspace ? workspaces.find((item) => item.id === preferredWorkspace) : workspaces[0];
    if (!workspace) throw new Error('The selected E2E workspace is unavailable');
    const workspaceId = workspace.id;
    cleanup.workspaceId = workspaceId;
    if (!auth.authenticated) throw new Error('auth_status did not confirm authentication');

    const base = { workspace_id: workspaceId };
    await client.callTool('connectors_list', base);
    await client.callTool('docs', { ...base, topic: 'ingestion-pipelines' });
    await client.callTool('schedules_list', base);
    await client.callTool('jobs_list', { ...base, limit: 10, offset: 0 });

    await client.callTool('pipelines_list', { ...base, limit: 200, offset: 0 });
    const projects = content(
      await client.callTool('projects_list', { ...base, limit: 200, offset: 0 }),
    ).projects || [];
    const destinationProject = projects.find((item) => item.id === destinationProjectId);
    if (!destinationProject?.destinationDatasourceId) {
      throw new Error(
        'SUPAFLOW_E2E_DESTINATION_PROJECT_ID must identify a project with a Snowflake destination',
      );
    }
    if (destinationProject.destinationConnectorName !== 'Snowflake') {
      throw new Error('The E2E destination project must use Snowflake');
    }

    const source = content(
      await client.callTool('datasources_get', {
        ...base,
        identifier: sourceDatasourceId,
      }),
    ).datasource;
    if (!source || source.connectorType !== sourceConnectorType) {
      throw new Error(
        `SUPAFLOW_E2E_SOURCE_DATASOURCE_ID must identify a ${sourceConnectorType} test fixture`,
      );
    }
    await client.callTool('datasources_init', {
      ...base,
      connector: source.connectorType,
    });
    await client.callTool('datasources_list', {
      ...base,
      connector_type: source.connectorType,
      limit: 25,
      offset: 0,
    });

    const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const pipelinePrefix = `mcp_e2e_${suffix}`;
    const datasourceName = `MCP E2E Source ${suffix}`;
    const apiName = `mcp_e2e_source_${suffix}`;
    let created;
    try {
      created = content(await client.callTool('datasources_create', {
        ...base,
        name: datasourceName,
        api_name: apiName,
        description: 'Temporary hosted MCP parity test datasource',
        copy_from_identifier: sourceDatasourceId,
      }));
    } catch (error) {
      // Save can succeed before enqueue fails. Look up this run's unique name for cleanup.
      const lookup = await client.callTool('datasources_get', { ...base, identifier: apiName }, { quiet: true, allowError: true });
      const id = content(lookup).datasource?.id;
      if (id) {
        cleanup.datasourceId = id;
        createdFixtures.datasourceIds.add(id);
      } else if (!lookup.content?.some(item => item.text === `Datasource "${apiName}" was not found in the selected workspace`)) {
        throw new Error(`Could not verify whether fixture ${apiName} was saved`, { cause: error });
      }
      throw error;
    }
    const createdDatasource = created.datasource;
    cleanup.datasourceId = createdDatasource.id;
    createdFixtures.datasourceIds.add(createdDatasource.id);
    if (!created.test_job_id) throw new Error('Saved datasource has no connection test job');
    activeJobs.add(created.test_job_id);
    if (createdDatasource.state !== 'draft') throw new Error('Source was not saved as draft');
    await pollJob(client, workspaceId, created.test_job_id, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(created.test_job_id);

    const dsArgs = { ...base, identifier: createdDatasource.id };
    let activationRefresh;
    for (let offset = 0; !activationRefresh; offset += 200) {
      const { jobs } = content(await client.callTool('jobs_list', {
        ...base, type: 'datasource_schema_refresh', limit: 200, offset,
      }));
      activationRefresh = jobs.find(job => job.referenceId === createdDatasource.id);
      if (jobs.length < 200) break;
    }
    if (!activationRefresh) throw new Error('Saved source test did not enqueue schema discovery');
    activeJobs.add(activationRefresh.id);
    await pollJob(client, workspaceId, activationRefresh.id, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(activationRefresh.id);
    const activated = content(await client.callTool('datasources_get', dsArgs)).datasource;
    if (activated.state !== 'active') throw new Error('Source did not activate after discovery');

    const testedEdit = content(await client.callTool('datasources_edit', { ...dsArgs, name: `${datasourceName} Edited` }));
    if (!testedEdit.test_job_id || testedEdit.datasource.state !== 'active') throw new Error('Active edit did not return a tested save');
    const preview = content(await client.callTool('jobs_status', { ...base, id: testedEdit.test_job_id })).job;
    if (!SUCCESS_JOB_STATES.has(preview.status)) throw new Error('Active edit was saved before its test passed');
    await client.callTool('datasources_disable', dsArgs);
    const disabledName = `${datasourceName} Disabled Edit`;
    const disabledEdit = content(await client.callTool('datasources_edit', { ...dsArgs, name: disabledName }));
    if (disabledEdit.test_job_id !== null) throw new Error('Disabled edit returned a test job');
    const disabledTest = await client.callTool('datasources_test', dsArgs, { allowError: true, quiet: true });
    if (!disabledTest.isError || !disabledTest.content?.some(item => item.type === 'text' && item.text.includes('Connection testing is unavailable for disabled or deleted datasources'))) {
      throw new Error('Expected disabled datasource test to be rejected for its state');
    }
    const saved = content(await client.callTool('datasources_get', dsArgs)).datasource;
    if (saved.name !== disabledName || saved.state !== 'inactive') throw new Error('Disabled edit was not saved in place');
    console.log('PASS saved_source_activation_and_edit_states');
    await client.callTool('datasources_enable', dsArgs);

    const testJobId = content(
      await client.callTool('datasources_test', { ...base, identifier: createdDatasource.id }),
    ).job_id;
    activeJobs.add(testJobId);
    await pollJob(client, workspaceId, testJobId, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(testJobId);

    const refreshJobId = content(
      await client.callTool('datasources_refresh', { ...base, identifier: createdDatasource.id }),
    ).job_id;
    if (!refreshJobId) throw new Error('Datasource refresh did not enqueue a job');
    activeJobs.add(refreshJobId);
    await pollJob(client, workspaceId, refreshJobId, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(refreshJobId);

    const catalog = content(
      await client.callTool('datasources_catalog', {
        ...base,
        identifier: createdDatasource.id,
        refresh: false,
        with_fields: false,
        limit: 25,
        offset: 0,
      }),
    ).objects || [];
    if (catalog.length === 0) throw new Error('Refreshed datasource catalog is empty');
    const objectNames = catalog
      .map((item) => item.fully_qualified_name)
      .filter((name) => typeof name === 'string');
    const selectedObjectNames = requestedObjectNames.filter((name) =>
      objectNames.includes(name),
    );
    if (selectedObjectNames.length !== requestedObjectNames.length) {
      throw new Error('One or more requested E2E objects were not found after datasource refresh');
    }

    const projectName = `MCP E2E Project ${suffix}`;
    const project = content(
      await client.callTool('projects_create', {
        ...base,
        name: projectName,
        api_name: `mcp_e2e_project_${suffix}`,
        destination: destinationProject.destinationDatasourceId,
        type: 'pipeline',
      }),
    ).project;
    cleanup.projectId = project.id;
    createdFixtures.projectIds.add(project.id);

    const initialized = await client.callTool('pipelines_init', {
      ...base,
      source: createdDatasource.id,
      project: project.id,
    });
    assertKeylessDefault(initialized, 'pipelines_init');
    const plan = content(
      await client.callTool('pipelines_prepare_create', {
        ...base,
        source: createdDatasource.id,
        project: project.id,
        object_preview_limit: 25,
      }),
    );
    assertKeylessDefault({ structuredContent: plan }, 'pipelines_prepare_create');
    const trackPipeline = (id) => {
      if (!createdFixtures.pipelineIds.has(id)) cleanup.pipelines.push(id);
      createdFixtures.pipelineIds.add(id);
    };
    const plannedPipeline = content(
      await client.callTool('pipelines_create_from_plan', {
        ...base,
        plan_id: plan.plan_id,
        name: `MCP E2E Planned Pipeline ${suffix}`,
        description: 'Temporary hosted MCP planned-create test',
        confirmed: true,
        config_patch: {
          pipeline_prefix: pipelinePrefix,
          is_custom_prefix: true,
          keyless_object_handling: 'ROW_HASH',
        },
        object_selection: { mode: 'subset', include: selectedObjectNames },
      }),
    ).pipeline;
    trackPipeline(plannedPipeline.id);
    assertKeylessPolicy(plannedPipeline.config, 'ROW_HASH', 'pipelines_create_from_plan');

    // Exercise rejection through both public creation paths, not just the handler.
    // These use the same valid source/project/object scope as successful creates.
    for (const invalid of ['HASH_AND_MERGE', 'uuid', '', true, 1]) {
      await expectKeylessPolicyRejection(client, 'pipelines_create_from_plan', {
        ...base, plan_id: plan.plan_id, name: `MCP E2E Invalid Planned ${suffix}`,
        confirmed: true, config_patch: { keyless_object_handling: invalid },
        object_selection: { mode: 'subset', include: selectedObjectNames },
      }, trackPipeline);
      await expectKeylessPolicyRejection(client, 'pipelines_create', {
        ...base, name: `MCP E2E Invalid Direct ${suffix}`,
        source: createdDatasource.id, project: project.id,
        config: { keyless_object_handling: invalid },
        objects: [{ fully_qualified_name: selectedObjectNames[0], selected: true, fields: null }],
      }, trackPipeline);
    }

    const pipeline = content(
      await client.callTool('pipelines_create', {
        ...base,
        name: `MCP E2E Smoke Pipeline ${suffix}`,
        source: createdDatasource.id,
        project: project.id,
        description: 'Temporary hosted MCP live smoke pipeline',
        config: {
          pipeline_prefix: pipelinePrefix,
          is_custom_prefix: true,
        },
        objects: [
          {
            fully_qualified_name: selectedObjectNames[0],
            selected: true,
            fields: null,
          },
        ],
      }),
    ).pipeline;
    trackPipeline(pipeline.id);
    assertKeylessPolicy(pipeline.config, 'UUID', 'pipelines_create');
    await client.callTool('pipelines_get', { ...base, identifier: pipeline.id });
    await client.callTool('pipelines_schema_list', {
      ...base,
      identifier: pipeline.id,
      all: true,
      with_fields: false,
      limit: 25,
      offset: 0,
    });
    await client.callTool('pipelines_schema_add', {
      ...base,
      identifier: pipeline.id,
      object: selectedObjectNames[1],
    });
    await client.callTool('pipelines_schema_select', {
      ...base,
      identifier: pipeline.id,
      objects: selectedObjectNames.map((name) => ({
        fully_qualified_name: name,
        selected: true,
        fields: null,
      })),
    });

    const catalogResetJobId = content(
      await client.callTool('datasources_reset_catalog', {
        ...base,
        identifier: createdDatasource.id,
        confirmed: true,
      }),
    ).job_id;
    if (!catalogResetJobId) throw new Error('Datasource catalog reset did not enqueue a job');
    activeJobs.add(catalogResetJobId);
    activeCatalogResetJobs.add(catalogResetJobId);
    await pollCatalogReset(client, workspaceId, catalogResetJobId, {
      timeoutMs: jobTimeoutMs,
    });
    activeJobs.delete(catalogResetJobId);
    activeCatalogResetJobs.delete(catalogResetJobId);

    const resetCatalog = content(
      await client.callTool(
        'datasources_catalog',
        {
          ...base,
          identifier: createdDatasource.id,
          refresh: false,
          with_fields: false,
          limit: 25,
          offset: 0,
        },
        { quiet: true },
      ),
    ).objects || [];
    const resetCatalogNames = new Set(
      resetCatalog.map((item) => item.fully_qualified_name).filter(Boolean),
    );
    if (!selectedObjectNames.every((name) => resetCatalogNames.has(name))) {
      throw new Error('Catalog reset did not rediscover every selected E2E object');
    }

    const resetSelections = content(
      await client.callTool(
        'pipelines_schema_list',
        {
          ...base,
          identifier: pipeline.id,
          all: true,
          with_fields: false,
          limit: 25,
          offset: 0,
        },
        { quiet: true },
      ),
    ).objects || [];
    const selectedAfterReset = new Set(
      resetSelections
        .filter((item) => item.selected === true)
        .map((item) => item.fully_qualified_name),
    );
    if (!selectedObjectNames.every((name) => selectedAfterReset.has(name))) {
      throw new Error('Catalog reset did not preserve every selected pipeline object');
    }
    console.log('PASS catalog_reset_preserved_pipeline_selections');

    await client.callTool('pipelines_disable', { ...base, identifier: pipeline.id });
    await client.callTool('pipelines_enable', { ...base, identifier: pipeline.id });

    for (const invalid of ['HASH_AND_MERGE', 'uuid', '', true, 1]) {
      await expectKeylessPolicyRejection(client, 'pipelines_edit', {
        ...base, identifier: pipeline.id, config_patch: { keyless_object_handling: invalid },
      }, trackPipeline);
    }
    await editPolicyWithoutSync(client, base, pipeline.id, {
      keyless_object_handling: 'ROW_HASH',
    });
    // Omission must remain a valid unrelated edit while ROW_HASH is selected.
    // The hosted read API does not expose configs; persistence is unit-tested in the app.
    await editPolicyWithoutSync(client, base, pipeline.id, {
      trigger_auto_re_sync_on_new_column: false,
    });

    const smokeJobId = content(
      await client.callTool('pipelines_sync', {
        ...base,
        identifier: pipeline.id,
        full_resync: false,
        reset_target: false,
      }),
    ).job_id;
    activeJobs.add(smokeJobId);
    await pollJob(client, workspaceId, smokeJobId, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(smokeJobId);
    await client.callTool('jobs_get', { ...base, id: smokeJobId });
    await client.callTool('jobs_logs', { ...base, id: smokeJobId });

    await client.callTool('pipelines_edit', {
      ...base,
      identifier: pipeline.id,
      name: `MCP E2E Smoke Pipeline Edited ${suffix}`,
      description: 'Temporary hosted MCP live smoke pipeline (edited after first run)',
    });
    await editPolicyWithoutSync(client, base, pipeline.id, {
      keyless_object_handling: 'UUID',
    });

    // A settings save must not enqueue a sync. Only this explicit normal run does.
    // Reset-token consumption needs separate database evidence; job success alone
    // cannot establish it through the current hosted MCP response contract.
    const policyJobId = content(await client.callTool('pipelines_sync', {
      ...base, identifier: pipeline.id, full_resync: false, reset_target: false,
    })).job_id;
    activeJobs.add(policyJobId);
    await pollJob(client, workspaceId, policyJobId, { timeoutMs: jobTimeoutMs });
    activeJobs.delete(policyJobId);
    await client.callTool('jobs_get', { ...base, id: policyJobId });
    await editPolicyWithoutSync(client, base, pipeline.id, {
      keyless_object_handling: null,
    });

    let cancelJobId = null;
    for (let attempt = 0; attempt < 3 && !cancelJobId; attempt += 1) {
      const candidate = content(
        await client.callTool(
          'pipelines_sync',
          {
            ...base,
            identifier: pipeline.id,
            full_resync: false,
            reset_target: false,
          },
          { quiet: true },
        ),
      ).job_id;
      activeJobs.add(candidate);
      const cancelled = await client.callTool(
        'jobs_cancel',
        { ...base, id: candidate },
        { allowError: true, quiet: true },
      );
      if (!cancelled?.isError) {
        cancelJobId = candidate;
        console.log('PASS jobs_cancel');
      } else {
        activeJobs.delete(candidate);
      }
    }
    if (!cancelJobId) throw new Error('Could not obtain a cancellable live job');
    await pollJob(client, workspaceId, cancelJobId, {
      requireSuccess: false,
      timeoutMs: jobTimeoutMs,
    });
    activeJobs.delete(cancelJobId);

    const schedule = content(
      await client.callTool('schedules_create', {
        ...base,
        name: `MCP E2E Schedule ${suffix}`,
        cron: '0 0 1 1 *',
        pipeline: pipeline.id,
        timezone: 'UTC',
        description: 'Temporary hosted MCP schedule test',
      }),
    ).schedule;
    cleanup.scheduleId = schedule.id;
    createdFixtures.scheduleIds.add(schedule.id);
    await client.callTool('schedules_edit', {
      ...base,
      identifier: schedule.id,
      cron: '5 0 1 1 *',
      description: 'Temporary hosted MCP schedule test (edited)',
    });
    await client.callTool('schedules_disable', { ...base, identifier: schedule.id });
    await client.callTool('schedules_enable', { ...base, identifier: schedule.id });
    const jobsBeforeScheduleRun = content(
      await client.callTool(
        'jobs_list',
        { ...base, pipeline_id: pipeline.id, limit: 25, offset: 0 },
        { quiet: true },
      ),
    ).jobs || [];
    const knownJobIds = new Set(jobsBeforeScheduleRun.map((job) => job.id));
    await client.callTool('schedules_run', { ...base, identifier: schedule.id });
    let scheduleJob = null;
    for (let attempt = 0; attempt < 10 && !scheduleJob; attempt += 1) {
      await sleep(500);
      const jobs = content(
        await client.callTool(
          'jobs_list',
          { ...base, pipeline_id: pipeline.id, limit: 25, offset: 0 },
          { quiet: true },
        ),
      ).jobs || [];
      scheduleJob = jobs.find((job) => !knownJobIds.has(job.id)) || null;
    }
    if (!scheduleJob) throw new Error('Schedule run did not create a pipeline job');
    activeJobs.add(scheduleJob.id);
    await pollJob(client, workspaceId, scheduleJob.id, {
      requireSuccess: false,
      timeoutMs: jobTimeoutMs,
    });
    activeJobs.delete(scheduleJob.id);
    await client.callTool('schedules_history', {
      ...base,
      identifier: schedule.id,
      limit: 10,
    });
    await client.callTool('schedules_delete', { ...base, identifier: schedule.id });
    cleanup.scheduleId = null;

    await client.callTool('pipelines_delete', { ...base, identifier: pipeline.id });
    cleanup.pipelines = cleanup.pipelines.filter((id) => id !== pipeline.id);
    await client.callTool('pipelines_delete', {
      ...base,
      identifier: plannedPipeline.id,
    });
    cleanup.pipelines = cleanup.pipelines.filter((id) => id !== plannedPipeline.id);
    await client.callTool('projects_delete', { ...base, identifier: project.id });
    cleanup.projectId = null;
    const finalRefreshJobId = content(
      await client.callTool('datasources_refresh', {
        ...base,
        identifier: createdDatasource.id,
      }),
    ).job_id;
    if (!finalRefreshJobId) throw new Error('Final datasource refresh did not enqueue a job');
    activeJobs.add(finalRefreshJobId);
    await pollJob(client, workspaceId, finalRefreshJobId, {
      timeoutMs: jobTimeoutMs,
    });
    activeJobs.delete(finalRefreshJobId);
    await client.callTool('datasources_catalog', {
      ...base,
      identifier: createdDatasource.id,
      refresh: false,
      with_fields: false,
      limit: 25,
      offset: 0,
    });
    await client.callTool('datasources_delete', {
      ...base,
      identifier: createdDatasource.id,
    });
    cleanup.datasourceId = null;

    const missing = contract.tools.filter((name) => !client.invoked.has(name));
    if (missing.length > 0) {
      throw new Error(`Live parity suite did not invoke: ${missing.join(', ')}`);
    }
    console.log(`PASS hosted_mcp_live_parity tools=${contract.tools.length}`);
  } finally {
    if (cleanup.workspaceId) {
      const base = { workspace_id: cleanup.workspaceId };
      const cleanupFailures = [];
      const cleanupTool = async (name, args, { required = true } = {}) => {
        try {
          const result = await client.callTool(name, args, {
            quiet: true,
            allowError: true,
          });
          if (result?.isError) {
            const message = result.content?.find((item) => item.type === 'text')?.text;
            throw new Error(message || 'tool returned isError=true');
          }
        } catch (error) {
          console.error(`WARN cleanup failed for ${name}`);
          if (required) {
            cleanupFailures.push(
              `${name}: ${error instanceof Error ? error.message : 'unknown error'}`,
            );
          }
        }
      };
      for (const jobId of activeJobs) {
        await cleanupTool('jobs_cancel', { ...base, id: jobId }, { required: false });
      }
      for (const jobId of activeCatalogResetJobs) {
        try {
          await pollCatalogReset(client, cleanup.workspaceId, jobId, {
            requireSuccess: false,
            timeoutMs: jobTimeoutMs,
          });
        } catch {
          console.error('WARN cleanup could not verify catalog-reset restoration');
          cleanupFailures.push('catalog reset restoration could not be verified');
        }
      }
      if (cleanup.scheduleId) {
        await cleanupTool('schedules_delete', {
          ...base,
          identifier: cleanup.scheduleId,
        });
      }
      for (const pipelineId of [...cleanup.pipelines].reverse()) {
        await cleanupTool('pipelines_delete', { ...base, identifier: pipelineId });
      }
      if (cleanup.projectId) {
        await cleanupTool('projects_delete', {
          ...base,
          identifier: cleanup.projectId,
        });
      }
      if (cleanup.datasourceId) {
        await cleanupTool('datasources_delete', {
          ...base,
          identifier: cleanup.datasourceId,
        });
      }

      const listAll = async (toolName, field) => {
        const items = [];
        let offset = 0;
        for (;;) {
          const result = await client.callTool(
            toolName,
            { ...base, limit: 200, offset },
            { quiet: true },
          );
          const payload = content(result);
          const page = Array.isArray(payload[field]) ? payload[field] : [];
          items.push(...page);
          const total = Number(payload.total);
          offset += page.length;
          if (page.length < 200 || (Number.isFinite(total) && offset >= total)) {
            return items;
          }
        }
      };
      try {
        const [datasources, projects, pipelines, schedules] = await Promise.all([
          listAll('datasources_list', 'datasources'),
          listAll('projects_list', 'projects'),
          listAll('pipelines_list', 'pipelines'),
          listAll('schedules_list', 'schedules'),
        ]);
        const remaining = [
          ...datasources
            .filter((item) => createdFixtures.datasourceIds.has(item.id))
            .map((item) => `datasource:${item.id}`),
          ...projects
            .filter((item) => createdFixtures.projectIds.has(item.id))
            .map((item) => `project:${item.id}`),
          ...pipelines
            .filter(
              (item) =>
                createdFixtures.pipelineIds.has(item.id) && item.state !== 'deleted',
            )
            .map((item) => `pipeline:${item.id}`),
          ...schedules
            .filter((item) => createdFixtures.scheduleIds.has(item.id))
            .map((item) => `schedule:${item.id}`),
        ];
        if (remaining.length > 0) {
          cleanupFailures.push(`fixtures remain active: ${remaining.join(', ')}`);
        }
      } catch (error) {
        cleanupFailures.push(
          `fixture absence verification failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }

      if (cleanupFailures.length > 0) {
        throw new Error(`Live fixture cleanup failed: ${cleanupFailures.join('; ')}`);
      }
      console.log('PASS live_fixture_cleanup');
    }
  }
}

export async function runHosted(authoring) {
  const clientId = requiredEnvironment('SUPAFLOW_OAUTH_CLIENT_ID');
  const testClient = process.env.SUPAFLOW_MCP_TEST_CLIENT || 'direct';
  if (!['direct', 'inspector'].includes(testClient)) throw new Error('SUPAFLOW_MCP_TEST_CLIENT must be direct or inspector');
  const listJobsOnly = process.env.SUPAFLOW_LIST_JOBS_ONLY === 'true';
  const listInventoryOnly = process.env.SUPAFLOW_LIST_INVENTORY_ONLY === 'true';
  const editor = process.env.SUPAFLOW_AUTHORING_MEMBER === 'true';
  const member = process.env.SUPAFLOW_METRICS_MEMBER === 'true';
  const oauthOnly = process.env.SUPAFLOW_OAUTH_ONLY === 'true';
  const identityOnly = process.env.SUPAFLOW_IDENTITY_ONLY === 'true';
  if (authoring && (listJobsOnly || listInventoryOnly || member || editor || oauthOnly || identityOnly || process.env.SUPAFLOW_DBT_SDLC === 'true')) {
    throw new Error('Clear other hosted lifecycle modes before testing model authoring');
  }
  if (identityOnly && (oauthOnly || !process.env.SUPAFLOW_MCP_URL?.trim())) {
    throw new Error('Identity verification needs an explicit MCP URL and SUPAFLOW_OAUTH_ONLY unset');
  }
  const mcpUrl = process.env.SUPAFLOW_MCP_URL?.trim() || DEFAULT_MCP_URL;
  const timeoutMs = Number(process.env.SUPAFLOW_OAUTH_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  const jobTimeoutMs = Number(
    process.env.SUPAFLOW_JOB_TIMEOUT_MS || DEFAULT_JOB_TIMEOUT_MS,
  );
  let client;
  if (testClient === 'inspector') {
    const { createInspectorClient } = await import('./hosted-mcp-inspector-client.mjs');
    client = createInspectorClient(mcpUrl, { clientId });
  } else {
    const redirectUri = requiredEnvironment('SUPAFLOW_OAUTH_REDIRECT_URI');
    const oauthSession = await authorize({ clientId, redirectUri, mcpUrl, timeoutMs });
    await oauthSession.refresh();
    client = createMcpClient(mcpUrl, oauthSession, authoring ? { requestTimeoutMs: 90000 } : undefined);
  }

  const contract = await readHostedContract();
  let lifecycleCompleted = false;
  let expectedTools = member ? contract.memberTools : contract.tools;
  try {
    const toolList = await client.rpc('tools/list', {});
    if ((member || editor) && toolList.nextCursor != null) throw new Error('Incomplete member tools/list');
    const fixture = process.env.SUPAFLOW_DESTRUCTIVE_TOOLS_CONTRACT ||
      (identityOnly && new URL('../../supaflow-cli/tests/fixtures/hosted-destructive-tools.json', import.meta.url));
    checkCatalog(toolList.tools, contract, testClient,
      fixture ? JSON.parse(await readFile(fixture, 'utf8')) : undefined, member, editor);
    expectedTools = toolList.tools.map(t => t.name);
    console.log(`PASS tools/list count=${toolList.tools.length}`);
    if (member || editor) {
      await checkMemberAccess(client, { editor, member, contract });
      lifecycleCompleted = true;
      expectedTools = ['workspaces_list'];
      console.log('PASS restricted catalog and workspaces_list');
      console.log(editor ? 'PASS scoped editor skill' : 'PASS scoped metrics-only member skill');
      if (testClient === 'direct') console.log('PASS direct server denials for jobs_get and query_execute');
      else console.log('SKIP direct server denials (Inspector rejects unlisted tools locally)');
      return;
    }
    if (identityOnly) {
      await checkHostedIdentity(client, toolList.tools);
      console.log('PASS auth_status and workspaces_list verified (read-only)');
    }
    if (testClient === 'inspector') {
      const result = await client.verifySkills(expectedTools);
      console.log(`PASS hosted skills/list and skills/get verified skills=${result.skills} resources=${result.resources} tools_covered=${result.tools_covered}`);
    }
    if (authoring) {
      const { hostedCall, lakeLifecycleCalls, metricCalls, runModelAuthoring } = await import('./model-authoring.mjs');
      const required = [...contract.authoringTools, ...metricCalls];
      if (required.some(name => !expectedTools.includes(name))) throw new Error('Full model authoring access required');
      const { workspaces } = content(await client.callTool('workspaces_list', {}));
      if (!workspaces.some(w => w.id === authoring.workspace)) throw Error('Fixture workspace unavailable');
      expectedTools = lakeLifecycleCalls(contract);
      await runModelAuthoring(hostedCall(client, authoring.workspace), authoring);
      lifecycleCompleted = true;
      return;
    }
    if (identityOnly) return;
    if (oauthOnly) {
      console.log('PASS oauth_only_no_resource_mutations');
      return;
    }
    if (listJobsOnly) {
      await listJobsThroughMcp(client);
      return;
    }
    if (listInventoryOnly) {
      await runInventoryPagination(client);
      return;
    }

    if (process.env.SUPAFLOW_DBT_SDLC === 'true') {
      if (
        process.env.SUPAFLOW_LIVE_MUTATIONS !== 'true' ||
        process.env.SUPAFLOW_E2E_DESTINATION_WRITES_ACK !==
          'I_ACCEPT_TEST_DESTINATION_WRITES'
      )
        throw new Error(
          'dbt SQL Server acceptance requires explicit fixture and destination write opt-ins',
        );
      const { runDbtSdlc, fixtureRef, commands } = await import('./dbt-sdlc.mjs');
      const workspace_id = requiredEnvironment('SUPAFLOW_E2E_WORKSPACE_ID');
      const namespace = requiredEnvironment('SUPAFLOW_DBT_NAMESPACE');
      if (!/^[a-z][a-z0-9_]{1,90}$/.test(namespace))
        throw new Error('Invalid fixture namespace');
      expectedTools = [
        'dbt_projects_import',
        'dbt_projects_list',
        'dbt_projects_get',
        'dbt_files_get',
        'jobs_logs',
        'dbt_catalog',
        'jobs_status',
        'dbt_files_list',
        ...commands.filter(cmd => cmd !== 'show').map(cmd => 'dbt_' + cmd),
        'dbt_preview',
        'dbt_run_results',
        'dbt_runs_list',
        'dbt_docs_get',
        'dbt_lineage',
      ];
      if (process.env.SUPAFLOW_DBT_RESUME_PROJECT_ID) {
        // The replay verifies the original import receipt and never submits a second import.
        expectedTools = expectedTools.filter(name =>
          !['dbt_projects_import', ...commands.map(cmd => 'dbt_' + cmd), 'dbt_preview'].includes(name)
        );
        console.log('Checking existing fixture import and command jobs');
      }
      if (process.env.SUPAFLOW_DBT_GIT_BRANCH) {
        expectedTools.push('dbt_git_status', 'dbt_git_branch', 'dbt_git_switch',
          'dbt_git_discard', 'dbt_git_diff', 'dbt_files_save', 'dbt_docs_save');
        for (const tool of ['dbt_compile', 'dbt_run', 'dbt_test', 'dbt_docs_generate', 'dbt_preview']) {
          if (!expectedTools.includes(tool)) expectedTools.push(tool);
        }
        if (process.env.SUPAFLOW_DBT_GIT_ACCOUNT_ID) expectedTools.push('dbt_git_commit','dbt_git_push','dbt_git_pull');
      }
      await runDbtSdlc(
        async (name, args) =>
          content(
            await client.callTool(
              name,
              { ...args, workspace_id },
              { quiet: true },
            ),
          ),
        {
          name: namespace,
          api_name: namespace,
          warehouse_datasource_id: requiredEnvironment(
            'SUPAFLOW_DBT_WAREHOUSE_ID',
          ),
          remote_url: 'https://github.com/pungaa/jaffle_shop_sqlserver',
          default_ref: fixtureRef,
          target_namespace: namespace,
        },
        (phase, command, ...details) => {
          if (phase.startsWith('authoring ')) {
            console.log(phase, command, ...details);
            return;
          }
          if (phase === 'queued') {
            const tool = command === 'show' ? 'dbt_preview' : 'dbt_' + command;
            if (!expectedTools.includes(tool)) expectedTools.push(tool);
          }
          console.log(phase === 'passed' ? 'PASS dbt ' + command : 'dbt ' + phase);
        },
      );
      lifecycleCompleted = true;
      return;
    }
    const sourceDatasourceId = requiredEnvironment('SUPAFLOW_E2E_SOURCE_DATASOURCE_ID');
    const destinationProjectId = requiredEnvironment(
      'SUPAFLOW_E2E_DESTINATION_PROJECT_ID',
    );
    const requestedObjectNames = requiredEnvironment('SUPAFLOW_E2E_OBJECTS')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    // Pipeline fixtures cannot exercise dbt jobs. The dedicated dbt suite checks them.
    expectedTools=contract.tools.filter(name=>!name.startsWith('dbt_'));
    await runLiveParity(
      client,
      {...contract,tools:expectedTools},
      jobTimeoutMs,
      sourceDatasourceId,
      destinationProjectId,
      requestedObjectNames,
      process.env.SUPAFLOW_E2E_SOURCE_CONNECTOR_TYPE || 'MYSQL',
    );
    lifecycleCompleted = true;
  } finally {
    if (client.writeReport) {
      const report = await client.writeReport(process.env.SUPAFLOW_MCP_TEST_REPORT || 'artifacts/hosted-mcp/inspector-report.json', expectedTools, lifecycleCompleted);
      if (lifecycleCompleted && (authoring || process.env.SUPAFLOW_DBT_SDLC === 'true') && report.missing_tools.length) {
        throw new Error('Missing Inspector lifecycle calls: ' + report.missing_tools.join(', '));
      }
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runHosted().catch((error) => {
    console.error(`FAIL ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  });
}
