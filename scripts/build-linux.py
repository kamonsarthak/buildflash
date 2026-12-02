"""Build the single-file Linux launcher from an unpacked Node distribution."""
import argparse
import gzip
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--node-root", required=True, type=Path)
parser.add_argument("--output", required=True, type=Path)
args = parser.parse_args()
runtime = args.node_root.resolve()
npm = runtime / "lib/node_modules/npm"
files = {
    "app/LICENSE": root / "LICENSE",
    "app/package.json": root / "package.json",
    "bin/node": runtime / "bin/node",
    "NODE-LICENSE": runtime / "LICENSE",
    "bin/npm": npm / "bin/npm-cli.js",
    "bin/npx": npm / "bin/npx-cli.js",
}
for source, dst in [(npm, "lib/node_modules/npm"), (root/"lib", "app/lib"),
                    (root/"vendor", "app/vendor"), (root/"bin", "app/bin")]:
    for item in source.rglob("*"):
        if item.is_file():
            files[dst + "/" + item.relative_to(source).as_posix()] = item

# npm locates its own modules relative to its original JS file.
shims = {"bin/npm": "npm", "bin/npx": "npx"}
with tempfile.TemporaryDirectory() as work:
    payload = Path(work)/"payload.gz"
    with payload.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=6, mtime=0) as archive:
        for name, item in sorted(files.items()):
            data = item.read_bytes()
            if name in shims:
                # POSIX parameter expansion uses only shell builtins, even on an empty PATH.
                script = '#!/bin/sh\nbase=${0%/*}/..\nexec "$base/bin/node" "$base/lib/node_modules/npm/bin/NAME-cli.js" "$@"\n'
                data = script.replace("NAME", shims[name]).encode()
            filename = name.encode()
            mode = 0o700 if os.access(item, os.X_OK) or name in shims else 0o600
            archive.write(struct.pack(">III", len(filename), mode, len(data)))
            archive.write(filename)
            archive.write(data)
        archive.write(bytes(12))
    build_id = "linux-" + hashlib.sha256(payload.read_bytes()).hexdigest()[:20]
    stub = Path(work)/"stub"
    subprocess.run(["cc", "-O2", "-Wall", "-Wextra", "-Werror", "-static", "-s",
                    '-DBUILD_ID="' + build_id + '"', str(root/"bootstrap/linux.c"), "-lz", "-o", str(stub)], check=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("wb") as output:
        head = stub.read_bytes()
        output.write(head)
        output.write(payload.read_bytes())
        output.write(struct.pack(">Q", len(head)))
    args.output.chmod(0o755)
