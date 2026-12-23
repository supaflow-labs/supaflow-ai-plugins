import { readFile } from 'node:fs/promises';
import { metricCalls, modelFixture, runModelAuthoring } from './model-authoring.mjs';
import { runHosted } from './test-hosted-mcp-oauth.mjs';
import { createCliCall, stdioClient } from './test-local-dbt-sdlc.mjs';

async function main(mode) {
  const fixture = modelFixture(mode);
  if (mode === 'hosted') return runHosted(fixture);

  const executable = process.env.SUPAFLOW_CLI_BIN || 'supaflow';
  const contract = JSON.parse(await readFile(new URL('../contracts/hosted-tools.json', import.meta.url), 'utf8'));
  const required = [...contract.authoringTools, ...metricCalls];
  const client = mode === 'stdio'
    ? await stdioClient(fixture.workspace, executable)
    : { call: createCliCall(fixture.workspace, executable, required) };
  try {
    if (mode === 'stdio') {
      const tools = await client.listTools();
      if (required.some(name => !tools.includes(name))) throw Error('Full model authoring access required');
    }
    await runModelAuthoring(client.call, fixture);
  } finally {
    client.close?.();
  }
}

main(process.argv[2]).catch(error => {
  console.error('FAIL ' + error.message);
  process.exitCode = 1;
});
