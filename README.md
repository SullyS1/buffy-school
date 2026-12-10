# Buffy School

Buffy School is a browser-style study app. It opens websites inside the app,
keeps cookies on the server, and blocks private network addresses (SSRF). The
UI has tabs, history, dark mode, diagnostics and a mobile layout.

The app uses Web `Request` and `Response` handlers. It has no npm dependencies.
It runs on Node 22.18+ (or Bun) and ships with a Dockerfile.

## Open the app

The code is on GitHub at
[github.com/SullyS1/buffy-school](https://github.com/SullyS1/buffy-school).
GitHub stores the code. It does not run the app: GitHub Pages serves static
files only.

To get a public URL, deploy the code to a host that runs Node or Docker:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/SullyS1/buffy-school)

1. Click the button and sign in with GitHub.
2. Keep the repository that Render shows. You do not make a new repository.
3. Click **Apply**. Render builds the Dockerfile and shows a URL.
4. Open that URL. No key or other setup is needed.

`render.yaml` uses the service name `buffy-school`. Render matches this name
exactly. If your service has another name, change `name:` to match it, or
rename the service in Render.

The app has no password. Anyone with the link can use it. An open proxy can be
abused, and that can get the host rate-limited or suspended.

Render may add a suffix to the service name, so use the exact URL it shows. The
free plan sleeps after idle time; the first request then takes about a minute.
Railway works the same way: build the Dockerfile and use the `PORT` variable
it provides.

### Keep the free service awake

Render free services sleep after 15 idle minutes. The workflow in
`.github/workflows/keep-alive.yml` opens `/api/health` every 10 minutes to keep
one service awake for free. Set the GitHub Actions variable `BUFFY_URL` to your
Render URL first (Settings → Secrets and variables → Actions → Variables). The
free 750 hours cover one service for a full month. This is best effort: GitHub
can delay or pause the schedule after 60 days without repo activity, and Render
can restart a free service at any time. A paid Render plan is the only guarantee
that the service stays on.

## Run locally

```bash
npm start          # Node, app on http://127.0.0.1:8787
npm run start:bun  # Bun
```

Two origins by default: the UI on 8787 and proxied content on 8788.

For one port (needed behind a TLS proxy or a container host):

```bash
PX_SINGLE_ORIGIN=1 PX_HOST=0.0.0.0 PX_APP_PORT=8080 npm start
```

Then open `http://127.0.0.1:8080/`.

## Environment variables

| Name | Default | Meaning |
| --- | --- | --- |
| `PX_APP_PORT` | 8787 | UI port (single-origin mode uses this port for everything) |
| `PX_CONTENT_PORT` | 8788 | Content port in two-origin mode |
| `PX_SINGLE_ORIGIN` | off | Serve UI and content from one origin |
| `PX_USER_AGENT` | `BuffySchool/1.0` | User-Agent sent to sites |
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
- Some sites with bot checks still block the proxy. The app names the check
  and offers a direct link. A proxy cannot pass a human check for you.
- The app follows the network policy of its host. It does not bypass a firewall
  or a managed browser extension.

Only host this app where you have permission. Some providers, including
Cloudflare's free plan, forbid proxy services in their terms.
