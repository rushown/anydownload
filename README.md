# anydownload

**Paste a link. Get the file.**

A self-hosted web app for downloading videos from YouTube, TikTok, Instagram, X, Facebook, Reddit, Vimeo, SoundCloud and [1,000+ other sites](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md). Downloads come out as **MP4** in any available resolution, or as **MP3, M4A, OPUS, FLAC or WAV**. You can **cut a clip** before downloading.

Merging, cutting and converting all happen **in the visitor's browser** with ffmpeg.wasm. The server is a thin relay: it reads the page with yt-dlp, then passes the media bytes through. It never converts or stores anything, so it runs fine on a free hosting plan.

```bash
./run.sh
```

That one command sets everything up and opens **http://localhost:8787**. Details are under [Quick start](#quick-start).

---

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [The run.sh script](#the-runsh-script)
- [Other ways to run it](#other-ways-to-run-it)
- [Deploying](#deploying)
- [Configuration](#configuration)
- [Cookies (YouTube "not a bot", Instagram logins)](#cookies)
- [Security](#security)
- [Maintenance](#maintenance)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [API](#api)
- [Project layout](#project-layout)
- [Legal](#legal)

---

## Features

| | |
|---|---|
| **Video** | Every resolution the site offers (4K, 2K, 1080p, 720p, and so on), with fps and estimated size. Separate video and audio streams are merged into a standard MP4. |
| **Audio** | MP3 (320/192/128 kbps), M4A (the original AAC, not re-encoded), OPUS, FLAC, WAV. Each comes with title and artist tags. |
| **Clip cutting** | Drag the handles or type times (`1:23`, `0:05.5`). On YouTube, a preview player adds *start here*, *end here* and *play clip* buttons. **Fast** mode (the default) cuts instantly at the nearest keyframe. **Exact frames** mode re-encodes for frame-accurate cuts. |
| **Light on the server** | Files that need no processing (a single MP4, original M4A) go straight to the browser's download manager. The ffmpeg engine (about 10 MB compressed) loads only when it's needed and is cached afterwards. |
| **Production-hardened** | Encrypted, expiring stream links. Private-network blocking on every connection (SSRF). A cap on concurrent yt-dlp runs. Per-IP rate limits, a CORS allow-list, a health check, graceful shutdown and a non-root container. |

## How it works

```
 Browser (React)                              Server (Node)                       Video site
 ───────────────                              ─────────────                       ──────────
 paste link ───────── POST /api/info ───────▶ yt-dlp reads the page  ───────────▶ youtube.com …
            ◀──────── title, resolutions, ─── encrypts stream links
                      stream tokens
 pick 1080p ───────── GET /api/stream/… ────▶ relays bytes in 8 MB  ◀──────────── googlevideo.com …
            ◀──────── video + audio bytes ─── ranges (nothing on disk)
 ffmpeg.wasm merges / cuts / converts  ──▶  file saved to Downloads
```

1. The browser sends the link to `/api/info`. The server runs `yt-dlp -J` and picks the best format for each resolution. It returns the options, each carrying an **encrypted token** that holds the media URL and the headers needed to fetch it.
2. When you pick an option, the browser asks `/api/stream/<token>`. The server decrypts the token and fetches the media in 8 MB ranges, which avoids YouTube's throttling of long single requests. It streams the bytes back as they arrive.
3. If merging, cutting or converting is needed, ffmpeg.wasm does it in a Web Worker in the browser, and the result is saved as a file.

---

## Quick start

**Linux, macOS, WSL:**

```bash
git clone <your-repo-url> anydownload
cd anydownload
./run.sh
```

**Needs:** `bash`, `curl` and `tar`, which nearly every system already has. You don't need to install anything else first:

- **Node.js 20+** comes from your system if it's there. Otherwise `run.sh` downloads Node 22 into `.local/node` and checks its SHA-256.
- **yt-dlp** also comes from your system if it's there. Otherwise the official standalone binary is downloaded into `.local/`.
- npm packages install on the first run, and the web app rebuilds whenever its source changes.

Nothing is installed system-wide. The first run takes a minute or two; after that it starts in seconds. Press **Ctrl+C** to stop.

**Windows (without WSL):** install [Node.js 20+](https://nodejs.org) and Python 3.8+, then run `py run.py`. It's the same runner written in Python.

## The run.sh script

```bash
./run.sh [options]
```

| Option | What it does |
|---|---|
| *(none)* | Set up if needed, build, start on port 8787 and open the browser |
| `--port 9000` | Use another port. If the port is busy, the next free one is picked automatically. |
| `--dev` | Development mode. The web app has hot reload at http://localhost:5173 and the server restarts when its files change. |
| `--lan` | Let phones and laptops on your Wi-Fi open it. The LAN address is printed. |
| `--rebuild` | Force a fresh build of the web app |
| `--no-browser` | Don't open a browser tab |
| `--setup` | Only install and build. Useful in CI or before going offline. |
| `--docker` | Build the Docker image and run that instead (needs Docker) |
| `--help` | Show the options |

What the script does, in order:

1. Checks Node.js and yt-dlp, and downloads them into `.local/` if they're missing.
2. Updates yt-dlp **at most once a day**, because sites change often.
3. Runs `npm ci` in `server/` and `client/`, but only when the lockfiles changed.
4. Builds the web app when its source is newer than the last build.
5. Creates a signing secret in `.local/secret` (kept between runs, so links survive restarts).
6. Uses `cookies.txt` if there's one next to the script (see [Cookies](#cookies)).
7. Starts the server, waits for `/api/health`, and opens the browser.

Environment variables you set yourself are respected, for example `SECRET=… HOST=0.0.0.0 ./run.sh`. To reset everything, delete `.local/`, `server/node_modules` and `client/node_modules`.

## Other ways to run it

### Manually (two terminals, hot reload)

Needs Node.js 20+ and yt-dlp (`pip install -U yt-dlp`, `brew install yt-dlp` or `winget install yt-dlp`).

```bash
cd server && npm install && npm run dev        # API on http://localhost:8787
cd client && npm install && npm run dev        # app on http://localhost:5173 (proxies /api to :8787)
```

### Production-like, one process

```bash
cd client && npm ci && npm run build
cd ../server && npm ci --omit=dev
STATIC_DIR=../client/dist SECRET=$(openssl rand -hex 32) TRUST_PROXY=0 npm start
```

### Docker

```bash
SECRET=$(openssl rand -hex 32) docker compose up --build     # http://localhost:8787
```

Or `./run.sh --docker`, which builds and runs the image with a saved secret. The image bundles the built web app, the server and yt-dlp. It runs as an unprivileged user and updates yt-dlp on every start.

---

## Deploying

The server needs a host that allows **long-running HTTP responses**: Render, Railway, Fly.io, Koyeb, or any VPS or container host. Serverless functions (Vercel, Netlify Functions, Cloudflare Workers) **won't work for the server**, because their response size and time limits are too small for streaming media.

### Option A: everything on Render (simplest)

1. Push the repo to GitHub.
2. On [render.com](https://render.com), choose **New → Blueprint** and pick the repo. `render.yaml` creates a free web service from the `Dockerfile` and generates `SECRET` for you.
3. Open the `https://anydownload-xxxx.onrender.com` URL once it's live.

### Option B: web app on Vercel or Netlify, server on Render

Pick this if you want the page on a CDN or a custom domain there.

1. Deploy the server as in Option A.
2. **Vercel:** choose **Add New → Project**, set **Root Directory** to `client`, and add `VITE_API_URL=https://anydownload-xxxx.onrender.com`. **Netlify** works the same way: set the base directory to `client`, and `netlify.toml` is already included.
3. On Render, set `CLIENT_ORIGIN=https://your-app.vercel.app` so only your site can use the server.

### Option C: your own VPS

```bash
docker build -t anydownload .
docker run -d --name anydownload --restart unless-stopped -p 127.0.0.1:8787:10000 \
  -e SECRET=$(openssl rand -hex 32) -e TRUST_PROXY=1 anydownload
```

Put a reverse proxy (Caddy or nginx) in front for HTTPS, and keep `TRUST_PROXY=1`. If the port is exposed directly with no proxy, use `TRUST_PROXY=0`. If you use nginx, turn off buffering for `/api/stream/` (`proxy_buffering off;`) so downloads start right away.

### Production checklist

- [ ] `SECRET` is set to a long random value (`openssl rand -hex 32`). Without it, links break on every restart.
- [ ] `CLIENT_ORIGIN` lists only your site's origin(s) when the app is hosted separately.
- [ ] `TRUST_PROXY` matches your setup: `1` behind Render/Railway/Fly/a reverse proxy, `0` when exposed directly.
- [ ] `MAX_PROBES` fits your RAM, at about 100 MB per concurrent yt-dlp run (Render free tier: `2`).
- [ ] The health check points at `/api/health`.
- [ ] Cookies are set if you need YouTube or Instagram (see below). Use a **spare account**.
- [ ] You've reviewed the [Legal](#legal) section and added terms of use or a contact for a public instance.

### Free-tier notes

- Render's free services **sleep when idle**. The first request after a quiet period can take up to about a minute while the service wakes, and the app says "Server unreachable … try again" if a request lands during wake-up.
- Every download passes through the server, so **bandwidth** is the limit that matters on free plans.
- YouTube often blocks data-centre IPs, so expect to need [cookies](#cookies).

---

## Configuration

### Server (environment variables, see `server/.env.example`)

| Variable | Default | What it does |
|---|---|---|
| `SECRET` | random per start | Key for encrypting stream links. **Set it in production.** |
| `CLIENT_ORIGIN` | `*` | Allowed web app origins, comma-separated |
| `PORT` | `8787` (`10000` in Docker) | HTTP port |
| `HOST` | `0.0.0.0` | Listen address. `127.0.0.1` means this computer only. |
| `TRUST_PROXY` | `1` | Number of reverse proxies in front. `0` when exposed directly, otherwise clients can fake their IP and get around rate limits. |
| `YTDLP_PATH` | `yt-dlp` | Path to the yt-dlp binary |
| `YTDLP_ARGS` | `--js-runtimes node` | Extra yt-dlp flags. YouTube needs a JavaScript runtime, and Node is already present. Add `--proxy …` here. |
| `COOKIES_FILE` / `COOKIES_B64` | – | Cookies as a file path, or as base64 of `cookies.txt` (see [Cookies](#cookies)) |
| `MAX_DURATION` | `10800` | Longest video allowed, in seconds |
| `MAX_PROBES` | `3` | yt-dlp processes allowed at once. Extra requests wait in a queue. |
| `PROBE_TIMEOUT` | `60` | Seconds before a yt-dlp run is stopped |
| `INFO_PER_MINUTE` | `20` | Link lookups per IP per minute |
| `STREAMS_PER_MINUTE` | `60` | Stream requests per IP per minute |
| `STATIC_DIR` | – | Serve the built web app from this folder |
| `ALLOW_PRIVATE` | – | `1` allows localhost and LAN links. **Development only.** |

### Web app (build-time, see `client/.env.example`)

| Variable | What it does |
|---|---|
| `VITE_API_URL` | The server URL when the app is hosted separately. Leave it empty when both are on the same site. |
| `VITE_FFMPEG_BASE` | Load the ffmpeg core from a CDN instead, for example `https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm/`. Needed on hosts with a 25 MB per-file limit, such as Cloudflare Pages. |

## Cookies

If you see **"The site is blocking this server"** (YouTube's *confirm you're not a bot*) or **"This post needs a login"** (Instagram, private or age-restricted posts):

1. Sign in to the site in a browser, ideally with a **spare account**, then export its cookies as `cookies.txt` (Netscape format) with an extension such as *Get cookies.txt LOCALLY*.
2. Choose where to put them:
   - **Local:** drop `cookies.txt` next to `run.sh`. It's picked up automatically and is git-ignored.
   - **Hosted:** run `base64 -w0 cookies.txt` (on macOS, `base64 -i cookies.txt`). Paste the output into the `COOKIES_B64` env var and redeploy.

Cookies expire, so repeat this when the errors come back. For heavy YouTube traffic you'll eventually need a residential proxy: `YTDLP_ARGS="--js-runtimes node --proxy http://user:pass@host:port"`.

The cookies never reach visitors. Stream tokens are encrypted, and each yt-dlp run works on its own private copy of the cookie file.

## Security

- **No open proxy.** The relay only fetches URLs the server resolved itself. They sit inside AES-256-GCM-encrypted tokens that expire after 6 hours, so visitors can't read or forge them.
- **SSRF protection.** Links to localhost, private, link-local, CGNAT and other reserved ranges (IPv4 and IPv6) are refused. The check runs again at connection time for every media request, every redirect hop, and every hostname that resolves to a private IP.
- **Resource limits.** Per-IP rate limits, a cap on concurrent yt-dlp processes with a bounded queue, a per-run timeout, an output size cap, and upstream connect, header and body timeouts.
- **Hardening headers.** `nosniff`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy`. JSON error responses never include stack traces.
- **Container.** Runs as the unprivileged `node` user.

## Maintenance

Sites change their internals often, and **an outdated yt-dlp is the cause of almost every "it stopped working" report.**

- **Docker / Render:** yt-dlp updates on every start, so **restarting or redeploying fixes it.**
- **run.sh / run.py:** updates once a day. To force an update now, delete `.local/ytdlp-updated` and run again.
- **Elsewhere:** `yt-dlp -U` or `pip install -U yt-dlp`.

`GET /api/health` reports the yt-dlp version in use.

## Limits

- **Memory:** in-browser processing holds the file in memory. Jobs over about 1.6 GB (about 700 MB on low-memory phones) are refused with a suggestion to pick a lower resolution. Direct downloads (no cut, already a single file) have no limit.
- **Speed:** merging and fast cuts take seconds. *Exact frames* cuts and audio encoding depend on the device, and a phone is slower than a laptop.
- **Formats:** sources offered only as HLS/DASH playlists show "can't be downloaded in the browser yet". Live streams aren't supported.
- **Cutting** downloads the full source first, then cuts it in the browser.

## Troubleshooting

| Message / symptom | Fix |
|---|---|
| *Server unreachable* | A free server is waking up: wait about 30 s and retry. For split deploys, check `VITE_API_URL` and `CLIENT_ORIGIN`. |
| *The site is blocking this server* | Add [cookies](#cookies), or use a proxy. |
| *This post needs a login* | The post is private or age-restricted. Add cookies from an account that can see it. |
| *Couldn't read that link* | Update yt-dlp (see [Maintenance](#maintenance)). Check that the link opens in a normal browser. |
| *The server is busy* | All yt-dlp slots are in use. Retry, or raise `MAX_PROBES` if you have the RAM. |
| *Too big to process in the browser* | Pick a lower resolution or a shorter clip. |
| *Link expired* | Paste the link again (stream links last about 6 hours). |
| *yt-dlp not found* | Install it, or set `YTDLP_PATH`. `run.sh` handles this automatically. |
| `run.sh`: *Port … is busy* | Use another port: `./run.sh --port 9000`. |
| `run.sh`: build failed | See `.local/build.log`. Try `./run.sh --rebuild`, or delete `client/node_modules`. |
| Downloads stall behind nginx | Add `proxy_buffering off;` for `/api/stream/`. |

## API

| Method | Path | Body / params | Returns |
|---|---|---|---|
| `GET` | `/api/health` | – | `{ ok: true, ytdlp: "<version>" }` |
| `POST` | `/api/info` | `{ "url": "…" }` | `id`, `title`, `uploader`, `duration`, `platform`, `thumb`, `video[]` (label, res, fps, size, stream tokens), `audio` |
| `GET` | `/api/stream/:token` | `?dl=name.mp4` (optional, forces a download). Supports `Range`. | media bytes |
| `GET` | `/api/thumb/:token` | – | thumbnail image |

Errors are JSON, `{ "error": "message" }`, with a fitting status code: 400, 404, 410 (expired), 429 (rate limit), 502, 503 (busy) or 504.

## Project layout

```
anydownload/
├── run.sh                  one-command setup & run (Linux/macOS/WSL)
├── run.py                  same, in Python (works on Windows)
├── Dockerfile              one image: web app + server + yt-dlp
├── docker-compose.yml      run the image locally
├── render.yaml             one-click Render deploy
├── client/                 React + Vite web app
│   ├── src/App.jsx         page, rows, job states
│   ├── src/components/     Cutter (clip editor + YouTube player), icons
│   ├── src/lib/api.js      server calls, streaming download with progress
│   ├── src/lib/engine.js   ffmpeg.wasm loader + one-at-a-time job queue
│   ├── src/lib/jobs.js     what to fetch and which ffmpeg command to run
│   └── scripts/copy-ffmpeg.mjs   copies the ffmpeg core into public/ffmpeg (self-hosted, no CDN)
└── server/                 Node + Express relay
    ├── src/index.js        routes, headers, rate limits, CORS, static app, shutdown
    ├── src/config.js       environment variables
    ├── src/ytdlp.js        runs yt-dlp (queue, cache, timeouts), picks formats
    ├── src/relay.js        chunked byte relay with Range and redirect checks
    ├── src/net.js          private-network blocking + upstream connection pool
    └── src/token.js        AES-GCM encrypted stream tokens
```

## Legal

Only download content you own or have permission to save. Many platforms' terms of service prohibit downloading, and copyright law applies to what you do with the files. If you run a public instance, you're responsible for how it's used. Add terms of use and a takedown contact.

Built with [yt-dlp](https://github.com/yt-dlp/yt-dlp), [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), React, Vite and Express.
