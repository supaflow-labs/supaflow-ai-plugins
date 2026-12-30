---
name: supaflow-code-jobs
description: Inspect, monitor, diagnose, or cancel a Supaflow job using local CLI-backed MCP or CLI in local Codex.
---

# Local jobs

Read [entry rules](../using-supaflow-code/SKILL.md) and [setup](../using-supaflow-code/setup.md). Reuse the exact job ID returned by the triggering operation. For validation, use `models_validate(mode="poll")` with the exact `job_id` on the same model and match the editing revision, check ID and job ID. Name every check sharing the job before cancelling. For a published metric, use `query_results` with the exact job ID. Stop if the matching status is unavailable.

For ordinary jobs, poll `jobs_status` or `supaflow jobs status <id> --summary --json`, not full job details. Follow the user's monitoring time limit; if observation must stop, report the last actual state and ID rather than claiming completion. Do not invent a job ID from a pipeline or schedule ID.

Read `job.id`, `job.status`, `job.statusMessage`, and `job.updatedAt` from `jobs_status`. Terminal statuses include `completed`, `completed_with_warning`, `failed`, `cancelled`, `timed_out`, and `skipped`; stop polling on all of them. A skipped job is not a successful sync. Retrieve `jobs_get` once terminal for `execution_duration_ms`, `ended_at`, `job_response`, and `object_details`. Report returned metrics only. Per-object names use `fully_qualified_source_object_name`; metrics use stage-specific fields such as `ingestion_metrics.output_row_count`.

For failure diagnosis, resolve the full job UUID first. For a name or truncated ID, identify the matching run with `jobs_list` filtered by `status=failed` or `supaflow jobs list --filter status=failed --json` in the intended workspace. Use `jobs_logs` or `supaflow jobs logs <job-uuid> --json` and inspect `message` and `response`. The logs result reports job state in `status`. If the response is empty, check `status_message` with `supaflow jobs status <job-uuid> --json`. Redact credential-shaped data and do not dump full logs into chat.

Shell polling must use `job_status`/`poll_status`, never zsh's read-only `status` variable. Do not repeat a sync to keep monitoring. Stop on permanent/auth errors; reconcile uncertain outcomes before retrying operations.

For cancellation, require the actual local `jobs_cancel` capability or CLI command help. Match the exact job ID with a fresh status read in the intended workspace using the appropriate tool above. Continue only for `queued`, `picked`, or `running`. Explain the job and impact, obtain immediate explicit confirmation, cancel once, and re-read status. A tool permission prompt alone is not cancellation confirmation. Do not cancel a terminal or inaccessible job.
