export class NtApiError extends Error {
  constructor(status, path, body) {
    const detail = typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body ?? {}).slice(0, 300);
    super(`Next Terminal API ${status} ${path}: ${detail}`);
    this.status = status;
    this.path = path;
  }
}

/**
 * Thin client for the Next Terminal REST API.
 * Only /portal/* and /access/* are used: the gateway is meant to run with an
 * ordinary user's API key, so /admin/* endpoints are never called.
 */
export class NtClient {
  constructor({ baseUrl, apiKey }) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  async request(method, path, body) {
    const headers = { accept: 'application/json', 'x-auth-token': this.apiKey };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.baseUrl + '/api' + path, { method, headers, body: payload });
    const text = await res.text();
    let data = text;
    if ((res.headers.get('content-type') || '').includes('json') && text) {
      try { data = JSON.parse(text); } catch { /* keep text */ }
    }
    if (!res.ok) throw new NtApiError(res.status, path, data);
    return data;
  }

  accountInfo() {
    return this.request('GET', '/account/info');
  }

  listAssets() {
    return this.request('GET', '/portal/assets?type=asset');
  }

  createSession(assetId) {
    return this.request('POST', '/portal/sessions', { assetId });
  }

  getSession(sessionId) {
    return this.request('GET', `/portal/sessions/${encodeURIComponent(sessionId)}`);
  }

  /**
   * assetGroupId -> group display name. Only used when a caller passes group
   * names instead of group ids in X-NT-Groups.
   */
  async groupNames() {
    const tree = await this.request('GET', '/portal/assets/group-tree');
    const map = new Map();
    const walk = (nodes, parentName) => {
      for (const node of nodes || []) {
        const title = node.title ?? node.name ?? parentName;
        if (Array.isArray(node.children) && node.children.length) walk(node.children, title);
        else if (node.key) map.set(String(node.key), String(parentName ?? title ?? ''));
      }
    };
    walk(tree, '');
    return map;
  }
}
