import { config } from "./config.ts";

function sanitizeHost(value: string | null): string {
  const raw = (value ?? "").split(",")[0].trim();
  if (!raw) return "";
  // Remove a trailing default port and reject anything unusual.
  if (!/^[a-zA-Z0-9.\-:[\]]+$/.test(raw)) return "";
  return raw;
}

export function hostnameFromHostHeader(value: string | null): string {
  const raw = sanitizeHost(value);
  if (!raw) return "127.0.0.1";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end > 0) return raw.slice(0, end + 1);
    return "127.0.0.1";
  }
  const host = raw.split(":")[0];
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) return "127.0.0.1";
  return host;
}

export function requestProto(req: Request): "http" | "https" {
  const forwarded = req.headers.get("x-forwarded-proto");
  if (forwarded) {
    const first = forwarded.split(",")[0].trim().toLowerCase();
    if (first === "https") return "https";
    if (first === "http") return "http";
  }
  try {
    if (new URL(req.url).protocol === "https:") return "https";
  } catch {
    /* fall through */
  }
  return "http";
}

/** Origin the browser used to open the app, including a TLS terminator. */
export function appOriginFromRequest(req: Request): string {
  if (config.appOriginOverride) return config.appOriginOverride.replace(/\/$/, "");
  const forwardedHost = req.headers.get("x-forwarded-host");
  const host = sanitizeHost(forwardedHost) || sanitizeHost(req.headers.get("host"));
  if (host) return `${requestProto(req)}://${host}`;
  return `http://127.0.0.1:${config.appPort}`;
}

/** Origin that serves proxied pages (a separate origin by default). */
export function contentOriginFromRequest(req: Request, port = config.contentPort): string {
  if (config.contentOriginOverride) return config.contentOriginOverride.replace(/\/$/, "");
  const hostname = hostnameFromHostHeader(req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  return `${requestProto(req)}://${hostname}:${port}`;
}
