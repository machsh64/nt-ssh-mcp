import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools } from './tools.js';

export const SERVER_INFO = { name: 'nt-mcp-gateway', version: '0.1.0' };

/**
 * A fresh McpServer per HTTP request keeps the gateway stateless: the request
 * headers decide which Next Terminal key and which asset scope the call uses.
 * Terminal sessions live in the process-wide pool instead.
 */
export function createGatewayServer({ config, pool }) {
  const server = new McpServer(SERVER_INFO, { capabilities: { tools: {} } });
  registerTools(server, { config, pool });
  return server;
}
