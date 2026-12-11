#!/usr/bin/env python3
"""Serve the generated browser build on loopback with WebAssembly MIME types."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


DIST = Path(__file__).resolve().parent / "dist"


class SiteHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description="Serve web/dist only on this computer; first run python web/build.py.")
    parser.add_argument("--port", type=int, default=8000, help="loopback TCP port (default: 8000)")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if not (DIST / "game" / "rally.wasm").is_file() or not (DIST / "index.html").is_file():
        parser.error("web/dist is not built; first run python web/build.py")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(SiteHandler, directory=str(DIST)))
    print(f"Open http://127.0.0.1:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
