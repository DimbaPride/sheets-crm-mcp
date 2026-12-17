import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Stateless signed tokens: `v1.<base64url(json payload)>.<base64url(HMAC-SHA256)>`.
 * The payload always carries a type (`typ`) and an expiry (`exp`, epoch seconds), and the type is checked on
 * verification so a token of one kind (e.g. an authorization code) can never be used as another (an access token).
 * Rotating the signing secret invalidates every client registration, code and token at once.
 */
export type TokenType = "client" | "request" | "code" | "access" | "refresh";

export interface Payload {
  typ: TokenType;
  exp: number;
  jti: string;
  [k: string]: unknown;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export class TokenSigner {
  constructor(
    private readonly secret: string,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  nowSeconds(): number {
    return this.now();
  }

  private mac(body: string): Buffer {
    return createHmac("sha256", this.secret).update(body).digest();
  }

  sign(typ: TokenType, ttlSeconds: number, claims: Record<string, unknown> = {}): { token: string; payload: Payload } {
    const payload: Payload = { ...claims, typ, exp: this.now() + ttlSeconds, jti: randomUUID() };
    const body = b64(JSON.stringify(payload));
    return { token: `v1.${body}.${b64(this.mac(body))}`, payload };
  }

  /** Returns the payload only if the signature is valid, the type matches and it has not expired; otherwise undefined. */
  verify(token: string, typ: TokenType): Payload | undefined {
    if (typeof token !== "string" || token.length > 8192) return undefined;
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return undefined;
    const [, body, sig] = parts as [string, string, string];
    const given = Buffer.from(sig, "base64url");
    const expected = this.mac(body);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
    let payload: Payload;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Payload;
    } catch {
      return undefined;
    }
    if (payload.typ !== typ || typeof payload.exp !== "number" || payload.exp <= this.now()) return undefined;
    return payload;
  }
}
