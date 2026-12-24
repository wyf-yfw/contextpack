"""
ContextPack ZIP 导出构建器：llms-full.txt + 分片 + manifest + 导入说明。
"""

from __future__ import annotations

import io
import json
import time
import zipfile
from typing import Any, Dict, List, Optional

EXPORT_VERSION = "1.0.0"


def build_export_zip(
    llms_full_txt: str,
    chunks: List[str],
    summary: Optional[Dict[str, Any]] = None,
    prefix: str = "contextpack",
) -> bytes:
    chunks_list = list(chunks or [])
    buffer = io.BytesIO()

    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("llms-full.txt", llms_full_txt or "")

        chunks_exported = len(chunks_list) > 1
        if chunks_exported:
            width = max(3, len(str(len(chunks_list))))
            for idx, content in enumerate(chunks_list, start=1):
                zf.writestr(
                    f"chunks/chunk_{idx:0{width}d}.md", content or ""
                )

        manifest = {
            "format": "contextpack-zip",
            "version": EXPORT_VERSION,
            "prefix": prefix or "contextpack",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "chunk_count": len(chunks_list),
            "chunks_exported": chunks_exported,
            "summary": summary or {},
        }
        zf.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, indent=2),
        )

        guide = (
            "ContextPack 导出包使用说明\n"
            "================================\n\n"
            "1. llms-full.txt：全部清洗、脱敏后的完整知识库文本，适合直接投喂给大模型或知识库工具。\n"
            "2. chunks/：当分片数量大于 1 时生成，按顺序编号，适合导入 Dify、Cherry Studio、Obsidian 等支持分批上传的工具。\n"
            "3. manifest.json：导出元信息（生成时间、分片数量、统计摘要）。\n\n"
            "导入建议：\n"
            "- 长上下文模型可直接上传 llms-full.txt；\n"
            "- 知识库应用建议按 chunks/ 顺序上传，并保留文件名中的序号；\n"
            "- 请先确认脱敏结果符合你的使用场景，再分享给第三方。\n"
        )
        zf.writestr("导入说明.txt", guide)

    return buffer.getvalue()
