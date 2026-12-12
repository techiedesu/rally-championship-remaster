#!/usr/bin/env python3
"""Build the Emscripten game and stage the static site without retail files."""

import argparse
import os
import shutil
import subprocess
from pathlib import Path


WEB = Path(__file__).resolve().parent
ROOT = WEB.parent
BUILD = ROOT / "port" / "build-web"
DIST = WEB / "dist"
SITE_FILES = ("index.html", "styles.css", "app.mjs", "assets.mjs", "asset-cache.mjs")
LICENSES = {
    "LICENSE.md": ROOT / "LICENSE.md",
    "pl_mpeg.txt": ROOT / "port" / "third_party" / "pl_mpeg" / "LICENSE",
    "miniaudio.txt": ROOT / "port" / "third_party" / "miniaudio" / "LICENSE",
}


def sdk_root():
    emsdk = os.environ.get("EMSDK")
    if emsdk:
        return Path(emsdk) / "upstream" / "emscripten"
    emcc = shutil.which("emcc")
    if emcc:
        return Path(emcc).resolve().parent
    raise RuntimeError("Activate the Emscripten SDK (emsdk_env) before building the web site.")


def license_sources():
    sdk = sdk_root()
    license_file = sdk / "LICENSE"
    sdl_port = sdk / "cache" / "ports" / "sdl2"
    sdl_licenses = sorted(path for path in sdl_port.rglob("LICENSE*") if path.is_file())
    if not license_file.is_file() or not sdl_licenses:
        raise RuntimeError("Missing Emscripten or SDL2 licence in the active SDK; check the SDK installation and SDL2 port cache.")
    return {**LICENSES, "Emscripten.txt": license_file, "SDL2.txt": sdl_licenses[0]}


def stb_license():
    header = (ROOT / "port" / "third_party" / "stb" / "stb_image.h").read_text(encoding="utf-8")
    start = header.index("ALTERNATIVE A - MIT License", header.index("This software is available under 2 licenses"))
    end = header.index("------------------------------------------------------------------------------", start)
    return "stb_image.h: MIT licence\n\n" + header[start:end].strip() + "\n"


def prepare_dist():
    allowed = set(SITE_FILES)
    allowed.update(f"game/{name}" for name in ("rally.js", "rally.wasm"))
    allowed.update(f"licenses/{name}" for name in (*LICENSES, "Emscripten.txt", "SDL2.txt", "stb_image.txt"))
    if DIST.exists():
        unexpected = [str(path.relative_to(DIST)) for path in DIST.rglob("*") if path.is_file() and path.relative_to(DIST).as_posix() not in allowed]
        if unexpected:
            raise RuntimeError("web/dist contains unexpected files; move them out before building: " + ", ".join(unexpected[:10]))
    (DIST / "game").mkdir(parents=True, exist_ok=True)
    (DIST / "licenses").mkdir(parents=True, exist_ok=True)


def build():
    subprocess.run(["emcmake", "cmake", "-S", str(ROOT / "port"), "-B", str(BUILD), "-DRALLY_WEB=ON"], check=True)
    subprocess.run(["cmake", "--build", str(BUILD), "--target", "rally"], check=True)
    binaries = {name: BUILD / "game" / name for name in ("rally.js", "rally.wasm")}
    for source in binaries.values():
        if not source.is_file():
            raise RuntimeError(f"Expected browser artifact not found: {source}")
    sources = license_sources()
    prepare_dist()
    for name in SITE_FILES:
        shutil.copyfile(WEB / name, DIST / name)
    for name, source in binaries.items():
        shutil.copyfile(source, DIST / "game" / name)
    for name, source in sources.items():
        shutil.copyfile(source, DIST / "licenses" / name)
    (DIST / "licenses" / "stb_image.txt").write_text(stb_license(), encoding="utf-8")
    print(f"Site ready at {DIST}. Serve it with: python web/serve.py")


if __name__ == "__main__":
    argparse.ArgumentParser(description="Build Rally Championship Remaster's local-data browser site (needs Emscripten and CMake).").parse_args()
    build()
