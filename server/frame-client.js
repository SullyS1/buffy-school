/* Buffy Proxy page bridge.
 *
 * Runs inside every proxied page (content origin). It:
 *  - tells the parent app the real upstream URL and page title
 *  - rewrites URLs made by page scripts
 *  - sends link clicks and pushState changes to the parent, so the app owns
 *    the address bar and the tab history
 *  - forwards fetch/XHR through the proxy
 */
(function () {
  "use strict";

  var boot = window.__BFPX__ || {};
  var proxyOrigin = boot.proxyOrigin || location.origin;
  var prefix = proxyOrigin + "/p/";
  var internalPrefix = proxyOrigin + "/__bfpx/";
  var current = boot.url || location.href;
  var lastTitle = null;
  var lastIcon = null;

  function post(payload) {
    try {
      payload.source = "bfpx";
      window.parent.postMessage(payload, "*");
    } catch (error) {
      /* a frame with no parent, or a blocked bridge */
    }
  }

  function unb64(value) {
    try {
      var bin = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    } catch (error) {
      return null;
    }
  }

  function b64(value) {
    try {
      var bytes = new TextEncoder().encode(value);
      var bin = "";
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    } catch (error) {
      return null;
    }
  }

  function decodeProxyUrl(value) {
    if (!value) return null;
    var parsed;
    try {
      parsed = new URL(value, location.href);
    } catch (error) {
      return null;
    }
    if (parsed.pathname.indexOf("/p/") !== 0) return null;
    var after = parsed.pathname.slice(3);
    var slash = after.indexOf("/");
    var encoded = slash === -1 ? after : after.slice(0, slash);
    var tail = slash === -1 ? "" : after.slice(slash);
    var base = encoded ? unb64(encoded) : null;
    if (!base) return null;
    if (!tail || tail === "/") return base + parsed.search + parsed.hash;
    try {
      return new URL(tail + parsed.search + parsed.hash, base).href;
    } catch (error) {
      return base;
    }
  }

  function upstreamBase() {
    return decodeProxyUrl(current) || current;
  }

  function proxify(value) {
    if (!value) return value;
    var text = String(value).trim();
    if (!text) return value;
    if (/^(#|javascript:|mailto:|tel:|sms:|data:|blob:|about:|file:|chrome:|chrome-extension:|moz-extension:|edge:)/i.test(text)) {
      return value;
    }
    if (text.indexOf(prefix) === 0 || text.indexOf(internalPrefix) === 0) {
      return value;
    }
    // Make single-origin proxy paths absolute. Page scripts that resolve a
    // relative URL against their own host then still reach the proxy.
    if (text.indexOf("/p/") === 0 || text.indexOf("/__bfpx/") === 0) {
      return proxyOrigin + text;
    }
    try {
      var absolute = new URL(text, upstreamBase());
      if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return value;
      var encoded = b64(absolute.href);
      return encoded ? prefix + encoded : value;
    } catch (error) {
      return value;
    }
  }

  // Scripts that the page adds after load must also go through the proxy.
  // Without this, relative script URLs hit the proxy origin and return 404.
  try {
    var scriptSrc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src");
    if (scriptSrc && scriptSrc.set) {
      Object.defineProperty(HTMLScriptElement.prototype, "src", {
        configurable: true,
        enumerable: scriptSrc.enumerable,
        get: scriptSrc.get,
        set: function (value) {
          scriptSrc.set.call(this, proxify(value));
        },
      });
    }
  } catch (error) {}

  try {
    var nativeSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (this.tagName === "SCRIPT" && String(name).toLowerCase() === "src") {
        value = proxify(value);
      }
      return nativeSetAttribute.call(this, name, value);
    };
  } catch (error) {}

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch (error) {
      return url;
    }
  }

  function findIcon() {
    try {
      var link =
        document.querySelector('link[rel~="icon"]') ||
        document.querySelector('link[rel="shortcut icon"]') ||
        document.querySelector('link[rel="apple-touch-icon"]');
      if (!link) return null;
      var href = link.getAttribute("href");
      if (!href) return null;
      var absolute = new URL(href, current).href;
      if (absolute.indexOf(internalPrefix) === 0) return null;
      return absolute;
    } catch (error) {
      return null;
    }
  }

  // The frame's real location is authoritative. Page scripts move `current`
  // with pushState calls, and some of them pass a proxy path back.
  function effectiveUrl() {
    var decoded = decodeProxyUrl(location.href);
    if (!decoded) return current;
    try {
      var url = new URL(decoded);
      if (location.hash) url.hash = location.hash;
      return url.href;
    } catch (error) {
      return decoded;
    }
  }

  function announce(extra) {
    current = effectiveUrl();
    var title = (document.title || "").trim() || hostOf(current);
    var icon = findIcon();
    lastTitle = title;
    lastIcon = icon;
    var payload = { type: "state", url: current, title: title, icon: icon, host: hostOf(current) };
    if (extra) {
      for (var key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) payload[key] = extra[key];
      }
    }
    post(payload);
  }

  /* ---------- DOM rewriting for script-built links and forms ---------- */

  var REWRITE_ATTRS = ["href", "src", "action", "formaction", "poster", "data-src", "data-href"];

  function rewriteElement(element) {
    if (!element || element.nodeType !== 1) return;
    var tag = element.tagName ? element.tagName.toUpperCase() : "";
    if (tag === "SCRIPT") {
      var scriptValue = element.getAttribute && element.getAttribute("src");
      if (scriptValue) {
        var mappedScript = proxify(scriptValue);
        if (mappedScript !== scriptValue) {
          try {
            element.setAttribute("src", mappedScript);
          } catch (error) {}
        }
      }
      return;
    }

    for (var i = 0; i < REWRITE_ATTRS.length; i++) {
      var name = REWRITE_ATTRS[i];
      if (!element.getAttribute) continue;
      var value = element.getAttribute(name);
      if (!value) continue;
      var mapped = proxify(value);
      if (mapped !== value) {
        try {
          element.setAttribute(name, mapped);
        } catch (error) {}
      }
    }

    var srcset = element.getAttribute && element.getAttribute("srcset");
    if (srcset) {
      var rewritten = srcset
        .split(",")
        .map(function (candidate) {
          var parts = candidate.trim().split(/\s+/);
          if (parts[0]) parts[0] = proxify(parts[0]);
          return parts.join(" ");
        })
        .join(", ");
      if (rewritten !== srcset) {
        try {
          element.setAttribute("srcset", rewritten);
        } catch (error) {}
      }
    }
  }

  function scan(root) {
    if (!root || typeof root.querySelectorAll !== "function") {
      rewriteElement(root);
      return;
    }
    rewriteElement(root);
    var nodes = root.querySelectorAll(
      "a[href],img[src],link[href],form[action],source[src],video[src],video[poster],audio[src],iframe[src],input[src],object[data],script[src]",
    );
    for (var i = 0; i < nodes.length; i++) rewriteElement(nodes[i]);
  }

  try {
    scan(document);
  } catch (error) {}

  var scanTimer = null;
  var pendingRoots = [];

  function scheduleScan(root) {
    pendingRoots.push(root);
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      var roots = pendingRoots;
      pendingRoots = [];
      for (var i = 0; i < roots.length; i++) {
        try {
          scan(roots[i]);
        } catch (error) {}
      }
    }, 120);
  }

  try {
    var observer = new MutationObserver(function (mutations) {
      var needsFullScan = false;
      for (var i = 0; i < mutations.length; i++) {
        var mutation = mutations[i];
        if (mutation.type === "attributes") {
          rewriteElement(mutation.target);
          continue;
        }
        for (var j = 0; j < mutation.addedNodes.length; j++) {
          var node = mutation.addedNodes[j];
          if (node.nodeType === 1) {
            needsFullScan = true;
            scheduleScan(node);
          }
        }
      }
      if (needsFullScan) scheduleScan(document);
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "src", "action", "srcset"],
    });
  } catch (error) {}

  /* ---------- navigation ---------- */

  document.addEventListener(
    "click",
    function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var element = event.target;
      while (element && element !== document && !(element.tagName && element.tagName.toUpperCase() === "A")) {
        element = element.parentNode;
      }
      if (!element || element === document) return;
      if (!element.getAttribute) return;

      var href = element.getAttribute("href");
      if (!href || /^(#|javascript:|mailto:|tel:|sms:)/i.test(href)) return;
      if (element.hasAttribute("download")) return;

      var upstream = decodeProxyUrl(new URL(href, current).href) || new URL(href, current).href;
      if (!/^https?:/i.test(upstream)) return;

      var target = element.getAttribute("target");
      event.preventDefault();
      if (target && target !== "_self" && target !== "_top") {
        post({ type: "navigate", url: upstream, newTab: true });
      } else {
        post({ type: "navigate", url: upstream });
      }
    },
    true,
  );

  try {
    var nativeOpen = window.open;
    window.open = function (url) {
      if (url) {
        try {
          var absolute = new URL(String(url), current).href;
          if (/^https?:/i.test(absolute)) {
            post({ type: "navigate", url: absolute, newTab: true });
            return null;
          }
        } catch (error) {}
      }
      return nativeOpen.apply(window, arguments);
    };
  } catch (error) {}

  try {
    ["pushState", "replaceState"].forEach(function (name) {
      var original = history[name];
      history[name] = function (state, title, url) {
        var result = original.apply(this, arguments);
        if (url) {
          try {
            var next = new URL(String(url), current).href;
            current = decodeProxyUrl(next) || next;
          } catch (error) {}
          announce();
        }
        return result;
      };
    });
  } catch (error) {}

  window.addEventListener("popstate", function () {
    announce();
  });
  window.addEventListener("hashchange", function () {
    announce();
  });

  /* ---------- network calls made by page scripts ---------- */

  try {
    var nativeFetch = window.fetch;
    if (nativeFetch) {
      window.fetch = function (input, init) {
        try {
          if (typeof input === "string") {
            input = proxify(input);
          } else if (input && typeof input.url === "string") {
            var mapped = proxify(input.url);
            if (mapped !== input.url) input = new Request(mapped, input);
          }
        } catch (error) {}
        return nativeFetch.call(window, input, init);
      };
    }
  } catch (error) {}

  try {
    var nativeXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        arguments[1] = proxify(url);
      } catch (error) {}
      return nativeXhrOpen.apply(this, arguments);
    };
  } catch (error) {}

  try {
    if (navigator.sendBeacon) {
      var nativeBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        try {
          return nativeBeacon(proxify(url), data);
        } catch (error) {
          return nativeBeacon(url, data);
        }
      };
    }
  } catch (error) {}

  /* ---------- title and state sync ---------- */

  var titleTimer = null;
  function watchTitle() {
    if (titleTimer) clearTimeout(titleTimer);
    titleTimer = setTimeout(function () {
      var title = (document.title || "").trim();
      if (title !== lastTitle) announce();
      else {
        var icon = findIcon();
        if (icon !== lastIcon) announce();
      }
    }, 200);
  }

  try {
    var headObserver = new MutationObserver(watchTitle);
    headObserver.observe(document.head || document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  } catch (error) {}

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      announce({ ready: true });
    });
  } else {
    announce({ ready: true });
  }
  try {
    window.addEventListener("load", function () {
      announce({ ready: true });
    });
  } catch (error) {}

  setInterval(function () {
    var title = (document.title || "").trim();
    if (title !== lastTitle) announce();
  }, 1500);
})();
