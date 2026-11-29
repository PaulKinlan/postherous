import { describe, expect, it } from "vitest";
import { sanitizeCustomCss, sanitizeHtml, sanitizeUrl } from "../src/lib/html-sanitizer.ts";

describe("html-sanitizer", () => {
  it("strips dangerous tags and event handlers while preserving safe formatting", () => {
    const dirty = `
      <h2>Hello</h2>
      <p onclick="alert(1)" style="color:red">World</p>
      <script>fetch('https://evil.test')</script>
      <iframe src="https://evil.test"></iframe>
      <a href="javascript:alert(1)">Bad</a>
      <a href="java\tscript:alert(2)">Bad2</a>
      <a href="https://example.com" target="_blank">Good</a>
    `;
    const clean = sanitizeHtml(dirty);
    expect(clean).toContain("<h2>Hello</h2>");
    expect(clean).toContain("<p>World</p>");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("style=");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("evil.test");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain('href="https://example.com"');
    expect(clean).toContain('rel="noopener noreferrer"');
  });

  it("normalizes legacy posthero.us image URLs and adds lazy loading", () => {
    const clean = sanitizeHtml('<img src="posthero.us/images/pic.png">');
    expect(clean).toBe('<img src="/images/pic.png" loading="lazy" decoding="async" alt="">');
  });

  it("rejects data: URLs in sanitizeUrl", () => {
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>", "href")).toBeNull();
    expect(sanitizeUrl("data:image/png;base64,AAA", "src")).toBeNull();
    expect(sanitizeUrl("/images/foo.png", "src")).toBe("/images/foo.png");
  });

  it("sanitizes custom CSS against breakout", () => {
    const css = "body { color: black; } </style><script>alert(1)</script> @import url(x);";
    const clean = sanitizeCustomCss(css);
    expect(clean).not.toContain("</style");
    expect(clean).not.toContain("@import");
  });
});
