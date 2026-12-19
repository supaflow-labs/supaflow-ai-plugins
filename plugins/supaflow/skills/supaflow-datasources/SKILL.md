---
name: supaflow-datasources
description: Discover, configure, test, refresh, enable, disable or delete Supaflow datasources through hosted MCP. Use when the user asks about sources, destinations, connector types, credentials or discovered objects.
---

# Hosted datasources

First follow [the connection/workspace gate](../using-supaflow/SKILL.md), [safety rules](../using-supaflow/safety.md), and [response contracts](../using-supaflow/response-contracts.md). Every call below includes the resolved `workspace_id`.

## Discover and inspect

1. Use `datasources_list` before requesting new configuration. Page the inventory as documented; prefer `datasources_get` for a known identifier.
2. Show names, IDs, `connectorType`, `connectorName`, and `state` from the actual response. Use `connectors_list` for advertised connector capabilities. Group sources/destinations only when the connector capabilities or project/pipeline linkage support that classification; some connectors support both.
3. Read discovered objects with `datasources_catalog(identifier, refresh: false)` and page the results. Request `with_fields: true` only when needed. Ordinary inspection must not trigger discovery or catalog reset.

## Create and configure

1. Resolve the intended connection role from the request: `role: "SOURCE"` for a source or `role: "DESTINATION"` for a destination. If unclear, ask; do not infer the role from connector type. Call `datasources_init(connector, role)` to retrieve the connector properties and role defaults. Pass the same explicit role to `datasources_create`, including server-side-copy creation. Defaults apply only to omitted configuration properties; preserve explicit choices. If source discovery is explicitly disabled, explain that choice in the final review before creation. Use `docs` when available for connector-specific prerequisites; do not invent config properties.
2. Resolve non-secret properties and ask only for missing information. For credentials, direct the user to connector OAuth or the datasource form in `https://app.supa-flow.io`. Never request plaintext secrets in chat or MCP input.
3. If an accessible existing datasource can be copied and the user requests that copy, use `datasources_create` with `copy_from_identifier`. Otherwise use only a supported Supaflow encrypted-envelope flow. Do not invent envelope contents or copy another account's identifiers.
4. Show connector, name, destination/source role, non-secret changes, and the required saved connection test. Obtain explicit approval of the final creation configuration before `datasources_create`.
5. Capture the returned `test_job_id`, monitor it using the jobs skill, and reread `datasources_get`. Do not call the datasource ready until the live state and the saved connection test are successful.
6. Supaflow normally creates a pipeline project when a replication destination becomes active. For a subsequent pipeline, [refresh the project list and reuse the match](../supaflow-pipelines/SKILL.md). Do not create a project during datasource setup.
7. Before creating a pipeline, check the source catalog. If discovery is needed, explain it and obtain the user's authorization for `datasources_refresh` or `datasources_catalog(refresh: true)`; monitor the returned discovery job, then reread the catalog.

For edits, follow [edit authorization](../using-supaflow/safety.md#edit-authorization), read the current datasource, review the exact safe changes, use `datasources_edit` only with supported config values, and reread the saved datasource. The tool waits for the proposed settings to pass the connection test before saving. On test failure it leaves the edit unsaved. Disabled datasources save without a test. Credentials unavailable through a supported encrypted path must be edited in the dashboard; there is no local-file credential fallback.

## Test, maintenance, and deletion

- Read `datasources_get` before changing state. For an authorized change, use `datasources_disable` on an active connection or `datasources_enable` on an inactive one. Skip a change already in effect. Never activate a draft to bypass a failed test. Reread the same ID to verify state.
- `datasources_test` and `datasources_refresh` enqueue jobs; follow `jobs_status` then `jobs_get` for the returned ID. Failed tests must be diagnosed before retrying or creating dependent pipelines.
- `datasources_reset_catalog` is exceptional recovery, not ordinary discovery. Immediately confirm the exact datasource and maintenance impact. Poll `datasources_catalog_reset_status` until `catalog_reset.maintenance_active` is false, then reread the catalog and affected pipeline selections. A terminal job alone is insufficient.
- Before `datasources_delete`, resolve the target, explain the impact on dependent projects and pipelines, and obtain explicit confirmation immediately before the call. Verify the returned/live deletion state.
