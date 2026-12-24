#!/usr/bin/env python3
"""生成 ContextPack 桌面应用图标（Apple Liquid Glass 风格）。

纯 Python 标准库实现（仅 math / struct / zlib），零第三方依赖，
在 Windows / macOS / Linux 以及 GitHub Actions 上均可直接运行：

    python3 scripts/generate_icon.py
    .venv/bin/python scripts/generate_icon.py

产出（全部写入 src-tauri/icons/）：
    icon.png            1024 x 1024  （主图标）
    32x32.png           32 x 32
    128x128.png         128 x 128
    128x128@2x.png      256 x 256
    icon.ico            16 / 32 / 48 / 64 / 128 / 256（PNG-in-ICO）
    icon.icns           icp4 / icp5 / icp6 / ic07 / ic08 / ic09 / ic10（内嵌 PNG chunks）

画面构成：
    1. 圆角蓝紫液态渐变底（多段渐变 + 两枚径向液光斑）
    2. 顶部玻璃光泽 + 底部体积压暗 + 内描边高光
    3. 三张半透明玻璃文档卡片（带旋转、柔化投影、玻璃描边）
    4. 前景卡片上的文档行 + 蓝紫高亮 chip
    5. 顶部晶莹椭圆弧光（band + 柔光）
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = ROOT / "src-tauri" / "icons"

# 所有几何尺寸都定义在 1024x1024 的设计坐标系里，渲染时按目标尺寸缩放。
DESIGN = 1024.0

BG_CX = 512.0
BG_CY = 512.0
BG_HALF = 470.0
BG_RADIUS = 226.0

GRADIENT_STOPS = (
    (0.00, (56, 122, 255)),
    (0.30, (82, 108, 255)),
    (0.55, (122, 88, 255)),
    (0.78, (154, 78, 246)),
    (1.00, (190, 92, 255)),
)

# 三张玻璃文档卡片：
#   (cx, cy, angle_deg, half_w, half_h, radius, alpha_top, alpha_bottom, stroke_alpha)
CARDS = (
    (474.0, 490.0, -9.5, 150.0, 194.0, 32.0, 0.10, 0.16, 0.24),
    (516.0, 504.0, -3.0, 158.0, 202.0, 34.0, 0.15, 0.24, 0.36),
    (560.0, 540.0, 5.0, 164.0, 208.0, 38.0, 0.26, 0.40, 0.66),
)

# 前景卡片上的文档符号（卡片局部坐标）：
#   (cx, cy, half_w, half_h, radius, alpha, (r, g, b))
DOC_GLYPH = (
    (-72.0, -134.0, 48.0, 12.0, 12.0, 0.95, (120, 146, 255)),
    (-24.0, -84.0, 100.0, 10.0, 10.0, 0.74, (255, 255, 255)),
    (-52.0, -48.0, 72.0, 9.0, 9.0, 0.58, (255, 255, 255)),
    (-38.0, -12.0, 86.0, 9.0, 9.0, 0.58, (255, 255, 255)),
    (-58.0, 24.0, 66.0, 9.0, 9.0, 0.52, (255, 255, 255)),
    (-30.0, 60.0, 94.0, 9.0, 9.0, 0.48, (255, 255, 255)),
    (-64.0, 96.0, 54.0, 9.0, 9.0, 0.42, (255, 255, 255)),
    (74.0, 136.0, 38.0, 15.0, 15.0, 0.88, (146, 126, 255)),
)


# ---------------------------------------------------------------------------
# 基础数学 / 绘图工具
# ---------------------------------------------------------------------------
def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    if value < low:
        return low
    if value > high:
        return high
    return value


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def sd_rounded_rect(
    px: float, py: float, cx: float, cy: float, hw: float, hh: float, radius: float
) -> float:
    """圆角矩形的有符号距离（内部为负，单位：设计像素）。"""
    qx = abs(px - cx) - (hw - radius)
    qy = abs(py - cy) - (hh - radius)
    ax = qx if qx > 0.0 else 0.0
    ay = qy if qy > 0.0 else 0.0
    outside = math.hypot(ax, ay)
    inside = qx if qx > qy else qy
    if inside > 0.0:
        inside = 0.0
    return outside + inside - radius


def gradient_at(t: float) -> tuple[float, float, float]:
    t = clamp(t)
    prev_t, prev_c = GRADIENT_STOPS[0]
    for stop, color in GRADIENT_STOPS[1:]:
        if t <= stop:
            u = (t - prev_t) / (stop - prev_t)
            return (
                lerp(float(prev_c[0]), float(color[0]), u),
                lerp(float(prev_c[1]), float(color[1]), u),
                lerp(float(prev_c[2]), float(color[2]), u),
            )
        prev_t, prev_c = stop, color
    last = GRADIENT_STOPS[-1][1]
    return float(last[0]), float(last[1]), float(last[2])


def glow(dx: float, dy: float, radius: float) -> float:
    dist = math.hypot(dx, dy) / radius
    if dist >= 1.0:
        return 0.0
    return 1.0 - dist


def blend(
    buf: bytearray, width: int, x: int, y: int, r: float, g: float, b: float, a: float
) -> None:
    """把直通 alpha 的颜色 src-over 合成到 RGBA 缓冲区。"""
    if a <= 0.0:
        return
    if a > 1.0:
        a = 1.0
    i = (y * width + x) * 4
    da = buf[i + 3] / 255.0
    if da <= 0.0:
        buf[i] = int(r + 0.5)
        buf[i + 1] = int(g + 0.5)
        buf[i + 2] = int(b + 0.5)
        buf[i + 3] = int(a * 255.0 + 0.5)
        return
    wd = da * (1.0 - a)
    oa = a + wd
    inv = 1.0 / oa
    vr = (r * a + buf[i] * wd) * inv
    vg = (g * a + buf[i + 1] * wd) * inv
    vb = (b * a + buf[i + 2] * wd) * inv
    va = oa * 255.0
    buf[i] = 0 if vr < 0.0 else (255 if vr > 255.0 else int(vr + 0.5))
    buf[i + 1] = 0 if vg < 0.0 else (255 if vg > 255.0 else int(vg + 0.5))
    buf[i + 2] = 0 if vb < 0.0 else (255 if vb > 255.0 else int(vb + 0.5))
    buf[i + 3] = 0 if va < 0.0 else (255 if va > 255.0 else int(va + 0.5))


# ---------------------------------------------------------------------------
# 渲染
# ---------------------------------------------------------------------------
def render(size: int) -> bytearray:
    """按目标边长渲染 RGBA 位图（逐尺寸解析抗锯齿，非缩放位图）。"""
    scale = size / DESIGN
    buf = bytearray(size * size * 4)
    detailed = size >= 96

    # ---------------- Pass 1：圆角底色 + 液态渐变 + 光泽 + 内描边 ----------------
    for y in range(size):
        py = (y + 0.5) / scale
        for x in range(size):
            px = (x + 0.5) / scale
            d = sd_rounded_rect(px, py, BG_CX, BG_CY, BG_HALF, BG_HALF, BG_RADIUS)
            cov = clamp(0.5 - d * scale)
            if cov <= 0.0:
                continue

            t = ((px - 40.0) * 0.55 + (py - 40.0) * 0.45) / 944.0
            r, g, b = gradient_at(t)

            # 液态光斑 1：左上冷光
            w = glow(px - 278.0, py - 214.0, 430.0)
            if w > 0.0:
                k = w * w * 0.46
                r = r * (1.0 - k) + 118.0 * k
                g = g * (1.0 - k) + 202.0 * k
                b = b * (1.0 - k) + 255.0 * k

            # 液态光斑 2：右下紫光
            w = glow(px - 792.0, py - 838.0, 450.0)
            if w > 0.0:
                k = w * w * 0.42
                r = r * (1.0 - k) + 206.0 * k
                g = g * (1.0 - k) + 96.0 * k
                b = b * (1.0 - k) + 255.0 * k

            # 顶部玻璃光泽（向下渐隐）
            if py < 600.0:
                top_t = clamp((600.0 - py) / 520.0)
                horiz = 0.58 + 0.42 * clamp(1.0 - abs(px - 512.0) / 520.0)
                k = 0.22 * (top_t ** 1.7) * horiz
                if k > 0.0:
                    r += (255.0 - r) * k
                    g += (255.0 - g) * k
                    b += (255.0 - b) * k

            # 底部压暗，增强体积感
            if py > 660.0:
                bot_t = clamp((py - 660.0) / 340.0)
                k = bot_t * 0.24
                r = r * (1.0 - k) + 40.0 * k
                g = g * (1.0 - k) + 22.0 * k
                b = b * (1.0 - k) + 108.0 * k

            # 内侧描边高光（顶部更亮）
            if d > -16.0:
                ring = 1.0 - abs(d + 4.2) / 3.4
                if ring > 0.0:
                    topness = clamp((800.0 - py) / 720.0)
                    k = clamp(ring) * (0.14 + 0.38 * topness)
                    r += (255.0 - r) * k
                    g += (255.0 - g) * k
                    b += (255.0 - b) * k

            blend(buf, size, x, y, r, g, b, cov)

    # ---------------- Pass 2：玻璃文档卡片（柔化投影 + 玻璃填充 + 描边） ----------------
    for cx, cy, angle, hw, hh, rad, a_top, a_bot, stroke_a in CARDS:
        theta = math.radians(angle)
        cos_t = math.cos(theta)
        sin_t = math.sin(theta)
        reach = math.hypot(hw, hh) + 46.0
        x0 = max(0, int((cx - reach) * scale) - 1)
        x1 = min(size - 1, int((cx + reach) * scale) + 1)
        y0 = max(0, int((cy - reach) * scale) - 1)
        y1 = min(size - 1, int((cy + reach) * scale) + 1)

        for y in range(y0, y1 + 1):
            py = (y + 0.5) / scale
            for x in range(x0, x1 + 1):
                px = (x + 0.5) / scale
                d_bg = sd_rounded_rect(px, py, BG_CX, BG_CY, BG_HALF, BG_HALF, BG_RADIUS)
                cov_bg = clamp(0.5 - d_bg * scale)
                if cov_bg <= 0.0:
                    continue

                dx = px - cx
                dy = py - cy
                lx = dx * cos_t + dy * sin_t
                ly = -dx * sin_t + dy * cos_t
                d_card = sd_rounded_rect(lx, ly, 0.0, 0.0, hw, hh, rad)

                # 柔化投影：向右下偏移，超出 42 设计像素后自然消失
                sh = sd_rounded_rect(px - 14.0, py - 26.0, cx, cy, hw, hh, rad)
                if sh < 42.0:
                    fade = clamp(1.0 - sh / 42.0)
                    if fade > 0.0:
                        blend(buf, size, x, y, 26.0, 14.0, 76.0, 0.24 * fade * fade * cov_bg)

                cov = clamp(0.5 - d_card * scale)
                if cov > 0.0:
                    ty = clamp((ly + hh) / (2.0 * hh))
                    base_a = lerp(a_top, a_bot, ty)
                    cr = lerp(255.0, 226.0, ty)
                    cg = lerp(255.0, 232.0, ty)
                    blend(buf, size, x, y, cr, cg, 255.0, base_a * cov * cov_bg)

                    ring = 1.0 - abs(d_card + 2.4) / 2.6
                    if ring > 0.0:
                        sa = clamp(ring) * stroke_a * (0.85 + 0.15 * (1.0 - ty)) * cov * cov_bg
                        blend(buf, size, x, y, 255.0, 255.0, 255.0, sa)

    # ---------------- Pass 3：前景卡片上的文档符号 ----------------
    if detailed:
        f_cx, f_cy, f_angle, _f_hw, _f_hh, _f_rad, _f_at, _f_ab, _f_sa = CARDS[-1]
        theta = math.radians(f_angle)
        cos_t = math.cos(theta)
        sin_t = math.sin(theta)
        for gx, gy, ghw, ghh, grad, galpha, gcolor in DOC_GLYPH:
            wx = f_cx + gx * cos_t - gy * sin_t
            wy = f_cy + gx * sin_t + gy * cos_t
            reach = math.hypot(ghw, ghh) + 10.0
            x0 = max(0, int((wx - reach) * scale) - 1)
            x1 = min(size - 1, int((wx + reach) * scale) + 1)
            y0 = max(0, int((wy - reach) * scale) - 1)
            y1 = min(size - 1, int((wy + reach) * scale) + 1)
            for y in range(y0, y1 + 1):
                py = (y + 0.5) / scale
                for x in range(x0, x1 + 1):
                    px = (x + 0.5) / scale
                    dx = px - f_cx
                    dy = py - f_cy
                    lx = dx * cos_t + dy * sin_t - gx
                    ly = -dx * sin_t + dy * cos_t - gy
                    d = sd_rounded_rect(lx, ly, 0.0, 0.0, ghw, ghh, grad)
                    cov = clamp(0.5 - d * scale)
                    if cov > 0.0:
                        blend(buf, size, x, y, gcolor[0], gcolor[1], gcolor[2], galpha * cov)

    # ---------------- Pass 4：顶部晶莹椭圆弧光 ----------------
    if size >= 64:
        arc_cx = 512.0
        arc_cy = 322.0
        rx = 352.0
        ry = 208.0
        x0 = max(0, int((arc_cx - rx - 44.0) * scale) - 1)
        x1 = min(size - 1, int((arc_cx + rx + 44.0) * scale) + 1)
        y0 = max(0, int((arc_cy - ry - 44.0) * scale) - 1)
        y1 = min(size - 1, int((arc_cy + ry * 0.1) * scale) + 1)
        for y in range(y0, y1 + 1):
            py = (y + 0.5) / scale
            fade_y = clamp((arc_cy - py) / (ry * 0.95)) ** 0.75
            if fade_y <= 0.0:
                continue
            for x in range(x0, x1 + 1):
                px = (x + 0.5) / scale
                e = math.hypot((px - arc_cx) / rx, (py - arc_cy) / ry)
                if e < 0.84 or e > 1.10:
                    continue
                band = clamp(1.0 - abs(e - 0.985) / 0.028)
                soft = clamp(1.0 - abs(e - 0.985) / 0.085)
                if band <= 0.0 and soft <= 0.0:
                    continue
                d_bg = sd_rounded_rect(px, py, BG_CX, BG_CY, BG_HALF, BG_HALF, BG_RADIUS)
                cov_bg = clamp(0.5 - d_bg * scale)
                if cov_bg <= 0.0:
                    continue
                a = (band * 0.62 + soft * soft * 0.14) * fade_y * cov_bg
                if a > 0.0:
                    blend(buf, size, x, y, 255.0, 255.0, 255.0, a)

    return buf


# ---------------------------------------------------------------------------
# 容器编码：PNG / ICO / ICNS
# ---------------------------------------------------------------------------
def png_bytes(width: int, height: int, rgba: bytearray) -> bytes:
    stride = width * 4
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type 0 (None)
        raw.extend(rgba[y * stride : (y + 1) * stride])
    compressed = zlib.compress(bytes(raw), 9)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )


def ico_bytes(entries: list[tuple[int, bytes]]) -> bytes:
    """PNG-in-ICO：每个尺寸一个 PNG 条目（Vista+ / Windows 10+ 标准格式）。"""
    count = len(entries)
    header = struct.pack("<HHH", 0, 1, count)
    offset = 6 + 16 * count
    directory = bytearray()
    payload = bytearray()
    for size, png in entries:
        dim = 0 if size >= 256 else size
        directory.extend(
            struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset)
        )
        offset += len(png)
        payload.extend(png)
    return bytes(header) + bytes(directory) + bytes(payload)


def icns_bytes(entries: list[tuple[bytes, bytes]]) -> bytes:
    body = bytearray()
    for tag, png in entries:
        body.extend(tag + struct.pack(">I", 8 + len(png)) + png)
    return b"icns" + struct.pack(">I", 8 + len(body)) + bytes(body)


# ---------------------------------------------------------------------------
# 自检：文件头 / 容器结构合法性
# ---------------------------------------------------------------------------
def verify_png(data: bytes, expect: int | None = None) -> tuple[int, int]:
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("PNG 签名非法")
    if data[12:16] != b"IHDR":
        raise ValueError("PNG 缺少 IHDR")
    width, height = struct.unpack(">II", data[16:24])
    if expect is not None and (width != expect or height != expect):
        raise ValueError(f"PNG 尺寸异常: {width}x{height} != {expect}")
    return width, height


def verify_ico(data: bytes) -> list[int]:
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    if reserved != 0 or kind != 1 or count == 0:
        raise ValueError("ICO 头非法")
    sizes: list[int] = []
    for i in range(count):
        entry = data[6 + 16 * i : 6 + 16 * (i + 1)]
        w, h, _colors, _res, planes, bits, size, offset = struct.unpack(
            "<BBBBHHII", entry
        )
        if planes != 1 or bits != 32:
            raise ValueError("ICO 条目位深非法")
        blob = data[offset : offset + size]
        if len(blob) != size:
            raise ValueError("ICO 条目数据长度不足")
        pw, ph = verify_png(blob)
        real = 256 if w == 0 else w
        if pw != real or ph != real or h != w:
            raise ValueError("ICO 条目尺寸不一致")
        sizes.append(pw)
    return sizes


def verify_icns(data: bytes) -> list[bytes]:
    if data[:4] != b"icns":
        raise ValueError("ICNS 魔数非法")
    (total,) = struct.unpack(">I", data[4:8])
    if total != len(data):
        raise ValueError(f"ICNS 总长度不一致: {total} != {len(data)}")
    pos = 8
    tags: list[bytes] = []
    while pos < total:
        tag = data[pos : pos + 4]
        (length,) = struct.unpack(">I", data[pos + 4 : pos + 8])
        if length < 8 or pos + length > total:
            raise ValueError("ICNS chunk 长度非法")
        verify_png(data[pos + 8 : pos + length])
        tags.append(tag)
        pos += length
    if pos != total:
        raise ValueError("ICNS chunk 未对齐")
    return tags


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main() -> int:
    ICON_DIR.mkdir(parents=True, exist_ok=True)
    rendered: dict[int, bytearray] = {}

    def bitmap(size: int) -> bytearray:
        if size not in rendered:
            rendered[size] = render(size)
        return rendered[size]

    def png_for(size: int) -> bytes:
        return png_bytes(size, size, bitmap(size))

    files: list[tuple[str, bytes]] = []

    # 主图标 + Tauri 必需 PNG
    for name, size in (
        ("icon.png", 1024),
        ("32x32.png", 32),
        ("128x128.png", 128),
        ("128x128@2x.png", 256),
    ):
        files.append((name, png_for(size)))

    # Windows：PNG-in-ICO（16/32/48/64/128/256）
    ico_sizes = (16, 32, 48, 64, 128, 256)
    files.append(
        ("icon.ico", ico_bytes([(s, png_for(s)) for s in ico_sizes]))
    )

    # macOS：标准 ICNS（内嵌 PNG chunks，覆盖 16 → 1024）
    icns_map = (
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
    )
    files.append(
        ("icon.icns", icns_bytes([(tag, png_for(size)) for tag, size in icns_map]))
    )

    # 写盘 + 校验
    for name, data in files:
        target = ICON_DIR / name
        target.write_bytes(data)
        if name.endswith(".png"):
            w, h = verify_png(data, 1024 if name == "icon.png" else None)
            info = f"{w}x{h}"
        elif name.endswith(".ico"):
            info = "sizes=" + ",".join(str(s) for s in verify_ico(data))
        else:
            info = "chunks=" + ",".join(
                tag.decode("ascii") for tag in verify_icns(data)
            )
        print(f"[generate_icon] OK  {name:<16} {len(data):>9} bytes  {info}")

    print(f"[generate_icon] 全部图标已写入: {ICON_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
