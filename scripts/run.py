#!/usr/bin/env python3
"""Unified standalone launcher for Entropy (browser or optional pywebview desktop window)."""

from __future__ import annotations

import argparse
import os
import secrets
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

def _resolve_root() -> Path:
    env_root = os.environ.get("ENTROPY_APP_ROOT")
    if env_root:
        return Path(env_root).expanduser().resolve()
    here = Path(__file__).resolve()
    # Inside Entropy.AppDir/usr/bin/entropy -> Entropy.AppDir/usr/share/entropy
    appdir_share = here.parents[1] / "share" / "entropy"
    if (appdir_share / "backend").exists():
        return appdir_share
    return here.parents[1]


ROOT = _resolve_root()
sys.path.insert(0, str(ROOT / "backend"))

import uvicorn  # noqa: E402
from app.config import AppConfig  # noqa: E402
from app.main import create_app  # noqa: E402


def _find_free_port(preferred: int = 8765) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    parser = argparse.ArgumentParser(description="Entropy standalone launcher")
    parser.add_argument("--port", type=int, default=8765, help="Preferred loopback port")
    parser.add_argument("--desktop", action="store_true", help="Open in native pywebview GTK/Qt window")
    parser.add_argument("--headless", action="store_true", help="Start server without opening a browser")
    parser.add_argument("--no-auth", action="store_true", help="Disable session token (dev only)")
    args = parser.parse_args()

    port = _find_free_port(args.port)
    token = os.environ.get("ENTROPY_TOKEN") or secrets.token_urlsafe(32)
    cfg = AppConfig(
        app_root=ROOT,
        host="127.0.0.1",
        port=port,
        session_token=token,
        require_auth=not args.no_auth,
    )
    app = create_app(cfg)
    url = f"http://127.0.0.1:{port}/"
    print(f"Entropy starting at {url}")
    print(f"Data directory: {cfg.data_dir}")

    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="info"))

    if args.desktop:
        try:
            import webview  # type: ignore[import-not-found]
        except ImportError:
            raise SystemExit("pywebview is not installed. Run: pip install 'pywebview[gtk]' or launch without --desktop.")
        t = threading.Thread(target=server.run, daemon=True)
        t.start()
        time.sleep(0.8)
        webview.create_window("Entropy", url, width=1400, height=900)
        webview.start()
        server.should_exit = True
    else:
        if not args.headless:
            threading.Timer(1.0, lambda: webbrowser.open(url)).start()
        server.run()


if __name__ == "__main__":
    main()
