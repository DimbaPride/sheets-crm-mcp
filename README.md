# Sheets CRM MCP Server

![Sheets CRM MCP Server](assets/cover.png)

**▶ 47-second demo:** [watch the video](assets/demo.mp4) (Claude searching and adding contacts, the delete request refused, 64 tests passing).

Teams that keep their contacts in a Google Sheet can't easily let an AI assistant work with that data: either the assistant can't see it, or you hand it broad spreadsheet access and hope it never overwrites or deletes the wrong thing. This project is a [Model Context Protocol](https://modelcontextprotocol.io) server that sits in between. Claude (or any MCP client) gets four narrow tools to **search** contacts, **read** one, **add** one, and **append to one contact's notes**, and nothing else. There is no delete tool, the storage layer refuses any write that touches more than one row, every write is audited, and a read-only switch removes the write tools entirely. It runs locally over stdio (Claude Desktop, Claude Code) or remotely over Streamable HTTP behind a bearer token (claude.ai custom connectors).

## Status (read this first)

- **Demo data is fictional.** The 25 seed contacts use made-up names/companies and `example.com` emails.
- **Everything in this repo was run and tested against the local JSON store.** The demo, the example outputs below, `DEMO.md` and the 64 tests all use `LocalJsonStore`.
- **The Google Sheets adapter is implemented against the Sheets v4 API (`values.get` / `values.append` / `values.update`) but has not been run against a live Google Sheet.** Its tests use an in-memory fake of the Sheets API to check request shapes, header mapping and single-row/single-cell enforcement. To use it you need your own Google Cloud service account (setup below). Expect to spend a few minutes verifying it on your sheet before relying on it.
- The Docker image has not been built in the environment this was developed in (no Docker available there); the Dockerfile is straightforward but treat it as unverified.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    CD["Claude Desktop / Claude Code"]
    CW["claude.ai custom connector"]
  end
  CD -- "stdio" --> S
  CW -- "HTTPS + Bearer token" --> H["Streamable HTTP transport<br/>(bearer check, sessions)"]
  H --> S
  subgraph Server["sheets-crm-mcp"]
    S["McpServer<br/>4 tools (2 hidden if READ_ONLY)"]
    S --> G["Guardrails<br/>rate limit / field limits / audit log"]
    G --> SVC["CrmService<br/>validation, duplicate check,<br/>id + created_at, serialised writes"]
    SVC --> ST{{"ContactStore interface<br/>list / append / updateNotes"}}
  end
  ST --> L["LocalJsonStore<br/>(demo + tests)"]
  ST --> GS["GoogleSheetsStore<br/>(service account, Sheets v4)"]
  GS --> SHEET[("Your Google Sheet")]
  G -.-> A[("audit.jsonl")]
```

Source layout: `src/server.ts` (wiring), `src/tools/*` (tool definitions), `src/service.ts` (business rules), `src/search.ts`, `src/guardrails.ts`, `src/config.ts`, `src/store/*` (adapters), `src/transports/http.ts`.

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
| **HTTP auth** | Every `/mcp` request needs `Authorization: Bearer <MCP_AUTH_TOKEN>` (constant-time comparison). The HTTP server refuses to start without a token. | `transports` |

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

### claude.ai remote connector (Streamable HTTP + bearer token)

```bash
export MCP_AUTH_TOKEN=$(openssl rand -hex 32)
npm run build && npm run start:http     # listens on 127.0.0.1:3000/mcp  (dev: npm run dev:http)
```

Expose it over HTTPS (reverse proxy, Cloudflare Tunnel, a container platform, etc.; TLS termination is not built in) and add the URL `https://your-host/mcp` as a custom connector, supplying the token. Docker:

```bash
docker build -t sheets-crm-mcp .
docker run -p 3000:3000 -e MCP_AUTH_TOKEN=... -v crm-data:/data sheets-crm-mcp
```

`GET /health` is unauthenticated and returns `{"status":"ok"}`. Verified behaviour: a request without a token or with a wrong token gets `401` and a `WWW-Authenticate: Bearer` header; with the right token the MCP session starts. Note: claude.ai's connector UI may require OAuth for some setups; a static bearer token works for clients that let you set an `Authorization` header. If your client only supports OAuth, an OAuth layer would need to be added in front.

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
6. Start with `READ_ONLY=true`, confirm `search_contacts` returns your rows, then enable writes.

Tags are stored as one comma-separated cell (`lead, energy`). Ids are `C0001`, `C0002`, ... (next number after the highest existing id).

## Testing

```bash
npm test         # vitest, 64 tests in 6 files
npm run lint     # tsc --noEmit (strict, noUncheckedIndexedAccess, noUnusedLocals)
npm run build
npm run demo     # scripted session against the built stdio server
```

Last run: **64 passed, 0 failed.** Coverage by area: validation and limits, duplicate rejection and concurrent adds, search behaviour (case, AND semantics, filters, ranking, limit cap), single-row guard and rate limiter and audit log, read-only mode, the Google adapter against a fake Sheets API, an in-process MCP client/server run over the SDK's in-memory transport, the HTTP transport with and without the token (including a full SDK client round trip), and the real stdio server spawned as a child process. No test touches the network or Google.


---

**Need an MCP server or AI agent for your own stack** (CRM, helpdesk, database, internal API)? I build these with the same tests and guardrails. Reach me on [Upwork](https://www.upwork.com/freelancers/~01975cca92b38f6d58) or order a fixed-price package on [Fiverr](https://www.fiverr.com/bergamascocaio/build-a-custom-mcp-server-to-connect-claude-to-your-tools-and-data).
