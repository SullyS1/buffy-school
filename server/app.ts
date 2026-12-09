import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { serveStatic } from "./node-server.js";
import { isPrivateHost } from "./ssrf.js";
import { renderErrorPage } from "./error-page.js";
import { runProxy } from "./proxy.js";
import type { ProxyConfig } from "./config.js";

const ACCESS_COOKIE = "bfpx_access";

/** Cookie values must be URL-safe, so only a hash of the key is stored. */
function keyToken(key: string): string {
  return createHash("sha256").update("bfpx-access:" + key).digest("hex");
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "SAMEORIGIN",
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    out[name] = part.slice(eq + 1).trim();
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function redirectToLogin(): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: "/", "Cache-Control": "no-store" },
  });
}

function textResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function accessGate(request: Request, url: URL, config: ProxyConfig): Response | null {
  if (!config.accessKey) return null;
  const cookies = parseCookies(request.headers.get("cookie"));
  const cookieKey = cookies[ACCESS_COOKIE] ?? "";
  if (cookieKey && constantTimeEqual(cookieKey, keyToken(config.accessKey))) return null;

  let pathKey = "";
  if (url.pathname.startsWith("/k/")) {
    try {
      pathKey = decodeURIComponent(url.pathname.slice(3));
    } catch {
      pathKey = "";
    }
  }
  const queryKey = url.searchParams.get("key") ?? "";
  const provided = pathKey || queryKey;

  if (provided && constantTimeEqual(provided, config.accessKey)) {
    const target = pathKey
      ? url.pathname + (url.search ? `?${url.search.slice(1)}` : "")
      : "/";
    const location = pathKey ? initializeRequest(url) : "/";
    return new Response(null, {
      status: 302,
      headers: {
        Location: location ?? target,
        "Set-Cookie": `${ACCESS_COOKIE}=${keyToken(config.accessKey)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
        "Cache-Control": "no-store",
      },
    });
  }

  return redirectToLogin();
}

function initializeRequest(url: URL): string {
  return url.pathname + (url.search ? `?${url.search.slice(1)}` : "");
}

function hostAllowed(target: URL, config: ProxyConfig): boolean {
  if (!target.hostname) return false;
  if (isPrivateHost(target.hostname)) return false;
  return true;
}

export async function handleRequest(request: Request, config: ProxyConfig): Promise<Response> {
  const url = new URL(request.url);

  const gate = accessGate(request, url, config);
  if (gate) return gate;

  const host = request.headers.get("host");
  if (host) {
    const target = `http://${host}`;
    if (target.length > 256) return textResponse("Bad request", 400);
  }

  if (url.pathname === "/healthz") {
    return textResponse("ok", 200);
  }

  if (url.pathname === "/api/config") {
    return new Response(
      JSON.stringify({
        contentOrigin: config.singleOrigin ? "" : `http://${config.host}:${config.contentPort}`,
        allowPrivate: config.allowPrivate,
        accessRequired: Boolean(config.accessKey),
      }),
      { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
    );
  }

  if (url.pathname.startsWith("/p/")) {
    const target = decodeURIComponent(url.pathname.slice(3));
    if (!target) return textResponse("Missing target", 400);
    let parsed: URL;
    try {
      parsed = new URL(target.startsWith("http") ? target : `https://${target}`);
    } catch {
      return textResponse("Bad target", 400);
    }
    if (!hostAllowed(parsed, config)) {
      return new Response(renderErrorPage({
        code: "BLOCKED",
        title: "Blocked address",
        detail: `The proxy does not open private network addresses (${parsed.hostname}).`,
        target: parsed.href,
      }), { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }
    return withSecurityHeaders(await runProxy(request, parsed, config));
  }

  const res = await serveStatic(url.pathname, request.method);
  if (!res) return textResponse("Not found", 404);

  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (headers.get("Content-Type")?.startsWith("text/html")) {
    headers.set("Content-Security-Policy", CSP);
    headers.set("X-Frame-Options", "DENY");
  }
  return new Response(res.body, { status: res.status, headers });
}

export { hostAllowed as isHostAllowed };
