"""按源文件格式原位脱敏导出。

复用 backend.cleaner 的脱敏规则，保留原始排版与文件后缀：
.docx / .xlsx / .pptx / .txt / .md / .markdown / .csv / .html / .htm / .json / .xml / .log
"""

from __future__ import annotations

import io
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from backend.cleaner import redact_pii

SUPPORTED_ORIGINAL_EXTS = {
    ".docx",
    ".xlsx",
    ".pptx",
    ".txt",
    ".md",
    ".markdown",
    ".csv",
    ".html",
    ".htm",
    ".json",
    ".xml",
    ".log",
}

_UNSUPPORTED_MESSAGE = "当前文件格式暂不支持原格式回写，请使用「导出 .md」获取脱敏文本"

_MEDIA_TYPES = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
}


def _merge_hits(total: Dict[str, int], hits: Dict[str, int]) -> None:
    for key, count in (hits or {}).items():
        if count:
            total[key] = total.get(key, 0) + int(count)


def _redact_custom_only(
    text: str, custom_rules: Optional[List[Dict[str, Any]]] = None
) -> Tuple[str, Dict[str, int]]:
    """仅应用自定义规则（用于关闭内置 PII 规则时）。"""
    counts: Dict[str, int] = {}
    cleaned = text
    active_rules = [
        r
        for r in (custom_rules or [])
        if isinstance(r, dict)
        and r.get("enabled", True)
        and isinstance(r.get("term"), str)
        and r.get("term", "").strip()
    ]

    literal_rules = [r for r in active_rules if not r.get("is_regex", False)]
    literal_rules.sort(key=lambda r: len(str(r["term"])), reverse=True)
    for rule in literal_rules:
        term = str(rule["term"])
        replacement = rule.get("replacement", "")
        replacement = "" if replacement is None else str(replacement)
        hits = cleaned.count(term)
        if hits > 0:
            cleaned = cleaned.replace(term, replacement)
            key = f"custom:{term}"
            counts[key] = counts.get(key, 0) + hits

    for rule in active_rules:
        if not rule.get("is_regex", False):
            continue
        term = str(rule["term"])
        replacement = rule.get("replacement", "")
        replacement = "" if replacement is None else str(replacement)
        try:
            pattern = re.compile(term)
        except re.error:
            continue
        cleaned, hits = pattern.subn(lambda _m, rep=replacement: rep, cleaned)
        if hits > 0:
            key = f"custom_regex:{term}"
            counts[key] = counts.get(key, 0) + hits
    return cleaned, counts


def _redact_text(
    text: str,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
) -> Tuple[str, Dict[str, int]]:
    if not text:
        return text, {}
    if enable_pii:
        return redact_pii(text, custom_rules)
    return _redact_custom_only(text, custom_rules)


def _redact_paragraph(
    paragraph: Any,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> None:
    """安全脱敏段落：优先单 run 替换保留样式，跨 run 时合并到首个 run。"""
    runs = list(paragraph.runs)
    if not runs:
        return
    original = "".join(run.text or "" for run in runs)
    if not original:
        return
    redacted, hits = _redact_text(original, enable_pii, custom_rules)
    if redacted == original:
        return
    _merge_hits(totals, hits)

    per_run_texts: List[str] = []
    changed = False
    for run in runs:
        old = run.text or ""
        new, _ = _redact_text(old, enable_pii, custom_rules)
        per_run_texts.append(new)
        if new != old:
            changed = True

    if changed and "".join(per_run_texts) == redacted:
        for run, new in zip(runs, per_run_texts):
            if new != (run.text or ""):
                run.text = new
        return

    runs[0].text = redacted
    for run in runs[1:]:
        if run.text:
            run.text = ""


def _redact_docx_table(
    table: Any,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> None:
    for row in table.rows:
        for cell in row.cells:
            for paragraph in cell.paragraphs:
                _redact_paragraph(paragraph, enable_pii, custom_rules, totals)
            for nested in cell.tables:
                _redact_docx_table(nested, enable_pii, custom_rules, totals)


def _redact_docx_container(
    container: Any,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> None:
    for paragraph in container.paragraphs:
        _redact_paragraph(paragraph, enable_pii, custom_rules, totals)
    for table in container.tables:
        _redact_docx_table(table, enable_pii, custom_rules, totals)


def _redact_docx(
    raw_bytes: bytes,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> bytes:
    from docx import Document

    doc = Document(io.BytesIO(raw_bytes))
    for paragraph in doc.paragraphs:
        _redact_paragraph(paragraph, enable_pii, custom_rules, totals)
    for table in doc.tables:
        _redact_docx_table(table, enable_pii, custom_rules, totals)
    for section in doc.sections:
        _redact_docx_container(section.header, enable_pii, custom_rules, totals)
        _redact_docx_container(section.footer, enable_pii, custom_rules, totals)
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def _redact_xlsx(
    raw_bytes: bytes,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> bytes:
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(raw_bytes))
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                value = cell.value
                if isinstance(value, str) and not value.startswith("="):
                    redacted, hits = _redact_text(value, enable_pii, custom_rules)
                    if redacted != value:
                        cell.value = redacted
                        _merge_hits(totals, hits)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _redact_pptx_shape(
    shape: Any,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> None:
    if getattr(shape, "has_text_frame", False):
        for paragraph in shape.text_frame.paragraphs:
            _redact_paragraph(paragraph, enable_pii, custom_rules, totals)
    if getattr(shape, "has_table", False):
        for row in shape.table.rows:
            for cell in row.cells:
                for paragraph in cell.text_frame.paragraphs:
                    _redact_paragraph(paragraph, enable_pii, custom_rules, totals)
    nested_shapes = getattr(shape, "shapes", None)
    if nested_shapes is not None:
        for nested in nested_shapes:
            _redact_pptx_shape(nested, enable_pii, custom_rules, totals)


def _redact_pptx(
    raw_bytes: bytes,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> bytes:
    from pptx import Presentation

    prs = Presentation(io.BytesIO(raw_bytes))
    for slide in prs.slides:
        for shape in slide.shapes:
            _redact_pptx_shape(shape, enable_pii, custom_rules, totals)
    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()


def _decode_text(raw_bytes: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw_bytes.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _redact_plain_text(
    raw_bytes: bytes,
    enable_pii: bool,
    custom_rules: Optional[List[Dict[str, Any]]],
    totals: Dict[str, int],
) -> bytes:
    text = _decode_text(raw_bytes)
    redacted, hits = _redact_text(text, enable_pii, custom_rules)
    _merge_hits(totals, hits)
    return redacted.encode("utf-8")


def redact_original_file(
    filename: str,
    raw_bytes: bytes,
    enable_pii: bool = True,
    custom_rules: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[bytes, str, str, Dict[str, int]]:
    """按源文件格式原位脱敏，返回 (bytes, 输出文件名, media_type, 命中统计)。"""
    base_name = re.split(r"[\\/]", str(filename or "untitled"))[-1] or "untitled"
    ext = Path(base_name).suffix
    ext_lower = ext.lower()
    if ext_lower not in SUPPORTED_ORIGINAL_EXTS:
        raise ValueError(_UNSUPPORTED_MESSAGE)

    stem = base_name[: -len(ext)] if ext else base_name
    output_filename = f"{stem}_脱敏{ext}"
    media_type = _MEDIA_TYPES.get(ext_lower, "application/octet-stream")
    totals: Dict[str, int] = {}

    if ext_lower == ".docx":
        out_bytes = _redact_docx(raw_bytes, enable_pii, custom_rules, totals)
    elif ext_lower == ".xlsx":
        out_bytes = _redact_xlsx(raw_bytes, enable_pii, custom_rules, totals)
    elif ext_lower == ".pptx":
        out_bytes = _redact_pptx(raw_bytes, enable_pii, custom_rules, totals)
    else:
        out_bytes = _redact_plain_text(raw_bytes, enable_pii, custom_rules, totals)

    return out_bytes, output_filename, media_type, totals
