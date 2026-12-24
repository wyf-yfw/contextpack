"""
ContextPack v0.1（国内版）— 本地文档清洗、中文隐私脱敏、网页抓取与分片引擎
严格采用商用友好开源协议：MarkItDown (MIT) + Crawl4AI (Apache-2.0) + tiktoken (MIT)
"""

from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import socket
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlsplit

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_URL_RESPONSE_BYTES = 10 * 1024 * 1024
URL_FETCH_TIMEOUT_SECONDS = 15
CRAWL4AI_TIMEOUT_SECONDS = 20


def _setup_tiktoken_cache() -> None:
    """离线 tiktoken 缓存目录探测：PyInstaller 包内优先，其次项目 backend 目录。"""
    if os.environ.get("TIKTOKEN_CACHE_DIR"):
        return
    candidates: List[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "tiktoken_cache")
    candidates.append(Path(__file__).resolve().parent / "tiktoken_cache")
    for candidate in candidates:
        if candidate.is_dir():
            os.environ["TIKTOKEN_CACHE_DIR"] = str(candidate)
            return


_setup_tiktoken_cache()

try:
    import tiktoken

    _ENCODING = tiktoken.get_encoding("cl100k_base")
except Exception:
    _ENCODING = None

try:
    from markitdown import MarkItDown

    _MARKITDOWN = MarkItDown()
except Exception:
    _MARKITDOWN = None


# ---------------------------------------------------------------------------
# 1. 本地中文 + 通用正则隐私脱敏器（0 联网）
# ---------------------------------------------------------------------------
PII_PATTERNS: List[Tuple[str, re.Pattern, str]] = [
    (
        "api_key",
        re.compile(
            r"\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{35})\b"
        ),
        "[已脱敏_密钥]",
    ),
    (
        "email",
        re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
        "[已脱敏_邮箱]",
    ),
    (
        "cn_id_card",
        re.compile(
            r"(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)"
        ),
        "[已脱敏_身份证号]",
    ),
    (
        "bank_card",
        re.compile(r"(?<!\d)(?:62|4\d|5[1-5])\d{14,17}(?!\d)"),
        "[已脱敏_银行卡]",
    ),
    (
        "cn_mobile",
        re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"),
        "[已脱敏_手机号]",
    ),
    (
        "ipv4",
        re.compile(
            r"(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}"
            r"(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.])"
        ),
        "[已脱敏_IP]",
    ),
]


def redact_pii(
    text: str, custom_rules: Optional[List[Dict]] = None
) -> Tuple[str, Dict[str, int]]:
    """优先应用自定义脱敏规则，再本地脱敏手机号、身份证、银行卡、邮箱、IP 与 API 密钥。"""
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

    # 非正则自定义规则：按 term 长度降序做字面替换，避免短词抢先命中
    literal_rules = [r for r in active_rules if not r.get("is_regex", False)]
    literal_rules.sort(key=lambda r: len(str(r["term"])), reverse=True)
    for rule in literal_rules:
        term = str(rule["term"])
        replacement = rule.get("replacement", "")
        if replacement is None:
            replacement = ""
        replacement = str(replacement)
        hits = cleaned.count(term)
        if hits > 0:
            cleaned = cleaned.replace(term, replacement)
            key = f"custom:{term}"
            counts[key] = counts.get(key, 0) + hits

    # 正则自定义规则
    for rule in active_rules:
        if not rule.get("is_regex", False):
            continue
        term = str(rule["term"])
        replacement = rule.get("replacement", "")
        if replacement is None:
            replacement = ""
        replacement = str(replacement)
        try:
            pattern = re.compile(term)
        except re.error:
            continue
        cleaned, hits = pattern.subn(lambda _m, rep=replacement: rep, cleaned)
        if hits > 0:
            key = f"custom_regex:{term}"
            counts[key] = counts.get(key, 0) + hits

    # 内置 6 类 PII 规则
    for label, pattern, replacement in PII_PATTERNS:
        cleaned, n = pattern.subn(replacement, cleaned)
        if n > 0:
            counts[label] = counts.get(label, 0) + n
    return cleaned, counts


# ---------------------------------------------------------------------------
# 2. Token 统计与 Markdown 规范化 / 智能分片
# ---------------------------------------------------------------------------
def count_tokens(text: str) -> int:
    if not text:
        return 0
    if _ENCODING is not None:
        return len(_ENCODING.encode(text, disallowed_special=()))
    return max(1, int(len(text) * 0.65))


def normalize_markdown(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    lines = [line.rstrip() for line in text.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


_FENCE_OPEN_RE = re.compile(r"^\s*(`{3,}|~{3,})")
_TABLE_LINE_RE = re.compile(r"^\s*\|.*\|\s*$")


def _is_fence_close(line: str, fence_char: str, fence_len: int) -> bool:
    return (
        re.match(
            r"^\s*" + re.escape(fence_char) + "{" + str(fence_len) + r",}\s*$", line
        )
        is not None
    )


def _split_markdown_blocks(text: str) -> List[str]:
    """将 Markdown 拆成原子块：围栏代码块、连续表格行、普通段落。"""
    lines = text.split("\n")
    blocks: List[str] = []
    normal: List[str] = []

    def flush_normal() -> None:
        nonlocal normal
        if normal:
            block = "\n".join(normal).strip("\n")
            if block.strip():
                blocks.append(block)
            normal = []

    i = 0
    n = len(lines)
    while i < n:
        line = lines[i]
        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match:
            flush_normal()
            fence_token = fence_match.group(1)
            fence_char = fence_token[0]
            fence_len = len(fence_token)
            fence_lines = [line]
            i += 1
            while i < n:
                fence_lines.append(lines[i])
                if _is_fence_close(lines[i], fence_char, fence_len):
                    i += 1
                    break
                i += 1
            blocks.append("\n".join(fence_lines))
            continue

        if _TABLE_LINE_RE.match(line):
            flush_normal()
            table_lines = [line]
            i += 1
            while i < n and _TABLE_LINE_RE.match(lines[i]):
                table_lines.append(lines[i])
                i += 1
            blocks.append("\n".join(table_lines))
            continue

        if not line.strip():
            flush_normal()
            i += 1
            continue

        normal.append(line)
        i += 1

    flush_normal()
    return blocks


def _take_prefix_by_tokens(text: str, max_tokens: int) -> Tuple[str, str]:
    """返回不超过 max_tokens 的最长前缀与剩余部分（至少推进 1 个字符）。"""
    if not text:
        return "", ""
    if count_tokens(text) <= max_tokens:
        return text, ""
    lo, hi = 1, len(text)
    best = 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if count_tokens(text[:mid]) <= max_tokens:
            best = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return text[:best], text[best:]


def _tail_by_tokens(text: str, max_tokens: int) -> str:
    """返回不超过 max_tokens 的最长后缀，用于 chunk overlap。"""
    if not text or max_tokens <= 0:
        return ""
    if count_tokens(text) <= max_tokens:
        return text
    lo, hi = 0, len(text)
    while lo < hi:
        mid = (lo + hi) // 2
        if count_tokens(text[mid:]) <= max_tokens:
            hi = mid
        else:
            lo = mid + 1
    return text[lo:]


def _split_overlong_block(block: str, max_tokens: int) -> List[str]:
    """超长原子块按行 / 句子 / 字符安全拆分，确保每片依据 count_tokens 不超限。"""
    units: List[str] = []
    for line in block.split("\n"):
        if line == "":
            units.append("")
            continue
        if count_tokens(line) <= max_tokens:
            units.append(line)
            continue
        sentence_parts = [
            p
            for p in re.split(r"(?<=[。！？!?；;])|(?<=\.)\s+", line)
            if p
        ]
        if len(sentence_parts) <= 1:
            sentence_parts = [line]
        for sentence in sentence_parts:
            if count_tokens(sentence) <= max_tokens:
                units.append(sentence)
                continue
            rest = sentence
            while rest:
                prefix, rest = _take_prefix_by_tokens(rest, max_tokens)
                if not prefix:
                    prefix, rest = rest[:1], rest[1:]
                units.append(prefix)

    pieces: List[str] = []
    current: List[str] = []
    for unit in units:
        if unit == "":
            if current:
                current.append("")
            continue
        candidate = "\n".join(current + [unit])
        if current and count_tokens(candidate) > max_tokens:
            while current and current[-1] == "":
                current.pop()
            if current:
                pieces.append("\n".join(current))
            current = [unit]
        else:
            current.append(unit)
    while current and current[-1] == "":
        current.pop()
    if current:
        pieces.append("\n".join(current))
    return pieces


def _prepare_pieces(text: str, max_tokens: int) -> List[str]:
    pieces: List[str] = []
    for block in _split_markdown_blocks(text):
        if count_tokens(block) <= max_tokens:
            pieces.append(block)
        else:
            pieces.extend(_split_overlong_block(block, max_tokens))
    return pieces


def _chunk_texts(text: str, max_tokens: int, overlap_tokens: int = 0) -> List[str]:
    if not text:
        return []
    if max_tokens <= 0 or count_tokens(text) <= max_tokens:
        return [text]

    pieces = _prepare_pieces(text, max_tokens)
    if not pieces:
        return [text]

    use_overlap = overlap_tokens if 0 < overlap_tokens < max_tokens else 0
    chunks: List[str] = []
    current_parts: List[str] = []

    for piece in pieces:
        if not current_parts:
            current_parts = [piece]
            continue
        candidate = "\n\n".join(current_parts + [piece])
        if count_tokens(candidate) > max_tokens:
            chunk_text = "\n\n".join(current_parts)
            if chunk_text:
                chunks.append(chunk_text)
            if use_overlap:
                tail = _tail_by_tokens(chunk_text, use_overlap)
                if tail and count_tokens(tail + "\n\n" + piece) <= max_tokens:
                    current_parts = [tail, piece]
                else:
                    current_parts = [piece]
            else:
                current_parts = [piece]
        else:
            current_parts.append(piece)

    if current_parts:
        final = "\n\n".join(current_parts)
        if final:
            chunks.append(final)
    return chunks


def chunk_markdown(
    text: str, max_tokens: int = 4000, overlap_tokens: int = 0
) -> List[str]:
    return _chunk_texts(text, max_tokens, overlap_tokens)


def chunk_markdown_with_meta(
    text: str, max_tokens: int = 4000, overlap_tokens: int = 0
) -> List[Dict]:
    chunks = _chunk_texts(text, max_tokens, overlap_tokens)
    total = len(chunks)
    return [
        {
            "index": idx + 1,
            "total": total,
            "tokens": count_tokens(content),
            "chars": len(content),
            "content": content,
        }
        for idx, content in enumerate(chunks)
    ]


# ---------------------------------------------------------------------------
# 3. 本地文件解析（支持 UTF-8 / GB18030 与单文件容错隔离）
# ---------------------------------------------------------------------------
@dataclass
class ItemResult:
    source: str
    kind: str  # "file" | "url"
    status: str  # "ok" | "error"
    raw_bytes: int = 0
    clean_bytes: int = 0
    tokens: int = 0
    pii_hits: Dict[str, int] = field(default_factory=dict)
    markdown: str = ""
    error: Optional[str] = None


def _decode_text_bytes(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def convert_file_bytes(
    filename: str,
    data: bytes,
    enable_pii: bool = True,
    custom_rules: Optional[List[Dict]] = None,
) -> ItemResult:
    raw_bytes = len(data)
    suffix = Path(filename).suffix.lower()

    if raw_bytes > MAX_FILE_BYTES:
        return ItemResult(
            source=filename,
            kind="file",
            status="error",
            raw_bytes=raw_bytes,
            error=(
                f"文件大小 {raw_bytes / (1024 * 1024):.1f}MB 超过单文件上限 "
                f"{MAX_FILE_BYTES // (1024 * 1024)}MB，已跳过。"
            ),
        )

    if raw_bytes == 0:
        return ItemResult(
            source=filename,
            kind="file",
            status="error",
            raw_bytes=0,
            error="空文件（0 字节），已跳过。",
        )

    if suffix in {".md", ".txt", ".csv", ".json", ".yaml", ".yml", ".py", ".js", ".ts"}:
        text = _decode_text_bytes(data)
    else:
        if _MARKITDOWN is None:
            return ItemResult(
                source=filename,
                kind="file",
                status="error",
                raw_bytes=raw_bytes,
                error="未安装 MarkItDown，请先执行：pip install 'markitdown[all]'",
            )
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix or ".bin") as tmp:
                tmp.write(data)
                tmp_path = tmp.name
            res = _MARKITDOWN.convert(tmp_path)
            text = getattr(res, "text_content", "") or ""
        except Exception as exc:
            msg = str(exc)
            if "encrypt" in msg.lower() or "password" in msg.lower():
                msg = "检测到加密/受密码保护的 PDF，请先解除密码后重试。"
            return ItemResult(
                source=filename,
                kind="file",
                status="error",
                raw_bytes=raw_bytes,
                error=msg,
            )
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.unlink(tmp_path)

    cleaned = normalize_markdown(text)
    if not cleaned:
        hint = (
            "未提取到可选中文字（大概率为纯图片扫描件 PDF，v1.1 Pro 版将内置本地 OCR）。"
            if suffix == ".pdf"
            else "文件已解析，但未提取到有效文本。"
        )
        return ItemResult(
            source=filename,
            kind="file",
            status="error",
            raw_bytes=raw_bytes,
            error=hint,
        )

    pii_hits: Dict[str, int] = {}
    if enable_pii:
        cleaned, pii_hits = redact_pii(cleaned, custom_rules)

    return ItemResult(
        source=filename,
        kind="file",
        status="ok",
        raw_bytes=raw_bytes,
        clean_bytes=len(cleaned.encode("utf-8")),
        tokens=count_tokens(cleaned),
        pii_hits=pii_hits,
        markdown=cleaned,
    )


# ---------------------------------------------------------------------------
# 4. 本地网页抓取（SSRF 防护 + Crawl4AI 异步抓取 + 轻量降级）
# ---------------------------------------------------------------------------
def _is_forbidden_ip(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return True
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return _is_forbidden_ip(str(ip.ipv4_mapped))
    return bool(
        ip.is_loopback
        or ip.is_private
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
        or getattr(ip, "is_site_local", False)
    )


async def _validate_url_target(url: str) -> None:
    try:
        parts = urlsplit(url)
    except ValueError as exc:
        raise ValueError("网址格式无效") from exc
    if parts.scheme not in ("http", "https"):
        raise ValueError("网址必须以 http:// 或 https:// 开头")
    hostname = parts.hostname
    if not hostname:
        raise ValueError("网址缺少主机名")

    host = hostname.rstrip(".").lower()
    if host == "localhost" or host.endswith(".localhost"):
        raise ValueError("禁止抓取本机或内网地址（SSRF 防护）")

    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError as exc:
        raise ValueError("网址端口无效") from exc

    try:
        infos = await asyncio.to_thread(
            socket.getaddrinfo, host, port, 0, socket.SOCK_STREAM
        )
    except Exception as exc:
        raise ValueError(f"域名解析失败：{hostname}") from exc
    if not infos:
        raise ValueError(f"域名解析失败：{hostname}")

    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        address = str(sockaddr[0]).split("%")[0]
        if _is_forbidden_ip(address):
            raise ValueError("禁止抓取本机、内网或保留地址（SSRF 防护）")


async def crawl_url(
    url: str,
    enable_pii: bool = True,
    custom_rules: Optional[List[Dict]] = None,
) -> ItemResult:
    url = url.strip()
    if not url.startswith(("http://", "https://")):
        return ItemResult(
            source=url,
            kind="url",
            status="error",
            error="网址必须以 http:// 或 https:// 开头",
        )

    try:
        await _validate_url_target(url)
    except ValueError as exc:
        return ItemResult(
            source=url,
            kind="url",
            status="error",
            error=str(exc),
        )

    raw_html_len = 0
    md_text = ""

    try:
        from crawl4ai import AsyncWebCrawler  # type: ignore
    except ImportError:
        import urllib.request
        from bs4 import BeautifulSoup

        def _fetch() -> Tuple[int, str]:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "ContextPack/0.1 (Local AI Knowledge Packer)"},
            )
            with urllib.request.urlopen(req, timeout=URL_FETCH_TIMEOUT_SECONDS) as resp:
                html_bytes = resp.read(MAX_URL_RESPONSE_BYTES + 1)
            if len(html_bytes) > MAX_URL_RESPONSE_BYTES:
                raise ValueError("网页内容超过 10MB 上限，已中止抓取。")
            soup = BeautifulSoup(html_bytes, "html.parser")
            for tag in soup(["script", "style", "nav", "footer", "noscript"]):
                tag.decompose()
            return len(html_bytes), soup.get_text("\n")

        try:
            raw_html_len, md_text = await asyncio.to_thread(_fetch)
        except Exception as exc:
            return ItemResult(
                source=url,
                kind="url",
                status="error",
                error=f"基础抓取失败（动态网页请安装 crawl4ai）：{exc}",
            )
    except Exception as exc:
        return ItemResult(
            source=url,
            kind="url",
            status="error",
            error=str(exc),
        )
    else:
        try:
            async with AsyncWebCrawler(verbose=False) as crawler:
                try:
                    result = await asyncio.wait_for(
                        crawler.arun(url=url), timeout=CRAWL4AI_TIMEOUT_SECONDS
                    )
                except asyncio.TimeoutError:
                    return ItemResult(
                        source=url,
                        kind="url",
                        status="error",
                        error="Crawl4AI 抓取超时（20 秒），已中止。",
                    )
                if not result.success:
                    return ItemResult(
                        source=url,
                        kind="url",
                        status="error",
                        error=getattr(result, "error_message", None) or "Crawl4AI 抓取失败",
                    )
                raw_html_len = len((getattr(result, "html", "") or "").encode("utf-8"))
                if raw_html_len > MAX_URL_RESPONSE_BYTES:
                    return ItemResult(
                        source=url,
                        kind="url",
                        status="error",
                        raw_bytes=raw_html_len,
                        error="网页内容超过 10MB 上限，已跳过。",
                    )
                md_obj = getattr(result, "markdown", "")
                md_text = str(getattr(md_obj, "raw_markdown", md_obj) or "")
        except Exception as exc:
            return ItemResult(
                source=url,
                kind="url",
                status="error",
                error=str(exc),
            )

    cleaned = normalize_markdown(md_text)
    if not cleaned:
        return ItemResult(
            source=url,
            kind="url",
            status="error",
            raw_bytes=raw_html_len,
            error="页面已加载，但未提取到有效正文。",
        )

    pii_hits: Dict[str, int] = {}
    if enable_pii:
        cleaned, pii_hits = redact_pii(cleaned, custom_rules)

    return ItemResult(
        source=url,
        kind="url",
        status="ok",
        raw_bytes=raw_html_len,
        clean_bytes=len(cleaned.encode("utf-8")),
        tokens=count_tokens(cleaned),
        pii_hits=pii_hits,
        markdown=cleaned,
    )


def assemble_llms_full(items: List[ItemResult], include_footer_badge: bool = True) -> str:
    sections: List[str] = []
    for item in items:
        if item.status != "ok":
            continue
        header = f"# 来源：{item.source}\n\n"
        sections.append(header + item.markdown)

    body = "\n\n---\n\n".join(sections)
    if include_footer_badge and body:
        body += "\n\n<!-- 由 ContextPack 本地清洗生成 -->\n"
    return body
