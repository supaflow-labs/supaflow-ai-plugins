"""Portable Code package validation, including intentionally broken fixtures."""
import json
import shutil
import tempfile
import unittest
from pathlib import Path

import yaml

from validate import ROOT, validate_code_package


class CodePackageTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.package = Path(self.directory.name) / "supaflow-code"
        shutil.copytree(ROOT / "plugins/supaflow-code", self.package)

    def test_complete_portable_package_and_yaml_skill_discovery(self):
        validate_code_package(self.package)
        names = set()
        for path in (self.package / "skills").glob("*/SKILL.md"):
            frontmatter = yaml.safe_load(path.read_text().split("---\n", 2)[1])
            self.assertEqual(frontmatter["name"], path.parent.name)
            self.assertIsInstance(frontmatter["description"], str)
            self.assertTrue(frontmatter["description"].strip())
            names.add(frontmatter["name"])
        self.assertEqual(len(names), 7)

    def test_public_build_and_deploy_skills_match_and_are_reachable(self):
        for name in ("build-supaflow-connector", "manage-supaflow-agent"):
            relative = Path("skills") / name / "SKILL.md"
            self.assertEqual((self.package / relative).read_bytes(),
                             (ROOT / "vendors/openai" / relative).read_bytes())
        agents = (self.package / "skills/manage-supaflow-agent/SKILL.md").read_text()
        entry = (self.package / "skills/using-supaflow-code/SKILL.md").read_text()
        self.assertIn("../manage-supaflow-agent/SKILL.md", entry)
        self.assertIn("Wait for a separate user reply", agents)
        self.assertIn("local-mcp.md", agents)
        reference = Path("skills/manage-supaflow-agent/local-mcp.md")
        self.assertFalse((ROOT / "plugins/supaflow" / reference).exists())
        local = (self.package / reference).read_text()
        for operation in ("status", "logs", "start", "stop", "upgrade", "remove"):
            self.assertIn(f"`agent_{operation}`", local)
        self.assertIn("purge: false", local)
        for field in ("enroll: true", "approve: false", "check_purge: true", "confirm_name", "confirm_agent_id"):
            self.assertIn(field, local)
        self.assertNotIn("outside this package's current scope", agents)

    def test_local_agent_actions_use_the_shared_consent_and_status_contract(self):
        skill = self.package / "skills/manage-supaflow-agent"
        workflow = (skill / "SKILL.md").read_text()
        reference = (skill / "local-mcp.md").read_text()
        self.assertNotIn("--confirm-enrollment", workflow + reference)
        self.assertIn("agent_registration_status", workflow)
        self.assertIn("approval_granted_by_request", workflow)
        self.assertIn("can_receive_jobs", workflow)
        self.assertIn("reason", workflow)
        self.assertRegex(reference, r"MCP-only.*tool list.*Skip shell probes")
        self.assertRegex(reference, r"`agent_start` without a separate `agent_status` call")
        self.assertIn("SKILL.md#start-and-resume-results", reference)
        self.assertIn("### Start and resume results", workflow)

    def test_local_setup_distinguishes_workspace_access_from_intended_target(self):
        skills = self.package / "skills"
        setup = (skills / "using-supaflow-code/setup.md").read_text()
        self.assertIn("successful scoped read verifies access", setup)
        for field in ("verify: true", "auth status --verify --json", "organization_name",
                      "organization_id", "created_by_user_id", "workspace_status: accessible"):
            self.assertIn(field, setup)
        self.assertIn("Stop on a mismatch or ambiguity", setup)
        self.assertIn("user's explicit choice", setup)
        self.assertIn("Recheck the effective ID", setup)
        self.assertIn("Never use a write to test access", setup)
        self.assertIn("Stop on authentication, authorization or transport failure", setup)
        for domain in ("datasources", "pipelines", "jobs", "schedules"):
            with self.subTest(domain=domain):
                workflow = (skills / f"supaflow-code-{domain}/SKILL.md").read_text()
                self.assertIn("(../using-supaflow-code/setup.md)", workflow)
                self.assertNotRegex(workflow, r"auth_status|workspaces_list|supaflow (auth status|workspaces list)")
        reference = (skills / "manage-supaflow-agent/local-mcp.md").read_text()
        self.assertIn("(SKILL.md)", reference)
        self.assertNotIn("supaflow auth status", reference)

    def test_cancellation_keeps_a_scoped_job_read_and_user_consent(self):
        jobs = (self.package / "skills/supaflow-code-jobs/SKILL.md").read_text()
        self.assertIn("fresh status read in the intended workspace", jobs)
        self.assertIn("immediate explicit confirmation", jobs)
        self.assertIn("cancel once, and re-read status", jobs)
        self.assertIn("Do not cancel a terminal or inaccessible job", jobs)

    def test_both_dbt_workflows_wait_for_scratch_and_resolve_linked_account(self):
        for skill in [self.package / "skills/using-supaflow-code/SKILL.md",
                      ROOT / "plugins/supaflow/skills/using-supaflow/SKILL.md"]:
            workflow = skill.read_text()
            self.assertIn("poll the returned `init_job_id`", workflow)
            self.assertIn("credentialGate.selectedCredentialId", workflow)
            self.assertIn("credentialGate.compatibleAccounts[].id", workflow)

    def test_missing_agent_skill_is_rejected(self):
        (self.package / "skills/manage-supaflow-agent/SKILL.md").unlink()
        with self.assertRaises(ValueError):
            validate_code_package(self.package)

    def test_missing_local_agent_contract_is_rejected(self):
        (self.package / "skills/manage-supaflow-agent/local-mcp.md").unlink()
        with self.assertRaises(ValueError):
            validate_code_package(self.package)

    def test_remote_mcp_is_rejected(self):
        (self.package / "mcp.json").write_text(json.dumps({"mcpServers": {"supaflow": {"url": "https://app.supa-flow.io/mcp"}}}))
        with self.assertRaises(ValueError):
            validate_code_package(self.package)

    def test_hosted_binding_is_rejected(self):
        (self.package / ".app.json").write_text('{}')
        with self.assertRaises(ValueError):
            validate_code_package(self.package)

    def test_claude_hook_is_rejected(self):
        (self.package / "hooks").mkdir()
        with self.assertRaises(ValueError):
            validate_code_package(self.package)


if __name__ == "__main__":
    unittest.main()
