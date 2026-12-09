/**
 * SSRF protection.
 *
 * Two stages:
 *  1. assertSafeUrl()   – scheme, credentials, port and literal-address checks.
 *  2. assertPublicHost() – DNS resolution of the host name, then every answered
 *     address is checked against private, loopback, link-local, CGNAT,
 *     multicast, documentation and IPv6 special ranges.
 *
 * Redirects are re-checked with the same functions by the proxy engine.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config } from "./config.ts";
import { ProxyError } from "./errors.ts";

/** IPv4 ranges that must never be fetched. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, includes cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
  ".corp",
  ".private",
];

const BLOCKED_HOST_NAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

export const BLOCKED_RANGE_SUMMARY = [
  "0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8",
  "169.254.0.0/16 (link-local, cloud metadata)",
  "172.16.0.0/12, 192.168.0.0/16",
  "100.64.0.0/10 (CGNAT), 224.0.0.0/4 (multicast)",
  "::1, ::, fc00::/7, fe80::/10, ff00::/8",
  "IPv4-mapped, IPv4-compatible and NAT64 forms of the ranges above",
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function inV4Range(value: number, base: string, bits: number): boolean {
  const baseValue = ipv4ToInt(base);
  if (baseValue === null) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (baseValue & mask);
}

export function isPrivateIPv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) return true;
  return BLOCKED_V4.some(([base, bits]) => inV4Range(value, base, bits));
}

/** Expand an IPv6 address into eight 16-bit groups. */
function ipv6Groups(input: string): number[] | null {
  let text = input.trim().toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  if (!text.includes(":")) return null;

  // Embedded dotted IPv4 tail: ::ffff:127.0.0.1
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = ipv4ToInt(text.slice(lastColon + 1));
    if (v4 === null) return null;
    text =
      text.slice(0, lastColon + 1) +
      ((v4 >>> 16) & 0xffff).toString(16) +
      ":" +
      (v4 & 0xffff).toString(16);
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : [];
  let groups: string[];

  if (halves.length === 1) {
    if (left.length !== 8) return null;
    groups = left;
  } else {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array<string>(missing).fill("0"), ...right];
  }

  const out: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    out.push(parseInt(group, 16));
  }
  return out;
}

export function isPrivateIPv6(ip: string): boolean {
  const groups = ipv6Groups(ip);
  if (!groups) return true; // unparseable: treat as unsafe
  const allZero = groups.every((g) => g === 0);
  if (allZero) return true; // ::
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // deprecated site-local
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((groups[0] & 0xff00) === 0xff00) return true; // multicast
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true; // documentation

  const embeddedV4 = (hi: number, lo: number) => {
    const value = ((hi << 16) | lo) >>> 0;
    return BLOCKED_V4.some(([base, bits]) => inV4Range(value, base, bits));
  };

  // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96
  if (groups.slice(0, 5).every((g) => g === 0)) {
    if (groups[5] === 0xffff || groups[5] === 0) {
      return embeddedV4(groups[6], groups[7]);
    }
  }
  // NAT64 64:ff9b::/96
  if (
    groups[0] === 0x64 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((g) => g === 0)
  ) {
    return embeddedV4(groups[6], groups[7]);
  }
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPrivateIPv4(ip);
  if (family === 6) return isPrivateIPv6(ip);
  return true;
}

function hostnameIsBlocked(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (!name) return true;
  if (BLOCKED_HOST_NAMES.has(name)) return true;
  if (name.endsWith(".localhost") || name === "localhost") return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * Validate the URL shape. Does no network I/O.
 */
export function assertSafeUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = raw instanceof URL ? new URL(raw.href) : new URL(raw);
  } catch {
    throw new ProxyError("INVALID_URL", "The address could not be parsed.");
  }

  if (!config.allowedSchemes.has(url.protocol)) {
    throw new ProxyError(
      "SCHEME_NOT_ALLOWED",
      `Scheme "${url.protocol}" is not on the allow list.`,
      { target: url.href },
    );
  }
  if (url.username || url.password) {
    throw new ProxyError("CREDENTIALS_NOT_ALLOWED", "", { target: url.href });
  }
  if (!url.hostname) {
    throw new ProxyError("INVALID_URL", "The address has no host name.", {
      target: url.href,
    });
  }

  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!config.allowedPorts.has(port)) {
    throw new ProxyError(
      "BLOCKED_PORT",
      `Port ${port} is not on the allow list.`,
      { target: url.href },
    );
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(hostname)) {
    if (!config.allowPrivateNetworks && isPrivateAddress(hostname)) {
      throw new ProxyError(
        "BLOCKED_ADDRESS",
        `${url.hostname} is a private or reserved address.`,
        { target: url.href },
      );
    }
  } else if (hostnameIsBlocked(hostname)) {
    throw new ProxyError("BLOCKED_HOST", `${url.hostname} is an internal host name.`, {
      target: url.href,
    });
  }

  return url;
}

/**
 * Resolve the host name and refuse the request if any answer is private.
 * Every answer is checked, so a mixed public/private DNS reply is rejected.
 */
export async function assertPublicHost(url: URL): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) return; // already checked in assertSafeUrl
  if (config.allowPrivateNetworks) return;

  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new ProxyError(
      "DNS_FAILURE",
      `DNS lookup for ${hostname} failed: ${(error as Error).message}`,
      { target: url.href },
    );
  }
  if (!answers.length) {
    throw new ProxyError("DNS_FAILURE", `${hostname} returned no addresses.`, {
      target: url.href,
    });
  }
  for (const answer of answers) {
    if (isPrivateAddress(answer.address)) {
      throw new ProxyError(
        "BLOCKED_ADDRESS",
        `${hostname} resolves to ${answer.address}, which is inside a blocked range.`,
        { target: url.href },
      );
    }
  }
}
