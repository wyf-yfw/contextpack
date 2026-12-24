# ContextPack v0.1 国内内测版

100% 本地运行的 AI 知识库批量清洗与脱敏工具，专为 **DeepSeek、Kimi、Cherry Studio、Dify、ima、Obsidian、思源笔记** 用户打造。

> 全周期商业与产品路线图（¥0 → ¥500,000）见 [`docs/ROADMAP.md`](docs/ROADMAP.md)。
>
> 演示 / 测试用 mock 文档包（覆盖全部支持格式 + 边缘用例）见 [`mock_docs/README.md`](mock_docs/README.md)，可用 `scripts/generate_mock_docs.py` 重新生成。
>
> Phase 1 预售落地页见 [`landing/index.html`](landing/index.html)，45 秒视频分镜、预售商品文案与各平台冷启动发帖模板见 [`docs/PHASE1_LAUNCH_KIT.md`](docs/PHASE1_LAUNCH_KIT.md)。

## 三步启动（国内清华镜像加速）

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
uvicorn backend.main:app --reload --port 8765
```

浏览器打开 `http://127.0.0.1:8765`，批量拖入 PDF / Word / Excel / PPT / TXT（自动兼容 UTF-8 与 GBK/GB18030）即可录制 45 秒前后对比演示视频。

> 如需抓取动态渲染网页，可执行 `uv pip install crawl4ai`（可选，体积较大）；未安装时自动降级为轻量 HTML 抓取，本地文件清洗不受影响。

## 国内版核心特性
- 批量本地解析：**MarkItDown (MIT)** + **Crawl4AI (Apache-2.0)** + **tiktoken (MIT)**
- 中文隐私正则脱敏：支持 **11 位大陆手机号、18 位身份证号、银行卡号、邮箱、IPv4、API 密钥**
- 单文件容错隔离：遇到加密 PDF 或纯图片扫描件仅跳过并提示原因，不中断整批任务
