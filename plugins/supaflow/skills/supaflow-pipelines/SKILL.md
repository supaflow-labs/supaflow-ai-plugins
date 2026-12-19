---
name: supaflow-pipelines
description: Discover, create, edit, enable, disable, delete or sync Supaflow pipelines using hosted MCP. Use for project deletion, moving data between a source and destination, reviewing selected objects or running a pipeline.
---

# Hosted pipelines

Follow [the connection/workspace gate](../using-supaflow/SKILL.md), [safety rules](../using-supaflow/safety.md), and [response contracts](../using-supaflow/response-contracts.md). Every call below includes the resolved `workspace_id`.

## Discover and inspect

- Use `pipelines_list` for discovery and `pipelines_get(identifier)` for a known pipeline. Match actual names/IDs, ask if ambiguous, and use the returned ID thereafter.
- Hosted metadata uses `sourceDatasourceId`, `sourceName`, `destinationDatasourceId`, `destinationName`, `projectId`, and `projectName`. Do not apply the local command's nested source/destination contract.
- Use `pipelines_schema_list` for selected objects. Advance offset by limit while `has_more` is true, even if `objects` is empty or shorter than limit; selected objects can be sparse across a large catalog. Keep `all: false` unless the user needs deselected objects. Use `with_fields: true` when reviewing or editing field selection.
- For a complete selection, start at offset 0 and keep one fixed limit and the same workspace, pipeline, and filters throughout. After each response, the only next offset is the current offset plus that limit. For limit 200 the requests must be 0, 200, 400, 600, 800, 1000, 1200, and so on, stopping at the first response with `has_more: false`. Do not jump ahead, probe a distant offset, binary-search the catalog end, or infer completion from finding the expected object names. A false response from a distant probe does not prove that intervening pages were read. If interrupted, report a partial inventory rather than claiming completeness.
- For object names alone, use `with_fields: false`. Explain that this compact view cannot show exclusions. Identify excluded columns only from the detailed view. In both views, use only `has_more` to decide whether to continue. Do not fetch unrelated catalogs or jobs to find the last page.
- Report only the saved metadata and object selection returned. Full saved configuration is not exposed by `pipelines_get`. Use `pipelines_init` with a source and project only to inspect defaults for a new pipeline.

## Create a pipeline

1. Use `datasources_list` to resolve active source and destination IDs. Supaflow normally creates a pipeline project when a replication destination becomes active. After the saved connection test succeeds and the destination is active, fetch a fresh `projects_list` in the selected `workspace_id`. Read all `projects` pages using `limit`, `offset` and `total`. Match active projects of type `pipeline` by `destinationDatasourceId` equal to the destination UUID.
   - If the user specified a project, verify it matches. Resolve any mismatch before proceeding.
   - Otherwise reuse the sole eligible match, even with zero pipelines. If several match, show their names and IDs and ask which to use.
   - If none match, check workspace, readiness and access, then refresh once. A failed or incomplete lookup never justifies creation.
   - Only create a missing or intentionally separate project with explicit approval of its name and destination. Verify the saved project's destination ID.
2. Traverse `pipelines_list` before preparing a new pipeline. Detect duplicates using `sourceDatasourceId` and `destinationDatasourceId`. If one exists, show it and its selected objects; ask whether to use/edit it or intentionally create a separate pipeline. Never silently rename or duplicate after a constraint error.
3. Resolve the pipeline name and ensure the source catalog has been discovered. Read it with `datasources_catalog(refresh: false)`; any refresh requires separate authorization and job monitoring.
4. Call `pipelines_prepare_create(source, project)`. The result is a short-lived signed plan, not a file on the user's machine. Present the actual `config`, `object_count_total`, `objects_preview`, and `object_preview_truncated` values.
5. Ask for config changes and represent approved changes in `config_patch`. Re-present the full final configuration after edits. If a custom prefix looks misspelled, confirm it explicitly. Prefix changes are allowed only while a pipeline is draft; after activation, the existing prefix is retained.
6. Ask whether to select all discovered objects or a subset. For all, use `object_selection: { "mode": "all" }` even if the preview is truncated. For a subset, treat the answer as an include list, not an exclude list. Page `datasources_catalog` to resolve exact `fully_qualified_name` values outside the preview; never invent names or ask the user to open nonexistent plan files.
7. Show the final name, workspace, source, destination/project, actual config plus patch, and object scope. Obtain explicit final approval; a config edit or object-selection answer alone is not creation approval.
8. Call `pipelines_create_from_plan` with `plan_id`, name, `config_patch`, object scope, and `confirmed: true` only after that final approval. Do not reuse an expired or different-user/workspace plan; prepare and review a fresh plan if required.
9. Reread `pipelines_get` and the complete selected-object pages. If verification fails, report creation as unverified rather than repeating it. Do not automatically sync or schedule the new pipeline.

## Edit and delete

- For an authorized state change, read `pipelines_get`. Use `pipelines_enable` to resume an inactive pipeline or `pipelines_disable` to pause an active one. Verify the state by ID. Neither request authorizes a sync or cancellation of a running job.
- Before `pipelines_edit`, follow [edit authorization](../using-supaflow/safety.md#edit-authorization), read the target, show the exact supported patch, obtain authorization for those changes, and reread metadata. Do not claim to verify full saved config when the get result lacks it.
- For selection changes, read the exact pipeline and call `pipelines_schema_list` with `with_fields: true` on every page. Include `all: true` for additions. For each selected object, identify its saved exclusions or the explicit value `fields: null` or `fields: []`. If the `fields` key is missing, retry that page once. If still missing, report the object and stop before preview or approval.
- Verify each proposed addition by exact `fully_qualified_name` and `selected: false` before previewing the diff or asking for approval. Report existing selections as unchanged. If a match is missing or ambiguous, stop and ask for clarification without refreshing the catalog.
- Show the verified selection diff, preserving unrelated fields. Obtain approval before `pipelines_schema_select` or `pipelines_schema_add`. After saving, reread the complete selected-object pages to verify the change.
- Before `pipelines_delete`, show the exact name/ID and scope, explain the deletion, and obtain explicit confirmation immediately before the call. Verify the live deleted state or complete inventory; do not mistake a missing first-page entry for deletion.
- For project deletion, resolve the project ID and type with `projects_list`. Match `projectId` across all `pipelines_list` pages and check against `pipelineCount`. Stop if the scope is uncertain. Show the project and pipelines that will be soft-deleted. Obtain explicit confirmation immediately before `projects_delete`. Check the returned ID and deleted state, then verify the project is absent from a complete `projects_list` result.

## Run one normal sync and monitor

1. Read `pipelines_get` and resolve the exact pipeline in the chosen workspace. A clear user request to run that pipeline with a normal sync authorizes one run; otherwise ask for the intended run.
2. Call `pipelines_sync` once with `identifier`, `workspace_id`, `full_resync: false`, and `reset_target: false`. Do not edit config, expand object scope, or change schedules as part of a normal sync.
3. Capture `job_id` from the enqueue response. Follow the monitoring steps in `supaflow-jobs` for that same ID through the final summary.
4. If the response is ambiguous, reconcile with `jobs_list(pipeline_id)` before any further mutation. Do not blindly repeat the sync or switch to a second execution surface.
5. A failed terminal job is a completed monitoring task, not a successful sync. Report the actual root-cause message; do not retry until the cause and the user's next action are clear.

For `full_resync: true` or `reset_target: true`, explain cursor reset and target-table destruction, confirm the exact pipeline/scope immediately before the call, and require full resync for target reset. Never turn these flags on as an automatic failure-recovery step.

Prefer the reviewed plan above. Direct `pipelines_create` is available only when the complete structured configuration and object selection are already known. Resolve the same project, check duplicates, present the actual configuration and scope, obtain explicit final approval and verify the result. Never use direct creation to bypass an expired plan or retry an uncertain mutation.

If the service reports destination schema reuse, show the schema and conflicting connector type. Set `confirm_schema_reuse` only after the user approves sharing that schema.
