# ContextPack Mock 演示文档包

用于演示 / 测试 ContextPack 的批量解析、编码兼容与中文隐私脱敏。**所有姓名、公司、手机号、身份证号、银行卡号、邮箱、IP 与 API 密钥均为虚构测试数据**（邮箱统一使用 `.example.com`，密钥以 `Mock` 标记）。

## 推荐演示批次（19 份「支持格式」文件）

把 `mock_docs/` 下 01–18 号文件（含 10b）全部拖入 ContextPack，一次点击「一键清洗打包」即可覆盖全部支持格式：

| 文件 | 类型 | 模拟场景 | 预期可脱敏 |
|---|---|---|---|
| `01_招标公告_华辰智造.txt` | TXT（UTF-8） | 招投标公告 | 手机号、邮箱、银行卡 |
| `02_尽调报告_华辰智造.docx` | Word (.docx) | 企业尽调报告（含表格） | 手机号、身份证、邮箱、银行卡、IP、API 密钥 |
| `03_财务测算表_2025.xlsx` | Excel (.xlsx) | 财务预测多 sheet | 手机号、邮箱 |
| `04_历史报价单_2024.xls` | Excel 旧格式 (.xls) | 历史设备报价单 | 手机号、邮箱 |
| `05_项目汇报_董事会.pptx` | PowerPoint (.pptx) | 项目汇报（含表格） | 手机号、邮箱、IP、API 密钥 |
| `06_采购合同_2026.pdf` | PDF（多页文本） | 采购合同 | 手机号、身份证、邮箱、银行卡、IP、API 密钥 |
| `07_会议纪要_GBK.txt` | TXT（**GBK 编码**） | 项目周会纪要 | 手机号、邮箱、IP、API 密钥 |
| `08_供应商清单.csv` | CSV（**GBK 编码**） | 供应商联系人表 | 手机号、邮箱、银行卡 |
| `09_接口配置.json` | JSON | 知识库网关配置 | 手机号、邮箱、IP、API 密钥 |
| `10_部署配置.yaml` | YAML | 部署配置 | 手机号、邮箱、IP、API 密钥 |
| `10b_灰度配置.yml` | YML | 灰度开关配置 | 手机号、邮箱、IP |
| `11_数据清洗样例.py` | Python | 示例脚本（含密钥常量） | 手机号、邮箱、IP、API 密钥 |
| `12_前端埋点样例.js` | JavaScript | 埋点脚本（含 token） | 手机号、邮箱、IP、API 密钥 |
| `13_类型定义.ts` | TypeScript | 类型定义示例 | 手机号、邮箱、IP |
| `14_产品介绍.md` | Markdown | 产品介绍 + 表格 | 手机号、邮箱、IP |
| `15_公众号文章_本地AI知识库.html` | HTML | 公众号文章 | 手机号、邮箱、IP |
| `16_知识库归档.zip` | ZIP 压缩包（递归解析） | 知识库归档 | 手机号、邮箱、IP、API 密钥 |
| `17_调研笔记.ipynb` | Jupyter Notebook | 尽调访谈笔记 | 手机号、身份证、邮箱、IP、API 密钥 |
| `18_产品手册.epub` | EPUB 电子书 | 产品实施手册（2 章节） | 手机号、邮箱、IP、API 密钥 |

汇总覆盖的脱敏类型：`cn_mobile`（手机号）、`cn_id_card`（18 位身份证）、`bank_card`（银行卡）、`email`（邮箱）、`ipv4`（IP）、`api_key`（`sk-` / `AKIA` 等密钥）。

## 容错边界用例（`edge_cases/`，预期被跳过但不中断整批）

| 文件 | 预期结果 |
|---|---|
| `edge_cases/empty.txt` | 跳过：`空文件（0 字节），已跳过。` |
| `edge_cases/encrypted.pdf` | 跳过：`检测到加密/受密码保护的 PDF，请先解除密码后重试。` |
| `edge_cases/scan_image_only.pdf` | 跳过：`未提取到可选中文字（大概率为纯图片扫描件 PDF，v1.1 Pro 版将内置本地 OCR）。` |

## 使用方式

1. 打开 `http://127.0.0.1:8765`，把 `mock_docs/` 下所有 01–18 号文件（不含 `edge_cases`）拖入页面，勾选「隐私脱敏」，点击「一键清洗打包」。
2. 或把 `edge_cases/` 一并拖入，验证「单文件失败不中断整批」。
3. 如需重新生成全部 mock 文档：

```bash
uv pip install -r requirements-dev.txt --python .venv/bin/python
.venv/bin/python scripts/generate_mock_docs.py
```

> 生成脚本依赖 `fpdf2` + 中文字体（优先使用 `wqy-microhei.ttc` 或 `uming.ttc`）；仅重生成 mock 数据时需要，运行 ContextPack 本身不需要这些依赖。
