#!/usr/bin/env python3
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageOps

from installer_art import package_installer


WEB = Path(__file__).resolve().parent
THEME = "#10141b"


def write_icon(source, path, size, inset=1):
    scaled = ImageOps.contain(source, (round(size * inset),) * 2, Image.Resampling.NEAREST)
    icon = Image.new("RGBA", (size, size), THEME if inset < 1 else (0, 0, 0, 0))
    icon.alpha_composite(scaled, ((size - scaled.width) // 2, (size - scaled.height) // 2))
    icon.save(path, format="PNG")


def package(site, exe, installer_disc=None):
    index = site / "index.html"
    head = index.read_text(encoding="utf-8")
    extras = ""
    if installer_disc is not None:
        package_installer(site, installer_disc)
        head = head.replace('<html lang="en">', '<html lang="ru" translate="no">', 1)
        head = head.replace("<body data-local-assets", '<body data-local-assets data-installer-art data-phase="loading"', 1)
        head = head.replace("Choose your extracted game folder to continue.</p>", "Подготовка игры…</p>", 1)
        extras = (
            '  <meta name="google" content="notranslate">\n'
            '  <link rel="preload" as="image" href="./installer-backdrop.webp" media="(aspect-ratio > 1/1)" fetchpriority="high">\n'
            '  <link rel="preload" as="image" href="./installer-portrait.webp" media="(max-aspect-ratio: 1/1)" fetchpriority="high">\n'
            '  <link rel="preload" as="image" href="./installer-copy.png">\n'
            '  <link rel="preload" as="image" href="./installer-bar.png">\n'
        )
    if head.count("</head>") != 1 or "manifest.webmanifest" in head:
        raise ValueError("Expected an unmodified site head")

    with tempfile.TemporaryDirectory() as work:
        preview = Path(work) / "original.png"
        subprocess.run([sys.executable, WEB.parent / "port/game/extract-icon.py", exe, preview], check=True)
        with Image.open(preview) as ico:
            source = ico.convert("RGBA")

    for name, size, inset in (("favicon.png", 32, 1), ("apple-touch-icon.png", 180, .78), ("icon-192.png", 192, 1),
                              ("icon-512.png", 512, 1), ("icon-maskable.png", 512, .55)):
        write_icon(source, site / name, size, inset)

    manifest = {
        "id": "./", "name": "Rally Championship Remaster (1999)", "short_name": "Rally 1999",
        "description": "Independent browser reimplementation of Mobil 1 Rally Championship (1999).",
        "lang": "ru" if installer_disc is not None else "en", "start_url": "./", "scope": "./", "display": "standalone", "orientation": "landscape",
        "background_color": THEME, "theme_color": THEME, "categories": ["games", "entertainment"],
        "icons": [{"src": f"./{file}", "sizes": size, "type": "image/png", "purpose": purpose}
                  for file, size, purpose in (("icon-192.png", "192x192", "any"), ("icon-512.png", "512x512", "any"),
                                              ("icon-maskable.png", "512x512", "maskable"))],
    }
    (site / "manifest.webmanifest").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (site / "robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="ascii")
    index.write_text(head.replace("</head>", f'''  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="{THEME}">
  <meta name="application-name" content="Rally 1999">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Rally 1999">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="icon" type="image/png" sizes="32x32" href="./favicon.png">
  <link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png">
{extras}  <script type="module" src="./pwa-register.mjs"></script>
</head>'''), encoding="utf-8")
    shutil.copyfile(WEB / "pwa-register.mjs", site / "pwa-register.mjs")
    template = (WEB / "pwa-worker.mjs").read_text(encoding="utf-8")
    revision = hashlib.sha256(template.encode())
    shell = ["./"]
    for path in sorted(site.rglob("*")):
        if path.is_file() and path.name != "robots.txt":
            name = path.relative_to(site).as_posix()
            shell.append(f"./{name}")
            revision.update(name.encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    worker = template.replace('"__SHELL_FILES__"', json.dumps(shell)).replace("__REVISION__", revision.hexdigest()[:16])
    (site / "service-worker.mjs").write_text(worker, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Add install metadata from a local retail icon to an isolated static site directory.")
    parser.add_argument("site", type=Path)
    parser.add_argument("exe", type=Path)
    parser.add_argument("--installer-disc", type=Path, help="disc or extracted root for the original installation graphics")
    args = parser.parse_args()
    package(args.site, args.exe, args.installer_disc)
