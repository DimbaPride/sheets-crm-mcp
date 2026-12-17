import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { OAuthConfig } from "../config.js";
import { renderConsentPage } from "./consent.js";
import { TokenSigner } from "./tokens.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CODE_TTL = 300;
const REQUEST_TTL = 600;
const CLIENT_TTL = 400 * 86400;
const MAX_FAILS_PER_IP = 5;
const MAX_FAILS_TOTAL = 30;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

const sha = (s: string) => createHash("sha256").update(s).digest();

/**
 * Single-owner OAuth 2.1 authorization server, built on the MCP SDK's auth handlers (it supplies /authorize,
 * /token, /register, /revoke and the RFC 8414 / RFC 9728 metadata; this class supplies the decisions).
 *
 * Design: everything is a signed, stateless token (see tokens.ts), so nothing is stored on disk and a restart or
 * free-tier sleep does not log the user out. Consequences, stated honestly: single-use of authorization codes,
 * refresh-token rotation and revocation are tracked in memory only, so they reset on restart. Rotating
 * OAUTH_SIGNING_SECRET revokes everything.
 */
export class OwnerOAuthProvider implements OAuthServerProvider {
  private readonly signer: TokenSigner;
  private readonly spent = new Map<string, number>(); // jti -> exp (codes, rotated/revoked refresh tokens, revoked access tokens)
  private readonly failsByIp = new Map<string, number[]>();
  private failsTotal: number[] = [];

  constructor(
    private readonly cfg: OAuthConfig,
    now?: () => number,
  ) {
    this.signer = new TokenSigner(cfg.signingSecret, now);
  }

  // ---- clients (stateless dynamic registration) ---------------------------------------------------------------

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId) => this.clientFromId(clientId),
      registerClient: (client) => {
        const uris = client.redirect_uris ?? [];
        if (!uris.length) throw new InvalidClientMetadataError("redirect_uris is required.");
        for (const u of uris) this.assertRedirectAllowed(String(u));
        const { token, payload } = this.signer.sign("client", CLIENT_TTL, {
          uris: uris.map(String),
          name: (client.client_name ?? "").slice(0, 100),
        });
        return {
          ...client,
          // Always a public client (PKCE protects the code exchange); a secret would have to be stored to be checked.
          token_endpoint_auth_method: "none",
          client_secret: undefined,
          client_secret_expires_at: undefined,
          client_id: token,
          client_id_issued_at: payload.exp - CLIENT_TTL,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        };
      },
    };
  }

  private clientFromId(clientId: string): OAuthClientInformationFull | undefined {
    const p = this.signer.verify(clientId, "client");
    if (!p) return undefined;
    return {
      client_id: clientId,
      redirect_uris: p.uris as string[],
      client_name: (p.name as string) || undefined,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    };
  }

  /** Redirect URIs must be exact matches of the allowlist (claude.ai callbacks + configured extras) or loopback. */
  assertRedirectAllowed(uri: string): void {
    let u: URL;
    try {
      u = new URL(uri);
    } catch {
      throw new InvalidClientMetadataError(`Invalid redirect_uri: ${uri}`);
    }
    if (u.hash) throw new InvalidClientMetadataError("redirect_uri must not contain a fragment.");
    if (this.cfg.allowedRedirectUris.includes(uri)) return;
    if (this.cfg.allowLoopback && u.protocol === "http:" && LOOPBACK.has(u.hostname)) return;
    throw new InvalidClientMetadataError(`redirect_uri is not allowed by this server: ${u.origin}${u.pathname}`);
  }

  // ---- authorization (consent page protected by the owner passphrase) --------------------------------------------

  private checkResource(resource: URL | undefined): void {
    if (resource && resource.href.replace(/\/$/, "") !== this.cfg.resourceUrl.href.replace(/\/$/, "")) {
      throw new InvalidTargetError("The requested resource is not served by this server.");
    }
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.checkResource(params.resource);
    const { token } = this.signer.sign("request", REQUEST_TTL, {
      cid: client.client_id,
      ru: params.redirectUri,
      st: params.state ?? null,
      cc: params.codeChallenge,
      sc: params.scopes ?? [],
    });
    this.sendConsent(res, 200, { req: token, clientName: client.client_name, redirectUri: params.redirectUri });
  }

  private sendConsent(res: Response, status: number, view: { req: string; clientName?: string | undefined; redirectUri: string; error?: string }): void {
    res
      .status(status)
      .set({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
      })
      .send(renderConsentPage(view));
  }

  private tooManyFails(ip: string): boolean {
    const cutoff = Date.now() - FAIL_WINDOW_MS;
    this.failsTotal = this.failsTotal.filter((t) => t > cutoff);
    const mine = (this.failsByIp.get(ip) ?? []).filter((t) => t > cutoff);
    this.failsByIp.set(ip, mine);
    return mine.length >= MAX_FAILS_PER_IP || this.failsTotal.length >= MAX_FAILS_TOTAL;
  }

  /** Express handler for the consent form POST (mounted by the HTTP transport at /oauth/consent). */
  handleConsent = (req: Request, res: Response): void => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reqToken = typeof body.req === "string" ? body.req : "";
    const pass = typeof body.passphrase === "string" ? body.passphrase : "";
    const rq = this.signer.verify(reqToken, "request");
    if (!rq) {
      res.status(400).set("Cache-Control", "no-store").type("text/plain").send("This authorization request is invalid or has expired. Start the connection again from Claude.");
      return;
    }
    const redirectUri = rq.ru as string;
    const client = this.clientFromId(rq.cid as string);
    if (!client) {
      res.status(400).set("Cache-Control", "no-store").type("text/plain").send("Unknown or expired client. Remove and re-add the connector in Claude.");
      return;
    }
    const ip = req.ip ?? "unknown";
    if (this.tooManyFails(ip)) {
      this.sendConsent(res, 429, { req: reqToken, clientName: client.client_name, redirectUri, error: "Too many failed attempts. Wait 15 minutes and try again." });
      return;
    }
    if (!timingSafeEqual(sha(pass), sha(this.cfg.ownerPassphrase))) {
      const now = Date.now();
      this.failsByIp.set(ip, [...(this.failsByIp.get(ip) ?? []), now]);
      this.failsTotal.push(now);
      console.error("[oauth] consent: wrong passphrase");
      this.sendConsent(res, 401, { req: reqToken, clientName: client.client_name, redirectUri, error: "Wrong passphrase." });
      return;
    }
    const { token: code } = this.signer.sign("code", CODE_TTL, { cid: rq.cid, ru: redirectUri, cc: rq.cc, sc: rq.sc });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    if (typeof rq.st === "string") target.searchParams.set("state", rq.st);
    console.error("[oauth] consent: owner approved a client");
    res.set("Cache-Control", "no-store").redirect(303, target.href);
  };

  // ---- token endpoint ------------------------------------------------------------------------------------------

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const p = this.signer.verify(authorizationCode, "code");
    if (!p || p.cid !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code.");
    return p.cc as string;
  }

  private markSpent(jti: string, exp: number): boolean {
    const now = this.signer.nowSeconds();
    for (const [k, v] of this.spent) if (v <= now) this.spent.delete(k);
    if (this.spent.has(jti)) return false;
    this.spent.set(jti, exp);
    return true;
  }

  private issue(clientId: string, scopes: string[]): OAuthTokens {
    const access = this.signer.sign("access", this.cfg.accessTtlSeconds, { cid: clientId, sc: scopes, res: this.cfg.resourceUrl.href });
    const refresh = this.signer.sign("refresh", this.cfg.refreshTtlSeconds, { cid: clientId, sc: scopes });
    return {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: this.cfg.accessTtlSeconds,
      refresh_token: refresh.token,
      ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    };
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const p = this.signer.verify(authorizationCode, "code");
    if (!p || p.cid !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code.");
    if (redirectUri !== undefined && redirectUri !== p.ru) throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    this.checkResource(resource);
    if (!this.markSpent(p.jti, p.exp)) throw new InvalidGrantError("Authorization code was already used.");
    return this.issue(client.client_id, (p.sc as string[]) ?? []);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const p = this.signer.verify(refreshToken, "refresh");
    if (!p || p.cid !== client.client_id) throw new InvalidGrantError("Invalid or expired refresh token.");
    this.checkResource(resource);
    const granted = (p.sc as string[]) ?? [];
    if (scopes?.some((s) => !granted.includes(s))) throw new InvalidRequestError("Requested scope exceeds the original grant.");
    if (!this.markSpent(p.jti, p.exp)) throw new InvalidGrantError("Refresh token was already used or revoked.");
    return this.issue(client.client_id, scopes ?? granted);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const p = this.signer.verify(token, "access");
    if (!p || this.spent.has(p.jti)) throw new InvalidTokenError("Invalid or expired access token.");
    return { token, clientId: p.cid as string, scopes: (p.sc as string[]) ?? [], expiresAt: p.exp, resource: new URL(p.res as string) };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    for (const typ of ["refresh", "access"] as const) {
      const p = this.signer.verify(request.token, typ);
      if (p && p.cid === client.client_id) this.markSpent(p.jti, p.exp);
    }
  }
}
