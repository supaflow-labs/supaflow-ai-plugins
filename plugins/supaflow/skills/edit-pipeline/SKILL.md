---
name: edit-pipeline
description: Edit a pipeline or its selected objects through hosted MCP
argument-hint: "[pipeline]"
---

# edit-pipeline

This is a hosted-MCP workflow, not a local command. Follow [the connection and workspace gate](../using-supaflow/SKILL.md) and [safety rules](../using-supaflow/safety.md), then read [supaflow-pipelines](../supaflow-pipelines/SKILL.md).

Follow [edit authorization](../using-supaflow/safety.md#edit-authorization). Do not substitute new-pipeline defaults for unavailable saved configuration.

Before previewing a selection change, call `pipelines_schema_list` with `with_fields: true` on every page. For additions, include `all: true` from the first call and [verify the exact catalog match](../supaflow-pipelines/SKILL.md#edit-and-delete).

- If the `fields` key exists, proceed. Both `fields: null` and `fields: []` are valid. Preserve the returned values and existing field exclusions.
- Only if an object omits the `fields` key, retry that page once with fields requested. If the key is still absent, stop without a diff, approval request or save.

For review before saving, show the verified diff and end the turn without testing or saving.

Use only the actual Supaflow connector tools, passing the resolved `workspace_id` on every scoped call. If the connection or required capability is unavailable, stop and guide the user to the connector UI or Supaflow dashboard. Do not use a shell or local-agent fallback.
