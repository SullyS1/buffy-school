import { config } from "./config.ts";
import { CookieJar, parseCookieHeader } from "./cookies.ts";
import { detectChallenge } from "./challenge.ts";
import { ProxyError, isProxyError } from "./errors.ts";
import { renderErrorPage } from "./error-page.ts";
import { TokenBucket } from "./rate-limit.ts";
import { assertPublicHost, assertSafeUrl } from "./ssrf.ts";
import {
  proxyUrlFor,
  relativeProxyTarget,
  rewriteDocument,
  rewriteStylesheet,
  splitProxyPath,
  targetFromProxyPath,
  upstreamFromProxyUrl,
} from "./rewrite.ts";
import { contentOriginFromRequest } from "./origin.ts";

const PRIMARY_RESPONSE_HEADERS = [
  "content-type",
  "content-language",
  "content-disposition",
] as const;

const DOCUMENT_DESTS = new Set(["document", "iframe", "frame", "embed", "object"]);

// Byte ranges and validators let browsers seek in media and reuse bytes.
const RANGE_HEADERS = ["content-range", "accept-ranges", "etag", "last-modified"] as const;

interface Session {
  sid: string;
  fresh: boolean;
}

export interface ProxyStats {
  startedAt: number;
  requests: number;
  documents: number;
  assets: number;
  blocked: number;
  errors: number;
  filtered: number;
  bytes: number;
}

function getSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === "function") {
    try {
      return headers.getSetCookie();
    } catch {
      /* fall through */
    }
  }
  const single = response.headers.get("set-cookie");
  if (!single) return [];
  return single.split(/,(?=\s*[^;,=\s]+=)/);
}

function classifyFetchError(error: unknown, target: string): ProxyError {
  const err = error as (Error & { cause?: unknown }) | undefined;
  const name = err?.name ?? "";
  const message = String(err?.message ?? error ?? "");
  const cause =
    err?.cause && typeof err.cause === "object"
      ? String((err.cause as { message?: string }).message ?? err.cause)
      : String(err?.cause ?? "");
  const text = `${message} ${cause}`.toLowerCase();

  if (name === "AbortError" || name === "TimeoutError" || text.includes("timed out")) {
    return new ProxyError("TIMEOUT", `No answer from ${target} within ${config.fetchTimeoutMs} ms.`, {
      target,
    });
  }
  if (
    text.includes("certificate") ||
    text.includes("tls") ||
    text.includes("ssl") ||
    text.includes("self-signed") ||
    text.includes("self signed") ||
    text.includes("unable to verify") ||
    text.includes("handshake")
  ) {
    return new ProxyError("TLS_ERROR", message || "TLS handshake failed.", { target });
  }
  if (text.includes("enotfound") || text.includes("getaddrinfo") || text.includes("dns")) {
    return new ProxyError("DNS_FAILURE", message || "DNS lookup failed.", { target });
  }
  if (text.includes("econnrefused") || text.includes("connection refused")) {
    return new ProxyError("CONNECTION_REFUSED", message, { target });
  }
  if (
    text.includes("econnreset") ||
    text.includes("connection reset") ||
    text.includes("econnaborted") ||
    text.includes("socket closed") ||
    text.includes("network is unreachable") ||
    text.includes("ehostunreach")
  ) {
    return new ProxyError("CONNECTION_RESET", message, { target });
  }
  if (text.includes("eproto") || text.includes("invalid response") || text.includes("parse error")) {
    return new ProxyError("PROTOCOL_ERROR", message, { target });
  }
  return new ProxyError("UPSTREAM_FAILURE", message || "Request failed.", { target });
}

async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new ProxyError("TOO_LARGE", `Document is larger than ${limit} bytes.`);
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const match = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType);
  const candidates = match ? [match[1], "utf-8"] : ["utf-8"];
  for (const candidate of candidates) {
    try {
      return new TextDecoder(candidate).decode(bytes);
    } catch {
      /* try the next label */
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * DuckDuckGo's main page is a JavaScript app that cannot boot through the
 * proxy. Its HTML endpoint returns the same results and works here.
 */
function preferLite(target: string): string {
  try {
    const url = new URL(target);
    if (
      (url.hostname === "duckduckgo.com" || url.hostname === "www.duckduckgo.com") &&
      url.pathname === "/" &&
      url.searchParams.has("q")
    ) {
      const lite = new URL("https://html.duckduckgo.com/html/");
      lite.search = url.search;
      return lite.href;
    }
  } catch {
    /* keep the original target */
  }
  return target;
}

export class ProxyEngine {
  readonly stats: ProxyStats = {
    startedAt: Date.now(),
    requests: 0,
    documents: 0,
    assets: 0,
    blocked: 0,
    errors: 0,
    filtered: 0,
    bytes: 0,
  };

  private readonly limiter = new TokenBucket(config.rateCapacity, config.rateRefillPerSec);
  private readonly jar: CookieJar;
  private readonly frameScript: string;

  constructor(jar: CookieJar, frameScript: string) {
    this.jar = jar;
    this.frameScript = frameScript;
  }

  snapshot() {
    return {
      ...this.stats,
      uptimeMs: Date.now() - this.stats.startedAt,
      sessions: this.jar.size,
      buckets: this.limiter.size,
    };
  }

  async handle(req: Request, originOverride?: string): Promise<Response> {
    const url = new URL(req.url);
    const session = this.session(req);
    const contentOrigin = originOverride ?? contentOriginFromRequest(req);

    if (url.pathname === "/__bfpx/frame.js") {
      return new Response(this.frameScript, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }

    if (url.pathname === "/__bfpx/health") {
      return this.finish(
        this.cors(
          Response.json({
            ok: true,
            engine: config.version,
            uptimeMs: Date.now() - this.stats.startedAt,
          }),
          req,
        ),
        session,
      );
    }

    if (url.pathname === "/__bfpx/session") {
      if (req.method !== "DELETE") {
        return this.finish(
          this.cors(Response.json({ ok: false, error: "method not allowed" }, { status: 405 }), req),
          session,
        );
      }
      this.jar.clear(session.sid);
      const response = this.cors(Response.json({ ok: true, cleared: true }), req);
      response.headers.append("set-cookie", this.expiredCookie());
      return response;
    }

    if (req.method === "OPTIONS") {
      return this.finish(
        this.cors(new Response(null, { status: 204, headers: { "cache-control": "no-store" } }), req),
        session,
      );
    }

    let target: string | undefined;
    try {
      const response = await this.proxyRequest(req, url, session, contentOrigin, (value) => {
        target = value;
      });
      return this.finish(response, session);
    } catch (error) {
      this.stats.errors += 1;
      if (isProxyError(error) && (error.code === "BLOCKED_ADDRESS" || error.code === "BLOCKED_HOST" || error.code === "BLOCKED_PORT")) {
        this.stats.blocked += 1;
      }
      return this.finish(this.errorResponse(req, error, target), session);
    }
  }

  /* ------------------------------ internals ------------------------------ */

  private session(req: Request): Session {
    const cookies = parseCookieHeader(req.headers.get("cookie"));
    const existing = cookies[config.sessionCookie];
    if (existing && /^[0-9a-f-]{16,64}$/i.test(existing)) {
      return { sid: existing, fresh: false };
    }
    return { sid: crypto.randomUUID(), fresh: true };
  }

  private finish(response: Response, session: Session): Response {
    if (session.fresh) {
      response.headers.append(
        "set-cookie",
        `${config.sessionCookie}=${session.sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
      );
    }
    return response;
  }

  private expiredCookie(): string {
    return `${config.sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  private cors(response: Response, req: Request): Response {
    const origin = req.headers.get("origin");
    if (origin) {
      response.headers.set("access-control-allow-origin", origin);
      response.headers.set("access-control-allow-credentials", "true");
      response.headers.set("vary", "Origin");
    } else {
      response.headers.set("access-control-allow-origin", "*");
    }
    response.headers.set(
      "access-control-allow-methods",
      "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    response.headers.set(
      "access-control-allow-headers",
      "Content-Type, Accept, X-Requested-With",
    );
    return response;
  }

  private async proxyRequest(
    req: Request,
    url: URL,
    session: Session,
    contentOrigin: string,
    setTarget: (value: string) => void,
  ): Promise<Response> {
    const isNavigation = DOCUMENT_DESTS.has(
      (req.headers.get("sec-fetch-dest") ?? "").toLowerCase(),
    );
    const method = req.method.toUpperCase();

    if (!this.limiter.take(session.sid)) {
      throw new ProxyError(
        "RATE_LIMITED",
        `The session used its ${config.rateCapacity} request budget.`,
      );
    }

    const proxyPath = url.pathname.startsWith("/p/");
    const { encoded } = splitProxyPath(url.pathname);
    const looksEncoded = proxyPath && /^[A-Za-z0-9_-]+$/.test(encoded);

    let target: string;
    if (looksEncoded) {
      target = preferLite(targetFromProxyPath(url.pathname, url.search));
    } else {
      // Catch-all for URLs that page scripts build themselves. Resolve them
      // against the page that made the request (the Referer header).
      const resolved = relativeProxyTarget(
        url.pathname,
        url.search,
        req.headers.get("referer"),
        contentOrigin,
      );
      if (!resolved) {
        if (proxyPath) throw new ProxyError("INVALID_URL", "The proxy link is not valid.");
        return this.blankResponse(req, contentOrigin);
      }
      target = preferLite(resolved);
      if (isNavigation && method === "GET") {
        // Keep the address bar and the tab history correct.
        return new Response(null, {
          status: 302,
          headers: {
            location: proxyUrlFor(target, contentOrigin),
            "cache-control": "no-store",
          },
        });
      }
    }

    setTarget(target);
    const safe = assertSafeUrl(target);
    await assertPublicHost(safe);
    this.stats.requests += 1;

    const headers = this.upstreamHeaders(req, safe, session, contentOrigin);
    let body: Uint8Array | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const buffer = await req.arrayBuffer();
      if (buffer.byteLength > config.maxUploadBytes) {
        throw new ProxyError("TOO_LARGE", `Body is larger than ${config.maxUploadBytes} bytes.`);
      }
      body = new Uint8Array(buffer);
    }

    let response: Response;
    try {
      response = await fetch(safe.href, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(config.fetchTimeoutMs),
      });
    } catch (error) {
      throw classifyFetchError(error, safe.href);
    }

    const setCookies = getSetCookies(response);
    if (setCookies.length) this.jar.store(session.sid, setCookies, safe);

    if (
      (response.headers.get("x-squid-error") ?? response.headers.get("x-proxy-error")) !== null
    ) {
      this.stats.filtered += 1;
    }

    // Redirects are validated again and then returned to the browser, so the
    // address bar always shows the real destination.
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      const location = response.headers.get("location");
      if (location) {
        let next: URL;
        try {
          next = new URL(location, safe);
        } catch {
          throw new ProxyError("INVALID_URL", "The site sent an invalid redirect.", {
            target: safe.href,
          });
        }
        assertSafeUrl(next);
        const hop = Number(url.searchParams.get("__hop") ?? "0") + 1;
        if (hop > config.maxRedirects) {
          throw new ProxyError("REDIRECT_LOOP", `The site redirected more than ${config.maxRedirects} times.`, {
            target: next.href,
          });
        }
        const proxied = proxyUrlFor(next.href, contentOrigin);
        const separator = proxied.includes("?") ? "&" : "?";
        return new Response(null, {
          status: 302,
          headers: {
            location: `${proxied}${separator}__hop=${hop}`,
            "cache-control": "no-store",
          },
        });
      }
    }

    return this.contentResponse(req, response, safe, contentOrigin, method);
  }

  private upstreamHeaders(
    req: Request,
    target: URL,
    session: Session,
    contentOrigin: string,
  ): Headers {
    const headers = new Headers();
    headers.set("user-agent", config.userAgent);
    headers.set("accept", req.headers.get("accept") ?? "text/html,application/xhtml+xml,*/*;q=0.8");
    headers.set("accept-language", req.headers.get("accept-language") ?? "en-US,en;q=0.9");
    headers.set("accept-encoding", "gzip, deflate, br");
    headers.set("upgrade-insecure-requests", "1");

    const contentType = req.headers.get("content-type");
    if (contentType) headers.set("content-type", contentType);

    const range = req.headers.get("range");
    if (range) headers.set("range", range);

    const referer = upstreamFromProxyUrl(req.headers.get("referer"), contentOrigin);
    if (referer) headers.set("referer", referer);

    const method = req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      headers.set("origin", target.origin);
    }

    const browserCookies = parseCookieHeader(req.headers.get("cookie"));
    delete browserCookies[config.sessionCookie];
    const cookie = this.jar.header(session.sid, target, browserCookies);
    if (cookie) headers.set("cookie", cookie);

    return headers;
  }

  private contentResponse(
    req: Request,
    response: Response,
    target: URL,
    contentOrigin: string,
    method: string,
  ): Response {
    const status = response.status;
    const contentType = response.headers.get("content-type") ?? "";
    const lowered = contentType.toLowerCase();
    const isHtml = lowered.includes("text/html") || lowered.includes("application/xhtml+xml");
    const isCss = lowered.includes("text/css");

    if (status === 204 || status === 205 || status === 304) {
      const headers = new Headers({ "cache-control": "no-store" });
      for (const name of PRIMARY_RESPONSE_HEADERS) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(null, { status, headers });
    }

    if (isHtml || isCss) {
      return this.documentResponse(req, response, target, contentOrigin, isHtml);
    }

    this.stats.assets += 1;
    const headers = new Headers();
    for (const name of PRIMARY_RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    for (const name of RANGE_HEADERS) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
    const isMedia =
      lowered.startsWith("video/") ||
      lowered.startsWith("audio/") ||
      lowered === "application/vnd.apple.mpegurl" ||
      lowered === "application/dash+xml" ||
      status === 206;
    headers.set("cache-control", isMedia ? "private, max-age=3600" : "no-store");
    headers.set("x-content-type-options", "nosniff");

    if (method === "HEAD" || !response.body) {
      return new Response(null, { status, headers });
    }
    return new Response(response.body, { status, headers });
  }

  private async documentResponse(
    req: Request,
    response: Response,
    target: URL,
    contentOrigin: string,
    isHtml: boolean,
  ): Promise<Response> {
    const contentType = response.headers.get("content-type") ?? "text/html";
    const bytes = await readCapped(response, config.maxDocumentBytes);
    this.stats.bytes += bytes.byteLength;
    this.stats.documents += 1;

    const text = decodeBody(bytes, contentType);

    if (isHtml) {
      const challenge = detectChallenge(response.status, response.headers, text, target.href);
      if (challenge) {
        this.stats.filtered += 1;
        const html = renderErrorPage({
          code: "BOT_CHECK",
          status: 403,
          title: `${challenge.vendor} bot check`,
          detail: challenge.detail,
          hint: "The check needs a real browser and a person. Open the site in your own browser with the button below.",
          target: target.href,
          retryable: false,
        });
        return new Response(req.method === "HEAD" ? null : html, {
          status: 403,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
    }

    const headers = new Headers({
      "content-type": isHtml ? "text/html; charset=utf-8" : "text/css; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    const language = response.headers.get("content-language");
    if (language) headers.set("content-language", language);

    const output = isHtml
      ? rewriteDocument(text, target.href, contentOrigin).html
      : rewriteStylesheet(text, target.href, contentOrigin);

    const body = req.method === "HEAD" ? null : output;
    return new Response(body, { status: response.status, headers });
  }

  private errorResponse(req: Request, error: unknown, target?: string): Response {
    const proxyError = isProxyError(error)
      ? error
      : new ProxyError("INTERNAL", String((error as Error)?.message ?? error));
    if (!isProxyError(error)) console.error("[proxy] unexpected error", error);

    const accept = (req.headers.get("accept") ?? "").toLowerCase();
    const dest = (req.headers.get("sec-fetch-dest") ?? "").toLowerCase();
    const wantsHtml = DOCUMENT_DESTS.has(dest) || accept.includes("text/html");

    if (!wantsHtml) {
      return Response.json(proxyError.toJSON(), {
        status: proxyError.status,
        headers: { "cache-control": "no-store" },
      });
    }

    const html = renderErrorPage({
      code: proxyError.code,
      status: proxyError.status,
      title: proxyError.message,
      detail: proxyError.detail,
      hint: proxyError.hint,
      target: proxyError.target ?? target,
      retryable: proxyError.retryable,
    });

    return new Response(html, {
      status: proxyError.status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  private blankResponse(req: Request, contentOrigin: string): Response {
    const accept = (req.headers.get("accept") ?? "").includes("text/html");
    const dest = (req.headers.get("sec-fetch-dest") ?? "").toLowerCase();
    if (!accept && !DOCUMENT_DESTS.has(dest)) {
      return Response.json(
        {
          ok: false,
          code: "INVALID_URL",
          title: "No page context",
          detail: "This URL is relative and the request had no proxy page to resolve it against.",
        },
        { status: 404, headers: { "cache-control": "no-store" } },
      );
    }
    const html = renderErrorPage({
      code: "INVALID_URL",
      status: 404,
      title: "No page context",
      detail:
        "The request was relative, and it did not come from a proxied page. Open a site first.",
      hint: "Use the address bar to open a site, then try the link again.",
    });
    return new Response(html, {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
}
