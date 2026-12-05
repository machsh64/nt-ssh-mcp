#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { SessionPool } from './pool.js';
import { createGatewayServer } from './server.js';
import { startHttpServer } from './http.js';

const config = loadConfig();
const pool = new SessionPool(config);
const useHttp = process.argv.includes('--http') || process.env.MCP_TRANSPORT === 'http';

async function shutdown(reason) {
  console.error(`[nt-mcp-gateway] shutting down (${reason})`);
  pool.closeAll();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

if (useHttp) {
  const server = await startHttpServer({ config, pool });
  const address = server.address();
  const host = typeof address === 'object' && address ? address.address : config.httpHost;
  const port = typeof address === 'object' && address ? address.port : config.httpPort;
  console.error(`[nt-mcp-gateway] listening on http://${host}:${port}${config.httpPath} (upstream ${config.ntBaseUrl})`);
} else {
  if (!config.ntApiKey) {
    console.error('[nt-mcp-gateway] warning: no NT_API_KEY configured; every call must send X-NT-Api-Key');
  }
  const server = createGatewayServer({ config, pool });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[nt-mcp-gateway] stdio transport ready');
}
