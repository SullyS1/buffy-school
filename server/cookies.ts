/**
 * Server-side cookie jar.
 *
 * Upstream Set-Cookie headers never reach the browser. They are stored per
 * session and per upstream host, then replayed on later requests to the same
 * host. Pages can still use document.cookie through the content origin; those
 * values are merged into the outgoing Cookie header by the proxy engine.
 */

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  httpOnly: boolean;
  expires: number | null;
}

const MAX_COOKIES_PER_SESSION = 600;
const MAX_COOKIE_BYTES = 3800;

export function parseCookieHeader(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name)) continue;
    out[name] = value;
  }
  return out;
}

function defaultPath(pathname: string): string {
  if (!pathname.startsWith("/")) return "/";
  const index = pathname.lastIndexOf("/");
  if (index <= 0) return "/";
  return pathname.slice(0, index);
}

function parseSetCookie(header: string, requestUrl: URL): StoredCookie | null {
  const segments = header.split(";");
  const pair = segments.shift() ?? "";
  const eq = pair.indexOf("=");
  if (eq <= 0) return null;

  const name = pair.slice(0, eq).trim();
  const value = pair
    .slice(eq + 1)
    .trim()
    .replace(/[\r\n]/g, "");
  if (!name || value.length > MAX_COOKIE_BYTES) return null;

  let domain = requestUrl.hostname.toLowerCase();
  let hostOnly = true;
  let path = defaultPath(requestUrl.pathname);
  let secure = false;
  let httpOnly = false;
  let expires: number | null = null;

  for (const segment of segments) {
    const index = segment.indexOf("=");
    const key = (index < 0 ? segment : segment.slice(0, index)).trim().toLowerCase();
    const val = index < 0 ? "" : segment.slice(index + 1).trim();

    if (key === "domain" && val) {
      const candidate = val.replace(/^\./, "").toLowerCase();
      if (candidate && requestUrl.hostname.toLowerCase().endsWith(candidate)) {
        domain = candidate;
        hostOnly = false;
      }
    } else if (key === "path" && val.startsWith("/")) {
      path = val;
    } else if (key === "secure") {
      secure = true;
    } else if (key === "httponly") {
      httpOnly = true;
    } else if (key === "max-age") {
      const seconds = Number(val);
      if (Number.isFinite(seconds)) expires = Date.now() + seconds * 1000;
    } else if (key === "expires") {
      const when = Date.parse(val);
      if (!Number.isNaN(when) && expires === null) expires = when;
    }
  }

  if (expires !== null && expires <= Date.now()) return null; // deletion

  return { name, value, domain, path, hostOnly, secure, httpOnly, expires };
}

function domainMatches(hostname: string, cookie: StoredCookie): boolean {
  const host = hostname.toLowerCase();
  if (cookie.hostOnly) return host === cookie.domain;
  return host === cookie.domain || host.endsWith(`.${cookie.domain}`);
}

function pathMatches(pathname: string, cookiePath: string): boolean {
  if (pathname === cookiePath) return true;
  if (!pathname.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || pathname.charAt(cookiePath.length) === "/";
}

export class CookieJar {
  private sessions = new Map<string, Map<string, StoredCookie>>();
  private lastSweep = 0;

  private readonly maxSessions: number;

  constructor(maxSessions = 500) {
    this.maxSessions = maxSessions;
  }

  private jarFor(sid: string): Map<string, StoredCookie> {
    let jar = this.sessions.get(sid);
    if (jar) {
      // Refresh insertion order for the LRU cap.
      this.sessions.delete(sid);
      this.sessions.set(sid, jar);
      return jar;
    }
    jar = new Map();
    this.sessions.set(sid, jar);
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    return jar;
  }

  /** Build the Cookie header for one upstream request. */
  header(sid: string, url: URL, extra: Record<string, string> = {}): string {
    const jar = this.sessions.get(sid);
    const now = Date.now();
    const pairs = new Map<string, string>();

    if (jar) {
      const matches: StoredCookie[] = [];
      for (const cookie of jar.values()) {
        if (cookie.expires !== null && cookie.expires <= now) continue;
        if (cookie.secure && url.protocol !== "https:") continue;
        if (!domainMatches(url.hostname, cookie)) continue;
        if (!pathMatches(url.pathname || "/", cookie.path)) continue;
        matches.push(cookie);
      }
      matches.sort((a, b) => b.path.length - a.path.length);
      for (const cookie of matches) pairs.set(cookie.name, cookie.value);
    }

    for (const [name, value] of Object.entries(extra)) {
      if (!pairs.has(name)) pairs.set(name, value);
    }

    return [...pairs].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  /** Store every Set-Cookie header from an upstream response. */
  store(sid: string, setCookieHeaders: string[], url: URL): void {
    if (!setCookieHeaders.length) return;
    const jar = this.jarFor(sid);
    for (const header of setCookieHeaders) {
      const cookie = parseSetCookie(header, url);
      if (!cookie) continue;
      const key = `${cookie.domain}|${cookie.path}|${cookie.name}`;
      jar.delete(key);
      jar.set(key, cookie);
      while (jar.size > MAX_COOKIES_PER_SESSION) {
        const oldest = jar.keys().next().value;
        if (oldest === undefined) break;
        jar.delete(oldest);
      }
    }
    this.sweep();
  }

  clear(sid: string): void {
    this.sessions.delete(sid);
  }

  count(sid: string): number {
    return this.sessions.get(sid)?.size ?? 0;
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Remove expired cookies and idle sessions. */
  sweep(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [sid, jar] of this.sessions) {
      for (const [key, cookie] of jar) {
        if (cookie.expires !== null && cookie.expires <= now) jar.delete(key);
      }
      if (jar.size === 0) this.sessions.delete(sid);
    }
  }
}
