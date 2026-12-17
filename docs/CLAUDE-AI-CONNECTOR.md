# What claude.ai custom connectors need from this server

Researched 2026-12-17 from Anthropic's and the MCP project's official documentation. Nothing here was tested against live claude.ai (see "Not verified" at the end).

## Findings

1. **Custom connectors accept three kinds of access: OAuth 2.0, a static header credential, or none.** Anthropic's authentication page lists the types `oauth_dcr`, `oauth_cimd`, `oauth_anthropic_creds`, `static_headers` and `none`. `static_headers` is "Fixed credential (API key or bearer token) sent as a request header. On a custom connector, the person adding the connector enters it", available "on Free, Pro, Max, Ultra, Team, and Enterprise plans".
   Source: https://claude.com/docs/connectors/building/authentication.md

2. **A static bearer token therefore works as a custom connector, without OAuth.** In the Add custom connector dialog the owner picks **API key** (or adds a request header) and enters the value. For an `Authorization` header Claude sends the value exactly as typed with no prefix added, so the owner must enter `Bearer <token>` (or choose "Send as: Authorization: Bearer" and enter the token alone). Limits: up to four headers, only approved header names (`authorization`, `x-api-key`, `x-auth-token` work for every connector), and the credential cannot be changed after adding (remove and re-add the connector). On Team/Enterprise one Owner enters it for the whole organization, so every member shares one key.
   Source: https://claude.com/docs/connectors/custom/add-unlisted.md (section "Authenticate with request headers")
   This corrects the earlier README sentence that said claude.ai "may require OAuth": it does not, for custom connectors.

3. **If the connector should use real OAuth (per-user sign-in, no shared secret pasted into Claude), Claude's OAuth client is stricter than the MCP spec.** Requirements, all from the authentication page above:
   - Unauthenticated requests must get **HTTP 401** whose `WWW-Authenticate` header carries `resource_metadata="<url>"`. Claude ignores that header on a 200.
   - The protected resource metadata (RFC 9728) `resource` must equal the MCP URL exactly as the user typed it in Claude, including the path (here `https://<host>/mcp`). Claude uses only the first entry of `authorization_servers`.
   - The authorization server must publish RFC 8414 (or OIDC) metadata, reachable from Anthropic's egress IPs.
   - Client registration: Claude uses **Dynamic Client Registration (RFC 7591)** or, when the metadata advertises `client_id_metadata_document_supported: true` plus `"none"` in `token_endpoint_auth_methods_supported`, a Client ID Metadata Document; otherwise it falls back to DCR. DCR registers Claude as a **public client**. Customers may also enter their own client ID.
   - **PKCE with `S256`** on every authorization request; the server should advertise `code_challenge_methods_supported: ["S256"]`.
   - Redirect URI for claude.ai web, Desktop, mobile and Cowork: exactly `https://claude.ai/api/mcp/auth_callback`. Anthropic notes it may change to `https://claude.com/api/mcp/auth_callback`, so allow both. Claude Code uses an RFC 8252 loopback redirect (`http://localhost:<port>/callback`, `http://127.0.0.1:<port>/callback`) on a changing port.
   - The consent screen should display the redirect URI's hostname clearly.
   - `/token` must accept `application/x-www-form-urlencoded`; return `invalid_grant` for dead refresh tokens; **rotate refresh tokens** for public clients and return the new one in the same response. Claude refreshes on a 401 and up to five minutes before expiry. Discovery, registration and token endpoints must answer within 10 seconds (30 s for refresh).
   - `client_credentials` (machine-to-machine) is not supported.
   - The `resource` parameter (RFC 8707) is sent on authorization and token requests; tokens must be audience-checked.

4. **Authless is also allowed** ("No authentication: the server accepts requests from anyone who has its URL"). It is not acceptable for a CRM and this server does not offer it.

5. **Connection path.** Claude connects from Anthropic's infrastructure, so the server must be reachable from the public internet over HTTPS on port 443 (Streamable HTTP; a URL ending in `/sse` selects the legacy SSE transport). Free plan: one custom connector. Team/Enterprise: an Owner adds it under Organization settings > Connectors, members then connect.
   Source: https://claude.com/docs/connectors/custom/add-unlisted.md

6. **The MCP authorization spec** (2025-06-18) requires of an HTTP MCP server that uses auth: RFC 9728 protected resource metadata with `authorization_servers`; `WWW-Authenticate` on 401 pointing at it; token audience validation per RFC 8707; invalid or expired tokens get 401; HTTPS for all AS endpoints; exact redirect URI matching; PKCE; short-lived access tokens and rotated refresh tokens for public clients; no tokens in query strings.
   Source: https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization

## What this server implements

Two auth modes, usable alone or together (the server needs at least one):

| Mode | Configure | When to use |
|---|---|---|
| **Static bearer** | `MCP_AUTH_TOKEN` | Fastest. One shared key, entered once in the claude.ai dialog. Fine for a single owner/small team. Rotating means changing the env var and re-adding the connector. |
| **Built-in OAuth 2.1 (single owner)** | `PUBLIC_URL`, `OAUTH_OWNER_PASSPHRASE`, `OAUTH_SIGNING_SECRET` | Claude signs in through a consent page protected by the owner passphrase; no long-lived secret is pasted into Claude; tokens expire and refresh. |

OAuth mode (code in `src/oauth/`, mounted in `src/transports/http.ts`) uses the MCP SDK's own `mcpAuthRouter` for `/authorize`, `/token`, `/register`, `/revoke` and the RFC 8414 and RFC 9728 metadata documents, plus a provider that supplies the decisions:

- **Stateless signed tokens** (HMAC-SHA256, `src/oauth/tokens.ts`): client registrations, authorization requests, codes, access tokens (default 1 h) and refresh tokens (default 30 days) are all signed blobs with a type and expiry, so no database is needed and a restart or free-tier sleep does not log anyone out. Rotating `OAUTH_SIGNING_SECRET` invalidates everything.
- **Consent**: `/authorize` shows a page asking for the owner passphrase (constant-time comparison; 5 failures per IP or 30 total in 15 minutes lock the form). Only after the right passphrase is a code issued. Page headers: `no-store`, `frame-ancestors 'none'`.
- **Redirect URIs** are validated at registration against an allowlist: the two claude.ai/claude.com callbacks, anything in `OAUTH_EXTRA_REDIRECT_URIS`, and (unless `OAUTH_ALLOW_LOOPBACK=false`) `http` loopback addresses for Claude Code. Anything else is refused with `invalid_client_metadata`.
- **PKCE S256 required**; codes are single use (in memory) and expire in 5 minutes; refresh tokens rotate and a replayed one is refused.
- **Resource binding**: tokens carry `resource = PUBLIC_URL/mcp`; a different `resource` is refused with `invalid_target`.
- **401 contract**: no/invalid/expired token returns 401 with `WWW-Authenticate: Bearer realm="sheets-crm-mcp", [error="invalid_token",] resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"`.
- All clients are registered as **public** clients (`token_endpoint_auth_method: none`); a client secret would need storage.

Known limits of the stateless design (honest list): single-use codes, refresh rotation and revocation are remembered in memory only, so after a restart a stolen, already-used refresh token inside its lifetime would work again, and revocation does not survive a restart. Revoke everything by rotating `OAUTH_SIGNING_SECRET`. It is a single-owner design: anyone who knows the passphrase is "the owner"; there are no per-user identities and the audit log does not record which person approved.

## Not verified

- No test against live claude.ai. The flow is verified with the official MCP SDK client (discovery, DCR, PKCE, code exchange, tool call) and raw HTTP tests, over plain HTTP on 127.0.0.1. Claude's exact registration payload, its handling of the trailing-slash issuer (`https://host/`, the SDK's default form) and the `Bearer` challenge are taken from the docs above, not observed.
- Not run behind a real TLS proxy (Render/Fly). `TRUST_PROXY=true` is required there so per-IP rate limits see the client address.
- The static-bearer path through the claude.ai dialog is documented by Anthropic but was not exercised here.
