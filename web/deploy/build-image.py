#!/usr/bin/env python3
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


DEPLOY = Path(__file__).resolve().parent
WEB = DEPLOY.parent
BASE = "nginxinc/nginx-unprivileged:1.28-alpine@sha256:7377697a821c131a924a7105fafbe7414db4e9fcc77a6f08f776f33f141ec3f8"


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def bundle(path):
    binary = path / "local-assets.bin"
    manifest = path / "local-assets.json"
    checksums = {name.lstrip("*"): sha for sha, name in (line.split() for line in (path / "SHA256SUMS").read_text(encoding="ascii").splitlines())}
    for artifact in (binary, manifest):
        if digest(artifact) != checksums.get(artifact.name):
            raise ValueError(f"Checksum mismatch: {artifact}")
    size = binary.stat().st_size
    if sum(length for _, length in json.loads(manifest.read_bytes())) != size:
        raise ValueError(f"Manifest size mismatch: {manifest}")
    return checksums[binary.name], size


def version_client(site, html):
    styles = site / "styles.css"
    style_name = f"styles-{digest(styles)[:12]}.css"
    styles.rename(site / style_name)
    modules = sorted(site.glob("*.mjs")) + sorted((site / "game").iterdir())
    code = hashlib.sha256()
    for path in modules:
        code.update(path.relative_to(site).as_posix().encode() + b"\0" + bytes.fromhex(digest(path)))
    client = f"client-{code.hexdigest()[:12]}"
    (site / client).mkdir()
    for path in site.glob("*.mjs"):
        path.rename(site / client / path.name)
    (site / "game").rename(site / client / "game")
    return html.replace("./app.mjs", f"./{client}/app.mjs").replace("./styles.css", f"./{style_name}")


def build(dist, assets, exe, disc):
    full_sha, full_size = bundle(assets)
    core_sha, core_size = bundle(assets / "core")
    stage_sha, stage_size = bundle(assets / "level41")
    nginx = (DEPLOY / "nginx.conf").read_text(encoding="utf-8")
    for name, sha in (("BUNDLE", full_sha), ("CORE", core_sha), ("LEVEL41", stage_sha)):
        nginx = nginx.replace(f"__RALLY_{name}_SHA256__", sha)
    recipe = f"""FROM {BASE}
COPY --chown=101:101 . /usr/share/nginx/html/
COPY <<'EOF' /etc/nginx/conf.d/default.conf
{nginx.rstrip()}
EOF
"""

    with tempfile.TemporaryDirectory(prefix="rally-site-") as temp:
        site = Path(temp)
        for path in dist.rglob("*"):
            if path.is_dir() and not path.is_symlink():
                continue
            relative = path.relative_to(dist)
            name = relative.as_posix()
            shell = len(relative.parts) == 1 and (name in ("index.html", "styles.css") or relative.suffix == ".mjs")
            game = name in ("game/rally.js", "game/rally.wasm")
            license_file = len(relative.parts) == 2 and relative.parts[0] == "licenses" and relative.suffix in (".md", ".txt")
            if path.is_symlink() or not (shell or game or license_file):
                raise ValueError(f"Unexpected file in static distribution: {relative}")
            target = site / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
        index = site / "index.html"
        html = index.read_text(encoding="utf-8")
        if html.count("<body>") != 1:
            raise ValueError("Missing unique body element")
        html = version_client(site, html)
        index.write_text(html.replace("<body>", f'<body data-local-assets data-quick-bytes="{core_size + stage_size}" data-full-bytes="{full_size}">'), encoding="utf-8")
        subprocess.run([sys.executable, WEB / "pwa.py", site, exe, "--installer-disc", disc], check=True)
        revision = hashlib.sha256(recipe.encode())
        for path in sorted(site.rglob("*")):
            if path.is_file():
                revision.update(path.relative_to(site).as_posix().encode() + b"\0" + bytes.fromhex(digest(path)))
        tag = f"rally1999-static:web-{revision.hexdigest()[:12]}"
        subprocess.run(["docker", "build", "--platform", "linux/amd64", "-t", tag, "-f", "-", str(site)], input=recipe.encode(), check=True)
        return tag


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build the static Rally website image without including retail asset packages.")
    parser.add_argument("--dist", default=WEB / "dist", type=Path)
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--exe", required=True, type=Path)
    parser.add_argument("--installer-disc", required=True, type=Path)
    args = parser.parse_args()
    print(build(args.dist, args.assets, args.exe, args.installer_disc))
