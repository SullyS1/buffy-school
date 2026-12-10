# Radar

Radar is a browser-style study app. It opens websites inside the app,
keeps cookies on the server, and blocks private network addresses (SSRF). The
UI has tabs, history, dark mode, diagnostics and a mobile layout.

The app uses Web `Request` and `Response` handlers. It has no npm dependencies.
It runs on Node 22.18+ (or Bun) and ships with a Dockerfile.

## Open the app

The code is on GitHub at
[github.com/SullyS1/buffy-school](https://github.com/SullyS1/buffy-school).
GitHub stores the code. It does not run the app: GitHub Pages serves static
files only. Render runs it.

### Live link

Open **[radar-7es8.onrender.com](https://radar-7es8.onrender.com)**.

This is the permanent link for the Render service in this repo. It stays the
same when Render restarts or redeploys the app. It changes only if the service
is deleted. The free service stops after 15 minutes with no visitors. The
keep-alive workflow below keeps it on.

### Deploy on Render

You need a GitHub account and a Render account. Use the same account for both.
The free plan needs no card.

1. Open [dashboard.render.com](https://dashboard.render.com). Click
   **Get Started** and then **GitHub**.
2. GitHub asks for access. Click **Install & Authorize** (the label can say
   **Authorize Render**). Pick **Only select repositories**, choose
   `buffy-school`, then click **Install**.
3. In the Render Dashboard, click **New +** at the top right (some accounts
   show **+ New**), then **Blueprint**.
4. Find `buffy-school` in the list and click **Connect**. If the repo is not
   there, Render has no access to it. Click **Configure account**, give access
   to `buffy-school`, then reload the page.
5. Keep the Blueprint name that Render shows. Keep the branch **main**. Keep
   the Blueprint Path **render.yaml**.
6. Render lists one web service named `radar`, runtime Docker, plan Free.
   Click **Deploy Blueprint**.
7. Wait until the state at the top of the page shows **Live**. This takes about
   3 to 5 minutes.
8. Click the service name. Copy the URL at the top of the page. It looks like
   `https://radar-abcd.onrender.com`. Open it.

Your Radar link is ready. It stays the same when you push code or when Render
restarts the app. A push to `main` starts a new deploy. If you delete the
service, a new service gets a new URL.

Check the app: open `https://your-url/api/health`. You should see
`{"ok":true,...}`. If the deploy fails or the page does not load, open the
service and click **Logs**. The app must listen on the `PORT` variable that
Render sets. The Dockerfile already does this.

#### Keep the free service awake

A free service stops after 15 minutes with no visitors. The next visitor waits
about one minute. The repo has a free workflow that opens `/api/health` every
10 minutes, so the service stays on.

1. Copy the Render URL from step 8.
2. Open [github.com/SullyS1/buffy-school](https://github.com/SullyS1/buffy-school)
   and click **Settings** → **Secrets and variables** → **Actions**.
3. Click the **Variables** tab, then **New repository variable**.
4. Name: `RADAR_URL`. Value: your Render URL, with `https://` and no slash at
   the end. Click **Add variable**.
5. Click the **Actions** tab, then **Keep Radar awake** on the left, then
   **Run workflow** → **Run workflow**.

A green tick means the ping worked.

The free plan gives 750 hours each month. One service that runs all month uses
about 740. That is close to the limit. If the hours run out, Render stops all
free services until the next month. Render can also restart a free service at
any time. GitHub also turns the schedule off after 60 days with no commit to
the repo, so make a commit before then, or use a paid plan. A paid plan
($7/month, **Starter**) never stops. Use **Change plan** on the service page
if you need that.

The app has no password. Anyone with the link can use it. An open proxy can be
abused, and that can get the host rate-limited or suspended. The free plan has
0.1 CPU and 512 MB RAM, so pages load slower than on your computer.

Railway works the same way: build the Dockerfile and use the `PORT` variable
it provides.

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
| `PX_USER_AGENT` | `Radar/1.0` | User-Agent sent to sites |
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
- The app follows the network policy of its host. It does not bypass a
  firewall, a DNS filter or a managed browser extension. If a firewall on your
  own PC blocks this link or a site, change the firewall rule or ask the person
  who manages it.

Only host this app where you have permission. Some providers, including
Cloudflare's free plan, forbid proxy services in their terms.
