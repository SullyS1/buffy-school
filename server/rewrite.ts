/**
 * HTML and CSS rewriting.
 *
 * Every absolute http(s) URL is replaced with a proxy URL so the browser keeps
 * talking to the proxy content origin. Relative URLs can stay as they are: the
 * content server resolves them against the Referer page (see proxy.ts), which
 * also keeps JavaScript-built URLs working.
 */

import { ProxyError } from "./errors.ts";

const SKIP_PREFIX =
  /^(?:#|javascript:|mailto:|tel:|sms:|data:|blob:|about:|file:|chrome:|chrome-extension:|moz-extension:|edge:|view-source:|intent:)/i;

const PROXY_SEGMENT = "/p/";

export function encodeTarget(target: string): string {
  return Buffer.from(target, "utf8").toString("base64url");
}

export function decodeTarget(encoded: string): string {
  const clean = encoded.trim();
  if (!clean || clean.length > 12_000 || !/^[A-Za-z0-9_-]+$/.test(clean)) {
    throw new ProxyError("INVALID_URL", "The proxy link is not valid.");
  }
  try {
    const decoded = Buffer.from(clean, "base64url").toString("utf8");
    if (!decoded) throw new Error("empty payload");
    return decoded;
  } catch {
    throw new ProxyError("INVALID_URL", "The proxy link is not valid.");
  }
}

export function proxyUrlFor(target: string, contentOrigin: string): string {
  return `${contentOrigin}${PROXY_SEGMENT}${encodeTarget(target)}`;
}

/** Read the upstream URL from a proxy URL such as http://host:port/p/<b64>. */
export function upstreamFromProxyUrl(
  value: string | null,
  contentOrigin: string,
): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== contentOrigin) return null;
    if (!url.pathname.startsWith(PROXY_SEGMENT)) return null;
    const encoded = url.pathname.slice(PROXY_SEGMENT.length).split("/")[0];
    if (!encoded) return null;
    return Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

function unescapeAmpersand(value: string): string {
  return value.replace(/&amp;|&#0*38;|&#x0*26;/gi, "&");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function mapUrl(raw: string, base: string, origin: string): string {
  const trimmed = raw.trim();
  if (!trimmed || SKIP_PREFIX.test(trimmed)) return raw;

  let absolute: URL;
  try {
    absolute = new URL(unescapeAmpersand(trimmed), base);
  } catch {
    return raw;
  }
  if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return raw;
  return `${origin}${PROXY_SEGMENT}${encodeTarget(absolute.href)}`;
}

function mapSrcset(value: string, base: string, origin: string): string {
  return value
    .split(",")
    .map((candidate) => {
      const parts = candidate.trim().split(/\s+/);
      if (!parts[0]) return candidate;
      parts[0] = mapUrl(parts[0], base, origin);
      return parts.join(" ");
    })
    .join(", ");
}

export function rewriteStylesheet(css: string, base: string, origin: string): string {
  let out = css.replace(
    /url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi,
    (match, _quote: string, url: string) => {
      const mapped = mapUrl(url, base, origin);
      return mapped === url ? match : `url("${mapped}")`;
    },
  );

  out = out.replace(
    /@import\s+(['"])([^'"]+)\1/gi,
    (match, _quote: string, url: string) => {
      const mapped = mapUrl(url, base, origin);
      return mapped === url ? match : `@import "${mapped}"`;
    },
  );

  return out;
}

const URL_ATTRIBUTE =
  /(\s)(href|src|action|formaction|poster|data|data-src|data-href|data-original|data-lazy-src|srcset|imagesrcset|data-srcset)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

const STYLE_ATTRIBUTE = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

export interface RewriteResult {
  html: string;
  base: string;
  hadBaseTag: boolean;
}

export function rewriteDocument(
  html: string,
  pageUrl: string,
  contentOrigin: string,
): RewriteResult {
  let base = pageUrl;
  let hadBaseTag = false;

  // A base tag would send relative URLs past the proxy. Read it, then remove it.
  html = html.replace(/<base\b[^>]*>/gi, (tag) => {
    hadBaseTag = true;
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (match) {
      const value = match[1] ?? match[2] ?? match[3] ?? "";
      try {
        const candidate = new URL(unescapeAmpersand(value), pageUrl);
        if (candidate.protocol === "http:" || candidate.protocol === "https:") {
          base = candidate.href;
        }
      } catch {
        /* keep the page URL */
      }
    }
    return "";
  });

  // Meta CSP, X-Frame-Options and similar tags would block the proxy bridge.
  html = html.replace(
    /<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy(?:-report-only)?|x-frame-options)["']?[^>]*>/gi,
    "",
  );

  // Meta refresh targets.
  html = html.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) return tag;
    return tag.replace(
      /(content\s*=\s*)(?:"([^"]*)"|'([^']*)')/i,
      (match, prefix: string, doubleQuoted?: string, singleQuoted?: string) => {
        const value = doubleQuoted ?? singleQuoted ?? "";
        const mapped = value.replace(
          /(url\s*=\s*)([^;]+)/i,
          (_all, lead: string, rawTarget: string) =>
            `${lead}${mapUrl(rawTarget.trim().replace(/^['"]|['"]$/g, ""), base, contentOrigin)}`,
        );
        return mapped === value ? match : `${prefix}"${escapeAttribute(mapped)}"`;
      },
    );
  });

  // Inline styles and style blocks.
  html = html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_match, open: string, css: string, close: string) =>
      `${open}${rewriteStylesheet(css, base, contentOrigin)}${close}`,
  );

  html = html.replace(
    STYLE_ATTRIBUTE,
    (match, prefix: string, doubleQuoted?: string, singleQuoted?: string) => {
      const value = doubleQuoted ?? singleQuoted ?? "";
      const mapped = rewriteStylesheet(value, base, contentOrigin);
      return mapped === value ? match : `${prefix}"${escapeAttribute(mapped)}"`;
    },
  );

  // URL-bearing attributes.
  html = html.replace(
    URL_ATTRIBUTE,
    (match, lead: string, name: string, equals: string, doubleQ?: string, singleQ?: string, bare?: string) => {
      const attr = name.toLowerCase();
      const value = doubleQ ?? singleQ ?? bare;
      if (value === undefined) return match;

      const mapped =
        attr === "srcset" || attr === "imagesrcset" || attr === "data-srcset"
          ? mapSrcset(value, base, contentOrigin)
          : mapUrl(value, base, contentOrigin);

      if (mapped === value) return match;
      return `${lead}${name}${equals}"${escapeAttribute(mapped)}"`;
    },
  );

  // Subresource integrity hashes no longer match a rewritten asset.
  html = html.replace(
    /\s(?:integrity|crossorigin|nonce)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    "",
  );

  const bootstrap = JSON.stringify({
    url: pageUrl,
    base,
    proxyOrigin: contentOrigin,
  }).replace(/</g, "\\u003c");

  const injection =
    `<script>window.__BFPX__=${bootstrap};</script>` +
    `<script src="${contentOrigin}/__bfpx/frame.js"></script>`;

  const head = /<head\b[^>]*>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    html = html.slice(0, at) + injection + html.slice(at);
  } else {
    const root = /<html\b[^>]*>/i.exec(html);
    if (root) {
      const at = root.index + root[0].length;
      html = html.slice(0, at) + injection + html.slice(at);
    } else {
      html = injection + html;
    }
  }

  return { html, base, hadBaseTag };
}
