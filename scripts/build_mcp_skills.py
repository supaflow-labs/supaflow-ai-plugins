"""Build the hosted and local MCP catalogs from the reviewed plugin Markdown."""

import argparse
import json
import re
from pathlib import Path

from build_openai_submission import HOSTED_SKILLS, ROOT, TASK_SKILLS
from validate import CODE_SKILLS, EXPECTED_MCP_URL

SOURCES = {
    "hosted": ("supaflow", HOSTED_SKILLS, "using-supaflow", ("safety.md", "response-contracts.md")),
    "local": ("supaflow-code", CODE_SKILLS, "using-supaflow-code", ("setup.md",)),
}
SIBLING = re.compile(r"\[([^\]]+)\]\(\.\./([a-z0-9-]+)/([\w.-]+)(#[\w-]+)?\)")


def read(folder: Path, name: str, filename: str) -> str:
    path = folder / name / filename
    if not path.is_file() or path.resolve() != path:
        raise ValueError(f"Expected a regular skill file: {path}")
    return path.read_text(encoding="utf-8")


def portable(text: str, surface: str) -> str:
    """Remove routes and diagnostics only available in the installed plugin."""
    if surface == "hosted":
        # Keep the public package pinned. DEV and production serve the same
        # catalog, including the entry gate embedded in each hosted task.
        text = text.replace(f"the hosted Supaflow connection at `{EXPECTED_MCP_URL}`.",
                            "the verified Supaflow connection for the requested environment. "
                            "Never switch endpoints to resolve an access or tool error.")
        text = re.sub(r" For Python connector development or private-agent operations, .*", "", text)
        text = re.sub(r"^\| .*?\]\(\.\./(?:build-supaflow-connector|manage-supaflow-agent)/.*\n",
                      "", text, flags=re.M)
        text = re.sub(r" Use the bundled agent skill for these requests\..*", "", text)
        return re.sub(r"^If the user explicitly asks to manage a private agent .*",
                      "Keep hosted onboarding read-only.", text, flags=re.M)
    text = re.sub(r"^- For diagnostics, `node <plugin-root>.*\n", "", text, flags=re.M)
    return (text.replace("Use this GitHub-installed edition", "Use this local MCP server")
            .replace("the package's `supaflow-local`", "this server's")
            .replace("in local Codex", "on the local machine")
            .replace("local Codex", "local"))


def catalog(surface: str) -> dict[str, str]:
    package, names, entry, references = SOURCES[surface]
    folder = ROOT / "plugins" / package / "skills"
    docs = {name: portable(read(folder, name, "SKILL.md"), surface) for name in names}
    entry_body = docs[entry].split("---\n", 2)[2]
    # Each MCP skill has its own resource root. Give it the gate and safety
    # guidance it uses, without recursively copying the entire routing table.
    if surface == "hosted":
        intro, rest = entry_body.split("## Route the request")
        boundaries = rest.split("## Operation boundaries")[1].split("## Author and test a dbt model")[0]
        gate = intro + "## Operation boundaries" + boundaries
    else:
        intro, rest = entry_body.split("## Work with a dbt project")
        gate = intro + "## Safety and execution" + rest.split("## Safety and execution")[1]

    shared = {f: portable(read(folder, entry, f), surface) for f in references}
    files = {}
    for name in sorted(names):
        resources = {"SKILL.md": docs[name]}
        if name == entry:
            resources.update(shared)
        if surface == "local" and name == "manage-supaflow-agent":
            resources["local-mcp.md"] = read(folder, name, "local-mcp.md")

        def link(match: re.Match) -> str:
            label, target, filename, anchor = match.groups()
            if target not in names:
                raise ValueError(f"Unavailable skill: {target}")
            if target == entry:
                if filename == "SKILL.md":
                    filename = "entry.md"
                    resources[filename] = gate
                else:
                    resources[filename] = shared[filename]
            elif filename != "SKILL.md":
                raise ValueError(f"Unknown reference: {target}/{filename}")
            elif name in TASK_SKILLS and target.startswith("supaflow-"):
                filename = f"{target}.md"
                resources[filename] = docs[target].split("---\n", 2)[2].lstrip()
            else:
                # Other skills are separate client actions, never ../ paths.
                return f"`{target}`" if label == target else f"{label} (`{target}`)"
            return f"[{label}]({filename}{anchor or ''})"

        while resources:
            filename, body = resources.popitem()
            key = f"{name}/{filename}"
            if key not in files:
                files[key] = SIBLING.sub(link, body)
    return files


def export(surface: str, path: Path, write: bool = False) -> None:
    content = json.dumps(catalog(surface), ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    if write:
        if path.is_symlink():
            raise ValueError(f"Refusing to overwrite a symlink: {path}")
        path.write_text(content, encoding="utf-8")
    elif path.read_bytes() != content.encode():
        raise ValueError(f"Stale {surface} MCP catalog: {path}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("surface", choices=SOURCES)
    parser.add_argument("path", type=Path)
    parser.add_argument("--write", action="store_true", help="Refresh the generated JSON instead of checking it")
    args = parser.parse_args()
    export(args.surface, args.path, args.write)
