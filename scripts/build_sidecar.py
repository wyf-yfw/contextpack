#!/usr/bin/env python3
"""ContextPack Sidecar 跨平台打包脚本（PyInstaller onefile → Tauri externalBin）。

用法：
    python3 scripts/build_sidecar.py                # 自动探测当前平台 target triple
    python3 scripts/build_sidecar.py --target aarch64-apple-darwin
    python3 scripts/build_sidecar.py --dry-run      # 只打印将执行的命令，便于本地快速验证

流程：
    1. 探测 / 校验目标 Rust target triple；
    2. 预热 tiktoken 缓存（TIKTOKEN_CACHE_DIR=.build_cache/tiktoken_cache），
       通过 `--add-data <cache>:tiktoken_cache` 打进二进制，保证运行期 100% 离线；
    3. 调用 PyInstaller `--onefile --noconfirm --clean --name contextpack-sidecar`
       打包 backend/sidecar_entry.py（Windows 额外加 `--noconsole` 隐藏黑框）；
    4. 把产物复制为 src-tauri/binaries/contextpack-sidecar-<triple>[.exe]，
       并在 POSIX 平台 chmod +x。

运行期约定：sidecar 就绪后在 stdout 打印
    CONTEXTPACK_READY {"host":"127.0.0.1","port":<PORT>,"version":"1.0.0"}
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import platform
import shlex
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
BACKEND_ENTRY = ROOT / "backend" / "sidecar_entry.py"
BUILD_DIR = ROOT / "build"
DIST_DIR = ROOT / "dist"
BUILD_CACHE_DIR = ROOT / ".build_cache"
TIKTOKEN_CACHE_DIR = BUILD_CACHE_DIR / "tiktoken_cache"
BINARIES_DIR = ROOT / "src-tauri" / "binaries"

SIDECAR_NAME = "contextpack-sidecar"
TIKTOKEN_ENCODING = "cl100k_base"

SUPPORTED_TARGETS = {
    "x86_64-pc-windows-msvc": "Windows x64",
    "aarch64-pc-windows-msvc": "Windows arm64",
    "x86_64-apple-darwin": "macOS x64 (Intel)",
    "aarch64-apple-darwin": "macOS arm64 (Apple Silicon)",
    "x86_64-unknown-linux-gnu": "Linux x64",
    "aarch64-unknown-linux-gnu": "Linux arm64",
}

COLLECT_FLAGS: Tuple[Tuple[str, str], ...] = (
    ("--collect-data", "magika"),
    ("--collect-data", "markitdown"),
    ("--collect-submodules", "tiktoken_ext"),
    ("--collect-submodules", "uvicorn"),
)

HIDDEN_IMPORTS: Tuple[str, ...] = (
    "tiktoken_ext.openai_public",
    "tiktoken_ext",
    "backend.main",
    "backend.cleaner",
    "backend.license",
    "backend.redact_store",
    "backend.export",
    "cryptography.hazmat.primitives.asymmetric.ed25519",
)


def detect_target() -> str:
    """按当前操作系统与 CPU 架构探测 Rust target triple。"""
    system = platform.system().lower()
    machine = platform.machine().lower()
    arm = machine in {"arm64", "aarch64"}

    if system == "windows":
        return "aarch64-pc-windows-msvc" if arm else "x86_64-pc-windows-msvc"
    if system == "darwin":
        return "aarch64-apple-darwin" if arm else "x86_64-apple-darwin"
    if system == "linux":
        return "aarch64-unknown-linux-gnu" if arm else "x86_64-unknown-linux-gnu"
    raise SystemExit(f"[build_sidecar] 不支持的平台: {system}/{machine}")


def is_windows_target(target: str) -> bool:
    return "windows" in target


def artifact_paths(target: str) -> Tuple[Path, Path]:
    """返回 (PyInstaller 产物路径, Tauri externalBin 目标路径)。"""
    ext = ".exe" if is_windows_target(target) else ""
    built = DIST_DIR / f"{SIDECAR_NAME}{ext}"
    staged = BINARIES_DIR / f"{SIDECAR_NAME}-{target}{ext}"
    return built, staged


def warm_tiktoken_cache(dry_run: bool) -> Path:
    """预热 tiktoken 编码文件缓存，供 `--add-data` 打进二进制，保证离线可用。"""
    if dry_run:
        # dry-run 不落盘，避免污染工作区
        print(
            f"[build_sidecar] (dry-run) 预热 tiktoken {TIKTOKEN_ENCODING} 缓存 → "
            f"{TIKTOKEN_CACHE_DIR}"
        )
        return TIKTOKEN_CACHE_DIR

    TIKTOKEN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    # backend/cleaner.py 会优先使用 $TIKTOKEN_CACHE_DIR 或 sys._MEIPASS/tiktoken_cache
    os.environ["TIKTOKEN_CACHE_DIR"] = str(TIKTOKEN_CACHE_DIR)

    try:
        import tiktoken
    except ImportError as exc:  # pragma: no cover - 环境缺依赖时给出明确提示
        raise SystemExit(
            "[build_sidecar] 缺少 tiktoken，请先执行: "
            f"{Path(sys.executable).name} -m pip install -r requirements.txt"
        ) from exc

    print(
        f"[build_sidecar] 预热 tiktoken 缓存 {TIKTOKEN_ENCODING} → {TIKTOKEN_CACHE_DIR}"
    )
    encoding = tiktoken.get_encoding(TIKTOKEN_ENCODING)
    encoding.encode("ContextPack 离线分词缓存预热", disallowed_special=())

    cached = sorted(p.name for p in TIKTOKEN_CACHE_DIR.iterdir() if p.is_file())
    if not cached:
        raise SystemExit(f"[build_sidecar] tiktoken 缓存目录为空: {TIKTOKEN_CACHE_DIR}")
    print(f"[build_sidecar] 缓存就绪，共 {len(cached)} 个文件")
    return TIKTOKEN_CACHE_DIR


def pyinstaller_command(target: str, cache_dir: Path) -> List[str]:
    """拼装 PyInstaller 命令行（跨平台 add-data 分隔符不同：Windows 用 `;`）。"""
    separator = ";" if is_windows_target(target) else ":"
    command: List[str] = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--noconfirm",
        "--clean",
        "--name",
        SIDECAR_NAME,
        "--distpath",
        str(DIST_DIR),
        "--workpath",
        str(BUILD_DIR),
        "--specpath",
        str(BUILD_DIR),
        "--paths",
        str(ROOT),
        "--add-data",
        f"{cache_dir}{separator}tiktoken_cache",
    ]
    for flag, value in COLLECT_FLAGS:
        command.extend([flag, value])
    for module in HIDDEN_IMPORTS:
        command.extend(["--hidden-import", module])
    if is_windows_target(target):
        # Windows 下隐藏命令行黑框（父进程通过管道读取 stdout 时仍可拿到就绪行）
        command.append("--noconsole")
    command.append(str(BACKEND_ENTRY))
    return command


def run_command(command: List[str]) -> None:
    print(f"[build_sidecar] $ {shlex.join(command)}", flush=True)
    subprocess.run(command, cwd=str(ROOT), check=True)


def stage_binary(built: Path, staged: Path) -> Path:
    """把 PyInstaller 产物复制为 Tauri externalBin 约定的文件名。"""
    if not built.is_file():
        raise SystemExit(f"[build_sidecar] 未找到 PyInstaller 产物: {built}")
    staged.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(built, staged)
    if os.name != "nt":
        staged.chmod(0o755)
    return staged


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="构建 ContextPack Sidecar（PyInstaller onefile）"
    )
    parser.add_argument(
        "--target",
        default=None,
        help="Rust target triple（默认按当前平台自动探测）",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只打印将执行的命令，不实际打包",
    )
    args = parser.parse_args(argv)

    target = args.target.strip() if args.target else detect_target()
    if target not in SUPPORTED_TARGETS:
        print(
            f"[build_sidecar] 警告：未登记的 target triple `{target}`，仍按平台特征继续",
            file=sys.stderr,
        )
    if not BACKEND_ENTRY.is_file():
        raise SystemExit(f"[build_sidecar] 找不到 Sidecar 入口: {BACKEND_ENTRY}")

    label = SUPPORTED_TARGETS.get(target, "未知平台")
    print(
        f"[build_sidecar] 当前环境: {platform.system()} {platform.machine()} "
        f"→ target: {target} ({label})"
    )

    cache_dir = warm_tiktoken_cache(args.dry_run)
    command = pyinstaller_command(target, cache_dir)
    built, staged = artifact_paths(target)

    if args.dry_run:
        print("[build_sidecar] (dry-run) PyInstaller 命令:")
        print(f"  {shlex.join(command)}")
        print(f"[build_sidecar] (dry-run) 产物复制: {built} → {staged}")
        if not is_windows_target(target):
            print(f"[build_sidecar] (dry-run) chmod +x {staged}")
        print("[build_sidecar] (dry-run) 未执行任何实际打包操作")
        return 0

    if importlib.util.find_spec("PyInstaller") is None:
        raise SystemExit(
            "[build_sidecar] 缺少 PyInstaller，请先执行: "
            f"{Path(sys.executable).name} -m pip install pyinstaller"
        )

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    run_command(command)

    staged = stage_binary(built, staged)
    size_mb = staged.stat().st_size / (1024 * 1024)
    print(f"[build_sidecar] 已就绪: {staged} ({size_mb:.1f} MB)")
    return 0


def _configure_stdio() -> None:
    """在 Windows（默认 cp1252）等非 UTF-8 终端下安全启用 UTF-8 输出。"""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


if __name__ == "__main__":
    _configure_stdio()
    raise SystemExit(main())
