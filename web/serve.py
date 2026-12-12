#!/usr/bin/env python3
"""Serve the generated browser build on loopback with WebAssembly MIME types."""

import argparse
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import copyfileobj


DIST = Path(__file__).resolve().parent / "dist"


def local_assets(folder):
    root = folder.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("--assets must be a directory")
    children = {child.name.lower(): child for child in root.iterdir()}
    image = children.get("ral.exe")
    data = children.get("files")
    if not image or not image.is_file() or image.is_symlink() or not data or not data.is_dir() or data.is_symlink():
        raise ValueError("--assets must contain RAL.EXE and FILES/")
    entries = [image]
    for directory in (data, children.get("var")):
        if directory and directory.is_dir() and not directory.is_symlink():
            entries.extend(p for p in directory.rglob("*") if p.is_file() and not p.is_symlink())
    return tuple((p, p.relative_to(root).as_posix(), p.stat().st_size) for p in entries)


class SiteHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"}

    def __init__(self, *args, assets=(), **kwargs):
        self.assets = assets
        super().__init__(*args, **kwargs)

    def asset_response(self, length, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(length))
        self.end_headers()

    def do_GET(self):
        path = self.path.partition("?")[0]
        if not self.assets or path not in ("/", "/local-assets.json", "/local-assets.bin"):
            return super().do_GET()
        if path == "/local-assets.bin":
            self.asset_response(sum(size for _, _, size in self.assets), "application/octet-stream")
            for file, _, _ in self.assets:
                with file.open("rb") as source:
                    copyfileobj(source, self.wfile)
        elif path == "/local-assets.json":
            data = json.dumps([(name, size) for _, name, size in self.assets]).encode("utf-8")
            self.asset_response(len(data), "application/json")
            self.wfile.write(data)
        else:
            data = (Path(self.directory) / "index.html").read_bytes().replace(b"<body>", b"<body data-local-assets>", 1)
            self.asset_response(len(data), "text/html; charset=utf-8")
            self.wfile.write(data)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description="Serve web/dist only on this computer; first run python web/build.py.")
    parser.add_argument("--port", type=int, default=8000, help="loopback TCP port (default: 8000)")
    parser.add_argument("--assets", type=Path, help="optionally stream your local RAL.EXE and FILES/ over loopback")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if not (DIST / "game" / "rally.wasm").is_file() or not (DIST / "index.html").is_file():
        parser.error("web/dist is not built; first run python web/build.py")
    try:
        assets = local_assets(args.assets) if args.assets else ()
    except (OSError, ValueError) as error:
        parser.error(str(error))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(SiteHandler, directory=str(DIST), assets=assets))
    print(f"Open http://127.0.0.1:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
