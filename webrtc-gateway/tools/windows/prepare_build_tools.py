#!/usr/bin/env python3
"""Verify pinned archives before extracting the compiler support tools into a fresh build tree."""
import argparse
import hashlib
import json
import shutil
import tarfile
import zipfile
from pathlib import Path

LOCK = Path(__file__).with_name("build-tools.lock.json")

def prepare(archives, output):
    entries = json.loads(LOCK.read_text())
    output.mkdir(parents=True, exist_ok=False)
    for item in entries:
        name = item["url"].rsplit("/", 1)[-1]
        if item["name"] == "dav1d":
            name = f"dav1d-{item['version']}.tar.gz"
        archive = archives / name
        if hashlib.sha256(archive.read_bytes()).hexdigest() != item["sha256"]:
            raise ValueError("Build tool checksum mismatch: " + name)
        if archive.suffix == ".whl":
            with zipfile.ZipFile(archive) as package:
                package.extractall(output / "python")
        else:
            with tarfile.open(archive) as package:
                package.extractall(output, filter="data")
    ninja = next((output / "python").glob("ninja-*.data/scripts/ninja"))
    (output / "bin").mkdir()
    shutil.copyfile(ninja, output / "bin/ninja")
    (output / "bin/ninja").chmod(0o755)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archives", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.archives, args.output)
