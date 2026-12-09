/**
 * Node adapter.
 *
 * The app and the proxy engine are plain Web `Request` -> `Response` handlers.
 * This file turns them into a Node HTTP server, so the proxy runs on Node 18+
 * (and on Bun, which serves the same handlers itself). No packages needed.
 */

import http from "node:http";
import { Readable } from "node:stream";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

function toWebRequest(req, body) {
  const host = req.headers.host || "127.0.0.1";
  const url = new URL(req.url || "/", `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  const method = (req.method || "GET").toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url.href, {
    method,
    headers,
    body: hasBody ? body : undefined,
    duplex: hasBody ? "half" : undefined,
  });
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("Request body is too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function sendResponse(res, response) {
  const headers = {};
  response.headers.forEach((value, name) => {
    if (name === "set-cookie") return;
    if (name === "content-encoding" || name === "transfer-encoding") return;
    headers[name] = value;
  });

  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [];
  if (cookies.length) headers["set-cookie"] = cookies;

  res.writeHead(response.status, headers);

  if (!response.body || response.status === 204 || response.status === 304) {
    res.end();
    return;
  }

  const stream = Readable.fromWeb(response.body);
  stream.on("error", () => res.destroy());
  res.on("error", () => stream.destroy());
  stream.pipe(res);
}

/**
 * Start one HTTP server.
 * @param {{ port: number, hostname: string, handler: (req: Request) => Promise<Response>, htmlMode?: (urlPath: string) => boolean, maxBody?: number }} options
 */
export function startNodeServer(options) {
  const maxBody = options.maxBody ?? 5 * 1024 * 1024;

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const body =
        method === "GET" || method === "HEAD" ? undefined : await readBody(req, maxBody);
      const request = toWebRequest(req, body);
      const response = await options.handler(request);
      await sendResponse(res, response);
    } catch (error) {
      const status = error && typeof error.status === "number" ? error.status : 500;
      if (status === 500) console.error("[server]", error);
      if (!res.headersSent) {
        res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      }
      res.end(status === 500 ? "Internal server error" : String(error.message || "Error"));
    }
  });

  server.keepAliveTimeout = 5000;
  server.headersTimeout = 10000;

  server.listen(options.port, options.hostname, () => {
    if (options.onListen) options.onListen(options.port);
  });

  return server;
}

/** Read a file that sits next to the source files, with a simple cache. */
export function readLocalFile(baseFileUrl, relativePath) {
  const path = fileURLToPath(new URL(relativePath, baseFileUrl));
  if (!existsSync(path)) return null;
  return { path };
}
