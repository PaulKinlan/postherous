import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/types.ts";
import {
  createActivityPubHeaders,
  createDigest,
  formatPemKey,
  verifySignatureWithPublicKeyPem,
} from "../src/services/http-signatures.ts";

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

describe("http-signatures", () => {
  it("signs and verifies ActivityPub POST requests with RSA-SHA256", async () => {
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

    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey));
    const privPem = formatPemKey(bytesToBase64(pkcs8), "PRIVATE KEY");
    const pubPem = formatPemKey(bytesToBase64(spki), "PUBLIC KEY");

    const env = {
      ACTIVITYPUB_PRIVATE_KEY: privPem,
      ACTIVITYPUB_PUBLIC_KEY: pubPem,
      BASE_URL: "https://posthero.us",
    } as unknown as WorkerEnv;

    const targetUrl = "https://mastodon.social/inbox";
    const body = JSON.stringify({ type: "Create", id: "https://posthero.us/post/test#create" });
    const headersObj = await createActivityPubHeaders(env, "POST", targetUrl, body, "https://posthero.us");

    expect(headersObj["Digest"]).toBe(await createDigest(body));
    expect(headersObj["Signature"]).toContain('keyId="https://posthero.us/actor#main-key"');

    const headers = new Headers(headersObj);
    headers.set("host", "mastodon.social");

    const ok = await verifySignatureWithPublicKeyPem(
      "POST",
      targetUrl,
      headers,
      pubPem,
      headersObj["Signature"],
    );
    expect(ok).toBe(true);

    // Tampered date should fail verification
    headers.set("date", "Thu, 01 Jan 1970 00:00:00 GMT");
    const tampered = await verifySignatureWithPublicKeyPem(
      "POST",
      targetUrl,
      headers,
      pubPem,
      headersObj["Signature"],
    );
    expect(tampered).toBe(false);
  });
});
