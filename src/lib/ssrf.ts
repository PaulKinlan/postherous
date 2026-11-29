/**
 * Strict SSRF protection for outbound fetches (Webmention verification & webhooks).
 *
 * Blocks:
 * - Non-HTTP(S) schemes and credentials in URLs
 * - Loopback, RFC 1918 private, CGNAT (100.64.0.0/10), link-local/metadata (169.254.0.0/16),
 *   multicast, benchmarking, TEST-NET, and reserved IPv4 ranges
 * - IPv6 loopback (::1), unspecified (::), ULA (fc00::/7), link-local (fe80::/10),
 *   site-local, multicast, IPv4-mapped/compatible, Teredo, and zone IDs
 * - Single-label hostnames and internal/reserved suffixes (.local, .internal, .localhost, etc.)
 * - HTTP redirects pointing to blocked hosts
 */

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".localhost.localdomain",
  ".home.arpa",
  ".lan",
  ".corp",
  ".intranet",
  ".arpa",
  ".localnet",
  ".private",
  ".onion",
  ".alt",
];

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.aws.internal",
  "instance-data",
]);

function isBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
  return false;
}

function parseIpv4Literal(host: string): [number, number, number, number] | null {
  // Standard dotted-quad
  const quadMatch = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (quadMatch) {
    const octets: [number, number, number, number] = [
      Number(quadMatch[1]),
      Number(quadMatch[2]),
      Number(quadMatch[3]),
      Number(quadMatch[4]),
    ];
    if (octets.every((n) => n >= 0 && n <= 255)) return octets;
    return null;
  }

  // Catch single integer / hex IPv4 forms if not normalized by URL parser
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    const num = Number(host);
    if (Number.isInteger(num) && num >= 0 && num <= 0xffffffff) {
      return [
        (num >>> 24) & 0xff,
        (num >>> 16) & 0xff,
        (num >>> 8) & 0xff,
        num & 0xff,
      ];
    }
  }

  return null;
}

function parseIpv6Words(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase();
  if (!ip || ip.includes("%")) return null;

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  let working = ip;
  let embeddedWords: number[] | null = null;
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4 = parseIpv4Literal(working.slice(lastColon + 1));
    if (!ipv4) return null;
    embeddedWords = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]];
    working = working.slice(0, lastColon);
    if (working.endsWith(":")) {
      // keep :: intact when splitting
      working = `${working}:`;
    }
  }

  const doubleColonCount = working.split("::").length - 1;
  if (doubleColonCount > 1) return null;

  let headParts: string[] = [];
  let tailParts: string[] = [];

  if (doubleColonCount === 1) {
    const [head, tail] = working.split("::");
    headParts = head ? head.split(":").filter((p) => p.length > 0) : [];
    tailParts = tail ? tail.split(":").filter((p) => p.length > 0) : [];
  } else {
    headParts = working.split(":");
  }

  const targetWords = embeddedWords ? 6 : 8;
  const totalExplicit = headParts.length + tailParts.length;
  if (doubleColonCount === 0 && totalExplicit !== targetWords) return null;
  if (doubleColonCount === 1 && totalExplicit > targetWords) return null;

  const parseGroup = (g: string): number | null => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    return Number.parseInt(g, 16);
  };

  const words: number[] = [];
  for (const part of headParts) {
    const val = parseGroup(part);
    if (val === null) return null;
    words.push(val);
  }
  const missing = targetWords - totalExplicit;
  for (let i = 0; i < missing; i++) {
    words.push(0);
  }
  for (const part of tailParts) {
    const val = parseGroup(part);
    if (val === null) return null;
    words.push(val);
  }
  if (embeddedWords) {
    words.push(...embeddedWords);
  }

  return words.length === 8 ? words : null;
}

function isBlockedIpv6Words(w: number[]): boolean {
  const isAllZero = w.every((x) => x === 0);
  if (isAllZero) return true; // ::/128 unspecified

  const isLoopback = w.slice(0, 7).every((x) => x === 0) && w[7] === 1;
  if (isLoopback) return true; // ::1/128

  // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
  if (
    w.slice(0, 5).every((x) => x === 0) &&
    (w[5] === 0xffff || w[5] === 0)
  ) {
    return isBlockedIpv4Octets(
      (w[6] >>> 8) & 0xff,
      w[6] & 0xff,
      (w[7] >>> 8) & 0xff,
      w[7] & 0xff,
    );
  }

  // 64:ff9b::/96 (NAT64) & 64:ff9b:1::/48 (local-use NAT64)
  if (w[0] === 0x0064 && w[1] === 0xff9b) {
    if (w[2] === 0x0001) return true;
    if (w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isBlockedIpv4Octets(
        (w[6] >>> 8) & 0xff,
        w[6] & 0xff,
        (w[7] >>> 8) & 0xff,
        w[7] & 0xff,
      );
    }
  }

  // 100::/64 (Discard-only)
  if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;

  // 2001::/32 (Teredo) and 2001:db8::/32 (Documentation)
  if (w[0] === 0x2001 && (w[1] === 0 || w[1] === 0x0db8)) return true;

  // 2002::/16 (6to4)
  if (w[0] === 0x2002) {
    return isBlockedIpv4Octets(
      (w[1] >>> 8) & 0xff,
      w[1] & 0xff,
      (w[2] >>> 8) & 0xff,
      w[2] & 0xff,
    );
  }

  // fc00::/7 (Unique Local Address, includes fd00:ec2::254)
  if ((w[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-local)
  if ((w[0] & 0xffc0) === 0xfe80) return true;

  // fec0::/10 (Site-local deprecated)
  if ((w[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (Multicast)
  if ((w[0] & 0xff00) === 0xff00) return true;

  return false;
}

export interface SsrfValidationResult {
  ok: boolean;
  url?: URL;
  reason?: string;
}

/**
 * Validate that a URL points to a public HTTP(S) host and passes strict SSRF checks.
 */
export function validateSafeExternalUrl(rawUrl: string): SsrfValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "URL must use http: or https: scheme" };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "Credentials in URL are not allowed" };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) {
    return { ok: false, reason: "Missing hostname" };
  }

  // IPv6 literal check
  if (host.startsWith("[") || host.includes(":")) {
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const words = parseIpv6Words(bare);
    if (!words || isBlockedIpv6Words(words)) {
      return { ok: false, reason: "Blocked private or reserved IPv6 address" };
    }
    return { ok: true, url: parsed };
  }

  // IPv4 literal check
  const ipv4 = parseIpv4Literal(host);
  if (ipv4) {
    if (isBlockedIpv4Octets(...ipv4)) {
      return { ok: false, reason: "Blocked private or reserved IPv4 address" };
    }
    return { ok: true, url: parsed };
  }

  // Internal hostname & suffix checks
  if (BLOCKED_EXACT_HOSTS.has(host)) {
    return { ok: false, reason: "Blocked internal hostname" };
  }
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return { ok: false, reason: "Blocked internal hostname suffix" };
    }
  }
  if (!host.includes(".")) {
    return { ok: false, reason: "Single-label hostnames are not allowed" };
  }

  return { ok: true, url: parsed };
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch an external URL safely with SSRF checks on initial URL and every redirect hop,
 * strict timeout, and bounded response body reading.
 */
export async function safeFetchText(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;

  let currentUrl = rawUrl;
  const visited = new Set<string>();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = validateSafeExternalUrl(currentUrl);
    if (!check.ok || !check.url) {
      throw new Error(check.reason || "Blocked external URL");
    }

    const normalizedHref = check.url.href;
    if (visited.has(normalizedHref)) {
      throw new Error("Redirect loop detected");
    }
    visited.add(normalizedHref);

    const response = await fetch(normalizedHref, {
      method: "GET",
      redirect: "manual",
      headers: options.headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect (${response.status}) missing Location header`);
      }
      if (hop === maxRedirects) {
        throw new Error("Too many redirects");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, normalizedHref);
      } catch {
        throw new Error("Invalid redirect Location URL");
      }
      currentUrl = nextUrl.href;
      continue;
    }

    const contentLengthRaw = response.headers.get("content-length");
    if (contentLengthRaw) {
      const contentLength = Number.parseInt(contentLengthRaw, 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new Error("Response exceeds maximum allowed byte size");
      }
    }

    let bodyText: string;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel().catch(() => {});
              throw new Error("Response exceeds maximum allowed byte size");
            }
            chunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      bodyText = new TextDecoder().decode(merged);
    } else {
      const buf = await response.arrayBuffer();
      if (buf.byteLength > maxBytes) {
        throw new Error("Response exceeds maximum allowed byte size");
      }
      bodyText = new TextDecoder().decode(buf);
    }

    return {
      finalUrl: normalizedHref,
      status: response.status,
      contentType: response.headers.get("content-type") || "",
      body: bodyText,
    };
  }

  throw new Error("Too many redirects");
}
