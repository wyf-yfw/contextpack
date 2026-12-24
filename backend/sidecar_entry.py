"""
ContextPack Sidecar 入口（供 Tauri / 桌面壳启动）。
用法：
  python backend/sidecar_entry.py [--host 127.0.0.1] [--port 0] [--watch-stdin]

就绪后在 stdout 打印一行：
  CONTEXTPACK_READY {"host":"127.0.0.1","port":<PORT>,"version":"1.0.0"}
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import threading
import time
from pathlib import Path
from typing import List, Optional

VERSION = "1.0.0"

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _pick_port(host: str, requested_port: int) -> int:
    if requested_port > 0:
        return requested_port
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def _watch_stdin(server) -> None:
    """Tauri 退出导致 stdin 关闭（EOF）时，优雅关闭 uvicorn，避免孤儿进程。"""
    stdin = sys.stdin
    if stdin is None:
        # --noconsole 下 stdin 可能不存在，不能据此误杀进程。
        return
    try:
        while True:
            line = stdin.readline()
            if line == "":
                break
    except Exception:
        return
    server.should_exit = True


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="ContextPack local sidecar")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认 127.0.0.1")
    parser.add_argument(
        "--port", type=int, default=0, help="监听端口，默认 0 自动选择空闲端口"
    )
    parser.add_argument(
        "--watch-stdin",
        action="store_true",
        help="监控 stdin，读到 EOF 后干净退出",
    )
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)

    # Windows PyInstaller --noconsole 下标准流可能为 None，
    # uvicorn 日志 formatter 会调用 isatty()，必须先用 devnull 兜底。
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")

    try:
        port = _pick_port(args.host, args.port)
    except OSError as exc:
        print(f"无法绑定本地端口：{exc}", file=sys.stderr, flush=True)
        return 1

    import uvicorn

    from backend.main import app

    config = uvicorn.Config(
        app,
        host=args.host,
        port=port,
        log_level="warning",
        access_log=False,
    )
    server = uvicorn.Server(config)

    if args.watch_stdin:
        threading.Thread(
            target=_watch_stdin,
            args=(server,),
            name="contextpack-stdin-watch",
            daemon=True,
        ).start()

    def _announce_ready() -> None:
        while not server.started and not server.should_exit:
            time.sleep(0.02)
        if server.started:
            payload = {"host": args.host, "port": port, "version": VERSION}
            try:
                if sys.stdout is not None:
                    print(
                        "CONTEXTPACK_READY "
                        + json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                        flush=True,
                    )
            except Exception:
                pass

    threading.Thread(
        target=_announce_ready,
        name="contextpack-ready-announce",
        daemon=True,
    ).start()

    try:
        server.run()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
