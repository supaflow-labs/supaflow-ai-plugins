---
name: check-job
description: Inspect a Supaflow job through hosted MCP
argument-hint: "[job-id-or-pipeline]"
---

# check-job

This is a hosted-MCP workflow, not a local command. Follow [the connection and workspace gate](../using-supaflow/SKILL.md) and [safety rules](../using-supaflow/safety.md), then read [supaflow-jobs](../supaflow-jobs/SKILL.md).

Resolve the exact job or latest job for the requested pipeline. For validation or published metrics, use the matching status read in the jobs skill and stop there. For ordinary jobs, use `jobs_status` for current status and `jobs_get` for terminal details. Report rows read and written independently from `job.job_response`. Preserve zero. For a missing or null count, say “unavailable”. Keep the summary factual and never infer how much data moved from the other count. Do not run a pipeline or count historical jobs as separate pipelines.

Use only the actual Supaflow connector tools, passing the resolved `workspace_id` on every scoped call. If the connection or required capability is unavailable, stop and guide the user to the connector UI or Supaflow dashboard. Do not use a shell or local-agent fallback.
