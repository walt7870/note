#!/usr/bin/env python3
"""Generate the README diagrams (HTML sources) and export them to SVG.

    python3 docs/diagrams/build.py            # html + export
    python3 docs/diagrams/build.py html       # regenerate src/*.html only
    python3 docs/diagrams/build.py export     # export src/*.html -> *.svg only

The HTML files in src/ are the diagram-design sources (one geometry, four
variants: zh/en x light/dark). Export runs the skill's export_svg.py and then
`system_fonts()`: README images cannot load web fonts, so the Google Fonts
@import is removed and the Geist / Instrument Serif families are dropped,
leaving system font stacks. Width / height attributes are added so GitHub
renders the image at its design size (scaled down to the column).
"""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE / "src"
SKILL = Path(os.environ.get("DIAGRAM_SKILL", "~/.codex/skills/diagram-design")).expanduser()
FITS_OUT = os.environ.get("DIAGRAM_FITS")  # optional: write text-fit manifest here

CJK = "'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Noto Sans SC', 'Microsoft YaHei'"
SANS = f"'Geist', -apple-system, 'Segoe UI', Helvetica, Arial, {CJK}, sans-serif"
MONO = f"'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, {CJK}, monospace"
SERIF = ("'Instrument Serif', Georgia, 'Times New Roman', 'Songti SC', 'STSong', "
         "'Noto Serif CJK SC', SimSun, serif")

# Colours come from the app's default theme preset (packages/theme, "crisp"): the
# diagrams use the same neutral greys and the single teal accent as the product UI.
# Only key names are mapped here; every hex value is read from the preset JSON.
PRESET_PATH = HERE.parent.parent / "packages" / "theme" / "presets" / "crisp.json"
GITHUB_COLUMN = 830   # README column width on GitHub; text is checked at this scale
MIN_RENDERED_PX = 9   # smallest allowed rendered font size at GITHUB_COLUMN


def hex_rgb(h: str):
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", h):
        raise SystemExit(f"bad colour in {PRESET_PATH.name}: {h!r}")
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def load_themes():
    preset = json.loads(PRESET_PATH.read_text(encoding="utf-8"))
    if preset.get("id") != "crisp":
        raise SystemExit(f"{PRESET_PATH} is not the crisp preset")
    themes = {}
    # role -> (section, key); node fill differs per mode so cards stand off the paper
    roles = {
        "paper": ("colors", "panel"), "ink": ("colors", "text"), "muted": ("colors", "text_2"),
        "soft": ("colors", "text_3"), "accent": ("colors", "accent"),
        "accent_text": ("colors", "accent_ink"),
        # HTTP / cross-zone calls: the strongest neutral (crisp has one hue only, kept for focal)
        "link": ("colors", "text"),
        # default connectors: the quietest readable neutral
        "wire": ("colors", "text_3"),
    }
    node_key = {"light": ("colors", "bg"), "dark": ("tokens", "surface_2")}
    extra = {"light": dict(tint=0.08, opt_stroke=0.30), "dark": dict(tint=0.14, opt_stroke=0.40)}
    for mode in ("light", "dark"):
        t = {role: preset[sec][mode][key] for role, (sec, key) in roles.items()}
        sec, key = node_key[mode]
        t["node"] = preset[sec][mode][key]
        for role in ("ink", "muted", "accent"):
            t[f"{role}_rgb"] = hex_rgb(t[role])
        t.update(extra[mode])
        themes[mode] = t
    return themes


THEMES = load_themes()


def rgba(rgb, a):
    return f"rgba({rgb[0]},{rgb[1]},{rgb[2]},{a})"


def has_cjk(s: str) -> bool:
    return any(unicodedata.east_asian_width(ch) in "WF" for ch in s)


def est_width(s: str, size: float, mono: bool, ls_em: float = 0.0) -> float:
    total = 0.0
    for ch in s:
        if unicodedata.combining(ch):
            continue
        total += 1.0 if unicodedata.east_asian_width(ch) in "WF" else (0.62 if mono else 0.60)
    return (total + ls_em * len(s)) * size


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def ceil4(v: float) -> int:
    return int(math.ceil(v / 4.0) * 4)


def sign(v):
    return (v > 0) - (v < 0)


def ortho(pts, r=8):
    """Orthogonal polyline with quarter-curve corners of radius r."""
    d = f"M {pts[0][0]},{pts[0][1]}"
    for i in range(1, len(pts) - 1):
        (x0, y0), (x1, y1), (x2, y2) = pts[i - 1], pts[i], pts[i + 1]
        assert x0 == x1 or y0 == y1, f"diagonal segment {pts[i-1]}->{pts[i]}"
        a = (x1 - sign(x1 - x0) * r, y1 - sign(y1 - y0) * r)
        b = (x1 + sign(x2 - x1) * r, y1 + sign(y2 - y1) * r)
        d += f" L {a[0]},{a[1]} Q {x1},{y1} {b[0]},{b[1]}"
    (xa, ya), (xb, yb) = pts[-2], pts[-1]
    assert xa == xb or ya == yb, f"diagonal segment {pts[-2]}->{pts[-1]}"
    d += f" L {xb},{yb}"
    return d


class Canvas:
    LAYERS = ("bg", "zones", "arrows", "labels", "nodes", "top")

    def __init__(self, theme: str, lang: str, w: int, h: int):
        self.t = THEMES[theme]
        self.theme = theme
        self.lang = lang
        self.w, self.h = w, h
        self.layers = {k: [] for k in self.LAYERS}
        self.node_rects = []   # (x0, y0, x1, y1)
        self.masks = []        # (x0, y0, x1, y1, text)

    # ---- primitives -------------------------------------------------------
    def add(self, layer, el, fit=None):
        self.layers[layer].append((el, fit))

    def rect(self, layer, x, y, w, h, fill, stroke=None, sw=1, rx=0, dash=None):
        s = f'<rect x="{x}" y="{y}" width="{w}" height="{h}"'
        if rx:
            s += f' rx="{rx}"'
        s += f' fill="{fill}"'
        if stroke:
            s += f' stroke="{stroke}" stroke-width="{sw}"'
        if dash:
            s += f' stroke-dasharray="{dash}"'
        self.add(layer, s + "/>")

    def text(self, layer, x, y, s, size, fill, family, weight=None, anchor="middle",
             ls=None, italic=False, fit=None):
        a = f'<text x="{x}" y="{y}" fill="{fill}" font-size="{size}" font-family="{family}"'
        if weight:
            a += f' font-weight="{weight}"'
        if italic:
            a += ' font-style="italic"'
        if anchor != "start":
            a += f' text-anchor="{anchor}"'
        if ls:
            a += f' letter-spacing="{ls}em"'
        mono = family is MONO
        if size * GITHUB_COLUMN / self.w < MIN_RENDERED_PX - 1e-9:
            raise SystemExit(f"font {size}px renders below {MIN_RENDERED_PX}px at "
                             f"{GITHUB_COLUMN}px column (canvas {self.w}): {s!r}")
        w = est_width(s, size, mono, ls or 0)
        if fit is not None:
            room = fit[1] - fit[0]
            if w > room + 0.5:
                raise SystemExit(f"text does not fit ({w:.0f} > {room}): {s!r}")
        self.add(layer, a + f">{esc(s)}</text>", fit)
        return w

    # ---- text roles -------------------------------------------------------
    def label_style(self, s):
        """Arrow label register: mono 11 for Latin, 12px sans 500 for Han (>= 9px on GitHub)."""
        if has_cjk(s):
            return dict(size=12, family=SANS, weight=500, ls=None, h=16, base=12.5)
        return dict(size=11, family=MONO, weight=None, ls=0.02, h=16, base=12)

    def label(self, cx, cy, s, color, layer="labels"):
        """Masked label centred on (cx, cy)."""
        st = self.label_style(s)
        tw = est_width(s, st["size"], st["family"] is MONO, st["ls"] or 0)
        mw = ceil4(tw + 10)
        mx, my = cx - mw / 2, cy - st["h"] / 2
        self.rect(layer, mx, my, mw, st["h"], self.t["paper"], rx=2)
        self.text(layer, cx, my + st["base"], s, st["size"], color, st["family"], st["weight"],
                  ls=st["ls"], fit=(mx, mx + mw))
        if layer == "labels":
            self.masks.append((mx, my, mx + mw, my + st["h"], s))
        return mw

    def label_above(self, cx, y_line, s, color, gap=7):
        h = self.label_style(s)["h"]
        return self.label(cx, y_line - gap - h / 2, s, color)

    def label_beside(self, x_line, cy, s, color, side="right", gap=8):
        st = self.label_style(s)
        mw = ceil4(est_width(s, st["size"], st["family"] is MONO, st["ls"] or 0) + 10)
        cx = x_line + gap + mw / 2 if side == "right" else x_line - gap - mw / 2
        return self.label(cx, cy, s, color)

    # ---- connectors -------------------------------------------------------
    def arrow(self, pts, kind="muted", dash=False, open_head=False, width=None):
        t = self.t
        color = {"muted": t["wire"], "accent": t["accent"], "link": t["link"]}[kind]
        marker = {"muted": "arrow", "accent": "arrow-accent", "link": "arrow-link"}[kind]
        if open_head:
            marker = "arrow-open"
        sw = width or (1.6 if kind == "accent" else (1 if dash else (1.3 if kind == "link" else 1.2)))
        d = ortho(pts)
        s = f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{sw}"'
        if dash:
            s += f' stroke-dasharray="{dash if isinstance(dash, str) else "5,4"}"'
        s += f' marker-end="url(#{marker})"/>'
        self.add("arrows", s)

    # ---- nodes ------------------------------------------------------------
    def node_style(self, kind):
        t = self.t
        ink, mut, acc = t["ink_rgb"], t["muted_rgb"], t["accent_rgb"]
        return {
            "focal": (rgba(acc, t["tint"]), t["accent"], None),
            "backend": (t["node"], t["ink"] if self.theme == "light" else rgba(ink, 0.70), None),
            "store": (rgba(ink, 0.05), t["muted"], None),
            "external": (rgba(ink, 0.03), rgba(ink, 0.30 if self.theme == "light" else 0.40), None),
            "input": (rgba(mut, 0.10), t["soft"], None),
            "optional": (rgba(ink, 0.02), rgba(ink, t["opt_stroke"]), "4,3"),
        }[kind]

    def node(self, x, y, w, h, kind, name, sub=None, tag=None, chips=None, name_y=None):
        t = self.t
        fill, stroke, dash = self.node_style(kind)
        self.node_rects.append((x, y, x + w, y + h, name))
        self.rect("nodes", x, y, w, h, t["paper"], rx=6)
        self.rect("nodes", x, y, w, h, fill, stroke, 1, rx=6, dash=dash)
        if tag:
            tw = ceil4(est_width(tag, 11, True, 0.04) + 8)
            tcol = t["accent_text"] if kind == "focal" else t["soft"]
            tstroke = rgba(t["accent_rgb"], 0.5) if kind == "focal" else rgba(t["ink_rgb"], 0.25)
            self.rect("nodes", x + 6, y + 6, tw, 16, "transparent", tstroke, 0.8, rx=2)
            self.text("nodes", x + 6 + tw / 2, y + 18, tag, 11, tcol, MONO, ls=0.04,
                      fit=(x + 6, x + 6 + tw))
        cx = x + w / 2
        inner = (x + 8, x + w - 8)
        ny = name_y if name_y is not None else (y + 38 if sub else y + h / 2 + 4)
        self.text("nodes", cx, ny, name, 12, t["ink"], SANS, 600, fit=inner)
        if sub:
            if has_cjk(sub):
                self.text("nodes", cx, ny + 17, sub, 12, t["muted"], SANS, 400, fit=inner)
            else:
                self.text("nodes", cx, ny + 17, sub, 11, t["muted"], MONO, fit=inner)
        if chips:
            cy = y + 64
            for cname, cver in chips:
                cw = w - 16
                self.rect("nodes", x + 8, cy, cw, 24, rgba(t["ink_rgb"], 0.05), t["muted"], 0.8, rx=4)
                nw = self.text("nodes", x + 16, cy + 16, cname, 12, t["ink"], SANS, anchor="start",
                               fit=(x + 16, x + w - 16))
                vw = est_width(cver, 11, True) if not has_cjk(cver) else est_width(cver, 12, False)
                if nw + vw + 8 > cw - 16:
                    raise SystemExit(f"chip too narrow: {cname} {cver}")
                self.text("nodes", x + w - 16, cy + 16, cver, 11 if not has_cjk(cver) else 12,
                          t["muted"], MONO if not has_cjk(cver) else SANS, anchor="end",
                          fit=(x + 16, x + w - 16))
                cy += 32

    def zone(self, x, y, w, h, label, security=False, align="left"):
        t = self.t
        if security:
            self.rect("zones", x, y, w, h, rgba(t["ink_rgb"], 0.035), rgba(t["ink_rgb"], 0.50),
                      1, rx=8, dash="4,4")
            col = t["ink"]
        else:
            self.rect("zones", x, y, w, h, rgba(t["ink_rgb"], 0.025), rgba(t["ink_rgb"], 0.22),
                      0.8, rx=8, dash="4,4")
            col = t["muted"]
        st = self.zone_style(label)
        tw = est_width(label, st["size"], st["family"] is MONO, st["ls"] or 0)
        mw = ceil4(tw + 12)
        mx = x + 12 if align == "left" else x + w - 12 - mw
        self.rect("zones", mx, y + 4, mw, st["h"], t["paper"], rx=2)
        self.text("zones", mx + mw / 2, y + 4 + st["base"], label, st["size"], col, st["family"],
                  st["weight"], ls=st["ls"], fit=(mx, mx + mw))

    def zone_style(self, s):
        if has_cjk(s):
            return dict(size=12, family=SANS, weight=500, ls=None, h=16, base=12.5)
        return dict(size=11, family=MONO, weight=500, ls=0.06, h=16, base=12)

    def callout(self, x, y, s, leader, anchor="start"):
        t = self.t
        if has_cjk(s):
            self.text("top", x, y, s, 14, t["ink"], SERIF, anchor=anchor)
        else:
            self.text("top", x, y, s, 14, t["ink"], SERIF, italic=True, anchor=anchor)
        self.add("top", f'<path d="{leader[0]}" fill="none" stroke="{rgba(t["ink_rgb"], 0.45)}" '
                        f'stroke-width="1" stroke-dasharray="4,3"/>')
        lx, ly = leader[1]
        self.add("top", f'<circle cx="{lx}" cy="{ly}" r="2" fill="{t["ink"]}"/>')

    # ---- legend -----------------------------------------------------------
    def legend(self, y, items):
        """items: list of (kind, text); kind is a node kind or line:<style>."""
        t = self.t
        zh = self.lang == "zh"
        self.add("top", f'<line x1="40" y1="{y}" x2="{self.w - 40}" y2="{y}" '
                        f'stroke="{rgba(t["ink_rgb"], 0.12)}" stroke-width="0.8"/>')
        ty = y + 26
        if zh:
            lw = self.text("top", 40, ty, "图例", 12, t["muted"], SANS, 500, anchor="start")
        else:
            lw = self.text("top", 40, ty, "LEGEND", 11, t["muted"], MONO, 500, anchor="start", ls=0.08)
        x = 40 + lw + 24
        size = 12 if zh else 11
        for kind, s in items:
            sw_w = 28 if kind.startswith("line:") else 16
            tw = est_width(s, size, False)
            if x + sw_w + 6 + tw > self.w - 40:
                x = 40 + lw + 24
                ty += 24
                if ty > self.h - 16:
                    raise SystemExit(f"legend overflow at {s!r}")
            if kind.startswith("line:"):
                style = kind[5:]
                col = {"link": t["link"], "muted": t["wire"], "accent": t["accent"],
                       "dash": t["wire"], "open": t["wire"]}[style]
                mk = {"link": "arrow-link", "muted": "arrow", "accent": "arrow-accent",
                      "dash": "arrow", "open": "arrow-open"}[style]
                dash = ' stroke-dasharray="5,4"' if style in ("dash", "open") else ""
                self.add("top", f'<line x1="{x}" y1="{ty - 4}" x2="{x + sw_w - 2}" y2="{ty - 4}" '
                                f'stroke="{col}" stroke-width="1.2"{dash} marker-end="url(#{mk})"/>')
            elif kind == "zone-security":
                self.rect("top", x, ty - 10, sw_w, 12, rgba(t["ink_rgb"], 0.035),
                          rgba(t["ink_rgb"], 0.50), 1, rx=2, dash="3,2")
            else:
                fill, stroke, dash = self.node_style(kind)
                self.rect("top", x, ty - 10, sw_w, 12, fill, stroke, 1, rx=2,
                          dash="3,2" if dash else None)
            x += sw_w + 6
            self.text("top", x, ty, s, size, t["muted"], SANS, anchor="start")
            x += tw + 24

    # ---- checks + output --------------------------------------------------
    def check(self):
        for (mx0, my0, mx1, my1, s) in self.masks:
            for (nx0, ny0, nx1, ny1, name) in self.node_rects:
                if mx0 < nx1 and mx1 > nx0 and my0 < ny1 and my1 > ny0:
                    raise SystemExit(f"label mask {s!r} overlaps node {name!r}")
        for i, a in enumerate(self.masks):
            for b in self.masks[i + 1:]:
                if a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]:
                    raise SystemExit(f"label masks overlap: {a[4]!r} / {b[4]!r}")

    def defs(self):
        t = self.t
        return (
            f'<marker id="arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="{t["wire"]}"/></marker>\n'
            f'          <marker id="arrow-accent" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="{t["accent"]}"/></marker>\n'
            f'          <marker id="arrow-link" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="{t["link"]}"/></marker>\n'
            f'          <marker id="arrow-open" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polyline points="0 0, 8 3, 0 6" fill="none" stroke="{t["wire"]}" stroke-width="1.2"/></marker>'
        )

    def body(self):
        self.check()
        out, fits = [], []
        for layer in self.LAYERS:
            for el, fit in self.layers[layer]:
                out.append("        " + el)
                if el.startswith("<text"):
                    fits.append(fit)
        return "\n".join(out), fits


# --------------------------------------------------------------------------
# Strings
# --------------------------------------------------------------------------

def T(lang, zh, en):
    return zh if lang == "zh" else en


# --------------------------------------------------------------------------
# 1. Architecture
# --------------------------------------------------------------------------

def d_architecture(c: Canvas):
    L = c.lang
    # zones
    c.zone(40, 48, 264, 304, T(L, "客户端", "CLIENTS"))
    c.zone(320, 136, 600, 128, T(L, "服务器 jd", "SERVER · JD"))
    c.zone(320, 392, 600, 128, T(L, "本机 macOS", "LOCAL · MACOS"), align="right")

    # arrows: clients -> openresty left edge (ports 192 / 208 / 224)
    c.arrow([(288, 120), (312, 120), (312, 192), (336, 192)], "link")
    c.arrow([(288, 208), (336, 208)], "link")
    c.arrow([(288, 296), (312, 296), (312, 224), (336, 224)], "link")
    # openresty -> note-server -> store
    c.arrow([(464, 208), (536, 208)], "muted")
    c.arrow([(704, 208), (760, 208)], "muted")
    # local: CLI and MCP -> openresty bottom edge (ports 376 / 432)
    c.arrow([(376, 432), (376, 240)], "link")
    c.arrow([(616, 432), (616, 328), (432, 328), (432, 240)], "link")
    # agents -> MCP
    c.arrow([(744, 464), (680, 464)], "muted")

    c.label_above(500, 208, T(L, "反向代理", "PROXY"), c.t["muted"])
    c.label_above(524, 328, T(L, "HTTPS + 个人令牌", "HTTPS + API TOKEN"), c.t["link"])
    c.label_above(712, 464, "STDIO", c.t["muted"])

    # nodes
    c.node(56, 88, 232, 64, "input", T(L, "电脑", "Desktop"),
           T(L, "浏览器 / Windows 客户端（Tauri）", "browser / Windows (Tauri)"), "PC")
    c.node(56, 176, 232, 64, "input", T(L, "安卓手机与平板", "Android phone · tablet"),
           "Capacitor", "APK")
    c.node(56, 264, 232, 64, "input", T(L, "浏览器扩展「笔记剪藏」", "Clipper extension"),
           T(L, "随手收藏 · 站点收藏同步", "clip pages · sync favorites"), "MV3")
    c.node(336, 176, 128, 64, "external", "openresty", "HTTPS · /note/", "443")
    c.node(536, 176, 168, 64, "focal", "note-server", T(L, "axum · 图片子进程", "axum · image worker"), "RUST")
    c.node(760, 176, 144, 64, "store", "SQLite + FTS5", T(L, "note.db · 附件目录", "note.db · files"), "DB")
    c.node(336, 432, 136, 64, "backend", "note CLI", T(L, "脚本与终端", "scripts · shell"), "CLI")
    c.node(552, 432, 128, 64, "focal", "note-mcp", T(L, "MCP（stdio）", "MCP · stdio"), "MCP")
    c.node(744, 432, 160, 64, "input", "Claude Code · Codex", T(L, "个人 API 令牌", "personal token"))

    # multi-user note: an annotation, not a node (budget stays at 9 nodes)
    if L == "zh":
        c.callout(904, 300, "多用户：数据按用户隔离，邀请码注册，邮件验证",
                  ("M 840 286 Q 844 264 832 244", (832, 242)), anchor="end")
    else:
        c.callout(904, 300, "multi-user: data isolated per user, invite sign-up, email check",
                  ("M 840 286 Q 844 264 832 244", (832, 242)), anchor="end")

    c.legend(560, [
        ("focal", T(L, "重点组件", "Focal")),
        ("backend", T(L, "本机工具", "Local tool")),
        ("external", T(L, "反向代理", "Proxy")),
        ("store", T(L, "存储", "Store")),
        ("input", T(L, "客户端 / 读取方", "Client / reader")),
        ("line:link", T(L, "HTTPS 请求", "HTTPS request")),
        ("line:muted", T(L, "本机内调用", "Local call")),
    ])


ARCH = dict(
    name="architecture", w=960, h=640, fn=d_architecture,
    eyebrow=("架构 · 笔记程序", "Architecture · note"),
    title=("笔记程序：各端经同一套 REST 接口读写", "note: every client talks to one REST API"),
    desc=("架构图：电脑浏览器与 Windows 客户端（Tauri）、安卓手机与平板（Capacitor）经 openresty 访问 Rust 版 note-server"
          "（axum，systemd 运行），数据存 SQLite+FTS5 与附件目录，按用户隔离，凭邀请码注册并验证邮箱；"
          "浏览器扩展「笔记剪藏」用个人令牌收藏网页并同步各站点收藏；图片在服务端子进程里去定位、转码、生成缩略图；"
          "本机 note CLI 与 note-mcp 用个人 API 令牌走同一套 HTTPS 接口，供 Claude Code 和 Codex 读取。iOS 与鸿蒙为后续。",
          "Architecture diagram: the desktop browser and Windows client (Tauri) and the Android phone and tablet app "
          "(Capacitor) reach the Rust note-server (axum, run by systemd) through openresty; notes live in SQLite with "
          "FTS5 plus an attachment directory, isolated per user, with invite-code sign-up and email verification; the "
          "Clipper browser extension saves pages and syncs site favorites with a personal token; images are stripped of "
          "location, converted and thumbnailed in a child process; the "
          "local note CLI and note-mcp use a personal API token on the same HTTPS API so Claude Code and Codex can "
          "read notes. iOS and HarmonyOS are planned."),
)


# --------------------------------------------------------------------------
# 2. Capture flow (Data flow)
# --------------------------------------------------------------------------

def d_capture(c: Canvas):
    L, t = c.lang, c.t
    W = c.w
    col0, steps_x0, slot = 40, 160, 152
    lanes = [(96, 200), (200, 328), (328, 432)]
    cxs = [steps_x0 + slot * j + slot // 2 for j in range(5)]  # 236 388 540 692 844
    NW = 112

    def nx(j):
        return cxs[j] - NW // 2

    # lane bands
    c.rect("bg", steps_x0, lanes[1][0], W - 40 - steps_x0, lanes[1][1] - lanes[1][0],
           rgba(t["ink_rgb"], 0.025))
    for (y0, _y1) in lanes + [(lanes[-1][1], 0)]:
        c.add("bg", f'<line x1="{col0}" y1="{y0}" x2="{W - 40}" y2="{y0}" '
                    f'stroke="{rgba(t["ink_rgb"], 0.12)}" stroke-width="0.8"/>')
    c.add("bg", f'<line x1="{steps_x0}" y1="{lanes[0][0]}" x2="{steps_x0}" y2="{lanes[-1][1]}" '
                f'stroke="{rgba(t["ink_rgb"], 0.20)}" stroke-width="1"/>')

    # step header
    steps = [("01", T(L, "采集", "CAPTURE")), ("02", T(L, "入箱", "INBOX")),
             ("03", T(L, "整理", "ORGANIZE")), ("04", T(L, "检索", "RETRIEVE")),
             ("05", T(L, "登记", "RECORD"))]
    for j, (num, lab) in enumerate(steps):
        focal = j == 1
        cx = cxs[j]
        c.rect("bg", cx - 16, 42, 32, 20, rgba(t["accent_rgb"], 0.20) if focal else rgba(t["ink_rgb"], 0.10), rx=10)
        c.text("bg", cx, 56, num, 11, t["accent_text"] if focal else t["ink"], MONO, 600, fit=(cx - 16, cx + 16))
        if has_cjk(lab):
            c.text("bg", cx, 84, lab, 12, t["accent_text"] if focal else t["muted"], SANS, 500)
        else:
            c.text("bg", cx, 83, lab, 11, t["accent_text"] if focal else t["muted"], MONO, 500, ls=0.08)

    # lane labels
    lane_names = [
        (T(L, "我", "ME"), T(L, "手机 · 电脑", "PHONE · DESKTOP")),
        ("note-server", T(L, "Rust 服务端", "RUST SERVICE")),
        ("Agent", "Claude · Codex"),
    ]
    for k, (a, b) in enumerate(lane_names):
        y0, y1 = lanes[k]
        my = (y0 + y1) / 2
        for i, s in enumerate((a, b)):
            yy = my - 4 + i * 18
            if has_cjk(s) or (L == "zh"):
                c.text("bg", 100, yy, s, 12, t["ink"] if i == 0 else t["muted"], SANS,
                       600 if i == 0 else 400, fit=(44, 156))
            else:
                c.text("bg", 100, yy, s.upper() if i == 0 else s, 11,
                       t["ink"] if i == 0 else t["muted"], MONO, 600 if i == 0 else None,
                       ls=0.02, fit=(44, 156))

    # private boundary around the server lane
    c.zone(164, 204, 752, 120, T(L, "私有、按用户隔离", "PRIVATE · PER USER"),
           security=True, align="right")

    ny = [116, 236, 348]  # node top per lane (h = 64)
    mid = [y + 32 for y in ny]

    # arrows
    c.arrow([(nx(0) + NW, mid[0]), (cxs[1], mid[0]), (cxs[1], ny[1])], "accent")
    c.arrow([(nx(0) + NW, mid[2]), (cxs[1], mid[2]), (cxs[1], ny[1] + 64)], "muted")
    c.arrow([(nx(1) + NW, mid[1]), (464, mid[1]), (464, mid[0]), (nx(2), mid[0])], "muted")
    c.arrow([(cxs[2], ny[1]), (cxs[2], ny[0] + 64)], "muted", dash="5,4")
    c.arrow([(nx(2) + NW, mid[0]), (cxs[3], mid[0]), (cxs[3], ny[1])], "muted")
    c.arrow([(cxs[3], ny[1] + 64), (cxs[3], ny[2])], "link")
    c.arrow([(nx(3) + NW, mid[2]), (nx(4), mid[2])], "muted")
    c.arrow([(cxs[4], ny[2]), (cxs[4], mid[1]), (nx(3) + NW, mid[1])], "muted", dash="5,4")

    c.label_beside(cxs[1], 168, T(L, "分享原文", "RAW TEXT"), t["accent_text"])

    # nodes
    c.node(nx(0), ny[0], NW, 64, "input", T(L, "分享 · 速记", "Share · memo"),
           T(L, "安卓分享 · Web", "Android · Web"))
    c.node(nx(0), ny[2], NW, 64, "backend", "create_memo", T(L, "MCP 写入", "MCP · write"))
    c.node(nx(1), ny[1], NW, 64, "focal", T(L, "收件箱", "Inbox"), T(L, "原文先存", "raw text first"))
    c.node(nx(2), ny[0], NW, 64, "input", T(L, "人工整理", "Manual triage"), T(L, "确认或改分类", "confirm/refile"))
    c.node(nx(2), ny[1], NW, 64, "optional", T(L, "LLM 分类建议", "LLM suggest"), T(L, "预留 · 只给建议", "hint only"))
    c.node(nx(3), ny[1], NW, 64, "store", T(L, "知识库与标签", "Spaces · tags"), T(L, "文档树 · 标签", "tree · tags"))
    c.node(nx(3), ny[2], NW, 64, "backend", "search_notes", T(L, "全文检索", "full-text"))
    c.node(nx(4), ny[2], NW, 64, "backend", "record_usage", T(L, "登记用途", "who used it"))

    # callout: enrichment is best effort
    if L == "zh":
        c.callout(404, 452, "来源补全尽力而为，抓不到也保留原文",
                  ("M 428 440 Q 436 380 428 304", (428, 304)))
    else:
        c.callout(404, 452, "source enrichment is best-effort; raw text is kept",
                  ("M 428 438 Q 436 380 428 304", (428, 304)))

    c.legend(480, [
        ("focal", T(L, "重点", "Focal")),
        ("input", T(L, "人工", "Manual")),
        ("backend", T(L, "接口", "Tool")),
        ("store", T(L, "存储", "Store")),
        ("optional", T(L, "预留", "Reserved")),
        ("zone-security", T(L, "私有：原文不进公开仓库", "Private: not in public repos")),
        ("line:accent", T(L, "主路径", "Main path")),
        ("line:link", T(L, "读取", "Read")),
        ("line:dash", T(L, "建议 · 回写", "Side path")),
    ])


CAPTURE = dict(
    name="capture-flow", w=960, h=552, fn=d_capture,
    eyebrow=("数据流 · 笔记程序", "Data flow · note"),
    title=("从随手收到被用上：一条笔记的流转", "From capture to reuse: how a note moves"),
    desc=("数据流图：系统分享、速记和 agent 的 create_memo 先把原文存进收件箱，人工整理后归入知识库与标签，"
          "agent 用 search_notes 检索并用 record_usage 登记用途；服务端数据私有，原文不写进公开仓库。",
          "Data flow diagram: shares, quick memos and agent create_memo calls land raw text in the inbox, "
          "manual triage files notes into spaces and tags, and agents retrieve them with search_notes and "
          "log reuse with record_usage; the server data is private and raw text never goes into public repos."),
)


# --------------------------------------------------------------------------
# 3. Share sequence
# --------------------------------------------------------------------------

def d_share(c: Canvas):
    L, t = c.lang, c.t
    xs = [112, 296, 480, 664, 848]
    top, bottom = 96, 768
    ink = t["ink_rgb"]
    for x in xs:
        c.add("bg", f'<line x1="{x}" y1="{top}" x2="{x}" y2="{bottom}" stroke="{rgba(ink, 0.25)}" '
                    f'stroke-width="1" stroke-dasharray="3,3"/>')

    # alt fragment (ShareReceiver + Web)
    fx, fy, fw, fh = 432, 288, 280, 208
    c.rect("zones", fx, fy, fw, fh, rgba(ink, 0.025), rgba(ink, 0.25), 1, rx=4)
    c.rect("zones", fx, fy, 44, 20, t["paper"], rgba(ink, 0.25), 1, rx=2)
    c.text("zones", fx + 22, fy + 14, "ALT", 11, t["muted"], MONO, 500, ls=0.06, fit=(fx, fx + 44))
    c.add("zones", f'<line x1="{fx + 8}" y1="416" x2="{fx + fw - 8}" y2="416" stroke="{rgba(ink, 0.25)}" '
                   f'stroke-width="1" stroke-dasharray="4,3"/>')
    g1 = T(L, "[冷启动：进队列]", "[cold start: queued]")
    g2 = T(L, "[运行中：已挂监听]", "[running: listener set]")
    for gy, g in ((324, g1), (440, g2)):
        if has_cjk(g):
            c.text("zones", 496, gy, g, 12, t["muted"], SANS, anchor="start", fit=(fx, fx + fw))
        else:
            c.text("zones", 496, gy, g, 11, t["muted"], MONO, anchor="start", fit=(fx, fx + fw))

    # activation bars
    for x, y0, y1 in ((480, 188, 480), (664, 352, 688), (848, 596, 752)):
        c.rect("zones", x - 4, y0, 8, y1 - y0, rgba(ink, 0.07), t["muted"], 0.8)

    M, A, K = "muted", "accent", "link"
    # messages
    c.arrow([(112, 144), (292, 144)], M)
    c.arrow([(296, 192), (476, 192)], M)
    c.arrow([(484, 224), (520, 224), (520, 256), (488, 256)], M)          # self: copy images
    c.arrow([(660, 360), (488, 360)], M)                                   # getPending
    c.arrow([(484, 392), (656, 392)], M, dash="5,4")                       # return items
    c.arrow([(484, 472), (656, 472)], M, dash="5,4", open_head=True)       # shareReceived
    c.arrow([(668, 528), (704, 528), (704, 560), (672, 560)], M)          # self: open #/share
    c.arrow([(668, 600), (840, 600)], K)                                   # POST /share
    c.arrow([(844, 640), (672, 640)], A)                                   # 201
    c.arrow([(668, 680), (840, 680)], K)                                   # + /attachments
    c.arrow([(844, 712), (808, 712), (808, 744), (840, 744)], M, dash="5,4", open_head=True)  # enrich

    c.label_above(204, 144, T(L, "分享", "SHARE"), t["muted"])
    c.label_above(388, 192, "ACTION_SEND", t["muted"])
    c.label_beside(520, 240, T(L, "复制图片到缓存", "COPY TO CACHE"), t["muted"])
    c.label_above(572, 360, "getPending()", t["muted"])
    c.label_above(572, 392, "items[]", t["muted"])
    c.label_above(572, 472, "shareReceived", t["muted"])
    c.label_beside(704, 544, T(L, "打开 #/share 确认", "OPEN #/share"), t["muted"])
    c.label_above(756, 600, "POST /share", t["link"])
    c.label_above(756, 640, T(L, "201 · 入收件箱", "201 · INBOX"), t["accent_text"])
    c.label_above(756, 680, "+ /attachments", t["link"])
    c.label_beside(808, 728, T(L, "异步补全", "ASYNC ENRICH"), t["muted"], side="left")

    actors = [
        ("external", T(L, "其他 App", "Other apps"), T(L, "微信 · 小红书 · B站", "WeChat, XHS, Bili")),
        ("external", T(L, "安卓系统", "Android"), T(L, "系统分享面板", "system share sheet")),
        ("focal", "ShareReceiver", T(L, "原生插件", "native plugin")),
        ("input", T(L, "Web 分享页", "Web share page"), "#/share"),
        ("backend", "note-server", "/note/api/v1"),
    ]
    for x, (kind, name, sub) in zip(xs, actors):
        c.node(x - 72, 40, 144, 56, kind, name, sub, name_y=62)

    if L == "zh":
        c.callout(920, 800, "补全前校验目标地址，拒绝内网与本机（SSRF 防护）",
                  ("M 836 786 Q 828 768 824 748", (824, 746)), anchor="end")
    else:
        c.callout(920, 800, "enrich checks the target first: no private or loopback hosts (SSRF guard)",
                  ("M 836 786 Q 828 768 824 748", (824, 746)), anchor="end")

    c.legend(824, [
        ("line:link", T(L, "HTTPS 调用", "HTTPS call")),
        ("line:muted", T(L, "本机调用", "In-app call")),
        ("line:dash", T(L, "返回", "Return")),
        ("line:open", T(L, "异步事件", "Async event")),
        ("line:accent", T(L, "成功入箱", "Saved to inbox")),
        ("focal", T(L, "重点：原生插件", "Focal: plugin")),
    ])


SHARE = dict(
    name="share-sequence", w=960, h=872, fn=d_share,
    eyebrow=("时序 · 安卓分享", "Sequence · Android share"),
    title=("从其他 App 分享到收件箱", "Sharing from another app into the inbox"),
    desc=("时序图：其他 App 经安卓系统分享到 ShareReceiver 插件，插件把图片复制到缓存，冷启动时排队、运行中直接推事件；"
          "Web 分享页确认后 POST /share 并上传附件，服务端存入收件箱后异步补全来源并做 SSRF 防护。",
          "Sequence diagram: another app shares through Android to the ShareReceiver plugin, which copies "
          "images to cache and either queues the share on cold start or pushes an event when running; the web "
          "share page then posts to /share and uploads attachments, and the server files it in the inbox and "
          "enriches the source asynchronously behind an SSRF guard."),
)


# --------------------------------------------------------------------------
# 4. Deployment
# --------------------------------------------------------------------------

def d_deploy(c: Canvas):
    L, t = c.lang, c.t
    c.zone(40, 152, 200, 228, T(L, "本机 macOS", "LOCAL · MACOS"))
    c.zone(280, 32, 640, 512, T(L, "服务器 jd", "SERVER · JD"))

    # clients -> openresty -> note service
    c.arrow([(216, 104), (304, 104)], "link")
    c.arrow([(480, 104), (616, 104), (616, 192)], "muted")
    # local build: deploy.sh -> releases, release-clients.sh -> downloads/ and GitHub Releases
    c.arrow([(224, 232), (528, 232)], "link")
    c.arrow([(224, 332), (736, 332)], "link")
    c.arrow([(140, 356), (140, 420)], "link")
    # note service -> data, -> PMail (SMTP on loopback)
    c.arrow([(704, 248), (736, 248)], "muted")
    c.arrow([(680, 192), (680, 104), (736, 104)], "muted")
    # cron backup -> data
    c.arrow([(480, 476), (820, 476), (820, 388)], "muted", dash="5,4")

    c.label_above(260, 104, "HTTPS :443", t["link"])
    c.label_above(548, 104, "HTTP :18940", t["muted"])
    c.label_beside(680, 152, "SMTP :587", t["muted"])
    c.label_above(376, 232, T(L, "上传 releases/<ts>", "UPLOAD RELEASE"), t["link"])
    c.label_above(620, 332, T(L, "上传安装包", "UPLOAD CLIENTS"), t["link"])
    c.label_beside(140, 392, "gh release", t["link"])
    c.label_above(652, 476, T(L, "每日备份", "DAILY BACKUP"), t["muted"])

    c.node(56, 72, 160, 64, "external", T(L, "客户端", "Clients"),
           T(L, "浏览器、安卓、Windows", "web · Android · PC"))
    c.node(56, 192, 168, 164, "backend", T(L, "本机构建", "Local build"), "deploy · release", "MACOS",
           chips=[("web/dist", "vite"), ("note-server", "musl"), (T(L, "安装包", "clients"), "apk · exe")])
    c.node(56, 420, 168, 64, "external", "GitHub Releases", T(L, "安装包 · 公开仓库", "public installers"))
    c.node(304, 72, 176, 64, "external", "openresty", ":443 · /note/", "443")
    c.node(736, 72, 168, 64, "backend", "PMail", T(L, "本机 SMTP · 发验证邮件", "local SMTP · mail"), "SMTP")
    c.node(528, 192, 176, 100, "focal", T(L, "note 服务", "note service"), "/opt/note/current",
           "SYSTEMD", chips=[(T(L, "监听", "bind"), "127.0.0.1:18940")])
    c.node(736, 192, 168, 196, "store", T(L, "数据目录", "Data"), "/var/lib/note", "DB",
           chips=[("note.db", "SQLite"), ("attachments/", "sha256"), ("downloads/", T(L, "发布页", "page")),
                  ("backups/", T(L, "14 天", "14 days"))])
    c.node(304, 420, 176, 100, "backend", T(L, "配置与定时任务", "Config · cron"), "/etc/note · cron.d",
           "CRON", chips=[("note-backup", "03:30")])

    c.legend(568, [
        ("focal", T(L, "重点：服务进程", "Focal: service")),
        ("backend", T(L, "主机 / 服务", "Host · service")),
        ("store", T(L, "数据", "Data")),
        ("external", T(L, "外部 / 入口", "Edge")),
        ("line:link", T(L, "跨区：HTTPS · 上传", "Cross-zone")),
        ("line:muted", T(L, "本机内", "On host")),
        ("line:dash", T(L, "定时", "Scheduled")),
    ])


DEPLOY = dict(
    name="deployment", w=960, h=624, fn=d_deploy,
    eyebrow=("部署 · 服务器 jd", "Deployment · server jd"),
    title=("Rust 静态二进制 + systemd + openresty", "Static Rust binary, systemd and openresty"),
    desc=("部署图：本机构建 Web 并用 cargo zigbuild 交叉编译 musl 静态二进制，上传到 /opt/note/releases/<ts> 并切换 current；"
          "systemd 的 note 服务监听 127.0.0.1:18940，由 openresty 443 的 /note/ 反代，经本机 PMail 的 SMTP 发验证邮件；"
          "数据在 /var/lib/note，其中 downloads 放发布页与安装包，安装包也可发到 GitHub Releases；cron 每日备份保留 14 天。",
          "Deployment diagram: the Mac builds the web app and cross-compiles a static musl binary with cargo "
          "zigbuild, uploads it to /opt/note/releases/<ts> and switches the current link; the systemd note "
          "service listens on 127.0.0.1:18940 behind openresty on 443 at /note/ and sends verification mail "
          "through the local PMail SMTP server; data lives in /var/lib/note, whose downloads directory holds the "
          "download page and installers, which can also go to GitHub Releases; a daily cron backup is kept 14 days."),
)

# --------------------------------------------------------------------------
# 5. Updates (Data flow)
# --------------------------------------------------------------------------

def d_updates(c: Canvas):
    L, t = c.lang, c.t
    c.zone(40, 48, 240, 384, T(L, "本机发布", "LOCAL · RELEASE"))
    c.zone(320, 48, 288, 384, T(L, "服务器 /note/", "SERVER · /note/"))
    c.zone(648, 48, 272, 384, T(L, "客户端", "CLIENTS"), align="right")

    # local -> server
    c.arrow([(264, 128), (336, 128)], "link")
    c.arrow([(264, 248), (336, 248)], "link")
    c.arrow([(264, 264), (296, 264), (296, 368), (336, 368)], "link")
    # signing key -> release script (signs the Windows installer)
    c.arrow([(160, 336), (160, 280)], "muted", dash="5,4")
    # server -> clients
    c.arrow([(592, 120), (664, 120)], "muted")
    c.arrow([(592, 232), (624, 232), (624, 144), (664, 144)], "muted")
    c.arrow([(592, 256), (664, 256)], "muted")
    c.arrow([(592, 368), (664, 368)], "muted")

    c.label_above(300, 128, T(L, "部署", "DEPLOY"), t["link"])
    c.label_above(300, 248, T(L, "发版", "SHIP"), t["link"])
    c.label_beside(160, 308, T(L, "签名", "SIGN"), t["muted"])

    c.node(56, 96, 208, 64, "backend", "deploy.sh", T(L, "Web 打成界面包", "web build -> bundle"), "WEB")
    c.node(56, 216, 208, 64, "backend", "release-clients.sh", T(L, "APK · exe · 扩展 zip", "APK · exe · zip"), "REL")
    c.node(56, 336, 208, 64, "store", T(L, "更新签名私钥", "Updater key"), T(L, "仓库外 · 需备份", "outside repo · back up"), "KEY")
    c.node(336, 96, 256, 64, "store", "app-update/", "bundle.json · bundle-<id>.zip", "SHA256")
    c.node(336, 216, 256, 64, "store", "download/", "manifest.json · APK · zip", "SHA256")
    c.node(336, 336, 256, 64, "store", "download/latest.json", T(L, "exe + minisign 签名", "exe + minisign signature"), "SIG")
    c.node(664, 96, 240, 64, "focal", T(L, "安卓 AppUpdate", "Android AppUpdate"), T(L, "界面包热更新 · APK 一键安装", "UI bundle · one-tap APK"), "APK")
    c.node(664, 224, 240, 64, "input", T(L, "笔记剪藏", "Clipper"), T(L, "弹窗提示新版本", "popup update notice"), "MV3")
    c.node(664, 336, 240, 64, "focal", T(L, "Windows 客户端", "Windows client"), "tauri-plugin-updater", "EXE")

    note = T(L, "安卓界面包先试用，未确认就回滚；APK 与 exe 安装前校验哈希与签名",
             "Android bundles run on trial and roll back; APK and exe are verified first")
    c.callout(904, 474, note, ("M 884 458 Q 888 446 884 436", (884, 434)), anchor="end")

    c.legend(528, [
        ("focal", T(L, "重点：客户端更新逻辑", "Focal: client updater")),
        ("backend", T(L, "发布脚本", "Release script")),
        ("store", T(L, "文件 / 密钥", "File · key")),
        ("input", T(L, "提示型", "Notice only")),
        ("line:link", T(L, "上传", "Upload")),
        ("line:muted", T(L, "客户端读取", "Client fetch")),
    ])


UPDATES = dict(
    name="updates", w=960, h=600, fn=d_updates,
    eyebrow=("自动更新 · 0.4.0 起", "Auto-update · since 0.4.0"),
    title=("部署即更新界面，发版即更新安装包", "Deploys update the UI, releases update the apps"),
    desc=("自动更新：deploy.sh 每次部署把 Web 打成界面包，放在 /note/app-update/（bundle.json 带 sha256）；安卓壳后台下载、校验后下次启动切换，"
          "新包先试用，首屏 ready() 确认，20 秒内或连续两次启动未确认就回滚并拉黑。release-clients.sh 发版时更新 download/ 的 manifest.json、"
          "APK 与扩展 zip，安卓可一键下载安装（核对 sha256、包名、版本号、签名证书），扩展弹窗提示新版本；Windows 安装包用仓库外私钥签名，"
          "latest.json 带签名，tauri-plugin-updater 校验后安装。",
          "Auto-update: every deploy.sh run packs the web build into a UI bundle under /note/app-update/ (bundle.json "
          "carries its sha256); the Android shell downloads and verifies it in the background and switches on the next "
          "launch; a new bundle runs on trial until the page calls ready(), and is rolled back and blacklisted if that "
          "does not happen within 20 seconds or two launches. release-clients.sh updates manifest.json, the APK and the "
          "extension zip under download/; Android offers a one-tap install that checks sha256, package, version code and "
          "signing certificate, and the extension popup shows a notice. The Windows installer is signed with a key kept "
          "outside the repo; latest.json carries the signature and tauri-plugin-updater verifies it before installing."),
)

DIAGRAMS = [ARCH, CAPTURE, SHARE, DEPLOY, UPDATES]

# --------------------------------------------------------------------------
# HTML page (from assets/template.html / template-dark.html)
# --------------------------------------------------------------------------

PAGE = """<!DOCTYPE html>
<html lang="{html_lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{title}</title>
  <link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500;600&family=Noto+Serif:ital@0;1&family=Noto+Sans+KR:wght@400;500;600&family=Noto+Serif+KR:wght@400&family=Noto+Sans+TC:wght@400;500;600&family=Noto+Serif+TC:wght@400&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after {{ box-sizing: border-box; margin: 0; padding: 0; }}
    :root {{
      --color-paper:   {paper};
      --color-ink:     {ink};
      --color-muted:   {muted};
      --color-accent:  {accent};
      --font-sans:     {sans};
      --font-serif:    {serif};
      --font-mono:     {mono};
    }}

    body {{
      font-family: var(--font-sans);
      background: var(--color-paper);
      color: var(--color-ink);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 3rem 2rem;
    }}

    .frame {{ max-width: 1200px; width: 100%; }}
    .diagram-container {{ width: 100%; overflow-x: auto; }}

    .eyebrow {{
      font-family: var(--font-mono);
      font-size: 0.66rem;
      font-weight: 500;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: var(--color-muted);
      margin-bottom: 0.5rem;
    }}

    h1 {{
      font-family: var(--font-serif);
      font-size: clamp(1.5rem, 2.4vw + 0.75rem, 2rem);
      font-weight: 400;
      letter-spacing: -0.02em;
      line-height: 1.15;
      color: var(--color-ink);
      margin-bottom: 1.5rem;
    }}

    svg {{ width: 100%; min-width: {w}px; display: block; }}
    @media print {{
      .diagram-container {{ overflow-x: visible; }}
      svg {{ min-width: 0; }}
    }}
  </style>
</head>
<body>
  <div class="frame">
    <p class="eyebrow">{eyebrow}</p>
    <h1>{title}</h1>

    <!-- Generated by docs/diagrams/build.py; edit the generator, then rebuild. -->
    <div class="diagram-container">
      <svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="{slug}-title {slug}-desc">
        <title id="{slug}-title">{title}</title>
        <desc id="{slug}-desc">{desc}</desc>
        <defs>
          {defs}
        </defs>

        <rect width="100%" height="100%" fill="{paper}"/>
{body}
      </svg>
    </div>
  </div>
</body>
</html>
"""


def variants():
    for d in DIAGRAMS:
        for lang in ("zh", "en"):
            for theme in ("light", "dark"):
                stem = f"{d['name']}.{lang}" + ("-dark" if theme == "dark" else "")
                yield d, lang, theme, stem


def build_html():
    manifest = {}
    for d, lang, theme, stem in variants():
        c = Canvas(theme, lang, d["w"], d["h"])
        d["fn"](c)
        body, fits = c.body()
        i = 0 if lang == "zh" else 1
        slug = stem.replace(".", "-")
        th = THEMES[theme]
        html = PAGE.format(
            html_lang="zh-CN" if lang == "zh" else "en", title=esc(d["title"][i]),
            eyebrow=esc(d["eyebrow"][i]), desc=esc(d["desc"][i]), slug=slug, w=d["w"], h=d["h"],
            defs=c.defs(), body=body, paper=th["paper"], ink=th["ink"], muted=th["muted"],
            accent=th["accent"], sans=SANS, serif=SERIF, mono=MONO,
        )
        (SRC / f"{stem}.html").write_text(html, encoding="utf-8")
        manifest[stem] = fits
        print(f"html  src/{stem}.html")
    if FITS_OUT:
        Path(FITS_OUT).write_text(json.dumps(manifest), encoding="utf-8")


FONT_DROP = re.compile(r"'(?:Geist|Geist Mono|Instrument Serif)',\s*")
IMPORT_RE = re.compile(r"@import url\('https://fonts\.googleapis\.com[^']*'\);\s*")


def system_fonts(svg: str, w: int, h: int) -> str:
    svg = IMPORT_RE.sub("", svg)
    svg = FONT_DROP.sub("", svg)
    svg = re.sub(r"<style>\s*</style>", "", svg)
    svg = re.sub(r"<svg\b", f'<svg width="{w}" height="{h}"', svg, count=1)
    if "googleapis" in svg or "Geist" in svg or "Instrument Serif" in svg:
        raise SystemExit("web font reference left in exported SVG")
    return svg


def export():
    import xml.etree.ElementTree as ET
    sizes = {d["name"]: (d["w"], d["h"]) for d in DIAGRAMS}
    for d, lang, theme, stem in variants():
        src = SRC / f"{stem}.html"
        out = HERE / f"{stem}.svg"
        subprocess.run([sys.executable, str(SKILL / "scripts" / "export_svg.py"), str(src), str(out)],
                       check=True, stdout=subprocess.DEVNULL)
        svg = system_fonts(out.read_text(encoding="utf-8"), *sizes[d["name"]])
        ET.fromstring(svg.encode("utf-8"))
        out.write_text(svg, encoding="utf-8")
        print(f"svg   {out.name}")


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    if what in ("html", "all"):
        SRC.mkdir(parents=True, exist_ok=True)
        build_html()
    if what in ("export", "all"):
        export()
