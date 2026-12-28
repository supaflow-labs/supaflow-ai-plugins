# Test hosted MCP in DEV

Run these commands from the root of `supaflow-ai-plugins`. Use the existing
`supaflow-app` DEV server on port 3000 for both Inspector and ChatGPT. Inspector
connects directly. ChatGPT reaches that same process through a restricted
HTTPS tunnel. Check which checkout is serving port 3000 before testing a change.
Routine verification needs no second app, restart or Clerk changes.

| What to test | Start here | Tunnel |
| --- | --- | --- |
| Local CLI and its MCP server | [CLI checkout and stdio](#local-cli-and-stdio-mcp) | No |
| Hosted MCP implemented in the local app | [Inspector over HTTP](#mcp-inspector) | No |
| Private ChatGPT DEV connector | [ChatGPT over HTTPS](#reach-a-local-dev-build-from-chatgpt) | Yes |

## Local CLI and stdio MCP

Use the current CLI checkout. The focused tests build it first. Run the
following from `supaflow-ai-plugins` with the intended DEV profile selected.

```sh
npm --prefix ../supaflow-cli test -- tests/mcp-stdio.test.ts tests/mcp-tools.test.ts tests/mcp-skills.test.ts
export SUPAFLOW_CLI_BIN="$PWD/../supaflow-cli/bin/supaflow.mjs"
SUPAFLOW_APP_URL=http://localhost:3000 "$SUPAFLOW_CLI_BIN" auth status --verify
```

Check the app URL, organization and workspace before proceeding. A local
login uses the CLI profile. Hosted Inspector uses its own OAuth session.
On a 401, check the selected profile and app URL before logging in again.

For a read-only stdio check, use [Inspector](../hosted-mcp-testing.md#inspector-setup-and-authentication)
to launch the built CLI. Pass the DEV URL to the child process explicitly.

```sh
"${SUPAFLOW_INSPECTOR_BIN:-mcp-inspector}" --cli --transport stdio \
  -e SUPAFLOW_APP_URL=http://localhost:3000 \
  --method tools/call --tool-name auth_status --tool-args-json '{"verify":true}' \
  "$SUPAFLOW_CLI_BIN" mcp
```

Confirm the result matches the CLI identity. Keep raw results private.
For the [semantic model lifecycle](../hosted-mcp-testing.md#semantic-model-authoring-on-dev),
use a separate disposable model per transport and obtain approval for
writes and jobs first.

## Local clients for hosted HTTP

### Direct OAuth runner

The direct runner uses Clerk's **Supaflow MCP Local E2E** public PKCE application.

| Setting | DEV value |
| --- | --- |
| Public OAuth client ID | `oFisUq6D6gnEckzU` |
| Registered redirect URI | `http://127.0.0.1:8765/callback` |
| Protected MCP resource | `http://localhost:3000/mcp` |

Verify the local app maps this public ID to `CLERK_CLAUDE_OAUTH_CLIENT_ID`.
If authorization is denied, check the selected DEV account and organization's
API access for that client. The harness needs no client secret.

### MCP Inspector

Use the public **Supaflow MCP Inspector DEV** registration from the DEV Clerk
instance. Its public client ID is `7SeargGkM7C7G5Vv`. The registered redirect is
`http://127.0.0.1:6276/oauth/callback`. The local Inspector CLI can reach
`http://localhost:3000/mcp` directly.

Verify `CLERK_MCP_INSPECTOR_OAUTH_CLIENT_ID` matches this ID in the local DEV app
and **MCP Inspector** is enabled for the selected organization.
Use the [Inspector authentication steps](../hosted-mcp-testing.md#inspector-setup-and-authentication)
with the DEV client ID and endpoint. Use the same DEV-only storage directory
for login and verification. Activate a Python virtual environment with PyYAML
and use a shell with no other test modes or write opt-ins set.

In the shared workspace, the platform Python environment includes PyYAML.
If the Inspector executable is outside `PATH`, set `SUPAFLOW_INSPECTOR_BIN`
to its absolute path. If missing, follow the linked installation steps.
Use host access for Inspector's OS keychain.

```sh
. ../supaflow-platform/python/.venv/bin/activate
python3 -c 'import yaml'
"${SUPAFLOW_INSPECTOR_BIN:-mcp-inspector}" --version
```

```sh
SUPAFLOW_MCP_TEST_CLIENT=inspector \
SUPAFLOW_OAUTH_CLIENT_ID=7SeargGkM7C7G5Vv \
SUPAFLOW_MCP_URL=http://localhost:3000/mcp \
MCP_STORAGE_DIR="$HOME/.mcp-inspector-supaflow-review" \
SUPAFLOW_IDENTITY_ONLY=true \
node scripts/test-hosted-mcp-oauth.mjs
```

For an unrestricted DEV account, expect a passing tool catalog, `auth_status`,
`workspaces_list` and skill freshness checks. Confirm the intended organization
and workspace separately. This [read-only check](../hosted-mcp-testing.md#read-only-identity-verification)
does not run a fixture lifecycle.

## Select the provider under test

Before connecting, compare the registered DEV Clerk client ID, callback, scopes
and organization access with the client you are actually testing. The callback
belongs to the OAuth client. The protected resource is the server's `/mcp` URL.
Use the existing registration. With allowlist admission, check that the ID
is in `CLERK_OAUTH_ALLOWED_CLIENT_IDS` (fallback `MCP_OAUTH_ALLOWED_CLIENT_IDS`).
If any binding, callback or grant differs, stop and check with the owner.

Check `GET /.well-known/oauth-protected-resource/mcp` on localhost first.
Expect HTTP 200 with `resource` equal to `http://localhost:3000/mcp` and the DEV
Clerk issuer in `authorization_servers`. An unauthenticated MCP initialize
request should return 401 with `WWW-Authenticate` pointing to that origin's
`/.well-known/oauth-protected-resource/mcp`. Repeat on the configured HTTPS
host for a remote client. Each host must advertise its own resource and
challenge. Authenticate each client separately. If only HTTPS fails
with 404, check for a stale URL, offline tunnel (`ERR_NGROK_3200`) or path
restriction before debugging OAuth. With both resources configured, a 421 means the
request host or protocol did not match the configured endpoint. Check the
tunnel's original Host and forwarded protocol. A working stdio server does
not exercise HTTP or Clerk. Compare the client's visible tools with an
authenticated `tools/list` for equivalent grants. A client can retain an
older inventory.

In the DEV organization, open **Settings → API Access** and verify the intended
OAuth application is enabled. The local E2E registration exercises the
**Claude** policy. OAuth consent can succeed even when organization policy
rejects the first `tools/list` request with HTTP 403.

### Reach a local DEV build from ChatGPT

Open the existing private ChatGPT DEV connector. Verify that the app's ignored
`.env.development.local` uses its saved HTTPS hostname in place of `<TUNNEL_HOST>`.
These settings persist between tests, even with the tunnel offline.

```text
MCP_OAUTH_RESOURCE=http://localhost:3000/mcp
MCP_DEV_TUNNEL_RESOURCE=https://<TUNNEL_HOST>/mcp
CLERK_CHATGPT_OAUTH_CLIENT_ID=B77iz7VyNIa1RGOe
```

Only `next dev` accepts the extra resource. Use one exact HTTPS URL ending in
`/mcp`. Keep the DEV Clerk issuer. The connector uses **Supaflow ChatGPT DEV
MCP**, a public user-defined OAuth client with token endpoint auth method
`none` and callback `https://chatgpt.com/connector_platform_oauth_redirect`.
Check the existing scopes `openid`, `email`, `profile`, `offline_access`,
`user:org:read`, `supaflow:read` and `supaflow:write`. ChatGPT uses the last
four as base scopes for the read/write test. Missing scopes can cause
`invalid_scope` before consent.

1. Check localhost first. With approval, follow the [restricted ngrok setup](../../vendors/snowflake/cortex-code/DEV-TESTING.md#restricted-ngrok-tunnel)
   to forward the saved host to `http://localhost:3000`. Keep inspection and
   logging disabled. Preserve the original Host and HTTPS forwarded protocol.
2. Repeat discovery and the 401 check on both origins while the tunnel is up.
   Confirm an unrelated path such as `/dashboard` returns 404 through ngrok.
3. In a fresh chat select only the private DEV connector. Ask it to call
   `auth_status` and `workspaces_list` and verify the selected account,
   organization and workspace. Compare available tools with Inspector for
   equivalent grants. Check the actual calls before reporting success.
4. Stop only the tunnel started for this test. Leave the shared app, DEV
   bindings, Clerk registrations and organization permissions in place.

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
