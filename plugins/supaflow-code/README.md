# Supaflow Code for local Codex

GitHub-installed local CLI workflows and CLI-backed stdio MCP. Use the separate hosted **Supaflow** plugin for browser chat. This package is not a public-directory submission and does not configure hosted OAuth.

## Enable access before local login

An organization administrator or personal-account owner must select the intended account and open [Settings > Admin > API Access](https://app.supa-flow.io/settings/api-access). Check **Enable API access**. For browser login, select **Supaflow CLI** under **OAuth applications**. For key-based access, select **Allow API keys** instead. Click **Save API Access Changes**, review the permissions, then click **Save access settings**. Access is off by default, including for administrators. Browser OAuth does not require an API key.

To create a key after granting key-based access, open [Settings > API Keys](https://app.supa-flow.io/settings/api-keys). Existing keys also need this permission. Local stdio MCP reuses the CLI login. Selecting hosted **Claude** or **ChatGPT** does not authorize local access. Key-based login works independently of CLI OAuth.

On access denial, have the user or their administrator check the active account and saved permissions before reconnecting. Never change access settings automatically, request credentials in chat, or switch authentication methods to work around a denial. Existing agent identities and dashboard-issued OTP enrollment/recovery remain independent of these settings; CLI-managed operations still need permitted CLI authentication. See the [API access guide](https://www.supa-flow.io/docs/settings/api-keys#enable-api-access-first).

## Install

Install Node.js 20+ and the Supaflow CLI 0.13.0+ separately. Dependency installation requires the user's approval. Docker is needed only for local private-agent operations, not ordinary pipeline operations. Python is not required by this package's setup check.

```bash
npm install -g "@getsupaflow/cli@>=0.13.0"
supaflow auth status
```

Plain status is offline. When supported, `supaflow auth status --verify` shows the organization name and ID and checks access to the selected workspace. If the installed CLI lacks verified identity or purge checks, update it and reopen the local MCP session before using those features.

If needed, run `supaflow auth login` in your own terminal. CLI 0.8.0+ opens browser login with PKCE. Review the account, organization, and permissions in the browser. API keys remain optional for headless use through `SUPAFLOW_API_KEY`; never enter credentials into an AI conversation. Existing API-key logins work only while API access and API keys remain enabled. Older CLI releases may still prompt for a key; upgrade to CLI 0.13.0 or newer. Then run `supaflow workspaces select` and verify the selected workspace.

```bash
codex plugin marketplace add https://github.com/supaflow-labs/supaflow-ai-plugins.git
codex plugin add supaflow-code@supaflow
```

Open a fresh **local Codex session** after installation. The client must be able to resolve `supaflow` on its PATH. The package launches `supaflow mcp` as `supaflow-local`; do not also register a manual server with that name. If an earlier manual registration exists, inspect it and ask the user which installation to retain; never remove it automatically.

Ask: “Check my local Supaflow CLI, selected workspace, and Docker readiness. Explain what is needed to deploy a private agent; ask before making changes.”

The entry skill reads the setup gate before operations. There is no SessionStart hook, automatic dependency installation, login, workspace switch, Docker start, or permission preapproval. Run `node scripts/check-setup.mjs` from this package directory for an optional offline check. Add `--agent` to check Docker client and daemon availability.

For semantic models and published metrics, add `--semantic`. The general CLI minimum alone does not guarantee support. This checks the installed CLI's help for draft decisions and revision-pinned metric queries without submitting a job. Verify the requested tool in the current MCP session separately. The setup helper cannot verify remote access or permissions.

Local CLI authentication and selected-workspace state are independent of the hosted plugin's OAuth connection. Verify both when switching editions. Missing local tools do not authorize falling back to a hosted tool with the same operation name.

## Verification

From the repository root, run the packaging validator and `node --test scripts/test-supaflow-code.test.mjs`. Offline checks use fake executables and do not log into Supaflow or operate Docker. A real install, MCP discovery, and read-only workspace check in local Codex are still required before claiming live verification.

See [the Supaflow CLI guide](https://www.supa-flow.io/docs/cli) for CLI prerequisites and configuration. Use the bundled build-supaflow-connector skill for Python SDK source and structured destination development. Check the installed CLI for the destination template and local suites before using them.
