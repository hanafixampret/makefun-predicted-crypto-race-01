#!/usr/bin/env python3
"""Sandbox entrypoint for predicted-crypto-race-01.

Copies PREDICTED.json (the bind-by-receipt proof) to
/output/PREDICTED.json byte-for-byte. Nothing else is scored from the
sandbox; the live bot in node/bot.mjs runs on our own infrastructure.

Revision note: candidate search order is repo-local first, then the
sandbox mount, then the working directory, so a stale copy elsewhere
can never shadow the committed receipt.
"""
import os
import shutil
import sys


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(here, "PREDICTED.json"),
        "/bot/PREDICTED.json",
        os.path.join(os.getcwd(), "PREDICTED.json"),
    ]
    src = next((p for p in candidates if os.path.isfile(p)), None)
    if src is None:
        print("PREDICTED.json not found", file=sys.stderr)
        return 1
    out_dir = "/output" if os.path.isdir("/output") else os.path.join(
        os.getcwd(), "output")
    os.makedirs(out_dir, exist_ok=True)
    dst = os.path.join(out_dir, "PREDICTED.json")
    shutil.copyfile(src, dst)
    print(f"copied {src} -> {dst} ({os.path.getsize(dst)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
