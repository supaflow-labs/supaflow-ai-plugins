---
name: setup
description: Get started with the hosted Supaflow connection and workspace
argument-hint: "[workspace-name]"
---

# Set up Supaflow

Follow the bundled [hosted onboarding skill](../supaflow-setup/SKILL.md) to verify the account, resolve the intended workspace, and inspect available connections. Use the host's skill invocation tool if available. Follow the [workspace gate](../using-supaflow/SKILL.md#connection-and-workspace-gate). Check `auth_status` and `workspaces_list` before calling `datasources_list` with the resolved `workspace_id`. Never ask for credentials in chat. Use only connected Supaflow tools. Never substitute a shell or local agent.

Keep setup read-only. Connecting an account or running setup grants no permission to change resources, test connections, or run pipelines.
