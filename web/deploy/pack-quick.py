#!/usr/bin/env python3
"""Build the fixed Level 41 quick-race packs from an observed file list."""

import argparse
import hashlib
import json
from pathlib import Path
import tempfile


CORE_PATHS = frozenset({
    "RAL.EXE",
    "FILES/A/OBJSINFO",
    "FILES/A/TEXTINFO",
    "FILES/B/CARSINFO",
    "FILES/G/FRNT/FRNTINFO",
    "FILES/LOCALE/RUSSIAN.TXT",
    "FILES/S/EXTR/EXTRINFO",
})
REQUIRED_PATHS = CORE_PATHS | {
    "FILES/LEVELS/LEVEL41/CDAT00C.SQ",
    "FILES/LEVELS/LEVEL41/LOCALDAT",
    "FILES/MAPS/MAP41.SQ",
    "FILES/B/OBJ0425.RO3",
    "FILES/B/OBJ0525.RO3",
    "FILES/D/SND/ENGINE/ENGHOND.WAV",
    "FILES/SPEECH/M/COUNT/GO.WAV",
}


def canonical_paths(source, path_list):
    directories = {}
    result = set()
    for number, name in enumerate(path_list.read_text(encoding="utf-8").splitlines(), 1):
        parts = name.split("/")
        if not name or name != name.strip() or any(not part or part in (".", "..") or "\\" in part or ":" in part for part in parts) or (parts[0] != "RAL.EXE" and parts[0].casefold() != "files"):
            raise ValueError(f"{path_list}:{number}: invalid game file path: {name!r}")
        directory = source
        for part in parts:
            if directory not in directories:
                entries = {}
                for child in directory.iterdir():
                    entries.setdefault(child.name.casefold(), []).append(child)
                directories[directory] = entries
            matches = directories[directory].get(part.casefold(), ())
            if len(matches) != 1:
                raise ValueError(f"{path_list}:{number}: missing or case-colliding source component: {name!r}")
            directory = matches[0]
            if directory.is_symlink():
                raise ValueError(f"{path_list}:{number}: symbolic link in source path: {name!r}")
        if not directory.is_file():
            raise ValueError(f"{path_list}:{number}: not a regular file: {name!r}")
        result.add(directory.relative_to(source).as_posix())
    missing = REQUIRED_PATHS - result
    if missing:
        raise ValueError(f"Observed file list is missing required Level 41 assets: {', '.join(sorted(missing))}")
    return result


def build_pack(source, paths, destination):
    entries = []
    digest = hashlib.sha256()
    with (destination / "local-assets.bin").open("wb") as bundle:
        for path in paths:
            file = source / path
            size = file.stat().st_size
            entries.append([path, size])
            with file.open("rb") as asset:
                while chunk := asset.read(1024 * 1024):
                    bundle.write(chunk)
                    digest.update(chunk)
    manifest = json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (destination / "local-assets.json").write_bytes(manifest)
    bundle_sha = digest.hexdigest()
    (destination / "SHA256SUMS").write_text(
        f"{bundle_sha}  local-assets.bin\n{hashlib.sha256(manifest).hexdigest()}  local-assets.json\n", encoding="ascii"
    )
    return len(entries), sum(size for _, size in entries), bundle_sha


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path, help="Read-only game directory containing RAL.EXE and FILES/")
    parser.add_argument("--paths", required=True, type=Path, help="Newline-separated observed source-relative file paths")
    parser.add_argument("--output", required=True, type=Path, help="Existing output directory for new core/ and level41/ packs")
    args = parser.parse_args()
    try:
        source = args.source.resolve(strict=True)
        output = args.output.resolve(strict=True)
        if not source.is_dir() or not output.is_dir() or output == source or source in output.parents:
            raise ValueError("Source and output must be separate directories; output cannot be within source")
        if (output / "core").exists() or (output / "level41").exists():
            raise ValueError("Refusing to overwrite an existing quick pack")
        paths = canonical_paths(source, args.paths)
        packs = {
            "core": sorted(paths & CORE_PATHS, key=lambda path: (path != "RAL.EXE", path)),
            "level41": sorted(paths - CORE_PATHS),
        }
        with tempfile.TemporaryDirectory(prefix=".quick-packs-", dir=output) as temporary:
            stage = Path(temporary)
            results = {}
            for name, pack_paths in packs.items():
                directory = stage / name
                directory.mkdir()
                results[name] = build_pack(source, pack_paths, directory)
            for name in packs:
                if (output / name).exists():
                    raise ValueError(f"Refusing to overwrite an existing {name} pack")
            for name in packs:
                (stage / name).rename(output / name)
        for name, (count, size, sha) in results.items():
            print(f"{name}: {count} files, {size} bytes, SHA-256 {sha}")
    except (OSError, ValueError) as error:
        parser.exit(2, f"pack-quick: {error}\n")


if __name__ == "__main__":
    main()
