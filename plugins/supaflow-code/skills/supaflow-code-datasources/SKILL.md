---
name: supaflow-code-datasources
description: Configure, test, enable, disable or delete Supaflow datasources and inspect or refresh catalogs using the local CLI-backed MCP server or CLI in local Codex.
---

# Local datasources

Read [entry rules](../using-supaflow-code/SKILL.md) and [setup](../using-supaflow-code/setup.md). Use local tools, not hosted response contracts.

Discover existing connections with `datasources_list` or use `datasources_get` for a known identifier. CLI list responses contain `data`, `total`, `limit`, `offset`. Page broad scans rather than assuming the default first 25 items is exhaustive. Use `connectors_list` for the authenticated connector inventory and `docs` for connector prerequisites.

For creation, use `datasources_init` or `supaflow datasources init` for connector-specific properties. Let the user configure secrets locally, never through chat. Review the role and non-secret settings and obtain approval before passing the prepared file path as `from_file` to `datasources_create`. Do not run init merely to inspect an existing datasource.

Creation saves a draft and waits for its connection test. On failure, keep the saved ID. Edit its settings or retry the saved test by ID with `datasources_test` when authorized. Wait for the result instead of creating another connection.

Supaflow normally creates a pipeline project when a replication destination becomes active. For a follow-up pipeline, [look up the project again](../supaflow-code-pipelines/SKILL.md) using the saved destination ID. Do not create a project as part of datasource setup.

For edits, the CLI replaces the config object. Export the existing env file with `datasources_get(output_file:...)` or `supaflow datasources get <identifier> --output <path>`, preserve unchanged encrypted values and pass its path to `datasources_edit` as `from_file`. Do not reconstruct a partial config or print the file. File writes need an explicitly resolved local path and must not overwrite unrelated work. Exported encrypted envelopes are still excluded from conversation output.

Read existing discovery with `datasources_catalog`. Export with `output_file` or CLI `--output` to receive file metadata and counts. Objects live in the file as an array with `fully_qualified_name`, `selected` and `fields`. Do not apply hosted catalog pagination. For diagnostics, report safe names, connector types, states and redacted errors.

- Use `datasources_refresh` only for authorized rediscovery. It waits for completion. Reserve `datasources_reset_catalog` for recovery. Explain the temporary pause, preserved selections and possible cursor, type or schema changes. Obtain explicit confirmation immediately before reset and verify restoration and affected selections afterward.
- Check current state with `datasources_get`. For an authorized change use `datasources_disable` on an active connection or `datasources_enable` on an inactive one. Never enable a draft to bypass a failed test. Verify the new state by ID.
- Explain that `datasources_delete` also deletes dependent projects and pipelines. Show the exact scope, obtain explicit confirmation immediately before deletion and verify the result.
