"""
ContextPack 自定义脱敏规则持久化（custom_redact.json）。
规则结构：{id, term, replacement, is_regex, enabled}
"""

from __future__ import annotations

import json
import os
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List

from backend.license import get_app_data_dir

DEFAULT_CUSTOM_REPLACEMENT = "[已脱敏_自定义]"


def _rules_path() -> Path:
    return get_app_data_dir() / "custom_redact.json"


def normalize_rules(rules: Any) -> List[Dict[str, Any]]:
    """校验并规范化规则列表；空 term 被过滤，非法正则抛 ValueError。"""
    if rules is None:
        return []
    if isinstance(rules, dict) and "rules" in rules:
        rules = rules["rules"]
    if not isinstance(rules, list):
        raise ValueError("脱敏规则必须是数组")

    normalized: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, raw in enumerate(rules):
        if not isinstance(raw, dict):
            raise ValueError(f"第 {idx + 1} 条脱敏规则格式无效")
        term = raw.get("term", "")
        if not isinstance(term, str):
            raise ValueError(f"第 {idx + 1} 条脱敏规则的 term 必须是字符串")
        term = term.strip()
        if not term:
            continue

        is_regex = bool(raw.get("is_regex", False))
        enabled = bool(raw.get("enabled", True))
        replacement = raw.get("replacement", DEFAULT_CUSTOM_REPLACEMENT)
        if replacement is None:
            replacement = ""
        if not isinstance(replacement, str):
            raise ValueError(f"第 {idx + 1} 条脱敏规则的 replacement 必须是字符串")

        if is_regex:
            try:
                re.compile(term)
            except re.error as exc:
                raise ValueError(
                    f"第 {idx + 1} 条脱敏规则的正则表达式无效：{exc}"
                ) from exc

        rule_id = raw.get("id")
        if not isinstance(rule_id, str) or not rule_id.strip():
            rule_id = "cr_" + uuid.uuid4().hex[:8]
        rule_id = rule_id.strip()
        while rule_id in seen_ids:
            rule_id = "cr_" + uuid.uuid4().hex[:8]
        seen_ids.add(rule_id)

        normalized.append(
            {
                "id": rule_id,
                "term": term,
                "replacement": replacement,
                "is_regex": is_regex,
                "enabled": enabled,
            }
        )
    return normalized


def load_rules() -> List[Dict[str, Any]]:
    path = _rules_path()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    try:
        return normalize_rules(data)
    except ValueError:
        return []


def save_rules(rules: Any) -> List[Dict[str, Any]]:
    normalized = normalize_rules(rules)
    path = _rules_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)
    return normalized
