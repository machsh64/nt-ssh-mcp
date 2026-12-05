#!/usr/bin/env node
/**
 * End-to-end smoke test for the MCP gateway.
 *
 *   MCP_URL=http://127.0.0.1:32604/mcp \
 *   NT_KEY=... NT_GROUPS=AG_... NT_ASSET=<asset id> \
 *   node scripts/mcp-smoke.mjs
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = process.env.MCP_URL || 'http://127.0.0.1:32604/mcp';
const ntKey = process.env.NT_KEY;
const groups = process.env.NT_GROUPS || '';
const assetId = process.env.NT_ASSET || '';
const mode = process.env.NT_MODE || 'rw';

if (!ntKey) {
  console.error('missing NT_KEY');
  process.exit(2);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`);
}

function parse(result) {
  const item = result?.content?.find((entry) => entry.type === 'text');
  if (!item) return { raw: result };
  try {
    return JSON.parse(item.text);
  } catch {
    return { text: item.text };
  }
}

const headers = { 'x-nt-api-key': ntKey, 'x-nt-mode': mode };
if (groups) headers['x-nt-groups'] = groups;

const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
const client = new Client({ name: 'nt-mcp-smoke', version: '0.1.0' });
await client.connect(transport);

const tools = await client.listTools();
check('tools/list', tools.tools.length >= 4, tools.tools.map((tool) => tool.name).join(','));

const listed = parse(await client.callTool({ name: 'list-terminals', arguments: {} }));
check('list-terminals', Array.isArray(listed.assets) && listed.assets.length > 0, `${listed.count} assets, ${listed.assets?.length ?? 0} visible`);

let asset = assetId ? listed.assets.find((item) => item.id === assetId) : listed.assets[0];
if (!asset) {
  console.log('WARN  requested asset not visible; falling back to the first visible asset');
  asset = listed.assets[0];
}
if (!asset) {
  console.error('no asset to test');
  process.exit(1);
}
check('asset-in-scope', Boolean(asset), `${asset.name} (${asset.id})`);

const connected = parse(await client.callTool({ name: 'connect-terminal', arguments: { assetId: asset.id } }));
check('connect-terminal', Boolean(connected.ntSessionId), connected.ntSessionId);

const probe = parse(await client.callTool({
  name: 'execute-command',
  arguments: { assetId: asset.id, cmdString: 'echo SMOKE_OK; id -un; pwd; uname -s', timeoutMs: 30000 },
}));
check('execute-command', probe.exitCode === 0 && /SMOKE_OK/.test(probe.output || ''), (probe.output || '').replace(/\n/g, ' | '));

const failed = parse(await client.callTool({
  name: 'execute-command',
  arguments: { assetId: asset.id, cmdString: 'false', timeoutMs: 15000 },
}));
check('exit-code-propagation', failed.exitCode === 1, `exitCode=${failed.exitCode}`);

const payload = Buffer.from(`smoke ${new Date().toISOString()}\n`).toString('base64');
const write = parse(await client.callTool({
  name: 'write-file',
  arguments: { assetId: asset.id, path: `/tmp/nt-mcp-smoke-${Date.now()}.txt`, contentBase64: payload },
}));
check('write-file', write.verified === true, `${write.bytes} bytes at ${write.path}`);

const read = parse(await client.callTool({
  name: 'read-file',
  arguments: { assetId: asset.id, path: write.path },
}));
check('read-file', read.contentBase64 === payload, `read back ${(read.contentBase64 || '').length} b64 chars`);

const sessions = parse(await client.callTool({ name: 'list-sessions', arguments: {} }));
check('list-sessions', Array.isArray(sessions.sessions) && sessions.sessions.length > 0, `${sessions.sessions?.length ?? 0} pooled`);

const closed = parse(await client.callTool({ name: 'disconnect-terminal', arguments: { assetId: asset.id } }));
check('disconnect-terminal', closed.closed === true, `closed=${closed.closed}`);

await client.close();

const failedChecks = results.filter((item) => !item.ok);
console.log(`\n${results.length - failedChecks.length}/${results.length} checks passed`);
process.exit(failedChecks.length ? 1 : 0);
