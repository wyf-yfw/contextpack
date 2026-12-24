"""
ContextPack v0.1 — Local FastAPI Backend.
Run: uvicorn backend.main:app --reload --port 8765
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from backend.cleaner import (
    ItemResult,
    assemble_llms_full,
    chunk_markdown_with_meta,
    convert_file_bytes,
    count_tokens,
    crawl_url,
)
from backend.export import build_export_zip
from backend.license import (
    TRIAL_DAILY_LIMIT,
    TRIAL_LIMIT_MESSAGE,
    TRIAL_MAX_ITEMS,
    activate_license,
    clear_license,
    consume_trial_quota,
    get_license_status,
    get_trial_usage,
)
from backend.redact_store import load_rules, normalize_rules, save_rules

APP_VERSION = "1.0.0"

app = FastAPI(title="ContextPack Local Engine", version=APP_VERSION)

# 仅绑定 127.0.0.1 本地通信，允许本地前端/WebView 跨端口访问
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _resolve_frontend_dir() -> Path:
    candidates: List[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "frontend-dist")
        candidates.append(Path(meipass) / "frontend")
        candidates.append(Path(meipass))
    project_root = Path(__file__).resolve().parent.parent
    candidates.append(project_root / "frontend-dist")
    candidates.append(project_root / "frontend")
    candidates.append(Path(__file__).resolve().parent / "frontend")
    for candidate in candidates:
        if (candidate / "index.html").exists():
            return candidate
    return candidates[0]


def _resolve_frontend_asset(filename: str) -> Optional[Path]:
    """解析前端静态资源，兼容 frontend-dist、开发目录与 PyInstaller sys._MEIPASS。"""
    roots: List[Path] = [_resolve_frontend_dir()]
    project_root = Path(__file__).resolve().parent.parent
    roots.append(project_root / "frontend")
    for root in roots:
        candidate = (root / filename).resolve()
        try:
            candidate.relative_to(root.resolve())
        except ValueError:
            continue
        if candidate.is_file():
            return candidate
    return None


class LicenseActivateBody(BaseModel):
    license_key: str = ""


class RedactRulesBody(BaseModel):
    rules: Any = Field(default_factory=list)


class ExportZipBody(BaseModel):
    llms_full_txt: str = ""
    chunks: List[str] = Field(default_factory=list)
    summary: Optional[Dict[str, Any]] = None
    prefix: str = "contextpack"


@app.get("/", response_class=HTMLResponse)
async def serve_ui() -> HTMLResponse:
    index_file = _resolve_frontend_dir() / "index.html"
    if not index_file.exists():
        return HTMLResponse(
            content="<h1>ContextPack</h1><p>未找到前端构建产物，请先运行 npm run build:web</p>",
            status_code=404,
        )
    return HTMLResponse(content=index_file.read_text(encoding="utf-8"))


@app.get("/assets/{asset_path:path}")
async def serve_built_asset(asset_path: str) -> Response:
    asset = _resolve_frontend_asset(f"assets/{asset_path}")
    if not asset:
        return Response(content="Not Found", status_code=404)
    ext = asset.suffix.lower()
    mime = {
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",
        ".woff2": "font/woff2",
        ".json": "application/json; charset=utf-8",
    }.get(ext, "application/octet-stream")
    return Response(content=asset.read_bytes(), media_type=mime)


@app.get("/styles.css")
async def serve_styles() -> Response:
    asset = _resolve_frontend_asset("styles.css")
    if not asset:
        return Response(content="/* not found */", status_code=404, media_type="text/css; charset=utf-8")
    return Response(content=asset.read_text(encoding="utf-8"), media_type="text/css; charset=utf-8")


@app.get("/app.js")
async def serve_app_js() -> Response:
    asset = _resolve_frontend_asset("app.js")
    if not asset:
        return Response(content="// not found", status_code=404, media_type="application/javascript; charset=utf-8")
    return Response(content=asset.read_text(encoding="utf-8"), media_type="application/javascript; charset=utf-8")


@app.get("/api/health")
async def health() -> JSONResponse:
    return JSONResponse(
        {"status": "ok", "version": APP_VERSION, "mode": "local-only"}
    )


@app.get("/api/license")
async def license_status() -> JSONResponse:
    return JSONResponse(get_license_status())


@app.post("/api/license/activate")
async def license_activate(payload: LicenseActivateBody) -> JSONResponse:
    try:
        status = activate_license(payload.license_key)
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"active": False, "error": str(exc), "message": str(exc)},
        )
    return JSONResponse(status)


@app.delete("/api/license")
async def license_clear() -> JSONResponse:
    return JSONResponse(clear_license())


@app.get("/api/redact/rules")
async def redact_rules_get() -> JSONResponse:
    return JSONResponse({"rules": load_rules()})


@app.put("/api/redact/rules")
async def redact_rules_put(payload: RedactRulesBody) -> JSONResponse:
    try:
        saved = save_rules(payload.rules)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"error": str(exc)})
    return JSONResponse({"rules": saved})


@app.post("/api/export/zip")
async def export_zip(payload: ExportZipBody) -> StreamingResponse:
    zip_bytes = build_export_zip(
        llms_full_txt=payload.llms_full_txt,
        chunks=payload.chunks,
        summary=payload.summary or {},
        prefix=payload.prefix or "contextpack",
    )
    safe_prefix = re.sub(r"[^A-Za-z0-9_.-]", "_", payload.prefix or "contextpack")
    safe_prefix = safe_prefix.strip("._") or "contextpack"
    return StreamingResponse(
        iter([zip_bytes]),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_prefix}.zip"',
            "Content-Length": str(len(zip_bytes)),
        },
    )


@app.post("/api/pack")
async def pack_knowledge_base(
    files: List[UploadFile] = File(default=[]),
    urls: str = Form(default=""),
    enable_pii: bool = Form(default=True),
    chunk_tokens: int = Form(default=0),
    include_badge: bool = Form(default=True),
    custom_rules_json: str = Form(default=""),
) -> JSONResponse:
    url_list = [u.strip() for u in urls.splitlines() if u.strip()]
    received_items = len(files) + len(url_list)

    license_info = get_license_status()
    is_active = bool(license_info.get("active"))

    # 1. 未激活免费体验版限制：每天最多处理 TRIAL_DAILY_LIMIT 份文件/网页
    if not is_active and received_items > 0:
        usage = get_trial_usage()
        remaining = usage["remaining"]
        if received_items > remaining:
            if remaining <= 0:
                msg = (
                    f"今日免费体验额度已用完（{usage['used']}/{usage['limit']} 份），"
                    "明天自动重置，或激活早鸟永久买断卡密解锁无限批量处理。"
                )
            else:
                msg = (
                    f"免费体验版每天最多处理 {usage['limit']} 份文件/网页"
                    f"（今日已用 {usage['used']} 份，剩余 {remaining} 份，本次提交 {received_items} 份）。"
                    "减少待处理项或激活早鸟卡密即可解锁无限批量处理。"
                )
            return JSONResponse(
                status_code=402,
                content={
                    "code": "TRIAL_LIMIT_EXCEEDED",
                    "max_items": TRIAL_DAILY_LIMIT,
                    "daily_limit": usage["limit"],
                    "used_today": usage["used"],
                    "remaining_today": remaining,
                    "received_items": received_items,
                    "message": msg,
                },
            )

    # 2. 读取自定义脱敏规则（表单 custom_rules_json 可覆盖本地词库）
    active_rules = load_rules()
    if custom_rules_json and custom_rules_json.strip():
        try:
            parsed = json.loads(custom_rules_json)
            active_rules = normalize_rules(parsed)
        except Exception as exc:
            return JSONResponse(
                status_code=400,
                content={"error": f"custom_rules_json 解析失败：{exc}"},
            )

    results: List[ItemResult] = []

    # 3. Process uploaded files locally (fault-isolated per file)
    for upload in files:
        data = await upload.read()
        item = await asyncio.to_thread(
            convert_file_bytes,
            upload.filename or "untitled",
            data,
            enable_pii,
            active_rules,
        )
        results.append(item)

    # 4. Crawl URLs if provided (one per line, max 4 concurrent)
    if url_list:
        semaphore = asyncio.Semaphore(4)

        async def _crawl_one(target: str) -> ItemResult:
            async with semaphore:
                return await crawl_url(
                    target, enable_pii=enable_pii, custom_rules=active_rules
                )

        crawled = await asyncio.gather(*(_crawl_one(u) for u in url_list))
        results.extend(crawled)

    succeeded_items = [r for r in results if r.status == "ok"]
    effective_include_badge = True if not is_active else bool(include_badge)
    combined = assemble_llms_full(
        results, include_footer_badge=effective_include_badge
    )

    # 未激活：按成功份数扣减当日免费额度，并在顶部/底部保留温和体验标记；已激活可纯净导出
    if not is_active and succeeded_items:
        consume_trial_quota(len(succeeded_items))
        license_info = get_license_status()

    if not is_active and combined:
        trial_top = (
            f"> 【ContextPack 免费体验版】每天免费处理 {TRIAL_DAILY_LIMIT} 份文件/网页，"
            "激活早鸟卡密可永久解锁无限批量处理。\n\n"
        )
        trial_bottom = (
            "\n\n> 【ContextPack 免费体验版标记】激活授权后可纯净导出。\n"
        )
        combined = trial_top + combined + trial_bottom

    chunk_meta = (
        chunk_markdown_with_meta(combined, max_tokens=chunk_tokens)
        if combined
        else []
    )
    chunks = [meta["content"] for meta in chunk_meta]

    total_raw = sum(r.raw_bytes for r in succeeded_items)
    total_clean = len(combined.encode("utf-8"))
    total_tokens = count_tokens(combined)
    saved_pct = (
        round((1 - (total_clean / total_raw)) * 100, 1)
        if succeeded_items and total_raw > 0 and total_clean < total_raw
        else 0.0
    )

    pii_summary: Dict[str, int] = {}
    for r in succeeded_items:
        for k, v in r.pii_hits.items():
            pii_summary[k] = pii_summary.get(k, 0) + v

    return JSONResponse(
        {
            "summary": {
                "total_items": len(results),
                "succeeded": len(succeeded_items),
                "failed": len(results) - len(succeeded_items),
                "raw_bytes": total_raw,
                "clean_bytes": total_clean,
                "size_reduction_pct": saved_pct,
                "total_tokens": total_tokens,
                "chunk_count": len(chunks),
                "pii_redacted": pii_summary,
            },
            "items": [
                {
                    "source": r.source,
                    "kind": r.kind,
                    "status": r.status,
                    "raw_bytes": r.raw_bytes,
                    "clean_bytes": r.clean_bytes,
                    "tokens": r.tokens,
                    "pii_hits": r.pii_hits,
                    "error": r.error,
                    "markdown": r.markdown,
                }
                for r in results
            ],
            "llms_full_txt": combined,
            "chunks": chunks,
            "chunk_meta": chunk_meta,
            "license": license_info,
        }
    )
