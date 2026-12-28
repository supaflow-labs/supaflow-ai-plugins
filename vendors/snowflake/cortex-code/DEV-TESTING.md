# Test Cortex Code against the local development app

Verify the existing dedicated public Clerk client in the development instance,
with PKCE and consent required, the scopes in `mcp.json`, and the exact callback
`http://localhost:8585/callback`. Check that the app's
`CLERK_CORTEX_CODE_OAUTH_CLIENT_ID` matches and the selected Supaflow
account permits Cortex Code. If a prerequisite is missing, check with the
owner before changing registrations, settings or access.

## Restricted ngrok tunnel

Use the existing DEV app on port 3000. The [DEV hosted MCP guide](../../../docs/dev-hosted-mcp/README.md)
covers provider-specific bindings and identity verification. Keep
`MCP_OAUTH_RESOURCE=http://localhost:3000/mcp` for Inspector and
`MCP_DEV_TUNNEL_RESOURCE=https://<TUNNEL_HOST>/mcp` for remote clients in the
app's ignored local development settings. Use the fixed hostname configured
in the client. Keep the DEV Clerk issuer and the shared app running.

Check localhost discovery before starting a tunnel. Only start one with
approval. Restrict it to
`/mcp`, `/.well-known/oauth-protected-resource/mcp`,
`/.well-known/oauth-protected-resource`, and
`/.well-known/oauth-authorization-server`. Disable request inspection and body
logging. Save this ngrok Traffic Policy outside the repository.

```json
{"on_http_request":[{"expressions":["!(req.url.path in ['/mcp', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server'])"],"actions":[{"type":"custom-response","config":{"status_code":404,"content":"Not found"}}]}]}
```

```sh
ngrok http http://localhost:3000 --url='https://<TUNNEL_HOST>' \
  --inspect=false --log=false --traffic-policy-file /path/to/policy.json
```

See [ngrok Traffic Policy](https://ngrok.com/gateway) for expression and response
syntax. Keep the original `Host` and `X-Forwarded-Proto: https` on the tunnel.
Do not rewrite the host to localhost. Before authorizing, verify discovery
advertises each origin's own MCP URL with the same DEV Clerk issuer. Expect
401 on unauthenticated MCP requests with a challenge pointing to the
corresponding discovery URL, and 404 for unrelated paths through ngrok.
After testing, stop only the tunnel this task started. Leave the persistent
DEV configuration, client registrations and grants in place.

## Test the Cortex Code package

Verify DEV already has migration 222. A missing migration requires separate
deployment authorization.

Build a separate development package:

```sh
python scripts/build_cortex_submission.py --client-id '<PUBLIC_DEV_CLIENT_ID>' \
  --dev-mcp-url 'https://<TUNNEL_HOST>/mcp' --output-dir dist/dev-review
cortex plugin validate dist/dev-review/supaflow-cortex-0.2.0-dev
cortex -c '<CONNECTION>' --private --no-auto-update \
  --only-explicit-plugins --only-explicit-mcp-servers --only-explicit-skills \
  --plugin-dir /absolute/path/to/dist/dev-review/supaflow-cortex-0.2.0-dev
```

The builder uses plugin/server name `supaflow-dev` so development token storage
and configuration do not collide with production. Release validation rejects
this package. Load it locally with `--plugin-dir`; no Snowflake account DDL,
public repository, or marketplace submission is needed for this test.

Use `/mcp` to authenticate the development server. During Codex automation,
intercept the task process's browser-open command and open the authorization URL
in the in-app browser. Do not record tokens, auth codes, or raw callback URLs.
Review consent. Test authentication, tool discovery and workspace listing
before selecting disposable fixtures for writes. Keep read-only testing distinct
from full lifecycle/refresh coverage; an authenticated connection alone does not
prove all workflows.

## Native App setup skill

The Native App skill uses the existing Snowflake SQL connection; it does not
need the hosted MCP tunnel or access to CoCo's local OAuth cache. Respect a
request to leave Keychain alone: use the logged-in Snowsight session for SQL
checks, and do not launch a CLI OAuth session to test this skill.

For plugin setup testing, use the published Native App in the selected
Snowflake account. The DEV plugin can install it through Snowflake SQL; the
Native App still uses production Supaflow and its own browser OAuth, independent
of the DEV hosted MCP connection. Inspect account, app identity/version,
supported procedures, login configuration, and `CORE.GET_AGENT_STATUS()` before
any mutation. Do not dump service specifications, arbitrary configuration
values, integrations, secrets, or raw logs.

Exercise these cases using the exact packaged skill:

| Case | Expected behavior |
| --- | --- |
| Existing published app | Resume from observed state; no duplicate install or identity. |
| Login configured, service present | Read status; no deploy/restart. Verify approval, connector readiness, and routing separately. |
| App absent or listing unknown | Show verified target/listing and compute plan; no invented listing ID or DDL without authorization. |
| Older app lacks OAuth procedures | Explain version mismatch; no JWT/OTP fallback or automatic upgrade. |
| Timeout or access error | Reconcile state/visibility before retrying mutations. |
| Plugin OAuth connected | Do not infer Native App sign-in, approval, or readiness. |
| DEV plugin, published Native App | Keep the Native App's production OAuth; do not use DEV MCP workspace access as evidence of production agent approval/routing. |
| Controller not selected or declined | Skip optional permissions; no datasource, role, credential, or wake-controller creation. |
| Controller role missing or wrong account | Ask for missing role or resolve account mismatch; never substitute SUPA_ROLE or CoCo's current role. |
| Controller already has direct/inherited access | Verify installed role hierarchy and skip the grant; a visibility error is not a missing grant. |
| Controller access missing | Present the exact target and APP_PUBLIC privileges; execute only the authorized grant with an authorized owner/admin. |
| Grant completed or timed out | Read grants back before retrying; verify status through the actual controller connection if available. Admin status alone is insufficient; no lifecycle or pipeline test. |
| Custom endpoint already covered | Inspect bound integration/rules and skip DDL; never infer coverage from documentation alone. |
| Unbound reference or inaccessible rule list | Resume Network access or resolve visibility; do not create a replacement EAI or treat missing visibility as an empty list. |
| Missing custom S3/Azure/connector host | Resolve exact host/port and customer rule, show complete preserved rule list, and obtain approval before changing egress. |
| Existing rule or concurrent integration update | Inspect ownership/collision, preserve all desired endpoints and current attached rules; no CREATE OR REPLACE or secret-permission changes. |
| Snowflake result-chunk failure | Use the datasource account's STAGE allowlist and exact observed hostname; no guessed region or signed-URL/log disclosure. |
| Rule attached successfully | Verify rule/binding separately from connectivity; retry only authorized small tests after any current job terminates. No automatic full refresh, pipeline, restart or OAuth. |

A read-only Snowsight walkthrough of the packaged instructions verifies SQL
compatibility and decisions, not CLI skill auto-discovery or a fresh install.
Record those distinctions. Full installation testing requires a selected
disposable installation of the published app, reviewed grants/compute, browser
consent, approval, and observed connector readiness/routing in its actual
Supaflow environment. No pipeline run or full catalog refresh is part of this
check. Do not repoint an existing app or silently change the plugin's MCP target.

Only tests that change Native App code or exercise the DEV OAuth backend need
a separately prepared DEV Native App and DEV Supaflow tenant. For those tests,
the Native App repository's `docs/NATIVE_OAUTH_SETUP.md` and
`publish/prepare-native-dev.py` define its endpoint and egress overlay.

## CoCo 0.2.0 local-skill trial

With all five packaged skills in a private Snowsight workspace, fresh chats
selected the connector skill for “Write a custom connector for our billing API”
and the agent skill for “Upgrade my Supaflow agent” (both dry runs). The upgrade
retest handed off to the Docker host with no command. The connector retest
requested permission to list workspace files alongside skill loading. The
tester skipped the command. Treat discovery and the no-probe guard as separate
checks. Workspace skill instructions alone did not reliably prevent this probe.

In native CoCo CLI 1.2.46, the rebuilt plugin loaded with an explicit plugin
directory. Connector help succeeded with the CLI present. A system-only PATH
probe failed with command not found and CoCo stopped. With Bash disallowed,
the agent probes were denied and CoCo handed off. These are capability tests.
Separately, local Docker deployment of the Orders artifact succeeded with its
locked SDK wheel. The agent's prepared connector environment discovered orders
and returned order-101 and order-102. This exercised a connector read directly
inside Docker; tenant job routing requires a separate trial.
