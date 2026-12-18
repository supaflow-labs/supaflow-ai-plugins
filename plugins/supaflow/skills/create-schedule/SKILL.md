---
name: create-schedule
description: Create a recurring Supaflow schedule through hosted MCP
argument-hint: "[pipeline-and-frequency]"
---

# create-schedule

This is a hosted-MCP workflow, not a local command. Follow [the connection and workspace gate](../using-supaflow/SKILL.md) and [safety rules](../using-supaflow/safety.md), then read [supaflow-schedules](../supaflow-schedules/SKILL.md).

**First turn is read-only.** Follow the schedule creation steps through the proposal. Ask for explicit final approval and end the turn. Never call `schedules_create` until a later user reply approves the proposal. Do not automatically run the schedule.

Use only the actual Supaflow connector tools, passing the resolved `workspace_id` on every scoped call. If the connection or required capability is unavailable, stop and guide the user to the connector UI or Supaflow dashboard. Do not use a shell or local-agent fallback.
