// Offline JSON-RPC fixture for the real Inspector. One process per CLI request.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.argv[2];
const responses = JSON.parse(readFileSync(join(dir, 'responses.json'), 'utf8'));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id == null) continue;
  const key = method === 'tools/call' ? params.name : method;
  if (method === 'tools/call') appendFileSync(join(dir, 'calls.txt'), key + '\n');
  const result = method === 'initialize' ? {
    protocolVersion: params.protocolVersion,
    capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
    serverInfo: { name: 'restricted-fixture', version: '1' },
  } : responses[key];
  console.log(JSON.stringify({ jsonrpc: '2.0', id,
    ...(result ? { result } : { error: { code: -32601, message: 'Unknown method' } }),
  }));
}
