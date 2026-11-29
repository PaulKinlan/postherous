import type { WorkerEnv } from "../types.ts";

export const SESSION_COOKIE_NAME = "postherous_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24 hours

export interface AdminSession {
  sub: string;
  role: "admin" | "uploader";
  iat: number;
  exp: number;
}

/**
 * Constant-time string comparison via SHA-256 + crypto.subtle.timingSafeEqual.
 * Hashes both inputs first so differing lengths never leak timing information.
 */
export async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bufA = new Uint8Array(hashA);
  const bufB = new Uint8Array(hashB);
  // crypto.subtle.timingSafeEqual is available in Workers runtime and Node >=20
  if (typeof (crypto.subtle as unknown as { timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean }).timingSafeEqual === "function") {
    return (crypto.subtle as unknown as { timingSafeEqual: (a: ArrayBufferView, b: ArrayBufferView) => boolean }).timingSafeEqual(bufA, bufB);
  }
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

export function isAdminConfigured(env: WorkerEnv): boolean {
  return Boolean(env.ADMIN_PASSWORD || env.UPLOAD_PASSWORD);
}

/**
 * Validate credentials against ADMIN_PASSWORD (or UPLOAD_PASSWORD).
 */
export async function authenticatePassword(
  password: string,
  env: WorkerEnv,
): Promise<{ valid: boolean; role?: "admin" | "uploader" }> {
  if (!password) return { valid: false };

  if (env.ADMIN_PASSWORD && (await timingSafeStringEqual(password, env.ADMIN_PASSWORD))) {
    return { valid: true, role: "admin" };
  }

  if (env.UPLOAD_PASSWORD && (await timingSafeStringEqual(password, env.UPLOAD_PASSWORD))) {
    // If no separate ADMIN_PASSWORD is configured, UPLOAD_PASSWORD grants admin access (legacy fallback)
    return { valid: true, role: env.ADMIN_PASSWORD ? "uploader" : "admin" };
  }

  return { valid: false };
}

function getSigningSecret(env: WorkerEnv): string | null {
  return env.SESSION_SECRET || env.ADMIN_PASSWORD || env.UPLOAD_PASSWORD || null;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`postherous-session:${secret}`));
  return crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * Create an HMAC-SHA256 signed session token.
 */
export async function createSessionToken(
  session: Omit<AdminSession, "iat" | "exp">,
  env: WorkerEnv,
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<string> {
  const secret = getSigningSecret(env);
  if (!secret) throw new Error("No session signing secret configured");

  const now = Math.floor(Date.now() / 1000);
  const payload: AdminSession = {
    ...session,
    iat: now,
    exp: now + ttlSeconds,
  };

  const payloadB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verify an HMAC-SHA256 signed session token and check expiration.
 */
export async function verifySessionToken(
  token: string,
  env: WorkerEnv,
): Promise<AdminSession | null> {
  const secret = getSigningSecret(env);
  if (!secret || !token) return null;

  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;

  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await importHmacKey(secret);
    const expectedBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
    const expectedB64 = base64UrlEncode(new Uint8Array(expectedBuf));

    if (!(await timingSafeStringEqual(sigB64, expectedB64))) {
      return null;
    }

    const payloadJson = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const session = JSON.parse(payloadJson) as AdminSession;

    const now = Math.floor(Date.now() / 1000);
    if (!session.exp || session.exp <= now) {
      return null;
    }
    if (session.role !== "admin" && session.role !== "uploader") {
      return null;
    }

    return session;
  } catch {
    return null;
  }
}

export function parseCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookieHeader(token: string, isHttps: boolean, maxAge = SESSION_TTL_SECONDS): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildClearSessionCookieHeader(isHttps: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

/**
 * Optional Cloudflare Access verification when CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are configured.
 */
async function verifyCloudflareAccessHeader(request: Request, env: WorkerEnv): Promise<AdminSession | null> {
  if (!env.CF_ACCESS_TEAM_DOMAIN || !env.CF_ACCESS_AUD) return null;
  const jwt = request.headers.get("cf-access-jwt-assertion");
  const email = request.headers.get("cf-access-authenticated-user-email");
  if (!jwt || !email) return null;

  try {
    const parts = jwt.split(".");
    if (parts.length !== 3) return null;
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]))) as { kid?: string; alg?: string };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]))) as {
      aud?: string[];
      exp?: number;
      email?: string;
    };

    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= now) return null;
    if (!Array.isArray(payload.aud) || !payload.aud.includes(env.CF_ACCESS_AUD)) return null;

    const certsUrl = `https://${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
    const res = await fetch(certsUrl);
    if (!res.ok) return null;
    const jwks = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
    const jwk = jwks.keys?.find((k) => k.kid === header.kid);
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64UrlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!verified) return null;

    return {
      sub: payload.email || email,
      role: "admin",
      iat: now,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve authenticated session from HttpOnly cookie or Cloudflare Access JWT.
 * Explicitly does NOT accept `?password=` query parameters.
 */
export async function getAuthenticatedSession(
  request: Request,
  env: WorkerEnv,
): Promise<AdminSession | null> {
  // 1. Check signed HttpOnly cookie
  const cookieToken = parseCookie(request.headers.get("cookie"), SESSION_COOKIE_NAME);
  if (cookieToken) {
    const session = await verifySessionToken(cookieToken, env);
    if (session) return session;
  }

  // 2. Optional Cloudflare Access JWT header
  const cfSession = await verifyCloudflareAccessHeader(request, env);
  if (cfSession) return cfSession;

  return null;
}

function getCsrfSecret(env: WorkerEnv): string | null {
  return getSigningSecret(env) || env.CF_ACCESS_AUD || null;
}

/**
 * Create a stateless HMAC-SHA256 CSRF token bound to the current admin session.
 */
export async function createCsrfToken(session: AdminSession, env: WorkerEnv): Promise<string> {
  const secret = getCsrfSecret(env);
  if (!secret) return "";
  const key = await importHmacKey(secret);
  const message = `csrf:${session.sub}:${session.role}:${session.iat}`;
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return base64UrlEncode(new Uint8Array(sig));
}

/**
 * Verify a CSRF token against the current admin session using constant-time comparison.
 */
export async function verifyCsrfToken(
  token: string,
  session: AdminSession,
  env: WorkerEnv,
): Promise<boolean> {
  if (!token) return false;
  const expected = await createCsrfToken(session, env);
  if (!expected) return false;
  return timingSafeStringEqual(token, expected);
}
