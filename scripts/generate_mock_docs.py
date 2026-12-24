#!/usr/bin/env python3
"""生成 ContextPack 演示 / 测试用的 mock 文档（覆盖全部支持的文档类型）。

用法：
    .venv/bin/python scripts/generate_mock_docs.py

生成目录：mock_docs/
依赖（仅生成 mock 数据时需要，见 requirements-dev.txt）：
    fpdf2 python-docx xlwt pypdf

注意：所有姓名、公司、手机号、身份证号、银行卡号、邮箱、IP 与密钥均为虚构测试数据。
"""

from __future__ import annotations

import csv
import io
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "mock_docs"
EDGE = OUT / "edge_cases"

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/truetype/arphic/uming.ttc",
    "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
]


def find_font() -> str:
    for p in FONT_CANDIDATES:
        if Path(p).exists():
            return p
    raise SystemExit("未找到中文字体，请安装 fonts-droid-fallback 或修改 FONT_CANDIDATES")


# ---------------------------------------------------------------------------
# PDF 生成（fpdf2 + 中文字体）
# ---------------------------------------------------------------------------
def make_pdf(path: Path, pages: list[tuple[str, list[str]]]) -> None:
    from fpdf import FPDF

    font_path = find_font()
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_font("CJK", "", font_path)

    for title, blocks in pages:
        pdf.add_page()
        pdf.set_font("CJK", size=17)
        pdf.multi_cell(0, 10, title, align="C")
        pdf.ln(4)
        pdf.set_font("CJK", size=11)
        for block in blocks:
            if block.startswith("## "):
                pdf.set_font("CJK", size=13)
                pdf.multi_cell(0, 8, block[3:])
                pdf.ln(1)
                pdf.set_font("CJK", size=11)
            else:
                pdf.multi_cell(0, 7, block)
                pdf.ln(2)

    pdf.output(str(path))


def build_pdf_mock() -> None:
    pages = [
        (
            "采购合同",
            [
                "合同编号：HC-CG-2026-018（示例文件，仅用于演示）",
                "甲方（采购方）：华辰智造科技有限公司",
                "联系人：赵六    手机：13600136000",
                "邮箱：zhaoliu@huachen-mock.example.com",
                "地址：上海市浦东新区示例路 100 号",
                "乙方（供应方）：星河数据服务有限公司",
                "联系人：王五    手机：13700137000",
                "邮箱：wang.wu@xinghe-mock.example.com",
                "地址：北京市海淀区演示大厦 A 座 8 层",
                "## 第一条 合同标的",
                "乙方向甲方提供智能仓储系统一套，包含货架识别、库存同步与数据看板模块，"
                "合同总价为人民币 2,860,000 元（大写：贰佰捌拾陆万元整）。",
                "## 第二条 付款方式",
                "甲方应将合同款支付至乙方以下账户：",
                "开户名称：星河数据服务有限公司",
                "开户银行：招商银行示例支行",
                "银行账号：6222020200000001234",
            ],
        ),
        (
            "采购合同（续）",
            [
                "## 第三条 交付与验收",
                "乙方应于 2026 年 6 月 30 日前完成部署与培训，系统测试环境地址为 10.20.30.40。",
                "甲方项目负责人：李四，身份证号：11010519900307123X，联系电话：13900139000。",
                "## 第四条 数据安全与保密",
                "双方应对合作过程中知悉的商业秘密承担保密义务。乙方运维系统日志保留 180 天，"
                "内部运维邮箱为 ops@huachen-mock.example.com。",
                "如发生安全事故，乙方应在 2 小时内通过电话 13800138000 通知甲方。",
                "## 第五条 接口对接",
                "系统对接临时密钥：sk-contractMockKey1234567890abc；备用云密钥：AKIAIOSFODNN7EXAMPLE。",
                "正式上线前，乙方应协助甲方完成权限回收与密钥轮换。",
            ],
        ),
        (
            "采购合同（签署页）",
            [
                "## 第六条 违约责任",
                "任何一方未按约履行义务的，应按合同总额的每日万分之五支付违约金，"
                "连续逾期超过 30 日的，守约方有权解除合同。",
                "## 第七条 争议解决",
                "因本合同引起的争议，双方应友好协商；协商不成的，提交甲方所在地人民法院诉讼解决。",
                "## 第八条 其他",
                "本合同一式肆份，甲乙双方各执贰份，自双方签字盖章之日起生效。",
                "甲方（盖章）：华辰智造科技有限公司",
                "授权代表：赵六",
                "联系电话：13600136000",
                "日期：2026 年 3 月 18 日",
                "乙方（盖章）：星河数据服务有限公司",
                "授权代表：王五",
                "联系电话：13700137000",
                "日期：2026 年 3 月 18 日",
            ],
        ),
    ]
    make_pdf(OUT / "06_采购合同_2026.pdf", pages)


# ---------------------------------------------------------------------------
# DOCX / PPTX / XLSX / XLS
# ---------------------------------------------------------------------------
def build_docx_mock() -> None:
    from docx import Document

    doc = Document()
    doc.add_heading("华辰智造科技有限公司尽调报告", level=0)
    doc.add_paragraph("报告编号：DD-2026-007　　报告日期：2026 年 3 月 20 日（示例数据）")

    doc.add_heading("一、企业基本情况", level=1)
    doc.add_paragraph("华辰智造科技有限公司成立于 2018 年，注册资本 5,000 万元，主营智能制造与仓储自动化业务。")
    doc.add_paragraph("公司注册地址：上海市浦东新区示例路 100 号；统一社会信用代码：91310000MOCK000000（示例）。")

    doc.add_heading("二、主要人员情况", level=1)
    table = doc.add_table(rows=1, cols=5)
    table.style = "Table Grid"
    hdr = table.rows[0].cells
    for i, text in enumerate(["姓名", "职务", "身份证号", "联系电话", "邮箱"]):
        hdr[i].text = text
    rows = [
        ("李四", "总经理", "11010519900307123X", "13900139000", "lisi@huachen-mock.example.com"),
        ("王五", "财务负责人", "310101198805124567", "13700137000", "wang.wu@xinghe-mock.example.com"),
        ("赵六", "采购经理", "11010519900307123X", "13600136000", "zhaoliu@huachen-mock.example.com"),
    ]
    for row in rows:
        cells = table.add_row().cells
        for i, val in enumerate(row):
            cells[i].text = val

    doc.add_heading("三、经营与系统情况", level=1)
    doc.add_paragraph("公司 2025 年度营业收入 1.26 亿元，同比增长 18.6%；核心客户集中度较高。")
    doc.add_paragraph("内部 ERP 与仓储系统部署在 10.20.30.40 与 192.168.10.25，日常运维由信息部负责。")
    doc.add_paragraph("供应商结算账户：6228480402564890018（星河数据服务有限公司，示例账号）。")

    doc.add_heading("四、风险提示", level=1)
    doc.add_paragraph("1. 应收账款余额较大，回款周期约 95 天；")
    doc.add_paragraph("2. 核心技术人员流失可能影响项目交付；")
    doc.add_paragraph("3. 系统接口密钥管理不规范，存在使用 sk-docxMockKey1234567890abcdef 明文配置的情况。")

    doc.add_heading("五、结论", level=1)
    doc.add_paragraph("标的企业经营稳定，建议在补充担保措施后推进合作。如需进一步资料，请联系项目负责人张三：13800138000。")
    doc.save(OUT / "02_尽调报告_华辰智造.docx")


def build_pptx_mock() -> None:
    from pptx import Presentation
    from pptx.util import Inches
    from pptx.util import Pt

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[0])
    slide.shapes.title.text = "智能仓储升级项目汇报"
    slide.placeholders[1].text = "华辰智造科技有限公司 · 2026 年 3 月（示例数据）"

    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "项目背景与目标"
    tf = slide.placeholders[1].text_frame
    tf.text = "现有仓储人工盘点效率低，库存准确率仅 92%"
    for line in [
        "目标一：库存准确率提升至 99.5% 以上",
        "目标二：单仓日处理订单量提升 40%",
        "目标三：与现有 ERP、财务系统完成接口打通",
        "项目负责人：张三（13800138000）",
    ]:
        tf.add_paragraph().text = line

    slide = prs.slides.add_slide(prs.slide_layouts[5])
    slide.shapes.title.text = "投资与回报测算"
    rows, cols = 4, 3
    table = slide.shapes.add_table(rows, cols, Inches(0.8), Inches(1.7), Inches(8.5), Inches(2.6)).table
    data = [
        ["指标", "2026E", "2027E"],
        ["项目投入（万元）", "286", "96"],
        ["节省人工成本（万元）", "120", "260"],
        ["库存周转提升", "15%", "28%"],
    ]
    for r in range(rows):
        for c in range(cols):
            cell = table.cell(r, c)
            cell.text = data[r][c]
            for p in cell.text_frame.paragraphs:
                for run in p.runs:
                    run.font.size = Pt(12)

    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "实施计划与系统架构"
    tf = slide.placeholders[1].text_frame
    tf.text = "第一阶段：需求调研与方案设计（4 周）"
    for line in [
        "第二阶段：系统开发与接口联调（8 周）",
        "第三阶段：试运行与验收（4 周）",
        "测试环境地址：10.20.30.40，监控页面：http://192.168.10.25:3000",
        "运维负责人邮箱：ops@huachen-mock.example.com",
        "临时接口密钥：sk-pptMockDemo1234567890abcdef",
    ]:
        tf.add_paragraph().text = line

    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "下一步与联系人"
    tf = slide.placeholders[1].text_frame
    tf.text = "请董事会审议项目预算与实施计划"
    for line in [
        "采购负责人：赵六 13600136000",
        "技术负责人：李四 13900139000",
        "财务负责人：王五 13700137000",
        "联系邮箱：zhaoliu@huachen-mock.example.com",
    ]:
        tf.add_paragraph().text = line

    prs.save(OUT / "05_项目汇报_董事会.pptx")


def build_xlsx_mock() -> None:
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()

    ws = wb.active
    ws.title = "收入预测"
    headers = ["月份", "合同金额（万元）", "回款金额（万元）", "回款率", "备注"]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    data = [
        ("2026-01", 380, 320, "84.2%", "示例合同一"),
        ("2026-02", 420, 360, "85.7%", "示例合同二"),
        ("2026-03", 510, 410, "80.4%", "含框架协议"),
        ("2026-04", 460, 390, "84.8%", "正常回款"),
        ("2026-05", 530, 470, "88.7%", "正常回款"),
        ("2026-06", 560, 430, "76.8%", "存在账期"),
    ]
    for row in data:
        ws.append(row)
    ws.append([])
    ws.append(["项目负责人", "李四", "联系电话", "13900139000", "邮箱 lisi@huachen-mock.example.com"])
    ws.column_dimensions["A"].width = 14
    ws.column_dimensions["B"].width = 18
    ws.column_dimensions["C"].width = 18
    ws.column_dimensions["D"].width = 12
    ws.column_dimensions["E"].width = 32

    ws2 = wb.create_sheet("成本费用")
    ws2.append(["科目", "预算（万元）", "实际（万元）", "负责人", "联系电话"])
    for cell in ws2[1]:
        cell.font = Font(bold=True)
    for row in [
        ("人工成本", 180, 172, "王五", "13700137000"),
        ("差旅与招待", 45, 39, "赵六", "13600136000"),
        ("云服务与运维", 60, 58, "张三", "13800138000"),
        ("市场推广", 80, 64, "陈晨", "13300133000"),
    ]:
        ws2.append(row)
    ws2.append([])
    ws2.append(["付款账户", "6222020200000001234", "开户行", "招商银行示例支行"])

    ws3 = wb.create_sheet("现金流")
    ws3.append(["期间", "期初余额（万元）", "流入（万元）", "流出（万元）", "期末余额（万元）"])
    for cell in ws3[1]:
        cell.font = Font(bold=True)
    for row in [
        ("2026Q1", 1200, 1090, 940, 1350),
        ("2026Q2", 1350, 1320, 1180, 1490),
        ("2026Q3", 1490, 1460, 1260, 1690),
    ]:
        ws3.append(row)

    wb.save(OUT / "03_财务测算表_2025.xlsx")


def build_xls_mock() -> None:
    import xlwt

    wb = xlwt.Workbook(encoding="utf-8")
    ws = wb.add_sheet("报价明细")
    headers = ["序号", "设备名称", "规格型号", "数量", "单价（元）", "小计（元）", "联系人", "联系电话"]
    for c, h in enumerate(headers):
        ws.write(0, c, h)
    rows = [
        (1, "智能货架", "HC-Shelf-2000", 120, 1850, 222000, "王五", "13700137000"),
        (2, "手持扫码终端", "HC-Scan-P8", 60, 1200, 72000, "王五", "13700137000"),
        (3, "仓库网关", "HC-GW-5G", 20, 3200, 64000, "陈晨", "13300133000"),
        (4, "标签打印机", "HC-Print-30", 30, 860, 25800, "李四", "13900139000"),
        (5, "实施与培训", "标准实施包", 1, 48000, 48000, "张三", "13800138000"),
    ]
    for r, row in enumerate(rows, start=1):
        for c, val in enumerate(row):
            ws.write(r, c, val)
    ws.write(len(rows) + 2, 0, "供应商：星河数据服务有限公司")
    ws.write(len(rows) + 3, 0, "联系人：王五 13700137000  邮箱：wang.wu@xinghe-mock.example.com")
    ws.write(len(rows) + 4, 0, "报价有效期：2024 年 12 月 31 日（历史旧版报价单示例）")
    wb.save(str(OUT / "04_历史报价单_2024.xls"))


# ---------------------------------------------------------------------------
# 纯文本 / 结构化文本 / 代码 / Markdown / HTML
# ---------------------------------------------------------------------------
def write_text(name: str, content: str, encoding: str = "utf-8") -> None:
    (OUT / name).write_bytes(content.encode(encoding))


def build_text_mocks() -> None:
    write_text(
        "01_招标公告_华辰智造.txt",
        """华辰智造科技有限公司
2026 年度智能仓储系统采购项目 招标公告

项目编号：HC-ZB-2026-001
发布日期：2026 年 3 月 1 日（示例数据，仅用于本地演示）

一、项目概况
1. 采购人：华辰智造科技有限公司
2. 项目名称：智能仓储系统采购项目
3. 预算金额：人民币 286 万元
4. 采购方式：公开招标
5. 服务地点：上海市浦东新区示例路 100 号

二、投标人资格要求
1. 具有独立法人资格，注册资本不低于 500 万元；
2. 近三年至少完成 2 个同类项目；
3. 未被列入失信被执行人名单。

三、联系方式
项目联系人：张三
手机：13800138000
座机：021-55550001
邮箱：zhang.san@huachen-mock.example.com
联系地址：上海市浦东新区示例路 100 号招标中心

四、投标保证金
开户名称：华辰智造科技有限公司
开户银行：招商银行示例支行
银行账号：6222020200000001234
保证金金额：人民币 5 万元，投标截止时间前到账有效。

五、时间安排
投标文件递交截止时间：2026 年 3 月 25 日 14:00
开标时间：2026 年 3 月 25 日 14:30
开标地点：上海市浦东新区示例路 100 号 3 楼会议室
""",
    )

    # GBK / GB18030 中文乱码测试文件
    write_text(
        "07_会议纪要_GBK.txt",
        """华辰智造项目周会会议纪要（GBK 编码示例文件）

会议时间：2026 年 3 月 12 日 10:00-11:30
会议地点：3 楼第一会议室
主持人：张三
参会人员：李四、王五、赵六、陈晨

一、项目进展
1. 仓储系统一期已完成 80%，接口联调进度正常。
2. 财务测算表（Excel）需要补充 2027 年数据。
3. 尽调报告已完成初稿，待项目负责人复核。

二、数据与安全事项
内部测试服务器地址：192.168.10.25，数据库主机：10.20.30.40。
联调临时密钥：sk-meetingMockSecret1234567890abcd，下周统一轮换。
系统管理员邮箱：ops@huachen-mock.example.com

三、待办事项
1. 赵六负责供应商报价复核，联系电话 13600136000，截止 3 月 15 日。
2. 王五负责补充财务附注，联系电话 13700137000，截止 3 月 16 日。
3. 张三负责汇总项目周报，手机 13800138000，截止 3 月 17 日。

四、其他
下次会议时间：2026 年 3 月 19 日 10:00，地点不变。
记录人：陈晨
""",
        encoding="gbk",
    )

    # CSV（GBK 编码 + 供应商联系人隐私数据）
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["供应商编号", "供应商名称", "联系人", "手机号", "邮箱", "银行账号", "备注"])
    writer.writerows(
        [
            ["S001", "星河数据服务有限公司", "王五", "13700137000", "wang.wu@xinghe-mock.example.com", "6228480402564890018", "核心系统集成商"],
            ["S002", "云帆咨询有限公司", "陈晨", "13300133000", "chen.chen@yunfan-mock.example.com", "4367421234567890", "项目咨询"],
            ["S003", "华辰智造科技有限公司", "张三", "13800138000", "zhang.san@huachen-mock.example.com", "6222020200000001234", "采购方（示例）"],
            ["S004", "晨光办公设备经营部", "李四", "13900139000", "lisi@chenguang-mock.example.com", "6225880123456789", "办公耗材"],
        ]
    )
    (OUT / "08_供应商清单.csv").write_bytes(buf.getvalue().encode("gbk"))

    json_data = {
        "service": "huachen-knowledge-gateway",
        "env": "staging",
        "owner": {"name": "张三", "phone": "13800138000", "email": "zhang.san@huachen-mock.example.com"},
        "endpoints": {
            "gateway": "http://10.20.30.40:8080/api/v1",
            "admin": "http://192.168.10.25:9000/admin",
            "webhook": "http://192.168.10.25:8080/hooks/kb-sync",
        },
        "credentials": {
            "deepseek_api_key": "sk-jsonMockKey1234567890abcdefgh",
            "backup_cloud_key": "AKIAIOSFODNN7EXAMPLE",
        },
        "database": {"host": "10.20.30.40", "port": 5432, "name": "knowledge_mock"},
        "features": ["batch-clean", "pii-redact", "chunking", "url-crawl"],
    }
    write_text("09_接口配置.json", json.dumps(json_data, ensure_ascii=False, indent=2))

    write_text(
        "10_部署配置.yaml",
        """# ContextPack mock 部署配置（示例数据）
app:
  name: contextpack-mock
  env: staging
  admin_contact: 张三
  admin_phone: "13800138000"
  admin_email: ops@huachen-mock.example.com

database:
  host: 10.20.30.40
  port: 5432
  name: knowledge_mock
  user: kb_admin

api_keys:
  deepseek: sk-yamlMockKey1234567890abcdefgh
  backup_cloud: AKIAIOSFODNN7EXAMPLE

webhook:
  url: http://192.168.10.25:8080/hooks/kb-sync
  timeout_seconds: 15

logs:
  level: info
  retention_days: 30
""",
    )

    write_text(
        "10b_灰度配置.yml",
        """# ContextPack mock 灰度环境配置（YAML .yml 扩展示例）
feature:
  name: local-pii-redaction
  enabled: true
  owner: 陈晨
  contact_phone: "13300133000"
  contact_email: ops@huachen-mock.example.com
  gray_host: 10.20.30.40
""",
    )

    write_text(
        "11_数据清洗样例.py",
        '''"""ContextPack mock 示例脚本：展示代码类文档中的测试隐私与密钥脱敏。"""

DEFAULT_OPERATOR = "张三"
SUPPORT_PHONE = "13800138000"
ADMIN_EMAIL = "ops@huachen-mock.example.com"
INTERNAL_API_BASE = "http://10.20.30.40:8000/v1"
DEMO_API_KEY = "sk-pyMockKey1234567890abcdefgh"
BACKUP_CLOUD_KEY = "AKIAIOSFODNN7EXAMPLE"


def mask_contact(text: str) -> str:
    """把手机号替换为占位符（仅示例逻辑）。"""
    return text.replace(SUPPORT_PHONE, "[手机号]")


if __name__ == "__main__":
    sample = f"联系人：{DEFAULT_OPERATOR}，电话：{SUPPORT_PHONE}，邮箱：{ADMIN_EMAIL}"
    print(mask_contact(sample))
''',
    )

    write_text(
        "12_前端埋点样例.js",
        """// ContextPack mock 前端埋点示例（示例数据）
const API_ENDPOINT = "http://192.168.10.25:8080/collect";
const BACKUP_ENDPOINT = "http://10.20.30.40:8080/collect";
const CONTACT_PHONE = "13800138000";
const NOTIFY_EMAIL = "ops@huachen-mock.example.com";
const TEMP_TOKEN = "sk-jsMockToken1234567890abcdef";

export async function reportEvent(eventName, payload) {
  const body = {
    event: eventName,
    payload,
    contact: CONTACT_PHONE,
    notify: NOTIFY_EMAIL,
    ts: Date.now(),
  };
  return fetch(API_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEMP_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}
""",
    )

    write_text(
        "13_类型定义.ts",
        """// ContextPack mock 类型定义示例（示例数据）
export interface Contact {
  name: string;
  phone: string;
  email: string;
}

export interface ServiceConfig {
  name: string;
  endpoint: string;
  fallbackEndpoint: string;
  admin: Contact;
}

export const DEFAULT_CONTACT: Contact = {
  name: "张三",
  phone: "13800138000",
  email: "ops@huachen-mock.example.com",
};

export const DEFAULT_CONFIG: ServiceConfig = {
  name: "knowledge-gateway",
  endpoint: "http://10.20.30.40:8080/api/v1",
  fallbackEndpoint: "http://192.168.10.25:8080/api/v1",
  admin: DEFAULT_CONTACT,
};
""",
    )

    write_text(
        "14_产品介绍.md",
        """# ContextPack：本地 AI 知识库批量清洗与脱敏工具

> 示例文档，用于测试 Markdown 文件的读取、分片与中文脱敏。

## 它解决什么问题？

- 数十份 PDF、Word、Excel、PPT 逐个复制粘贴太费时间；
- 在线转换工具不敢上传合同、尽调、招投标等敏感资料；
- 原始文件体积大、格式杂乱，直接投喂大模型既费 Token 又影响检索效果。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| 批量解析 | 本地读取 PDF / Word / Excel / PPT / 网页等格式 |
| 中文脱敏 | 自动识别手机号、身份证、银行卡、邮箱、IP 与 API 密钥 |
| 智能分片 | 按 Token 上限切分，适配 Dify / Cherry Studio / 长上下文模型 |
| 本地运行 | 全程本机处理，不上传云端 |

## 使用方式

1. 把文件拖进窗口；
2. 勾选「隐私脱敏」并选择分片大小；
3. 点击「一键清洗打包」，下载 `llms-full.txt`。

## 商务与支持（示例联系方式）

- 商务联系人：陈晨
- 手机：13300133000
- 邮箱：chen.chen@yunfan-mock.example.com
- 内网文档站：http://192.168.10.25:8080/docs
""",
    )

    write_text(
        "15_公众号文章_本地AI知识库.html",
        """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>别再手动复制 PDF 了：本地 AI 知识库清洗实战</title>
</head>
<body>
  <article>
    <h1>别再手动复制 PDF 了：本地 AI 知识库清洗实战</h1>
    <p>作者：陈晨　发布时间：2026-03-10（示例文章）</p>
    <p>很多朋友在给 DeepSeek、Kimi 或 Cherry Studio 投喂资料时，都会遇到同一个问题：几十个 PDF、Word、Excel 堆在一起，复制粘贴要花一整天，还会把手机号、身份证号、合同金额一起传给模型。</p>
    <h2>常见的三个坑</h2>
    <ul>
      <li>格式不统一：PDF 双栏、Word 表格、PPT 备注难以合并；</li>
      <li>编码乱码：Windows 导出的 GBK 文本打开就是乱码；</li>
      <li>隐私泄露：合同和尽调报告里的手机号、银行卡号直接暴露。</li>
    </ul>
    <blockquote>更好的做法是：先在本机完成批量清洗、脱敏和分片，再把干净的 Markdown 投喂给模型。</blockquote>
    <h2>实操步骤</h2>
    <ol>
      <li>把杂乱资料拖进本地工具；</li>
      <li>开启隐私脱敏，选择 4,000 Token 分片；</li>
      <li>导出 <code>llms-full.txt</code>，直接上传到知识库。</li>
    </ol>
    <p>示例演示中，内部测试环境地址为 192.168.10.25，接口负责人邮箱 ops@huachen-mock.example.com，临时邮箱通知手机 13300133000。</p>
    <p>如需交流，可以联系作者陈晨：手机 13300133000，邮箱 chen.chen@yunfan-mock.example.com。</p>
  </article>
</body>
</html>
""",
    )

    notebook = {
        "cells": [
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "# 尽调访谈笔记（Jupyter Notebook 示例）\n",
                    "\n",
                    "访谈对象：李四（总经理），访谈时间：2026-03-14。\n",
                ],
            },
            {
                "cell_type": "code",
                "execution_count": 1,
                "metadata": {},
                "outputs": [],
                "source": [
                    "CONTACT = {\n",
                    '    "name": "李四",\n',
                    '    "phone": "13900139000",\n',
                    '    "email": "lisi@huachen-mock.example.com",\n',
                    '    "id_card": "11010519900307123X",\n',
                    "}\n",
                    'TEST_SERVER = "http://10.20.30.40:8000"\n',
                    'TEMP_KEY = "sk-ipynbMockKey1234567890abcdef"\n',
                ],
                "id": "mock-nb-code-1",
            },
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "## 访谈要点\n",
                    "- 2025 年营收 1.26 亿元；\n",
                    "- 核心系统部署在 10.20.30.40；\n",
                    "- 财务负责人王五，联系电话 13700137000。\n",
                ],
            },
        ],
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python", "version": "3.11"},
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }
    write_text("17_调研笔记.ipynb", json.dumps(notebook, ensure_ascii=False, indent=2))


# ---------------------------------------------------------------------------
# ZIP / EPUB
# ---------------------------------------------------------------------------
def build_zip_mock() -> None:
    with zipfile.ZipFile(OUT / "16_知识库归档.zip", "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "归档说明.md",
            "# 知识库归档示例\n\n本压缩包用于测试 ZIP 批量解析能力（示例数据）。\n\n"
            "联系人：张三，手机：13800138000，邮箱：zhang.san@huachen-mock.example.com。\n",
        )
        z.writestr(
            "notes/会议补充.txt",
            "会议补充记录\n\n内部服务器地址 192.168.10.25，接口临时密钥 sk-zipMockKey1234567890abcdefgh。\n"
            "财务联系人王五：13700137000。\n",
        )
        z.writestr(
            "config/extra.json",
            json.dumps(
                {
                    "owner": "陈晨",
                    "phone": "13300133000",
                    "email": "chen.chen@yunfan-mock.example.com",
                    "api_base": "http://10.20.30.40:8080/api/v1",
                },
                ensure_ascii=False,
                indent=2,
            ),
        )


def build_epub_mock() -> None:
    chapters = [
        (
            "chapter1.xhtml",
            """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第一章 项目背景</title></head>
<body>
<h1>第一章 项目背景</h1>
<p>华辰智造科技有限公司计划于 2026 年升级智能仓储系统，预算 286 万元（示例数据）。</p>
<p>项目联系人张三，手机 13800138000，邮箱 zhang.san@huachen-mock.example.com。</p>
<p>测试环境地址 10.20.30.40，临时密钥 sk-epubMockKey1234567890abcdef。</p>
</body>
</html>
""",
        ),
        (
            "chapter2.xhtml",
            """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章 实施计划</title></head>
<body>
<h1>第二章 实施计划</h1>
<p>项目分为需求调研、开发联调、试运行验收三个阶段。</p>
<h2>主要联系人</h2>
<ul>
<li>采购经理赵六，手机 13600136000；</li>
<li>财务负责人王五，手机 13700137000；</li>
<li>运维邮箱 ops@huachen-mock.example.com，内网监控 192.168.10.25。</li>
</ul>
</body>
</html>
""",
        ),
    ]

    with zipfile.ZipFile(OUT / "18_产品手册.epub", "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
        )
        manifest = [
            '<item id="chapter1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>',
            '<item id="chapter2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>',
        ]
        spine = ['<itemref idref="chapter1"/>', '<itemref idref="chapter2"/>']
        opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:contextpack-mock-epub-0001</dc:identifier>
    <dc:title>华辰智造项目产品手册（示例 EPUB）</dc:title>
    <dc:creator>ContextPack Mock</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>示例出版社</dc:publisher>
    <dc:date>2026-03-01</dc:date>
    <dc:description>用于测试 EPUB 文档解析与中文脱敏的示例文件。</dc:description>
  </metadata>
  <manifest>
    {''.join(manifest)}
  </manifest>
  <spine>
    {''.join(spine)}
  </spine>
</package>
"""
        z.writestr("OEBPS/content.opf", opf)
        for name, html in chapters:
            z.writestr(f"OEBPS/{name}", html)


# ---------------------------------------------------------------------------
# 边界用例（预期被单文件容错隔离跳过）
# ---------------------------------------------------------------------------
def build_edge_cases() -> None:
    (EDGE / "empty.txt").write_bytes(b"")

    # 纯图形 / 无文字 PDF，模拟扫描件
    from fpdf import FPDF

    pdf = FPDF()
    pdf.add_page()
    pdf.set_fill_color(220, 230, 240)
    pdf.rect(20, 30, 170, 220, style="F")
    pdf.set_draw_color(100, 120, 140)
    pdf.rect(40, 60, 130, 30)
    pdf.rect(40, 110, 130, 8)
    pdf.rect(40, 130, 100, 8)
    pdf.output(str(EDGE / "scan_image_only.pdf"))

    # 加密 PDF
    base = OUT / "06_采购合同_2026.pdf"
    from pypdf import PdfReader, PdfWriter

    reader = PdfReader(str(base))
    writer = PdfWriter()
    for page in reader.pages[:1]:
        writer.add_page(page)
    writer.encrypt("mock-password")
    with open(EDGE / "encrypted.pdf", "wb") as f:
        writer.write(f)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    EDGE.mkdir(parents=True, exist_ok=True)

    build_text_mocks()
    build_docx_mock()
    build_xlsx_mock()
    build_xls_mock()
    build_pptx_mock()
    build_pdf_mock()
    build_zip_mock()
    build_epub_mock()
    build_edge_cases()

    print(f"已生成 mock 文档到：{OUT}")
    for p in sorted(OUT.rglob("*")):
        if p.is_file():
            print(f"  {p.relative_to(OUT)}  ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
