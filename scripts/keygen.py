#!/usr/bin/env python3
"""
ContextPack Ed25519 离线卡密工具。

用法：
  python scripts/keygen.py --init-keys [--write-public]
  python scripts/keygen.py --count 10 --plan earlybird --prefix EB --out licenses.txt
  python scripts/keygen.py --verify CP1-...
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import secrets
import string
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

PRIVATE_KEY_PATH = ROOT / ".secrets" / "contextpack_private.pem"
LICENSE_PY_PATH = ROOT / "backend" / "license.py"
LICENSE_PREFIX = "CP1-"


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _init_keys() -> str:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    PRIVATE_KEY_PATH.parent.mkdir(parents=True, exist_ok=True)
    private_key = Ed25519PrivateKey.generate()
    pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    PRIVATE_KEY_PATH.write_bytes(pem)
    try:
        os.chmod(PRIVATE_KEY_PATH, 0o600)
    except OSError:
        pass

    public_key = private_key.public_key()
    pub_raw = public_key.public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    pub_b64 = _b64e(pub_raw)
    print(f"已生成私钥：{PRIVATE_KEY_PATH}")
    print(f"PUBLIC_KEY_B64={pub_b64}")
    return pub_b64


def _load_private_key():
    from cryptography.hazmat.primitives import serialization

    if not PRIVATE_KEY_PATH.exists():
        raise FileNotFoundError(
            f"未找到私钥 {PRIVATE_KEY_PATH}，请先运行：python scripts/keygen.py --init-keys"
        )
    return serialization.load_pem_private_key(PRIVATE_KEY_PATH.read_bytes(), password=None)


def _public_b64_from_private(private_key) -> str:
    from cryptography.hazmat.primitives import serialization

    raw = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return _b64e(raw)


def _write_public_to_license(pub_b64: str) -> None:
    content = LICENSE_PY_PATH.read_text(encoding="utf-8")
    pattern = re.compile(r'^PUBLIC_KEY_B64\s*=\s*".*"\s*$', re.MULTILINE)
    replacement = f'PUBLIC_KEY_B64 = "{pub_b64}"'
    if pattern.search(content):
        updated = pattern.sub(replacement, content, count=1)
    else:
        updated = content.rstrip() + "\n" + replacement + "\n"
    LICENSE_PY_PATH.write_text(updated, encoding="utf-8")
    print(f"已写入公钥到 {LICENSE_PY_PATH}")


def _random_suffix(length: int = 4) -> str:
    alphabet = string.ascii_uppercase + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _generate_keys(count: int, plan: str, prefix: str) -> list[str]:
    private_key = _load_private_key()
    keys: list[str] = []
    seen_ids: set[str] = set()
    for _ in range(count):
        item_id = f"{prefix}-{_random_suffix(4)}"
        while item_id in seen_ids:
            item_id = f"{prefix}-{_random_suffix(4)}"
        seen_ids.add(item_id)
        payload = {"v": 1, "id": item_id, "plan": plan, "exp": 0}
        payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        payload_b64 = _b64e(payload_json.encode("utf-8"))
        signature = private_key.sign(payload_b64.encode("ascii"))
        sig_b64 = _b64e(signature)
        keys.append(f"{LICENSE_PREFIX}{payload_b64}.{sig_b64}")
    return keys


def _verify_key(key: str) -> int:
    from backend.license import verify_license_key

    try:
        payload = verify_license_key(key)
    except ValueError as exc:
        print(f"INVALID: {exc}", file=sys.stderr)
        return 1
    print("VALID")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="ContextPack Ed25519 离线卡密工具")
    parser.add_argument("--init-keys", action="store_true", help="生成新的 Ed25519 密钥对")
    parser.add_argument(
        "--write-public",
        action="store_true",
        help="将公钥写入 backend/license.py 的 PUBLIC_KEY_B64",
    )
    parser.add_argument("--count", type=int, default=0, help="批量生成卡密数量")
    parser.add_argument(
        "--plan",
        default="earlybird",
        choices=("earlybird", "pro"),
        help="卡密套餐类型",
    )
    parser.add_argument("--prefix", default="EB", help="卡密编号前缀")
    parser.add_argument("--out", default="", help="批量生成卡密输出文件")
    parser.add_argument("--verify", default="", help="验证一张卡密")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    did_work = False
    pub_b64 = ""

    if args.init_keys:
        did_work = True
        pub_b64 = _init_keys()
        if args.write_public:
            _write_public_to_license(pub_b64)
    elif args.write_public:
        did_work = True
        private_key = _load_private_key()
        pub_b64 = _public_b64_from_private(private_key)
        _write_public_to_license(pub_b64)

    if args.verify:
        did_work = True
        return _verify_key(args.verify)

    if args.count and args.count > 0:
        did_work = True
        keys = _generate_keys(args.count, args.plan, args.prefix)
        if args.out:
            out_path = Path(args.out)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text("\n".join(keys) + "\n", encoding="utf-8")
            print(f"已生成 {len(keys)} 张卡密：{out_path}")
        else:
            for key in keys:
                print(key)

    if not did_work:
        build_parser().print_help()
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
