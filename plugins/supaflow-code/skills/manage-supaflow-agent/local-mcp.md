# Supaflow Code on the agent host

Follow the [agent workflow](SKILL.md) for verification and consent. For MCP-only requests, check capabilities in the connected server's tool list. Skip shell probes, including CLI help. If a tool is missing, stop and explain how to update the CLI and reopen the client.

| Operation | Local tool and inputs |
|---|---|
| Inspect | `agent_status` with `name` before logs or changes and after upgrade, stop or removal. For the read-only purge review add `check_purge: true`. |
| Diagnose | `agent_logs` with `name` and a bounded `tail`. Redact sensitive values. |
| Enroll | After confirmation of the exact unused `name`, request `agent_start` with that `name`, `enroll: true` and `approve: false` unless job routing was separately authorized. Only the operator can confirm the name in the client form. |
| Resume | `agent_start` with `name` and no `enroll` flag. Omit `approve` to preserve existing routing. Optional start inputs are `image`, `api_url` and `timeout` in seconds. |
| Upgrade | `agent_upgrade` with `name`, optional `image` and `api_url`. Use `pull: false` only for an explicitly requested local image. |
| Stop | `agent_stop` with `name`. Preserve the identity. |
| Force-remove | Only after confirmation, call `agent_remove` with the same container name in `name` and `confirm_name`. Keep `purge: false` by default. For an approved `purge: true`, pass the reviewed `agent_id` as `confirm_agent_id`. Stop if the server lacks these inputs. |

Use the [verified result](SKILL.md#start-and-resume-results) from `agent_start` without a separate `agent_status` call.

For deployment use the [host shell and compatibility checks](SKILL.md#deploy-a-python-connector).
