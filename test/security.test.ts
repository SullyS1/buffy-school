import { describe, expect, test } from "bun:test";
import { isPrivateAddress, assertSafeUrl, BLOCKED_RANGE_SUMMARY } from "../server/ssrf";
import { ProxyError } from "../server/errors";
import { CookieJar, parseCookieHeader } from "../server/cookies";
import { detectChallenge } from "../server/challenge";
import {
  decodeTarget,
  encodeTarget,
  proxyUrlFor,
  relativeProxyTarget,
  rewriteDocument,
  rewriteStylesheet,
  targetFromProxyPath,
  upstreamFromProxyUrl,
} from "../server/rewrite";

describe("private address detection", () => {
  const blocked = [
    "127.0.0.1",
    "127.10.0.4",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2001:db8::1",
  ];

  const publicAddresses = [
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "2a00:1450:4001:80f::200e",
  ];

  for (const address of blocked) {
    test("blocks " + address, () => {
      expect(isPrivateAddress(address)).toBe(true);
    });
  }

  for (const address of publicAddresses) {
    test("allows " + address, () => {
      expect(isPrivateAddress(address)).toBe(false);
    });
  }

  test("range summary is present for diagnostics", () => {
    expect(BLOCKED_RANGE_SUMMARY.length).toBeGreaterThan(3);
  });
});

describe("URL policy", () => {
  test("accepts a public HTTPS URL", () => {
    const url = assertSafeUrl("https://example.com/path?a=1");
    expect(url.hostname).toBe("example.com");
  });

  test("accepts plain HTTP", () => {
    expect(assertSafeUrl("http://example.com/").protocol).toBe("http:");
  });

  test("rejects non-web schemes", () => {
    expect(() => assertSafeUrl("ftp://example.com/file")).toThrow(ProxyError);
    expect(() => assertSafeUrl("javascript:alert(1)")).toThrow(ProxyError);
    expect(() => assertSafeUrl("file:///etc/passwd")).toThrow(ProxyError);
  });

  test("rejects credentials in the URL", () => {
    expect(() => assertSafeUrl("https://user:pass@example.com/")).toThrow(ProxyError);
  });

  test("rejects loopback and metadata addresses", () => {
    expect(() => assertSafeUrl("http://127.0.0.1/")).toThrow(ProxyError);
    expect(() => assertSafeUrl("http://[::1]/")).toThrow(ProxyError);
    expect(() => assertSafeUrl("http://169.254.169.254/latest/meta-data/")).toThrow(ProxyError);
  });

  test("rejects internal host names", () => {
    expect(() => assertSafeUrl("http://localhost:8080/")).toThrow(ProxyError);
    expect(() => assertSafeUrl("http://printer.local/")).toThrow(ProxyError);
    expect(() => assertSafeUrl("http://metadata.google.internal/")).toThrow(ProxyError);
  });

  test("rejects ports outside the allow list", () => {
    expect(() => assertSafeUrl("http://example.com:22/")).toThrow(ProxyError);
    expect(() => assertSafeUrl("http://example.com:6379/")).toThrow(ProxyError);
  });

  test("rejects malformed URLs", () => {
    expect(() => assertSafeUrl("not a url")).toThrow(ProxyError);
    expect(() => assertSafeUrl("https://")).toThrow(ProxyError);
  });
});

describe("bot check detection", () => {
  const target = "https://www.chess.com/";

  test("uses the Cloudflare mitigation header", () => {
    const hit = detectChallenge(403, new Headers({ "cf-mitigated": "challenge" }), "<html></html>", target);
    expect(hit?.vendor).toBe("Cloudflare");
    expect(hit?.detail).toContain("chess.com");
  });

  test("detects a Cloudflare interstitial page", () => {
    const html =
      '<html><head><title>Just a moment...</title></head><body>' +
      '<script>window._cf_chl_opt={};</script></body></html>';
    expect(detectChallenge(403, new Headers(), html, target)?.vendor).toBe("Cloudflare");
  });

  test("detects a Cloudflare block page", () => {
    const html = "<html><head><title>Attention Required! | Cloudflare</title></head><body>blocked</body></html>";
    expect(detectChallenge(403, new Headers(), html, target)?.detail).toContain("blocked the proxy");
  });

  test("detects an Amazon robot check", () => {
    const html = '<html><head><title>Robot Check</title></head><body>Enter the characters</body></html>';
    const hit = detectChallenge(200, new Headers(), html, "https://www.amazon.com/");
    expect(hit?.detail).toContain("amazon.com");
  });

  test("detects Google's unusual traffic page with a 200 status", () => {
    const html =
      '<html><head><title>https://www.google.com/search</title></head><body>' +
      "Our systems have detected unusual traffic from your computer network." +
      '<div class="g-recaptcha"></div></body></html>';
    expect(detectChallenge(200, new Headers(), html, "https://www.google.com/search?q=test")).not.toBeNull();
  });

  test("ignores a normal page titled Security check settings", () => {
    const html = '<html><head><title>Security check settings</title></head><body><p>Change your password.</p></body></html>';
    expect(detectChallenge(200, new Headers(), html, "https://example.com/settings")).toBeNull();
  });

  test("ignores a normal login form with reCAPTCHA", () => {
    const html = '<html><head><title>Sign in</title></head><body><div class="g-recaptcha"></div></body></html>';
    expect(detectChallenge(200, new Headers(), html, "https://example.com/login")).toBeNull();
  });

  test("ignores a plain error page", () => {
    expect(detectChallenge(403, new Headers(), "<html><head><title>Forbidden</title></head></html>", target)).toBeNull();
  });
});

describe("target encoding", () => {
  test("round-trips a URL", () => {
    const target = "https://example.com/a/b?x=1&y=2#frag";
    expect(decodeTarget(encodeTarget(target))).toBe(target);
  });

  test("builds a proxy URL on the content origin", () => {
    const url = proxyUrlFor("https://example.com/", "http://127.0.0.1:8788");
    expect(url.startsWith("http://127.0.0.1:8788/p/")).toBe(true);
    expect(decodeTarget(url.split("/p/")[1].split("/")[0])).toBe("https://example.com/");
  });

  test("rejects garbage", () => {
    expect(() => decodeTarget("%%%")).toThrow(ProxyError);
  });
});

describe("path-preserving proxy URLs", () => {
  const page = "https://www.chess.com/play";

  test("keeps the upstream path after the target", () => {
    const url = proxyUrlFor("https://www.chess.com/dir/app.js?v=1", "");
    expect(url).toBe(`/p/${encodeTarget("https://www.chess.com/dir/app.js?v=1")}/dir/app.js?v=1`);
    expect(targetFromProxyPath("/p/" + encodeTarget(page))).toBe(page);
  });

  test("resolves a relative file that the browser put after the target", () => {
    const pathname = `/p/${encodeTarget(page)}/dir/chunk.js`;
    expect(targetFromProxyPath(pathname, "?v=1&__hop=2")).toBe(
      "https://www.chess.com/dir/chunk.js?v=1",
    );
  });

  test("reads the upstream page back from a referer", () => {
    const referer = `http://127.0.0.1:3000/p/${encodeTarget(page)}`;
    expect(upstreamFromProxyUrl(referer, "")).toBe(page);
  });

  test("sends a plain path to the page that asked for it", () => {
    const referer = `http://127.0.0.1:3000/p/${encodeTarget(page)}`;
    expect(relativeProxyTarget("/r2/app.js", "", referer, "")).toBe(
      "https://www.chess.com/r2/app.js",
    );
  });

  test("sends a broken proxy path to the page directory", () => {
    const referer = `http://127.0.0.1:3000/p/${encodeTarget("https://www.chess.com/dir/page")}`;
    expect(relativeProxyTarget("/p/chunk.js", "", referer, "")).toBe(
      "https://www.chess.com/dir/chunk.js",
    );
    expect(relativeProxyTarget("/p/chunk.js", "", null, "")).toBeNull();
  });
});

describe("cookies", () => {
  test("parses a browser cookie header", () => {
    const parsed = parseCookieHeader("a=1; b=two; bad; c=3");
    expect(parsed).toEqual({ a: "1", b: "two", c: "3" });
  });

  test("stores and replays a host cookie", () => {
    const jar = new CookieJar();
    const url = new URL("https://example.com/login");
    jar.store("s1", ["sid=abc123; Path=/; HttpOnly; SameSite=Lax"], url);
    expect(jar.header("s1", new URL("https://example.com/other"))).toBe("sid=abc123");
    expect(jar.header("s1", new URL("https://other.example.net/"))).toBe("");
  });

  test("respects domain and path scope", () => {
    const jar = new CookieJar();
    jar.store("s1", ["pref=dark; Domain=example.com; Path=/app"], new URL("https://www.example.com/app/page"));
    expect(jar.header("s1", new URL("https://www.example.com/app/x"))).toBe("pref=dark");
    expect(jar.header("s1", new URL("https://www.example.com/other"))).toBe("");
    expect(jar.header("s1", new URL("https://api.example.com/app/x"))).toBe("pref=dark");
    expect(jar.header("s1", new URL("https://not-example.com/app/x"))).toBe("");
  });

  test("does not send secure cookies over HTTP", () => {
    const jar = new CookieJar();
    jar.store("s1", ["token=xyz; Secure; Path=/"], new URL("https://example.com/"));
    expect(jar.header("s1", new URL("https://example.com/"))).toBe("token=xyz");
    expect(jar.header("s1", new URL("http://example.com/"))).toBe("");
  });

  test("removes cookies on expiry", () => {
    const jar = new CookieJar();
    jar.store("s1", ["gone=1; Max-Age=0"], new URL("https://example.com/"));
    expect(jar.header("s1", new URL("https://example.com/"))).toBe("");
  });

  test("merges page cookies without duplicates", () => {
    const jar = new CookieJar();
    jar.store("s1", ["a=server"], new URL("https://example.com/"));
    expect(jar.header("s1", new URL("https://example.com/"), { a: "script", b: "script" })).toBe(
      "a=server; b=script",
    );
  });
});

describe("rewriting", () => {
  test("rewrites links, assets and forms", () => {
    const html = rewriteDocument(
      '<html><head><link rel="stylesheet" href="/style.css"></head><body>' +
        '<a href="https://example.com/page?x=1&amp;y=2">x</a>' +
        '<img src="//cdn.example.com/a.png">' +
        '<form method="post" action="/submit"></form>' +
        "</body></html>",
      "https://example.com/",
      "http://127.0.0.1:8788",
    ).html;

    expect(html).toContain('href="http://127.0.0.1:8788/p/');
    expect(html).toContain('src="http://127.0.0.1:8788/p/');
    expect(html).toContain('action="http://127.0.0.1:8788/p/');
    expect(html).toContain("__bfpx/frame.js");
    expect(html).toContain("window.__BFPX__");
    const anchor = /<a href="http:\/\/127\.0\.0\.1:8788\/p\/([A-Za-z0-9_-]+)(?:\/[^"]*)?"/.exec(html);
    expect(anchor).not.toBeNull();
    expect(decodeTarget(anchor![1])).toBe("https://example.com/page?x=1&y=2");
  });

  test("removes base, CSP meta and integrity", () => {
    const html = rewriteDocument(
      '<html><head><base href="https://other.example/"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">' +
        '</head><body><script src="/app.js" integrity="sha384-abc"></script></body></html>',
      "https://example.com/",
      "http://127.0.0.1:8788",
    ).html;

    expect(html).not.toContain("<base");
    expect(html).not.toContain("Content-Security-Policy");
    expect(html).not.toContain("integrity=");
    expect(html).toContain(proxyUrlFor("https://other.example/app.js", "http://127.0.0.1:8788"));
  });

  test("keeps javascript, mailto and fragment links unchanged", () => {
    const html = rewriteDocument(
      '<a href="javascript:void(0)">a</a><a href="mailto:a@b.c">b</a><a href="#top">c</a>',
      "https://example.com/",
      "http://127.0.0.1:8788",
    ).html;
    expect(html).toContain('href="javascript:void(0)"');
    expect(html).toContain('href="mailto:a@b.c"');
    expect(html).toContain('href="#top"');
  });

  test("rewrites CSS urls and imports", () => {
    const css = rewriteStylesheet(
      "body{background:url('/bg.png')} @import url(https://fonts.example/x.css);",
      "https://example.com/a/b",
      "http://127.0.0.1:8788",
    );
    expect(css).toContain("http://127.0.0.1:8788/p/");
    expect(css.split("http://127.0.0.1:8788/p/").length).toBe(3);
  });
});
