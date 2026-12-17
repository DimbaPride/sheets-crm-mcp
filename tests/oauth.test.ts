import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp, listen } from "../src/transports/http.js";
import { testRuntime } from "./helpers.js";

const PASS = "correct horse battery staple";
const SECRET = "s".repeat(40);
const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); await once(s, "close"); }
});

async function freePort(): Promise<number> {
  const s = createNetServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = (s.address() as AddressInfo).port;
  s.close();
  await once(s, "close");
  return port;
}

const clock = { t: 1_800_000_000 };

async function boot(port: number, env: Record<string, string>) {
  const base = `http://127.0.0.1:${port}`;
  const { rt } = await testRuntime({ MCP_AUTH_TOKEN: "", PUBLIC_URL: base, OAUTH_OWNER_PASSPHRASE: PASS, OAUTH_SIGNING_SECRET: SECRET, ...env });
  servers.push(await listen(createHttpApp(rt, { now: () => clock.t }), "127.0.0.1", port));
  return { base, mcp: `${base}/mcp` };
}

async function start(env: Record<string, string> = {}) {
  clock.t = 1_800_000_000;
  return boot(await freePort(), env);
}

async function stopAll() {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); await once(s, "close"); }
  await new Promise((r) => setTimeout(r, 100)); // let the client pool notice the closed sockets
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

const jsonPost = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const formPost = (url: string, body: Record<string, string>) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), redirect: "manual" });

async function register(base: string, redirect = CLAUDE_CB) {
  const r = await jsonPost(`${base}/register`, {
    client_name: "Claude",
    redirect_uris: [redirect],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

/** Walks /authorize -> consent form -> POST consent. `consent` is the browser's next response. */
async function authorize(base: string, clientId: string, challenge: string, opts: { passphrase?: string; redirect?: string; resource?: string } = {}) {
  const redirect = opts.redirect ?? CLAUDE_CB;
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-1",
    resource: opts.resource ?? `${base}/mcp`,
  });
  const page = await fetch(`${base}/authorize?${q}`, { redirect: "manual" });
  if (page.status !== 200) return { page, consent: undefined as Response | undefined };
  const html = await page.text();
  const req = /name="req" value="([^"]+)"/.exec(html)![1]!;
  const consent = await formPost(`${base}/oauth/consent`, { req, passphrase: opts.passphrase ?? PASS });
  return { page, consent };
}

const codeFrom = (consent: Response | undefined) => new URL(consent!.headers.get("location")!).searchParams.get("code")!;
const errorCode = async (r: Response) => ((await r.json()) as { error: string }).error;

async function fullFlow(base: string) {
  const { body } = await register(base);
  const clientId = body.client_id as string;
  const { verifier, challenge } = pkce();
  const { consent } = await authorize(base, clientId, challenge);
  const loc = new URL(consent!.headers.get("location")!);
  const code = loc.searchParams.get("code")!;
  const tok = await formPost(`${base}/token`, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: CLAUDE_CB, resource: `${base}/mcp` });
  return { clientId, verifier, code, loc, tok, tokens: (await tok.clone().json()) as Record<string, string> };
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "raw", version: "0" } } };
const mcpHeaders = (token?: string) => ({ connection: "close", "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) });
const callMcp = (mcp: string, token?: string) => fetch(mcp, { method: "POST", headers: mcpHeaders(token), body: JSON.stringify(INIT) });

describe("OAuth: discovery", () => {
  it("answers an unauthenticated MCP call with 401 and a resource_metadata pointer", async () => {
    const { base, mcp } = await start();
    const r = await callMcp(mcp);
    expect(r.status).toBe(401);
    const h = r.headers.get("www-authenticate")!;
    expect(h).toMatch(/^Bearer /);
    expect(h).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
    expect(h).not.toContain("invalid_token"); // no token was presented
  });

  it("serves RFC 9728 protected resource metadata whose resource equals the MCP URL", async () => {
    const { base, mcp } = await start();
    const prm = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe(mcp);
    expect(prm.authorization_servers[0]).toBe(`${base}/`);
  });

  it("serves RFC 8414 metadata advertising DCR, S256 PKCE, public clients and refresh", async () => {
    const { base } = await start();
    const md = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(md.authorization_endpoint).toBe(`${base}/authorize`);
    expect(md.token_endpoint).toBe(`${base}/token`);
    expect(md.registration_endpoint).toBe(`${base}/register`);
    expect(md.code_challenge_methods_supported).toEqual(["S256"]);
    expect(md.token_endpoint_auth_methods_supported).toContain("none");
    expect(md.grant_types_supported).toEqual(expect.arrayContaining(["authorization_code", "refresh_token"]));
  });
});

describe("OAuth: registration and redirect URIs", () => {
  it("registers claude.ai's callback as a public client (DCR)", async () => {
    const { base } = await start();
    const { status, body } = await register(base);
    expect(status).toBe(201);
    expect(body.client_id).toBeTruthy();
    expect(body.client_secret).toBeUndefined();
    expect(body.token_endpoint_auth_method).toBe("none");
  });

  it("accepts the claude.com callback and loopback URIs (Claude Code)", async () => {
    const { base } = await start();
    expect((await register(base, "https://claude.com/api/mcp/auth_callback")).status).toBe(201);
    expect((await register(base, "http://localhost:3118/callback")).status).toBe(201);
    expect((await register(base, "http://127.0.0.1:40000/callback")).status).toBe(201);
  });

  it("rejects registration of an arbitrary or plain-http redirect URI", async () => {
    const { base } = await start();
    for (const bad of ["https://evil.example/cb", "http://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/../x", "javascript:alert(1)", "not a url"]) {
      const r = await register(base, bad);
      expect(r.status, bad).toBe(400);
    }
  });

  it("can disable loopback redirects and add extra allowed redirects by config", async () => {
    const { base } = await start({ OAUTH_ALLOW_LOOPBACK: "false", OAUTH_EXTRA_REDIRECT_URIS: "https://app.example/cb" });
    expect((await register(base, "http://localhost:3118/callback")).status).toBe(400);
    expect((await register(base, "https://app.example/cb")).status).toBe(201);
  });

  it("refuses /authorize for an unregistered redirect_uri and an unknown client, with no consent page and no redirect", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const { challenge } = pkce();
    const bad = await authorize(base, body.client_id as string, challenge, { redirect: "https://evil.example/cb" });
    expect(bad.page.status).toBe(400);
    expect(bad.page.headers.get("location")).toBeNull();
    const unknown = await authorize(base, "not-a-client", challenge);
    expect(unknown.page.status).toBe(400);
  });
});

describe("OAuth: authorization code + PKCE", () => {
  it("completes the flow: consent, code, token, then the token opens the MCP endpoint", async () => {
    const { base, mcp } = await start();
    const f = await fullFlow(base);
    expect(f.loc.origin + f.loc.pathname).toBe(CLAUDE_CB);
    expect(f.loc.searchParams.get("state")).toBe("st-1");
    expect(f.tok.status).toBe(200);
    expect(f.tokens.token_type).toBe("Bearer");
    expect(f.tokens.refresh_token).toBeTruthy();
    expect(Number(f.tokens.expires_in)).toBe(3600);
    const ok = await callMcp(mcp, f.tokens.access_token);
    expect(ok.status).toBe(200);
    await ok.body?.cancel();
  });

  it("consent page is hardened (no framing, no caching) and shows the redirect host", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const q = new URLSearchParams({ response_type: "code", client_id: body.client_id as string, redirect_uri: CLAUDE_CB, code_challenge: pkce().challenge, code_challenge_method: "S256" });
    const r = await fetch(`${base}/authorize?${q}`);
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.text()).toContain("claude.ai");
  });

  it("rejects a wrong PKCE verifier", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const clientId = body.client_id as string;
    const { consent } = await authorize(base, clientId, pkce().challenge);
    const tok = await formPost(`${base}/token`, { grant_type: "authorization_code", code: codeFrom(consent), code_verifier: pkce().verifier, client_id: clientId, redirect_uri: CLAUDE_CB });
    expect(tok.status).toBe(400);
    expect(await errorCode(tok)).toBe("invalid_grant");
  });

  it("rejects /authorize without PKCE or with the plain method", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const id = encodeURIComponent(body.client_id as string);
    const ru = encodeURIComponent(CLAUDE_CB);
    const noPkce = await fetch(`${base}/authorize?response_type=code&client_id=${id}&redirect_uri=${ru}`, { redirect: "manual" });
    expect(noPkce.status).toBe(302);
    expect(noPkce.headers.get("location")).toContain("error=invalid_request");
    const plain = await fetch(`${base}/authorize?response_type=code&code_challenge=abc&code_challenge_method=plain&client_id=${id}&redirect_uri=${ru}`, { redirect: "manual" });
    expect(plain.headers.get("location")).toContain("error=invalid_request");
  });

  it("a wrong passphrase gets 401, no code, and the form again; the right one then works", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const { challenge } = pkce();
    const bad = await authorize(base, body.client_id as string, challenge, { passphrase: "nope nope nope" });
    expect(bad.consent!.status).toBe(401);
    expect(bad.consent!.headers.get("location")).toBeNull();
    expect(await bad.consent!.text()).toContain("Wrong passphrase");
    const good = await authorize(base, body.client_id as string, challenge);
    expect(good.consent!.status).toBe(303);
  });

  it("locks out after repeated wrong passphrases, even for the right one", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const { challenge } = pkce();
    for (let i = 0; i < 5; i++) expect((await authorize(base, body.client_id as string, challenge, { passphrase: "wrong-wrong-wrong" })).consent!.status).toBe(401);
    expect((await authorize(base, body.client_id as string, challenge)).consent!.status).toBe(429);
  });

  it("rejects a forged or tampered consent request", async () => {
    const { base } = await start();
    const r = await formPost(`${base}/oauth/consent`, { req: "v1.e30.AAAA", passphrase: PASS });
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
  });

  it("an authorization code is single use", async () => {
    const { base } = await start();
    const f = await fullFlow(base);
    const again = await formPost(`${base}/token`, { grant_type: "authorization_code", code: f.code, code_verifier: f.verifier, client_id: f.clientId, redirect_uri: CLAUDE_CB });
    expect(again.status).toBe(400);
    expect(await errorCode(again)).toBe("invalid_grant");
  });

  it("an authorization code expires after 5 minutes", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const clientId = body.client_id as string;
    const { verifier, challenge } = pkce();
    const { consent } = await authorize(base, clientId, challenge);
    const code = codeFrom(consent);
    clock.t += 301;
    const tok = await formPost(`${base}/token`, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: CLAUDE_CB });
    expect(tok.status).toBe(400);
  });

  it("a code cannot be redeemed by another client or with another redirect_uri", async () => {
    const { base } = await start();
    const a = (await register(base)).body.client_id as string;
    const b = (await register(base, "https://claude.com/api/mcp/auth_callback")).body.client_id as string;
    const { verifier, challenge } = pkce();
    const { consent } = await authorize(base, a, challenge);
    const code = codeFrom(consent);
    const other = await formPost(`${base}/token`, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: b, redirect_uri: CLAUDE_CB });
    expect(other.status).toBe(400);
    const wrongRedirect = await formPost(`${base}/token`, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: a, redirect_uri: "https://claude.com/api/mcp/auth_callback" });
    expect(wrongRedirect.status).toBe(400);
  });

  it("refuses a resource indicator that is not this server", async () => {
    const { base } = await start();
    const { body } = await register(base);
    const { page } = await authorize(base, body.client_id as string, pkce().challenge, { resource: "https://other.example/mcp" });
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toContain("error=invalid_target");
  });
});

describe("OAuth: tokens", () => {
  it("rejects garbage, a tampered token, and refresh/code tokens used as access tokens (401 + challenge)", async () => {
    const { mcp, base } = await start();
    const f = await fullFlow(base);
    const tampered = f.tokens.access_token!.slice(0, -2) + "xx";
    for (const t of ["garbage", tampered, f.tokens.refresh_token!, f.code]) {
      const r = await callMcp(mcp, t);
      expect(r.status, t.slice(0, 12)).toBe(401);
      const h = r.headers.get("www-authenticate")!;
      expect(h).toContain('error="invalid_token"');
      expect(h).toContain("resource_metadata=");
    }
  });

  it("rejects an expired access token with 401 invalid_token", async () => {
    const { base, mcp } = await start();
    const f = await fullFlow(base);
    clock.t += 3599;
    const live = await callMcp(mcp, f.tokens.access_token);
    expect(live.status).toBe(200);
    await live.body?.cancel();
    clock.t += 2;
    const dead = await callMcp(mcp, f.tokens.access_token);
    expect(dead.status).toBe(401);
    expect(dead.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("refreshes: a new access token works, the refresh token rotates, the old one is dead", async () => {
    const { base, mcp } = await start();
    const f = await fullFlow(base);
    clock.t += 4000; // the access token has expired
    const r = await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: f.tokens.refresh_token!, client_id: f.clientId });
    expect(r.status).toBe(200);
    const t2 = (await r.json()) as Record<string, string>;
    expect(t2.refresh_token).not.toBe(f.tokens.refresh_token);
    const ok = await callMcp(mcp, t2.access_token);
    expect(ok.status).toBe(200);
    await ok.body?.cancel();
    const replay = await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: f.tokens.refresh_token!, client_id: f.clientId });
    expect(replay.status).toBe(400);
    expect(await errorCode(replay)).toBe("invalid_grant");
  });

  it("rejects a refresh token after its lifetime, a bogus one, and one presented by another client", async () => {
    const { base } = await start({ OAUTH_REFRESH_TTL_DAYS: "1" });
    const f = await fullFlow(base);
    const other = (await register(base, "https://claude.com/api/mcp/auth_callback")).body.client_id as string;
    expect((await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: f.tokens.refresh_token!, client_id: other })).status).toBe(400);
    expect((await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: "bogus", client_id: f.clientId })).status).toBe(400);
    clock.t += 86400 + 1;
    const r = await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: f.tokens.refresh_token!, client_id: f.clientId });
    expect(r.status).toBe(400);
    expect(await errorCode(r)).toBe("invalid_grant");
  });

  it("revocation kills the refresh token", async () => {
    const { base } = await start();
    const f = await fullFlow(base);
    const rev = await formPost(`${base}/revoke`, { token: f.tokens.refresh_token!, client_id: f.clientId });
    expect(rev.status).toBe(200);
    const r = await formPost(`${base}/token`, { grant_type: "refresh_token", refresh_token: f.tokens.refresh_token!, client_id: f.clientId });
    expect(r.status).toBe(400);
  });

  it("a different signing secret (rotation) invalidates previously issued tokens", async () => {
    const a = await start();
    const f = await fullFlow(a.base);
    await stopAll();
    await boot(Number(new URL(a.base).port), { OAUTH_SIGNING_SECRET: "z".repeat(40) });
    expect((await callMcp(a.mcp, f.tokens.access_token)).status).toBe(401);
  });

  it("tokens survive a server restart with the same secret (stateless)", async () => {
    const a = await start();
    const f = await fullFlow(a.base);
    await stopAll();
    await boot(Number(new URL(a.base).port), {});
    const r = await callMcp(a.mcp, f.tokens.access_token);
    expect(r.status).toBe(200);
    await r.body?.cancel();
  });
});

describe("OAuth and static bearer together", () => {
  it("accepts either the static token or an OAuth token, and still 401s everything else", async () => {
    const { base, mcp } = await start({ MCP_AUTH_TOKEN: "static-token-123" });
    const stat = await callMcp(mcp, "static-token-123");
    expect(stat.status).toBe(200);
    await stat.body?.cancel();
    const f = await fullFlow(base);
    const oa = await callMcp(mcp, f.tokens.access_token);
    expect(oa.status).toBe(200);
    await oa.body?.cancel();
    expect((await callMcp(mcp, "wrong")).status).toBe(401);
  });

  it("GET and DELETE on /mcp also require a token; /health stays open", async () => {
    const { base, mcp } = await start();
    expect((await fetch(mcp)).status).toBe(401);
    expect((await fetch(mcp, { method: "DELETE" })).status).toBe(401);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});

describe("OAuth: configuration validation", () => {
  it("refuses partial OAuth config, short secrets, and a PUBLIC_URL with a path", async () => {
    await expect(testRuntime({ PUBLIC_URL: "https://x.example" })).rejects.toThrow(/all of PUBLIC_URL/);
    await expect(testRuntime({ PUBLIC_URL: "https://x.example", OAUTH_OWNER_PASSPHRASE: "short", OAUTH_SIGNING_SECRET: SECRET })).rejects.toThrow(/12 characters/);
    await expect(testRuntime({ PUBLIC_URL: "https://x.example", OAUTH_OWNER_PASSPHRASE: PASS, OAUTH_SIGNING_SECRET: "short" })).rejects.toThrow(/32 characters/);
    await expect(testRuntime({ PUBLIC_URL: "https://x.example/app", OAUTH_OWNER_PASSPHRASE: PASS, OAUTH_SIGNING_SECRET: SECRET })).rejects.toThrow(/origin only/);
  });

  it("refuses to start the HTTP app with neither a static token nor OAuth", async () => {
    const { rt } = await testRuntime({ MCP_AUTH_TOKEN: "" });
    expect(() => createHttpApp(rt)).toThrow(/MCP_AUTH_TOKEN/);
  });
});

describe("OAuth with the official SDK client (discovery, DCR, PKCE, token exchange done by the SDK)", () => {
  it("connects, lists tools and calls one using only the OAuth flow", async () => {
    const { base, mcp } = await start();
    let saved: OAuthTokens | undefined;
    let clientInfo: OAuthClientInformationMixed | undefined;
    let verifier = "";
    let authUrl: URL | undefined;
    const redirectUrl = "http://localhost:8123/callback";
    const provider: OAuthClientProvider = {
      redirectUrl,
      clientMetadata: { client_name: "Test client", redirect_uris: [redirectUrl], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
      clientInformation: () => clientInfo,
      saveClientInformation: (i) => void (clientInfo = i),
      tokens: () => saved,
      saveTokens: (t) => void (saved = t),
      redirectToAuthorization: (u) => void (authUrl = u),
      saveCodeVerifier: (v) => void (verifier = v),
      codeVerifier: () => verifier,
    };

    const first = new StreamableHTTPClientTransport(new URL(mcp), { authProvider: provider });
    await expect(new Client({ name: "sdk", version: "0" }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(authUrl).toBeDefined();
    expect(authUrl!.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl!.searchParams.get("resource")).toBe(mcp);

    const page = await fetch(authUrl!, { redirect: "manual" });
    const req = /name="req" value="([^"]+)"/.exec(await page.text())![1]!;
    const consent = await formPost(`${base}/oauth/consent`, { req, passphrase: PASS });
    await first.finishAuth(codeFrom(consent));
    expect(saved?.access_token).toBeTruthy();

    const client = new Client({ name: "sdk", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp), { authProvider: provider }));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("search_contacts");
    const r = (await client.callTool({ name: "search_contacts", arguments: { query: "lumenfield" } })) as unknown as { structuredContent: { total_matches: number } };
    expect(r.structuredContent.total_matches).toBe(2);
    await client.close();
  });
});
