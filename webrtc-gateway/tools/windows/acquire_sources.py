#!/usr/bin/env python3
"""Explicitly prepare public pinned Windows build inputs in a new private cache."""
import argparse
import hashlib
import json
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path
from verify_sources import ROOT, safe_relative, source_manifest, verify

def download(url, destination, expected=None):
    with urllib.request.urlopen(url, timeout=120) as response, destination.open("xb") as output:
        shutil.copyfileobj(response, output)
    if expected and hashlib.sha256(destination.read_bytes()).hexdigest() != expected:
        raise ValueError("Downloaded input checksum mismatch: " + destination.name)

def acquire(cache):
    cache = cache.resolve()
    if cache.is_relative_to(ROOT.parents[2]):
        raise ValueError("Dependency cache must be outside the checkout")
    cache.mkdir(parents=True, exist_ok=False)
    sources = cache / "sources"
    archives = cache / "tool-archives"
    sources.mkdir()
    archives.mkdir()
    lock = json.loads((ROOT / "sources.lock.json").read_text())
    for item in lock["components"]:
        base = sources / safe_relative(item.get("parent", item["name"]))
        if "subdirectory" in item:
            base /= safe_relative(item["subdirectory"])
        with tempfile.TemporaryDirectory(dir=cache) as raw:
            stage = Path(raw)
            archive = stage / "source.tar.gz"
            url = item["repository"].removesuffix(".git").replace(
                "https://github.com/", "https://codeload.github.com/") + "/tar.gz/" + item["commit"]
            download(url, archive)
            with tarfile.open(archive) as package:
                if any(member.issym() or member.islnk() for member in package.getmembers()):
                    raise ValueError("Linked source archive member")
                package.extractall(stage / "unpacked", filter="data")
            children = list((stage / "unpacked").iterdir())
            if len(children) != 1:
                raise ValueError("Unexpected archive layout")
            if source_manifest(children[0], [], item.get("exclude", [])) != (
                    item["fileCount"], item["manifestSha256"]):
                raise ValueError("Source mismatch: " + item["name"])
            if base.exists():
                base.rmdir()  # Only an empty submodule placeholder in this new cache.
            base.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(children[0]), base)
    verify(sources)
    for item in json.loads((ROOT / "build-tools.lock.json").read_text()):
        name = item["url"].rsplit("/", 1)[-1]
        if item["name"] == "dav1d":
            name = f"dav1d-{item['version']}.tar.gz"
        download(item["url"], archives / name, item["sha256"])

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path, help="A new cache directory outside the checkout")
    acquire(parser.parse_args().cache)
