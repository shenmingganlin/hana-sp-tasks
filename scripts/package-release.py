#!/usr/bin/env python3
"""Build and verify Task Desk release assets using only Python's standard library.

Run ``node sp-tasks/scripts/bundle-companion.mjs`` first, then run this script
from any directory. Assets are written to the repository's dist-release/.
"""

import base64
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "sp-tasks"
COMPANION = ROOT / "sp-hana-bridge"
OUTPUT = ROOT / "dist-release"
REPOSITORY = "https://github.com/shenmingganlin/hana-sp-tasks"
TIMESTAMP = (1980, 1, 1, 0, 0, 0)
EXCLUDED_DIRECTORIES = {".git", "node_modules", "__pycache__"}
TRANSIENT_DIRECTORIES = {"build", "coverage", "dist", "dist-release", "downloads", "logs", "temp", "tmp"}
ROOT_DIRECTORIES = {"assets", "lib", "runtime", "scripts", "sdk", "skills", "ui"}
ROOT_FILES = {"README.md", "index.js", "manifest.json"}
FILE_SUFFIXES = {
    ".css", ".html", ".js", ".json", ".map", ".md", ".mjs", ".svg",
    ".ts", ".txt", ".zip", ".png", ".jpg", ".jpeg", ".webp", ".ico",
    ".woff", ".woff2", ".ttf", ".otf",
}
TRANSIENT_SUFFIXES = {".bak", ".log", ".orig", ".pyc", ".pyo", ".rej", ".swo", ".swp", ".temp", ".tmp"}
VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def regular_path(path, directory=False):
    """Reject symlinks and Windows junctions/reparse points before following them."""
    info = path.lstat()
    require(not stat.S_ISLNK(info.st_mode), f"Symbolic links are not release sources: {path}")
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    require(not getattr(info, "st_file_attributes", 0) & reparse_flag,
            f"Reparse points are not release sources: {path}")
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    require(expected(info.st_mode), f"Expected a {'directory' if directory else 'regular file'}: {path}")


def safe_name(name):
    parts = PurePosixPath(name).parts
    require(bool(parts) and not name.startswith("/") and "\\" not in name and ":" not in name
            and "\x00" not in name and all(part not in {".", ".."} for part in parts)
            and "/".join(parts) == name, f"Unsafe archive path: {name!r}")


def app_sources():
    regular_path(APP, directory=True)
    files = {}
    folded_names = set()
    for folder, directories, names in os.walk(APP, topdown=True, followlinks=False):
        folder = Path(folder)
        kept = []
        for name in sorted(directories):
            path = folder / name
            regular_path(path, directory=True)
            if name in EXCLUDED_DIRECTORIES:
                continue
            require(not name.startswith("."), f"Unexpected hidden source directory: {path}")
            require(name.casefold() not in TRANSIENT_DIRECTORIES, f"Unexpected transient source directory: {path}")
            require(folder != APP or name in ROOT_DIRECTORIES, f"Unexpected application directory: {path}")
            kept.append(name)
        directories[:] = kept
        for name in sorted(names):
            path = folder / name
            regular_path(path)
            if name == ".DS_Store":
                continue
            require(not name.startswith(".") and not name.endswith("~")
                    and not any(suffix in TRANSIENT_SUFFIXES for suffix in path.suffixes),
                    f"Unexpected transient source file: {path}")
            require(path.suffix.lower() in FILE_SUFFIXES, f"Unexpected source file type: {path}")
            require(folder != APP or name in ROOT_FILES, f"Unexpected application root file: {path}")
            relative = path.relative_to(APP).as_posix()
            safe_name(relative)
            require(relative.casefold() not in folded_names, f"Case-colliding archive name: {relative}")
            folded_names.add(relative.casefold())
            files[relative] = path.read_bytes()
    require(ROOT_FILES <= files.keys(), "The application must contain manifest.json, index.js and README.md at its root.")
    return dict(sorted(files.items()))


def verify_zip(data, expected):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        require(len(names) == len(set(name.casefold() for name in names)), "Duplicate/case-colliding ZIP entries.")
        for name in names:
            safe_name(name)
        require(set(names) == set(expected), "ZIP file list does not match its expected sources.")
        require(archive.testzip() is None, "ZIP CRC verification failed.")
        for name, contents in expected.items():
            require(archive.read(name) == contents, f"ZIP readback mismatch: {name}")


def companion_bytes(files):
    metadata = json.loads(files["assets/companion/package.json"])
    regular_path(COMPANION, directory=True)
    expected = {}
    for name in ("manifest.json", "plugin.js", "README.md"):
        path = COMPANION / name
        regular_path(path)
        expected[name] = path.read_bytes()
    manifest = json.loads(expected["manifest.json"])
    version = manifest["version"]
    require(isinstance(version, str) and VERSION.fullmatch(version), "Invalid SP extension version.")
    require(manifest["id"] == metadata["id"] == "hana-sp-bridge", "SP extension ID mismatch.")
    require(metadata["version"] == version and metadata["name"] == manifest["name"]
            and metadata["minSpVersion"] == manifest["minSupVersion"],
            "Embedded SP extension metadata does not match its source manifest; bundle it again.")
    require(type(metadata["protocolVersion"]) is int and metadata["protocolVersion"] == 1,
            "Unsupported SP extension protocol version.")
    data = files["assets/companion/hana-sp-bridge.zip"]
    require(type(metadata["size"]) is int and metadata["size"] == len(data)
            and metadata["sha256"] == digest(data), "Embedded SP extension size/SHA256 mismatch; bundle it again.")
    verify_zip(data, expected)
    built = COMPANION / "dist" / "hana-sp-bridge.zip"
    if built.exists() or built.is_symlink():
        regular_path(built.parent, directory=True)
        regular_path(built)
        require(built.read_bytes() == data, "Generated SP extension differs from the embedded copy; bundle it again.")
    return version, data


def package_app(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, contents in files.items():
            entry = zipfile.ZipInfo(name, date_time=TIMESTAMP)
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(entry, contents, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    data = output.getvalue()
    verify_zip(data, files)
    return data


def market_entry(manifest, files, archive_name, archive):
    version = manifest["version"]
    capabilities = manifest["capabilities"]
    require(isinstance(capabilities, list) and all(isinstance(item, str) and item for item in capabilities)
            and len(capabilities) == len(set(capabilities)), "Invalid application capabilities.")
    icon_name = manifest["icon"]
    safe_name(icon_name)
    media_types = {".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
    require(PurePosixPath(icon_name).suffix in media_types, "Unsupported market icon type.")
    icon = base64.b64encode(files[icon_name]).decode("ascii")
    return {
        "kind": "app",
        "id": manifest["id"],
        "name": manifest["name"],
        "publisher": "shenmingganlin",
        "description": manifest["description"],
        "version": version,
        "permissions": [{"capability": item} for item in capabilities],
        "compatibility": {"minAppVersion": manifest["minAppVersion"]},
        "archive": {
            "url": f"{REPOSITORY}/releases/download/v{version}/{archive_name}",
            "sha256": digest(archive),
            "size": len(archive),
            "format": "zip",
        },
        "icon": f"data:{media_types[PurePosixPath(icon_name).suffix]};base64,{icon}",
    }


def main():
    files = app_sources()
    manifest = json.loads(files["manifest.json"])
    version = manifest["version"]
    require(manifest["id"] == "sp-tasks" and isinstance(version, str) and VERSION.fullmatch(version),
            "Expected the sp-tasks manifest with a valid release version.")
    safe_name(manifest["entry"])
    require(manifest["entry"] in files, "The application entry file is missing.")
    bridge_version, bridge = companion_bytes(files)
    archive_name = f"app-sp-tasks-{version}.zip"
    archive = package_app(files)
    entry = market_entry(manifest, files, archive_name, archive)
    assets = {
        archive_name: archive,
        f"app-sp-tasks-{version}.entry.json": json_bytes(entry),
        f"hana-sp-bridge-{bridge_version}.zip": bridge,
    }
    checksums = "".join(f"{digest(assets[name])}  {name}\n" for name in sorted(assets)).encode("ascii")
    assets["SHA256SUMS.txt"] = checksums
    if OUTPUT.exists() or OUTPUT.is_symlink():
        regular_path(OUTPUT, directory=True)
    else:
        OUTPUT.mkdir()
    for name in assets:
        destination = OUTPUT / name
        if destination.exists() or destination.is_symlink():
            regular_path(destination)
    with tempfile.TemporaryDirectory(prefix=".package-release-", dir=OUTPUT) as temporary:
        staging = Path(temporary)
        for name, contents in assets.items():
            target = staging / name
            target.write_bytes(contents)
            require(target.read_bytes() == contents, f"Asset write verification failed: {name}")
        for name in assets:
            os.replace(staging / name, OUTPUT / name)
    for name, contents in assets.items():
        require((OUTPUT / name).read_bytes() == contents, f"Final asset readback mismatch: {name}")
        print(f"{name}: {len(contents)} bytes, sha256 {digest(contents)}")
    print(f"Verified {len(files)} application files; task desk {version}, SP extension {bridge_version}.")
    print(f"Output: {OUTPUT}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print(f"Release packaging failed: {error}", file=sys.stderr)
        sys.exit(1)
