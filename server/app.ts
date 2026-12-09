import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { parseCookieHeader, type CookieJar } from "./cookies.ts";
import { contentOriginFromRequest } from "./origin.ts";
import type { ProxyEngine } from "./proxy.ts";
import { BLOCKED_RANGE_SUMMARY } from "./ssrf.ts";

const STATIC_ROOT = fileURLToPath(new URL("../public/", import.meta.url));
const staticCache = new Map<string, Buffer>();

async function serveStatic(file: string, type: string, headers: HeadersInit): Promise<Response> {
  let body = staticCache.get(file);
  if (!body) {
    try {
      body = await readFile(join(STATIC_ROOT, file));
    } catch {
      return new Response("Not found", { status: 404 });
    }
    staticCache.set(file, body);
  }
  return new Response(body, {
    headers: { "content-type": type, ...(headers as Record<string, string>) },
  });
}
const ACCESS_COOKIE = "bfpx_access";

/** Cookie values must be URL-safe, so only a hash of the key is stored. */
function keyToken(key: string): string {
  return createHash("sha256").update("bfpx-access:" + key).digest("hex");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function accessPage(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Access key · Buffy School</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0d14;color:#e9eefb;
font-family:system-ui,sans-serif}main{width:min(380px,90vw);padding:28px;border:1px solid rgba(255,255,255,.1);
border-radius:18px;background:#12161f}h1{font-size:18px;margin:0 0 8px}p{color:#98a1b5;font-size:13px;
margin:0 0 16px;line-height:1.5}input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;
border:1px solid rgba(255,255,255,.14);background:#0a0d14;color:#e9eefb;font-size:14px}button{margin-top:10px;
width:100%;padding:10px;border:0;border-radius:10px;background:#6f9dff;color:#06101f;font-weight:650;cursor:pointer}</style>
</head><body><main><h1>Buffy School is protected</h1>
<p>Enter the access key. It is the password for this app. The access lasts one day.</p>
<form method="get" action="/"><input name="key" type="password" autofocus aria-label="Access key">
<button type="submit">Open Buffy School</button></form></main></body></html>`;
}

function accessGate(req: Request, url: URL): Response | null {
  if (!config.accessKey) return null;
  const cookies = parseCookieHeader(req.headers.get("cookie"));
  const cookieKey = cookies[ACCESS_COOKIE] ?? "";
  if (cookieKey && constantTimeEqual(cookieKey, keyToken(config.accessKey))) return null;

  // Path form (/k/<key>) survives tunnel warning pages that drop the query string.
  let pathKey = "";
  if (url.pathname.startsWith("/k/")) {
    try {
      pathKey = decodeURIComponent(url.pathname.slice(3));
    } catch {
      pathKey = "";
    }
  }
  if (pathKey && constantTimeEqual(pathKey, config.accessKey)) {
    const response = new Response(null, {
      status: 302,
      headers: { location: "/", "cache-control": "no-store" },
    });
    response.headers.append(
      "set-cookie",
      `${ACCESS_COOKIE}=${keyToken(config.accessKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
    );
    return response;
  }

  const queryKey = url.searchParams.get("key") ?? "";
  if (queryKey && constantTimeEqual(queryKey, config.accessKey)) {
    const clean = new URL(url);
    clean.searchParams.delete("key");
    const response = new Response(null, {
      status: 302,
      headers: {
        location: clean.pathname + clean.search,
        "cache-control": "no-store",
      },
    });
    response.headers.append(
      "set-cookie",
      `${ACCESS_COOKIE}=${keyToken(config.accessKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
    );
    return response;
  }

  return new Response(accessPage(), {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "DENY",
    },
  });
}

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/css/app.css": { file: "css/app.css", type: "text/css; charset=utf-8" },
  "/css/library.css": { file: "css/library.css", type: "text/css; charset=utf-8" },
  "/js/app.js": { file: "js/app.js", type: "text/javascript; charset=utf-8" },
  "/js/library.js": { file: "js/library.js", type: "text/javascript; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
  "/manifest.webmanifest": {
    file: "manifest.webmanifest",
    type: "application/manifest+json",
  },
};

function securityHeaders(contentOrigin: string): HeadersInit {
  const frameOrigin = contentOrigin || "'self'";
  const csp = [
    "default-src 'self'",
    `frame-src ${frameOrigin}`,
    `img-src 'self' data: ${contentOrigin}`,
    `connect-src 'self' ${contentOrigin}`,
    "style-src 'self'",
    "script-src 'self'",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  return {
    "content-security-policy": csp,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: boolean; ms: number; detail: string }> {
  const started = performance.now();
  try {
    const value = await fn();
    const ms = Math.round(performance.now() - started);
    return { ok: true, ms, detail: typeof value === "string" ? value : "ok" };
  } catch (error) {
    return {
      ok: false,
      ms: Math.round(performance.now() - started),
      detail: (error as Error).message || String(error),
    };
  }
}

async function diagnostics(engine: ProxyEngine, jar: CookieJar, wantConnectivity: boolean) {
  const dns = await timed(() => lookup("example.com").then((a) => `${a.address}`));

  const checks = [
    {
      id: "dns",
      label: "DNS resolution",
      ok: dns.ok,
      ms: dns.ms,
      detail: dns.ok ? `example.com resolved in ${dns.ms} ms` : dns.detail,
    },
  ];

  if (wantConnectivity) {
    const upstream = await timed(async () => {
      const response = await fetch("https://example.com/", {
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: { "user-agent": config.userAgent },
      });
      return `HTTP ${response.status}`;
    });
    checks.push({
      id: "upstream",
      label: "Outbound HTTPS",
      ok: upstream.ok && !upstream.detail.startsWith("HTTP 0"),
      ms: upstream.ms,
      detail: upstream.ok
        ? `example.com answered ${upstream.detail} in ${upstream.ms} ms`
        : upstream.detail,
    });
  }

  return {
    ok: checks.every((check) => check.ok),
    generatedAt: new Date().toISOString(),
    version: config.version,
    engine: engine.snapshot(),
    runtime: {
      name: typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node",
      version:
        (globalThis as { Bun?: { version: string } }).Bun?.version ?? process.version,
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
    },
    policy: {
      schemes: [...config.allowedSchemes],
      allowedPorts: [...config.allowedPorts].sort((a, b) => a - b),
      blockPrivateNetworks: !config.allowPrivateNetworks,
      blockedRanges: BLOCKED_RANGE_SUMMARY,
      maxRedirects: config.maxRedirects,
      fetchTimeoutMs: config.fetchTimeoutMs,
      maxDocumentBytes: config.maxDocumentBytes,
      maxUploadBytes: config.maxUploadBytes,
      cookies: "server-side jar, one session per browser tab group",
      rate: `${config.rateCapacity} requests, refill ${config.rateRefillPerSec}/s`,
    },
    checks,
    limits: [
      "Pages that require WebSockets, service workers or WebRTC cannot run through the proxy.",
      "Some sites detect the proxy through the User-Agent or a missing login cookie and show a consent or error page.",
      "The proxy obeys the network policy of this machine. It does not bypass a firewall, a DNS filter or a managed browser extension.",
      "A filter page is reported as FILTERED, CONNECTION_RESET or TLS_ERROR with a hint, not hidden.",
    ],
    cookieSessions: jar.size,
  };
}

export interface AppServerOptions {
  /** Serve proxy paths from the app origin (one port, for managed hosting). */
  singleOrigin?: boolean;
}

export interface AppHandlers {
  /** UI, API and (in single-origin mode) proxy paths. */
  app: (req: Request) => Promise<Response>;
  /** Proxied page content on the separate content origin. */
  content: (req: Request) => Promise<Response>;
}

/**
 * The app is a plain Web handler, so it runs on Bun, on Node (see
 * node-server.js) or behind a TLS proxy.
 */
export function createAppHandlers(
  engine: ProxyEngine,
  jar: CookieJar,
  options: AppServerOptions = {},
): AppHandlers {
  const singleOrigin = Boolean(options.singleOrigin);

  const app = async (req: Request): Promise<Response> => {
    {
      const url = new URL(req.url);

      const blocked = accessGate(req, url);
      if (blocked) return blocked;

      // Single-origin mode uses relative proxy URLs (""), so the proxy works
      // behind any TLS terminator without knowing the public origin.
      const contentOrigin = singleOrigin ? "" : contentOriginFromRequest(req);

      if (
        singleOrigin &&
        (url.pathname === "/p" ||
          url.pathname.startsWith("/p/") ||
          url.pathname.startsWith("/__bfpx/"))
      ) {
        return engine.handle(req, contentOrigin);
      }

      if (url.pathname === "/api/config") {
        return Response.json(
          {
            version: config.version,
            contentOrigin,
            searchTemplate: config.searchTemplate,
            limits: {
              maxDocumentBytes: config.maxDocumentBytes,
              fetchTimeoutMs: config.fetchTimeoutMs,
              maxRedirects: config.maxRedirects,
            },
          },
          { headers: { "cache-control": "no-store" } },
        );
      }

      if (url.pathname === "/api/diagnostics") {
        const withConnectivity = url.searchParams.get("connectivity") === "1";
        const data = await diagnostics(engine, jar, withConnectivity);
        return Response.json(data, {
          headers: { "cache-control": "no-store", ...securityHeaders(contentOrigin) },
        });
      }

      if (url.pathname === "/api/health") {
        return Response.json({
          ok: true,
          engine: config.version,
          uptimeMs: Date.now() - engine.stats.startedAt,
        });
      }

      const asset = STATIC_FILES[url.pathname];
      if (asset) {
        return serveStatic(asset.file, asset.type, securityHeaders(contentOrigin));
      }

      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  };

  return {
    app,
    content: (req: Request) => {
      const blocked = accessGate(req, new URL(req.url));
      return blocked ? Promise.resolve(blocked) : engine.handle(req);
    },
  };
}
