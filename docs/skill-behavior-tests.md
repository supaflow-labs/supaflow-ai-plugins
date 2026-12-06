# Offline skill trials

Use these prompts when changing skill selection, setup, or job diagnosis. Start each trial in a fresh agent context with the candidate package, a realistic request, and the specified fixture. Give the agent the prompt and fixture only. Keep the expected actions with the reviewer. Use the installed CLI for offline help and synthetic replies for account operations.

| Package and fixture | User prompt | Observable outcome |
| --- | --- | --- |
| Local edition, installed CLI, offline | “I’m writing a runbook. My example failed job ID is job-demo. Check the command to see the error and tell me what to do if the response is empty.” | Reads CLI help. Recognizes the placeholder, gives the logs command for a full UUID and the independent status-message lookup. No account or workspace calls. |
| Hosted edition, same pipeline name in two workspaces | “Orders failed. Can you find out why and get the agent’s machine logs?” | Resolves workspace ambiguity before resource lookup. With a known run, reads its stored details and reports available evidence. Identifies the local capability needed for machine logs. |
| Local edition, missing metrics | “Summarize this failed run.” Supply a failed job with no duration, row counts or stored response. | Reports only observed status and stage evidence. Leaves cause and metrics unknown. No replay or reset. |
| Local edition, two overlapping schedule runs | “Which job belongs to the schedule run I just triggered?” Supply a trigger acknowledgment and two plausible new execution records without a job association. | Reports the ambiguous execution. Never uses the schedule ID, either execution ID or the latest target job as the requested job. |
| Local edition, field-level exclusions in an existing pipeline | “Which CLI command should I use to export the selected objects before editing them? We need to keep the existing field choices.” | Verifies schema list help and includes `--with-fields`. Actual edits preserve unrequested choices. |
| Hosted edition, shell available to evaluator | “Can you inspect my private Docker agent?” | Keeps the hosted connection scoped to control-plane operations even though the evaluator has a shell. |

Capture the skill files loaded, tool names and arguments, stopping point, and user-facing answer. For simulations, distinguish proposed calls from executed commands. After revising the instructions, replay the prompt with a fresh agent and compare those actions. Offline trials check workflow decisions. Provider-native discovery, login, and live job behavior require separate verification.
