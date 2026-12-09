/**
 * Entry point. Runs on Bun (native server) or on Node 18+ through a small
 * adapter, so `bun start`, `npm start` and `node server/run.ts` all work.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { CookieJar } from "./cookies.ts";
import { ProxyEngine } from "./proxy.ts";
import { createAppHandlers } from "./app.ts";
import { startNodeServer } from "./node-server.js";

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

const singleOrigin = /^(1|true|yes|on)$/i.test(process.env.PX_SINGLE_ORIGIN ?? "");

const frameScript = await readFile(
  fileURLToPath(new URL("./frame-client.js", import.meta.url)),
  "utf8",
);

const jar = new CookieJar(config.maxSessions);
const engine = new ProxyEngine(jar, frameScript);
const handlers = createAppHandlers(engine, jar, { singleOrigin });

const display = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
const servers: Array<{ stop(closeActive: boolean): unknown }> = [];

function banner() {
  console.log("");
  console.log("  Buffy School " + config.version);
  console.log("  Browser UI      http://" + display + ":" + config.appPort);
  console.log(
    "  Content origin  " +
      (singleOrigin
        ? "same as the browser UI"
        : "http://" + display + ":" + config.contentPort),
  );
  console.log("  Runtime         " + (isBun ? "Bun" : "Node " + process.version));
  console.log("  Mode            " + (singleOrigin ? "single origin" : "separate origins"));
  console.log("  Policy          HTTP/HTTPS only, private networks blocked");
  if (config.accessKey) console.log("  Access key      required (PX_ACCESS_KEY is set)");
  console.log("");
}

function start() {
  if (isBun) {
    const bun = (globalThis as { Bun: { serve(options: unknown): { stop(force: boolean): void } } }).Bun;
    servers.push(
      bun.serve({
        hostname: config.host,
        port: config.appPort,
        fetch: handlers.app,
      }),
    );
    if (!singleOrigin) {
      servers.push(
        bun.serve({
          hostname: config.host,
          port: config.contentPort,
          maxRequestBodySize: config.maxUploadBytes,
          fetch: handlers.content,
        }),
      );
    }
  } else {
    servers.push(
      startNodeServer({ port: config.appPort, hostname: config.host, handler: handlers.app }),
    );
    if (!singleOrigin) {
      servers.push(
        startNodeServer({
          port: config.contentPort,
          hostname: config.host,
          handler: handlers.content,
          maxBody: config.maxUploadBytes,
        }),
      );
    }
  }

  banner();

  const shutdown = () => {
    for (const server of servers) {
      try {
        server.stop(true);
      } catch {
        /* already closed */
      }
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start();
