import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/types.ts";
import {
  authenticatePassword,
  buildSessionCookieHeader,
  createSessionToken,
  getAuthenticatedSession,
  SESSION_COOKIE_NAME,
  timingSafeStringEqual,
  verifySessionToken,
} from "../src/lib/auth.ts";

const baseEnv = {
  ADMIN_PASSWORD: "super-secret-admin-pw",
  UPLOAD_PASSWORD: "upload-only-pw",
} as unknown as WorkerEnv;

describe("auth", () => {
  it("performs constant-time string comparisons", async () => {
    expect(await timingSafeStringEqual("alpha", "alpha")).toBe(true);
    expect(await timingSafeStringEqual("alpha", "beta")).toBe(false);
    expect(await timingSafeStringEqual("short", "much-longer")).toBe(false);
  });

  it("authenticates admin vs uploader passwords", async () => {
    expect(await authenticatePassword("super-secret-admin-pw", baseEnv)).toEqual({
      valid: true,
      role: "admin",
    });
    expect(await authenticatePassword("upload-only-pw", baseEnv)).toEqual({
      valid: true,
      role: "uploader",
    });
    expect(await authenticatePassword("wrong", baseEnv)).toEqual({ valid: false });
  });

  it("creates and verifies signed session tokens and rejects tampering or expiry", async () => {
    const token = await createSessionToken({ sub: "admin", role: "admin" }, baseEnv, 60);
    const verified = await verifySessionToken(token, baseEnv);
    expect(verified?.role).toBe("admin");

    const tampered = token.slice(0, -4) + "AAAA";
    expect(await verifySessionToken(tampered, baseEnv)).toBeNull();

    const expired = await createSessionToken({ sub: "admin", role: "admin" }, baseEnv, -10);
    expect(await verifySessionToken(expired, baseEnv)).toBeNull();
  });

  it("resolves session only from cookie and rejects ?password= query param", async () => {
    const token = await createSessionToken({ sub: "admin", role: "admin" }, baseEnv);
    const queryReq = new Request("https://posthero.us/admin?password=super-secret-admin-pw");
    expect(await getAuthenticatedSession(queryReq, baseEnv)).toBeNull();

    const cookieReq = new Request("https://posthero.us/admin", {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      },
    });
    const session = await getAuthenticatedSession(cookieReq, baseEnv);
    expect(session?.role).toBe("admin");

    const header = buildSessionCookieHeader(token, true);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
  });
});
