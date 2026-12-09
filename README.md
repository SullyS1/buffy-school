# Buffy School

A browser-style web proxy. It loads HTTP and HTTPS sites inside the app, keeps
cookies on the server, and blocks private network addresses (SSRF). The UI has
tabs, history, dark mode, diagnostics and a mobile layout.

The app uses Web `Request` and `Response` handlers. It has no npm dependencies.
It runs on Node 22.18+ (or Bun) and ships with a Dockerfile.

## Run locally

```bash
npm start          # Node, app on http://127.0.0.1:8787
npm run start:bun  # Bun
```

Two origins by default: the UI on 8787 and proxied content on 8788.

For one port (needed behind a TLS proxy or a container host):

```bash
PX_SINGLE_ORIGIN=1 PX_HOST=0.0.0.0 PX_APP_PORT=8080 PX_ACCESS_KEY=choose-a-key npm start
```

Then open `http://127.0.0.1:8080/?key=choose-a-key`.

## Put the code on GitHub

Create the empty repository on GitHub first. Do not add a README or a
`.gitignore` there.

```bash
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

## Deploy with Render (free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/SullyS1/buffy-school)

This button opens Render with this repo. Sign in with GitHub, set
`PX_ACCESS_KEY`, and click Apply. Render builds the Dockerfile and gives you
`https://<service>.onrender.com/?key=<your key>`. Render may add a suffix to
the service name, so use the exact URL it shows.

Use a long key with letters, digits and `-` or `_`. Then open
`https://<service>.onrender.com/?key=<your key>` once. The proxy sets a cookie
and the address bar shows the plain service URL.

GitHub stores the code. It does not run Node servers, and GitHub Pages serves
static files only, so it cannot run this app. Render is a separate free host.

Manual steps, if you do not use the button:

1. Push this repo to GitHub.
2. In Render, choose **New > Blueprint** and pick the repo.
3. Render reads `render.yaml`. Set `PX_ACCESS_KEY` to a secret value.
4. Open `https://<service>.onrender.com/?key=<your key>`.

The free plan sleeps after idle time. The first request then takes about a
minute. Railway and Fly work the same way: build the Dockerfile, set
`PX_ACCESS_KEY`, and use the `PORT` variable they provide.

## Environment variables

| Name | Default | Meaning |
| --- | --- | --- |
| `PX_APP_PORT` | 8787 | UI port (single-origin mode uses this port for everything) |
| `PX_CONTENT_PORT` | 8788 | Content port in two-origin mode |
| `PX_SINGLE_ORIGIN` | off | Serve UI and content from one origin |
| `PX_ACCESS_KEY` | empty | Require this key before any page loads |
| `PX_ALLOW_PRIVATE` | off | Allow private network targets (do not enable in public) |
| `PX_TIMEOUT_MS` | 20000 | Upstream fetch timeout |
| `PX_MAX_DOCUMENT_BYTES` | 4 MiB | Largest HTML/CSS document to rewrite |
| `PORT` | 8080 | Port the container listens on (hosts such as Render set it) |

## Test

```bash
bun test
```

## Limits

- Pages that need WebSockets, service workers or WebRTC do not work.
- Sites with bot checks (Cloudflare, reCAPTCHA, hCaptcha, Amazon WAF) stop the
  proxy. The app names the check and offers a direct link. A proxy cannot pass
  a human check for you.
- Some sites block proxy traffic or show a bot check.
- The app follows the network policy of its host. It does not bypass a firewall
  or a managed browser extension.

Only host this app where you have permission. Some providers, including
Cloudflare's free plan, forbid proxy services in their terms.
