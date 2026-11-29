export interface WebFingerLink {
  rel: string;
  type?: string;
  href?: string;
  template?: string;
}

export interface WebFingerResource {
  subject: string;
  aliases: string[];
  properties: Record<string, string>;
  links: WebFingerLink[];
}

export function isValidWebFingerResource(resource: string): boolean {
  if (!resource) return false;
  if (resource.startsWith("acct:")) {
    const parts = resource.slice(5).split("@");
    return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
  }
  if (resource.startsWith("https://")) {
    try {
      new URL(resource);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Generate a WebFinger JRD document for `@blog@<domain>` or `https://<domain>/actor`.
 * Accepts any domain in `allowedDomains` so both staging (`*.workers.dev`) and canonical (`posthero.us`) work seamlessly.
 */
export function generateWebFingerResponse(
  resource: string,
  allowedDomains: string[],
  canonicalBaseUrl: string,
  blogTitle = "Paul's Email Blog",
): WebFingerResource | null {
  let username: string;
  let requestedDomain: string;

  if (resource.startsWith("acct:")) {
    const parts = resource.slice(5).split("@");
    if (parts.length !== 2) return null;
    username = parts[0].toLowerCase();
    requestedDomain = parts[1].toLowerCase();
  } else if (resource.startsWith("https://")) {
    try {
      const url = new URL(resource);
      if (url.pathname !== "/actor") return null;
      requestedDomain = url.hostname.toLowerCase();
      username = "blog";
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const normalizedAllowed = allowedDomains.map((d) => d.toLowerCase());
  if (!normalizedAllowed.includes(requestedDomain)) return null;
  if (username !== "blog") return null;

  const baseUrl = `https://${requestedDomain}`;
  const actorUrl = `${baseUrl}/actor`;
  const avatarBase = canonicalBaseUrl || baseUrl;

  return {
    subject: `acct:${username}@${requestedDomain}`,
    aliases: [actorUrl, `${baseUrl}/`],
    properties: {
      "http://schema.org/name": blogTitle,
    },
    links: [
      {
        rel: "http://webfinger.net/rel/profile-page",
        type: "text/html",
        href: actorUrl,
      },
      {
        rel: "self",
        type: "application/activity+json",
        href: actorUrl,
      },
      {
        rel: "http://ostatus.org/schema/1.0/subscribe",
        template: `${baseUrl}/authorize_interaction?uri={uri}`,
      },
      {
        rel: "http://webfinger.net/rel/avatar",
        type: "image/png",
        href: `${avatarBase}/images/1752442753496-q8omo6-logo-small.png`,
      },
    ],
  };
}
