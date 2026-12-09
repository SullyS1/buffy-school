/**
 * Buffy School — browser shell.
 *
 * The parent app owns tabs, history and the address bar. Proxied pages live in
 * iframes on a separate origin and send navigation/state events over
 * postMessage (see server/frame-client.js).
 */

const $ = (id) => document.getElementById(id);

const els = {
  chrome: $("chrome"),
  tabs: $("tabs"),
  viewport: $("viewport"),
  omnibox: $("omnibox"),
  omniboxForm: $("omnibox-form"),
  omniShield: $("omni-shield"),
  omniState: $("omni-state"),
  back: $("back"),
  forward: $("forward"),
  reload: $("reload"),
  home: $("home"),
  newTab: $("new-tab"),
  openExternal: $("open-external"),
  themeBtn: $("theme-btn"),
  menuBtn: $("menu-btn"),
  menu: $("menu"),
  diagnosticsBtn: $("diagnostics-btn"),
  diagCount: $("diag-count"),
  drawer: $("drawer"),
  drawerBody: $("drawer-body"),
  drawerClose: $("drawer-close"),
  diagRefresh: $("diag-refresh"),
  diagDeep: $("diag-deep"),
  diagReset: $("diag-reset"),
  scrim: $("scrim"),
  toast: $("toast"),
  engineDot: $("engine-dot"),
  engineLabel: $("engine-label"),
  statusHost: $("status-host"),
  statusNote: $("status-note"),
  newTabTemplate: $("newtab-template"),
};

const state = {
  tabs: [],
  activeId: null,
  config: null,
  contentOrigin: "",
  errors: [],
  omniDirty: false,
  drawerOpen: false,
  diagnostics: null,
};

const HOST_RE =
  /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::\d{1,5})?(?:[/?#].*)?$/i;

const FALLBACK_SEARCH = "https://html.duckduckgo.com/html/?q=";

/* ------------------------------- helpers -------------------------------- */

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

function hostOf(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value || "";
  }
}

function hueFor(text) {
  let hue = 0;
  const value = String(text || "proxy");
  for (let i = 0; i < value.length; i += 1) hue = (hue * 31 + value.charCodeAt(i)) % 360;
  return hue;
}

function encodeTarget(url) {
  const bytes = new TextEncoder().encode(url);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function proxyUrlFor(url) {
  return state.contentOrigin + "/p/" + encodeTarget(url);
}

function bytes(value) {
  if (!Number.isFinite(value)) return "—";
  if (value < 1024) return value + " B";
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
  return (value / (1024 * 1024)).toFixed(1) + " MB";
}

function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m " + (seconds % 60) + "s";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + (minutes % 60) + "m";
  return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}

function activeTab() {
  return state.tabs.find((tab) => tab.id === state.activeId) || state.tabs[0] || null;
}

function resolveInput(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;

  if (/^https?:\/\//i.test(text)) return text;
  if (HOST_RE.test(text)) return "https://" + text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !HOST_RE.test(text)) return text;

  const template = state.config?.searchTemplate || FALLBACK_SEARCH;
  return template + encodeURIComponent(text);
}

/* --------------------------------- theme -------------------------------- */

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("bfpx-theme", theme);
  } catch {
    /* storage can be blocked */
  }
}

function initTheme() {
  let stored = null;
  try {
    stored = localStorage.getItem("bfpx-theme");
  } catch {
    stored = null;
  }
  if (stored === "light" || stored === "dark") {
    setTheme(stored);
    return;
  }
  const prefersLight = window.matchMedia?.("(prefers-color-scheme: light)")?.matches;
  setTheme(prefersLight ? "light" : "dark");
}

function toggleTheme() {
  setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
}

/* --------------------------------- toast -------------------------------- */

let toastTimer = null;
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  requestAnimationFrame(() => els.toast.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove("show");
    setTimeout(() => {
      els.toast.hidden = true;
    }, 220);
  }, 3200);
}

/* ------------------------------ engine state ----------------------------- */

function setEngine(ok, label) {
  els.engineDot.classList.toggle("is-on", ok);
  els.engineDot.classList.toggle("is-off", !ok);
  els.engineLabel.textContent = label;
}

async function probeEngine() {
  try {
    const started = performance.now();
    const response = await fetch("/api/health", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    const latency = Math.round(performance.now() - started);
    setEngine(true, "Proxy engine " + (data.engine || "") + " · " + latency + " ms");
  } catch {
    setEngine(false, "Proxy engine unreachable");
  }
}

async function probeContentOrigin() {
  const started = performance.now();
  try {
    const response = await fetch(state.contentOrigin + "/__bfpx/health", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const data = await resJson(response);
    const ok = response.ok && data && data.ok === true;
    return {
      ok,
      ms: Math.round(performance.now() - started),
      detail: ok
        ? "HTTP " + response.status
        : "HTTP " + response.status + (data ? " (check failed)" : " (unexpected body)"),
    };
  } catch (error) {
    return {
      ok: false,
      ms: Math.round(performance.now() - started),
      detail: (error && error.message) || String(error),
    };
  }
}

async function resJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/* --------------------------------- tabs --------------------------------- */

function createTab(options = {}) {
  const id = "tab-" + uid();

  const view = document.createElement("section");
  view.className = "tab-view";
  view.dataset.tabId = id;
  view.appendChild(els.newTabTemplate.content.cloneNode(true));

  const iframe = document.createElement("iframe");
  iframe.className = "page-frame";
  iframe.hidden = true;
  iframe.title = "Proxied website";
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock",
  );
  iframe.setAttribute("allow", "clipboard-write; fullscreen; autoplay");
  view.appendChild(iframe);
  els.viewport.appendChild(view);

  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.tabId = id;
  el.setAttribute("role", "tab");
  el.setAttribute("tabindex", "0");
  el.innerHTML =
    '<span class="tab-favicon"></span>' +
    '<span class="tab-title">New Tab</span>' +
    '<button class="tab-close" type="button" aria-label="Close tab">' +
    '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button>';
  els.tabs.appendChild(el);

  const tab = {
    id,
    view,
    iframe,
    el,
    titleEl: el.querySelector(".tab-title"),
    faviconEl: el.querySelector(".tab-favicon"),
    title: "New Tab",
    url: null,
    favicon: null,
    history: [],
    index: -1,
    loading: false,
    error: null,
    watchdog: null,
  };

  el.addEventListener("click", (event) => {
    if (event.target.closest(".tab-close")) {
      event.stopPropagation();
      closeTab(id);
      return;
    }
    activateTab(id);
  });
  el.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
      closeTab(id);
    }
  });
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activateTab(id);
    }
  });

  const heroForm = view.querySelector(".hero-form");
  heroForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = heroForm.querySelector("input");
    const value = input.value;
    input.value = "";
    navigate(tab, value);
  });

  view.addEventListener("click", (event) => {
    const quick = event.target.closest(".quick");
    if (quick) {
      event.preventDefault();
      navigate(tab, quick.dataset.url);
      return;
    }
    const action = event.target.closest("[data-action]");
    if (!action) return;
    const name = action.dataset.action;
    if (name === "retry") {
      hideTabError(tab);
      reloadTab(tab);
    } else if (name === "diagnostics") {
      openDrawer();
    } else if (name === "home") {
      goHome(tab);
    }
  });

  iframe.addEventListener("load", () => {
    if (!tab.loading) return;
    const frameStateNow = frameState(tab);
    if (frameStateNow !== "ok") {
      failFrame(tab, frameStateNow);
      return;
    }
    setTimeout(() => {
      if (tab.loading) stopLoading(tab);
    }, 900);
  });

  state.tabs.push(tab);
  renderTab(tab);
  activateTab(id);

  if (options.url) {
    navigate(tab, options.url);
  } else if (options.focus) {
    const input = view.querySelector(".hero-form input");
    if (input) input.focus();
  }

  return tab;
}

function activateTab(id) {
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab) return;
  state.activeId = id;
  for (const item of state.tabs) {
    const active = item.id === id;
    item.view.classList.toggle("is-active", active);
    item.el.classList.toggle("is-active", active);
    item.el.setAttribute("aria-selected", String(active));
  }
  els.chrome.classList.toggle("is-loading", tab.loading);
  syncToolbar();
  if (tab.loading) els.chrome.classList.add("is-loading");
  else els.chrome.classList.remove("is-loading");
  if (tab.el.scrollIntoView) {
    tab.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function closeTab(id) {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const tab = state.tabs[index];

  if (state.tabs.length === 1) {
    goHome(tab);
    return;
  }

  clearTimeout(tab.watchdog);
  tab.view.remove();
  tab.el.remove();
  state.tabs.splice(index, 1);

  if (state.activeId === id) {
    const next = state.tabs[Math.max(0, index - 1)] || state.tabs[0];
    activateTab(next.id);
  }
}

function renderTab(tab) {
  tab.titleEl.textContent = tab.title || "New Tab";
  tab.el.classList.toggle("has-error", Boolean(tab.error));
  tab.el.classList.toggle("is-loading", tab.loading);
  tab.el.setAttribute("aria-label", tab.title || "New Tab");

  const host = tab.url ? hostOf(tab.url) : "new tab";
  tab.el.style.setProperty(
    "--tile",
    tab.url ? "hsl(" + hueFor(host) + " 72% 62%)" : "rgba(148, 163, 184, 0.32)",
  );

  if (tab.favicon) {
    let img = tab.faviconEl.querySelector("img");
    if (!img) {
      tab.faviconEl.textContent = "";
      img = document.createElement("img");
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove();
        tab.faviconEl.textContent = tabLetter(tab);
        tab.faviconEl.style.background = "";
      });
      tab.faviconEl.appendChild(img);
    }
    if (img.getAttribute("src") !== tab.favicon) img.src = tab.favicon;
    tab.faviconEl.style.background = "transparent";
  } else {
    const img = tab.faviconEl.querySelector("img");
    if (img) img.remove();
    tab.faviconEl.textContent = tabLetter(tab);
    tab.faviconEl.style.background = "";
  }

  if (tab.id === state.activeId) {
    const prefix = tab.title && tab.title !== "New Tab" ? tab.title + " — " : "";
    document.title = prefix + "Buffy School";
  }
}

function tabLetter(tab) {
  if (!tab.url) return "•";
  const host = hostOf(tab.url);
  return (host.charAt(0) || "•").toUpperCase();
}

/* ------------------------------- navigation ----------------------------- */

function navigate(tab, raw, options = {}) {
  const target = resolveInput(raw);
  if (!target) {
    toast("Enter an address or a search term");
    return;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    showTabError(tab, {
      code: "INVALID_URL",
      title: "That address is not valid",
      description: "The proxy could not read the address you entered.",
      detail: target,
      hint: "Check the spelling, then try again.",
    });
    return;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    showTabError(tab, {
      code: "SCHEME_NOT_ALLOWED",
      title: "Only web addresses are supported",
      description: "The proxy loads HTTP and HTTPS pages only.",
      detail: target,
      hint: "Use an address that starts with http:// or https://.",
    });
    return;
  }

  if (!state.config) {
    toast("The proxy is not configured. Open Diagnostics.");
    return;
  }

  if (options.replace && tab.index >= 0) {
    tab.history[tab.index] = target;
  } else {
    tab.history = tab.history.slice(0, tab.index + 1);
    tab.history.push(target);
    tab.index = tab.history.length - 1;
  }

  tab.url = target;
  tab.title = hostOf(target);
  tab.favicon = null;
  tab.error = null;
  hideTabError(tab);
  tab.view.classList.add("has-page");
  tab.iframe.hidden = false;
  tab.iframe.src = proxyUrlFor(target);
  state.omniDirty = false;
  startLoading(tab);
  renderTab(tab);
  syncToolbar();
}

function loadHistory(tab) {
  const target = tab.history[tab.index];
  if (!target) return;
  tab.url = target;
  tab.title = hostOf(target);
  tab.favicon = null;
  tab.error = null;
  hideTabError(tab);
  tab.view.classList.add("has-page");
  tab.iframe.hidden = false;
  tab.iframe.src = proxyUrlFor(target);
  state.omniDirty = false;
  startLoading(tab);
  renderTab(tab);
  syncToolbar();
}

function goBack(tab) {
  if (tab.index <= 0) return;
  tab.index -= 1;
  loadHistory(tab);
}

function goForward(tab) {
  if (tab.index >= tab.history.length - 1) return;
  tab.index += 1;
  loadHistory(tab);
}

function reloadTab(tab) {
  if (!tab.url) {
    toast("This tab has no page to reload");
    return;
  }
  hideTabError(tab);
  tab.error = null;
  tab.iframe.src = proxyUrlFor(tab.url);
  startLoading(tab);
  syncToolbar();
}

function goHome(tab) {
  tab.url = null;
  tab.title = "New Tab";
  tab.favicon = null;
  tab.error = null;
  tab.history = [];
  tab.index = -1;
  tab.iframe.src = "about:blank";
  tab.iframe.hidden = true;
  tab.view.classList.remove("has-page");
  hideTabError(tab);
  stopLoading(tab);
  state.omniDirty = false;
  renderTab(tab);
  syncToolbar();
  const input = tab.view.querySelector(".hero-form input");
  if (input) input.focus();
}

function startLoading(tab) {
  tab.loading = true;
  clearTimeout(tab.watchdog);
  tab.watchdog = setTimeout(() => onFrameTimeout(tab), 26000);
  if (tab.id === state.activeId) els.chrome.classList.add("is-loading");
  renderTab(tab);
}

function stopLoading(tab) {
  tab.loading = false;
  clearTimeout(tab.watchdog);
  if (tab.id === state.activeId) els.chrome.classList.remove("is-loading");
  renderTab(tab);
}

function frameState(tab) {
  // In two-origin mode the frame is cross-origin, so its document is not readable.
  if (state.contentOrigin !== "") return "ok";
  try {
    const doc = tab.iframe.contentDocument;
    if (!doc) return "failed";
    return doc.location.href === "about:blank" ? "failed" : "ok";
  } catch {
    // A browser error page (no network, blocked frame) is cross-origin.
    return "failed";
  }
}

async function failFrame(tab, reason) {
  if (!tab.loading) return;
  const probe = await probeContentOrigin();
  if (!tab.loading) return;
  stopLoading(tab);
  // The access page refuses framing, so a lost cookie looks like a dead frame.
  if (!probe.ok && /^HTTP 401/.test(probe.detail)) {
    showTabError(tab, {
      code: "SESSION_EXPIRED",
      title: "The link needs the access key again",
      description: "The browser lost the access cookie for this proxy.",
      hint: "Open the access link from the last message again.",
    });
    return;
  }
  if (!probe.ok) {
    showTabError(tab, {
      code: "PROXY_OFFLINE",
      title: "The proxy is offline",
      description: "The page could not reach the proxy engine. The public link may have expired.",
      hint: "Open the link again. If the page still fails, ask for a new link.",
    });
    return;
  }
  showTabError(tab, {
    code: "EMPTY_PAGE",
    title: "This site did not load",
    description: "The proxy engine is online, but the site did not send a page you can see.",
    detail: tab.url || "",
    hint: "Some sites block proxies or need sign-in scripts. Try the site again, or open Diagnostics.",
  });
}

function onFrameTimeout(tab) {
  if (!tab.loading) return;
  stopLoading(tab);
  showTabError(tab, {
    code: "NO_RESPONSE",
    title: "The page did not load",
    description: "The browser did not get a page from the proxy engine.",
    hint:
      "A browser extension, the local firewall or a managed network policy can block local addresses. Open Diagnostics to check the content origin.",
  });
}

function syncToolbar() {
  const tab = activeTab();
  if (!tab) return;

  els.back.disabled = tab.index <= 0;
  els.forward.disabled = tab.index >= tab.history.length - 1;

  if (document.activeElement !== els.omnibox || !state.omniDirty) {
    els.omnibox.value = tab.url || "";
  }

  const isHttps = Boolean(tab.url && tab.url.startsWith("https://"));
  const isHttp = Boolean(tab.url && tab.url.startsWith("http://"));
  els.omniShield.classList.toggle("is-secure", isHttps);
  els.omniShield.classList.toggle("is-open", isHttp);
  els.omniShield.classList.toggle("is-blocked", Boolean(tab.error));
  els.omniState.hidden = !tab.url;

  els.statusHost.textContent = tab.url || "No page loaded";
  els.statusNote.textContent = tab.error
    ? tab.error.code || "Error"
    : isHttps
      ? "Proxied · HTTPS"
      : isHttp
        ? "Proxied · HTTP"
        : "HTTP + HTTPS";
}

/* -------------------------------- errors -------------------------------- */

function showTabError(tab, error) {
  hideTabError(tab);
  tab.error = error;
  tab.loading = false;

  const wrap = document.createElement("div");
  wrap.className = "tab-error";
  wrap.dataset.error = "1";
  wrap.innerHTML =
    '<div class="error-card" role="alert">' +
    '<span class="error-code"><span class="dot"></span>' + esc(error.code || "ERROR") + "</span>" +
    "<h2>" + esc(error.title || "Something went wrong") + "</h2>" +
    "<p>" + esc(error.description || "") + "</p>" +
    (error.detail ? '<p class="error-detail">' + esc(error.detail) + "</p>" : "") +
    (error.hint ? '<p class="error-hint">' + esc(error.hint) + "</p>" : "") +
    '<div class="error-actions">' +
    '<button class="ghost-btn primary" data-action="retry">Try again</button>' +
    '<button class="ghost-btn" data-action="diagnostics">Diagnostics</button>' +
    '<button class="ghost-btn" data-action="home">New tab</button>' +
    "</div></div>";

  tab.view.appendChild(wrap);
  if (tab.id === state.activeId) els.chrome.classList.remove("is-loading");
  renderTab(tab);
  syncToolbar();
}

function hideTabError(tab) {
  const existing = tab.view.querySelector("[data-error]");
  if (existing) existing.remove();
  tab.error = null;
}

function recordError(error, url) {
  state.errors.unshift({
    code: error.code || "ERROR",
    title: error.title || "",
    hint: error.hint || "",
    target: error.target || url || "",
    at: Date.now(),
  });
  state.errors = state.errors.slice(0, 12);
  els.diagCount.hidden = state.errors.length === 0;
  els.diagCount.textContent = String(state.errors.length);
  if (state.drawerOpen) renderDiagnostics(state.diagnostics);
}

/* ------------------------------- messages ------------------------------- */

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object" || data.source !== "bfpx") return;

  const tab = state.tabs.find((item) => item.iframe.contentWindow === event.source);
  if (!tab) return;

  if (data.type === "state") {
    if (typeof data.url === "string" && /^https?:/i.test(data.url)) {
      tab.url = data.url;
      if (tab.index >= 0 && tab.history[tab.index] !== data.url) {
        tab.history[tab.index] = data.url;
      }
    }
    if (typeof data.title === "string" && data.title.trim()) tab.title = data.title.trim();
    tab.favicon = typeof data.icon === "string" && data.icon ? data.icon : null;
    tab.error = null;
    hideTabError(tab);
    stopLoading(tab);
    renderTab(tab);
    if (tab.id === state.activeId) syncToolbar();
    return;
  }

  if (data.type === "navigate" && typeof data.url === "string" && /^https?:/i.test(data.url)) {
    if (data.newTab) {
      const fresh = createTab();
      navigate(fresh, data.url);
    } else {
      navigate(tab, data.url);
    }
    return;
  }

  if (data.type === "error") {
    const error = data.error || {};
    tab.title = error.title || "Problem loading page";
    tab.error = { code: error.code, title: error.title };
    clearTimeout(tab.watchdog);
    tab.loading = false;
    if (tab.id === state.activeId) els.chrome.classList.remove("is-loading");
    recordError(error, tab.url);
    renderTab(tab);
    if (tab.id === state.activeId) syncToolbar();
    return;
  }

  if (data.type === "open-diagnostics") {
    openDrawer();
    return;
  }

  if (data.type === "home") {
    goHome(tab);
  }
});

/* -------------------------------- drawer -------------------------------- */

function openDrawer() {
  if (!els.drawer.hidden) return;
  state.drawerOpen = true;
  els.drawer.hidden = false;
  els.scrim.hidden = false;
  requestAnimationFrame(() => {
    els.drawer.classList.add("open");
    els.scrim.classList.add("show");
    els.drawer.setAttribute("aria-hidden", "false");
  });
  runDiagnostics(false);
}

function closeDrawer() {
  if (els.drawer.hidden) return;
  state.drawerOpen = false;
  els.drawer.classList.remove("open");
  els.scrim.classList.remove("show");
  els.drawer.setAttribute("aria-hidden", "true");
  setTimeout(() => {
    if (!state.drawerOpen) {
      els.drawer.hidden = true;
      els.scrim.hidden = true;
    }
  }, 240);
}

async function runDiagnostics(deep) {
  els.drawerBody.innerHTML = '<div class="skeleton">Running checks…</div>';
  const started = performance.now();
  const [data, content] = await Promise.all([
    fetch("/api/diagnostics" + (deep ? "?connectivity=1" : ""), { cache: "no-store" })
      .then((response) => response.json())
      .catch((error) => ({ ok: false, error: (error && error.message) || String(error) })),
    probeContentOrigin(),
  ]);
  data._clientMs = Math.round(performance.now() - started);
  data._content = content;
  state.diagnostics = data;
  renderDiagnostics(data);
}

function kvRows(rows) {
  return (
    '<div class="kv">' +
    rows
      .map(
        ([key, value]) =>
          '<div class="kv-row"><span>' + esc(key) + "</span><b>" + esc(value) + "</b></div>",
      )
      .join("") +
    "</div>"
  );
}

function checkRow(label, detail, ok, meta) {
  const status = ok === null ? "" : ok ? " ok" : " bad";
  return (
    '<div class="check' + status + '">' +
    '<span class="check-dot"></span>' +
    '<span class="check-meta"><b>' + esc(label) + "</b>" +
    (detail ? "<small>" + esc(detail) + "</small>" : "") +
    "</span>" +
    (meta ? '<span class="check-ms">' + esc(meta) + "</span>" : "") +
    "</div>"
  );
}

function clientChecks() {
  const storage = (() => {
    try {
      localStorage.setItem("__bfpx", "1");
      localStorage.removeItem("__bfpx");
      return true;
    } catch {
      return false;
    }
  })();

  const blur =
    typeof CSS !== "undefined" && CSS.supports
      ? CSS.supports("backdrop-filter", "blur(2px)") ||
        CSS.supports("-webkit-backdrop-filter", "blur(2px)")
      : false;

  return [
    ["Iframe sandboxing", "Needed to render proxied pages safely", "sandbox" in document.createElement("iframe")],
    ["postMessage bridge", "Keeps the address bar, tabs and page state together", typeof window.postMessage === "function"],
    ["Fetch and AbortController", "Used by the page bridge and the diagnostics", typeof fetch === "function" && typeof AbortController === "function"],
    ["MutationObserver", "Rewrites links that page scripts add later", typeof MutationObserver === "function"],
    ["Local storage", "Stores the theme choice", storage],
    ["Blur effects", "Cosmetic only; the UI works without it", blur],
  ];
}

function renderDiagnostics(data) {
  if (!data) {
    els.drawerBody.innerHTML = '<div class="skeleton">No data yet.</div>';
    return;
  }

  const content = data._content || { ok: false, detail: "not checked", ms: 0 };
  const serverOk = !data.error && data.ok !== false;
  const allOk = serverOk && content.ok;
  const engine = data.engine || {};
  const runtime = data.runtime || {};
  const policy = data.policy || {};
  const checks = Array.isArray(data.checks) ? data.checks : [];

  const parts = [];

  parts.push(
    '<section class="section"><div class="diag-hero ' + (allOk ? "ok" : "bad") + '">' +
      '<span class="big-dot"></span><div>' +
      "<strong>" + (allOk ? "Proxy is healthy" : "Proxy needs attention") + "</strong>" +
      "<small>" +
      (allOk
        ? "The engine and both origins answered."
        : "One or more checks failed. The details are below.") +
      "</small></div></div></section>",
  );

  if (data.error) {
    parts.push(
      '<section class="section"><div class="error-row"><b>DIAGNOSTICS_FAILED</b><small>' +
        esc(data.error) +
        "</small></div></section>",
    );
  }

  parts.push(
    '<section class="section"><h3 class="section-title">Engine</h3>' +
      kvRows([
        ["Version", data.version || window.__bfpxVersion || "1.0.0"],
        ["Runtime", (runtime.name || "Bun") + " " + (runtime.version || "") + " · " + (runtime.platform || "") + "/" + (runtime.arch || "")],
        ["Uptime", duration(engine.uptimeMs)],
        ["Requests", String(engine.requests ?? 0)],
        ["Documents", String(engine.documents ?? 0)],
        ["Assets", String(engine.assets ?? 0)],
        ["Blocked", String(engine.blocked ?? 0)],
        ["Errors", String(engine.errors ?? 0)],
        ["Sessions", String(engine.sessions ?? data.cookieSessions ?? 0)],
      ]) +
      "</section>",
  );

  const networkRows = [];
  networkRows.push(
    checkRow(
      "Content origin",
      content.ok
        ? "The browser reached the proxy content origin"
        : "The browser could not reach the content origin: " + content.detail,
      content.ok,
      content.ms + " ms",
    ),
  );
  for (const check of checks) {
    networkRows.push(
      checkRow(check.label || check.id, check.detail, Boolean(check.ok), check.ms != null ? check.ms + " ms" : ""),
    );
  }
  parts.push(
    '<section class="section"><h3 class="section-title">Network checks <span>' +
      esc((data.generatedAt || "").replace("T", " ").slice(0, 19)) +
      "</span></h3><div class=\"checks\">" +
      networkRows.join("") +
      "</div></section>",
  );

  parts.push(
    '<section class="section"><h3 class="section-title">Security policy</h3>' +
      kvRows([
        ["Schemes", Array.isArray(policy.schemes) ? policy.schemes.join(", ") : "http, https"],
        ["Ports", Array.isArray(policy.allowedPorts) ? policy.allowedPorts.join(", ") : "80, 443"],
        ["Private networks", policy.blockPrivateNetworks ? "blocked" : "allowed"],
        ["Redirect limit", String(policy.maxRedirects ?? "—")],
        ["Fetch timeout", (policy.fetchTimeoutMs ?? "—") + " ms"],
        ["Max document", bytes(policy.maxDocumentBytes)],
        ["Max upload", bytes(policy.maxUploadBytes)],
        ["Cookies", policy.cookies || "server-side jar"],
        ["Rate budget", policy.rate || "—"],
      ]) +
      '<div class="chips spaced">' +
      (Array.isArray(policy.blockedRanges) ? policy.blockedRanges : [])
        .map((range) => '<span class="chip">' + esc(range) + "</span>")
        .join("") +
      "</div></section>",
  );

  parts.push(
    '<section class="section"><h3 class="section-title">Browser compatibility</h3><div class="checks">' +
      clientChecks()
        .map(([label, detail, ok]) => checkRow(label, detail, ok, ok ? "ok" : "missing"))
        .join("") +
      checkRow(
        "User agent",
        navigator.userAgent,
        null,
        String(navigator.hardwareConcurrency || "") + " cores",
      ) +
      "</div></section>",
  );

  if (Array.isArray(data.limits) && data.limits.length) {
    parts.push(
      '<section class="section"><h3 class="section-title">Known limits</h3><ul class="notes">' +
        data.limits.map((item) => "<li>" + esc(item) + "</li>").join("") +
        "</ul></section>",
    );
  }

  const recent = state.errors.slice(0, 6);
  parts.push(
    '<section class="section"><h3 class="section-title">Recent errors</h3>' +
      (recent.length
        ? '<div class="error-list">' +
          recent
            .map(
              (item) =>
                '<div class="error-row"><b>' +
                esc(item.code) +
                "</b><small>" +
                esc(item.target || item.title || "") +
                (item.hint ? " — " + esc(item.hint) : "") +
                "</small></div>",
            )
            .join("") +
          "</div>"
        : '<div class="empty">No errors in this session.</div>') +
      "</section>",
  );

  els.drawerBody.innerHTML = parts.join("");
}

/* --------------------------------- menu --------------------------------- */

function toggleMenu(open) {
  const next = open === undefined ? els.menu.hidden : open;
  if (!next) {
    els.menu.hidden = true;
    return;
  }
  const rect = els.menuBtn.getBoundingClientRect();
  els.menu.style.top = Math.round(rect.bottom + 6) + "px";
  els.menu.style.right = Math.max(8, Math.round(window.innerWidth - rect.right)) + "px";
  els.menu.hidden = false;
}

function closeMenu() {
  els.menu.hidden = true;
}

function runCommand(command) {
  const tab = activeTab();
  closeMenu();
  switch (command) {
    case "new-tab":
      createTab({ focus: true });
      break;
    case "reload":
      if (tab) reloadTab(tab);
      break;
    case "diagnostics":
      openDrawer();
      break;
    case "theme":
      toggleTheme();
      break;
    case "reset":
      clearSession();
      break;
    case "about":
      toast("Buffy School " + (state.config?.version || "1.0.0") + " · Bun engine · SSRF guarded");
      break;
    default:
      break;
  }
}

async function clearSession() {
  try {
    const response = await fetch(state.contentOrigin + "/__bfpx/session", {
      method: "DELETE",
      credentials: "include",
      mode: "cors",
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    toast("Session cookies cleared");
    const tab = activeTab();
    if (tab && tab.url) reloadTab(tab);
    if (state.drawerOpen) runDiagnostics(false);
  } catch (error) {
    toast("Could not clear cookies: " + ((error && error.message) || error));
  }
}

/* -------------------------------- wiring -------------------------------- */

function paintQuickTiles() {
  for (const tile of document.querySelectorAll("[data-hue]")) {
    tile.style.setProperty("--hue", tile.dataset.hue);
  }
}

function bindChrome() {
  els.newTab.addEventListener("click", () => createTab({ focus: true }));

  els.back.addEventListener("click", () => {
    const tab = activeTab();
    if (tab) goBack(tab);
  });
  els.forward.addEventListener("click", () => {
    const tab = activeTab();
    if (tab) goForward(tab);
  });
  els.reload.addEventListener("click", () => {
    const tab = activeTab();
    if (tab) reloadTab(tab);
  });
  els.home.addEventListener("click", () => {
    const tab = activeTab();
    if (tab) goHome(tab);
  });

  els.omniboxForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const tab = activeTab();
    if (!tab) return;
    const value = els.omnibox.value;
    state.omniDirty = false;
    els.omnibox.blur();
    navigate(tab, value);
  });

  els.omnibox.addEventListener("focus", () => {
    els.omnibox.select();
  });
  els.omnibox.addEventListener("input", () => {
    state.omniDirty = true;
  });
  els.omnibox.addEventListener("blur", () => {
    state.omniDirty = false;
    syncToolbar();
  });
  els.omnibox.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      els.omnibox.value = activeTab()?.url || "";
      els.omniDirty = false;
      els.omnibox.blur();
    }
  });

  els.themeBtn.addEventListener("click", toggleTheme);
  els.diagnosticsBtn.addEventListener("click", openDrawer);
  els.drawerClose.addEventListener("click", closeDrawer);
  els.scrim.addEventListener("click", closeDrawer);
  els.diagRefresh.addEventListener("click", () => runDiagnostics(false));
  els.diagDeep.addEventListener("click", () => runDiagnostics(true));
  els.diagReset.addEventListener("click", clearSession);

  els.openExternal.addEventListener("click", () => {
    const tab = activeTab();
    if (!tab || !tab.url) {
      toast("No page to open");
      return;
    }
    window.open(tab.url, "_blank", "noopener,noreferrer");
  });

  els.menuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleMenu();
  });
  els.menu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-command]");
    if (item) runCommand(item.dataset.command);
  });

  document.addEventListener("click", (event) => {
    if (!els.menu.hidden && !els.menu.contains(event.target) && event.target !== els.menuBtn) {
      closeMenu();
    }
  });

  window.addEventListener("keydown", (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const tab = activeTab();
    const key = event.key.toLowerCase();

    if (mod && key === "l") {
      event.preventDefault();
      els.omnibox.focus();
      els.omnibox.select();
    } else if (mod && key === "t") {
      event.preventDefault();
      createTab({ focus: true });
    } else if (mod && key === "w") {
      event.preventDefault();
      if (tab) closeTab(tab.id);
    } else if (mod && key === "r") {
      event.preventDefault();
      if (tab) reloadTab(tab);
    } else if (event.key === "F5") {
      event.preventDefault();
      if (tab) reloadTab(tab);
    } else if (event.altKey && event.key === "ArrowLeft") {
      event.preventDefault();
      if (tab) goBack(tab);
    } else if (event.altKey && event.key === "ArrowRight") {
      event.preventDefault();
      if (tab) goForward(tab);
    } else if (mod && event.shiftKey && key === "d") {
      event.preventDefault();
      toggleTheme();
    } else if (event.key === "Escape") {
      closeMenu();
      if (state.drawerOpen) closeDrawer();
      else if (document.activeElement === els.omnibox) els.omnibox.blur();
    }
  });

  window.addEventListener("resize", closeMenu);
  window.addEventListener("blur", closeMenu);
}

/* --------------------------------- boot --------------------------------- */

async function boot() {
  initTheme();
  paintQuickTiles();
  bindChrome();
  setEngine(false, "Starting proxy engine");

  try {
    const response = await fetch("/api/config", { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    state.config = await response.json();
    state.contentOrigin = state.config.contentOrigin;
    window.__bfpxVersion = state.config.version;
  } catch (error) {
    setEngine(false, "Proxy configuration unavailable");
    toast("Cannot read the proxy configuration. Open Diagnostics.");
  }

  createTab({ focus: true });
  probeEngine();
  setInterval(probeEngine, 30000);
}

boot();
