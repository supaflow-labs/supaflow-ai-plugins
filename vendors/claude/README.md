# Claude packaging

Use [supaflow-claude-plugin](https://github.com/supaflow-labs/supaflow-claude-plugin) for both Claude editions. The hosted package bundles `supaflow-workflow`, a safety reference and the hosted OAuth connection. The separate Supaflow Code package provides local CLI workflows, connector development and agent management.

Maintain detailed workflows in [the hosted skill tree](../../plugins/supaflow/skills) and [regenerate the hosted catalog](../../docs/plugin-skills.md#regenerate-and-verify). Clients with Skills over MCP can load those guides directly. [Keep the Claude fallback separate](../../docs/plugin-skills.md#protect-the-hosted-claude-package), including during directory review.
