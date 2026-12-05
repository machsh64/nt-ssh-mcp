import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createGatewayServer } from './server.js';

function writeJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function tokenMatches(header, expected) {
  if (typeof header !== 'string') return false;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return false;
  const provided = Buffer.from(match[1]);
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

export function startHttpServer({ config, pool, logger = console }) {
  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      logger.error('request failed:', error?.message || error);
      if (!res.headersSent) {
        writeJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null });
      } else {
        res.end();
      }
    });
  });

  async function handle(req, res) {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/';
    } catch {
      writeJson(res, 400, { error: 'bad request url' });
      return;
    }

    if (pathname === '/healthz') {
      writeJson(res, 200, {
        ok: true,
        name: 'nt-mcp-gateway',
        upstream: config.ntBaseUrl,
        sessions: pool.list().length,
        uptimeSeconds: Math.round(process.uptime()),
      });
      return;
    }

    if (pathname !== config.httpPath) {
      writeJson(res, 404, { error: 'not found', path: pathname });
      return;
    }

    if (config.mcpToken && !tokenMatches(req.headers.authorization, config.mcpToken)) {
      res.setHeader('www-authenticate', 'Bearer realm="nt-mcp-gateway"');
      writeJson(res, 401, { error: 'unauthorized' });
      return;
    }

    const mcp = createGatewayServer({ config, pool });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } finally {
      await transport.close().catch(() => {});
      await mcp.close().catch(() => {});
    }
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.httpPort, config.httpHost, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
