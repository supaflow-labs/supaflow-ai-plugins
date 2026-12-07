import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const fixtureRef = 'fd1e611c5d0654393acf1ebcf7bd9998693ac691';
export const modelPath = 'models/marts/orders.sql';
export const commands = [
  'parse',
  'list',
  'compile',
  'seed',
  'run',
  'test',
  'snapshot',
  'build',
  'docs_generate',
  'source_freshness',
  'show',
];

export function verifyResults(command, result, namespace) {
  const nodes = result.nodes;
  if (namespace) {
    const text =
      result.logs?.find((entry) =>
        entry.file.endsWith('-' + command + '-dbt.log'),
      )?.content || '';
    assert(
      text.includes('dbt=1.12.5') && text.includes('sqlserver=1.12.1'),
      command + ' adapter versions',
    );
    const warningLines = text
      .split(/\r?\n/)
      .filter((line) => /\bWARN(?:ING)?\b/i.test(line));
    for (const line of warningLines) {
      const expected =
        (/cumulative_revenue/.test(line) && /OSI/.test(line)) ||
        /\bWARN=0\b/.test(line) ||
        (command === 'source_freshness' &&
          /raw_(orders|stores)\b/.test(line)) ||
        (command === 'snapshot' && /Nothing to do/.test(line));
      assert(expected, command + ' produced an unclassified fixture warning');
    }
    if (command === 'compile') {
      for (const resource of [
        '13 models',
        '6 seeds',
        '27 data tests',
        '3 unit tests',
        '6 sources',
        '6 semantic models',
        '3 saved queries',
      ])
        assert(
          text.includes(resource),
          'compiled fixture contains ' + resource,
        );
    }
    if (command === 'list')
      assert(text.includes('jaffle_shop.marts.orders'), 'list includes orders');
    if (command === 'snapshot')
      assert(
        !nodes.length && text.includes('Nothing to do'),
        'documented empty snapshot',
      );
    if (command === 'compile' || command === 'docs_generate')
      assert.equal(nodes.length, 46, command + ' resource count');
    if (command === 'seed') {
      assert.equal(
        nodes.reduce((count, n) => count + n.adapter_response.rows_affected, 0),
        153864,
      );
      assert(
        text.includes(namespace + '_raw.raw_orders'),
        'isolated seed namespace',
      );
    }
    if (command === 'run')
      assert(text.includes(namespace + '.orders'), 'isolated model namespace');
  }
  if (command === 'compile')
    assert(
      [...nodes, ...(result.compiled ?? [])].some(
        (n) => n.unique_id.endsWith('.orders') && n.compiled_sql,
      ),
    );
  if (command === 'test') {
    assert.equal(new Set(nodes.map((n) => n.unique_id)).size, 30);
    assert.equal(nodes.length, 30);
    assert.equal(
      nodes.filter((n) => n.unique_id.startsWith('unit_test.')).length,
      3,
    );
    assert.equal(
      nodes.filter((n) => n.unique_id.startsWith('test.')).length,
      27,
    );
    assert(
      nodes.every(
        (n) => n.status === 'pass' && n.failures === 0 && n.unique_id,
      ),
    );
  }
  if (command === 'run' || command === 'seed') {
    assert.equal(nodes.length, command === 'run' ? 13 : 6);
    assert(nodes.every((n) => n.status === 'success'));
  }
  if (command === 'build') {
    assert.equal(nodes.length, 52);
    assert.equal(
      nodes.filter((n) => ['success', 'pass'].includes(n.status)).length,
      49,
    );
    assert(
      nodes
        .filter((n) => !['success', 'pass'].includes(n.status))
        .every((n) => n.status === 'no-op'),
    );
    assert.deepEqual(
      nodes
        .filter((n) => !['success', 'pass'].includes(n.status))
        .map((n) => n.unique_id.split('.')[0]),
      Array(3).fill('saved_query'),
    );
  }
  if (command === 'source_freshness') {
    assert.equal(result.freshness?.length, 6);
    assert.equal(result.freshness.filter((n) => n.status === 'pass').length, 4);
    assert.deepEqual(
      result.freshness
        .filter((n) => n.status === 'warn')
        .map((n) => n.unique_id.split('.').pop())
        .sort(),
      ['raw_orders', 'raw_stores'],
    );
  }
  if (command === 'show') {
    assert.equal(result.preview?.model.path, modelPath);
    assert.equal(result.preview?.rows.length, 100);
    assert.equal(result.preview?.limit, 100);
  }
}

async function waitForJob(call, jobId) {
  const end =
    Date.now() + Number(process.env.SUPAFLOW_JOB_TIMEOUT_MS || 3600000);
  while (Date.now() < end) {
    const { job } = await call('jobs_status', { id: jobId });
    const status = job.status.toLowerCase();
    if (status === 'completed') return;
    if (
      [
        'failed',
        'cancelled',
        'error',
        'aborted',
        'timed_out',
        'skipped',
        'completed_with_warning',
      ].includes(status)
    )
      throw Error('Fixture job ' + jobId + ' ' + status);
    await delay(3000);
  }
  throw Error('Timed out waiting for ' + jobId);
}

export async function runDbtSdlc(call, fixture, log = console.log, resume) {
  const projectId = process.env.SUPAFLOW_DBT_RESUME_PROJECT_ID;
  const importId = process.env.SUPAFLOW_DBT_RESUME_IMPORT_JOB_ID;
  assert(
    Boolean(projectId) === Boolean(importId),
    'Resuming requires both the fixture project and import job IDs',
  );
  const previousProject =
    resume ||
    (projectId ? { project_id: projectId, import_job_id: importId } : null);
  const project =
    previousProject || (await call('dbt_projects_import', fixture));
  const { project_id, import_job_id } = project;
  log('import', project_id, import_job_id);
  await waitForJob(call, import_job_id);
  const saved = await call('dbt_projects_get', { project_id });
  assert.equal(saved.project.target_namespace, fixture.target_namespace);
  for (let offset = 0; ; offset += 200) {
    const listing = await call('dbt_projects_list', { limit: 200, offset });
    if (listing.projects.some((project) => project.id === project_id)) break;
    assert(
      listing.has_more && listing.projects.length === 200,
      'imported project is discoverable',
    );
  }

  const logs = await call('jobs_logs', { id: import_job_id });
  const progress = (logs.job ?? logs).response;
  assert.equal(progress.job_metadata.resolved_commit_sha, fixtureRef);
  assert.equal(progress.job_metadata.revision, 1);
  for (const stage of [
    'resolve_dependencies',
    'install_dependencies',
    'publish_source',
  ]) {
    assert(
      progress.steps.some(
        (s) => s.step_name === stage && s.step_status === 'completed',
      ),
      'import stage ' + stage,
    );
  }
  const tree = await call('dbt_files_list', { project_id });
  assert.equal(tree.revision, 1);
  assert(tree.files.some((f) => f.path === modelPath));
  const config = await call('dbt_files_get', {
    project_id,
    path: 'dbt_project.yml',
  });
  assert(config.content.includes('jaffle_shop'));
  const existing = previousProject
    ? (await call('dbt_runs_list', { project_id })).jobs
    : [];
  if (previousProject)
    assert(
      existing.some((job) => job.id === import_job_id),
      'Import job must belong to this fixture project',
    );
  for (const command of commands) {
    const args = { project_id, command };
    if (['seed', 'run', 'build'].includes(command)) args.full_refresh = true;
    const previous = [];
    for (const job of existing.filter((job) => job.job_command === command)) {
      if (job.job_status === 'failed') {
        const { job: receipt } = await call('jobs_status', { id: job.id });
        if (receipt.statusMessage === 'Timed out waiting for a transformation runtime slot') {
          log('slot timeout before execution', command, job.id);
          continue;
        }
      }
      previous.push(job);
    }
    assert(previous.length <= 1, 'Ambiguous job history for ' + command);
    const { job_id } = previous.length
      ? { job_id: previous[0].id }
      : command === 'show'
        ? await call('dbt_preview', { project_id, model_path: modelPath })
        : await call('dbt_execute', args);
    log(previous.length ? 'reused' : 'queued', command, job_id);
    await waitForJob(call, job_id);
    const result = await call('dbt_run_results', {
      job_id,
      include_logs: true,
    });
    assert.equal(result.job_id, job_id);
    verifyResults(command, result, fixture.target_namespace);
    if (command === 'docs_generate') {
      const docs = await call('dbt_docs_get', {
        project_id,
        job_id,
        model_path: modelPath,
      });
      assert.equal(docs.model.name, 'orders');
      assert(docs.model.columns.length > 0);
      const graph = await call('dbt_lineage', { project_id, job_id });
      assert(graph.edges.length > 0);
      const catalog = await call('dbt_catalog', { project_id, job_id });
      assert.equal(catalog.publication.job_id, job_id);
      assert(Array.isArray(catalog.catalogs));
      assert(
        Object.values(catalog.publication.models).some(
          (model) => model.path === modelPath,
        ),
      );
    }
    log('passed', command);
  }
  const history = await call('dbt_runs_list', { project_id });
  assert(
    commands.every((cmd) =>
      history.jobs.some((job) => job.job_command === cmd),
    ),
  );
  if (process.env.SUPAFLOW_DBT_GIT_BRANCH) {
    await verifyGitAuthoring(
      call,
      project_id,
      process.env.SUPAFLOW_DBT_GIT_BRANCH,
      process.env.SUPAFLOW_DBT_GIT_ACCOUNT_ID,
      log,
    );
  }
}

// All remote writes are confined to a new explicitly selected fixture branch.
export async function verifyGitAuthoring(
  call,
  project_id,
  name,
  credential_id,
  log = console.log,
) {
  assert(name.startsWith('supaflow/'), 'Select a disposable supaflow/ branch');
  const gitStatus = () =>
    call('dbt_git_status', {
      project_id,
      ...(credential_id ? { credential_id } : {}),
    });
  const queue = async (tool, input) => {
    const { job_id } = await call(tool, { project_id, ...input });
    log('authoring queued', tool, input.command ?? '', job_id);
    await waitForJob(call, job_id);
    log('authoring completed', tool, input.command ?? '', job_id);
    return job_id;
  };
  let status = await gitStatus();
  const repository = new URL(status.repository.remote_url);
  assert.equal(repository.hostname, 'github.com');
  assert.equal(
    repository.pathname.replace(/\.git$/, ''),
    '/pungaa/jaffle_shop_sqlserver',
  );
  assert.notEqual(name, status.repository.default_branch);
  assert(!status.branches.some((branch) => branch.name === name));
  if (credential_id)
    assert(
      status.credentialGate.compatibleAccounts.some(
        (account) => account.id === credential_id,
      ),
    );
  await queue('dbt_git_branch', { name, status_token: status.statusToken });
  status = await gitStatus();
  assert.equal(status.branch.name, name);
  await call('dbt_git_switch', {
    project_id,
    name,
    expected_revision: status.branch.workspace_revision,
    binding_sha256: status.repository.binding_sha256,
  });
  log('authoring completed', 'dbt_git_switch');
  let { revision, files } = await call('dbt_files_list', { project_id });
  const path = 'models/sdlc_probe.sql';
  const schemaPath = 'models/sdlc_probe.yml';
  const discardPath = 'models/sdlc_discard_probe.sql';
  assert(
    !files.some((file) => [path, schemaPath, discardPath].includes(file.path)),
  );
  async function save(path, content) {
    const result = await call('dbt_files_save', {
      project_id,
      path,
      content,
      expected_revision: revision,
    });
    assert(result.revision > revision);
    revision = result.revision;
    assert.equal(
      (await call('dbt_files_get', { project_id, path })).content,
      content,
    );
    log('authoring verified', 'dbt_files_save', path);
  }
  const sql = 'select cast(1 as int) as probe_id\n';
  await save(discardPath, sql);
  function reviewedChanges(status, paths) {
    assert.deepEqual(
      status.changedFiles.map((f) => f.path).sort(),
      [...paths].sort(),
    );
    return status.changedFiles.map((f) => ({
      path: f.path,
      kind: f.workingBlobSha256 ? 'upsert' : 'delete',
      expected_working_blob_sha256: f.workingBlobSha256,
      expected_head_blob_sha256: f.headBlobSha256,
    }));
  }
  status = await gitStatus();
  await queue('dbt_git_discard', {
    status_token: status.statusToken,
    changes: reviewedChanges(status, [discardPath]),
  });
  ({ revision, files } = await call('dbt_files_list', { project_id }));
  assert(!files.some((file) => file.path === discardPath));
  await save(path, sql);
  await save(
    schemaPath,
    'version: 2\nmodels:\n  - name: sdlc_probe\n    columns:\n      - name: probe_id\n        data_tests: [unique, not_null]\n',
  );
  status = await gitStatus();
  assert.equal(
    (
      await call('dbt_git_diff', {
        project_id,
        path,
        status_token: status.statusToken,
      })
    ).workingContent,
    sql,
  );
  log('authoring verified', 'dbt_git_diff', path);
  for (const command of ['compile', 'run', 'test', 'docs_generate']) {
    const job_id = await queue('dbt_execute', {
      command,
      select: ['sdlc_probe'],
    });
    if (command === 'test') {
      const { nodes } = await call('dbt_run_results', { job_id });
      assert.equal(nodes.length, 2);
      assert(
        nodes.every(
          (n) => n.status === 'pass' && n.failures === 0 && n.compiled_sql,
        ),
      );
    }
    if (command === 'docs_generate') {
      const docs = await call('dbt_docs_get', {
        project_id,
        model_path: path,
        job_id,
      });
      const edited = await call('dbt_docs_save', {
        project_id,
        model_path: path,
        job_id,
        expected_revision: docs.revision,
        description: 'SQL Server lifecycle fixture.',
        columns: { probe_id: 'A single fixture identifier.' },
      });
      assert(edited.revision > docs.revision);
      const read = await call('dbt_files_get', { project_id, path: docs.path });
      assert(read.content.includes('A single fixture identifier.'));
      log('authoring verified', 'dbt_docs_save', docs.path);
    }
  }
  status = await gitStatus();
  const previewJob = await queue('dbt_preview', { model_path: path });
  const preview = (await call('dbt_run_results', { job_id: previewJob }))
    .preview;
  assert.equal(preview.model.path, path);
  assert.deepEqual(preview.columns, ['probe_id']);
  assert.deepEqual(preview.rows, [[1]]);
  if (!credential_id) return;
  await queue('dbt_git_commit', {
    credential_id,
    status_token: status.statusToken,
    changes: reviewedChanges(status, [path, schemaPath]),
    message: 'test: verify dbt lifecycle on SQL Server',
  });
  status = await gitStatus();
  assert.equal(status.branch.name, name);
  assert.equal(status.changedFiles.length, 0);
  await queue('dbt_git_push', {
    credential_id,
    status_token: status.statusToken,
  });
  status = await gitStatus();
  await queue('dbt_git_pull', {
    credential_id,
    status_token: status.statusToken,
  });
  status = await gitStatus();
  assert(
    status.branch.remote_head_sha &&
      status.branch.local_head_sha === status.branch.remote_head_sha,
  );
}
