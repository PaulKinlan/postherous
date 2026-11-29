import type { ParsedAttachment, ParsedEmail, ParsedEmailAddress } from "../types.ts";

/**
 * Zero-dependency RFC 5322 / MIME multipart email parser for Cloudflare Workers.
 *
 * Handles:
 * - Folded headers and case-insensitive header lookup
 * - RFC 2047 encoded-words (=?charset?Q?...?= and =?charset?B?...?=)
 * - RFC 2231 extended parameters (filename*=UTF-8''...)
 * - Content-Transfer-Encoding: base64, quoted-printable, 7bit, 8bit, binary
 * - Multipart MIME trees: multipart/alternative, multipart/mixed, multipart/related, etc.
 * - Inline Content-ID images and file attachments
 * - Charset decoding via TextDecoder (UTF-8, ISO-8859-1, Windows-1252, etc.)
 */

const asciiDecoder = new TextDecoder("latin1");

function toUint8Array(input: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new TextEncoder().encode(input);
}

/**
 * Find index of a byte sequence inside a Uint8Array.
 */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, fromIndex = 0): number {
  const max = haystack.length - needle.length;
  outer: for (let i = fromIndex; i <= max; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Split a MIME entity into raw header text (latin1) and raw body bytes.
 */
function splitHeaderAndBody(raw: Uint8Array): { headerText: string; bodyBytes: Uint8Array } {
  const crlfcrlf = new Uint8Array([13, 10, 13, 10]);
  const lflf = new Uint8Array([10, 10]);

  const idxCrLf = indexOfBytes(raw, crlfcrlf);
  const idxLf = indexOfBytes(raw, lflf);

  let splitIdx = -1;
  let sepLen = 0;

  if (idxCrLf !== -1 && (idxLf === -1 || idxCrLf < idxLf)) {
    splitIdx = idxCrLf;
    sepLen = 4;
  } else if (idxLf !== -1) {
    splitIdx = idxLf;
    sepLen = 2;
  }

  if (splitIdx === -1) {
    return {
      headerText: asciiDecoder.decode(raw),
      bodyBytes: new Uint8Array(0),
    };
  }

  return {
    headerText: asciiDecoder.decode(raw.subarray(0, splitIdx)),
    bodyBytes: raw.subarray(splitIdx + sepLen),
  };
}

/**
 * Parse unfolded RFC 5322 headers.
 */
export function parseHeaders(headerText: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const lines = headerText.replace(/\r\n/g, "\n").split("\n");
  const unfolded: string[] = [];

  for (const line of lines) {
    if (!line) continue;
    if (/^[ \t]/.test(line) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += " " + line.trim();
    } else {
      unfolded.push(line);
    }
  }

  for (const line of unfolded) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key in headers) {
      headers[key] = `${headers[key]}, ${value}`;
    } else {
      headers[key] = value;
    }
  }

  return headers;
}

/**
 * Decode bytes with a named charset, falling back gracefully to UTF-8.
 */
function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const normalized = (charset || "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "");
  const aliasMap: Record<string, string> = {
    "us-ascii": "utf-8",
    ascii: "utf-8",
    utf8: "utf-8",
    "utf-8": "utf-8",
    latin1: "windows-1252",
    "iso-8859-1": "windows-1252",
    "iso8859-1": "windows-1252",
    "windows-1252": "windows-1252",
    cp1252: "windows-1252",
  };
  const label = aliasMap[normalized] || normalized;
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

/**
 * Decode base64 bytes (tolerant of MIME whitespace/line breaks).
 */
export function decodeBase64ToBytes(input: string): Uint8Array {
  const cleaned = input.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!cleaned) return new Uint8Array(0);
  const padNeeded = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + "=".repeat(padNeeded);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Decode Quoted-Printable into raw bytes (preserving multi-byte UTF-8 sequences).
 */
export function decodeQuotedPrintableToBytes(input: string, underscoreAsSpace = false): Uint8Array {
  // Remove soft line breaks (=\r\n or =\n, allowing trailing horizontal whitespace before CRLF)
  const unfolded = input.replace(/=[ \t]*\r?\n/g, "");
  const bytes: number[] = [];

  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    if (underscoreAsSpace && ch === "_") {
      bytes.push(0x20);
    } else {
      bytes.push(unfolded.charCodeAt(i) & 0xff);
    }
  }

  return new Uint8Array(bytes);
}

/**
 * Decode RFC 2047 encoded-words in header values: =?charset?B|Q?encoded-text?=
 */
export function decodeMimeWords(input: string): string {
  if (!input || !input.includes("=?")) return input;

  // Per RFC 2047 §6.2, linear whitespace between adjacent encoded-words is ignored.
  const collapsed = input.replace(/(\?=)[ \t]+(=\?)/g, "$1$2");

  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_match, charset: string, encoding: string, text: string) => {
      try {
        const bytes =
          encoding.toUpperCase() === "B"
            ? decodeBase64ToBytes(text)
            : decodeQuotedPrintableToBytes(text, true);
        return decodeBytesWithCharset(bytes, charset);
      } catch {
        return text;
      }
    },
  );
}

interface HeaderWithParams {
  value: string;
  params: Record<string, string>;
}

/**
 * Parse a structured MIME header value with semicolon-separated parameters
 * (supports quoted values, escaped quotes, RFC 2047, and RFC 2231 `param*=charset'lang'value`).
 */
export function parseStructuredHeader(rawHeader: string | undefined): HeaderWithParams {
  if (!rawHeader) return { value: "", params: {} };

  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let escapeNext = false;

  for (let i = 0; i < rawHeader.length; i++) {
    const ch = rawHeader[i];
    if (escapeNext) {
      current += ch;
      escapeNext = false;
      continue;
    }
    if (ch === "\\" && inQuotes) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ";" && !inQuotes) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());

  const value = (parts[0] || "").trim().toLowerCase();
  const params: Record<string, string> = {};
  const continuations: Record<string, Array<{ index: number; encoded: boolean; text: string }>> = {};

  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf("=");
    if (eq <= 0) continue;
    const rawKey = parts[i].slice(0, eq).trim().toLowerCase();
    let rawVal = parts[i].slice(eq + 1).trim();
    if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
      rawVal = rawVal.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }

    // RFC 2231 continuation e.g. filename*0*=utf-8''... or filename*1=...
    const contMatch = rawKey.match(/^([^*]+)\*(\d+)(\*?)$/);
    if (contMatch) {
      const base = contMatch[1];
      const idx = Number.parseInt(contMatch[2], 10);
      const isEncoded = contMatch[3] === "*";
      if (!continuations[base]) continuations[base] = [];
      continuations[base].push({ index: idx, encoded: isEncoded, text: rawVal });
      continue;
    }

    if (rawKey.endsWith("*")) {
      const base = rawKey.slice(0, -1);
      params[base] = decodeRfc2231Value(rawVal);
    } else if (!(rawKey in params)) {
      params[rawKey] = decodeMimeWords(rawVal);
    }
  }

  for (const [base, segments] of Object.entries(continuations)) {
    segments.sort((a, b) => a.index - b.index);
    const joined = segments.map((s) => s.text).join("");
    params[base] = segments.some((s) => s.encoded) ? decodeRfc2231Value(joined) : decodeMimeWords(joined);
  }

  return { value, params };
}

function decodeRfc2231Value(value: string): string {
  const firstQuote = value.indexOf("'");
  const secondQuote = firstQuote !== -1 ? value.indexOf("'", firstQuote + 1) : -1;
  if (firstQuote === -1 || secondQuote === -1) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  const charset = value.slice(0, firstQuote) || "utf-8";
  const encoded = value.slice(secondQuote + 1);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === "%" && i + 2 < encoded.length) {
      const hex = encoded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(encoded.charCodeAt(i) & 0xff);
  }
  return decodeBytesWithCharset(new Uint8Array(bytes), charset);
}

/**
 * Parse an RFC 5322 address list ("Name <a@b.com>, c@d.com").
 */
export function parseAddressList(headerValue: string | undefined): ParsedEmailAddress[] {
  if (!headerValue) return [];
  const entries: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i];
    if (ch === '"' && headerValue[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === "<") {
      angleDepth++;
      current += ch;
    } else if (!inQuotes && ch === ">" && angleDepth > 0) {
      angleDepth--;
      current += ch;
    } else if (!inQuotes && angleDepth === 0 && ch === ",") {
      if (current.trim()) entries.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) entries.push(current.trim());

  return entries.map((raw) => {
    const decoded = decodeMimeWords(raw);
    const angleMatch = decoded.match(/^(.*?)<([^>]+)>/);
    if (angleMatch) {
      const name = angleMatch[1].trim().replace(/^["']|["']$/g, "").trim() || null;
      const address = angleMatch[2].trim();
      return { name, address, raw: decoded };
    }
    return { name: null, address: decoded.trim(), raw: decoded };
  });
}

function decodeBodyBytes(rawBody: Uint8Array, transferEncoding: string | undefined): Uint8Array {
  const enc = (transferEncoding || "7bit").trim().toLowerCase();
  if (enc === "base64") {
    return decodeBase64ToBytes(asciiDecoder.decode(rawBody));
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintableToBytes(asciiDecoder.decode(rawBody), false);
  }
  return rawBody;
}

/**
 * Split a multipart body by `--boundary` markers.
 */
function splitMultipartBody(bodyBytes: Uint8Array, boundary: string): Uint8Array[] {
  const delimiter = new TextEncoder().encode(`--${boundary}`);
  const parts: Uint8Array[] = [];
  let searchFrom = 0;

  // Find first boundary
  let start = indexOfBytes(bodyBytes, delimiter, searchFrom);
  while (start !== -1) {
    const afterDelimiter = start + delimiter.length;
    // Check for closing boundary `--`
    if (
      afterDelimiter + 1 < bodyBytes.length &&
      bodyBytes[afterDelimiter] === 45 &&
      bodyBytes[afterDelimiter + 1] === 45
    ) {
      break;
    }

    // Advance past optional horizontal whitespace and single CRLF/LF after boundary line
    let partStart = afterDelimiter;
    while (partStart < bodyBytes.length && (bodyBytes[partStart] === 32 || bodyBytes[partStart] === 9)) {
      partStart++;
    }
    if (bodyBytes[partStart] === 13 && bodyBytes[partStart + 1] === 10) {
      partStart += 2;
    } else if (bodyBytes[partStart] === 10) {
      partStart += 1;
    }

    const nextBoundary = indexOfBytes(bodyBytes, delimiter, partStart);
    if (nextBoundary === -1) {
      parts.push(bodyBytes.subarray(partStart));
      break;
    }

    // Trim the preceding CRLF or LF that belongs to the boundary delimiter per RFC 2046 §5.1.1
    let partEnd = nextBoundary;
    if (partEnd >= 2 && bodyBytes[partEnd - 2] === 13 && bodyBytes[partEnd - 1] === 10) {
      partEnd -= 2;
    } else if (partEnd >= 1 && bodyBytes[partEnd - 1] === 10) {
      partEnd -= 1;
    }

    parts.push(bodyBytes.subarray(partStart, Math.max(partStart, partEnd)));
    start = nextBoundary;
    searchFrom = nextBoundary;
  }

  return parts;
}

interface WalkResult {
  textParts: string[];
  htmlParts: string[];
  attachments: ParsedAttachment[];
}

function walkMimeEntity(raw: Uint8Array, acc: WalkResult, depth = 0): void {
  if (depth > 16) return; // Guard against pathological nesting

  const { headerText, bodyBytes } = splitHeaderAndBody(raw);
  const headers = parseHeaders(headerText);
  const ct = parseStructuredHeader(headers["content-type"] || "text/plain; charset=utf-8");
  const cd = parseStructuredHeader(headers["content-disposition"]);
  const mimeType = ct.value || "text/plain";
  const transferEncoding = headers["content-transfer-encoding"];
  const rawContentId = headers["content-id"];
  const contentId = rawContentId ? rawContentId.trim().replace(/^<|>$/g, "") : undefined;

  if (mimeType.startsWith("multipart/")) {
    const boundary = ct.params["boundary"];
    if (!boundary) return;
    const subParts = splitMultipartBody(bodyBytes, boundary);
    for (const subPart of subParts) {
      walkMimeEntity(subPart, acc, depth + 1);
    }
    return;
  }

  const decodedBytes = decodeBodyBytes(bodyBytes, transferEncoding);
  const filename = cd.params["filename"] || ct.params["name"] || "";
  const isExplicitAttachment = cd.value === "attachment";
  const isInlineAsset =
    cd.value === "inline" &&
    !mimeType.startsWith("text/plain") &&
    !mimeType.startsWith("text/html");
  const isNonTextMedia =
    !mimeType.startsWith("text/plain") && !mimeType.startsWith("text/html");

  if (isExplicitAttachment || isInlineAsset || isNonTextMedia || (filename && mimeType !== "text/plain" && mimeType !== "text/html")) {
    const ext = mimeType.split("/")[1]?.split("+")[0] || "bin";
    const resolvedName = filename || (contentId ? `${contentId.split("@")[0]}.${ext}` : `attachment-${acc.attachments.length + 1}.${ext}`);
    acc.attachments.push({
      filename: resolvedName,
      contentType: mimeType,
      content: decodedBytes,
      size: decodedBytes.byteLength,
      contentId,
      disposition: cd.value === "inline" || contentId ? "inline" : "attachment",
    });
    return;
  }

  const decodedText = decodeBytesWithCharset(decodedBytes, ct.params["charset"]);
  if (mimeType === "text/html") {
    acc.htmlParts.push(decodedText);
  } else if (mimeType === "text/plain") {
    acc.textParts.push(decodedText);
  }
}

/**
 * Parse a raw RFC 5322 email message into structured fields, HTML/text bodies, and attachments.
 */
export function parseRawEmail(input: ArrayBuffer | Uint8Array | string): ParsedEmail {
  const raw = toUint8Array(input);
  const { headerText } = splitHeaderAndBody(raw);
  const headers = parseHeaders(headerText);

  const fromList = parseAddressList(headers["from"]);
  const from: ParsedEmailAddress = fromList[0] || {
    name: null,
    address: "",
    raw: headers["from"] || "",
  };
  const to = parseAddressList(headers["to"]);
  const subject = decodeMimeWords(headers["subject"] || "").trim();

  const acc: WalkResult = {
    textParts: [],
    htmlParts: [],
    attachments: [],
  };
  walkMimeEntity(raw, acc, 0);

  return {
    from,
    to,
    subject,
    date: headers["date"],
    messageId: headers["message-id"],
    inReplyTo: headers["in-reply-to"],
    text: acc.textParts.length > 0 ? acc.textParts.join("\n") : undefined,
    html: acc.htmlParts.length > 0 ? acc.htmlParts.join("\n") : undefined,
    headers,
    attachments: acc.attachments,
  };
}
