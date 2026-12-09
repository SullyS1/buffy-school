/**
 * Central configuration. Everything here can be overridden with environment
 * variables so the proxy can run behind a managed policy without code changes.
 */

const int = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const bool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  return !/^(0|false|no|off)$/i.test(value);
};

const host = process.env.PX_HOST ?? "127.0.0.1";

export const config = {
  version: "1.0.0",
  /** Address both HTTP servers bind to. */
  host,
  /** Browser UI. */
  appPort: int(process.env.PX_APP_PORT, 8787),
  /** Proxied page content (separate origin on purpose). */
  contentPort: int(process.env.PX_CONTENT_PORT, 8788),

  /** Upstream request limits. */
  fetchTimeoutMs: int(process.env.PX_TIMEOUT_MS, 20000),
  maxRedirects: int(process.env.PX_MAX_REDIRECTS, 8),
  maxDocumentBytes: int(process.env.PX_MAX_DOCUMENT_BYTES, 4 * 1024 * 1024),
  maxUploadBytes: int(process.env.PX_MAX_UPLOAD_BYTES, 5 * 1024 * 1024),

  /** Network policy. */
  allowPrivateNetworks: bool(process.env.PX_ALLOW_PRIVATE, false),
  allowedPorts: new Set(
    (process.env.PX_ALLOWED_PORTS ?? "80,443,8000,8080,8443,8888")
      .split(",")
      .map((p) => Number(p.trim()))
      .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535),
  ),
  allowedSchemes: new Set(["http:", "https:"]),

  /** Cookies are kept server side, keyed by an opaque session id. */
  sessionCookie: "bfpx_sid",
  maxSessions: int(process.env.PX_MAX_SESSIONS, 500),

  /** Per-session request budget (token bucket). */
  rateCapacity: int(process.env.PX_RATE_CAPACITY, 300),
  rateRefillPerSec: int(process.env.PX_RATE_REFILL, 12),

  /** When set, every app request needs this key (query ?key= or cookie). */
  accessKey: process.env.PX_ACCESS_KEY ?? "",

  /** Optional absolute origins for deployments behind a TLS proxy. */
  contentOriginOverride: process.env.PX_CONTENT_ORIGIN ?? "",
  appOriginOverride: process.env.PX_APP_ORIGIN ?? "",

  /** Fallback search engine for plain text queries. */
  searchTemplate:
    process.env.PX_SEARCH_URL ?? "https://html.duckduckgo.com/html/?q=",

  userAgent:
    process.env.PX_USER_AGENT ??
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 BuffySchool/1.0",
};

export type AppConfig = typeof config;
