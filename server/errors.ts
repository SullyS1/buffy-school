/** Typed proxy failures. Every error maps to a user-facing explanation. */

export type ProxyErrorCode =
  | "INVALID_URL"
  | "SCHEME_NOT_ALLOWED"
  | "CREDENTIALS_NOT_ALLOWED"
  | "BLOCKED_HOST"
  | "BLOCKED_ADDRESS"
  | "BLOCKED_PORT"
  | "DNS_FAILURE"
  | "CONNECTION_REFUSED"
  | "CONNECTION_RESET"
  | "FILTERED"
  | "TIMEOUT"
  | "TLS_ERROR"
  | "PROTOCOL_ERROR"
  | "REDIRECT_LOOP"
  | "TOO_LARGE"
  | "RATE_LIMITED"
  | "BOT_CHECK"
  | "UPSTREAM_FAILURE"
  | "INTERNAL";

export interface ErrorSpec {
  status: number;
  title: string;
  description: string;
  hint: string;
  retryable: boolean;
}

export const ERROR_SPECS: Record<ProxyErrorCode, ErrorSpec> = {
  INVALID_URL: {
    status: 400,
    title: "That address is not valid",
    description: "The proxy could not read the address you entered.",
    hint: "Check the spelling and try a full address, for example https://example.com.",
    retryable: false,
  },
  SCHEME_NOT_ALLOWED: {
    status: 400,
    title: "Only web addresses are supported",
    description: "The proxy loads HTTP and HTTPS pages only.",
    hint: "Use an address that starts with http:// or https://.",
    retryable: false,
  },
  CREDENTIALS_NOT_ALLOWED: {
    status: 400,
    title: "Address contains a login",
    description: "Addresses with a user name or password inside them are blocked.",
    hint: "Open the site and sign in on its own page instead.",
    retryable: false,
  },
  BLOCKED_HOST: {
    status: 403,
    title: "This host is blocked",
    description: "The address points to a local or internal name.",
    hint: "Open the public address of the site instead.",
    retryable: false,
  },
  BLOCKED_ADDRESS: {
    status: 403,
    title: "Private network address blocked",
    description:
      "The address resolves to a loopback, private, link-local or reserved network range. The proxy does not fetch these addresses.",
    hint: "This protects the local network and cloud metadata services from abuse. Use a public site.",
    retryable: false,
  },
  BLOCKED_PORT: {
    status: 403,
    title: "Port not allowed",
    description: "The proxy only connects to common web ports.",
    hint: "Use the normal address of the site without a custom port.",
    retryable: false,
  },
  DNS_FAILURE: {
    status: 502,
    title: "Site name not found",
    description: "The domain name could not be turned into an IP address.",
    hint: "Check the name for typos. A DNS filter or an offline network can also cause this.",
    retryable: true,
  },
  CONNECTION_REFUSED: {
    status: 502,
    title: "Site refused the connection",
    description: "The server answered and refused the request.",
    hint: "The site may be down, or a firewall may allow the name but block the server.",
    retryable: true,
  },
  CONNECTION_RESET: {
    status: 502,
    title: "Connection was closed",
    description: "The connection closed before the site answered.",
    hint: "A network filter, proxy or firewall often does this. The proxy respects that policy and does not bypass it.",
    retryable: true,
  },
  FILTERED: {
    status: 502,
    title: "Blocked by network policy",
    description:
      "A network filter stopped the connection. The response came from the filter, not from the site.",
    hint: "This proxy obeys the network policy of this machine. Ask your network administrator if the site should be allowed.",
    retryable: false,
  },
  TIMEOUT: {
    status: 504,
    title: "Site took too long",
    description: "The site did not answer within the time limit.",
    hint: "Try again. A slow site, a busy network or a filter can cause this.",
    retryable: true,
  },
  TLS_ERROR: {
    status: 502,
    title: "Secure connection failed",
    description: "The HTTPS certificate or handshake did not pass the check.",
    hint: "The site may have an expired certificate. A network filter that inspects HTTPS can also cause this.",
    retryable: false,
  },
  PROTOCOL_ERROR: {
    status: 502,
    title: "Site sent an invalid reply",
    description: "The server answered with data the proxy could not read.",
    hint: "Try the site again. If it keeps failing, the network may be changing the traffic.",
    retryable: true,
  },
  REDIRECT_LOOP: {
    status: 508,
    title: "Too many redirects",
    description: "The site kept sending the browser to another address.",
    hint: "Open the site from its home page. A cookie or login problem can also cause a redirect loop.",
    retryable: false,
  },
  TOO_LARGE: {
    status: 413,
    title: "Page is too large",
    description: "The page or upload is larger than the proxy limit.",
    hint: "Try a smaller page or a file download started from the site itself.",
    retryable: false,
  },
  RATE_LIMITED: {
    status: 429,
    title: "Too many requests",
    description: "This session sent requests faster than the proxy budget allows.",
    hint: "Wait a few seconds, then reload the page.",
    retryable: true,
  },
  BOT_CHECK: {
    status: 403,
    title: "This site checks for bots",
    description:
      "The website asked for a human check (a bot or robot test). This check comes from the website, not from Buffy. Buffy cannot pass it for you.",
    hint: "The check needs a real browser and a person. Open the site in your own browser with the button below.",
    retryable: false,
  },
  UPSTREAM_FAILURE: {
    status: 502,
    title: "Site could not be reached",
    description: "The proxy could not complete the request to the site.",
    hint: "Check that the address is correct, then try again.",
    retryable: true,
  },
  INTERNAL: {
    status: 500,
    title: "Proxy error",
    description: "The proxy hit an unexpected problem.",
    hint: "Reload the page. Check the diagnostics panel for the details.",
    retryable: true,
  },
};

export class ProxyError extends Error {
  readonly code: ProxyErrorCode;
  readonly status: number;
  readonly detail: string;
  readonly hint: string;
  readonly retryable: boolean;
  readonly target?: string;

  constructor(
    code: ProxyErrorCode,
    detail = "",
    patch: Partial<Pick<ErrorSpec, "hint" | "status" | "retryable" | "title">> & {
      target?: string;
    } = {},
  ) {
    const spec = ERROR_SPECS[code];
    super(patch.title ?? spec.title);
    this.name = "ProxyError";
    this.code = code;
    this.status = patch.status ?? spec.status;
    this.detail = detail;
    this.hint = patch.hint ?? spec.hint;
    this.retryable = patch.retryable ?? spec.retryable;
    this.target = patch.target;
  }

  toJSON() {
    return {
      ok: false,
      code: this.code,
      status: this.status,
      title: this.message,
      description: ERROR_SPECS[this.code].description,
      detail: this.detail,
      hint: this.hint,
      retryable: this.retryable,
      target: this.target,
    };
  }
}

export function isProxyError(value: unknown): value is ProxyError {
  return value instanceof ProxyError;
}
