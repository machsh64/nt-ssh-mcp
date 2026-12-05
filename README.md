# nt-mcp-gateway

An MCP server that lets agents list, connect to and run commands on servers managed by
**Next Terminal**, without storing account passwords.

- Auth is an ordinary Next Terminal **API key** (`X-Auth-Token`), so the gateway never
  needs a password, TOTP or a web session.
- Visibility is scoped per MCP request with plain HTTP headers, so one gateway can serve
  several agents with different asset scopes.
- Commands run through a real Next Terminal terminal session, which means sessions are
  recorded and command-audited by Next Terminal itself.

## Headers

| Header | Meaning |
|---|---|
| `X-NT-Api-Key` | Next Terminal API key (falls back to `NT_API_KEY`) |
| `X-NT-Groups` | allowed asset groups, comma separated — group ids (`AG_...`) or names |
| `X-NT-Assets` | optional asset id allow-list, narrows further |
| `X-NT-Mode` | `ro` (default) or `rw`; `write-file` requires `rw` |

Visibility = assets the key can see ∩ `X-NT-Groups` and `X-NT-Assets`. An empty scope means
"everything the key can see", which is exactly the permission Next Terminal already gives
that user.

## Tools

| Tool | Purpose |
|---|---|
| `list-terminals` | list assets inside the request scope |
| `connect-terminal` | open or reuse a persistent terminal session for an asset |
| `execute-command` | run a command, returns exit code + cleaned output |
| `write-file` | create/overwrite a remote file (base64), requires `rw` |
| `read-file` | read a remote file as base64 |
| `disconnect-terminal` | close the pooled session |
| `list-sessions` | show pooled sessions for the current key |

## Run

```bash
docker compose up -d --build
curl -s http://127.0.0.1:32604/healthz
```

### Older Docker hosts

If `docker compose build` fails with `compose build requires buildx 0.17.0 or later`
(Docker 24 with buildx 0.10, as seen on the 188 deployment), build with the classic
builder and start without rebuilding:

```bash
DOCKER_BUILDKIT=0 docker build -t nt-mcp-gateway:local .
docker compose up -d --no-build
```

MCP endpoint: `http://<host>:32604/mcp` (Streamable HTTP).

Client configuration:

```json
{
  "mcpServers": {
    "nt-mcp-gateway": {
      "url": "http://<host>:32604/mcp",
      "headers": {
        "X-NT-Api-Key": "NT_xxx",
        "X-NT-Groups": "AG_xxx",
        "X-NT-Mode": "rw"
      }
    }
  }
}
```

## Smoke test

```bash
MCP_URL=http://127.0.0.1:32604/mcp \
NT_KEY=NT_xxx NT_GROUPS=AG_xxx NT_ASSET=<asset id> \
node scripts/mcp-smoke.mjs
```

## Notes

- Next Terminal reports `idle = -1` for sessions, so sessions never expire server-side.
  The gateway keeps one PTY per (key, asset) and recycles it after `SESSION_IDLE_MS`.
- Output is de-ANSI'd (colours, OSC titles, bash bracketed-paste toggles) and blank
  leading/trailing lines are trimmed before it reaches the model.
- `exec` is not sandboxed: `X-NT-Mode: ro` only blocks `write-file`.
