# -*- coding: utf-8 -*-
"""画图脚本的排版部分：解析图谱、量文字宽、三种图怎么排、怎么分页。

draw_diagram.py 拿这里排好的元素（方框、线、文字）写进 Word / PPT。
两边共用这一套版式，所以 Word 和 PPT 里的图长得一样；文字量宽和排版放在一起，
是为了换字号时框的大小跟着重算，框不会比字小（字掉出框就是这么来的）。
"""

from __future__ import annotations

import importlib.util
from collections import deque
from pathlib import Path


def _load_copy():
    """回给模型的话在 app/copy/harness.mjs 的 diagram：按路径载进 app/copy/copy.py，不叫 copy。"""
    path = Path(__file__).resolve().parents[3] / "copy" / "copy.py"
    spec = importlib.util.spec_from_file_location("sidemate_copy", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


COPY = _load_copy()


def _load_route():
    """流程图的走线在同目录的 diagram_route.py：按路径载进来，不靠工作目录。"""
    path = Path(__file__).resolve().parent / "diagram_route.py"
    spec = importlib.util.spec_from_file_location("sidemate_diagram_route", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ROUTE = _load_route()

# ---------------------------------------------------------------- 常量

FONT = COPY.t("diagramData.font")
NODE_FONT = 14.0       # 字号的参照：标签、标题、编号按「框的字号 ÷ 它」的比例跟着变（Word、PPT 实际用的在 draw_diagram.py）
LABEL_FONT = 11.0
TITLE_FONT = 22.0
MARKER_FONT = 10.0
FONT_FLOOR = 9.0       # 字号下限：挤也不再缩到 9pt 以下
LINE_H = 1.35
BOX_PAD_X = 14.0
BOX_PAD_Y = 9.0
MIN_W = 96.0
MAX_W = 220.0
V_GAP = 30.0
H_GAP = 40.0
TICK = 18.0            # 组织图里下级竖排时，左边那根干线离下级框多远
HANG_GAP = 16.0        # 竖排的下级框之间隔多远
TITLE_SPACE = 44.0
INK = "22201C"
LINE_COLOR = "8A867C"
BOX_FILL = "FFFFFF"
BOX_LINE = "3B82F6"
SOFT_FILL = "FEF3C7"
SOFT_LINE = "F59E0B"
GRAY = "C9C4B8"
SHAPES = ("box", "diamond", "start", "end", "note")
# 方框的连接点：DrawingML 里从上开始逆时针，上、左、下、右
SITE_TOP, SITE_LEFT, SITE_BOTTOM, SITE_RIGHT = 0, 1, 2, 3
# 编号圆点（ellipse）有 8 个连接点，左边是 2、右边是 6（上边 0 跟方框一样）。抄自 ECMA-376 presetShapeDefinitions.xml
# （LibreOffice 的 share/filter/oox-drawingml-cs-presets 由它生成，/* ellipse */ 的 GluePoints 是同一个顺序）：
#   <gd name="idx" fmla="cos wd2 2700000"/> <gd name="idy" fmla="sin hd2 2700000"/>
#   <gd name="il" fmla="+- hc 0 idx"/> <gd name="ir" fmla="+- hc idx 0"/>
#   <gd name="it" fmla="+- vc 0 idy"/> <gd name="ib" fmla="+- vc idy 0"/>
#   <cxnLst><cxn ang="3cd4"><pos x="hc" y="t"/></cxn> <cxn ang="3cd4"><pos x="il" y="it"/></cxn>
#     <cxn ang="cd2"><pos x="l" y="vc"/></cxn> <cxn ang="cd4"><pos x="il" y="ib"/></cxn>
#     <cxn ang="cd4"><pos x="hc" y="b"/></cxn> <cxn ang="cd4"><pos x="ir" y="ib"/></cxn>
#     <cxn ang="0"><pos x="r" y="vc"/></cxn> <cxn ang="3cd4"><pos x="ir" y="it"/></cxn></cxnLst>
ELLIPSE_LEFT, ELLIPSE_RIGHT = 2, 6


class SpecError(Exception):
    """图谱写错了：报人话，不抛栈。"""


# ---------------------------------------------------------------- 文字量宽

def is_wide(ch: str) -> bool:
    """全角字（含中文和中文标点）按一个字宽算。"""
    code = ord(ch)
    return (0x1100 <= code <= 0x115F or 0x2E80 <= code <= 0xA4CF or 0xAC00 <= code <= 0xD7A3
            or 0xF900 <= code <= 0xFAFF or 0xFE30 <= code <= 0xFE4F
            or 0xFF00 <= code <= 0xFF60 or 0xFFE0 <= code <= 0xFFE6)


def char_width(ch: str, size: float) -> float:
    # 半角字按 0.6 个字宽估：真 Word 里微软雅黑的数字、字母比 0.55 宽，估窄了框就小、字溢出来
    return size if is_wide(ch) else size * 0.6


def text_width(text: str, size: float) -> float:
    return sum(char_width(ch, size) for ch in text)


def wordy(ch: str) -> bool:
    return ch.isascii() and (ch.isalnum() or ch in ".,%:/+-_")


def tokens(text: str) -> list[str]:
    """断行的最小单位：连着的英文字母、数字（带小数点、百分号这些）算一个，别的一个字一个。"""
    out: list[str] = []
    for ch in text:
        if out and wordy(ch) and wordy(out[-1][-1]):
            out[-1] += ch
        else:
            out.append(ch)
    return out


def wrap_text(text: str, size: float, max_w: float) -> list[str]:
    """按可用宽度把文字断成几行：「5000」这种数字、英文单词不从中间断开（比一行还长的才按字断），
    断开处的空格去掉，不丢字。"""
    lines: list[str] = []
    for para in str(text).split("\n"):
        cur = ""
        cur_w = 0.0
        for token in tokens(para):
            for piece in ([token] if text_width(token, size) <= max_w else list(token)):
                width = text_width(piece, size)
                if cur.strip() and cur_w + width > max_w + 0.01:   # 刚好等宽（框按字宽量出来的）不算超
                    # 行里后半截有空格、逗号顿号这些就在那儿断：「2–3 月 ·」+「装修」、「立项：成立项目领导小组，」+
                    # 「明确预算」，不断成「…领导小组，明」+「确预算」（模型嫌难看，自己加换行重画）
                    cut = max((k for k, ch in enumerate(cur) if ch in " ，、：；。！？,;:"), default=-1)
                    head, tail = cur[:cut + 1], cur[cut + 1:]
                    if not (head.strip() and text_width(tail, size) < cur_w / 2):
                        head, tail = cur, ""
                    lines.append(head.rstrip())
                    cur, cur_w = tail, text_width(tail, size)
                if cur or not piece.isspace():
                    cur += piece
                    cur_w += width
        lines.append(cur.rstrip())
    return lines or [""]


def balanced_wrap(text: str, size: float, max_w: float) -> list[str]:
    """跟 wrap_text 一样断行，但每行一样长，最后一行不会只剩一个字。折两行时断在标点、空格后、数字字母前后最好，
    其次断在第偶数个字后（中文词多是两个字）：「金额是否超过」+「5000元？」，不断成「金额是否超」+「过5000元？」。"""
    lines = wrap_text(text, size, max_w)
    width = sum(text_width(line, size) for line in lines) / len(lines)
    while len(lines) > 1 and width < max_w:
        trial = wrap_text(text, size, width)
        if len(trial) <= len(lines):
            lines = trial
            break
        width += size / 2
    if len(lines) == 2 and "\n" not in text:
        def score(k: int) -> float:
            head, tail = text[:k].rstrip(), text[k:].lstrip()
            natural = text[k - 1] in " ，、：；,;:" or wordy(text[k]) != wordy(text[k - 1])
            return max(text_width(head, size), text_width(tail, size)) + (0.0 if natural else size * (0.6 if k % 2 == 0 else 1.0))
        cuts = [k for k in range(2, len(text) - 1) if len(text[k:].strip()) > 1]
        if cuts:
            k = min(cuts, key=score)
            best = [text[:k].rstrip(), text[k:].lstrip()]
            if max(text_width(one, size) for one in best) <= max_w:
                return best
    return lines


# ---------------------------------------------------------------- 图谱解析

class Node:
    def __init__(self, nid, text, shape="box", parent=None):
        self.id = nid
        self.text = text
        self.shape = shape
        self.parent = parent
        self.level = 0
        self.x = self.y = self.w = self.h = 0.0
        self.font = NODE_FONT
        self.lines = [text]
        self.rows: list[list["Node"]] = []   # 组织图：子节点怎么分行
        self.hang = False                    # 组织图：下级竖着排在左边一根干线旁边
        self.block_w = 0.0                   # 整棵子树的宽（含分行）
        self.block_h = 0.0                   # 整棵子树的高

    @property
    def cx(self) -> float:
        return self.x + self.w / 2

    @property
    def cy(self) -> float:
        return self.y + self.h / 2

    @property
    def left(self) -> float:
        return self.x

    @property
    def right(self) -> float:
        return self.x + self.w

    @property
    def top(self) -> float:
        return self.y

    @property
    def bottom(self) -> float:
        return self.y + self.h


class Edge:
    def __init__(self, src, dst, label="", dashed=False):
        self.src = src
        self.dst = dst
        self.label = label
        self.dashed = dashed


class Spec:
    def __init__(self, kind, title, nodes, edges, out_format, out_file, mode="shapes"):
        self.kind = kind
        self.title = title
        self.nodes = nodes
        self.edges = edges
        self.out_format = out_format
        self.out_file = out_file
        self.mode = mode


def parse_spec(data) -> Spec:
    if not isinstance(data, dict):
        raise SpecError(COPY.t("diagram.notObject"))
    kind = str(data.get("type") or data.get("kind") or "flow").strip().lower()
    if kind not in ("flow", "org", "timeline"):
        raise SpecError(COPY.t("diagram.badType", kind=kind))
    title = data.get("title", "")
    if title is not None and not isinstance(title, str):
        raise SpecError(COPY.t("diagram.titleText"))
    raw_nodes = data.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise SpecError(COPY.t("diagram.noNodes"))
    nodes: list[Node] = []
    seen: set[str] = set()
    for index, item in enumerate(raw_nodes):
        if isinstance(item, str):
            item = {"text": item}
        if not isinstance(item, dict):
            raise SpecError(COPY.t("diagram.nodeItem", index=index + 1))
        nid = str(item.get("id") or f"n{index + 1}")
        if nid in seen:
            raise SpecError(COPY.t("diagram.nodeRepeat", id=nid))
        seen.add(nid)
        text = item.get("text", "")
        if not isinstance(text, str) or text.strip() == "":
            raise SpecError(COPY.t("diagram.nodeEmpty", id=nid))
        shape = str(item.get("shape") or "box").strip().lower()
        if shape not in SHAPES:
            raise SpecError(COPY.t("diagram.nodeShape", id=nid, shapes="、".join(SHAPES), shape=shape))
        parent = item.get("parent")
        nodes.append(Node(nid, text, shape, str(parent) if parent not in (None, "") else None))
    by_id = {node.id: node for node in nodes}
    raw_edges = data.get("edges") or []
    if not isinstance(raw_edges, list):
        raise SpecError(COPY.t("diagram.edgesArray"))
    edges: list[Edge] = []
    for index, item in enumerate(raw_edges):
        if not isinstance(item, dict):
            raise SpecError(COPY.t("diagram.edgeItem", index=index + 1))
        src = str(item.get("from") or "")
        dst = str(item.get("to") or "")
        if src not in by_id:
            raise SpecError(COPY.t("diagram.edgeFrom", index=index + 1, id=src))
        if dst not in by_id:
            raise SpecError(COPY.t("diagram.edgeTo", index=index + 1, id=dst))
        label = item.get("label", "")
        if label is None:
            label = ""
        if not isinstance(label, str):
            raise SpecError(COPY.t("diagram.edgeLabel", index=index + 1))
        style = str(item.get("style") or "solid").strip().lower()
        if style not in ("solid", "dashed"):
            raise SpecError(COPY.t("diagram.edgeStyle", index=index + 1, style=style))
        edges.append(Edge(src, dst, label, style == "dashed"))
    out = data.get("output") or {}
    if not isinstance(out, dict):
        raise SpecError(COPY.t("diagram.outputObject"))
    out_format = str(out.get("format") or "pptx").strip().lower()
    if out_format not in ("pptx", "docx"):
        raise SpecError(COPY.t("diagram.outputFormat", format=out_format))
    out_file = out.get("file") or ""
    if not isinstance(out_file, str):
        raise SpecError(COPY.t("diagram.outputFile"))
    mode = str(out.get("mode") or "shapes").strip().lower()
    if mode not in ("shapes", "png"):
        raise SpecError(COPY.t("diagram.outputMode", mode=mode))
    for node in nodes:
        if node.parent and node.parent not in by_id:
            raise SpecError(COPY.t("diagram.parentMissing", id=node.id, parent=node.parent))
    # 顺着 parent 往上找要停在顶层节点；绕回走过的节点就是绕成了圈，圈里的节点挂不到哪棵树上、会悄悄画不出来
    for node in nodes:
        chain, cur = [node.id], node
        while cur.parent:
            cur = by_id[cur.parent]
            if cur.id in chain:
                loop = chain[chain.index(cur.id):] + [cur.id]
                raise SpecError(COPY.t("diagram.orgCycle", id=cur.id, chain=" → ".join(loop)))
            chain.append(cur.id)
    return Spec(kind, str(title or ""), nodes, edges, out_format, out_file, mode)


# ---------------------------------------------------------------- 元素

def box_element(node: Node) -> dict:
    if node.shape == "diamond":
        shape = "diamond"
    else:
        shape = "roundRect"
    if node.shape in ("note", "start", "end"):
        fill, line = SOFT_FILL, SOFT_LINE
    else:
        fill, line = BOX_FILL, BOX_LINE
    return {"kind": "box", "key": node.id, "shape": shape, "x": node.x, "y": node.y,
            "w": node.w, "h": node.h, "lines": list(node.lines), "fill": fill, "line": line,
            "font": node.font, "bold": node.shape in ("start", "end")}


def text_element(x, y, w, h, text, font, color=INK, bold=False) -> dict:
    return {"kind": "text", "x": x, "y": y, "w": w, "h": h, "lines": wrap_text(text, font, w),
            "font": font, "color": color, "bold": bold}


def line_element(points, dashed=False, arrow=True, color=LINE_COLOR, width=1.5,
                 from_key=None, from_site=None, to_key=None, to_site=None) -> dict:
    """一条连线：横竖交替的折线，arrow 是终点那头的箭头。from_key/to_key 是两头绑在哪个形状的哪个连接点上：
    PPT 里一条连线就是一个折线连接线、两头都绑，拖形状线跟着走（原来拆成几段直线，每段只绑一头，一拖就断）；
    Word 里拆成一段一段的直线画（draw_diagram.py 的 segment_cutter）。"""
    pts: list[tuple[float, float]] = []
    for x, y in points:
        if pts and abs(x - pts[-1][0]) + abs(y - pts[-1][1]) < 0.01:
            continue
        # 同一个方向接着走的两段并成一段
        if len(pts) >= 2 and ((abs(pts[-2][0] - x) < 0.01 and abs(pts[-1][0] - x) < 0.01)
                              or (abs(pts[-2][1] - y) < 0.01 and abs(pts[-1][1] - y) < 0.01)):
            pts[-1] = (x, y)
            continue
        pts.append((x, y))
    return {"kind": "line", "points": pts, "dashed": dashed, "arrow": arrow, "color": color, "width": width,
            "from_key": from_key, "from_site": from_site, "to_key": to_key, "to_site": to_site}


def hits(rect, block) -> bool:
    """rect 压没压着 block (x, y, 宽, 高[, diamond])。判断框按菱形算：四个角是空的，「是」「否」可以放进去。"""
    x, y, w, h = rect
    bx, by, bw, bh = block[:4]
    if not (x < bx + bw and x + w > bx and y < by + bh and y + h > by):
        return False
    if len(block) < 5:
        return True
    # 矩形里离菱形中心最近的那点落在菱形里面，才算压着
    cx, cy = bx + bw / 2, by + bh / 2
    return max(x - cx, cx - x - w, 0.0) / (bw / 2) + max(y - cy, cy - y - h, 0.0) / (bh / 2) < 1.0


def label_width(label: str, font: float) -> float:
    return text_width(label, font) + 10.0


def add_label(elements: list[dict], label: str, font: float, hints: list[tuple],
              blocks: list[tuple], lines: list[tuple], size: tuple[float, float]) -> None:
    """标签写在线旁边，不压框、不压线、不压别的标签、不出画布（Word 里标签是白底，压线就把线盖住了）。

    hints 按先后试：(right, x, y) 贴着 x 处的竖线放右边、(left, x, y) 放左边，
    (near, x, y) 先放在点上，压着了再往右、左、上、下挪。blocks 是框和放好的标签，lines 是线。
    都压着东西时挑压得最少的（压框、压标签比压线算得重）；放好的标签记进 blocks。
    """
    if not label:
        return
    width = label_width(label, font)
    # 微软雅黑一行要 1.32 倍字号高：原来框只有 1.3 倍，「是」「否」的下半截被文本框切掉
    height = font * 1.45
    spots = []
    for mode, hx, hy in hints:
        if mode == "right":
            spots.append((hx + ROUTE.LABEL_GAP, hy - height / 2))
        elif mode == "left":
            spots.append((hx - ROUTE.LABEL_GAP - width, hy - height / 2))
        else:
            x, y = hx - width / 2, hy - height / 2
            spots += [(x + dx, y + dy) for dx, dy in ((0.0, 0.0), (width / 2 + 6.0, 0.0), (-width / 2 - 6.0, 0.0),
                                                      (0.0, -height - 5.0), (0.0, height + 5.0))]
    best = None
    for sx, sy in spots:
        rect = (sx, sy, width, height)
        outside = not (sx >= 0 and sy >= 0 and sx + width <= size[0] and sy + height <= size[1])
        cost = (outside, 3 * sum(hits(rect, one) for one in blocks) + sum(hits(rect, one) for one in lines))
        if best is None or cost < best[0]:
            best = (cost, sx, sy)
        if cost == (False, 0):
            break
    _, x, y = best
    elements.append(text_element(x, y, width, height, label, font, color=LINE_COLOR))
    blocks.append((x, y, width, height))


# ---------------------------------------------------------------- 量框

def measure_node(node: Node, font: float, canvas_w: float = 900.0) -> None:
    """按文字算框的大小：字越长框越宽，超过上限就换行，框跟着变高。"""
    node.font = font
    if node.shape == "diamond":
        # Word、PPT 都只在菱形正中那块（宽、高各一半）里排字：按那块量字，菱形长到两倍大；
        # 原来按整个宽度量，字排不下被折到第二行、又被菱形切掉。一行最宽占画布的五分之一：
        # 幻灯片上宁可扁一点也别折两行（两行的菱形高一倍，层多的流程就放不下），A4 竖版窄，折两行
        node.lines = balanced_wrap(node.text, font, canvas_w / 5)
        # 正中那块左右各留 6pt、上下各 4pt：真 Word 里字比估的宽一点，贴边就溢出来
        node.w = max(MIN_W + 24.0, 2 * max(text_width(line, font) for line in node.lines) + 24.0)
        node.h = 2 * len(node.lines) * font * LINE_H + 16.0
        return
    lines = wrap_text(node.text, font, MAX_W - 2 * BOX_PAD_X)
    width = max(text_width(line, font) for line in lines) + 2 * BOX_PAD_X
    node.lines = lines
    node.w = max(MIN_W, min(MAX_W, width))
    node.h = len(lines) * font * LINE_H + 2 * BOX_PAD_Y


def compute_levels(nodes: list[Node], edges: list[Edge]) -> None:
    """层号：没有入边的节点是第 0 层，其余看最长来路；回边（绕回上游的线）不参与分层。

    回边这么认：从没有入边的节点同时宽搜，记每个节点最少几步走到；一根线在圈上（终点走得回起点）、
    又没往更远处走，就是回边。只看连线，不看 nodes 的书写顺序（原来边推边改层号，
    有回路时结果跟着书写顺序变，倒着写会把最后一步排到最上面）。
    """
    succ: dict[str, list[str]] = {node.id: [] for node in nodes}
    entered = set()
    for edge in edges:
        succ[edge.src].append(edge.dst)
        entered.add(edge.dst)
    depth: dict[str, int] = {}
    seeds = [nid for nid in succ if nid not in entered]
    starts = iter([edge.src for edge in edges])
    while True:
        queue = deque(seeds)
        for nid in seeds:
            depth[nid] = 0
        while queue:
            cur = queue.popleft()
            for nxt in succ[cur]:
                if nxt not in depth:
                    depth[nxt] = depth[cur] + 1
                    queue.append(nxt)
        # 整个圈都没有入口的（没有入边的节点走不到）：从 edges 里先写到的那个起点接着搜
        seed = next((nid for nid in starts if nid not in depth), None)
        if seed is None:
            break
        seeds = [seed]
    reach: dict[str, set] = {}

    def reaches(start: str) -> set:
        if start not in reach:
            seen, stack = {start}, [start]
            while stack:
                for nxt in succ[stack.pop()]:
                    if nxt not in seen:
                        seen.add(nxt)
                        stack.append(nxt)
            reach[start] = seen
        return reach[start]

    kept = [edge for edge in edges
            if not (edge.src in reaches(edge.dst) and depth[edge.dst] <= depth[edge.src])]
    # 去掉回边剩下的没有圈：按最长来路推层号，推到不变为止（结果唯一，不看先推哪根）；层号从 0 连着往下，不空层
    level = {nid: 0 for nid in succ}
    for _ in range(len(nodes)):
        changed = False
        for edge in kept:
            if level[edge.dst] < level[edge.src] + 1:
                level[edge.dst] = level[edge.src] + 1
                changed = True
        if not changed:
            break
    for node in nodes:
        node.level = level[node.id]


def split_row(nodes: list[Node], canvas_w: float) -> list[list[Node]]:
    """一层（或一组兄弟）太宽就折成几行，别把字缩到看不清。"""
    rows: list[list[Node]] = []
    cur: list[Node] = []
    cur_w = 0.0
    for node in nodes:
        need = node.w + (H_GAP if cur else 0.0)
        if cur and cur_w + need > canvas_w:
            rows.append(cur)
            cur, cur_w = [node], node.w
        else:
            cur.append(node)
            cur_w += need
    if cur:
        rows.append(cur)
    return rows


# ---------------------------------------------------------------- 排版：流程图

def layout_flow(spec: Spec, canvas_w: float, node_font: float, label_font: float, columns: bool = False):
    """按连线自动分层，一层一个框，从上往下排；线怎么走在 diagram_route.py。依次给出 ([(高, 元素)], 第几种排法)，
    放不下时高是无穷大：先按标准行距排，再把行距收到刚好放得下线旁的标签（没标签收到 16pt）；columns 时再试分成
    两列、三列接着排（幻灯片是横的，十来层的流程一列放不下，原来只能报「拆成两张图」）；还不行调用方才缩字。"""
    tight = label_font * 1.45 + 6.0 if any(edge.label for edge in spec.edges) else 16.0
    gaps = [V_GAP] + ([tight] if tight < V_GAP else [])
    for count in ((1, 2, 3) if columns else (1,)):
        for level, gap in enumerate(gaps):
            height, elements, rows = flow_block(spec, canvas_w, node_font, label_font, gap, count)
            yield [(height, elements)], rows + level + 2 * (count - 1)


def split_columns(levels: dict, edges: list[Edge], count: int):
    """把一层层从上往下切成 count 列，每列差不多一样高（按每层最高的框估）；层数不够分就返回 None。
    切口在均分处前后一层里挑跨过去的线最少的：别把「退回上一步」切到两列去，跨列的线越少越清楚。"""
    keys = sorted(levels)
    if count > len(keys):
        return None
    heights = [max(node.h for node in levels[key]) + V_GAP for key in keys]
    level_of = {node.id: node.level for key in keys for node in levels[key]}
    cuts = []
    for k in range(1, count):
        acc = [sum(heights[:i + 1]) for i in range(len(keys))]
        best = min(range(len(keys) - 1), key=lambda i: abs(acc[i] - sum(heights) * k / count))
        near = [i for i in (best - 1, best, best + 1) if 0 <= i < len(keys) - 1 and (not cuts or i > cuts[-1])]
        if not near:
            return None
        crossing = {i: sum(1 for edge in edges if min(level_of[edge.src], level_of[edge.dst]) <= keys[i]
                           < max(level_of[edge.src], level_of[edge.dst])) for i in near}
        cuts.append(min(near, key=lambda i: (crossing[i], abs(i - best))))
    bounds = [-1] + cuts + [len(keys) - 1]
    return [keys[bounds[k] + 1:bounds[k + 1] + 1] for k in range(count)]


def flow_block(spec: Spec, canvas_w: float, node_font: float, label_font: float, gap: float, count: int = 1):
    """排一张流程图，行和行之间隔 gap、分 count 列，返回 (高, 元素, 有几层折成了两行以上)。"""
    nodes = spec.nodes
    by_id = {node.id: node for node in nodes}
    for node in nodes:
        measure_node(node, node_font, canvas_w / count)
    compute_levels(nodes, spec.edges)
    levels: dict[int, list[Node]] = {}
    for node in nodes:
        levels.setdefault(node.level, []).append(node)
    parts = split_columns(levels, spec.edges, count)
    if parts is None:
        return float("inf"), [], 0
    label_w = [label_width(edge.label, label_font) if edge.label else 0.0 for edge in spec.edges]
    # 两边、两列中间的通道留多宽看哪些线要绕，哪些线要绕又看框怎么折行：留出通道再折一遍，直到留够
    room = (0.0, [ROUTE.COL_GAP] * (count - 1), 0.0)
    for _ in range(len(spec.edges) + 2):
        width = (canvas_w - room[0] - sum(room[1]) - room[2]) / count
        cols = [[sub for level in part for sub in split_row(levels[level], width)] for part in parts]
        need = ROUTE.rooms(cols, spec.edges, label_w)
        if need[0] <= room[0] and need[2] <= room[2] and all(n <= r for n, r in zip(need[1], room[1])):
            break
        room = (max(need[0], room[0]), [max(n, r) for n, r in zip(need[1], room[1])], max(need[2], room[2]))
    bounds = []
    left = room[0]
    for c, rows in enumerate(cols):
        for row in rows:
            total = sum(node.w for node in row) + H_GAP * (len(row) - 1)
            if total > width + 0.5:
                return float("inf"), [], 0   # 留出通道后一个框都放不下：当作这个字号放不下，换小一号再排
            x = left + (width - total) / 2
            for node in row:
                node.x = x
                x += node.w + H_GAP
        bounds.append((left, left + width))
        left += width + (room[1][c] if c < count - 1 else 0.0)
    rows = [row for col in cols for row in col]
    height, routes = ROUTE.route(cols, spec.edges, by_id, bounds, gap, label_font)
    sites = {"top": SITE_TOP, "left": SITE_LEFT, "bottom": SITE_BOTTOM, "right": SITE_RIGHT}
    elements = [box_element(node) for node in nodes]
    blocks = [(node.x, node.y, node.w, node.h) + (("diamond",) if node.shape == "diamond" else ()) for node in nodes]
    lines: list[tuple] = []
    for edge, (points, ends, _) in zip(spec.edges, routes):
        elements.append(line_element(points, dashed=edge.dashed, from_key=ends[0], from_site=sites[ends[1]],
                                     to_key=ends[2], to_site=sites[ends[3]]))
        for (x1, y1), (x2, y2) in zip(points, points[1:]):
            lines.append((min(x1, x2) - 1.0, min(y1, y2) - 1.0, abs(x2 - x1) + 2.0, abs(y2 - y1) + 2.0))
    # 线全画完再放标签：标签要躲开所有的框和线（线按 1pt 粗算）
    for edge, (_, _, hints) in zip(spec.edges, routes):
        add_label(elements, edge.label, label_font, hints, blocks, lines, (canvas_w, height))
    return height, elements, len(rows) - len(levels)


# ---------------------------------------------------------------- 排版：组织分工图

def arrange(node: Node, children: dict, canvas_w: float, compact: bool) -> bool:
    """算一棵子树的宽、高，以及下级怎么摆，返回这棵子树里有没有折行。

    下级照常横着排成一行。compact 时一组全是末级的下级（部门下面的岗位）竖着排在一根干线右边，
    一列一个部门，比横着排窄得多。一行实在放不下才折成几行：这时干线从左边绕下来，不穿过上面几行的框
    （原来干线从父框中线直着往下穿，把中间几行的框串在一起）。
    """
    kids = children[node.id]
    wrapped = False
    for kid in kids:
        wrapped = arrange(kid, children, canvas_w, compact) or wrapped
    node.hang = compact and len(kids) >= 2 and not any(children[kid.id] for kid in kids)
    if node.hang:
        node.rows = [[kid] for kid in kids]
        node.block_w = max(node.w, TICK + max(kid.w for kid in kids))
        node.block_h = node.h + V_GAP + sum(kid.h for kid in kids) + HANG_GAP * (len(kids) - 1)
        return wrapped
    rows: list[list[Node]] = [kids] if kids else []
    if sum(kid.block_w for kid in kids) + H_GAP * (len(kids) - 1) > canvas_w and len(kids) > 1:
        rows, cur, cur_w = [], [], 0.0
        for kid in kids:
            need = kid.block_w + (H_GAP if cur else 0.0)
            if cur and cur_w + need > canvas_w - TICK:
                rows.append(cur)
                cur, cur_w = [kid], kid.block_w
            else:
                cur.append(kid)
                cur_w += need
        rows.append(cur)
        wrapped = True
    node.rows = rows
    row_w = max((sum(k.block_w for k in r) + H_GAP * (len(r) - 1) for r in rows), default=0.0)
    node.block_w = max(node.w, row_w + (TICK if len(rows) > 1 else 0.0))
    node.block_h = node.h + sum(V_GAP + max(k.block_h for k in r) for r in rows)
    return wrapped


def place_org(node: Node, left: float, top: float, elements: list[dict]) -> None:
    """摆一棵子树，同时画父子连线：每个下级一根，从父框底边中点出发、进下级框的顶边（竖排的进左边），
    PPT 里两头都绑；几根共用的那截干线在 Word 里只画一回。线只在框和框之间的空隙里走，不穿框。"""
    node.x = left + (node.block_w - node.w) / 2
    node.y = top
    elements.append(box_element(node))
    if not node.rows:
        return
    links = []
    bus0 = node.bottom + V_GAP / 2
    if node.hang:
        kids = [row[0] for row in node.rows]
        trunk = left + (node.block_w - TICK - max(kid.w for kid in kids)) / 2
        y = node.bottom + V_GAP
        for kid in kids:
            place_org(kid, trunk + TICK, y, elements)
            y += kid.h + HANG_GAP
            links.append(([(node.cx, bus0), (trunk, bus0), (trunk, kid.cy), (kid.x, kid.cy)], kid, SITE_LEFT))
    else:
        wide = len(node.rows) > 1
        inner = left + (TICK if wide else 0.0)
        inner_w = node.block_w - (TICK if wide else 0.0)
        trunk = left + TICK / 2
        y = node.bottom
        for index, row in enumerate(node.rows):
            row_w = sum(k.block_w for k in row) + H_GAP * (len(row) - 1)
            cursor = inner + (inner_w - row_w) / 2
            row_top = y + V_GAP
            bus = row_top - V_GAP / 2
            for kid in row:
                place_org(kid, cursor, row_top, elements)
                cursor += kid.block_w + H_GAP
                # 第二行起先往左拐到干线，顺着干线下到这一行上方的空隙，再拐过去
                via = [(node.cx, bus0), (trunk, bus0), (trunk, bus)] if index else [(node.cx, bus)]
                links.append((via + [(kid.cx, bus), (kid.cx, kid.top)], kid, SITE_TOP))
            y = row_top + max(k.block_h for k in row)
    for via, kid, site in links:
        elements.append(line_element([(node.cx, node.bottom)] + via, from_key=node.id, from_site=SITE_BOTTOM,
                                     to_key=kid.id, to_site=site))


def layout_org(spec: Spec, canvas_w: float, node_font: float, label_font: float):
    """靠 parent 排成树，父节点在上、子节点在下。每棵树一组 (高, 元素)。
    先照常横着排；一层太宽就把末级岗位竖排；还放不下才折行（竖排太高的，比如一个组长带十个人，横着折行）。
    依次给出 (各组, 第几种排法)，调用方挑第一个放得下的。"""
    nodes = spec.nodes
    by_id = {node.id: node for node in nodes}
    for node in nodes:
        measure_node(node, node_font, canvas_w)
    children: dict[str, list[Node]] = {node.id: [] for node in nodes}
    roots: list[Node] = []
    for node in nodes:
        if node.parent and node.parent in by_id:
            children[node.parent].append(node)
        else:
            roots.append(node)
    for level, (compact, wrap) in enumerate(((False, False), (True, False), (True, True), (False, True))):
        if any([arrange(root, children, canvas_w, compact) for root in roots]) != wrap:
            continue
        groups = []
        for root in roots:
            elements: list[dict] = []
            # 每棵树一块、各自横向居中；块由 pack_pages 竖着叠，不再横着累加
            place_org(root, (canvas_w - root.block_w) / 2, 0.0, elements)
            groups.append((root.block_h, elements))
        yield groups, level


# ---------------------------------------------------------------- 排版：时间线

def timeline_place(row: list[Node], available: float) -> list[tuple[float, float]]:
    """一行时间线每个框多宽、中线（编号圆点）在哪：[(宽, 中线 x)]。框宽按字宽和页宽分：
    先试等距排（框各按自己的字宽，挨着的不挤就行）；挤了就按各自的宽依次排、整行居中；还放不下才按水位分：
    字短的给足，剩下的地方平分给字长的，字长的才折行。原来每个框一律只给「页宽 ÷ 个数」，五个节点的短字也折两行。"""
    gap = 16.0
    widths = [node.w for node in row]
    step = available / len(row)
    centers = [step * (k + 0.5) for k in range(len(row))]
    if all((widths[k] + widths[k + 1]) / 2 + gap <= step for k in range(len(row) - 1)) \
            and widths[0] <= step and widths[-1] <= step:
        return list(zip(widths, centers))
    if sum(widths) + gap * (len(row) - 1) > available:
        room, left = available - gap * (len(row) - 1), len(row)
        for width in sorted(widths):
            if width > room / left:
                break
            room, left = room - width, left - 1
        widths = [min(width, max(48.0, room / max(left, 1))) for width in widths]
    x = max(0.0, (available - sum(widths) - gap * (len(row) - 1)) / 2)
    out = []
    for width in widths:
        out.append((width, x + width / 2))
        x += width + gap
    return out


def timeline_row_fits(row: list[Node], available: float, font: float) -> bool:
    """这一行的时间线放得下吗：按分到的宽度折行，每个框的字不超过两行。"""
    return all(len(wrap_text(node.text, font, max(12.0, width - 2 * BOX_PAD_X))) <= 2
               for node, (width, _) in zip(row, timeline_place(row, available)))


def layout_timeline(spec: Spec, canvas_w: float, node_font: float, label_font: float):
    """节点排在一条横轴上；一行放不下就折成几行，每行一条轴。给出 (每行一组 (高, 元素), 多折了几行)。"""
    nodes = spec.nodes
    for node in nodes:
        measure_node(node, node_font, canvas_w)
    rows: list[list[Node]] = []
    cur: list[Node] = []
    for node in nodes:
        if cur and not timeline_row_fits(cur + [node], canvas_w, node_font):
            rows.append(cur)
            cur = [node]
        else:
            cur.append(node)
    if cur:
        rows.append(cur)
    # 行数定了再把节点平均分到各行：别排成「四个 + 一个」
    size = -(-len(nodes) // len(rows))
    even = [nodes[k:k + size] for k in range(0, len(nodes), size)]
    if len(even) == len(rows) and all(timeline_row_fits(row, canvas_w, node_font) for row in even):
        rows = even
    groups = []
    number = 0
    for row in rows:
        tallest = 0.0
        for node, (width, center) in zip(row, timeline_place(row, canvas_w)):
            node.w = width
            node.lines = wrap_text(node.text, node_font, max(12.0, node.w - 2 * BOX_PAD_X))
            node.h = len(node.lines) * node_font * LINE_H + 2 * BOX_PAD_Y
            node.x = center - width / 2
            tallest = max(tallest, node.h)
        axis_y = 70.0 + tallest
        for node in row:
            node.y = axis_y - 70.0 - node.h
        # 编号圆点跟着字号变大（PPT 默认字大，圆点还是 18pt 就装不下两位数）
        radius = 9.0 * node_font / NODE_FONT
        # 轴线在编号圆点处断开，一段一段接在圆点边上：原来一根线从圆点正中穿过去，盖住了里面的数字。
        # PPT 里每段两头绑在左右两个圆点的右、左连接点上（线头正好是那两点），拖圆点轴线跟着走
        stops = [max(0.0, row[0].cx - radius - 30.0)] + [x for node in row for x in (node.cx - radius, node.cx + radius)] \
            + [min(canvas_w, row[-1].cx + radius + 30.0)]
        marks = [None] + [f"{node.id}-marker" for node in row] + [None]
        elements = [line_element([(stops[k], axis_y), (stops[k + 1], axis_y)], arrow=k == len(stops) - 2, width=2.0,
                                 from_key=marks[k // 2], from_site=ELLIPSE_RIGHT, to_key=marks[k // 2 + 1],
                                 to_site=ELLIPSE_LEFT)
                    for k in range(0, len(stops), 2) if stops[k + 1] - stops[k] > 0.5]
        for node in row:
            number += 1
            marker = {"kind": "box", "key": f"{node.id}-marker", "shape": "ellipse",
                      "x": node.cx - radius, "y": axis_y - radius, "w": 2 * radius, "h": 2 * radius,
                      "lines": [str(number)], "fill": BOX_LINE, "line": BOX_LINE,
                      "font": max(MARKER_FONT * node_font / NODE_FONT, FONT_FLOOR), "bold": True}
            elements.append(marker)
            elements.append(line_element([(node.cx, node.bottom), (node.cx, axis_y - radius)], arrow=False,
                                         color=GRAY, width=1.0, from_key=node.id,
                                         from_site=SITE_BOTTOM, to_key=marker["key"],
                                         to_site=SITE_TOP))
            elements.append(box_element(node))
        groups.append((axis_y + 24.0, elements))
    yield groups, len(groups) - 1


# ---------------------------------------------------------------- 分页

def font_steps(base: float, floor: float) -> list[float]:
    """框的字号从 base 往下试，每档小 5%，最小到 floor。"""
    steps = []
    value = 1.0
    while base * value > floor + 1e-6:
        steps.append(base * value)
        value -= 0.05
    steps.append(floor)
    return steps


def pack_pages(groups, canvas_h: float, first_h: float | None = None):
    """把排好的块按高度切成页；第一页可以矮一截（让给标题）。有一块放不进它那页就返回 None。"""
    pages: list[list] = []
    cur: list = []
    cur_h = 0.0
    limit = canvas_h if first_h is None else first_h
    for height, elements in groups:
        need = height + (V_GAP if cur else 0.0)
        if cur and cur_h + need > limit:
            pages.append(cur)
            cur, cur_h = [], 0.0
            limit = canvas_h
            need = height
        if height > limit:
            return None
        cur.append((height, elements))
        cur_h += need
    if cur:
        pages.append(cur)
    return pages or None


def shift(elements: list[dict], dy: float) -> list[dict]:
    out = []
    for element in elements:
        item = dict(element)
        if item["kind"] == "line":
            item["points"] = [(x, y + dy) for x, y in item["points"]]
        else:
            item["y"] += dy
        out.append(item)
    return out


def build_pages(spec: Spec, canvas: tuple[float, float], base: float = NODE_FONT, floor: float = FONT_FLOOR):
    """排版并分页。canvas 是页边距以内能画的宽、高（Word 四边页边距可能不一样，由调用方算好）；
    框的字号从 base 起，同一个字号先把几种排法试完，都放不下才缩一档，最小到 floor。
    返回 (每页的元素, 标题字号, 排得怎么样)，元素坐标从画布左上角算；排得怎么样是 (缩了几档字, 第几种排法, 几页)，
    越小越好，调用方拿它比竖版、横版哪个好。"""
    canvas_w, canvas_h = canvas
    layouts = {"flow": layout_flow, "org": layout_org, "timeline": layout_timeline}
    steps = [(size, False) for size in font_steps(base, floor)]
    if spec.kind == "flow":
        # 流程图先只排一列，字最多缩到七成、也不小于五号（10.5pt）；还放不下再从大字号起把分列也算上
        # （宁可分两列也别把字缩太小；七八步带退回的审批流程还是一列好读，退回线不用跨列）
        least = max(base * 0.7, 10.5)
        steps = [(size, False) for size, _ in steps if size >= least - 1e-6] + [(size, True) for size, _ in steps]
    for shrunk, (node_font, columns) in enumerate(steps):
        scale = node_font / NODE_FONT
        label_font = max(LABEL_FONT * scale, FONT_FLOOR)
        title_font = max(TITLE_FONT * scale, FONT_FLOOR)
        title_h = TITLE_SPACE * scale if spec.title else 0.0   # 有标题才在第一页顶上留地方
        packed = None
        extra = (columns,) if spec.kind == "flow" else ()
        for groups, level in layouts[spec.kind](spec, canvas_w, node_font, label_font, *extra):
            packed = pack_pages(groups, canvas_h, canvas_h - title_h)
            if packed is not None:
                break
        if packed is None:
            continue
        pages = []
        for index, page_groups in enumerate(packed):
            # 块之间的空隙也算进内容高，居中才不会把底下的块挤出页
            content_h = sum(height for height, _ in page_groups) + V_GAP * (len(page_groups) - 1)
            head = title_h if index == 0 else 0.0
            # 标题跟着图一起居中：原来标题钉在页顶、图在下面居中，图矮时两者隔着大半页
            top = max(0.0, (canvas_h - head - content_h) / 2)
            elements: list[dict] = []
            y = top + head
            for height, group in page_groups:
                elements.extend(shift(group, y))
                y += height + V_GAP
            if index == 0 and spec.title:
                title_w = min(canvas_w, text_width(spec.title, title_font) + 40.0)
                elements.insert(0, text_element((canvas_w - title_w) / 2, top, title_w,
                                                title_h - 12.0 * scale, spec.title, title_font, bold=True))
            pages.append(elements)
        return pages, title_font, (shrunk, level, len(pages))
    raise SpecError(COPY.t("diagram.tooBig"))
