# Where to change Supaflow skills

For a hosted workflow, start in [plugins/supaflow/skills](../plugins/supaflow/skills).
For a local CLI workflow, start in [plugins/supaflow-code/skills](../plugins/supaflow-code/skills).
For Python connector development or private agent management, start in the
[upstream public skills](#update-the-two-public-cli-skills).
**Keep detailed workflows out of the hosted Claude plugin.**

## What each client gets

A plugin bundles files at release time. An MCP server separately offers skills
to clients that support the extension. A client can see both copies. A skill
explains how to use tools. It cannot grant permissions, make a local tool
available over HTTPS or substitute for user confirmation.

| Package | Bundled skills | Connection and source |
| --- | --- | --- |
| ChatGPT public ZIP | 17 | [OpenAI builder](../scripts/build_openai_submission.py) reads the hosted Codex tree directly. It adds [OpenAI metadata](../vendors/openai/plugin.json) and [hosted MCP](../vendors/openai/mcp.json). Onboarding opens `setup`. |
| Codex `supaflow` | 17 | [Hosted plugin](../plugins/supaflow) uses the [registered app binding](../plugins/supaflow/.app.json). The public ZIP excludes that binding. |
| Codex `supaflow-code` | 7 | [Local plugin](../plugins/supaflow-code) launches `supaflow mcp` as `supaflow-local`. Onboarding opens `using-supaflow-code`. |
| Claude `supaflow` | 1 | [Separate Claude repository](https://github.com/supaflow-labs/supaflow-claude-plugin/tree/main/plugins/supaflow). The hosted package keeps `supaflow-workflow` and its `safety.md` reference. Detailed workflows come from hosted MCP where supported. |
| Claude Code `supaflow-code` | 16 | [Separate local package](https://github.com/supaflow-labs/supaflow-claude-plugin/tree/main/plugins/supaflow-code). It has its own task skills, setup hook and CLI guidance. It launches the same local stdio server as local Codex. |
| Snowflake CoCo CLI | 5 | [CoCo builder](../scripts/build_cortex_submission.py) uses its [own three skills](../vendors/snowflake/cortex-code/skills) and adapts the two public CLI skills. |
| Snowsight | 3 separate uploads | [Upload](../vendors/snowflake/cortex-code/SETUP.md) the CoCo versions of `setup`, `using-supaflow` and `setup-supaflow-native-app`. Keep the two local skills out. |

### Hosted MCP

`supaflow-app` serves up to **15 skills** at `https://app.supa-flow.io/mcp`. The
[hosted tool contract](../contracts/hosted-tools.json) lists 83 base tools and
10 additional model authoring tools. Access depends on the account and workspace.
Restricted members get only the applicable sections of `using-supaflow`.
Pass the resolved `workspace_id` on each workspace-scoped call.

| Workflow | Edit these folders under `plugins/supaflow/skills/` |
| --- | --- |
| Access and first use | `setup` |
| Routing, workspace selection, metrics, Catalog models, lineage, dbt and Git | `using-supaflow`, including `safety.md` and `response-contracts.md` |
| Connections | `supaflow-datasources`, `create-datasource`, `edit-datasource` |
| Pipelines and projects | `supaflow-pipelines`, `create-pipeline`, `edit-pipeline`, `delete-pipeline`, `sync-pipeline` |
| Jobs | `supaflow-jobs`, `check-job`, `explain-job-failure` |
| Scheduling | `supaflow-schedules`, `create-schedule` |

ChatGPT and hosted Codex bundle these 15 plus `build-supaflow-connector` and
`manage-supaflow-agent`. Those two require access to the intended machine.
Hosted MCP excludes both skills and their local routes. Never send agent
lifecycle, Docker, filesystem or connector build requests to the hosted endpoint.

### Local MCP

`supaflow-cli` serves up to **7 skills** over stdio, with 97 base tools and
10 additional model authoring tools. It uses the CLI's login and selected workspace.
Edit `using-supaflow-code` for routing, metrics, Catalog models, lineage and dbt,
its `setup.md` for local access checks, and `supaflow-code-datasources`,
`supaflow-code-pipelines`, `supaflow-code-jobs` or `supaflow-code-schedules`
for the relevant operation. The other two skills are `build-supaflow-connector`
and `manage-supaflow-agent`.
Keep hosted OAuth, explicit hosted workspace arguments and Claude hooks out
of this package. Keep plugin-only setup scripts out of the server catalog.

Both servers advertise skills by default. Check `tools/list` for callable
operations and `skills/list` for available workflows. Use `skills/get` and
`resources/read` to inspect the guide and its references. Record which copy
the client loaded when investigating stale or duplicate instructions.

## Change or add a workflow

1. **Prefer an existing guide.** Put shared steps in the relevant domain guide.
   Link to it from task skills. For example, change job totals in
   [supaflow-jobs](../plugins/supaflow/skills/supaflow-jobs/SKILL.md) and the
   [hosted response contract](../plugins/supaflow/skills/using-supaflow/response-contracts.md).
   Check the local jobs guide separately if the CLI response also changed.
   For a dbt change shared by both servers, check both entry skills.
   Review equivalent workflows in Claude Code and CoCo separately. Neither
   package imports this repository's Codex workflow tree.
2. **For a new skill**, add `<name>/SKILL.md` with matching YAML `name` and a
   description of when to use it. Link it from the entry skill. Register hosted
   tasks in `TASK_SKILLS` with an `argument-hint`, or hosted guides in
   `HOSTED_SKILLS` in [build_openai_submission.py](../scripts/build_openai_submission.py).
   Register local Codex skills in `CODE_SKILLS` in [validate.py](../scripts/validate.py).
   Update inventory assertions and this guide. Keep provider-only content under
   `vendors/` and internal smoke tests and Java development guides out of public packages.
3. **Check the exporter.** [build_mcp_skills.py](../scripts/build_mcp_skills.py)
   rewrites links and packages referenced files within each skill. Check
   `SOURCES`, `portable()` and `catalog()` when changing references, routing
   text or section headings. Register new packaged references in the relevant
   builder. For example, a new hosted reference needs both `REFERENCES` in
   the OpenAI builder and handling in the MCP exporter. Never edit generated
   JSON or a cached installation by hand.
4. **For a tool change**, start in the owning server. Update the hosted contract
   and `EXPECTED_TOOLS` for hosted inventory changes. Check the local-only and
   hosted-only differences in [test_mcp_skills.py](../scripts/test_mcp_skills.py).
   Use the exact tool name in backticks in the workflow that explains when
   to call it, what to confirm and how to verify the result. A safety list or
   response table alone does not count as coverage.

### Update the two public CLI skills

Edit [supaflow-connector-dev-skills/public](https://github.com/supaflow-labs/supaflow-connector-dev-skills/tree/main/public)
first. Copy the reviewed `SKILL.md` byte for byte to the matching folder in
`plugins/supaflow/skills/`, `plugins/supaflow-code/skills/` and
`vendors/openai/skills/`. The last copy feeds CoCo. Refresh the corresponding
`connector-skill.sha256` or `agent-skill.sha256` in `vendors/openai/`.

Coordinate the same update in `supaflow-claude-plugin/plugins/supaflow-code/skills/`
and its pins under `tests/fast/`. Keep `manage-supaflow-agent/local-mcp.md` in the two Code
packages and the generated local catalog only. CI compares the entire local
agent directory across the plugin repositories. Use matching branches for
paired changes. Absent a matching branch, CI compares with the other repo's
`main`.

### Protect the hosted Claude package

Routine hosted workflow changes require no commit to `supaflow-claude-plugin`.
Edit [the fallback itself](https://github.com/supaflow-labs/supaflow-claude-plugin/tree/main/plugins/supaflow/skills/supaflow-workflow)
only for behavior required when the client cannot load MCP skills.
Keep the fallback usable without server skills. Do not copy the 15 detailed
guides, the two local skills, setup hooks or CLI commands into that package.
Keep `supaflow-workflow` out of both MCP catalogs.

Before changing the tracked Claude branch, even for a Code-only change, check
for an open appeal. [Anthropic tracks Git revisions](https://claude.com/docs/plugins/submit)
and a new version can supersede an appeal. A [server skill scan](https://claude.com/docs/connectors/building/skills)
can also delay or block a changed skill after deployment. These are separate reviews.

**While an appeal is open**, leave the entire `supaflow-claude-plugin`
repository unchanged, including both packages, their versions and the
marketplace manifest. Maintain workflows here and regenerate the affected
MCP catalogs. Defer any change that requires a paired Claude update.

**After the appeal**, plan a separate migration of Claude Code
(`supaflow-code`) to one small workflow skill backed by the local CLI's
MCP catalog. Before removing bundled skills, verify discovery on the
minimum supported CLI and preserve the setup hook, task shortcuts and
exact `YES` confirmation for pipeline deletion. Test the fallback with MCP
skills unavailable. The hosted package already uses a single workflow skill.

## Regenerate and verify

Run from this repository with PyYAML in an active virtual environment. Point
the paths at the intended app and CLI worktrees. Start with a read-only check.

```bash
hosted=../supaflow-app/src/lib/server/mcpSkills.generated.json
local_catalog=../supaflow-cli/src/mcp/mcpSkills.generated.json
python scripts/build_mcp_skills.py hosted "$hosted"
python scripts/build_mcp_skills.py local "$local_catalog"
```

For each affected catalog, rerun its command with `--write` appended, then
repeat the read-only checks. Review the generated diff in each server repository.

```bash
python scripts/validate.py
python -m unittest discover -s scripts -p 'test_*.py'
node --test scripts/*.test.mjs
```

In the app checkout run
`npm test -- --runInBand src/app/mcp`. In the CLI checkout run
`npm test -- tests/mcp-skills.test.ts`. These tests compare the generated
workflows with each server's tool inventory. Use [skill trials](skill-behavior-tests.md)
to check actual routing and approval decisions.

An app deployment updates hosted MCP. A CLI release and upgrade update local
MCP. Bundled instructions change through the corresponding plugin update.
For ChatGPT, [build and review a new ZIP](../vendors/openai/README.md#prepare-a-public-skills-update).
Merging Markdown alone does not update a published ZIP. Keep releases, live
tests and submissions separately authorized.
