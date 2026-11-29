import { describe, expect, it } from "vitest";
import {
  decodeMimeWords,
  parseAddressList,
  parseRawEmail,
  parseStructuredHeader,
} from "../src/lib/mime-parser.ts";

describe("mime-parser", () => {
  it("decodes RFC 2047 B and Q encoded words", () => {
    expect(decodeMimeWords("=?UTF-8?B?SGVsbG8g8J+Mrg==?=")).toBe("Hello 🌮");
    expect(decodeMimeWords("=?UTF-8?Q?Caf=C3=A9_Notes?=")).toBe("Café Notes");
  });

  it("parses RFC 2231 extended filename parameters", () => {
    const parsed = parseStructuredHeader(
      "attachment; filename*=UTF-8''my%20photo%20%C3%A9.png",
    );
    expect(parsed.value).toBe("attachment");
    expect(parsed.params["filename"]).toBe("my photo é.png");
  });

  it("parses address lists with display names", () => {
    const addrs = parseAddressList('"Paul Kinlan" <paul@example.com>, bob@example.org');
    expect(addrs).toEqual([
      { name: "Paul Kinlan", address: "paul@example.com", raw: '"Paul Kinlan" <paul@example.com>' },
      { name: null, address: "bob@example.org", raw: "bob@example.org" },
    ]);
  });

  it("parses nested multipart email with quoted-printable UTF-8 and inline CID image", () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const pngB64 = btoa(String.fromCharCode(...pngBytes));

    const raw = [
      'From: "Paul Kinlan" <paul@example.com>',
      "To: blog@posthero.us",
      "Subject: =?UTF-8?Q?Hello_World_=E2=9C=A8?=",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Plain =C3=A9 text",
      "--inner",
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      '<p>Hello =C3=A9</p><img src=3D"cid:img1@posthero">',
      "--inner--",
      "--outer",
      'Content-Type: image/png; name="pic.png"',
      "Content-Transfer-Encoding: base64",
      "Content-ID: <img1@posthero>",
      'Content-Disposition: inline; filename="pic.png"',
      "",
      pngB64,
      "--outer--",
      "",
    ].join("\r\n");

    const email = parseRawEmail(raw);
    expect(email.subject).toBe("Hello World ✨");
    expect(email.from.address).toBe("paul@example.com");
    expect(email.text).toBe("Plain é text");
    expect(email.html).toContain('<img src="cid:img1@posthero">');
    expect(email.attachments).toHaveLength(1);
    expect(email.attachments[0].filename).toBe("pic.png");
    expect(email.attachments[0].contentId).toBe("img1@posthero");
    expect(email.attachments[0].disposition).toBe("inline");
    expect(Array.from(email.attachments[0].content)).toEqual(Array.from(pngBytes));
  });
});
