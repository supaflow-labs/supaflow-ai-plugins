"""Offline regressions for the public OpenAI update archive."""

import copy
import json
import re
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from build_openai_submission import ROOT, build, source_files, validate_bundle
from sync_hosted_skills import sync


class SubmissionBundleTests(unittest.TestCase):
    def setUp(self):
        self.files = source_files()

    def alter_manifest(self, change):
        manifest = json.loads(self.files["plugin.json"])
        change(manifest)
        self.files["plugin.json"] = json.dumps(manifest).encode()

    def test_final_zip_contains_the_shared_skill_and_no_private_bindings(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = build(Path(directory))
            with ZipFile(archive) as bundle:
                files = {name: bundle.read(name) for name in bundle.namelist()}
                self.assertEqual(files, self.files)
                self.assertEqual([p for p in files if p.startswith("skills/build-supaflow-connector/")],
                                 ["skills/build-supaflow-connector/SKILL.md"])
                self.assertIn(b"../build-supaflow-connector/SKILL.md", files["skills/using-supaflow/SKILL.md"])
                self.assertIn(b"../manage-supaflow-agent/SKILL.md", files["skills/using-supaflow/SKILL.md"])
                self.assertIn("skills/manage-supaflow-agent/SKILL.md", files)
                manifest = validate_bundle(files)
                self.assertEqual(manifest["version"], "1.3.9")
                listing = manifest["extensions"]["com.openai"]["interface"]
                self.assertEqual(listing["displayName"], "Supaflow Data")
                self.assertEqual(listing["developerName"], "Supaflow, LLC")
                self.assertEqual(listing["shortDescription"], "Build data pipelines with AI")
                self.assertIn("your infrastructure", listing["longDescription"])
                self.assertIn("Orders API", listing["longDescription"])
                self.assertIn("workspaces", listing["defaultPrompt"][0])
                self.assertIn("connections", listing["defaultPrompt"][0])
                for prompt in listing["defaultPrompt"]:
                    self.assertNotRegex(prompt, r"(?i)\b(CLI|Docker|shell)\b")
                self.assertEqual(files["assets/logo.png"], (ROOT / "vendors/openai/assets/logo.png").read_bytes())

    def test_zip_matches_hosted_codex_tree(self):
        hosted = ROOT / "plugins/supaflow"
        with tempfile.TemporaryDirectory() as directory:
            with ZipFile(build(Path(directory))) as archive:
                actual = {p: archive.read(p) for p in archive.namelist() if p.startswith("skills/")}
            expected = {p.relative_to(hosted).as_posix(): p.read_bytes()
                        for p in (hosted / "skills").rglob("*") if p.is_file()}
            self.assertEqual(actual.keys(), expected.keys())
            for path, data in expected.items():
                self.assertEqual(actual[path], data, path)

    def test_cross_checkout_drift_is_detected_without_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            claude = Path(directory)
            hosted = claude / "plugins/supaflow"
            (hosted / ".claude-plugin").mkdir(parents=True)
            (hosted / ".claude-plugin/plugin.json").write_text("{}")
            sync(claude, write=True)
            sync(claude)
            task = hosted / "skills/create-pipeline/SKILL.md"
            task.write_bytes(task.read_bytes() + b"unexpected change")
            with self.assertRaisesRegex(ValueError, "Shared skill drift.*create-pipeline"):
                sync(claude)
            self.assertTrue(task.read_bytes().endswith(b"unexpected change"))
            task.unlink()
            with self.assertRaisesRegex(ValueError, "Shared skill drift"):
                sync(claude)
            sync(claude, write=True)
            (hosted / "skills/extra.md").write_text("unexpected")
            with self.assertRaisesRegex(ValueError, "Unexpected Claude files"):
                sync(claude)

    def test_shared_task_routes_and_authorization(self):
        for name in ("check-job", "create-datasource", "create-pipeline", "create-schedule",
                     "delete-pipeline", "edit-datasource", "edit-pipeline", "explain-job-failure",
                     "sync-pipeline"):
            task = self.files[f"skills/{name}/SKILL.md"]
            self.assertIn(b"../using-supaflow/SKILL.md", task)
            self.assertIn(b"../using-supaflow/safety.md", task)
            self.assertIn(b"workspace_id", task)
        self.assertIn(b"read-only", self.files["skills/setup/SKILL.md"])
        self.assertIn(b"explicit final approval", self.files["skills/create-schedule/SKILL.md"])
        self.assertIn(b"explicit confirmation immediately before", self.files["skills/delete-pipeline/SKILL.md"])

    def test_tasks_and_references_cannot_drift(self):
        for path in ("skills/create-schedule/SKILL.md", "skills/using-supaflow/safety.md",
                     "skills/using-supaflow/response-contracts.md"):
            with self.subTest(path=path):
                changed = {**self.files, path: self.files[path] + b"extra instructions"}
                with self.assertRaisesRegex(ValueError, "Shared skill drift"):
                    validate_bundle(changed)
                del changed[path]
                with self.assertRaises(ValueError):
                    validate_bundle(changed)

    def test_onboarding_reference_resolves_to_a_packaged_skill(self):
        manifest = validate_bundle(self.files)
        path = manifest["extensions"]["com.openai"]["onboardingSkill"]
        self.assertIn(path.removeprefix("./"), self.files)
        del self.files["skills/setup/SKILL.md"]
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_onboarding_is_self_contained_and_read_only(self):
        setup = self.files["skills/setup/SKILL.md"].decode()
        self.assertIn('argument-hint: "[workspace-name]"', setup)
        self.assertIn(b"(../setup/SKILL.md)", self.files["skills/using-supaflow/SKILL.md"])
        self.assertNotIn("skills/supaflow-setup/SKILL.md", self.files)
        for path, body in self.files.items():
            if path.endswith(".md"):
                self.assertNotIn(b"supaflow-setup", body, path)
        self.assertLess(setup.index("`auth_status`"), setup.index("`workspaces_list`"))
        self.assertLess(setup.index("`workspaces_list`"), setup.index("`datasources_list`"))
        for guard in ("Never substitute a shell", "match is ambiguous",
                      "Do not create a replacement workspace", "Complete pagination",
                      "Do not automatically test or refresh", "Do not collect passwords",
                      "Do not infer source or destination roles", "Zero linked pipelines"):
            self.assertIn(guard, setup)

    def test_setup_owns_account_guidance_and_links_shared_workspace_rules(self):
        setup = self.files["skills/setup/SKILL.md"].decode()
        entry = self.files["skills/using-supaflow/SKILL.md"].decode()
        self.assertIn("https://app.supa-flow.io/settings/api-access", setup)
        self.assertNotIn("https://app.supa-flow.io/settings/api-keys", setup)
        for label in ("Enable API access", "OAuth applications", "ChatGPT", "Claude"):
            self.assertIn(f"**{label}**", setup)
        self.assertLess(setup.index("Save API Access Changes"), setup.index("Save access settings"))
        self.assertNotIn("Enable API access", entry)
        self.assertIn("../setup/SKILL.md#enable-hosted-access-before-connecting", entry)
        self.assertIn("../using-supaflow/SKILL.md#connection-and-workspace-gate", setup)
        for guard in ("stop all tool calls", "ask the user to choose", "stop and report the mismatch",
                      "verified `user_id`", "`organization_id`", "`organization_name`", "workspace name and ID",
                      "Name, Connector and State", "one read-only next step", "response-contracts.md#pagination"):
            self.assertIn(guard, setup)
        for guard in ("`workspace_id`", "`workspaces_list`", "discard cached IDs", "Never search multiple workspaces"):
            self.assertIn(guard, entry)

    def test_schedule_creation_requires_a_separate_reply(self):
        task = self.files["skills/create-schedule/SKILL.md"].decode()
        workflow = self.files["skills/supaflow-schedules/SKILL.md"].decode()
        self.assertIn("../supaflow-schedules/SKILL.md", task)
        self.assertIn("First turn is read-only", task)
        for body in (task, workflow):
            self.assertLess(body.index("end the turn"), body.index("`schedules_create`"))
            self.assertIn("later user reply", body)
        self.assertIn("question is not approval", workflow)
        self.assertIn("revised proposal and wait again", workflow)

    def test_reversible_edit_and_preview_permissions_are_distinct(self):
        safety = self.files["skills/using-supaflow/safety.md"].decode()
        self.assertIn("## Edit authorization", safety)
        self.assertIn("authorizes that edit without another confirmation", safety)
        self.assertIn("Do not test or save until a later user reply approves that diff", safety)
        for skill in ("edit-datasource", "edit-pipeline", "supaflow-datasources", "supaflow-pipelines"):
            self.assertIn(b"../using-supaflow/safety.md#edit-authorization",
                          self.files[f"skills/{skill}/SKILL.md"], skill)

    def test_pipeline_preview_routes_to_catalog_verification_before_selection_writes(self):
        task = self.files["skills/edit-pipeline/SKILL.md"].decode()
        self.assertIn("../supaflow-pipelines/SKILL.md#edit-and-delete", task)
        edit = self.files["skills/supaflow-pipelines/SKILL.md"].decode().split("## Edit and delete")[1]
        preview = edit[:edit.index("`pipelines_schema_select`")]
        for evidence in ("`pipelines_schema_list`", "`all: true`", "`fully_qualified_name`", "`selected: false`"):
            self.assertIn(evidence, preview)

    def test_packaged_monitoring_contract_includes_all_terminal_states(self):
        skill = self.files["skills/supaflow-jobs/SKILL.md"].decode()
        terminal_clause = re.search(r"Terminal states are ([^.]+)\.", skill)
        self.assertIsNotNone(terminal_clause)
        self.assertEqual(set(re.findall(r"`([^`]+)`", terminal_clause.group(1))), {
            "completed", "completed_with_warning", "failed", "cancelled", "skipped", "timed_out",
        })

    def test_invalid_or_missing_onboarding_reference_is_rejected(self):
        for path in (None, "./skills/missing/SKILL.md", "../setup/SKILL.md", "/skills/setup/SKILL.md", "https://example.com/setup"):
            with self.subTest(path=path):
                self.files = source_files()
                self.alter_manifest(lambda m: m["extensions"]["com.openai"].update(onboardingSkill=path))
                with self.assertRaises(ValueError):
                    validate_bundle(self.files)
        self.files = source_files()
        self.alter_manifest(lambda m: m["extensions"]["com.openai"].pop("onboardingSkill"))
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_listing_uses_the_chatgpt_landing_page(self):
        for field in ("homepage", "websiteURL"):
            with self.subTest(field=field):
                self.files = source_files()
                target = lambda m: m if field == "homepage" else m["extensions"]["com.openai"]["interface"]
                self.alter_manifest(lambda m: target(m).update({field: "https://www.supa-flow.io"}))
                with self.assertRaises(ValueError):
                    validate_bundle(self.files)

    def test_missing_skill_fails_instead_of_silently_shipping_mcp_only(self):
        del self.files["skills/using-supaflow/SKILL.md"]
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_unreviewed_connector_edits_and_internal_files_are_rejected(self):
        path = "skills/build-supaflow-connector/SKILL.md"
        self.files[path] += b"extra instructions"
        with self.assertRaisesRegex(ValueError, "digest"):
            validate_bundle(self.files)
        self.files = source_files()
        self.files["skills/build-supaflow-connector/references/CONNECTOR_DOCS_MARKETING.md"] = b"internal"
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_agent_skill_edits_require_a_new_pin(self):
        self.files["skills/manage-supaflow-agent/SKILL.md"] += b"extra instructions"
        with self.assertRaisesRegex(ValueError, "digest"):
            validate_bundle(self.files)

    def test_private_app_binding_is_excluded(self):
        self.files[".app.json"] = b'{}'
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_app_declaration_is_rejected_even_without_binding_file(self):
        for field in ("apps", "skills", "mcpServers", "interface"):
            with self.subTest(field=field):
                files = copy.deepcopy(self.files)
                manifest = json.loads(files["plugin.json"])
                manifest[field] = "./.app.json"
                files["plugin.json"] = json.dumps(manifest).encode()
                with self.assertRaises(ValueError):
                    validate_bundle(files)
        self.alter_manifest(lambda m: m["extensions"]["com.openai"].update(apps="./.app.json"))
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_old_app_update_cannot_change_endpoint_or_oauth(self):
        for change in ({"url": "http://localhost:3000/mcp"}, {"extensions": {"com.openai": {"auth": {"type": "oauth"}}}}):
            with self.subTest(change=change):
                files = copy.deepcopy(self.files)
                mcp = json.loads(files["mcp.json"])
                mcp["mcpServers"]["supaflow"].update(change)
                files["mcp.json"] = json.dumps(mcp).encode()
                with self.assertRaises(ValueError):
                    validate_bundle(files)

    def test_published_package_identity_is_preserved(self):
        self.alter_manifest(lambda m: m.update(name="supaflow"))
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_skill_frontmatter_is_parsed_as_yaml(self):
        path = "skills/using-supaflow/SKILL.md"
        self.files[path] = b'---\nname: other-skill\ndescription: test\n---\nBody\n'
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_unknown_hosted_tool_is_rejected(self):
        for name in ("setup", "using-supaflow", "create-schedule"):
            with self.subTest(skill=name):
                self.files = source_files()
                self.files[f"skills/{name}/SKILL.md"] += b'\nCall `agents_install`.\n'
                with self.assertRaisesRegex(ValueError, "unknown hosted tool"):
                    validate_bundle(self.files)

    def test_listing_limits_and_required_support_url(self):
        self.alter_manifest(lambda m: m["extensions"]["com.openai"]["interface"].update(shortDescription="x" * 31))
        with self.assertRaises(ValueError):
            validate_bundle(self.files)
        self.files = source_files()
        self.alter_manifest(lambda m: m["extensions"]["com.openai"]["interface"].pop("supportURL"))
        with self.assertRaises(ValueError):
            validate_bundle(self.files)

    def test_review_artifacts_are_not_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = build(Path(directory))
            original = archive.read_bytes()
            with self.assertRaises(FileExistsError):
                build(Path(directory))
            self.assertEqual(archive.read_bytes(), original)

if __name__ == "__main__":
    unittest.main()
