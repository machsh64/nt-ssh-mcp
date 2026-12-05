import { NtClient } from './nt-client.js';
import { NtTerminal, ToolError } from './terminal.js';

/**
 * Process-wide terminal pool. One live PTY per (api key, asset); the Next
 * Terminal instance reports idle=-1, i.e. sessions never expire server-side, so
 * the gateway has to recycle them itself.
 */
export class SessionPool {
  constructor(config) {
    this.config = config;
    this.entries = new Map();
    this.timer = setInterval(() => this.sweep(), 30000);
    this.timer.unref?.();
  }

  static keyOf(ctx, assetId) {
    // baseUrl 参与池键：不同上游实例的同名资产必须分开
    return `${ctx.baseUrl}|${ctx.keyId}:${assetId}`;
  }

  list(ctx) {
    return [...this.entries.values()]
      .filter((entry) => !ctx || entry.ctx.keyId === ctx.keyId)
      .map((entry) => ({
        assetId: entry.assetId,
        assetName: entry.session?.assetName,
        ntSessionId: entry.session?.id,
        protocol: entry.session?.protocol,
        connectedAt: entry.createdAt,
        lastUsedAt: entry.lastUsedAt,
        idle: entry.session?.idle,
      }));
  }

  async acquire(ctx, assetId) {
    const key = SessionPool.keyOf(ctx, assetId);
    const existing = this.entries.get(key);
    if (existing && existing.terminal.isOpen && !existing.terminal.isStale) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing) {
      existing.terminal.close();
      this.entries.delete(key);
    }

    if (this.entries.size >= this.config.maxSessions) this.evictOldest();

    const client = new NtClient({ baseUrl: ctx.baseUrl, apiKey: ctx.apiKey });
    const session = await client.createSession(assetId);
    if (!session?.id) throw new ToolError('SESSION_CREATE_FAILED', 'Next Terminal did not return a session id');

    const terminal = new NtTerminal({
      baseUrl: ctx.baseUrl,
      apiKey: ctx.apiKey,
      sessionId: session.id,
      idleMs: this.config.sessionIdleMs,
    });
    try {
      await terminal.connect();
      await terminal.prepare();
    } catch (error) {
      terminal.close();
      throw error;
    }

    const entry = {
      key,
      ctx,
      assetId,
      session,
      terminal,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    };
    this.entries.set(key, entry);
    return entry;
  }

  close(ctx, assetId) {
    const key = SessionPool.keyOf(ctx, assetId);
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.terminal.close();
    this.entries.delete(key);
    return true;
  }

  evictOldest() {
    let oldest = null;
    for (const entry of this.entries.values()) {
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
    }
    if (oldest) {
      oldest.terminal.close();
      this.entries.delete(oldest.key);
    }
  }

  sweep() {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (!entry.terminal.isOpen || now - entry.lastUsedAt > this.config.sessionIdleMs) {
        entry.terminal.close();
        this.entries.delete(key);
      }
    }
  }

  closeAll() {
    for (const entry of this.entries.values()) entry.terminal.close();
    this.entries.clear();
    clearInterval(this.timer);
  }
}
