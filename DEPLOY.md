# Deploying the Sheets CRM connector (Render or Fly.io) and adding it to claude.ai

Goal: a small HTTPS service that claude.ai can reach, backed by one Google Sheet, with a reduced tool set if you want one.

> **Verification status.** The server, the OAuth flow and the Sheets adapter's request shapes are covered by automated tests (see README). This deploy kit has **not** been run on Render, Fly.io or Docker (no Docker in the build environment), and nothing has been tested against live claude.ai or a live Google Sheet. Do step 6 (a read-only smoke test) before trusting it with real data.

You need: a Google account, a Render or Fly.io account, a Claude plan that allows custom connectors (Free = one connector; Team/Enterprise = an Owner adds it). Background on what claude.ai requires: [docs/CLAUDE-AI-CONNECTOR.md](docs/CLAUDE-AI-CONNECTOR.md).

## 1. Choose the auth mode

| | Static bearer token | Built-in OAuth (single owner) |
|---|---|---|
| Env vars | `MCP_AUTH_TOKEN` | `PUBLIC_URL`, `OAUTH_OWNER_PASSPHRASE`, `OAUTH_SIGNING_SECRET` |
| In claude.ai | paste the token once (API key / request header) | click Connect, type the passphrase on the consent page |
| Secret lives in | Claude's connector settings (shared by everyone in a Team org) | only on the server; Claude holds short-lived tokens |
| Revoke | change the env var, remove and re-add the connector | rotate `OAUTH_SIGNING_SECRET` (logs everyone out) |

Recommendation: OAuth for a client handover (no long-lived secret pasted anywhere). You may enable both; the server accepts either.

## 2. Google service account and the sheet

1. Google Cloud Console > create or pick a project > **APIs & Services > Library** > enable **Google Sheets API**.
2. **IAM & Admin > Service Accounts > Create**. No project roles are needed.
3. Open the account > **Keys > Add key > Create new key > JSON**. A key file downloads. Treat it as a password; never commit it.
4. Note the account's e-mail (`something@project.iam.gserviceaccount.com`).
5. Open your Google Sheet > **Share** > add that e-mail as **Editor** (Viewer is enough only with `READ_ONLY=true`). The service account can reach only sheets shared with it.
6. Sheet layout: a header row (default row 1) with at least `id`, `name`, `email`; optional `company`, `phone`, `tags`, `notes`, `created_at`. Extra columns are untouched. Different names or a header lower down? Set `COLUMN_MAP` and `HEADER_ROW`, for example:
   ```
   HEADER_ROW=3
   COLUMN_MAP=id=Ref,name=Full Name,email=E-mail,notes=Comments
   ```
   The `id` column must exist and be filled for existing rows (new ones get `C0001`-style ids); the server never deletes or edits anything except the notes cell and appended rows.
7. `SHEET_ID` is the long string in the sheet URL between `/d/` and `/edit`. `SHEET_TAB` is the tab name.

## 3. Scope for this client (optional)

```
ENABLED_TOOLS=search_contacts,add_contact     # only these two tools exist for Claude
READ_ONLY=true                                 # or: no write tools at all
```
Unknown tool names stop the server at startup. Delete and bulk edit do not exist in any configuration.

## 4a. Deploy on Render

1. Push this folder to a Git repo you control (the Dockerfile must be at the repo root, or set the Blueprint's root directory).
2. Render dashboard > **New > Blueprint** > select the repo (uses `render.yaml`).
3. When prompted, fill: `SHEET_ID`, `OAUTH_OWNER_PASSPHRASE` (12+ characters, store it in a password manager), leave `PUBLIC_URL` blank for now. `OAUTH_SIGNING_SECRET` is generated for you.
4. Service > **Environment > Secret Files** > add a file named `service-account.json` and paste the whole key JSON. Render mounts it at `/etc/secrets/service-account.json` (already referenced by `GOOGLE_SERVICE_ACCOUNT_JSON`).
5. After the first deploy copy the service URL (`https://<name>.onrender.com`), set it as `PUBLIC_URL` (origin only, no `/mcp`), and let it redeploy.
6. Free instances sleep after about 15 minutes idle and the first request after sleep can take tens of seconds; claude.ai gives its OAuth endpoints only 10 seconds, so the first connection attempt may fail and need a retry. For a client, use a paid always-on instance (check Render's current pricing).

## 4b. Deploy on Fly.io

```bash
fly launch --no-deploy --copy-config          # accept fly.toml; pick a unique app name
fly secrets set \
  GOOGLE_SERVICE_ACCOUNT_JSON="$(cat service-account.json)" \
  SHEET_ID=<sheet id> \
  OAUTH_OWNER_PASSPHRASE='<12+ chars>' \
  OAUTH_SIGNING_SECRET="$(openssl rand -hex 32)"
fly secrets set PUBLIC_URL=https://<app>.fly.dev
fly deploy
```
`GOOGLE_SERVICE_ACCOUNT_JSON` accepts either a file path or the JSON itself, which is what the command above passes. `fly.toml` scales to zero when idle (same cold-start caveat as above); set `min_machines_running = 1` to keep it warm. Check Fly's current pricing before promising a monthly cost.

## 4c. Any Docker host

```bash
docker build -t sheets-crm-mcp .
docker run -p 3000:3000 \
  -e STORE=sheets -e SHEET_ID=... -e GOOGLE_SERVICE_ACCOUNT_JSON="$(cat service-account.json)" \
  -e PUBLIC_URL=https://crm-mcp.example.com -e OAUTH_OWNER_PASSPHRASE=... -e OAUTH_SIGNING_SECRET=... \
  -e TRUST_PROXY=true sheets-crm-mcp
```
Put it behind HTTPS (claude.ai needs a public HTTPS URL on port 443). The Dockerfile has never been built by the author (no Docker available); the same build steps were run by hand and the production-only dependency install starts and answers correctly.

## 5. Add it in claude.ai

URL to enter: `https://<your-host>/mcp` (this exact string must equal `PUBLIC_URL` + `/mcp`).

- **Free/Pro/Max:** Customize > Connectors > **Add custom connector** > paste the URL.
- **Team/Enterprise:** an Owner goes to Organization settings > Connectors > Add > custom connector > Web, then members open Connectors and click **Connect**.
- **OAuth mode:** leave the OAuth client on the detected/default option (CIMD or automatic registration/DCR both work), click Add, then Connect. A page from your server asks for the owner passphrase; enter it and Authorize. Check that the page shows `claude.ai` as the return host.
- **Static token mode:** choose **API key** (or add a request header named `Authorization` with the value `Bearer <MCP_AUTH_TOKEN>`; Claude sends the value verbatim, so include `Bearer `).
- Settings cannot be edited after adding; to change them remove the connector and add it again.
- Tool permissions can additionally be set per tool in the connector's page (for example set write tools to Blocked).

## 6. Smoke test before real use

1. Deploy with `READ_ONLY=true`, connect, ask Claude to search a contact that you know exists.
2. Switch `READ_ONLY` off (or set `ENABLED_TOOLS`), add a test contact, confirm one row appears at the bottom of the sheet, add the same e-mail again and confirm it is refused.
3. Ask Claude to delete a contact; it should say it has no such tool.

## 7. Rotating secrets

| Secret | How | Effect |
|---|---|---|
| `OAUTH_OWNER_PASSPHRASE` | change the env var, redeploy | existing tokens keep working until they expire (access 1 h, refresh 30 d) unless you also rotate the signing secret |
| `OAUTH_SIGNING_SECRET` | change the env var, redeploy | every client registration and token dies; in claude.ai click Connect again (remove/re-add if it does not recover) |
| `MCP_AUTH_TOKEN` | change the env var, redeploy, remove and re-add the connector with the new value | old token refused immediately |
| Service-account key | Cloud Console > the account > Keys > add a new key, update the secret file/env, redeploy, then delete the old key | |

## 8. Troubleshooting

| Symptom in Claude | Check |
|---|---|
| "Couldn't reach the MCP server" | `curl -i -X POST https://<host>/mcp -H 'content-type: application/json' -d '{}'` must return **401** with a `WWW-Authenticate` header containing `resource_metadata=`. A 404 on `/.well-known/oauth-protected-resource/mcp` or a host that sleeps/cold-starts also gives this. |
| "Authorization with the MCP server failed" | `PUBLIC_URL` must be exactly the origin you entered in Claude (https, no trailing path). Open `<PUBLIC_URL>/.well-known/oauth-authorization-server`: the endpoints must be on that same https origin. Behind a proxy set `TRUST_PROXY=true`. |
| Consent page says "Wrong passphrase" | The passphrase is the env var, case-sensitive. Five failures lock the form for 15 minutes. |
| Server exits at start | The message names the missing/invalid variable (`PUBLIC_URL` needs an origin, passphrase 12+ chars, signing secret 32+ chars, `ENABLED_TOOLS` names must be valid). |
| Tool error `STORAGE: Google Sheets read failed ... 403` or `404` | The sheet is not shared with the service-account e-mail, wrong `SHEET_ID`, or the Sheets API is not enabled. |
| `STORAGE: header row is missing required column(s)` | Fix `HEADER_ROW` / `COLUMN_MAP` or the header text in the sheet. |
| Connection works then drops after an hour | Claude must be able to refresh: the token endpoint answers form-encoded POSTs; if you rotated `OAUTH_SIGNING_SECRET`, reconnect. |
| Audit log empty after restart | Render free and Fly machines have ephemeral disks; `/data/audit.jsonl` is lost on redeploy. Attach a persistent disk/volume mounted at `/data` if you need the audit trail. |
