---
name: supaflow-code-pipelines
description: Prepare, create, edit, enable, disable, delete or sync Supaflow pipelines and review project deletions through local CLI-backed MCP or CLI in local Codex.
---

# Local pipelines

Follow the [entry rules](../using-supaflow-code/SKILL.md) and [local setup](../using-supaflow-code/setup.md).

Resolve the source with `datasources_list` or `datasources_get` and the destination project as described below. Check `pipelines_list` for duplicates before creation. Local list results use `data` and pipeline rows contain nested `source`, `destination` and `project`. Use `pipelines_get` for a known identifier.

Supaflow normally creates a pipeline project when a replication destination becomes active. After a new destination passes its saved test and is active, discard earlier project lists. In the selected workspace, use `projects_list` or `supaflow projects list --json`. Match `data` rows with `type` = `pipeline`, `state` = `active` and `warehouse_datasource_id` equal to the destination UUID. Names and pipeline counts are unreliable identifiers.

- If the user specified a project, verify it matches. Resolve any mismatch before proceeding.
- Otherwise reuse the sole eligible match, even with zero pipelines. If several match, show their names and IDs and ask which to use.
- If none match, check workspace, readiness and access, then refresh once. A failed or incomplete lookup never justifies creation.
- Only create a missing or intentionally separate project with explicit approval of its name and destination. Verify the saved project's destination ID.

For local MCP, prefer `pipelines_prepare_create` then `pipelines_create_from_plan`. Preparation writes host files but does not create a pipeline. Show actual `config_summary`, configuration changes, and object count/preview. A preview may be truncated; inspect the host catalog or ask for exact objects instead of assuming the preview is complete. Require explicit all/subset selection and final creation approval before `confirmed:true`. Do not reuse a plan for a different account/workspace or silently repair rejected plans.

For file-based creation use `pipelines_init` before `pipelines_create` or start with `supaflow pipelines init --help` in a terminal. Inspect generated defaults and catalog, prepare the exact object file, present the final configuration and scope, and create only after approval. Pass the reviewed `config_file` and `objects_file`. Omitting the object file selects all available objects. Never default to that scope. Do not copy hosted signed-plan fields into the local flow.

For selection edits, read the saved fields first with `supaflow pipelines schema list <identifier> --with-fields --json` or local MCP `pipelines_schema_list` with `with_fields: true`. On CLI 0.14.0+, a read without `--with-fields` or its MCP equivalent omits `fields`. Keep `null`, `[]` and explicit field selections distinct. CLI 0.13.0 returns `fields: null` for both compact reads and empty lists. Never infer exclusions from a compact read. Include `--all` or `all: true` for additions to see unselected objects.

- Show the selection diff and preserve unrelated selections. For one approved addition use `pipelines_schema_add` with the exact fully qualified object name. For replacement, obtain explicit confirmation immediately before `pipelines_schema_select` with the reviewed `from_file`. Reread the saved fields to verify.
- Use `pipelines_edit` for authorized metadata or configuration changes. For state changes, check `pipelines_get` and use `pipelines_enable` to resume an inactive pipeline or `pipelines_disable` to pause an active one. Verify by ID. Do not start a sync or cancel a job as part of an edit.

For a requested normal sync, use `pipelines_sync` with the current scope and omit reset flags. Full resync resets cursors. Target reset can drop and recreate destination tables. Explain the exact impact and get immediate confirmation before either. Capture the returned `job_id` and follow [job monitoring](../supaflow-code-jobs/SKILL.md). Do not automatically schedule, rerun or reset after failure.

For a single deletion, show the resolved pipeline and get immediate explicit confirmation before `pipelines_delete`. Verify the result against the refreshed inventory.

For project deletion, resolve the project ID and type with `projects_list`. Match `project.id` across all `pipelines_list` pages and check against `pipeline_count`. Stop if the scope is uncertain. Show the project and pipelines that will be soft-deleted. Obtain explicit confirmation immediately before `projects_delete`. Check the returned ID and deleted state, then verify the project is absent from a complete `projects_list` result.

If the service reports a schema reuse conflict, review the schema and conflicting connector type with the user before setting `confirm_schema_reuse` on the approved create operation.
