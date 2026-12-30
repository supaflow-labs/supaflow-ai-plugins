"""Hosted and local MCP catalogs must be usable outside plugin directories."""

import json
import re
import tempfile
import unittest
from pathlib import Path

import yaml

import build_mcp_skills as build
from build_openai_submission import HOSTED_SKILLS, LOCAL_SKILLS, ROOT, TASK_SKILLS
from inspector_skill_manifest import workflow_tools
from validate import CODE_SKILLS


class McpSkillsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.hosted = build.catalog("hosted")
        cls.local = build.catalog("local")

    def test_semantic_routing_and_confirmation_boundaries(self):
        for docs, entry in [(self.hosted, "using-supaflow"), (self.local, "using-supaflow-code")]:
            text = docs[entry + "/SKILL.md"]
            metadata, _, body = text[4:].partition("---\n")
            for intent in ["semantic model authoring", "published business metrics", "job metrics", "dbt"]:
                self.assertIn(intent, metadata.lower())
                self.assertIn(intent, body.lower())
            for guard in ["Fields merge by name", "Other arrays replace", "Preserve unrelated decisions",
                          "billable jobs", "review_blocked", "failures is empty", "Never fall back",
                          "Stop for approval", "only when offered"]:
                self.assertIn(guard, text)
        setup = self.hosted["setup/SKILL.md"]
        self.assertIn("identity details are unavailable", setup)
        self.assertIn("Never use this fallback after an identity error", setup)

    def test_multiline_datasource_handoff_is_local_only(self):
        guide = self.local["supaflow-code-datasources/SKILL.md"]
        self.assertIn("privateKey=${PRIVATE_KEY}", guide)
        self.assertIn("export PRIVATE_KEY", guide)
        self.assertRegex(guide, r"(?i)never (?:ask for|read).*key file")
        self.assertRegex(guide, r"(?i)same terminal")
        self.assertRegex(guide, r"(?i)do not run .*MCP.*shell")
        self.assertIn("datasources create --from", guide)
        self.assertIn("datasources edit", guide)
        self.assertRegex(guide, r"(?i)after .*confirm.*`datasources_get`")
        self.assertNotIn("export PRIVATE_KEY", "\n".join(self.hosted.values()))

    def test_hosted_workflows_stay_on_the_selected_connection(self):
        # The same catalog is served on DEV and production. Its copied entry
        # gates must never direct a client to change environments.
        source = ROOT / "plugins/supaflow/skills/using-supaflow/SKILL.md"
        self.assertIn(build.EXPECTED_MCP_URL, source.read_text())
        for name in HOSTED_SKILLS:
            entry = "SKILL.md" if name == "using-supaflow" else "entry.md"
            gate = self.hosted[f"{name}/{entry}"].split("## Connection and workspace gate")[0]
            with self.subTest(name=name):
                self.assertNotIn("https://app.supa-flow.io/mcp", gate)
                self.assertRegex(gate, r"(?i)verified.*connection.*never switch")

    def test_model_review_keeps_proposals_and_permissions_separate(self):
        # A restricted editor may see only the authoring section. Keep the
        # comparison and permission checks there, independent of query access.
        text = self.hosted["using-supaflow/SKILL.md"]
        edit = text.split("## Edit a Catalog model\n")[1].split("\n## ")[0]
        self.assertRegex(edit, r"Auto Ontology.*Catalog")
        self.assertRegex(edit, r"(?i)compare.*datasets.*relationships.*editing_revision_id.*generation_id")
        self.assertRegex(edit, r"dataset\.field.*allowed_dimensions.*allowed_filters")
        self.assertRegex(edit, r"(?i)filter.*already.*breakdown.*never.*broaden")
        self.assertRegex(edit, r"(?i)never split.*Ossie.*Catalog")
        self.assertRegex(edit, r"binding_issues.*catalog_ids.*reviewed_catalog_ids.*binding_changes")
        self.assertRegex(edit, r"Only curated columns.*SQL and joins.*Stop if any dependency is uncertain")
        self.assertRegex(edit, r"(?i)ambiguous.*Review changed bindings")
        self.assertRegex(edit, r"(?i)next_cursor.*preview_cursor.*null.*final page.*approval.*REVIEW_CHANGED")
        self.assertRegex(edit, r"single item.*64 KiB.*own page.*truncates.*stop.*before confirming")
        self.assertRegex(edit, r"confirm=true.*omitting.*preview_cursor")
        self.assertNotRegex(edit, r"models_publish|models_validate|query_execute")
        self.assertRegex(edit, r"draft, publication and revert previews.*items.*verify section counts")
        self.assertLess(edit.index("next_cursor"), edit.index("ossie_yaml"))

    def test_semantic_guidance_survives_both_catalogs(self):
        # These named sections are also selected independently by the app.
        def section(text, heading):
            return text.split(f"## {heading}\n", 1)[1].split("\n## ", 1)[0]

        hosted = self.hosted["using-supaflow/SKILL.md"]
        local = self.local["using-supaflow-code/SKILL.md"]
        for heading in ("Answer a business question", "Validate a Catalog model", "Publish a Catalog model"):
            with self.subTest(heading=heading):
                self.assertEqual(section(hosted, heading), section(local, heading))
        query = section(hosted, "Answer a business question")
        self.assertRegex(query, r"`eq`.*scalar.*`in`.*100.*distinct.*same type")
        self.assertRegex(query, r"`gte`.*`lt`.*date.*timestamp")
        self.assertRegex(query, r"(?i)pin.*revision.*metric_query")
        self.assertNotRegex(query, r"models_|query_execute")
        validation = section(hosted, "Validate a Catalog model")
        self.assertRegex(validation, r"estimated_jobs.*sql_bytes.*SQL.*scanned.*credit")
        self.assertRegex(validation, r"first summary.*approval.*confirmation.*confirm=true.*omitting the cursor")
        self.assertRegex(validation, r"interrupted.*submitted job IDs.*poll.*fresh confirmation")
        self.assertRegex(validation, r"status_counts.*expires_at.*next_cursor.*preview_cursor.*null.*fresh poll")
        self.assertRegex(validation, r"private samples.*poll.*job_id.*this draft.*Omit `preview_cursor`.*all its checks")
        publish = section(hosted, "Publish a Catalog model")
        self.assertRegex(publish, r"(?i)revision.*publication_id.*historical")
        self.assertRegex(publish, r"(?i)fingerprint.*lookup.*unique")
        self.assertRegex(publish, r"(?i)same owner.*entire.*plan")
        self.assertRegex(publish, r"(?i)partial approval.*stop")

    def test_generated_review_survives_export_and_scoped_editor_extraction(self):
        sections = []
        for files, entry in [(self.hosted, "using-supaflow"), (self.local, "using-supaflow-code")]:
            text = files[entry + "/SKILL.md"]
            section = text.split("## Edit a Catalog model\n", 1)[1].split("\n## ", 1)[0]
            sections.append(section)
            # Restricted editors receive this section without the other guides.
            self.assertRegex(section, r"(?i)new dataset.*exact.*case.*name.*canonical_type.*precision.*scale")
            self.assertRegex(section, r"(?i)warehouse.*name alone.*never guess")
            self.assertRegex(section, r'models_get\(section="review"\).*metric_offers')
            self.assertRegex(section, r"`names`.*exact.*alias.*table name")
            self.assertRegex(section, r"alias.*multiple schemas.*referencing table")
            self.assertRegex(section, r'(?i)only.*review.*metrics.*`page`.*`next_page`.*`null`.*empty')
            self.assertRegex(section, r"(?i)decisions.*independently.*path.*alternative\.path")
            self.assertRegex(section, r"(?i)restart.*generation_id.*editing_revision_id")
            self.assertRegex(section, r"(?i)report.*metric_limit.*skipped")
            self.assertRegex(section, r"options\.confirmed.*after.*answers")
            self.assertIn('Only `section="review"` returns decisions', section)
            self.assertIn('`metrics_total`', section)
            self.assertRegex(section, r"Without `section`.*summary.*specify `section` with `names`.*metric_limit_total")
            self.assertRegex(section, r"add_dimensions.*entire.*reviewed")
            self.assertRegex(section, r"defer.*omit the whole decision")
            self.assertRegex(section, r"200 changes.*200 decisions.*fresh preview")
            self.assertRegex(section, r"decisions_before.*decisions_after.*only chang")
            self.assertRegex(section, r"field_set.*field_sets\[i\].*original inputs.*models_save_draft")
            self.assertRegex(section, r"allowed_filters.*inherit.*\[\].*disable")
            for field in ["metric_scope_losses", "reopened_dimensions"]:
                self.assertIn(field, section)
            self.assertIn("Impact Analysis", text)
            self.assertNotIn("dbt_lineage", section)
        # Transport-specific fallback for an oversized replacement import is
        # the sole difference. Keep the rest byte-identical, including guards.
        hosted, local = sections
        hosted_limit = "If the hosted request exceeds 4 MiB including JSON, use Catalog for the whole file."
        local_limit = "If the file is too large for the client, use Catalog or the local CLI’s `--ossie-file` for the whole file."
        self.assertIn(hosted_limit, hosted)
        self.assertIn(local_limit, local)
        self.assertEqual(hosted.replace(hosted_limit, local_limit), local)

    def test_cancel_uses_the_status_available_for_each_job(self):
        for files, entry, jobs in [(self.hosted, "using-supaflow", "supaflow-jobs"),
                                   (self.local, "using-supaflow-code", "supaflow-code-jobs")]:
            text = files[entry + "/SKILL.md"]
            validation = text.split("## Validate a Catalog model")[1].split("## ")[0]
            self.assertIn('models_validate(mode="poll")', validation)
            self.assertIn("editing revision, check ID and job ID", validation)
            self.assertNotIn("jobs_status", validation)
            self.assertIn("every check sharing the job", validation)
            rule = text.split("## Cancel a job")[1].split("## ")[0]
            for guard in ["queued", "picked", "running", "immediately before", "once", "verify"]:
                self.assertIn(guard, rule)
            guide = files[jobs + "/SKILL.md"]
            self.assertRegex(guide, r'models_validate\(mode="poll"\).*job_id.*every check sharing')
            for source in ["models_validate", "query_results", "jobs_status"]:
                self.assertIn(source, guide)
                self.assertIn(source, self.hosted["using-supaflow/safety.md"])

    def test_every_tool_has_a_workflow_on_its_own_server(self):
        hosted = set(json.loads((ROOT / "contracts/hosted-tools.json").read_text())["tools"])
        hosted.update(json.loads((ROOT / "contracts/hosted-tools.json").read_text())["authoringTools"])
        # The CLI waits for catalog restoration itself. Each server also tests
        # its generated catalog against its own actual tool registry.
        hosted_only = {"datasources_catalog_reset_status"}
        local_only = {
            "workspaces_select", "agent_status", "agent_logs", "agent_start", "agent_upgrade",
            "agent_stop", "agent_remove", "connectors_doctor", "connectors_init", "connectors_lock",
            "connectors_check", "connectors_test", "connectors_build", "connectors_manifest_check",
            "connectors_manifest_generate",
        }
        local = (hosted - hosted_only) | local_only
        for surface, files, expected, excluded in [
            ("hosted", self.hosted, hosted, local_only),
            ("local", self.local, local, hosted_only),
        ]:
            with self.subTest(surface=surface):
                local_guides = ("using-supaflow-code/setup.md", "manage-supaflow-agent/local-mcp.md")
                used = workflow_tools(files, local_guides if surface == "local" else ())
                self.assertFalse(expected - used, f"Missing {surface} guidance: {sorted(expected - used)}")
                self.assertFalse(excluded & used, f"Wrong server for {surface}: {sorted(excluded & used)}")

    def test_git_and_project_changes_keep_their_scope_and_confirmation(self):
        for files, entry, pipelines, project_id, count in [
            (self.hosted, "using-supaflow", "supaflow-pipelines", "projectId", "pipelineCount"),
            (self.local, "using-supaflow-code", "supaflow-code-pipelines", "project.id", "pipeline_count"),
        ]:
            with self.subTest(entry=entry):
                git = files[f"{entry}/SKILL.md"]
                self.assertRegex(git, r"`dbt_git_switch`.*`branch.workspace_revision`.*`repository.binding_sha256`")
                self.assertRegex(git, r"`dbt_git_diff`.*`path`.*`status_token`")
                self.assertRegex(git, r"`dbt_git_pull`.*`status_token`.*`credential_id`")
                self.assertRegex(git, r"Before `dbt_git_discard`[^.]*explicit confirmation")
                guide = files[f"{pipelines}/SKILL.md"]
                deletion = next(line for line in guide.splitlines() if "`projects_delete`" in line)
                self.assertIn(f"`{project_id}`", deletion)
                self.assertIn(f"`{count}`", deletion)
                self.assertRegex(deletion, r"`pipelines_list`.*explicit confirmation immediately before `projects_delete`")
                self.assertIn("`projects_list`", deletion.split("`projects_delete`")[1])

    def test_approved_inventory_and_standalone_references(self):
        self.assertNotIn("supaflow-workflow/SKILL.md", self.hosted, "Reserved for Claude's bundled fallback")
        for files, expected in [(self.hosted, HOSTED_SKILLS), (self.local, CODE_SKILLS)]:
            names = {key.split("/")[0] for key in files}
            self.assertEqual(names, expected)
            for name in names:
                text = files[f"{name}/SKILL.md"]
                header = yaml.safe_load(text.split("---\n", 2)[1])
                self.assertEqual(header["name"], name)
                self.assertTrue(header["description"].strip())
                self.assertLessEqual(set(header), {"name", "description", "argument-hint"})
            for key, body in files.items():
                with self.subTest(key=key):
                    self.assertRegex(key, r"^[a-z0-9-]+/[a-zA-Z0-9-]+\.md$")
                    self.assertNotIn("../", body)
                    for link in re.findall(r"\]\(([^)]+)\)", body):
                        if link.startswith("https://"):
                            continue
                        ref, _, anchor = link.partition("#")
                        target = key.split("/")[0] + "/" + ref if ref else key
                        self.assertIn(target, files.keys(), key)
                        if anchor:
                            headings = re.findall(r"^#+ (.+)$", files[target], re.M)
                            self.assertIn(anchor, [h.lower().replace(" ", "-") for h in headings], key)

    def test_hosted_tasks_retain_scope_and_approval_rules_without_local_routing(self):
        source = ROOT / "plugins/supaflow/skills/using-supaflow"
        for name in HOSTED_SKILLS:
            entry = "SKILL.md" if name == "using-supaflow" else "entry.md"
            self.assertIn("workspaces_list", self.hosted[f"{name}/{entry}"])
            for ref in ("safety.md", "response-contracts.md"):
                expected = (source / ref).read_text().replace("[Setup](../setup/SKILL.md)", "Setup (`setup`)")
                self.assertEqual(self.hosted[f"{name}/{ref}"], expected)
        for name in TASK_SKILLS - {"setup"}:
            self.assertRegex(self.hosted[f"{name}/SKILL.md"], r"\(supaflow-\w+\.md\)")
        self.assertIn("Keep setup read-only", self.hosted["setup/SKILL.md"])
        self.assertIn("dbt_git_discard", self.hosted["using-supaflow/SKILL.md"])
        for body in self.hosted.values():
            self.assertNotRegex(body, r"agent_start|bundled agent skill|bundled local skill")
            for local in LOCAL_SKILLS:
                self.assertNotIn(local, body)

    def test_local_guidance_works_without_codex_plugin_scripts(self):
        self.assertIn("separate user reply", self.local["manage-supaflow-agent/SKILL.md"])
        self.assertIn("approve: false", self.local["manage-supaflow-agent/local-mcp.md"])
        for body in self.local.values():
            self.assertNotRegex(body, r"Codex|plugin-root|check-setup.mjs")
        for name in CODE_SKILLS - LOCAL_SKILLS:
            self.assertIn("workspace_status", self.local[f"{name}/setup.md"])

    def test_schema_pagination_uses_only_the_schema_response(self):
        for path in ("supaflow-pipelines/SKILL.md", "edit-pipeline/supaflow-pipelines.md"):
            with self.subTest(path=path):
                guide = self.hosted[path]
                self.assertIn("Advance offset by limit while `has_more` is true", guide)
                self.assertIn("Do not fetch unrelated catalogs or jobs", guide)

    def test_schema_summaries_do_not_promise_a_field_selection(self):
        contracts = self.hosted["edit-pipeline/response-contracts.md"]
        schema = next(line for line in contracts.splitlines() if line.startswith("| `pipelines_schema_list`"))
        self.assertIn("`with_fields: true`", schema)
        local = self.local["supaflow-code-pipelines/SKILL.md"]
        self.assertIn("0.13.0 returns `fields: null` for both compact reads and empty lists", local)
        for guide, option in [(schema, "with_fields"), (local, "--with-fields")]:
            with self.subTest(option=option):
                self.assertRegex(guide, rf"(?i)without `{option}[^.\n]*omits `fields`")
                for value in ("`null`", "`[]`"):
                    self.assertIn(value, guide)
        pipelines = self.hosted["edit-pipeline/supaflow-pipelines.md"]
        self.assertRegex(pipelines, r"(?i)compact view cannot show .*exclusions")
        edit = pipelines.split("## Edit and delete")[1]
        # A client may load only the entry skill and skip the linked guide.
        entry = self.hosted["edit-pipeline/SKILL.md"]
        for guide in (entry, edit.split("`pipelines_schema_select`")[0], local):
            self.assertIn("`with_fields: true`", guide)
            self.assertIn("`all: true`", guide)
        for guide in (entry, edit):
            self.assertIn("`fields: null`", guide)
            self.assertIn("`fields: []`", guide)
        self.assertRegex(entry, r"(?is)omits the `fields` key.*retry.*stop.*save")

    def test_terminal_counts_are_available_without_reading_logs(self):
        contracts = self.hosted["check-job/response-contracts.md"]
        detail = next(line for line in contracts.splitlines() if line.startswith("| `jobs_get`"))
        jobs = self.hosted["supaflow-jobs/SKILL.md"]
        monitor = jobs.split("## Monitor an existing job")[1].split("## Diagnose failure")[0]
        for field in ("total_rows_source", "total_rows_destination"):
            for guide in (detail, monitor):
                self.assertIn(f"job.job_response.{field}", guide)
        self.assertIn("job.job_response", contracts.split("## Missing fields")[1])
        self.assertRegex(monitor, r"(?i)\bzero\b")
        self.assertRegex(monitor, r"(?i)\bunavailable\b")
        check = self.hosted["check-job/SKILL.md"]
        self.assertIn("job.job_response", check)
        self.assertRegex(check, r"(?is)missing.*unavailable")
        for line in monitor.split(". "):
            if "jobs_logs" in line:
                self.assertRegex(line, r"(?i)only for .*diagnos")
        for task in ("check-job", "sync-pipeline"):
            entry = self.hosted[f"{task}/SKILL.md"]
            self.assertIn("supaflow-jobs.md", entry)
            self.assertIn(monitor.strip(), self.hosted[f"{task}/supaflow-jobs.md"])
            self.assertNotIn("jobs_logs", entry)
        self.assertNotIn("jobs_logs", self.hosted["sync-pipeline/supaflow-pipelines.md"])
        for guide in (jobs.split("## Diagnose failure")[1], self.hosted["explain-job-failure/SKILL.md"]):
            self.assertIn("jobs_logs", guide)

    def test_both_catalog_checks_reject_drift_without_overwriting_servers(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "catalog.json"
            for surface, expected in [("hosted", self.hosted), ("local", self.local)]:
                with self.subTest(surface=surface):
                    build.export(surface, path, write=True)
                    actual = json.loads(path.read_text())
                    self.assertEqual(actual, expected)
                    build.export(surface, path)
                    actual[next(iter(actual))] += "unexpected change"
                    stale = json.dumps(actual, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
                    path.write_text(stale)
                    with self.assertRaisesRegex(ValueError, f"Stale {surface}"):
                        build.export(surface, path)
                    self.assertEqual(path.read_text(), stale)

    def test_sources_cannot_link_outside_the_skill_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            folder = root / "plugins/supaflow/skills"
            folder.mkdir(parents=True)
            (root / "SKILL.md").write_text("unlisted")
            (folder / "using-supaflow").symlink_to(root)
            with self.assertRaisesRegex(ValueError, "regular skill file"):
                build.read(folder, "using-supaflow", "SKILL.md")
