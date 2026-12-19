---
name: supaflow-code-schedules
description: Inspect, create, edit, enable, disable, delete or run Supaflow schedules and resolve executions to jobs using local CLI-backed MCP or CLI in local Codex.
---

# Local schedules

Read [entry rules](../using-supaflow-code/SKILL.md) and [setup](../using-supaflow-code/setup.md). Resolve the target and check `schedules_list` before changes. Read current schema/help for supported target types and flags. Local schedule fields include `cron_schedule`, `timezone`, `target_type` and `target_id`. Do not invent a target name field.

For creation, ask for missing cadence and timezone, show the resolved target, cron, timezone and intended timing, then obtain approval before `schedules_create`. Do not silently use the host timezone or run the schedule after creation. Verify the saved schedule with a read.

`schedules_run` or `supaflow schedules run` can acknowledge a trigger without returning an underlying pipeline job. Read `schedules_history` for the matching execution, identify its target/job using returned history, and poll that actual job through the jobs skill. Never pass a schedule ID or execution ID to `jobs_status`, or rerun a schedule just to obtain a job ID. If correlation is ambiguous or no job is available, report that state and ask rather than monitoring an unrelated run. Failed/skipped executions may never create a pipeline job.

For authorized changes, use `schedules_edit` with only changed fields and at most one replacement target. Use `schedules_disable` to pause future runs or `schedules_enable` to resume them. Neither triggers an immediate run. Before `schedules_delete`, explain which future runs will stop and obtain immediate explicit confirmation. Verify each change by ID in `schedules_list`.

Cron executes in UTC. Convert the requested local time and weekday to UTC before creating or editing a schedule. The timezone option controls display. For DST-observing zones, confirm the seasonal behavior of a fixed UTC schedule.
