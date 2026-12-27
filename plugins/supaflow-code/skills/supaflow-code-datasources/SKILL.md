---
name: supaflow-code-datasources
description: Configure, test, enable, disable or delete Supaflow datasources and inspect or refresh catalogs using the local CLI-backed MCP server or CLI in local Codex.
---

# Local datasources

Read [entry rules](../using-supaflow-code/SKILL.md) and [setup](../using-supaflow-code/setup.md). Use local tools, not hosted response contracts.

Discover existing connections with `datasources_list` or use `datasources_get` for a known identifier. CLI list responses contain `data`, `total`, `limit`, `offset`. Page broad scans rather than assuming the default first 25 items is exhaustive. Use `connectors_list` for the authenticated connector inventory and `docs` for connector prerequisites.

## Create or edit

For creation, use `datasources_init` or `supaflow datasources init` for connector-specific properties. Do not run init to inspect an existing datasource.

For edits, the CLI replaces the config object. Export the full configuration with `datasources_get(output_file:...)` or `supaflow datasources get <identifier> --output <path>`. Preserve unchanged `enc:` values. Never reconstruct a partial config, display encrypted values or print the file. Resolve the local path before writing and avoid overwriting unrelated work.

Have the user configure secrets locally. Review the target workspace, role and non-secret settings and obtain approval. For a self-contained file, use `datasources_create` or `datasources_edit` with the file path in `from_file`. Include the identifier for edits. For shell variables, follow the handoff below.

### PEM keys, multiline JSON and shell variables

Each env value must fit on one line. Quotes are literal. Never ask for secrets in chat, read the key file or send credentials through MCP. Have the user set the actual connector field to an unquoted reference, for example `privateKey=${PRIVATE_KEY}`. On rotation replace only that field's value. Base64 is only for fields that expect a file upload.

The running MCP server cannot see later exports in the user's terminal. Do not run this create or edit through MCP or your own shell. Have the user verify the account and workspace and run the chosen command in the same terminal that sets the variable. This POSIX shell example limits the export to the create operation.

```sh
(
  PRIVATE_KEY="$(cat "/path/to/key.pem")" && [ -n "$PRIVATE_KEY" ] || exit 1
  export PRIVATE_KEY
  supaflow --workspace "<workspace-id>" datasources create --from "<file>"
)
```

For an edit, replace the create line with `supaflow --workspace "<workspace-id>" datasources edit "<identifier>" --from "<file>"`. After the user confirms completion, verify the saved ID and state with `datasources_get` or locate it with `datasources_list`. Never repeat an uncertain write.

## Verify the result

Creation saves a draft and waits for its connection test. On failure, keep the saved ID. Edit its settings or retry the saved test by ID with `datasources_test` when authorized. Wait for the result instead of creating another connection.

Supaflow normally creates a pipeline project when a replication destination becomes active. For a follow-up pipeline, [look up the project again](../supaflow-code-pipelines/SKILL.md) using the saved destination ID. Do not create a project as part of datasource setup.

Disabled connections save edits without testing. For other connections a failed test leaves the saved settings unchanged.

## Catalog and lifecycle

Read existing discovery with `datasources_catalog`. Export with `output_file` or CLI `--output` to receive file metadata and counts. Objects live in the file as an array with `fully_qualified_name`, `selected` and `fields`. Do not apply hosted catalog pagination. For diagnostics, report safe names, connector types, states and redacted errors.

- Use `datasources_refresh` only for authorized rediscovery. It waits for completion. Reserve `datasources_reset_catalog` for recovery. Explain the temporary pause, preserved selections and possible cursor, type or schema changes. Obtain explicit confirmation immediately before reset and verify restoration and affected selections afterward.
- Check current state with `datasources_get`. For an authorized change use `datasources_disable` on an active connection or `datasources_enable` on an inactive one. Never enable a draft to bypass a failed test. Verify the new state by ID.
- Explain that `datasources_delete` also deletes dependent projects and pipelines. Show the exact scope, obtain explicit confirmation immediately before deletion and verify the result.
