import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { NtClient } from './nt-client.js';
import { resolveContext } from './context.js';
import { ToolError, shellQuote } from './terminal.js';

const ASSET_TTL_MS = 30 * 1000;
const GROUP_TTL_MS = 5 * 60 * 1000;

const assetCache = new Map();
const groupCache = new Map();

function text(data) {
  return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

function failure(error) {
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({ error: error.code || 'ERROR', message: error.message }, null, 2),
    }],
    isError: true,
  };
}

function clientFor(ctx, config) {
  return new NtClient({ baseUrl: config.ntBaseUrl, apiKey: ctx.apiKey });
}

async function loadAssets(ctx, config) {
  const cached = assetCache.get(ctx.keyId);
  if (cached && Date.now() - cached.at < ASSET_TTL_MS) return cached.assets;
  const assets = await clientFor(ctx, config).listAssets();
  const list = Array.isArray(assets) ? assets : [];
  assetCache.set(ctx.keyId, { at: Date.now(), assets: list });
  return list;
}

async function loadGroupNames(ctx, config) {
  const cached = groupCache.get(ctx.keyId);
  if (cached && Date.now() - cached.at < GROUP_TTL_MS) return cached.map;
  const map = await clientFor(ctx, config).groupNames();
  groupCache.set(ctx.keyId, { at: Date.now(), map });
  return map;
}

/** Asset visibility = what the key can see and X-NT-Groups and X-NT-Assets. */
export async function visibleAssets(ctx, config) {
  const assets = await loadAssets(ctx, config);
  if (!ctx.groups.length && !ctx.assets.length) return assets;

  const groupIds = new Set();
  if (ctx.groups.length) {
    let names = null;
    for (const group of ctx.groups) {
      if (/^AG_/i.test(group)) {
        groupIds.add(group);
        continue;
      }
      names ??= await loadGroupNames(ctx, config);
      for (const [id, name] of names) {
        if (name && name.includes(group)) groupIds.add(id);
      }
    }
  }

  return assets.filter((asset) => {
    if (ctx.assets.length && !ctx.assets.includes(asset.id)) return false;
    if (groupIds.size && !groupIds.has(asset.groupId)) return false;
    return true;
  });
}

async function requireAsset(ctx, config, assetId) {
  const assets = await visibleAssets(ctx, config);
  const asset = assets.find((item) => item.id === assetId);
  if (!asset) {
    throw new ToolError('ASSET_NOT_ALLOWED', `asset ${assetId} is not inside the scope of this request`);
  }
  return asset;
}

function assetSummary(asset) {
  return {
    id: asset.id,
    name: asset.name,
    protocol: asset.protocol,
    address: asset.address,
    groupId: asset.groupId,
    status: asset.status,
    statusText: asset.statusText,
    tags: asset.tags,
  };
}

function resolveAssetId(args) {
  if (args.assetId) return args.assetId;
  if (args.connectionId) return String(args.connectionId).replace(/^nt:/, '');
  throw new ToolError('BAD_ARGUMENT', 'provide assetId or connectionId');
}

export function registerTools(server, { config, pool }) {
  server.registerTool(
    'list-terminals',
    {
      title: 'List terminals',
      description: 'List the servers this MCP connection is allowed to operate. '
        + 'Visibility is the intersection of the Next Terminal API key permissions and the '
        + 'X-NT-Groups / X-NT-Assets request headers.',
      inputSchema: {
        keyword: z.string().optional().describe('filter by name, address or tag substring'),
        protocol: z.string().optional().describe('filter by protocol, e.g. ssh'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        const assets = await visibleAssets(ctx, config);
        const keyword = (args.keyword || '').toLowerCase();
        const protocol = (args.protocol || '').toLowerCase();
        const filtered = assets.filter((asset) => {
          if (protocol && String(asset.protocol).toLowerCase() !== protocol) return false;
          if (!keyword) return true;
          const haystack = [asset.name, asset.address, asset.description, ...(asset.tags || [])]
            .filter(Boolean).join(' ').toLowerCase();
          return haystack.includes(keyword);
        });
        return text({
          count: filtered.length,
          scope: { groups: ctx.groups, assets: ctx.assets, mode: ctx.readonly ? 'ro' : 'rw' },
          assets: filtered.map(assetSummary),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'connect-terminal',
    {
      title: 'Connect terminal',
      description: 'Open (or reuse) a persistent SSH terminal session to an allowed asset. '
        + 'The same session is reused by later execute-command calls, so shell state '
        + '(working directory, environment) is preserved.',
      inputSchema: {
        assetId: z.string().describe('asset id from list-terminals'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        const asset = await requireAsset(ctx, config, args.assetId);
        const entry = await pool.acquire(ctx, asset.id);
        return text({
          connectionId: `nt:${asset.id}`,
          asset: assetSummary(asset),
          ntSessionId: entry.session?.id,
          protocol: entry.session?.protocol,
          note: 'session is pooled and reused by execute-command',
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'execute-command',
    {
      title: 'Execute command',
      description: 'Run a shell command on an allowed asset and return its output and exit code. '
        + 'Commands on the same asset run serially inside one persistent session. '
        + 'A non-zero exit code is a normal result, not a tool error.',
      inputSchema: {
        assetId: z.string().optional().describe('asset id (or use connectionId)'),
        connectionId: z.string().optional().describe('connection id returned by connect-terminal'),
        cmdString: z.string().describe('command line to execute'),
        directory: z.string().optional().describe('working directory for this command'),
        timeoutMs: z.number().optional().describe('timeout in milliseconds (default 60000)'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        const assetId = resolveAssetId(args);
        await requireAsset(ctx, config, assetId);
        const entry = await pool.acquire(ctx, assetId);
        const result = await entry.terminal.run(args.cmdString, {
          timeout: args.timeoutMs || config.commandTimeoutMs,
          directory: args.directory || '',
        });
        const output = result.output.length > config.maxOutputBytes
          ? result.output.slice(0, config.maxOutputBytes)
          : result.output;
        return text({
          assetId,
          ntSessionId: entry.session?.id,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          truncated: output.length !== result.output.length,
          output,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'disconnect-terminal',
    {
      title: 'Disconnect terminal',
      description: 'Close the pooled terminal session for an asset.',
      inputSchema: {
        assetId: z.string().optional().describe('asset id (or use connectionId)'),
        connectionId: z.string().optional().describe('connection id returned by connect-terminal'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        const assetId = resolveAssetId(args);
        return text({ assetId, closed: pool.close(ctx, assetId) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'write-file',
    {
      title: 'Write remote file',
      description: 'Create or overwrite a file on an allowed asset from base64 content. '
        + 'Requires X-NT-Mode: rw. Parent directories are created. The written byte count is verified.',
      inputSchema: {
        assetId: z.string().describe('asset id'),
        path: z.string().describe('absolute remote path'),
        contentBase64: z.string().describe('file content, base64 encoded'),
        mode: z.string().optional().describe('optional chmod mode, e.g. 755'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        if (ctx.readonly) {
          throw new ToolError('READONLY', 'write-file requires X-NT-Mode: rw');
        }
        const asset = await requireAsset(ctx, config, args.assetId);
        if (!args.path.startsWith('/')) {
          throw new ToolError('BAD_PATH', 'path must be absolute');
        }
        const buffer = Buffer.from(args.contentBase64, 'base64');
        const normalized = buffer.toString('base64');
        const lines = normalized.match(/.{1,76}/g) || [];
        const delimiter = `NTMCP_B64_${randomBytes(6).toString('hex')}`;
        const dir = args.path.slice(0, args.path.lastIndexOf('/')) || '/';
        const mode = args.mode && /^[0-7]{3,4}$/.test(String(args.mode)) ? String(args.mode) : '';
        const chmod = mode ? ` && chmod ${mode} ${shellQuote(args.path)}` : '';
        const script = [
          `mkdir -p ${shellQuote(dir)} && base64 -d > ${shellQuote(args.path)} <<'${delimiter}'`,
          ...lines,
          delimiter,
          `wc -c < ${shellQuote(args.path)}${chmod}`,
        ].join('\n');

        const entry = await pool.acquire(ctx, asset.id);
        const result = await entry.terminal.run(script, { timeout: 120000 });
        const written = Number.parseInt(result.output.trim().split('\n').pop(), 10);
        if (result.exitCode !== 0) {
          throw new ToolError('WRITE_FAILED', `write failed (rc=${result.exitCode}): ${result.output.slice(-400)}`);
        }
        if (Number.isFinite(written) && written !== buffer.length) {
          throw new ToolError('WRITE_MISMATCH', `expected ${buffer.length} bytes, remote has ${written}`);
        }
        return text({ assetId: asset.id, path: args.path, bytes: buffer.length, verified: Number.isFinite(written) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'read-file',
    {
      title: 'Read remote file',
      description: 'Read a remote file (base64 encoded) from an allowed asset. '
        + 'Intended for small files; large files are truncated.',
      inputSchema: {
        assetId: z.string().describe('asset id'),
        path: z.string().describe('absolute remote path'),
        maxBytes: z.number().optional().describe('maximum bytes to read (default 131072)'),
      },
    },
    async (args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        const asset = await requireAsset(ctx, config, args.assetId);
        const maxBytes = args.maxBytes || 131072;
        const entry = await pool.acquire(ctx, asset.id);
        const result = await entry.terminal.run(
          `head -c ${Math.max(1, maxBytes)} ${shellQuote(args.path)} | base64 -w0`,
          { timeout: 30000 },
        );
        if (result.exitCode !== 0) {
          throw new ToolError('READ_FAILED', `read failed (rc=${result.exitCode}): ${result.output.slice(-300)}`);
        }
        const lines = result.output.split('\n').map((line) => line.trim()).filter(Boolean);
        const contentBase64 = (lines.pop() || '').replace(/\s+/g, '');
        return text({ assetId: asset.id, path: args.path, contentBase64 });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    'list-sessions',
    {
      title: 'List pooled sessions',
      description: 'Show the terminal sessions currently pooled for this API key.',
      inputSchema: {},
    },
    async (_args, extra) => {
      try {
        const ctx = resolveContext(extra, config);
        return text({ sessions: pool.list(ctx) });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
