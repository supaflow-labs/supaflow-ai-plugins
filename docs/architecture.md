# Architecture

The repository packages clients of the existing hosted and local MCP runtimes.

```text
ChatGPT / Codex ─┐
Claude           ┤
CoCo candidate   ┴─ OAuth 2.1 ─> https://app.supa-flow.io/mcp ─> Supabase RLS

Snowflake Agent (experimental; exact OAuth resource forwarding not yet validated)

Local CLI / local stdio MCP ─> local Docker agent and local filesystem
```

## Ownership

- `supaflow-app` owns the hosted Streamable HTTP MCP route, Clerk OAuth verification, short-lived Supabase JWT exchange, RLS queries, schemas, safety annotations, and server-side logging.
- `supaflow-cli` owns local commands and the stdio MCP bridge, including all agent, Docker, filesystem, and process operations.
- `supaflow-ai-plugins` owns provider-neutral skills, marketplace metadata, packaging manifests, experimental Snowflake design notes, and the reviewed hosted tool contract.

The separate `plugins/supaflow-code` package is a local Codex client of the existing CLI/stdio runtime, not another server implementation. It has no hosted app binding or package-owned OAuth client. Browser OAuth is handled by the installed CLI; stdio MCP reuses that local login and its token refresh, while API keys remain optional. Its `supaflow-local` server name distinguishes it from the hosted edition. Setup runs explicitly through skill guidance and a read-only helper, without a SessionStart hook. Do not confuse configured CLI credentials with a successful remote authorization check; validate workspace access before operations.

The packaging repository contains no business logic and no credentials. The
ChatGPT/Codex package binds to the registered Supaflow OpenAI app, while Claude
discovers OAuth from the hosted MCP endpoint. Supported vendors connect to the
same stable hosted endpoint; only their packaging and registration mechanisms
differ. The hosted CoCo candidate is assembled separately under
`vendors/snowflake/cortex-code`; its dedicated public OAuth client and
`cortex_code` policy grant do not share native Snowflake permissions. CoCo's
authorization and refresh must pass live verification before release. The
experimental Cortex Agent integration remains separate.

## Packaging CLI guidance alongside MCP

OpenAI ships one plugin with the hosted app, setup and pipeline skills, and CLI skills for standalone Python connector authoring and private agent management. The OpenAI ZIP reads 17 skills and two references directly from the hosted Codex tree. The [Claude package](../vendors/claude/README.md) bundles a distinct workflow and safety reference. The hosted MCP catalog supplies the detailed workflows on supported clients. See [catalog generation](../README.md#check-the-mcp-skill-catalogs). Agent management additionally requires Docker access on the intended agent host. The connector skill checks local execution and CLI availability before creating files. Check template support for structured destinations and the installed Python packages for SDK suites before reporting coverage. Hosted operations use the app independently. The optional Supaflow Code edition provides the separate CLI-backed stdio server.

| Client | Package behavior |
| --- | --- |
| ChatGPT and Codex | Ship the hosted app and the CLI-aware Python connector skill together. Every workspace operation uses the selected workspace ID. |
| Local Codex | Supaflow Code declares `requires_local_executor` for the package. Its setup gate checks execution on the intended machine, the CLI, and workspace access before account operations. |
| Claude Code | The marketplace offers separate hosted and local packages. Supaflow Code resolves the local server or CLI before acting. Claude's skill `compatibility` field describes prerequisites but the client does not enforce it. [Claude skill reference](https://code.claude.com/docs/en/skills#frontmatter-reference) |
| Cortex Code | One package carries hosted MCP, SQL-based Native App setup and two local CLI skills. Snowsight and cloud sessions hand off local work. Local CoCo CLI must verify the intended host and tools before acting. |

For the CoCo local workflows, exercise CLI present, CLI missing, and shell restricted on the intended host before advertising support. Check discovery from Desktop too. A shell on a remote executor proves nothing about access to the user's agent machine. Local authentication and workspace selection apply to operations against the account. An available local executable can display command help offline.

## Token lifecycle

New connections discover Clerk through Supaflow's protected-resource metadata,
authorize with Clerk, and exchange/refresh at Clerk's discovered token endpoint.
The access token must be bound to `https://app.supa-flow.io/mcp`. The hosted app
verifies the Clerk RS256 signature, issuer, audience, client, lifetime, and scopes,
then revalidates membership and application access before minting an internal
Supabase-compatible JWT for server-side operations. The internal JWT is never
returned to the client. Existing facade-issued tokens and legacy refresh remain
compatible; new plugins must not force that older token exchange path.

## Failure and retry contract

Clerk reads and read-only Supabase RPCs use bounded attempts, per-attempt timeouts, jittered backoff, and one overall deadline. When those attempts are exhausted, the hosted server returns `TEMPORARY_UPSTREAM_FAILURE`, `retryable: true`, and `retry_after_ms`. Clients may retry bounded read or status polling after that delay. They must not blindly repeat mutations: after an ambiguous timeout, reconcile the datasource, project, pipeline, schedule, or job state through list/get/status tools before deciding whether another write is safe. The hosted server never automatically retries mutation RPCs.

## Local agent invariant

The private agent is not a hosted MCP resource. Hosted tools cannot install, upgrade, start, stop, inspect, fetch local logs from, or remove it. A request for those actions must be routed to the separately installed local CLI experience. Pipeline and datasource jobs created by hosted tools still use normal Supaflow routing: an eligible private agent when configured, otherwise the public agent.
