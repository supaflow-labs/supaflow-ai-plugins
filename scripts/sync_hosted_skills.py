"""Check or refresh the standalone Claude package from the hosted Codex tree."""

import argparse
from pathlib import Path

from build_openai_submission import SKILL_FILES, source_files, validate_bundle


def sync(claude: Path, write: bool = False) -> None:
    hosted = claude / "plugins/supaflow"
    if not (hosted / ".claude-plugin/plugin.json").is_file():
        raise ValueError(f"Missing Claude package in {claude}")
    files = source_files()
    validate_bundle(files)
    skills = hosted / "skills"
    if skills.is_symlink() or any(p.is_symlink() for p in skills.rglob("*")):
        raise ValueError("Refusing to sync through a symlink")
    actual = {p.relative_to(hosted).as_posix() for p in skills.rglob("*") if p.is_file()}
    if actual - SKILL_FILES:
        raise ValueError(f"Unexpected Claude files: {sorted(actual - SKILL_FILES)}")
    for name in sorted(SKILL_FILES):
        path = hosted / name
        if path.is_file() and path.read_bytes() == files[name]:
            continue
        if not write:
            raise ValueError(f"Shared skill drift: {path}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(files[name])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("claude", type=Path, help="Path to the supaflow-claude-plugin checkout")
    parser.add_argument("--write", action="store_true", help="Refresh the Claude hosted skills")
    args = parser.parse_args()
    sync(args.claude, args.write)
