"""
ContextPack 离线卡密授权校验（Ed25519）。
公钥由 scripts/keygen.py --init-keys --write-public 自动写入。
"""

from __future__ import annotations

import base64
import json
import os
import sys
import time
from datetime import date
from pathlib import Path
from typing import Any, Dict, Optional

TRIAL_DAILY_LIMIT = 3
TRIAL_MAX_ITEMS = TRIAL_DAILY_LIMIT
TRIAL_LIMIT_MESSAGE = (
    "免费体验版每天最多处理 3 份文件/网页，请激活早鸟永久买断卡密解锁无限批量处理"
)
LICENSE_PREFIX = "CP1-"
VALID_PLANS = ("earlybird", "pro")

# 由 scripts/keygen.py --init-keys --write-public 自动替换
PUBLIC_KEY_B64 = "xtvoZ9W1AinT1Ifm3cDuil8rCkTR_ndcxwA8utfv4B4"
def get_app_data_dir() -> Path:
    """跨平台应用数据目录，优先读取 CONTEXTPACK_DATA_DIR 环境变量。"""
    override = os.environ.get("CONTEXTPACK_DATA_DIR", "").strip()
    if override:
        base = Path(override).expanduser()
    elif sys.platform.startswith("win"):
        appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        base = Path(appdata) / "ContextPack"
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support" / "ContextPack"
    else:
        base = Path.home() / ".local" / "share" / "ContextPack"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _license_file_path() -> Path:
    return get_app_data_dir() / "license.json"


def _trial_usage_file_path() -> Path:
    return get_app_data_dir() / "trial_usage.json"


def get_trial_usage() -> Dict[str, Any]:
    """读取本机当日免费额度使用情况（按自然日自动重置）。"""
    today = date.today().isoformat()
    used = 0
    path = _trial_usage_file_path()
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("date") == today:
                raw_used = int(data.get("used", 0) or 0)
                used = max(0, raw_used)
        except Exception:
            used = 0
    remaining = max(0, TRIAL_DAILY_LIMIT - used)
    return {
        "date": today,
        "limit": TRIAL_DAILY_LIMIT,
        "used": used,
        "remaining": remaining,
    }


def consume_trial_quota(count: int) -> Dict[str, Any]:
    """扣减当日免费额度并原子落盘，返回最新用量。"""
    n = max(0, int(count or 0))
    usage = get_trial_usage()
    if n == 0:
        return usage
    new_used = usage["used"] + n
    record = {"date": usage["date"], "used": new_used}
    path = _trial_usage_file_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return {
        "date": usage["date"],
        "limit": TRIAL_DAILY_LIMIT,
        "used": new_used,
        "remaining": max(0, TRIAL_DAILY_LIMIT - new_used),
    }


def _b64decode(value: str) -> bytes:
    value = value.strip()
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def _load_public_key():
    raw = (PUBLIC_KEY_B64 or "").strip()
    if not raw:
        raise ValueError(
            "内置公钥未初始化，请先运行 scripts/keygen.py --init-keys --write-public"
        )
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except Exception as exc:  # pragma: no cover
        raise ValueError("缺少 cryptography 依赖，无法校验授权") from exc
    try:
        return Ed25519PublicKey.from_public_bytes(_b64decode(raw))
    except Exception as exc:
        raise ValueError("内置公钥格式无效，无法校验授权") from exc


def verify_license_key(license_key: str) -> Dict[str, Any]:
    """校验卡密签名、格式与有效期，返回载荷字典；失败抛出 ValueError。"""
    key = (license_key or "").strip()
    if not key:
        raise ValueError("卡密不能为空")
    if not key.startswith(LICENSE_PREFIX):
        raise ValueError("卡密格式不正确（应以 CP1- 开头）")

    body = key[len(LICENSE_PREFIX) :]
    if "." not in body:
        raise ValueError("卡密格式不正确（缺少签名段）")
    payload_b64, sig_b64 = body.split(".", 1)
    if not payload_b64 or not sig_b64:
        raise ValueError("卡密格式不正确")

    try:
        signature = _b64decode(sig_b64)
    except Exception as exc:
        raise ValueError("卡密签名编码无效") from exc

    public_key = _load_public_key()
    try:
        public_key.verify(signature, payload_b64.encode("ascii"))
    except Exception as exc:
        raise ValueError("卡密签名校验失败") from exc

    try:
        payload = json.loads(_b64decode(payload_b64).decode("utf-8"))
    except Exception as exc:
        raise ValueError("卡密载荷解析失败") from exc

    if not isinstance(payload, dict) or payload.get("v") != 1:
        raise ValueError("卡密版本不受支持")
    if not isinstance(payload.get("id"), str) or not payload["id"].strip():
        raise ValueError("卡密缺少有效编号")
    if payload.get("plan") not in VALID_PLANS:
        raise ValueError("卡密套餐类型无效")
    exp = payload.get("exp", 0)
    if isinstance(exp, bool) or not isinstance(exp, (int, float)) or exp < 0:
        raise ValueError("卡密有效期字段无效")
    if exp > 0 and time.time() > float(exp):
        raise ValueError("卡密已过期")
    return payload


def _inactive_status(message: Optional[str] = None) -> Dict[str, Any]:
    usage = get_trial_usage()
    return {
        "active": False,
        "plan": "trial",
        "id": None,
        "license_id": None,
        "exp": None,
        "expires_at": None,
        "permanent": False,
        "activated_at": None,
        "trial_max_items": TRIAL_DAILY_LIMIT,
        "trial_daily_limit": usage["limit"],
        "trial_used_today": usage["used"],
        "trial_remaining_today": usage["remaining"],
        "message": message or f"免费体验版：每天最多处理 {TRIAL_DAILY_LIMIT} 份文件（今日剩余 {usage['remaining']} 份）",
    }


def get_license_status() -> Dict[str, Any]:
    """读取本地 license.json 并实时验证签名/有效期。"""
    path = _license_file_path()
    if not path.exists():
        return _inactive_status()

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return _inactive_status("本地授权文件损坏，请重新激活")

    key = ""
    if isinstance(data, dict):
        key = data.get("license_key") or data.get("key") or ""
    if not isinstance(key, str) or not key.strip():
        return _inactive_status("未激活")

    try:
        payload = verify_license_key(key)
    except ValueError as exc:
        return _inactive_status(f"授权无效：{exc}")

    exp = int(payload.get("exp", 0) or 0)
    permanent = exp == 0
    activated_at = data.get("activated_at") if isinstance(data, dict) else None
    plan = payload["plan"]
    return {
        "active": True,
        "plan": plan,
        "id": payload["id"],
        "license_id": payload["id"],
        "exp": exp,
        "expires_at": None if permanent else exp,
        "permanent": permanent,
        "activated_at": activated_at,
        "trial_max_items": TRIAL_DAILY_LIMIT,
        "trial_daily_limit": TRIAL_DAILY_LIMIT,
        "trial_used_today": 0,
        "trial_remaining_today": TRIAL_DAILY_LIMIT,
        "message": f"已激活 {plan} 授权（{'永久有效' if permanent else '限时有效'}）",
    }


def activate_license(license_key: str) -> Dict[str, Any]:
    """验证并持久化卡密，返回最新授权状态。"""
    key = (license_key or "").strip()
    payload = verify_license_key(key)
    record = {
        "license_key": key,
        "payload": payload,
        "activated_at": int(time.time()),
    }
    path = _license_file_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return get_license_status()


def clear_license() -> Dict[str, Any]:
    """清除本地激活记录，返回未激活状态。"""
    path = _license_file_path()
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass
    return get_license_status()
