#!/usr/bin/env python3
"""
anydownload — run everything locally with one command.

    python run.py              build if needed, start the server, open the site
    python run.py --dev        development mode (hot reload for the web app)
    python run.py --port 9000  use another port
    python run.py --rebuild    force a fresh build of the web app
    python run.py --no-browser don't open the browser
    python run.py --lan        let phones/laptops on your Wi-Fi open it too

Needs Python 3.8+ and Node.js 20+. Everything else (npm packages, yt-dlp) is set up automatically.
Press Ctrl+C to stop.
"""
import argparse
import os
import platform
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CLIENT = ROOT / "client"
SERVER = ROOT / "server"
LOCAL = ROOT / ".local"          # runner state: yt-dlp binary, secret, timestamps
WIN = os.name == "nt"

# ---------- pretty output ----------
USE_COLOR = sys.stdout.isatty() and (not WIN or os.environ.get("WT_SESSION") or os.environ.get("TERM"))
def c(code, s): return f"\033[{code}m{s}\033[0m" if USE_COLOR else s
def step(msg): print(c("2", "  ·"), msg, flush=True)
def ok(msg): print(c("38;5;191", "  ✓"), msg, flush=True)
def warn(msg): print(c("33", "  !"), msg, flush=True)
def fail(msg, hint=None):
    print(c("31", "  ✗"), msg)
    if hint: print("    " + hint)
    sys.exit(1)


def run(cmd, cwd=None, quiet=False, env=None):
    try:
        r = subprocess.run(cmd, cwd=cwd, env=env, text=True,
                           stdout=subprocess.PIPE if quiet else None,
                           stderr=subprocess.STDOUT if quiet else None)
    except FileNotFoundError:
        fail(f"Command not found: {cmd[0]}")
    if r.returncode != 0:
        if quiet and r.stdout: print(r.stdout[-3000:])
        fail(f"'{' '.join(map(str, cmd))}' failed (exit {r.returncode}).")
    return r


# ---------- checks ----------
def need_node():
    node, npm = shutil.which("node"), shutil.which("npm.cmd" if WIN else "npm") or shutil.which("npm")
    if not node or not npm:
        fail("Node.js is not installed.", "Install Node.js 20 or newer from https://nodejs.org and run this again.")
    v = subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip()
    major = int(v.lstrip("v").split(".")[0] or 0)
    if major < 20:
        fail(f"Node.js {v} is too old.", "Install Node.js 20 or newer from https://nodejs.org")
    ok(f"Node.js {v}")
    return node, npm


def ytdlp_asset():
    sysname, arch = platform.system(), platform.machine().lower()
    if sysname == "Windows": return "yt-dlp.exe"
    if sysname == "Darwin": return "yt-dlp_macos"
    if arch in ("aarch64", "arm64"): return "yt-dlp_linux_aarch64"
    return "yt-dlp_linux"


def need_ytdlp():
    """Use yt-dlp from PATH, or download the official standalone binary into .local/."""
    LOCAL.mkdir(exist_ok=True)
    local_bin = LOCAL / ("yt-dlp.exe" if WIN else "yt-dlp")
    exe = shutil.which("yt-dlp") or (str(local_bin) if local_bin.exists() else None)

    if not exe:
        url = f"https://github.com/yt-dlp/yt-dlp/releases/latest/download/{ytdlp_asset()}"
        step("Downloading yt-dlp (one time)…")
        try:
            with urllib.request.urlopen(url, timeout=120) as r, open(local_bin, "wb") as f:
                shutil.copyfileobj(r, f)
        except Exception as e:  # noqa: BLE001
            fail(f"Couldn't download yt-dlp: {e}", "Install it yourself: pip install -U yt-dlp  (then run this again)")
        local_bin.chmod(local_bin.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        exe = str(local_bin)

    # Sites change often: update yt-dlp at most once a day.
    stamp = LOCAL / "ytdlp-updated"
    if not stamp.exists() or time.time() - stamp.stat().st_mtime > 86400:
        step("Checking for yt-dlp updates…")
        if exe == str(local_bin):
            subprocess.run([exe, "-U"], capture_output=True, text=True)
        else:
            # yt-dlp from PATH: try its own updater, then pip (whichever applies)
            r = subprocess.run([exe, "-U"], capture_output=True, text=True)
            if "pip" in (r.stdout + r.stderr).lower():
                subprocess.run([sys.executable, "-m", "pip", "install", "-U", "-q", "yt-dlp"], capture_output=True)
        stamp.touch()

    v = subprocess.run([exe, "--version"], capture_output=True, text=True).stdout.strip()
    if not v:
        fail("yt-dlp is installed but doesn't run.", f"Try deleting {LOCAL} and running again.")
    ok(f"yt-dlp {v}")
    return exe


def npm_install(npm, folder, name):
    lock, mods = folder / "package-lock.json", folder / "node_modules"
    marker = mods / ".installed"
    if marker.exists() and lock.exists() and marker.stat().st_mtime >= lock.stat().st_mtime:
        ok(f"{name} packages ready")
        return
    step(f"Installing {name} packages (first run takes a minute)…")
    run([npm, "ci" if lock.exists() else "install", "--no-audit", "--no-fund", "--loglevel=error"], cwd=folder)
    marker.touch()
    ok(f"{name} packages installed")


def newest_mtime(*paths):
    t = 0.0
    for p in paths:
        p = Path(p)
        if p.is_file(): t = max(t, p.stat().st_mtime)
        elif p.is_dir():
            for f in p.rglob("*"):
                if f.is_file(): t = max(t, f.stat().st_mtime)
    return t


def build_client(npm, force):
    dist = CLIENT / "dist" / "index.html"
    sources = [CLIENT / "src", CLIENT / "index.html", CLIENT / "public" / "favicon.svg", CLIENT / "vite.config.js", CLIENT / "package.json"]
    if not force and dist.exists() and dist.stat().st_mtime >= newest_mtime(*sources):
        ok("Web app is up to date")
        return
    step("Building the web app…")
    run([npm, "run", "build"], cwd=CLIENT, quiet=True)
    ok("Web app built")


def get_secret():
    LOCAL.mkdir(exist_ok=True)
    f = LOCAL / "secret"
    if not f.exists():
        f.write_text(secrets.token_hex(32))
    return f.read_text().strip()


def port_free(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def wait_http(url, procs, timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        for p in procs:
            if p.poll() is not None:
                return False
        try:
            with urllib.request.urlopen(url, timeout=2):
                return True
        except Exception:  # noqa: BLE001
            time.sleep(0.4)
    return False


# ---------- process handling ----------
def start(cmd, cwd, env):
    kw = {}
    if WIN: kw["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else: kw["start_new_session"] = True
    return subprocess.Popen(cmd, cwd=cwd, env=env, **kw)


def stop(procs):
    for p in procs:
        if p.poll() is None:
            try:
                if WIN: p.send_signal(signal.CTRL_BREAK_EVENT)
                else: os.killpg(p.pid, signal.SIGTERM)
            except Exception:  # noqa: BLE001
                p.terminate()
    deadline = time.time() + 5
    for p in procs:
        try: p.wait(max(0.1, deadline - time.time()))
        except subprocess.TimeoutExpired: p.kill()


def main():
    ap = argparse.ArgumentParser(description="Run anydownload locally.")
    ap.add_argument("--port", type=int, default=8787, help="port for the site (default 8787)")
    ap.add_argument("--dev", action="store_true", help="development mode with hot reload")
    ap.add_argument("--rebuild", action="store_true", help="force rebuilding the web app")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    ap.add_argument("--lan", action="store_true", help="also allow other devices on your Wi-Fi to open it")
    a = ap.parse_args()

    print()
    print(c("1", "  anydownload") + c("2", "  local runner"))
    print()

    if not CLIENT.is_dir() or not SERVER.is_dir():
        fail("Run this from the anydownload folder (it needs client/ and server/).")

    node, npm = need_node()
    ytdlp = need_ytdlp()
    npm_install(npm, SERVER, "server")
    npm_install(npm, CLIENT, "web app")

    port = a.port
    if not port_free(port):
        for p in range(port + 1, port + 50):
            if port_free(p):
                warn(f"Port {port} is busy, using {p}")
                port = p
                break
        else:
            fail(f"Port {port} is busy.", "Use another one: python run.py --port 9000")

    env = dict(os.environ)
    env.update({
        "PORT": str(port),
        "SECRET": env.get("SECRET") or get_secret(),
        "YTDLP_PATH": ytdlp,
        "CLIENT_ORIGIN": env.get("CLIENT_ORIGIN", "*"),
        "TRUST_PROXY": env.get("TRUST_PROXY", "0"),   # nothing sits in front locally
    })
    if not a.lan:
        env.setdefault("HOST", "127.0.0.1")   # only this computer can open it
    if (ROOT / "cookies.txt").exists() and not env.get("COOKIES_FILE"):
        env["COOKIES_FILE"] = str(ROOT / "cookies.txt")
        ok("Using cookies.txt")

    procs = []
    try:
        if a.dev:
            env_web = dict(env, VITE_DEV_API=f"http://localhost:{port}")
            procs.append(start([node, "--watch", "src/index.js"], SERVER, env))
            web_port = 5173
            host = ["--host"] if a.lan else []
            procs.append(start([npm, "run", "dev", "--", "--port", str(web_port), "--strictPort", *host], CLIENT, env_web))
            url = f"http://localhost:{web_port}"
            health = f"http://localhost:{port}/api/health"
        else:
            build_client(npm, a.rebuild)
            env["STATIC_DIR"] = str(CLIENT / "dist")
            procs.append(start([node, "src/index.js"], SERVER, env))
            url = f"http://localhost:{port}"
            health = f"{url}/api/health"

        step("Starting…")
        if not wait_http(health, procs) or (a.dev and not wait_http(url, procs)):
            stop(procs)
            fail("The server didn't start.", "Scroll up for the error message.")

        print()
        print("  " + c("38;5;191;1", "Ready →") + " " + c("1", url))
        if a.lan:
            try:
                ip = socket.gethostbyname(socket.gethostname())
                lan_port = web_port if a.dev else port
                print("  " + c("2", f"On your Wi-Fi: http://{ip}:{lan_port}"))
            except OSError:
                pass
        print("  " + c("2", "Press Ctrl+C to stop."))
        print()
        if not a.no_browser:
            webbrowser.open(url)

        while all(p.poll() is None for p in procs):
            time.sleep(0.5)
        warn("A process exited. Stopping.")
    except KeyboardInterrupt:
        print()
        step("Stopping…")
    finally:
        stop(procs)
    ok("Stopped")


if __name__ == "__main__":
    main()
