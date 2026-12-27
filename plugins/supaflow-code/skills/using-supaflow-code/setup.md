# Local setup gate

Use the local Codex executor on the intended machine. Respect host permissions and never start or restart user-managed services as setup. Offline CLI syntax questions need only the installed command's `--help` and `supaflow --help` for global flags. Follow the [agent workflow](../manage-supaflow-agent/SKILL.md) for private agents or deployment and the [connector workflow](../build-supaflow-connector/SKILL.md) for local authoring.

## Local capabilities

- Require Supaflow CLI 0.13.0+ for the selected interface. For stdio MCP, check `server/discover` metadata (`_meta["io.modelcontextprotocol/serverInfo"].version`), the legacy handshake (`serverInfo.version`) or the current local setup check. For terminal commands verify Node.js 20+ and the CLI with `node --version` and `supaflow --version`. Stop if unverified.
- Never install or upgrade Node automatically. If the CLI is missing or outdated, offer `npm install -g "@getsupaflow/cli@>=0.13.0"` and wait for explicit approval before running it. Recheck after installation.
- Check the exact capability, especially `agent_upgrade` or `jobs_cancel`. An older MCP process may need a fresh session. For duplicate local registrations, ask which to keep. Never silently delete one or change approval settings.
- For semantic models or published metrics, check the requested tool in `tools/list` or inspect the exact CLI command's help. Version alone is insufficient. For example, `supaflow models prepare-draft --help` must show `--decisions` and `supaflow metric query --help` must show `--revision`. Generic help means the command is missing. Use a CLI build with the requested capability and reopen the local MCP session after upgrading. A restricted grant can also limit operations. On denial, stop and verify permissions without switching interfaces.
- For diagnostics, `node <plugin-root>/scripts/check-setup.mjs` reports local readiness flags without secrets. Resolve the installed root. Add `--agent` for Docker or `--semantic` for model and metric CLI support. Resolve any relevant failure before continuing. This helper cannot verify remote access.

## Workspace access

For a read in an unambiguous current workspace, use the requested tool directly. The CLI checks credentials and workspace access for pipeline, datasource, project, dbt, schedule and job reads, including through local MCP. A successful scoped read verifies access for that call.

- For identity questions or an uncertain account, use local `auth_status` with `verify: true` or `supaflow auth status --verify --json`. Report the verified `app_url`, principal, `organization_name` and `organization_id`. A null ID means personal. A missing name alone proves nothing. For an organization key, `created_by_user_id` identifies its creator. Plain status shows local configuration only. If verification is unavailable, say so.
- For a named workspace or proposed change, match the effective `workspace_id` to the intended target. Verified identity alone does not prove workspace access. Only `workspace_status: accessible` verifies the selection.
- Use `workspaces_list` or `supaflow workspaces list --json` to resolve names, offer choices if none is selected or diagnose access. Stop on a mismatch or ambiguity and ask the user. Switch only for the user's explicit choice with `workspaces_select` or `supaflow workspaces select <id>`. This affects subsequent calls. Recheck the effective ID after a switch or login because overrides can take precedence.
- Before writing within a workspace, verify the target with a current scoped read. Never use a write to test access. If the account, workspace or target changes, stop and review the new scope with the user.
- Stop on authentication, authorization or transport failure. Resolve it before continuing. Never repeat an uncertain mutation through another interface.

## Local sign-in

If unauthenticated, have the user run `supaflow auth login` in their own terminal. Browser OAuth with PKCE is the default. The user reviews the account, organization, permissions and return destination. Never initiate login over MCP, approve consent for the user or switch methods after an OAuth failure. If prompted for a key unexpectedly, check the CLI version. Local stdio MCP shares the CLI login. Never copy a hosted grant or put credentials into MCP configuration.

For headless use or an explicit choice, the user can configure `SUPAFLOW_API_KEY` securely. It overrides stored OAuth. Never accept, request, or echo an API key or token in chat. Never print the environment or credential file. Preserve working logins. Signing in with another method replaces the stored login and requires user intent. Diagnose unexpected accounts via `auth_status` fields `method` and `source` when available.
