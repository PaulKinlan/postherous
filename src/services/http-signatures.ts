import type { WorkerEnv } from "../types.ts";
import { resolveCanonicalBaseUrl } from "../lib/utils.ts";

/**
 * Format an RSA PEM string with clean 64-character line wrapping.
 */
export function formatPemKey(pemKey: string, keyType: "PUBLIC KEY" | "PRIVATE KEY"): string {
  const keyContent = pemKey
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const lines = keyContent.match(/.{1,64}/g) || [];
  return `-----BEGIN ${keyType}-----\n${lines.join("\n")}\n-----END ${keyType}-----`;
}

function pemToBytes(pem: string): Uint8Array<ArrayBuffer> {
  const cleaned = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Import the ActivityPub RSA private key from Worker env secrets.
 */
async function importPrivateKey(env: WorkerEnv): Promise<CryptoKey | null> {
  if (!env.ACTIVITYPUB_PRIVATE_KEY) return null;
  const der = pemToBytes(env.ACTIVITYPUB_PRIVATE_KEY);
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

/**
 * Retrieve the formatted RSA public key PEM for the ActivityPub Actor document.
 */
export async function getPublicKeyPem(env: WorkerEnv): Promise<string> {
  if (env.ACTIVITYPUB_PUBLIC_KEY) {
    return formatPemKey(env.ACTIVITYPUB_PUBLIC_KEY, "PUBLIC KEY");
  }
  // Ephemeral fallback for unconfigured local/test environments only
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  return formatPemKey(bytesToBase64(new Uint8Array(spki)), "PUBLIC KEY");
}

/**
 * Create an RFC 3230 SHA-256 Digest header value for a request body.
 */
export async function createDigest(body: string): Promise<string> {
  const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return `SHA-256=${bytesToBase64(new Uint8Array(hashBuffer))}`;
}

/**
 * Create draft-cavage HTTP Signature headers for outbound ActivityPub POST requests.
 * Signs `(request-target) host date digest` using the exact Date header included in the request.
 */
export async function createActivityPubHeaders(
  env: WorkerEnv,
  method: string,
  targetUrl: string,
  body?: string,
  actorBaseUrl?: string,
): Promise<Record<string, string>> {
  const date = new Date().toUTCString();
  const headers: Record<string, string> = {
    "Content-Type": "application/activity+json",
    Accept: "application/activity+json",
    "User-Agent": "Postherous/2.0 (Cloudflare Workers ActivityPub)",
    Date: date,
  };

  let digest: string | undefined;
  if (body !== undefined) {
    digest = await createDigest(body);
    headers["Digest"] = digest;
  }

  const privateKey = await importPrivateKey(env);
  if (!privateKey) {
    return headers;
  }

  const urlObj = new URL(targetUrl);
  const signingParts = [
    `(request-target): ${method.toLowerCase()} ${urlObj.pathname}${urlObj.search}`,
    `host: ${urlObj.host}`,
    `date: ${date}`,
  ];
  const signedHeaders = ["(request-target)", "host", "date"];
  if (digest) {
    signingParts.push(`digest: ${digest}`);
    signedHeaders.push("digest");
  }

  const signingString = signingParts.join("\n");
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingString),
  );
  const signatureB64 = bytesToBase64(new Uint8Array(sigBuf));
  const resolvedActorBase = actorBaseUrl || resolveCanonicalBaseUrl(env);
  const keyId = `${resolvedActorBase}/actor#main-key`;

  headers["Signature"] =
    `keyId="${keyId}",algorithm="rsa-sha256",headers="${signedHeaders.join(" ")}",signature="${signatureB64}"`;

  return headers;
}

export interface ParsedSignatureHeader {
  keyId: string;
  algorithm: string;
  headers: string[];
  signature: string;
}

/**
 * Parse a draft-cavage `Signature` HTTP header.
 */
export function parseSignatureHeader(headerValue: string | null): ParsedSignatureHeader | null {
  if (!headerValue) return null;
  const params: Record<string, string> = {};
  const regex = /(\w+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(headerValue)) !== null) {
    params[match[1]] = match[2];
  }
  if (!params["keyId"] || !params["signature"]) return null;
  return {
    keyId: params["keyId"],
    algorithm: (params["algorithm"] || "rsa-sha256").toLowerCase(),
    headers: (params["headers"] || "date").split(/\s+/).filter(Boolean),
    signature: params["signature"],
  };
}

/**
 * Verify a draft-cavage HTTP Signature against an RSA public key PEM.
 */
export async function verifySignatureWithPublicKeyPem(
  method: string,
  requestUrl: string,
  headers: Headers,
  publicKeyPem: string,
  signatureHeader: string,
): Promise<boolean> {
  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return false;
  if (parsed.algorithm !== "rsa-sha256" && parsed.algorithm !== "hs2019") {
    return false;
  }

  try {
    const urlObj = new URL(requestUrl);
    const signingLines: string[] = [];
    for (const h of parsed.headers) {
      const lower = h.toLowerCase();
      if (lower === "(request-target)") {
        signingLines.push(`(request-target): ${method.toLowerCase()} ${urlObj.pathname}${urlObj.search}`);
      } else {
        const val = headers.get(lower);
        if (val === null) return false;
        signingLines.push(`${lower}: ${val}`);
      }
    }

    const spkiDer = pemToBytes(publicKeyPem);
    const publicKey = await crypto.subtle.importKey(
      "spki",
      spkiDer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const sigBinary = atob(parsed.signature);
    const sigBytes = new Uint8Array(sigBinary.length);
    for (let i = 0; i < sigBinary.length; i++) {
      sigBytes[i] = sigBinary.charCodeAt(i);
    }

    return crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      sigBytes,
      new TextEncoder().encode(signingLines.join("\n")),
    );
  } catch {
    return false;
  }
}
