#!/usr/bin/env python3
"""Build WebUI frontend assets into dist/webui/ using Vite.

Source of truth lives in the repository root `frontend/` (React 19 + TypeScript
+ Vite 6 + Tailwind v4). This helper wraps `npm run build` for local builds and
Nuitka desktop packaging.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[2]
FRONTEND_DIR = REPO_ROOT / "frontend"
OUTPUT_DIR = HERE / "dist" / "webui"


def main() -> int:
    npm = shutil.which("npm") or ("npm.cmd" if sys.platform == "win32" else "npm")
    if not FRONTEND_DIR.is_dir():
        print(f"[build_frontend] frontend directory not found: {FRONTEND_DIR}", file=sys.stderr)
        return 1
    result = subprocess.run(
        [npm, "run", "build"],
        cwd=str(FRONTEND_DIR),
        check=False,
    )
    if result.returncode != 0:
        return result.returncode
    print(f"[build_frontend] Built WebUI assets into {OUTPUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
