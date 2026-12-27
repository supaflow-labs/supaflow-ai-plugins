# Test hosted MCP in DEV

Run these commands from the root of `supaflow-ai-plugins` with the local
`supaflow-app` server running against DEV. The direct runner uses Clerk's
**Supaflow MCP Local E2E** public PKCE application.

| Setting | DEV value |
| --- | --- |
| Public OAuth client ID | `oFisUq6D6gnEckzU` |
| Registered redirect URI | `http://127.0.0.1:8765/callback` |
| Protected MCP resource | `http://localhost:3000/mcp` |

The DEV app configuration lists this public ID in `MCP_OAUTH_ALLOWED_CLIENT_IDS`
and `CLERK_OAUTH_ALLOWED_CLIENT_IDS` and maps it to `CLERK_CLAUDE_OAUTH_CLIENT_ID`.
If authorization is denied, check the selected DEV account and organization's
API access for that client. The harness needs no client secret.

### MCP Inspector

Use the public **Supaflow MCP Inspector DEV** registration from the DEV Clerk
instance. Its public client ID is `7SeargGkM7C7G5Vv`. The registered redirect is
`http://127.0.0.1:6276/oauth/callback`. The local Inspector CLI can reach
`http://localhost:3000/mcp` directly.

Set `CLERK_MCP_INSPECTOR_OAUTH_CLIENT_ID` to this ID in the local DEV app.
With allowlist-based admission, include the same ID in the effective allowlist.
Enable **MCP Inspector** in the selected DEV organization's **Settings → API Access**.
Use the [Inspector authentication steps](../hosted-mcp-testing.md#inspector-setup-and-authentication)
with the DEV client ID and endpoint. Keep Inspector storage separate from production.

```sh
SUPAFLOW_MCP_TEST_CLIENT=inspector \
SUPAFLOW_OAUTH_CLIENT_ID=7SeargGkM7C7G5Vv \
SUPAFLOW_MCP_URL=http://localhost:3000/mcp \
SUPAFLOW_OAUTH_ONLY=true \
node scripts/test-hosted-mcp-oauth.mjs
```

## Select the provider under test

Before connecting, compare the registered DEV Clerk client ID, callback, scopes
and organization access with the client you are actually testing. The callback
belongs to the OAuth client. The protected resource is the server's `/mcp` URL.
Use the existing registration when it matches. Check with the owner before
changing a registration or restarting a shared app.

Check `GET /.well-known/oauth-protected-resource/mcp` on localhost first.
Expect HTTP 200 with the intended resource and DEV authorization server,
then HTTP 401 with a challenge on an unauthenticated MCP initialize request.
Repeat on the configured HTTPS host for a remote client. If only HTTPS fails
with 404, check for a stale URL, offline tunnel (`ERR_NGROK_3200`) or path
restriction before debugging OAuth. A working stdio server does not exercise
HTTP or Clerk. Compare the client's visible tools with an authenticated
`tools/list` for equivalent grants. A client can retain an older inventory.

In the DEV organization, open **Settings → API Access** and verify the intended
OAuth application is enabled. The local E2E registration exercises the
**Claude** policy. OAuth consent can succeed even when organization policy
rejects the first `tools/list` request with HTTP 403.

For **ChatGPT**, start the connection in ChatGPT against a reachable HTTPS DEV
endpoint. The direct runner's loopback callback verifies the Claude-bound
client. A ChatGPT test uses ChatGPT's own callback and client binding.

### Reach a local DEV build from ChatGPT

For an authorized live run, follow the [restricted ngrok setup](../../vendors/snowflake/cortex-code/DEV-TESTING.md)
for the tunnel command and its route allowlist. Forward to port 3000 with request
inspection and logging disabled. For an isolated DEV app, forward only to its
loopback port and scope the overrides below to that process. Keep the DEV Clerk
issuer. Use the same hostname for Next.js and the tunnel upstream. For example,
pair `next dev --webpack -H localhost -p 3002` with `http://localhost:3002`.
If discovery times out with a proxy error, check that the app is listening on
the address that localhost resolves to before opening the tunnel.
Set `MCP_OAUTH_RESOURCE` to the public tunnel URL plus
`/mcp` and use that same URL for the ChatGPT connection. Verify the discovery
document names that resource, unauthenticated MCP returns 401, and an unrelated
route returns 404.

In ChatGPT, open **Plugins → Add → Add custom MCP server**, or open the existing
private DEV plugin. Select OAuth and open **Advanced OAuth settings**. When DEV
discovery offers **User-Defined OAuth Client**, use the **Supaflow ChatGPT DEV
MCP** public Clerk registration (`B77iz7VyNIa1RGOe`) and token endpoint auth
method `none`. Copy the exact callback shown by ChatGPT into the Clerk
registration. The private plugin setup uses
`https://chatgpt.com/connector_platform_oauth_redirect`.

Configure the registration for `openid`, `email`, `profile`, `offline_access`,
`user:org:read`, `supaflow:read`, and `supaflow:write`. Save the change in
Clerk. Use the latter four as base scopes in ChatGPT for the read/write test.
Clerk returns `invalid_scope` before consent if the registration omits a scope
ChatGPT requests, including `openid`.

For the duration of the test, bind the public client ID to
`CLERK_CHATGPT_OAUTH_CLIENT_ID` in the local DEV app and add it to the configured
OAuth client admission lists. Preserve their other entries. If the usual ChatGPT
binding is a client metadata URL, record it for restoration. Authorize the
private plugin for the selected DEV organization, then run the fixture checks
below from a chat with that plugin selected. When finished, stop the tunnel and
restore the previous resource, ChatGPT binding, and admission lists.

## Verify OAuth and tool discovery

```sh
SUPAFLOW_MCP_TEST_CLIENT=direct \
SUPAFLOW_OAUTH_CLIENT_ID=oFisUq6D6gnEckzU \
SUPAFLOW_OAUTH_REDIRECT_URI=http://127.0.0.1:8765/callback \
SUPAFLOW_MCP_URL=http://localhost:3000/mcp \
SUPAFLOW_OAUTH_ONLY=true \
node scripts/test-hosted-mcp-oauth.mjs
```

Open the printed authorization URL in the in-app browser while the command is
running. Check the DEV account and organization before approving. Leave port
8765 available for the callback. The runner checks the resource-bound token,
refreshes it, and requests the hosted tool catalog. Look for
`PASS tools/list` and `PASS oauth_only_no_resource_mutations`.

## Verify disabled datasource edits

For an authorized datasource test, use a disposable DEV datasource. Disable it,
then call `datasources_edit` with its ID and a new name. Verify the returned
`test_job_id` is null. Read the datasource back and check that the name changed
and the state is still `inactive`. Call `datasources_test` on the same ID and
verify that the tool rejects the request. Check the job history for the edit
interval and delete the fixture after verification.

For the full lifecycle suite, follow the [fixture and cleanup instructions](../hosted-mcp-testing.md).
Keep tokens, authorization URLs, and fixture credentials out of reports.

## Verify recovery after a fixture outage

When a disposable source fixture is already offline, create a datasource with
`copy_from_identifier` and keep the returned datasource ID. Wait for its
`test_job_id` to fail and read back the `failed` state. Once the fixture is
available again, call `datasources_test` on that ID. Wait for the returned
job, then find its automatic `datasource_schema_refresh` in `jobs_list` by
matching `referenceId` to the same datasource. A source can still be
`provisioning` after the connection test passes. Wait for the refresh to
succeed, read back the same ID as `active`, and delete the disposable copy.
