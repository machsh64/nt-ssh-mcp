import { createHash } from 'node:crypto';
import { ToolError } from './terminal.js';

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value === null ? undefined : value;
  }
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name);
  if (!key) return undefined;
  const value = headers[key];
  return Array.isArray(value) ? value[0] : value;
}

function splitList(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (!text) return [];
  return text.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
}

/**
 * Every MCP request carries its own scope:
 *   X-NT-Api-Key  upstream Next Terminal API key (falls back to NT_API_KEY)
 *   X-NT-Groups   comma separated group ids (AG_...) or group names
 *   X-NT-Assets   comma separated asset ids (optional, narrows further)
 *   X-NT-Mode     "ro" (default) or "rw"; write-file needs "rw"
 *   X-NT-Base-Url upstream Next Terminal base URL (falls back to NT_BASE_URL)
 * An empty scope means "everything this key can see", which is the security
 * boundary Next Terminal itself enforces for an ordinary user.
 */
export function resolveContext(extra, config) {
  const headers = extra?.requestInfo?.headers;
  const apiKey = headerValue(headers, 'x-nt-api-key') || config.ntApiKey;
  if (!apiKey) {
    throw new ToolError('MISSING_API_KEY', 'missing X-NT-Api-Key header (or configure NT_API_KEY on the gateway)');
  }
  const baseUrlRaw = headerValue(headers, 'x-nt-base-url');
  const baseUrl = (baseUrlRaw && String(baseUrlRaw).trim()
    ? String(baseUrlRaw).trim()
    : (config.ntBaseUrl || '')).replace(/\/+$/, '');
  if (!baseUrl) {
    throw new ToolError('MISSING_BASE_URL', 'missing X-NT-Base-Url header (or configure NT_BASE_URL on the gateway)');
  }
  const groups = splitList(headerValue(headers, 'x-nt-groups'));
  const assets = splitList(headerValue(headers, 'x-nt-assets'));
  const mode = headerValue(headers, 'x-nt-mode');
  const readonly = mode !== undefined && mode !== null && String(mode).trim() !== ''
    ? String(mode).toLowerCase() !== 'rw'
    : config.defaultMode === 'ro';

  return {
    baseUrl,
    apiKey,
    keyId: createHash('sha256').update(apiKey).digest('hex').slice(0, 16),
    groups: groups ?? config.defaultGroups,
    assets: assets ?? config.defaultAssets,
    readonly,
  };
}
