# -*- coding: utf-8 -*-
"""画流程图、组织分工图、时间线，输出 Word / PPT 里能改的方框和箭头。

用法：
    <随包 python> draw_diagram.py 图.json
图.json 里写图的内容和输出文件；命令行参数可以覆盖输出位置和格式。
只依赖随包的 python-pptx / python-docx / Pillow / lxml：不联网、不装东西、不开浏览器。
排版在 diagram_layout.py 里，Word 和 PPT 共用同一套版式。
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path

# 不在技能目录里留 __pycache__：技能文件夹有 200KB 的上限（app/abilities/skills.mjs），缓存一份就占了快一半
sys.dont_write_bytecode = True


def _load_layout():
    """排版模块就在这个文件夹里：按路径载进来，不靠工作目录。"""
    path = Path(__file__).resolve().parent / "diagram_layout.py"
    spec = importlib.util.spec_from_file_location("sidemate_diagram_layout", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


LAYOUT = _load_layout()
COPY = LAYOUT.COPY
FONT = LAYOUT.FONT

PPT_PAGE = (960.0, 540.0)      # 16:9，单位 pt
DOCX_PAGE = (595.3, 841.9)     # A4，单位 pt
PPT_MARGIN = 30.0
DOCX_MARGIN = 56.7
# 幻灯片要投出来看：框里默认 18pt，挤了最多缩到 12pt（原来跟 Word 一样 14pt 起、缩到 9pt，层多时只剩 10.5pt）
PPT_FONT = 18.0
PPT_FLOOR = 12.0
# Word 框里默认小四（12pt），挤了最多缩到小五（9pt）：原来是四号（14pt），真 Word 里看着偏大、菱形里的字溢出一点
WORD_FONT = 12.0
WORD_FLOOR = 9.0


# ---------------------------------------------------------------- 画 PPT

def ppt_font(run, size: float, bold: bool = False, color: str = LAYOUT.INK) -> None:
    from pptx.dml.color import RGBColor
    from pptx.oxml.ns import qn
    from pptx.util import Pt

    run.font.name = FONT
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)
    rPr = run._r.get_or_add_rPr()
    for tag in ("a:latin", "a:ea", "a:cs"):
        el = rPr.find(qn(tag))
        if el is None:
            el = rPr.makeelement(qn(tag), {})
            rPr.append(el)
        el.set("typeface", FONT)


def ppt_set_text(shape, lines: list[str], size: float, color: str, bold: bool) -> None:
    from pptx.enum.text import MSO_ANCHOR, PP_ALIGN

    tf = shape.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.clear()
    for index, line in enumerate(lines):
        para = tf.paragraphs[0] if index == 0 else tf.add_paragraph()
        para.alignment = PP_ALIGN.CENTER
        run = para.add_run()
        run.text = line
        ppt_font(run, size, bold, color)


def ppt_bent(points) -> tuple:
    """一条横竖交替的折线换成 PPT 的连接线：(预设形状, 旋转, 左右翻, 上下翻, x, y, 宽, 高, [调节值])，单位 pt。

    bentConnectorN 是 N 段的直角折线，从框的左上角 (0, 0) 走到右下角 (宽, 高)，先横着走，
    拐点的位置用调节值（占宽、高的十万分之几，可以超出 0～100000）。先竖着走的线转 90°：先翻转、再绕中心转。
    起止点横竖有一边对齐时宽或高是 0，按 0.1pt 算，不然调节值没法写（终点因此偏 0.1pt，看不出来）。"""
    (x0, y0), (xn, yn) = points[0], points[-1]
    if len(points) == 2:
        return ("straightConnector1", 0, xn < x0, yn < y0, min(x0, xn), min(y0, yn),
                abs(xn - x0), abs(yn - y0), [])
    if abs(points[1][0] - x0) > 0.01:
        flip_h, flip_v, rot = xn < x0, yn < y0, 0
        local = [((x - x0) * (-1 if flip_h else 1), (y - y0) * (-1 if flip_v else 1)) for x, y in points]
        w, h = max(abs(xn - x0), 0.1), max(abs(yn - y0), 0.1)
        left, top = min(x0, xn), min(y0, yn)
    else:
        # 转 90° 以后形状里的横轴朝下、竖轴朝左
        flip_h, flip_v, rot = yn < y0, xn > x0, 5400000
        local = [((y - y0) * (-1 if flip_h else 1), (x - x0) * (1 if flip_v else -1)) for x, y in points]
        w, h = max(abs(yn - y0), 0.1), max(abs(xn - x0), 0.1)
        left, top = (x0 + xn) / 2 - w / 2, (y0 + yn) / 2 - h / 2
    # 第 1、3 个拐点调横向（占宽），第 2 个调竖向（占高）
    adj = [round(local[k][(k + 1) % 2] / (w if k % 2 else h) * 100000) for k in range(1, len(points) - 2)]
    return f"bentConnector{len(points) - 1}", rot, flip_h, flip_v, left, top, w, h, adj


# 一条边上并排几根线时（diagram_route.ports）口不在框自带的连接点上：圆角矩形、菱形的预设只有上、左、下、右
# 边正中 4 个连接点（ECMA-376 presetShapeDefinitions.xml 里 roundRect / diamond 的 cxnLst）。
# 这种框换成外形一模一样的自定义形状（custGeom），cxnLst 前 4 个照抄预设、后面补上这些口，线头绑在自己的口上，
# 真 PowerPoint 里拖框线头还在那个口（PowerPoint 自己存任意多边形也是 custGeom + cxnLst，guide 叫 connsiteX0）。
# 没选「绑最近的边正中 + 最后一段拐进去」：几根线会挤回同一个点；也没选「那头不绑」：拖框那头就断开了。
# 外形、文字区照抄预设（LibreOffice 的 share/filter/oox-drawingml-cs-presets 是从那份 XML 生成的，核对过）。
PORT_GEOM = {
    "roundRect": ('<a:gd name="x1" fmla="*/ ss 16667 100000"/><a:gd name="x2" fmla="+- r 0 x1"/>'
                  '<a:gd name="y2" fmla="+- b 0 x1"/><a:gd name="il" fmla="*/ x1 29289 100000"/>'
                  '<a:gd name="ir" fmla="+- r 0 il"/><a:gd name="ib" fmla="+- b 0 il"/>',
                  '<a:rect l="il" t="il" r="ir" b="ib"/>',
                  '<a:moveTo><a:pt x="l" y="x1"/></a:moveTo><a:arcTo wR="x1" hR="x1" stAng="cd2" swAng="cd4"/>'
                  '<a:lnTo><a:pt x="x2" y="t"/></a:lnTo><a:arcTo wR="x1" hR="x1" stAng="3cd4" swAng="cd4"/>'
                  '<a:lnTo><a:pt x="r" y="y2"/></a:lnTo><a:arcTo wR="x1" hR="x1" stAng="0" swAng="cd4"/>'
                  '<a:lnTo><a:pt x="x1" y="b"/></a:lnTo><a:arcTo wR="x1" hR="x1" stAng="cd4" swAng="cd4"/>'),
    "diamond": ('<a:gd name="ir" fmla="*/ w 3 4"/><a:gd name="ib" fmla="*/ h 3 4"/>',
                '<a:rect l="wd4" t="hd4" r="ir" b="ib"/>',
                '<a:moveTo><a:pt x="l" y="vc"/></a:moveTo><a:lnTo><a:pt x="hc" y="t"/></a:lnTo>'
                '<a:lnTo><a:pt x="r" y="vc"/></a:lnTo><a:lnTo><a:pt x="hc" y="b"/></a:lnTo>'),
}
# 连接点出线的方向（预设里上、左、下、右四个点的 ang），按连接点编号排
SITE_ANGLES = ("3cd4", "cd2", "cd4", "0")


def ppt_site_xy(element: dict, site: int) -> tuple[float, float]:
    """预设方框第 site 个连接点（上、左、下、右边的正中）在页面上的位置，单位 pt（还没加偏移）。"""
    x, y, w, h = element["x"], element["y"], element["w"], element["h"]
    return [(x + w / 2, y), (x, y + h / 2), (x + w / 2, y + h), (x + w, y + h / 2)][site]


def ppt_port_geom(shape: str, extra: list[tuple[int, float, float]]) -> str:
    """外形跟预设一样、连接点多出几个口的自定义形状：extra 是 [(哪条边的连接点编号, 占宽, 占高)]，
    依次是第 4、5… 个连接点。"""
    guides, rect, path = PORT_GEOM[shape]
    sites = ['<a:cxn ang="3cd4"><a:pos x="hc" y="t"/></a:cxn>', '<a:cxn ang="cd2"><a:pos x="l" y="vc"/></a:cxn>',
             '<a:cxn ang="cd4"><a:pos x="hc" y="b"/></a:cxn>', '<a:cxn ang="0"><a:pos x="r" y="vc"/></a:cxn>']
    for number, (site, fx, fy) in enumerate(extra, 4):
        guides += (f'<a:gd name="connsiteX{number}" fmla="*/ w {round(fx * 100000)} 100000"/>'
                   f'<a:gd name="connsiteY{number}" fmla="*/ h {round(fy * 100000)} 100000"/>')
        sites.append(f'<a:cxn ang="{SITE_ANGLES[site]}"><a:pos x="connsiteX{number}" y="connsiteY{number}"/></a:cxn>')
    return ('<a:custGeom xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:avLst/>'
            f'<a:gdLst>{guides}</a:gdLst><a:ahLst/><a:cxnLst>{"".join(sites)}</a:cxnLst>{rect}'
            f'<a:pathLst><a:path>{path}<a:close/></a:path></a:pathLst></a:custGeom>')


def render_pptx(pages, out_path: Path, page, offset, into: str = "") -> tuple[dict, list[str]]:
    from lxml import etree
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.dml import MSO_LINE_DASH_STYLE
    from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
    from pptx.oxml.ns import qn
    from pptx.util import Emu, Pt

    if into:
        prs = Presentation(into)
    else:
        prs = Presentation()
        # 新文件按 16:9 排（python-pptx 自带的模板是 4:3）
        prs.slide_width = Emu(int(round(page[0] * 12700)))
        prs.slide_height = Emu(int(round(page[1] * 12700)))
        size = prs._element.find(qn("p:sldSz"))
        if size is not None:
            size.set("type", "screen16x9")

    def emu(value: float) -> Emu:
        return Emu(int(round(value * 12700)))

    shape_types = {"roundRect": MSO_SHAPE.ROUNDED_RECTANGLE, "rect": MSO_SHAPE.RECTANGLE,
                   "diamond": MSO_SHAPE.DIAMOND, "ellipse": MSO_SHAPE.OVAL}
    counts = {"shapes": 0, "connectors": 0, "images": 0}
    texts: list[str] = []
    dx, dy = offset
    for elements in pages:
        slide = prs.slides.add_slide(prs.slide_layouts[6])
        by_key: dict = {}
        box_of: dict = {}
        ports: dict = {}
        # 先画形状，再画线：线要绑在形状上，得先有形状
        for element in elements:
            if element["kind"] == "box":
                kind = shape_types.get(element["shape"], MSO_SHAPE.ROUNDED_RECTANGLE)
                shape = slide.shapes.add_shape(kind, emu(element["x"] + dx), emu(element["y"] + dy),
                                               emu(element["w"]), emu(element["h"]))
                shape.fill.solid()
                shape.fill.fore_color.rgb = RGBColor.from_string(element["fill"])
                shape.line.color.rgb = RGBColor.from_string(element["line"])
                shape.line.width = Pt(1.25)
                shape.shadow.inherit = False
                # 选择窗格里的名字跟 Word 一样用中文（python-pptx 默认是 Rounded Rectangle 3 这种）
                shape.name = COPY.t("diagramData.shapeName", n=shape.shape_id)
                ppt_set_text(shape, element["lines"], element["font"], LAYOUT.INK,
                             element.get("bold", False))
                by_key[element["key"]] = shape
                box_of[element["key"]] = element
                counts["shapes"] += 1
                texts.extend(element["lines"])
            elif element["kind"] == "text":
                box = slide.shapes.add_textbox(emu(element["x"] + dx), emu(element["y"] + dy),
                                               emu(element["w"]), emu(element["h"]))
                box.name = COPY.t("diagramData.shapeName", n=box.shape_id)
                ppt_set_text(box, element["lines"], element["font"], element["color"],
                             element.get("bold", False))
                counts["shapes"] += 1
                texts.extend(element["lines"])
        for element in elements:
            if element["kind"] != "line":
                continue
            points = [(x + dx, y + dy) for x, y in element["points"]]
            if len(points) < 2:
                continue
            # 一条连线一个折线连接线；PPT 的折线最多 5 段，更长的（很少见）拆成几个、头尾各绑一头
            parts = [points[k:k + 6] for k in range(0, max(1, len(points) - 1), 5)]
            for index, part in enumerate(parts):
                prst, rot, flip_h, flip_v, left, top, w, h, adj = ppt_bent(part)
                conn = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, emu(left), emu(top),
                                                  emu(left + w), emu(top + h))
                conn.name = COPY.t("diagramData.connectorName", n=conn.shape_id)
                xfrm = conn._element.spPr.find(qn("a:xfrm"))
                for key, on in (("rot", rot), ("flipH", flip_h), ("flipV", flip_v)):
                    xfrm.attrib.pop(key, None)
                    if on:
                        xfrm.set(key, str(rot) if key == "rot" else "1")
                geom = conn._element.spPr.find(qn("a:prstGeom"))
                geom.set("prst", prst)
                for number, value in enumerate(adj, 1):
                    geom.find(qn("a:avLst")).append(geom.makeelement(qn("a:gd"), {"name": f"adj{number}",
                                                                                   "fmla": f"val {value}"}))
                conn.line.color.rgb = RGBColor.from_string(element["color"])
                conn.line.width = Pt(element["width"])
                if element["dashed"]:
                    conn.line.dash_style = MSO_LINE_DASH_STYLE.DASH
                last = index == len(parts) - 1
                if element["arrow"] and last:
                    ln = conn.line._get_or_add_ln()
                    ln.append(ln.makeelement(qn("a:tailEnd"), {"type": "triangle", "w": "med", "len": "med"}))
                # 两头绑在形状上：PPT 里拖形状，线跟着走。直接写 stCxn / endCxn：python-pptx 的 begin_connect
                # 会把线头挪到它自己算的连接点上，把上面摆好的折线改乱
                cnv = conn._element.nvCxnSpPr.cNvCxnSpPr
                for key, site, tag in (("from_key", "from_site", "stCxn"), ("to_key", "to_site", "endCxn")):
                    shape = by_key.get(element.get(key))
                    if shape is not None and (index == 0 if tag == "stCxn" else last):
                        idx, box = element[site], box_of[element[key]]
                        px, py = part[0] if tag == "stCxn" else part[-1]
                        sx, sy = ppt_site_xy(box, idx) if box["shape"] in PORT_GEOM else (px - dx, py - dy)
                        if abs(sx + dx - px) + abs(sy + dy - py) > 0.5:
                            # 线头在边上并排的口上：这个框多一个连接点
                            spot = (idx, round((px - dx - box["x"]) / box["w"], 5), round((py - dy - box["y"]) / box["h"], 5))
                            extra = ports.setdefault(element[key], [])
                            if spot not in extra:
                                extra.append(spot)
                            idx = 4 + extra.index(spot)
                        link = getattr(cnv, f"get_or_add_{tag}")()
                        link.set("id", str(shape.shape_id))
                        link.set("idx", str(idx))
                counts["connectors"] += 1
        for key, extra in ports.items():
            geom = by_key[key]._element.spPr.find(qn("a:prstGeom"))
            geom.addnext(etree.fromstring(ppt_port_geom(box_of[key]["shape"], extra)))
            geom.getparent().remove(geom)
    prs.save(str(out_path))
    return counts, texts


# ---------------------------------------------------------------- 画 Word

DOCX_NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
           'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
           'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
           'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
           'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')
PRST = {"roundRect": "roundRect", "rect": "rect", "diamond": "diamond", "ellipse": "ellipse"}


def emu(value: float) -> int:
    return int(round(value * 12700))


# 框里的段落格式写死：单倍行距（量框时按的就是它）、不缩进、段前段后 0、不对齐文档网格。
# 不写的话照原文的正文样式排：插进首行缩进 2 字、1.5 倍行距的方案里，字整体右偏、两行字撑出框
DOCX_PPR = ('<w:pPr><w:snapToGrid w:val="0"/>'
            '<w:spacing w:before="0" w:beforeLines="0" w:beforeAutospacing="0" w:after="0" w:afterLines="0" '
            'w:afterAutospacing="0" w:line="240" w:lineRule="auto"/>'
            '<w:ind w:left="0" w:leftChars="0" w:right="0" w:rightChars="0" w:hanging="0" w:hangingChars="0" '
            'w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="center"/></w:pPr>')


def docx_paragraphs(lines: list[str], size: float, color: str, bold: bool) -> str:
    half = int(round(size * 2))
    out = []
    for line in lines:
        text = line.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        out.append('<w:p>' + DOCX_PPR +
                   '<w:r><w:rPr><w:rFonts w:ascii="%s" w:eastAsia="%s" w:hAnsi="%s" w:cs="%s"/>'
                   '<w:color w:val="%s"/><w:sz w:val="%d"/><w:szCs w:val="%d"/>%s</w:rPr>'
                   '<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                   % (FONT, FONT, FONT, FONT, color, half, half, "<w:b/>" if bold else "", text))
    return "".join(out)


def docx_anchor(inner: str, x: float, y: float, cx: float, cy: float, doc_id: int, name: str) -> str:
    """一个浮动图形（一个 w:r）：坐标按页面左上角算，Word 里能选中改字。一页的图形由 docx_page_xml 包进同一段。"""
    return ('<w:r><w:drawing>'
            '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="%d" '
            'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
            '<wp:simplePos x="0" y="0"/>'
            '<wp:positionH relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionH>'
            '<wp:positionV relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionV>'
            '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>'
            '<wp:docPr id="%d" name="%s"/><wp:cNvGraphicFramePr/>'
            '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
            '%s</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
            % (100 + doc_id, emu(x), emu(y), emu(cx), emu(cy), doc_id, name, inner))


def docx_wsp(prst: str, cx: int, cy: int, fill: str, line: str, txbx: str = "",
             ln_extra: str = "", xfrm_extra: str = "") -> str:
    line_xml = '<a:ln w="12700"><a:solidFill><a:srgbClr val="%s"/></a:solidFill>%s</a:ln>' % (line, ln_extra)
    return ('<wps:wsp><wps:cNvSpPr/><wps:spPr>'
            '<a:xfrm%s><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
            '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>'
            '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>%s</wps:spPr>%s'
            '<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" '
            'anchor="ctr" anchorCtr="0"><a:noAutofit/></wps:bodyPr></wps:wsp>'
            % (xfrm_extra, cx, cy, prst, fill, line_xml, txbx))


def docx_shape_xml(element: dict, doc_id: int, dx: float, dy: float) -> str:
    cx = emu(element["w"])
    cy = emu(element["h"])
    txbx = "<wps:txbx><w:txbxContent>%s</w:txbxContent></wps:txbx>" % docx_paragraphs(
        element["lines"], element["font"], LAYOUT.INK, element.get("bold", False))
    inner = docx_wsp(PRST.get(element["shape"], "roundRect"), cx, cy, element["fill"],
                     element["line"], txbx)
    return docx_anchor(inner, element["x"] + dx, element["y"] + dy, element["w"],
                       element["h"], doc_id, COPY.t("diagramData.shapeName", n=doc_id))


def docx_line_xml(element: dict, doc_id: int, dx: float, dy: float) -> str:
    x1, y1 = element["x1"] + dx, element["y1"] + dy
    x2, y2 = element["x2"] + dx, element["y2"] + dy
    dxr = x2 - x1
    dyr = y2 - y1
    cx, cy = abs(dxr), abs(dyr)
    off_x, off_y = min(x1, x2), min(y1, y2)
    flip_h = "1" if dxr < 0 else "0"
    flip_v = "1" if dyr < 0 else "0"
    # 竖线宽、横线高写 0（Word 自己画的直线就是这样）：原来写成 1pt，Word 的 line 形状从框的一角画到对角，竖线就斜了 1pt
    if cx < 0.5:
        cx, off_x, flip_h = 0.0, x1, "0"
    if cy < 0.5:
        cy, off_y, flip_v = 0.0, y1, "0"
    dash = '<a:prstDash val="dash"/>' if element["dashed"] else ""
    tail = '<a:tailEnd type="triangle" w="med" len="med"/>' if element["arrow"] else ""
    inner = docx_wsp("line", emu(cx), emu(cy), "FFFFFF", element["color"], "",
                     ln_extra=dash + tail, xfrm_extra=' flipH="%s" flipV="%s"' % (flip_h, flip_v))
    return docx_anchor(inner, off_x, off_y, cx, cy, doc_id, COPY.t("diagramData.connectorName", n=doc_id))


def docx_text_xml(element: dict, doc_id: int, dx: float, dy: float) -> str:
    """图上的标签在 Word 里用没有边框的文本框表示。"""
    item = dict(element)
    item["shape"] = "rect"
    item["fill"] = "FFFFFF"
    item["line"] = "FFFFFF"
    return docx_shape_xml(item, doc_id, dx, dy)


def docx_page_xml(runs: str, new_page: bool) -> str:
    """一页图的所有图形挂在同一个段落上：原来一个图形一段，几十个空段落会挤到下一页，
    挂在那些段落上的图形跟着跑到下一页（16 人组织图被劈成两页）。
    new_page：这段从新的一页开始（图的第二页起，或者插进已有 Word 时不压原文最后一页）。"""
    page = "<w:pageBreakBefore/>" if new_page else ""
    return '<w:p %s><w:pPr>%s<w:spacing w:before="0" w:after="0"/></w:pPr>%s</w:p>' % (DOCX_NS, page, runs)


def docx_append(doc, element) -> None:
    """接在正文末尾、w:sectPr 前面：body 的最后一个子节点必须是 sectPr，
    原来 append 到它后面是不合 OOXML 的结构，Word 打开时可能报不可读内容、要修复。"""
    body = doc.element.body
    if body.sectPr is not None:
        body.sectPr.addprevious(element)
    else:
        body.append(element)


def docx_open(into: str):
    """新建的 Word 是 A4、四边页边距都是 DOCX_MARGIN；插进已有的就照它自己的页面和页边距。"""
    from docx import Document
    from docx.shared import Mm, Pt

    if into:
        return Document(into)
    doc = Document()
    section = doc.sections[0]
    section.page_width = Mm(210)
    section.page_height = Mm(297)
    # python-docx 自带模板左右边距 90pt：不改的话图按 56.7pt 排、按 90pt 摆，整张图右移、出右边距
    section.left_margin = section.right_margin = Pt(DOCX_MARGIN)
    section.top_margin = section.bottom_margin = Pt(DOCX_MARGIN)
    return doc


def docx_frame(doc) -> tuple[tuple[float, float], tuple[float, float]]:
    """图追加在文末、归最后一节管：按那一节的页面和页边距算 (能画的宽高, 画布左上角离页边多远)，单位 pt。"""
    section = doc.sections[-1]

    def pt(value, default: float) -> float:
        return value.pt if value is not None else default

    width, height = pt(section.page_width, DOCX_PAGE[0]), pt(section.page_height, DOCX_PAGE[1])
    left, right = pt(section.left_margin, DOCX_MARGIN), pt(section.right_margin, DOCX_MARGIN)
    top, bottom = pt(section.top_margin, DOCX_MARGIN), pt(section.bottom_margin, DOCX_MARGIN)
    return (width - left - right, height - top - bottom), (left, top)


def docx_layout(spec, doc, into: bool):
    """排 Word 里的图，返回 (每页的元素, 能画的宽高, 画布左上角)：排版的画布和摆图的偏移都从同一份文档的页边距算，
    两边才对得上。新建的 Word 里组织图、时间线竖版排不好（要缩字、换排法、拆页，或者干脆放不下）时再按横版排一遍，
    横版排得更好就把纸转成横的：一层的部门多、竖版只能折成几排时，横版一排就放下了。
    流程图从上往下排，横过来只会更挤，不换。"""
    from docx.enum.section import WD_ORIENT

    def attempt():
        canvas, offset = docx_frame(doc)
        try:
            return LAYOUT.build_pages(spec, canvas, WORD_FONT, WORD_FLOOR), canvas, offset
        except LAYOUT.SpecError:
            return None, canvas, offset

    best = attempt()
    if not into and spec.kind != "flow" and (best[0] is None or best[0][2] != (0, 0, 1)):
        section = doc.sections[-1]
        portrait = (section.orientation, section.page_width, section.page_height)
        section.orientation, section.page_width, section.page_height = WD_ORIENT.LANDSCAPE, portrait[2], portrait[1]
        wide = attempt()
        if wide[0] is not None and (best[0] is None or wide[0][2] < best[0][2]):
            best = wide
        else:
            section.orientation, section.page_width, section.page_height = portrait
    if best[0] is None:
        raise LAYOUT.SpecError(COPY.t("diagram.tooBig"))
    return best[0][0], best[1], best[2]


def segment_cutter():
    """Word 和位图里线按段画：几条线共用的那截（组织图的干线、汇合到同一个框的线）只画一回，
    不叠成几根一模一样的（点一下选中的是上面那根，删了底下还有一根）。
    返回一个函数：给一条线，回还没画过的那几段 [{x1, y1, x2, y2, arrow, ...}]；箭头画在挨着终点的那一截上，
    终点那截已经画过（几根线汇合到同一个框）就不再画。"""
    drawn: dict[tuple, list[tuple[float, float]]] = {}

    def cut(element: dict) -> list[dict]:
        pts = element["points"]
        out = []
        for index, ((x1, y1), (x2, y2)) in enumerate(zip(pts, pts[1:])):
            flat = abs(y1 - y2) < 0.01
            key = (flat, round(y1 if flat else x1, 1), element["dashed"], element["color"], element["width"])
            lo, hi = sorted((x1, x2) if flat else (y1, y2))
            parts = [(lo, hi)]
            for a, b in drawn.get(key, []):
                parts = [piece for p, q in parts
                         for piece in ([(p, q)] if b <= p + 0.5 or a >= q - 0.5 else [(p, a), (b, q)])
                         if piece[1] - piece[0] > 0.5]
            drawn.setdefault(key, []).append((lo, hi))
            end = x2 if flat else y2
            for p, q in parts:
                # 箭头那截要朝着终点画：从离终点远的一头画到终点
                arrow = element["arrow"] and index == len(pts) - 2 and min(abs(p - end), abs(q - end)) < 0.5
                p, q = (q, p) if arrow and abs(p - end) < 0.5 else (p, q)
                item = dict(element, x1=p if flat else x1, y1=y1 if flat else p, x2=q if flat else x1, y2=y1 if flat else q)
                item["arrow"] = arrow
                out.append(item)
        return out

    return cut


def render_docx(doc, pages, out_path: Path, offset, into: bool) -> tuple[dict, list[str]]:
    from docx.oxml import parse_xml

    dx, dy = offset
    counts = {"shapes": 0, "connectors": 0, "images": 0}
    texts: list[str] = []
    doc_id = 0
    for index, elements in enumerate(pages):
        runs = []
        cut = segment_cutter()
        for element in elements:
            if element["kind"] == "line":
                for segment in cut(element):
                    doc_id += 1
                    runs.append(docx_line_xml(segment, doc_id, dx, dy))
                    counts["connectors"] += 1
                continue
            doc_id += 1
            if element["kind"] == "text":
                runs.append(docx_text_xml(element, doc_id, dx, dy))
                counts["shapes"] += 1
                texts.extend(element["lines"])
            else:
                runs.append(docx_shape_xml(element, doc_id, dx, dy))
                counts["shapes"] += 1
                texts.extend(element["lines"])
        # 图按页面定位：插进已有 Word 时不另起一页，就画在原文最后一页上、压着正文
        docx_append(doc, parse_xml(docx_page_xml("".join(runs), index > 0 or into)))
    doc.save(str(out_path))
    return counts, texts


# ---------------------------------------------------------------- 降级位图

def chinese_font() -> Path:
    """找一款带中文字的字体：先按系统目录找，再挨个试名字。"""
    roots: list[Path] = []
    for name in ("WINDIR", "SystemRoot"):
        value = os.environ.get(name)
        if value:
            roots.append(Path(value) / "Fonts")
    roots.append(Path("C:/Windows/Fonts"))
    for root in roots:
        for filename in ("msyh.ttc", "msyhl.ttc", "simhei.ttf", "simsun.ttc"):
            candidate = root / filename
            if candidate.exists():
                return candidate
    return roots[0] / "msyh.ttc"


def render_png(elements: list[dict], out_path: Path, page: tuple[float, float],
                offset=(0.0, 0.0), scale: float = 2.0) -> None:
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (int(page[0] * scale), int(page[1] * scale)), "white")
    draw = ImageDraw.Draw(image)
    font_path = chinese_font()
    cache: dict[int, object] = {}
    ox, oy = offset

    def font(size: float):
        key = int(size * scale)
        if key not in cache:
            cache[key] = (ImageFont.truetype(str(font_path), max(8, key)) if font_path.exists()
                          else ImageFont.load_default())
        return cache[key]

    def rgb(value: str):
        return (int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))

    cut = segment_cutter()
    for element in elements:
        if element["kind"] == "line":
            for one in cut(element):
                draw.line([(one["x1"] + ox) * scale, (one["y1"] + oy) * scale,
                           (one["x2"] + ox) * scale, (one["y2"] + oy) * scale],
                          fill=rgb(one["color"]), width=max(1, int(one["width"] * scale)))
        elif element["kind"] == "text":
            y = (element["y"] + oy) * scale
            for line in element["lines"]:
                draw.text(((element["x"] + ox) * scale, y), line, font=font(element["font"]),
                          fill=rgb(element["color"]))
                y += element["font"] * LAYOUT.LINE_H * scale
        else:
            box = [(element["x"] + ox) * scale, (element["y"] + oy) * scale,
                   (element["x"] + element["w"] + ox) * scale,
                   (element["y"] + element["h"] + oy) * scale]
            outline, fill = rgb(element["line"]), rgb(element["fill"])
            if element["shape"] == "diamond":
                cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
                draw.polygon([(box[0], cy), (cx, box[1]), (box[2], cy), (cx, box[3])],
                             fill=fill, outline=outline)
            elif element["shape"] == "ellipse":
                draw.ellipse(box, fill=fill, outline=outline)
            else:
                draw.rounded_rectangle(box, radius=6 * scale, fill=fill, outline=outline)
            y = box[1] + 4 * scale
            for line in element["lines"]:
                draw.text((box[0] + 4 * scale, y), line, font=font(element["font"]), fill=rgb(LAYOUT.INK))
                y += element["font"] * LAYOUT.LINE_H * scale
    image.save(str(out_path))


def render_docx_png(doc, pages, out_path: Path, canvas, into: bool) -> dict:
    """Word 里的形状画不稳时的降级：同一套排版用 Pillow 画成图插进去。
    图只画页边距以内那块、按那块的宽插：原来画整页再按 180mm 插，比版心宽，出右边距。"""
    from docx.shared import Pt

    for index, elements in enumerate(pages):
        png_path = out_path.with_name(f"{out_path.stem}-{index + 1}.png")
        render_png(elements, png_path, canvas)
        # add_paragraph 插在 sectPr 前面；分页记在图所在的段上（另起一段放分页符，
        # 分页符后面那行空段会把整版高的图挤到再下一页）；行距单倍、段前段后 0，图才放得进版心
        para = doc.add_paragraph()
        fmt = para.paragraph_format
        fmt.page_break_before = index > 0 or into
        fmt.space_before = fmt.space_after = Pt(0)
        fmt.line_spacing = 1.0
        # 宽高都给：只给宽时按像素取整换算的高会比版心高出零点几 pt
        para.add_run().add_picture(str(png_path), width=Pt(canvas[0]), height=Pt(canvas[1]))
    doc.save(str(out_path))
    return {"shapes": 0, "connectors": 0, "images": len(pages)}


# ---------------------------------------------------------------- 入口

def ppt_page_size(into: str) -> tuple[float, float]:
    """新文件按 16:9；插进已有文件就跟着那个文件的页面尺寸。"""
    if into and Path(into).exists():
        from pptx import Presentation

        prs = Presentation(into)
        return (prs.slide_width / 12700, prs.slide_height / 12700)
    return PPT_PAGE


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=COPY.t("diagram.help"))
    parser.add_argument("spec", help=COPY.t("diagram.helpSpec"))
    parser.add_argument("--out", help=COPY.t("diagram.helpOut"))
    parser.add_argument("--format", choices=["pptx", "docx"], help=COPY.t("diagram.helpFormat"))
    parser.add_argument("--into", help=COPY.t("diagram.helpInto"))
    parser.add_argument("--mode", choices=["shapes", "png"], help=COPY.t("diagram.helpMode"))
    args = parser.parse_args(argv)
    spec_path = Path(args.spec)
    try:
        raw = spec_path.read_text(encoding="utf-8")
    except OSError as err:
        print(json.dumps({"error": COPY.t("diagram.unreadable", error=err)}, ensure_ascii=False))
        return 2
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as err:
        said = COPY.t("diagram.badJson", name=spec_path.name, line=err.lineno, col=err.colno, msg=err.msg)
        print(json.dumps({"error": said}, ensure_ascii=False))
        return 2
    try:
        spec = LAYOUT.parse_spec(data)
    except LAYOUT.SpecError as err:
        print(json.dumps({"error": str(err)}, ensure_ascii=False))
        return 2
    if args.format:
        spec.out_format = args.format
    if args.mode:
        spec.mode = args.mode
    out_name = args.out or spec.out_file
    if not out_name:
        print(json.dumps({"error": COPY.t("diagram.noOutput")}, ensure_ascii=False))
        return 2
    # 相对路径（output.file、--out、--into）一律按当前文件夹算，跟技能说明一致；
    # 原来按图谱所在目录算，图谱放在 .sidemate 里时成品跟着落进去、或者报找不到 .sidemate/.sidemate/…
    out_path = Path(out_name).resolve()
    into = args.into or ""
    if into:
        out_path = Path(into).resolve()
        into = str(out_path)
        spec.out_format = "docx" if out_path.suffix.lower() == ".docx" else "pptx"
    try:
        if spec.out_format == "pptx":
            page = ppt_page_size(into)
            pages, _, _ = LAYOUT.build_pages(spec, (page[0] - 2 * PPT_MARGIN, page[1] - 2 * PPT_MARGIN),
                                             PPT_FONT, PPT_FLOOR)
            counts, texts = render_pptx(pages, out_path, page, (PPT_MARGIN, PPT_MARGIN), into)
        else:
            doc = docx_open(into)
            pages, canvas, offset = docx_layout(spec, doc, bool(into))
            if spec.mode == "png":
                counts, texts = render_docx_png(doc, pages, out_path, canvas, bool(into)), []
            else:
                counts, texts = render_docx(doc, pages, out_path, offset, bool(into))
    except LAYOUT.SpecError as err:
        print(json.dumps({"error": str(err)}, ensure_ascii=False))
        return 2
    except Exception as err:  # 出错也要给人话
        print(json.dumps({"error": COPY.t("diagram.failed", error=f"{type(err).__name__}: {err}")}, ensure_ascii=False))
        return 3
    print(json.dumps({"path": str(out_path), "format": spec.out_format, "type": spec.kind,
                      "shapes": counts["shapes"], "connectors": counts["connectors"],
                      "images": counts["images"], "texts": texts}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
