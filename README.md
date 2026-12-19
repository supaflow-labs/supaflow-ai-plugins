# Supaflow AI plugins

Use [Supaflow Data](https://www.supa-flow.io) with ChatGPT, Codex, or Claude to build pipelines, run syncs, and investigate failed jobs.

For hosted setup, choose [ChatGPT](https://www.supa-flow.io/agentic-data-pipelines/chatgpt-plugin) or [Claude](https://www.supa-flow.io/agentic-data-pipelines/claude-plugin). For Codex, [choose the hosted or local edition](#install-in-codex).

The repository offers hosted Supaflow and a separate GitHub-installed Supaflow Code package for local Codex. Vendor-specific public submission material stays separate:

| Target                  | Packaging                                                                 |
| ----------------------- | ------------------------------------------------------------------------- |
| ChatGPT / Codex         | `.codex-plugin/plugin.json`, registered OpenAI app binding, and [shared skills](vendors/openai/README.md#sync-the-public-skills) |
| Local Codex            | `plugins/supaflow-code`: portable manifest, local stdio MCP, local workflow skills and setup checks |
| Claude                  | [Standalone workflow and hosted MCP](vendors/claude/README.md)          |
| Snowflake Cortex Code CLI | Hosted OAuth candidate assembled from shared skills; [design and submission](vendors/snowflake/cortex-code/DESIGN.md) |
| Snowflake Cortex Agents | Experimental design notes; OAuth resource forwarding is not yet validated |

The hosted Codex and Claude targets connect to `https://app.supa-flow.io/mcp`. Supaflow Code instead launches the installed `supaflow mcp` locally; it does not use that hosted connection. The hosted server exposes the reviewed Supaflow control plane: workspace and connector discovery, safe datasource management including restoration-aware catalog reset, project and pipeline management, pipeline runs, job monitoring/cancellation, and schedules. The CoCo candidate uses the same hosted endpoint with a dedicated public OAuth client; live CoCo authorization and refresh remain release gates. Cortex Agents are a separate experimental target.

The hosted integration operates existing Supaflow connections. Creating a new
datasource is supported when the user selects an approved connector OAuth flow,
provides a Supaflow-encrypted credential envelope, or copies an existing
datasource configuration. When none of those paths is available, credential or
connector OAuth setup must be completed in the Supaflow UI first. Plaintext
credentials are never accepted through chat or MCP tool input.

## Enable account access before connecting

Access is off by default. An organization administrator or personal-account owner must select the intended account, open [Settings > Admin > API Access](https://app.supa-flow.io/settings/api-access), and check **Enable API access**.

Under **OAuth applications**, select **ChatGPT** for the ChatGPT integration or **Claude** for the Claude integration. Click **Save API Access Changes**, review the permissions, then click **Save access settings** before connecting. API keys are not required for hosted OAuth. Unknown or unchecked OAuth clients are denied; a different host is not automatically allowed because it uses MCP.

Local Supaflow Code uses **Supaflow CLI** OAuth or **Allow API keys**, independently of hosted application selection. See the [API access guide](https://www.supa-flow.io/docs/settings/api-keys#enable-api-access-first). On denial, check account, administrator role and saved permissions before reconnecting; a connected label alone does not verify access. Do not enable access automatically. Native agents and OTP enrollment/recovery remain independent.

## Local agent boundary

The OpenAI and Codex packages include guidance for private agents and Python connectors. Claude users can find those skills in Supaflow Code. These workflows require a shell on the intended machine and the [Supaflow CLI](https://www.supa-flow.io/docs/cli). Agent management also requires Docker. The hosted MCP server cannot operate the local host. Agent, Docker, filesystem, process, and local log operations remain in `supaflow-cli` and its local stdio MCP server.

## Layout

- `plugins/supaflow`: installable provider-neutral plugin package.
- `plugins/supaflow-code`: self-contained GitHub-installed local Codex package; see its README for CLI setup and installation.
- `contracts/hosted-tools.json`: reviewed hosted tool allowlist.
- `vendors/openai`: OpenAI portal listing source and submission notes.
- `vendors/claude`: Claude packaging notes.
- `vendors/snowflake`: separate Cortex Code packaging and experimental Cortex Agent notes.
- `docs/architecture.md`: runtime ownership and token flow.

## Validate

Use the [offline skill trials](docs/skill-behavior-tests.md) to check the decisions an agent makes with a changed skill.

Run the repository validator:

```bash
python3 scripts/validate.py
node --test scripts/test-supaflow-code.test.mjs
```

Then validate the Codex plugin package with the current OpenAI plugin validator before release.

For CoCo, follow [the build and submission checklist](vendors/snowflake/cortex-code/SUBMISSION.md).
The builder emits a self-contained directory and ZIP, excludes other providers'
bindings, and adapts its dedicated hosted workflows with CoCo catalog metadata without
editing the shared sources. Draft artifacts cannot be released
without a dedicated registered public client ID and the live OAuth checks.

### Check the MCP skill catalogs

Edit the Markdown under `plugins/supaflow/skills` or `plugins/supaflow-code/skills`.
With PyYAML in your virtual environment and both server checkouts alongside this
repository, compare their generated files with the sources:

```bash
python scripts/build_mcp_skills.py hosted ../supaflow-app/src/lib/server/mcpSkills.generated.json
python scripts/build_mcp_skills.py local ../supaflow-cli/src/mcp/mcpSkills.generated.json
python -m unittest discover -s scripts -p 'test_mcp_skills.py'
```

Add `--write` to the affected command to regenerate its snapshot. Review the
diff and run the server's MCP tests. The exporter packages references within
each skill's resource root. Hosted skills exclude agent management and connector
development. Local skills use the CLI and work without the Codex setup script.

The hosted Claude plugin has a separate workflow for clients without MCP skills. The detailed hosted catalog must exclude that fallback. Both updated servers advertise skills by default. Clients that use only tools can
continue calling them directly. When a plugin bundles the same skills, a
client may offer both copies. Check which source the client loads when
testing a plugin. Reading a skill does not grant tool permissions or count
as user confirmation.

### Test all hosted tools through MCP Inspector

Follow [the hosted MCP testing runbook](docs/hosted-mcp-testing.md) for Inspector
installation, reviewer OAuth setup, fixture selection, the full lifecycle suite,
and sanitized coverage reports. Both Inspector and the direct OAuth client use
the same lifecycle and cleanup code.

### Test the local hosted MCP endpoint

Use the [DEV hosted MCP test README](docs/dev-hosted-mcp/README.md) for the
registered Clerk client, loopback callback, and read-only OAuth smoke command.

## Install in Codex

The repository is a Codex marketplace with two distinct editions. For hosted Supaflow:

```bash
codex plugin marketplace add https://github.com/supaflow-labs/supaflow-ai-plugins.git
codex plugin add supaflow@supaflow
```

The package binds to the registered Supaflow OpenAI app. Its marketplace policy
requests authentication on install, so users connect Supaflow from the plugin
experience instead of configuring a separate raw MCP server. The registered app
connects to `https://app.supa-flow.io/mcp` with OAuth 2.1 and PKCE.

For local CLI/private-agent workflows, install **Supaflow Code** instead:

```bash
codex plugin marketplace add https://github.com/supaflow-labs/supaflow-ai-plugins.git
codex plugin add supaflow-code@supaflow
```

Use a local Codex session with Node.js 20+, Supaflow CLI 0.13.0+, CLI authentication, and a selected workspace. Docker is needed only for agent operations. Follow [the Code package setup](plugins/supaflow-code/README.md). No Claude-specific hooks, slash commands, or tool preapprovals are carried over. Both editions can coexist, but their accounts and execution contracts are separate. Do not add a duplicate manual `supaflow-local` registration. Code is GitHub-only; do not include it in the hosted public submission ZIP or imply browser/cloud support.

The checked-in OpenAI package contains no loopback callback, OAuth client
secret, access token, or refresh token. Loopback callbacks are reserved for the
separate local end-to-end harness.

## Release status

Version `0.2.0` adds the reviewed hosted control-plane surface for Codex and Claude. The exact contract is validated from `contracts/hosted-tools.json`; local agent lifecycle commands and local workspace selection remain CLI-only. The separate CoCo candidate and experimental Cortex Agent work are excluded from this release claim.
