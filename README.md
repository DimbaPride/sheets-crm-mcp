# Sheets CRM MCP Server

![Sheets CRM MCP Server](assets/cover.png)

**▶ 47-second demo:** [watch the video](assets/demo.mp4) (Claude searching and adding contacts, the delete request refused; recorded before the OAuth and allowlist features were added).

Teams that keep their contacts in a Google Sheet can't easily let an AI assistant work with that data: either the assistant can't see it, or you hand it broad spreadsheet access and hope it never overwrites or deletes the wrong thing. This project is a [Model Context Protocol](https://modelcontextprotocol.io) server that sits in between. Claude (or any MCP client) gets four narrow tools to **search** contacts, **read** one, **add** one, and **append to one contact's notes**, and nothing else. There is no delete tool, the storage layer refuses any write that touches more than one row, every write is audited, and a read-only switch removes the write tools entirely. It runs locally over stdio (Claude Desktop, Claude Code) or remotely over Streamable HTTP as a claude.ai custom connector, secured by a bearer token or by a built-in single-owner OAuth 2.1 flow.

## Status (read this first)

- **Demo data is fictional.** The 25 seed contacts use made-up names/companies and `example.com` emails.
- **The demo, the example outputs below and `DEMO.md` were produced against the local JSON store.** The automated tests (105) cover the JSON store, the Sheets adapter against a fake, the HTTP transport, the OAuth flow and the tool allowlist.
- **The Google Sheets adapter is implemented against the Sheets v4 API (`values.get` / `values.append` / `values.update`) but has not been run against a live Google Sheet.** Its tests use an in-memory fake of the Sheets API to check request shapes, header mapping and single-row/single-cell enforcement. To use it you need your own Google Cloud service account (setup below). Expect to spend a few minutes verifying it on your sheet before relying on it.
- **Not tested against live claude.ai.** The OAuth flow is verified with the official MCP SDK client and raw HTTP over plain `127.0.0.1`; what claude.ai requires was taken from Anthropic's docs ([docs/CLAUDE-AI-CONNECTOR.md](docs/CLAUDE-AI-CONNECTOR.md)), not observed. Docs also say a static bearer token entered as an API key/request header works as a custom connector; likewise untested live.
- **The Docker image has not been built** (no Docker in the environment this was developed in), and `render.yaml` / `fly.toml` have not been deployed. The production-only dependency install plus `node dist/main-http.js` was run by hand and serves the OAuth metadata and 401 challenge correctly. See [DEPLOY.md](DEPLOY.md) and do its read-only smoke test first.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    CD["Claude Desktop / Claude Code"]
    CW["claude.ai custom connector"]
  end
  CD -- "stdio" --> S
  CW -- "HTTPS + OAuth 2.1 or Bearer token" --> H["Streamable HTTP transport<br/>(OAuth server, token check, sessions)"]
  H --> S
  subgraph Server["sheets-crm-mcp"]
    S["McpServer<br/>4 tools (ENABLED_TOOLS / READ_ONLY trim them)"]
    S --> G["Guardrails<br/>rate limit / field limits / audit log"]
    G --> SVC["CrmService<br/>validation, duplicate check,<br/>id + created_at, serialised writes"]
    SVC --> ST{{"ContactStore interface<br/>list / append / updateNotes"}}
  end
  ST --> L["LocalJsonStore<br/>(demo + tests)"]
  ST --> GS["GoogleSheetsStore<br/>(service account, Sheets v4)"]
  GS --> SHEET[("Your Google Sheet")]
  G -.-> A[("audit.jsonl")]
```

Source layout: `src/server.ts` (wiring), `src/tools/*` (tool definitions), `src/service.ts` (business rules), `src/search.ts`, `src/guardrails.ts`, `src/config.ts`, `src/store/*` (adapters), `src/transports/http.ts`, `src/oauth/*` (single-owner OAuth 2.1 provider, built on the SDK auth router).

## Tools

| Tool | Purpose | Annotations |
|---|---|---|
| `search_contacts` | Case-insensitive search over name/email/company/tags; optional `company`, `tag`, `email_domain` filters; `limit` (default 10, max 50) | readOnly |
| `get_contact` | Fetch one contact by id | readOnly |
| `add_contact` | Append one contact. Validates email, rejects duplicate emails, assigns `id` and `created_at` | non-destructive, not idempotent |
| `update_contact_notes` | Append to (default) or replace the notes of one contact by id. No other field can change | non-destructive, not idempotent |

All tools return structured content (with an output schema) plus the same JSON as text. Errors come back as tool errors with a code: `VALIDATION`, `DUPLICATE`, `NOT_FOUND`, `RATE_LIMITED`, `MULTI_ROW_WRITE_REFUSED`, `STORAGE`.

The outputs below were captured by running the built server over stdio (`npm run demo`) against a throwaway copy of the seed data.

**`search_contacts`** `{"tag":"partner","limit":2}`
```json
{
  "total_matches": 4,
  "returned": 2,
  "truncated": true,
  "contacts": [
    { "id": "C0004", "name": "Dmitri Valdez", "email": "dmitri.valdez@example.com", "company": "Quillon Analytics",
      "phone": "+1-555-0113", "tags": ["partner", "data"], "notes": "Wants a joint webinar.", "created_at": "2026-04-06T09:00:00.000Z" },
    { "id": "C0009", "name": "Ines Kowalczyk", "email": "ines.kowalczyk@example.com", "company": "Copperline Studios",
      "phone": "+1-555-0118", "tags": ["partner", "design"], "notes": "", "created_at": "2026-09-11T09:00:00.000Z" }
  ]
}
```
(Formatting condensed here; the server returns the same fields pretty-printed.)

**`add_contact`** `{"name":"Priya Nandakumar","email":"priya.nandakumar@example.com","company":"Northgate Energy","tags":["lead","energy"],"notes":"Asked for a quote after the demo call."}`
```json
{ "contact": { "id": "C0026", "name": "Priya Nandakumar", "email": "priya.nandakumar@example.com", "company": "Northgate Energy",
  "phone": "", "tags": ["lead", "energy"], "notes": "Asked for a quote after the demo call.", "created_at": "2026-12-17T17:30:51.040Z" } }
```

**`add_contact`** again with the same email in different case, a tool error:
```
DUPLICATE: A contact with email priya.nandakumar@example.com already exists (id C0026). Use update_contact_notes to add information to it.
```

**`add_contact`** with `"email":"not-an-email"`, rejected by the input schema:
```
MCP error -32602: Input validation error: Invalid arguments for tool add_contact: email is not a valid address at email
```

**`update_contact_notes`** `{"id":"C0026","notes":"Quote sent; follow up Friday."}` returns the contact with `"notes": "Asked for a quote after the demo call.\nQuote sent; follow up Friday."`.

**`get_contact`** `{"id":"C9999"}`
```
NOT_FOUND: No contact with id "C9999".
```

A full scripted session is in [DEMO.md](DEMO.md).

## Guardrails

| Guardrail | How it works | Tested in |
|---|---|---|
| **No delete tool** | There is no delete/remove/clear tool, and the `ContactStore` interface has no delete method at all. | `integration`, `guardrails` |
| **Single-row writes only** | Storage refuses any write that would change more than one row or remove one (`assertSingleRowChange` for the local store; the Google adapter sends exactly one appended row, or one single-cell `values.update`, and checks it with `assertSingleRowPayload` / `assertSingleCellRange`). | `guardrails`, `googleSheets` |
| **Narrow updates** | The only edit is the `notes` cell of one row, looked up by id. Email, name, etc. are immutable through the API. | `service`, `googleSheets` |
| **Rate limit per session** | Sliding 60 s window, separate budgets: writes (`RATE_LIMIT_WRITES_PER_MIN`, default 10) and reads (`RATE_LIMIT_READS_PER_MIN`, default 60). Each MCP session has its own limiter. | `guardrails`, `integration` |
| **Field limits** | name 120, email 254, company 120, phone 40, tag 40 (max 10 tags, no commas), notes 2000; control characters rejected; search `limit` capped at 50. | `validation` |
| **Audit log** | Append-only JSONL (`AUDIT_LOG_PATH`): timestamp, tool, session id, outcome (`ok`/`rejected`), full arguments, contact id or rejection reason, for every write attempt that reaches the handler. | `guardrails`, `integration` |
| **Read-only mode** | `READ_ONLY=true` means `add_contact` and `update_contact_notes` are never registered: the model cannot see or call them. | `integration` |
| **No formula injection** | The Google adapter writes with `valueInputOption=RAW`, so a value like `=IMPORTXML(...)` is stored as text and never evaluated. | `googleSheets` |
| **Duplicate protection under concurrency** | Writes are serialised, so two simultaneous adds of the same email yield exactly one row. | `service` |
| **Tool allowlist** | `ENABLED_TOOLS=search_contacts,add_contact` registers only those tools, so a client's reduced scope is a config change. Unknown names stop startup; `READ_ONLY` still wins. | `allowlist` |
| **HTTP auth** | Every `/mcp` request needs either `Authorization: Bearer <MCP_AUTH_TOKEN>` (constant-time comparison) or a valid OAuth access token. The HTTP server refuses to start with neither configured. | `transports`, `oauth` |
| **OAuth hardening** | PKCE S256 required, exact redirect-URI allowlist (claude.ai/claude.com callbacks, loopback optional), passphrase-gated consent with lockout, single-use 5-minute codes, 1 h access tokens, rotating refresh tokens, resource (audience) binding, secrets only from env vars. | `oauth` |

Audit lines contain the arguments you passed, which can include personal data. Store and rotate the log accordingly. Note the audit log records write attempts, not reads.

## Setup

```bash
npm install
npm run build
```

Requires Node 20+ (developed on Node 22). Configuration is via environment variables; see [`.env.example`](.env.example).

### Claude Desktop / Claude Code (stdio, local demo data)

`claude_desktop_config.json` (use absolute paths):

```json
{
  "mcpServers": {
    "sheets-crm": {
      "command": "node",
      "args": ["/absolute/path/to/sheets-crm-mcp/dist/main-stdio.js"],
      "env": {
        "STORE": "json",
        "DATA_FILE": "/absolute/path/to/sheets-crm-mcp/data/contacts.json",
        "SEED_FILE": "/absolute/path/to/sheets-crm-mcp/data/seed-contacts.json",
        "AUDIT_LOG_PATH": "/absolute/path/to/sheets-crm-mcp/logs/audit.jsonl",
        "READ_ONLY": "false"
      }
    }
  }
}
```

Claude Code: `claude mcp add sheets-crm -e STORE=json -e DATA_FILE=/abs/data/contacts.json -- node /abs/dist/main-stdio.js`

On first run the data file is created from the seed file.

### Install with npx (once the npm package is published)

```bash
claude mcp add sheets-crm -e STORE=json -- npx -y sheets-crm-mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{ "mcpServers": { "sheets-crm": { "command": "npx", "args": ["-y", "sheets-crm-mcp"], "env": { "STORE": "json" } } } }
```

Registry name: `io.github.DimbaPride/sheets-crm-mcp` (see `server.json`). Until the package is on npm, use the local build instructions above.

### claude.ai remote connector (Streamable HTTP)

claude.ai connects from Anthropic's servers, so the server must be on a public HTTPS URL; [DEPLOY.md](DEPLOY.md) covers Render, Fly.io and Docker, the Google service account, adding the connector, secret rotation and troubleshooting. Two auth modes (use either or both):

```bash
# Static bearer token (entered once in claude.ai as an API key / "Authorization: Bearer <token>" header)
export MCP_AUTH_TOKEN=$(openssl rand -hex 32)

# Built-in OAuth 2.1 for a single owner (claude.ai shows a consent page asking for the passphrase)
export PUBLIC_URL=https://crm-mcp.example.com        # the public origin, no path
export OAUTH_OWNER_PASSPHRASE='at least 12 characters'
export OAUTH_SIGNING_SECRET=$(openssl rand -hex 32)

npm run build && npm run start:http     # listens on 127.0.0.1:3000/mcp  (dev: npm run dev:http)
```

The connector URL to enter in claude.ai is `<PUBLIC_URL>/mcp`. What claude.ai requires and how this server meets it (RFC 9728 and 8414 metadata, dynamic client registration, PKCE S256, redirect-URI allowlist, 401 + `WWW-Authenticate`, refresh rotation) is written up with sources in [docs/CLAUDE-AI-CONNECTOR.md](docs/CLAUDE-AI-CONNECTOR.md). Stateless design caveat: single-use codes, refresh rotation and revocation are tracked in memory, so they reset on restart; rotate `OAUTH_SIGNING_SECRET` to revoke everything. `GET /health` is unauthenticated and returns `{"status":"ok"}`.

Docker:

```bash
docker build -t sheets-crm-mcp .
docker run -p 3000:3000 -e MCP_AUTH_TOKEN=... -v crm-data:/data sheets-crm-mcp
```

### Using a real Google Sheet

1. In Google Cloud Console, create a project and enable the **Google Sheets API**.
2. Create a **service account** (no roles needed) and a **JSON key**; save it somewhere safe (never commit it).
3. Create the spreadsheet. Row 1 must have headers (any order, case-insensitive; `id`, `name`, `email` required; add `company`, `phone`, `tags`, `notes`, `created_at` as needed). Extra columns are left alone.
4. **Share the sheet** with the service account's `client_email` as *Editor* (Viewer is enough if you only run `READ_ONLY=true`).
5. Set the environment:
   ```
   STORE=sheets
   GOOGLE_SERVICE_ACCOUNT_JSON=/abs/path/service-account.json
   SHEET_ID=<the long id in the sheet URL>
   SHEET_TAB=Contacts
   ```
   Optional: `HEADER_ROW=3` if the headers are not in row 1, and `COLUMN_MAP=id=Ref,name=Full Name,email=E-mail` to map different header text. `GOOGLE_SERVICE_ACCOUNT_JSON` may also hold the key JSON itself (for hosts without secret files).
6. Start with `READ_ONLY=true`, confirm `search_contacts` returns your rows, then enable writes.

Tags are stored as one comma-separated cell (`lead, energy`). Ids are `C0001`, `C0002`, ... (next number after the highest existing id).

## Testing

```bash
npm test         # vitest, 105 tests in 9 files
npm run lint     # tsc --noEmit (strict, noUncheckedIndexedAccess, noUnusedLocals)
npm run build
npm run demo     # scripted session against the built stdio server
```

Last run: **105 passed, 0 failed** (stable over five consecutive runs). The original 64 cover validation and limits, duplicate rejection and concurrent adds, search, the single-row guard, rate limiter and audit log, read-only mode, the Google adapter against a fake Sheets API, an in-process MCP client/server run, the HTTP transport with the static token, and the real stdio server spawned as a child process. The 41 added tests cover: OAuth discovery metadata, dynamic client registration and redirect-URI policy, the full authorization-code flow with PKCE (success, wrong verifier, missing or `plain` PKCE), wrong passphrase and lockout, forged consent requests, single-use and expiring codes, cross-client and cross-redirect code use, resource mismatch, access-token expiry, refresh rotation and replay, revocation, secret rotation, restart survival, 401 + `WWW-Authenticate` contract, a round trip using the official SDK client's OAuth support, the `ENABLED_TOOLS` allowlist, and header-row / column-mapping behaviour of the Sheets adapter. No test touches the internet or Google, and none involves live claude.ai.


---

**Need an MCP server or AI agent for your own stack** (CRM, helpdesk, database, internal API)? I build these with the same tests and guardrails. Reach me on [Upwork](https://www.upwork.com/freelancers/~01975cca92b38f6d58) or order a fixed-price package on [Fiverr](https://www.fiverr.com/bergamascocaio/build-a-custom-mcp-server-to-connect-claude-to-your-tools-and-data).

**Fixed price:** [a custom MCP server for your tools, from US$99 on Upwork](https://www.upwork.com/services/product/development-it-a-custom-mcp-server-that-connects-claude-to-your-tools-and-data-2133752000190849962).
