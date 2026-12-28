# Hosted MCP development testing

Run commands from the `supaflow-ai-plugins` repository root. The reviewed tool
list is `contracts/hosted-tools.json`. Select the dbt fixture workflow below to exercise the transformation tools.
Inspector and the direct OAuth runner share `scripts/test-hosted-mcp-oauth.mjs`,
including catalog reset recovery, job polling, cancellation, and cleanup.

For local runs, use the [existing DEV clients and callbacks](dev-hosted-mcp/README.md).
Inspector and the direct runner connect to `http://localhost:3000/mcp`.
The [private ChatGPT DEV connector](dev-hosted-mcp/README.md#reach-a-local-dev-build-from-chatgpt)
uses a restricted HTTPS tunnel to the same app. Keep the localhost resource
configured while testing both.

For Inspector runs and the offline tests, activate a Python virtual environment
with PyYAML installed. The Node runner uses `python3` from your `PATH` to build
the expected skill manifest.

## Local regression checks

These tests need no credentials, running app, database, or destination compute:

```sh
node --test scripts/test-hosted-mcp-inspector.test.mjs scripts/test-hosted-mcp-resilience.test.mjs scripts/test-hosted-mcp-keyless-policy.test.mjs
python3 scripts/validate.py
```

Run them when changing the adapter or lifecycle. Run the live suite against the
intended deployed app before claiming end-to-end coverage. Unit tests alone do
not satisfy a marketplace requirement to execute every tool.

## Inspector setup and authentication

Install the tested Inspector version from npm, retaining the install-script policy:

```sh
npm install --global --ignore-scripts @modelcontextprotocol/inspector@2.12.0
mcp-inspector --version
```

Alternatively, point `SUPAFLOW_INSPECTOR_BIN` at an existing installation's
`mcp-inspector` executable. This is an executable path, not a shell command.
The harness does not install or upgrade Inspector automatically.

Verify the existing Clerk public PKCE OAuth client has the loopback callback
`http://127.0.0.1:6276/oauth/callback` and the scopes `email`, `profile`,
`offline_access`, `user:org:read`, `supaflow:read`, and `supaflow:write`. The target
app must have `CLERK_MCP_INSPECTOR_OAUTH_CLIENT_ID` set to that exact client ID and
support the `mcp_inspector` policy key (migration 221). The account owner or
organization administrator must explicitly enable MCP Inspector in API access.
Registration by itself does not grant access. These setup changes are separate
from running the test; the harness never modifies access policy.

Select the endpoint and public client ID explicitly, then authenticate using
Inspector. For local development, use the existing user-managed app; do not
start or restart it as part of this test.

```sh
export SUPAFLOW_MCP_URL='http://localhost:3000/mcp'
export SUPAFLOW_OAUTH_CLIENT_ID='<public-inspector-client-id>'
export MCP_STORAGE_DIR="$HOME/.mcp-inspector-supaflow-review"
export MCP_AUTO_OPEN_ENABLED=false
"${SUPAFLOW_INSPECTOR_BIN:-mcp-inspector}" --cli \
  --server-url "$SUPAFLOW_MCP_URL" --transport http \
  --client-id "$SUPAFLOW_OAUTH_CLIENT_ID" \
  --callback-url http://127.0.0.1:6276/oauth/callback \
  --method tools/list --format json
```

Open Inspector's printed authorization URL in the Codex in-app browser, verify
the reviewer account and target organization, and authorize. Keep the CLI alive
until the callback completes. For an explicitly authorized production run, set
`SUPAFLOW_MCP_URL=https://app.supa-flow.io/mcp`, select the corresponding public
client ID and use a separate production `MCP_STORAGE_DIR` before authentication and testing.
A session for a different endpoint/account is not interchangeable.

Inspector owns token exchange, refresh, and storage. Use its default OS keychain
where available. If the keychain is unavailable, use Inspector's encrypted file
store with `MCP_INSPECTOR_SECRET_STORE=file` and
`MCP_INSPECTOR_SECRET_KEY_FILE` pointing to a private key file outside this
repository. Set those same variables for authentication and the test run. Do not
print tokens, use bearer-token command arguments, or put OAuth files in Git.
See [Inspector secret storage](https://github.com/modelcontextprotocol/inspector/blob/main/docs/secret-storage.md).

The test adapter uses `--stored-auth-only`; missing/expired auth fails rather than
opening an unattended login or falling back to another account. Reauthenticate
through Inspector when necessary. It never reads the secret store itself.

A read-only connection/catalog check is available before fixtures are selected:

```sh
SUPAFLOW_MCP_TEST_CLIENT=inspector SUPAFLOW_OAUTH_ONLY=true \
  node scripts/test-hosted-mcp-oauth.mjs
```

This checks the tool catalog, advertised OAuth scopes and hosted skills. Inspector
retains the scopes in `_meta.securitySchemes`. The direct runner also requires
the top-level copy in the wire response and skips skill verification.

### Skill discovery and freshness

Unrestricted Inspector runs check skills before any fixture changes. Run from the
revision of the [shared Markdown](plugin-skills.md) intended for the target server.
The runner builds the hosted catalog in memory and checks that its workflows
mention every advertised tool.

The runner compares `skills/list` with the expected skill names, frontmatter
and resource inventory. For each expected URI, `skills/get --verify --require-digests`
reads the declared files through `resources/read`. The runner compares their
actual byte sizes and SHA-256 digests with the local manifest. This catches a
stale deployment even when its files match its own advertised digests.

### Read-only identity verification

After logging Inspector into the intended account, set `SUPAFLOW_MCP_URL` explicitly
and leave `SUPAFLOW_OAUTH_ONLY` unset. From the plugins checkout, run

```sh
SUPAFLOW_MCP_TEST_CLIENT=inspector SUPAFLOW_IDENTITY_ONLY=true \
  SUPAFLOW_DESTRUCTIVE_TOOLS_CONTRACT=../supaflow-cli/tests/fixtures/hosted-destructive-tools.json \
  node scripts/test-hosted-mcp-oauth.mjs
```

The runner checks OAuth scopes and compares dbt command fields with the hosted
tool contract. It checks destructive annotations against the shared CLI fixture.
If the CLI checkout is elsewhere, point `SUPAFLOW_DESTRUCTIVE_TOOLS_CONTRACT`
at that file. It calls `auth_status` and `workspaces_list` in that order, then
verifies skills and stops before any fixture workflow. The two tools must be
read-only. The test compares structured and text replies, validates organization
identity, and checks that both tools return the same accessible workspaces.
A personal account has null organization fields. An organization may have an ID
without a display name. Empty workspace lists are valid if both tools agree.

The process exit status and final verification message indicate success. The
coverage report remains incomplete because this check does not run a lifecycle.
Use a separate `SUPAFLOW_MCP_TEST_REPORT` path to preserve prior coverage evidence.

## Full lifecycle run

Use a dedicated reviewer/test account with an accessible workspace, an existing
source fixture, and an existing project using a working Snowflake destination.
Never use customer datasets. Choose two to five distinct, small objects visible
in the source catalog's first 25 entries (the shared lifecycle's bounded preview).

The default source type is `MYSQL` for the existing Docker-backed fixture flow.
Set `SUPAFLOW_E2E_SOURCE_CONNECTOR_TYPE=SALESFORCE` for a reviewer Salesforce
fixture. The suite verifies that the source has the selected type. For example,
`Account,AccountContactRole` can be used when both exist in the reviewer fixture.
IDs are configuration, not hardcoded test constants. Obtain them using the
reviewer account's inventory; never copy credentials out of a datasource.

```sh
export SUPAFLOW_MCP_TEST_CLIENT=inspector
export SUPAFLOW_E2E_WORKSPACE_ID='<test-workspace-uuid>'
export SUPAFLOW_E2E_SOURCE_DATASOURCE_ID='<test-source-uuid>'
export SUPAFLOW_E2E_SOURCE_CONNECTOR_TYPE=SALESFORCE
export SUPAFLOW_E2E_DESTINATION_PROJECT_ID='<snowflake-test-project-uuid>'
export SUPAFLOW_E2E_OBJECTS='Account,AccountContactRole'
export SUPAFLOW_LIVE_MUTATIONS=true
export SUPAFLOW_E2E_DESTINATION_WRITES_ACK=I_ACCEPT_TEST_DESTINATION_WRITES
node scripts/test-hosted-mcp-oauth.mjs
```

Both opt-ins are mandatory. The lifecycle copies the source configuration
server-side and creates a temporary project, two pipelines, and a schedule. It
uses a unique `mcp_e2e_*` destination prefix. It tests connection/catalog refresh,
both pipeline creation paths, schema edits, enable/disable, catalog reset with
selection restoration, live sync, cancellation, schedule execution/history, and
deletion. Source data is read; existing pipelines and schedules are not edited.

### Saved datasource coverage

The suite creates a disposable source and checks that the response contains a
draft and a test job. It waits for that job and the automatically queued schema
refresh to succeed, then reads the source back as active. Renaming the active
source must return a successful preview test. After disabling the source, a
rename must persist with a null test job ID, and an explicit connection test
must report that the datasource is disabled. The suite reads the saved name
and inactive state before enabling and testing the same datasource again.

### Keyless policy coverage

The shared lifecycle checks the keyless policy added in the app's pipeline
configuration. Both Inspector and direct OAuth execute these checks:

- `pipelines_init` and `pipelines_prepare_create` return `UUID` as the default.
- Direct creation without a policy returns `UUID`; guided creation with
  `ROW_HASH` returns that policy. The existing Snowflake fixture supports both.
- Direct creation, guided creation and editing reject invalid policy values,
  including the retired `HASH_AND_MERGE` value, lowercase `uuid`, empty strings,
  booleans and numbers. Authentication challenges, retryable errors and transport
  failures fail the test rather than counting as validation success. The hosted
  service redacts generic validation errors, so these probes verify rejection,
  not the internal reason; positive calls use the same valid fixture context.
- Editing accepts `ROW_HASH`, an unrelated config patch, `UUID` and explicit
  `null`. The lifecycle compares this disposable pipeline's job inventory before
  and after each edit to check that Save does not enqueue a sync. No schedule is
  attached to the pipeline during these assertions.
- A normal explicit sync runs under Row hash, then another after changing to
  Generate UUID, both with `full_resync: false` and `reset_target: false`.

An unexpected successful create in a negative test is registered for the same
`finally` cleanup before the assertion fails. Expected validation calls remain
recorded as failed tool calls in Inspector's report; they never count as successful
tool coverage. The corresponding rejection assertion is printed separately.

These checks do **not** prove saved-value preservation after edit, unsupported
destination rejection, reset-token consumption, or destination row/ID correctness.
`pipelines_get` does not return saved configuration and `jobs_get` does not expose
resolved reset flags. Create responses return the assembled configuration, not an
independent database readback. Existing app tests cover handler persistence and
destination-capability validation; SQL and destination tests cover reset behavior.
Do not infer those results from a successful MCP call or terminal job status.
Even a fully keyed fixture can exercise the configuration calls above; testing an
actual reset also requires a selected keyless fixture and separate reset/load
evidence. Extending the hosted response contract or adding direct database access
to this runner is outside this change.

The `finally` block cancels outstanding test jobs, waits for catalog-reset
restoration, deletes created control-plane resources, and verifies their absence.
A cleanup failure fails the run. Avoid forcibly killing the process because that
prevents `finally` cleanup; inspect and remove only task-created fixtures if a
process is interrupted. Destination tables/rows can outlive control-plane cleanup.
Review destination cleanup separately; the harness does not execute destination
SQL or claim that it removes those tables.

`SUPAFLOW_JOB_TIMEOUT_MS` defaults to 900000. Inspector calls default to a 90000 ms
process timeout, configurable through `SUPAFLOW_RPC_TIMEOUT_MS`. The adapter does
not automatically replay failed writes. Existing polling handles typed retryable
read errors; an ambiguous write result stops the run rather than risking a duplicate.

## Results and release evidence

Inspector mode writes `artifacts/hosted-mcp/inspector-report.json`, including on
failure after client setup. Override the location with `SUPAFLOW_MCP_TEST_REPORT`.
Reports include successful/missing tool names, call outcomes and durations,
schema warning locations, and whether the lifecycle (including cleanup) finished.
They contain no raw tool payloads, credentials, resource IDs, or source data.
Reports are ignored by Git. Keep Inspector storage outside the repository even
though reports are ignored.

When attempted, `skill_check` records `status` as `passed` or `failed`. A pass
includes counts for `skills`, `resources` and `tools_covered`. The last count
measures workflow guidance. A read-only check can pass skill verification
while the overall tool lifecycle remains `incomplete`.

A tool error or failed CLI process does not count toward successful coverage.
The report is `passed` only when every contract tool succeeded and the full
lifecycle completed. Recovered failures stay visible in call history.
Schema portability errors fail the catalog check. The hosted Inspector runner
also fails on `untyped-schema` and `type-union` warnings in tool inputs. Declare
the accepted values and use `anyOf` for nullable alternatives. Other warnings
remain visible in the report.

For release/submission evidence, retain the sanitized report and note the tested
app revision separately. Do not claim a new integrated runner was live-validated
using a report from an earlier temporary adapter. Re-run the integrated command
against authorized fixtures when new runtime behavior needs live verification.

The existing direct OAuth mode remains available with
`SUPAFLOW_MCP_TEST_CLIENT=direct` (the default), using
`SUPAFLOW_OAUTH_REDIRECT_URI`. See the [OpenAI lifecycle instructions](../vendors/openai/README.md#hosted-server-lifecycle-harness).

## SQL Server dbt lifecycle

After the DEV Inspector authentication above, select the disposable SQL Server fixture
with `SUPAFLOW_E2E_WORKSPACE_ID` and `SUPAFLOW_DBT_WAREHOUSE_ID`. Set
`SUPAFLOW_DBT_NAMESPACE` to a unique SQL identifier for this run. Select
`SUPAFLOW_DBT_SDLC=true`, `SUPAFLOW_LIVE_MUTATIONS=true`, and
`SUPAFLOW_E2E_DESTINATION_WRITES_ACK=I_ACCEPT_TEST_DESTINATION_WRITES` when invoking
`node scripts/test-hosted-mcp-oauth.mjs`. Each run provisions a project from the pinned
Jaffle Shop revision and executes all eleven commands. The project and warehouse
objects retain the namespace for inspection.

To replay the same assertions against the CLI or its stdio MCP server, set the same
fixture and write opt-ins, set `SUPAFLOW_APP_URL` explicitly, and select a **new**
namespace per run. Run `node scripts/test-local-dbt-sdlc.mjs cli` or
`node scripts/test-local-dbt-sdlc.mjs stdio`. Set `SUPAFLOW_CLI_BIN` to the
executable built from the matching CLI branch when testing local changes.

To verify model authoring, set `SUPAFLOW_DBT_GIT_BRANCH` to a new disposable
`supaflow/` branch. The test adds a model and schema tests, exercises a reviewed
discard, and saves model and column documentation. To also commit, push and pull
that branch in the public fixture repository, supply the approved linked account
ID in `SUPAFLOW_DBT_GIT_ACCOUNT_ID`.

An interrupted matrix can reuse its existing jobs while the source is still at
revision 1. Supply the original namespace plus both `SUPAFLOW_DBT_RESUME_PROJECT_ID`
and `SUPAFLOW_DBT_RESUME_IMPORT_JOB_ID`. The runner checks project ownership of the
import job, imported commit, revision and namespace before continuing. It reuses
completed jobs and reports earlier jobs that timed out waiting for an agent slot.
Run the three full-refresh matrices sequentially on an agent with a single
transformation slot.

## Semantic model authoring on DEV

Run the same nine-tool workflow on a disposable model per transport. Use an
authorized workspace owner with model authoring enabled, a query project and
the synthetic two-customer Lake fixture. Check CLI authentication against the
local app first. For hosted OAuth, use the [DEV client and callback](dev-hosted-mcp/README.md)
and clear other lifecycle modes. The Inspector adapter can use its own DEV
registration and stored login. Keep the environment and run logs private.

```sh
export SUPAFLOW_APP_URL=http://localhost:3000
export SUPAFLOW_MCP_URL=http://localhost:3000/mcp
export SUPAFLOW_E2E_WORKSPACE_ID='<DEV workspace UUID>'
export SUPAFLOW_E2E_MODEL_DATASOURCE='<Lake destination UUID>'
export SUPAFLOW_E2E_MODEL_SCHEMA='<physical schema containing expansion_audience>'
export SUPAFLOW_CLI_BIN="$PWD/../supaflow-cli/bin/supaflow.mjs"
export SUPAFLOW_LIVE_MUTATIONS=true
export SUPAFLOW_E2E_DESTINATION_WRITES_ACK=I_ACCEPT_TEST_DESTINATION_WRITES
node scripts/test-model-authoring.mjs cli
node scripts/test-model-authoring.mjs stdio
node scripts/test-model-authoring.mjs hosted
```

Each run saves a named draft with a deliberately duplicated as_of_date key,
checks blocked publication and private validation access, then repairs the key
to customer_key. It verifies approval freshness and job reuse after a wording
edit. It publishes and checks the paid_invoice_amount sum of USD 24,000 and the
customer_name split of USD 12,200 for Northstar Demo Labs and USD 11,800 for
Orchard Demo Industries. Expect three validation jobs and two governed queries.
If only the key was submitted before the server returned, the runner waits
for it to pass and confirms a fresh plan for just the unsubmitted metric.
The archive check requires a pinned query rejection without creating a job.
The initial manual save must refuse undo. A review batch or a relationship
removal can be eligible for undo. Verify `can_undo` and preview the exact
revision first. The app tests cover generated offers, deferred decisions and
reopened breakdowns. The runner leaves generation and catalog refresh untouched.

The runner discards a temporary shared draft, archives, restores and checks
the publication identity before archiving again. On failure, inspect the
printed model and job IDs before any further action. If cleanup could not
be verified, check active and archived lists and archive only the disposable
model identified in that run after reviewing its state. Never resubmit a job
to check progress. Use `node --test scripts/test-model-authoring.test.mjs`
for the offline lifecycle and failure cases.

For a restricted member editor, run the hosted OAuth or Inspector runner
`scripts/test-hosted-mcp-oauth.mjs` with `SUPAFLOW_AUTHORING_MEMBER=true`.
Add `SUPAFLOW_METRICS_MEMBER=true` when published metrics are granted too.
Both clients check the exact restricted tool list and workspace discovery.
Editor runs also require all seven editor tools and scoped Catalog guidance.
Use the metrics flag alone for a metrics-only member. Verify that the single
scoped skill covers exactly the available tools, including `query_results` for
the member's own metric job and confirmation before cancellation.

Inspector rejects unlisted tools locally. To verify server enforcement, also
run the direct OAuth client with the same grants. It sends probes for
`jobs_get` and `query_execute` using random identifiers and requires a
JSON-RPC denial for each. Neither check requires a real job.

To run the offline restricted-editor tests with the real Inspector CLI,
set `SUPAFLOW_INSPECTOR_BIN` to the executable path and run
`node --test scripts/test-hosted-mcp-inspector.test.mjs`. The CLI tests use
a synthetic stdio fixture with and without published metrics, without OAuth.
