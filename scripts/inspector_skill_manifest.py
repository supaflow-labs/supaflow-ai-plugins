"""Derive Inspector expectations from the reviewed workflows without writing a catalog."""

import hashlib
import json
import re

import yaml

from build_mcp_skills import catalog


def workflow_tools(files, extra_guides=()):
    # A response table, YAML description or safety list alone isn't a workflow.
    bodies = [body.split("---\n", 2)[2] for path, body in files.items()
              if path.endswith("/SKILL.md")]
    bodies.extend(files[path] for path in extra_guides)
    return set(re.findall(r"`([a-z][a-z0-9_]*)(?=`|\()", "\n".join(bodies)))


def hosted_manifest():
    files = catalog("hosted")
    skills = {}
    for path, text in files.items():
        name, filename = path.split("/", 1)
        skill = skills.setdefault(name, {"uri": f"skill://{name}/SKILL.md", "resources": []})
        if filename == "SKILL.md":
            skill["frontmatter"] = yaml.safe_load(text.split("---\n", 2)[1])
        data = text.encode("utf-8")
        skill["resources"].append({
            "uri": f"skill://{path}",
            "size": len(data),
            "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
        })
    return {"skills": list(skills.values()), "workflowTools": sorted(workflow_tools(files))}


if __name__ == "__main__":
    print(json.dumps(hosted_manifest()))
