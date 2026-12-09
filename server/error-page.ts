import type { ProxyErrorCode } from "./errors.ts";
import { ERROR_SPECS } from "./errors.ts";

export interface ErrorPageInput {
  code: ProxyErrorCode;
  status: number;
  title: string;
  detail?: string;
  hint?: string;
  target?: string;
  retryable?: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderErrorPage(input: ErrorPageInput): string {
  const spec = ERROR_SPECS[input.code];
  const title = escapeHtml(input.title || spec.title);
  const description = escapeHtml(spec.description);
  const detail = input.detail ? escapeHtml(input.detail) : "";
  const hint = escapeHtml(input.hint || spec.hint);
  const target = input.target ? escapeHtml(input.target) : "";
  const retryable = input.retryable ?? spec.retryable;

  const message = JSON.stringify({
    code: input.code,
    status: input.status,
    title: input.title || spec.title,
    detail: input.detail || "",
    hint: input.hint || spec.hint,
    target: input.target || "",
  }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #080a10;
    --card: #12161f;
    --line: rgba(255,255,255,.09);
    --text: #eef2fa;
    --muted: #98a1b5;
    --danger: #ff7a7a;
    --accent: #79aaff;
  }
  @media (prefers-color-scheme: light) {
    :root { color-scheme: light; --bg:#f4f6fb; --card:#fff; --line:rgba(12,18,34,.1); --text:#111826; --muted:#5b6578; --danger:#d2354b; --accent:#1f6feb; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 28px;
    background: radial-gradient(900px 500px at 20% -10%, rgba(121,170,255,.16), transparent 70%),
                radial-gradient(700px 420px at 95% 10%, rgba(255,122,122,.12), transparent 65%),
                var(--bg);
    color: var(--text);
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  .card {
    width: min(560px, 100%); background: var(--card); border: 1px solid var(--line);
    border-radius: 22px; padding: 30px 30px 24px; box-shadow: 0 30px 80px rgba(0,0,0,.35);
  }
  .badge {
    display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 650;
    letter-spacing: .08em; text-transform: uppercase; color: var(--danger);
    background: rgba(255,122,122,.12); border: 1px solid rgba(255,122,122,.28);
    padding: 6px 10px; border-radius: 999px;
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  h1 { font-size: 25px; line-height: 1.22; margin: 18px 0 8px; letter-spacing: -0.02em; }
  p { margin: 0; color: var(--muted); font-size: 14.5px; line-height: 1.6; }
  .hint {
    margin-top: 18px; padding: 14px 16px; border-radius: 14px; font-size: 13.5px; line-height: 1.55;
    background: rgba(121,170,255,.08); border: 1px solid rgba(121,170,255,.18); color: var(--text);
  }
  .hint strong { display: block; font-size: 11px; letter-spacing: .09em; text-transform: uppercase; color: var(--accent); margin-bottom: 6px; }
  .target { margin-top: 16px; font-size: 12.5px; color: var(--muted); word-break: break-all; font-family: ui-monospace, Consolas, monospace; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 24px; }
  button, .actions a {
    font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; border-radius: 11px;
    padding: 10px 16px; border: 1px solid var(--line); background: transparent; color: var(--text);
    text-decoration: none; display: inline-block;
    transition: transform .12s ease, background .12s ease;
  }
  button:hover, .actions a:hover { background: rgba(127,127,127,.12); }
  button:active, .actions a:active { transform: translateY(1px); }
  button.primary, .actions a.primary { background: var(--accent); border-color: transparent; color: #06101f; }
  footer { margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--line); display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--muted); }
  code { font-family: ui-monospace, Consolas, monospace; }
  @media (max-width: 520px) { .card { padding: 22px 20px 18px; border-radius: 18px; } h1 { font-size: 21px; } }
</style>
</head>
<body>
  <main class="card" role="alert">
    <span class="badge"><span class="dot"></span>${escapeHtml(input.code.replace(/_/g, " "))}</span>
    <h1>${title}</h1>
    <p>${description}</p>
    ${detail ? `<p class="target">${detail}</p>` : ""}
    ${target ? `<p class="target">${target}</p>` : ""}
    <div class="hint"><strong>What you can do</strong>${hint}</div>
    <div class="actions">
      ${target ? `<a class="primary" href="${target}" target="_blank" rel="noopener noreferrer">Open in your browser</a>` : ""}
      ${retryable ? `<button${target ? "" : " class=\"primary\""} data-action="retry">Try again</button>` : ""}
      <button data-action="back">Go back</button>
      <button data-action="diagnostics">Open diagnostics</button>
      <button data-action="home">New tab</button>
    </div>
    <footer><span>Buffy School</span><span>HTTP ${input.status}</span></footer>
  </main>
<script>
(function () {
  var info = ${message};
  function post(payload) {
    try { payload.source = "bfpx"; window.parent.postMessage(payload, "*"); } catch (e) {}
  }
  post({ type: "error", error: info });
  document.addEventListener("click", function (event) {
    var node = event.target;
    while (node && node !== document && !(node.getAttribute && node.getAttribute("data-action"))) node = node.parentNode;
    if (!node || node === document) return;
    var action = node.getAttribute("data-action");
    if (action === "retry") location.reload();
    else if (action === "back") history.back();
    else if (action === "diagnostics") post({ type: "open-diagnostics" });
    else if (action === "home") post({ type: "home" });
  });
})();
</script>
</body>
</html>`;
}
