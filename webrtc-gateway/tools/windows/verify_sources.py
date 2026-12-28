#!/usr/bin/env python3
"""Verify cached Windows dependency sources; reused from the frozen prototype GPL-3.0 tooling."""
import hashlib,json,argparse
from pathlib import Path, PurePosixPath
ROOT=Path(__file__).resolve().parent
def safe_relative(value):
    path = PurePosixPath(value)
    if not value or path.is_absolute() or ".." in path.parts or "\\" in value:
        raise ValueError("Invalid source-relative path")
    return path


def matches(path, prefixes):
    return any(path == prefix or path.startswith(prefix + "/") for prefix in prefixes)


def source_manifest(base, includes, excludes):
    for prefix in includes + excludes:
        safe_relative(prefix)
    records = {}
    if not base.is_dir() or base.is_symlink():
        raise ValueError("Source directory is missing or linked")
    for file in base.rglob("*"):
        name = file.relative_to(base).as_posix()
        if matches(name, excludes):
            continue
        # Reject linked parents too, even when their children are outside the include set.
        if file.is_symlink():
            raise ValueError("Linked dependency source: " + name)
        if includes and not matches(name, includes):
            continue
        if file.is_file():
            records[name] = hashlib.sha256(file.read_bytes()).hexdigest()
        elif not file.is_dir():
            raise ValueError("Unexpected dependency file type: " + name)
    payload = "".join(name + "\0" + records[name] + "\n" for name in sorted(records))
    return len(records), hashlib.sha256(payload.encode("utf-8")).hexdigest()


def verify(sources=None):
    sources=Path(sources).resolve()
    lock=json.loads((ROOT/'sources.lock.json').read_text())
    for item in lock['components']:
        base=sources/safe_relative(item.get('parent',item['name']))
        if 'subdirectory' in item: base/=safe_relative(item['subdirectory'])
        count,digest=source_manifest(base,[],item.get('exclude',[]))
        if count!=item['fileCount'] or digest!=item['manifestSha256']: raise ValueError('Source mismatch: '+item['name'])
    print('Verified eight pinned Windows dependency source sets')
def verify_vendored():
    gateway = ROOT.parents[1]
    lock = json.loads((gateway / "DEPENDENCIES.json").read_text())
    for item in lock["dependencies"]:
        base = gateway / "third_party" / safe_relative(item["path"])
        actual = source_manifest(base, item["include"], item["exclude"])
        expected = (item["fileCount"], item.get("checkoutManifestSha256", item["manifestSha256"]))
        if actual != expected:
            raise ValueError("Vendored checkout mismatch: " + item["name"])
    print("Verified five pinned gateway vendor source sets")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--sources", type=Path)
    group.add_argument("--vendored-only", action="store_true")
    args = parser.parse_args()
    verify_vendored()
    if args.sources:
        verify(args.sources)
