#!/usr/bin/env node
/**
 * Ops helper that talks to the gateway over MCP (same path an agent would use).
 *
 *   node scripts/remote.mjs run  --asset <id> --cmd "uname -a"
 *   node scripts/remote.mjs push --asset <id> --local ./Dockerfile --remote /opt/app/Dockerfile
 *   node scripts/remote.mjs pull --asset <id> --remote /opt/app/log.txt --out ./log.txt
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [mode, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i += 1) {
  if (rest[i].startsWith('--')) {
    const key = rest[i].slice(2);
    const value = rest[i + 1];
    flags[key] = value;
    i += 1;
  }
}

const url = process.env.MCP_URL || 'http://127.0.0.1:32604/mcp';
const headers = {
  'x-nt-api-key': process.env.NT_KEY,
  'x-nt-groups': process.env.NT_GROUPS || '',
  'x-nt-mode': 'rw',
};
if (!process.env.NT_KEY) {
  console.error('missing NT_KEY');
  process.exit(2);
}
if (!flags.asset) {
  console.error('missing --asset');
  process.exit(2);
}

const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
const client = new Client({ name: 'nt-mcp-remote', version: '0.1.0' });
await client.connect(transport);

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  const item = result.content.find((entry) => entry.type === 'text');
  const data = JSON.parse(item.text);
  if (result.isError) {
    console.error('tool error:', JSON.stringify(data));
    process.exit(1);
  }
  return data;
}

try {
  if (mode === 'run') {
    if (!flags.cmd) throw new Error('missing --cmd');
    const data = await call('execute-command', {
      assetId: flags.asset,
      cmdString: flags.cmd,
      timeoutMs: Number(flags.timeout || 120000),
    });
    process.stdout.write(data.output || '');
    if (!String(data.output || '').endsWith('\n')) process.stdout.write('\n');
    process.stderr.write(`[exit ${data.exitCode}] ${data.durationMs}ms\n`);
    await client.close();
    process.exit(data.exitCode === 0 ? 0 : 1);
  }

  if (mode === 'push') {
    if (!flags.local || !flags.remote) throw new Error('missing --local/--remote');
    const content = readFileSync(flags.local);
    const data = await call('write-file', {
      assetId: flags.asset,
      path: flags.remote,
      contentBase64: content.toString('base64'),
      mode: flags.mode,
    });
    console.log(`pushed ${flags.local} -> ${data.path} (${data.bytes} bytes, verified=${data.verified})`);
    await client.close();
    process.exit(0);
  }

  if (mode === 'pull') {
    if (!flags.remote || !flags.out) throw new Error('missing --remote/--out');
    const data = await call('read-file', {
      assetId: flags.asset,
      path: flags.remote,
      maxBytes: Number(flags.max || 1048576),
    });
    writeFileSync(flags.out, Buffer.from(data.contentBase64 || '', 'base64'));
    console.log(`pulled ${flags.remote} -> ${flags.out} (${Buffer.from(data.contentBase64 || '', 'base64').length} bytes)`);
    await client.close();
    process.exit(0);
  }

  console.error('unknown mode, use run|push|pull');
  process.exit(2);
} catch (error) {
  console.error('failed:', error.message);
  process.exit(1);
}
