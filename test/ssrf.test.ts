import { afterEach, describe, expect, it, vi } from "vitest";
import { safeFetchText, validateSafeExternalUrl } from "../src/lib/ssrf.ts";

describe("SSRF protection", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("allows valid public HTTP/HTTPS URLs", () => {
    expect(validateSafeExternalUrl("https://example.com/posts/hello").ok).toBe(true);
    expect(validateSafeExternalUrl("http://indieweb.org/webmention").ok).toBe(true);
  });

  it("blocks unsafe schemes, credentials, and malformed URLs", () => {
    expect(validateSafeExternalUrl("not-a-url").ok).toBe(false);
    expect(validateSafeExternalUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateSafeExternalUrl("ftp://example.com/file").ok).toBe(false);
    expect(validateSafeExternalUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateSafeExternalUrl("https://user:pass@example.com/").ok).toBe(false);
    expect(validateSafeExternalUrl("https://admin@example.com/").ok).toBe(false);
  });

  it("blocks loopback, private, CGNAT, metadata, and reserved IPv4 addresses", () => {
    const blocked = [
      "http://127.0.0.1/",
      "http://127.0.1.5:8080/test",
      "http://0.0.0.0/",
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.168.1.1/",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://169.254.169.254/latest/meta-data/",
      "http://192.0.2.1/",
      "http://224.0.0.1/",
      "http://255.255.255.255/",
      "http://2130706433/",
      "http://0x7f000001/",
    ];
    for (const url of blocked) {
      expect(validateSafeExternalUrl(url).ok, `Expected blocked: ${url}`).toBe(false);
    }
  });

  it("blocks loopback, ULA, link-local, mapped, and reserved IPv6 addresses", () => {
    const blocked = [
      "http://[::1]/",
      "http://[::]/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[fd00:ec2::254]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[2001:db8::1]/",
      "http://[ff02::1]/",
    ];
    for (const url of blocked) {
      expect(validateSafeExternalUrl(url).ok, `Expected blocked: ${url}`).toBe(false);
    }
  });

  it("blocks internal hostnames and single-label hosts", () => {
    const blocked = [
      "http://localhost/",
      "http://api.localhost/",
      "http://metadata/",
      "http://metadata.google.internal/",
      "http://db.internal/",
      "http://printer.local/",
      "http://nas.home.arpa/",
      "http://redis:6379/",
    ];
    for (const url of blocked) {
      expect(validateSafeExternalUrl(url).ok, `Expected blocked: ${url}`).toBe(false);
    }
  });

  it("blocks redirects pointing to private or metadata hosts", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    }) as unknown as typeof fetch;

    await expect(safeFetchText("https://public.example.com/start")).rejects.toThrow(/Blocked/i);
  });

  it("enforces byte caps on response bodies", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response("x".repeat(2048), {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    await expect(
      safeFetchText("https://public.example.com/large", { maxBytes: 512 }),
    ).rejects.toThrow(/maximum allowed byte size/i);
  });
});
