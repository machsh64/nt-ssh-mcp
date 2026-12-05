function splitList(value) {
  if (!value) return [];
  return String(value)
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function numberOr(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env = process.env) {
  return {
    ntBaseUrl: (env.NT_BASE_URL || 'http://host.docker.internal:8088').replace(/\/+$/, ''),
    ntApiKey: env.NT_API_KEY || '',
    defaultGroups: splitList(env.NT_GROUPS),
    defaultAssets: splitList(env.NT_ASSETS),
    defaultMode: (env.NT_MODE || 'ro').toLowerCase() === 'rw' ? 'rw' : 'ro',
    httpHost: env.HOST || '0.0.0.0',
    httpPort: Number(env.PORT || 32604),
    httpPath: env.MCP_PATH || '/mcp',
    mcpToken: env.MCP_TOKEN || '',
    sessionIdleMs: numberOr(env.SESSION_IDLE_MS, 10 * 60 * 1000),
    maxSessions: numberOr(env.MAX_SESSIONS, 8),
    commandTimeoutMs: numberOr(env.COMMAND_TIMEOUT_MS, 60 * 1000),
    maxOutputBytes: numberOr(env.MAX_OUTPUT_BYTES, 256 * 1024),
    logLevel: env.LOG_LEVEL || 'info',
  };
}
