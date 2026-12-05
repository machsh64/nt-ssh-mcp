import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rand = () => randomBytes(4).toString('hex');

export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Strip ANSI colour codes, OSC titles and bash bracketed-paste toggles. */
export function cleanOutput(value) {
  return String(value)
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*\u0007/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * One PTY-backed terminal bound to one Next Terminal session.
 *
 * Next Terminal speaks a tiny frame protocol over /api/access/terminal:
 * one leading digit (1 = stdin/stdout, 2 = resize, 0 = error, 6 = heartbeat)
 * followed by the payload. Commands are delimited with sentinel markers that
 * carry the exit code, because the PTY merges stdout/stderr and has no exit
 * status of its own.
 */
export class NtTerminal {
  constructor({ baseUrl, apiKey, sessionId, cols = 200, rows = 50, idleMs = 600000 }) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.sessionId = sessionId;
    this.cols = cols;
    this.rows = rows;
    this.idleMs = idleMs;
    this.ws = null;
    this.buf = '';
    this.closed = false;
    this.closeInfo = null;
    this.lastError = null;
    this.lastUsedAt = Date.now();
    this.queue = Promise.resolve();
  }

  get isOpen() {
    return Boolean(this.ws) && this.ws.readyState === WebSocket.OPEN && !this.closed;
  }

  get isStale() {
    return Date.now() - this.lastUsedAt > this.idleMs;
  }

  async connect() {
    const url = `${this.baseUrl.replace(/^http/, 'ws')}/api/access/terminal`
      + `?cols=${this.cols}&rows=${this.rows}&sessionId=${encodeURIComponent(this.sessionId)}`;

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { 'x-auth-token': this.apiKey, origin: this.baseUrl } });
      this.ws = ws;
      const timer = setTimeout(() => {
        try { ws.terminate(); } catch { /* ignore */ }
        reject(new ToolError('CONNECT_TIMEOUT', 'websocket did not open in time'));
      }, 15000);

      ws.on('open', () => { clearTimeout(timer); resolve(); });
      ws.on('unexpected-response', (_req, res) => {
        clearTimeout(timer);
        reject(new ToolError('CONNECT_REJECTED', `websocket handshake rejected: HTTP ${res.statusCode}`));
      });
      ws.on('error', (err) => { clearTimeout(timer); reject(new ToolError('CONNECT_FAILED', err.message)); });
      ws.on('close', (code, reason) => {
        this.closed = true;
        this.closeInfo = { code, reason: String(reason || '') };
      });
      ws.on('message', (raw) => {
        const text = raw.toString('utf8');
        if (!text) return;
        const type = text[0];
        const content = text.slice(1);
        if (type === '1') {
          this.buf += content;
          if (this.buf.length > 4 * 1024 * 1024) this.buf = this.buf.slice(-2 * 1024 * 1024);
        } else if (type === '0') {
          this.lastError = content;
        }
        // type 2 (resize), 5 (dir change), 6 (heartbeat) are ignored on purpose.
      });
    });

    await this.waitForQuiet();
  }

  async waitForQuiet({ idleMs = 2500, graceMs = 4000, timeoutMs = 45000 } = {}) {
    const startedAt = Date.now();
    let lastLen = -1;
    let lastChange = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (this.closed) {
        throw new ToolError('SESSION_CLOSED', `terminal closed while connecting: ${JSON.stringify(this.closeInfo)}`);
      }
      if (this.buf.length !== lastLen) {
        lastLen = this.buf.length;
        lastChange = Date.now();
      }
      const quietFor = Date.now() - lastChange;
      if (this.buf.length === 0 && quietFor > graceMs) return;
      if (this.buf.length > 0 && quietFor > idleMs) return;
      await sleep(120);
    }
    throw new ToolError('SESSION_TIMEOUT', 'terminal did not become ready in time');
  }

  /** Turn off prompt noise and input echo so command output is clean. */
  async prepare() {
    this.drain();
    await this.run(
      "export PS1='' ; export PS2='' ; export PROMPT_COMMAND='' ; stty -echo 2>/dev/null || true",
      { timeout: 10000 },
    );
    this.drain();
  }

  drain() { this.buf = ''; }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }

  /** Serialised command execution: one PTY must never interleave two scripts. */
  run(command, options = {}) {
    const task = this.queue.then(() => this.runNow(command, options));
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  async runNow(command, { timeout = 60000, directory = '' } = {}) {
    if (!this.isOpen) {
      throw new ToolError('NOT_CONNECTED', `session ${this.sessionId} is not connected${this.closeInfo ? ` (${JSON.stringify(this.closeInfo)})` : ''}`);
    }
    this.lastUsedAt = Date.now();

    const id = rand();
    const begin = `__NTMCP_BEGIN__${id}__`;
    const endPrefix = `__NTMCP_END__${id}__RC__`;
    // Braces are on their own lines so multi-line payloads (heredocs used by the
    // file-write tool) still terminate correctly before the closing brace.
    const prefix = directory ? `cd -- ${shellQuote(directory)} && ` : '';
    const script = [
      `printf '\\n__NTMCP\\137BEGIN\\137\\137${id}\\137\\137\\n'`,
      '{',
      `${prefix}${command}`,
      '}',
      '__ntmcp_rc=$?',
      `printf '\\n__NTMCP\\137END\\137\\137${id}\\137\\137RC\\137\\137%s\\137\\137\\n' "$__ntmcp_rc"`,
    ].join('\n') + '\r';

    const from = this.buf.length;
    const startedAt = Date.now();
    this.ws.send('1' + script);

    for (;;) {
      if (this.closed) {
        throw new ToolError('SESSION_CLOSED', `terminal closed during command: ${JSON.stringify(this.closeInfo)}`);
      }
      const endIdx = this.buf.indexOf(endPrefix, from);
      if (endIdx !== -1) {
        const rcText = this.buf.slice(endIdx + endPrefix.length, endIdx + endPrefix.length + 8);
        const matched = /^(\d+)__/.exec(rcText);
        if (matched) {
          const beginIdx = this.buf.indexOf(begin, from);
          const beginLineEnd = beginIdx === -1 ? -1 : this.buf.indexOf('\n', beginIdx);
          const start = beginLineEnd === -1 ? from : beginLineEnd + 1;
          let output = cleanOutput(this.buf.slice(start, endIdx));
          output = output.replace(/^\n+/, '').replace(/\n+$/, '');
          return {
            output,
            exitCode: Number(matched[1]),
            durationMs: Date.now() - startedAt,
            truncated: false,
          };
        }
      }
      if (Date.now() - startedAt > timeout) {
        this.ws.send('1' + '\u0003');
        await sleep(400);
        this.drain();
        throw new ToolError('COMMAND_TIMEOUT', `command did not finish within ${timeout}ms`);
      }
      await sleep(40);
    }
  }
}
