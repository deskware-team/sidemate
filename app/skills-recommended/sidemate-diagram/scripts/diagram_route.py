# -*- coding: utf-8 -*-
"""流程图的走线：框已经分好列、分好行，每行横着摆好（x 定了），这里定每行的 y 和每根线怎么走。

diagram_layout.py 的 flow_block 分层、分列、折行、横着摆好框以后交给这里。规矩：
- 目标在同一列紧挨着的下一行：在两行之间的空隙里走（正对着就一根竖线）。
- 同一行、目标就在右手边挨着：横着连。
- 同一列里别的线（往回的、跨层的、隔着别的行的）从旁边的通道绕：两头都能直接从哪一边进出就走哪一边，
  一样的话往回的线走左边、往下跨层的走右边。每根线各占一条竖线，不跟别的线共用；跨的行少的靠里，套着走不交叉。
- 跨列的线（一列放不下、接着排到右边一列）走两列中间的通道，也是各占一条竖线；隔了一列的从最上面绕过去。
- 出框：一个框每一边只出一根线（判断框的「是」「否」各走一边）。往通道去的线，框在那一边最靠外、那一边又空着
  就直接横过去，否则从底下（或侧面拐一下）出来，在下方空隙里走到通道。
- 进框：框在通道那一边最靠外、那一边空着就直接横着进，否则沿上方空隙过来、从顶上进；往回走的线只从底边、侧边进。
  顶边、底边上有几处线头就并排开几个口（ports），按线从哪边来错开，不挤在一点。
- 空隙里的横线各占一条轨道，不和别的线叠成一根；同一个起点又从同一处下来（分叉）、或者同一个终点（汇合），
  线型一样的才能共用一截：实线不盖虚线。轨道多了空隙跟着变高；每列最上、最下要从顶上进、从底下出时补一截空隙。
这里不认识图谱，只用节点的 id、shape、w、h、x（cx、right 这些由节点自己算）和连线的 src、dst、dashed。
"""

from __future__ import annotations

TRACK = 10.0        # 空隙里两条轨道隔多远
LANE = 10.0         # 通道里两条竖线隔多远
LANE_START = 20.0   # 第一条竖线离框区多远（最外面那条离画布边至少也这么远）
LABEL_GAP = 6.0     # 标签离线多远
STUB = 14.0         # 从框侧面出去、再往下拐的那一小截（比框间距 40pt 的一半小，落在空隙里）
COL_GAP = 40.0      # 两列中间没有线时隔多远


def locate(cols) -> dict:
    """{节点 id: (第几列, 列里第几行, 行里第几个)}。"""
    return {node.id: (c, r, i) for c, rows in enumerate(cols) for r, row in enumerate(rows)
            for i, node in enumerate(row)}


def kinds(cols, edges) -> list[str]:
    """每根线怎么走：down（同一列下一行）、side（同一行、右手边挨着）、around（同一列里从旁边通道绕）、cross（跨列）。"""
    where = locate(cols)
    out = []
    for edge in edges:
        (ca, ra, ia), (cb, rb, ib) = where[edge.src], where[edge.dst]
        if ca != cb:
            out.append("cross")
        elif rb == ra + 1:
            out.append("down")
        elif ra == rb and ib == ia + 1:
            out.append("side")
        else:
            out.append("around")
    return out


def outermost(cols, where, nid: str, side: str) -> bool:
    """这个框是不是它那一行里最靠 side 那边的（那一边能直接横着连到通道）。"""
    c, r, i = where[nid]
    return i == 0 if side == "left" else i == len(cols[c][r]) - 1


def ends(cols, edges, kind) -> dict[int, tuple[str, str]]:
    """绕行、跨列的线从起点哪一边出去、从终点哪一边进来：{线号: (出, 进)}。
    同一列里绕行的：两头都能直接进出的一边优先，一样的话往回的走左边、往下跨层的走右边（原来都挤在右边一条通道里）。
    跨列的：往右边的列去就从右边出、左边进，往左边的列回就反过来。"""
    where = locate(cols)
    out = {}
    for index, (edge, how) in enumerate(zip(edges, kind)):
        (ca, ra, _), (cb, rb, _) = where[edge.src], where[edge.dst]
        if how == "cross":
            out[index] = ("right", "left") if cb > ca else ("left", "right")
        elif how == "around":
            score = {side: outermost(cols, where, edge.src, side) + outermost(cols, where, edge.dst, side)
                     for side in ("left", "right")}
            first, second = ("left", "right") if rb <= ra else ("right", "left")
            side = first if score[first] >= score[second] else second
            out[index] = (side, side)
    return out


def channels(cols, edges, kind, sides, skip=()) -> dict[int, list[tuple]]:
    """每根绕行、跨列的线占哪几条竖线：{线号: [((left / right / gap, 列号), 第几条)]}。
    left、right 是那一列左右两边的通道，gap 是那一列和右边一列中间的通道；隔了一列的跨列线要两条（起点、终点各一边）。
    同一条通道里跨的行少的靠里，套着走不交叉。skip 里的线（直接拐一个直角进终点底边的）不占通道。"""
    where = locate(cols)
    wanted: dict[tuple, list[tuple]] = {}
    order: dict[int, list[tuple]] = {}
    for index, (edge, how) in enumerate(zip(edges, kind)):
        (ca, ra, _), (cb, rb, _) = where[edge.src], where[edge.dst]
        if index in skip:
            continue
        if how == "around":
            keys = [(sides[index][0], ca)]
        elif how == "cross" and abs(cb - ca) == 1:
            keys = [("gap", min(ca, cb))]
        elif how == "cross":
            keys = [("gap", ca if cb > ca else ca - 1), ("gap", cb - 1 if cb > ca else cb)]
        else:
            continue
        order[index] = keys
        for key in keys:
            wanted.setdefault(key, []).append((abs(rb - ra) if how == "around" else 0, index))
    out: dict[int, list[tuple]] = {}
    for key, items in wanted.items():
        for number, (_, index) in enumerate(sorted(items)):
            out.setdefault(index, []).append((key, number))
    # 隔列的线两条竖线按起点、终点那头排：原来按通道第一次出现的先后排，往左隔列回去的线会先横穿到终点那头的通道，
    # 从中间那列的框上穿过去
    return {index: sorted(used, key=lambda one: order[index].index(one[0])) for index, used in out.items()}


def rooms(cols, edges, label_w: list[float]):
    """通道要留多宽：(最左边一列左边, [每两列中间], 最右边一列右边)。竖线一条一条错开，最外面那条旁边
    还要放得下最宽的标签。没有线的地方左右不留、两列中间留 COL_GAP。"""
    kind = kinds(cols, edges)
    lanes = channels(cols, edges, kind, ends(cols, edges, kind))
    count: dict[tuple, int] = {}
    widest: dict[tuple, float] = {}
    for index, used in lanes.items():
        for key, _ in used:
            count[key] = count.get(key, 0) + 1
            widest[key] = max(widest.get(key, 0.0), label_w[index])

    def span(*keys) -> float:
        n = sum(count.get(key, 0) for key in keys)
        return LANE_START + LANE * (n - 1) if n else 0.0

    def label(*keys) -> float:
        return max([widest.get(key, 0.0) for key in keys] + [0.0])

    last = len(cols) - 1
    left = span(("left", 0)) + max(LANE_START, LABEL_GAP + label(("left", 0))) if count.get(("left", 0)) else 0.0
    right = span(("right", last)) + max(LANE_START, LABEL_GAP + label(("right", last))) if count.get(("right", last)) else 0.0
    gaps = []
    for g in range(last):
        near, far = span(("right", g), ("gap", g)), span(("left", g + 1))
        keys = (("right", g), ("gap", g), ("left", g + 1))
        gaps.append(max(COL_GAP, near + far + (LABEL_GAP + label(*keys) + LANE_START if near or far else 0.0)))
    return left, gaps, right


# 空隙里的一根横线：(空隙, 左, 右, 起点, 终点, 键, 从上面下来的竖线的 x, 往下进框的竖线的 x, 虚线)。
# 空隙是 (列, g)：g 在那一列第 g 行上面，最后一个在最后一行下面；("top",) 是所有列上面绕过去的那一截。

def shared(a: tuple, b: tuple) -> bool:
    """线型一样、又是同一个终点从同一个口进（汇合），或者同一个起点从同一处下来（分叉）：可以共用一截。
    同一个框从不同的边出去的几根线不共用（分不清哪根是「是」哪根是「否」）；实线虚线不共用（虚线被盖住）。"""
    if a[8] != b[8]:
        return False
    # 汇到同一个终点也得是从同一个口进框（横线完了都拐进那个口）才共用：口不一样（一条边上并排几个口），
    # 或者有一根是往通道去、从别的边进的，叠着走一截再分开，看着像连在一起
    ports = [into(a), into(b)]
    return (a[3] is not None and a[3] == b[3] and a[6] is not None and b[6] is not None
            and abs(a[6] - b[6]) < 0.5) or (a[4] == b[4] and None not in ports and abs(ports[0] - ports[1]) < 0.5)


def into(item: tuple):
    """这根横线拐进终点框的那根竖线的 x（往下进框的，或从下方往上进框的），不直接进框的是 None。"""
    return item[7] if item[7] is not None else (item[6] if item[3] is None else None)


def overlap(a: tuple, b: tuple) -> bool:
    """同一个空隙里两根横线放在同一条轨道上会不会叠：区间有一截重合，又不能共用。"""
    if a[1] >= b[2] - 0.5 or b[1] >= a[2] - 0.5:
        return False
    return not shared(a, b)


def above(a: tuple, b: tuple) -> bool:
    """a 的轨道得在 b 上面：a 从上面下来的竖线和 b 往下进框的竖线落在同一个 x 上（上下两个框对齐了），
    不然 a 往下走到自己的轨道、b 从自己的轨道往下进框，两根竖线会叠一截；
    同一个框同一条边上并排的几个口：横线不横穿别人进出框的那根竖线（口靠外的那根离框近，套着走）。"""
    if a[0] != b[0] or shared(a, b):
        return False
    if a[6] is not None and b[7] is not None and abs(a[6] - b[7]) < 0.5:
        return True
    if a[4] == b[4] or (a[3] is not None and a[3] == b[3]):
        return ((a[6] is not None and b[1] + 0.5 < a[6] < b[2] - 0.5)
                or (b[7] is not None and a[1] + 0.5 < b[7] < a[2] - 0.5))
    return False


def assign(cols, edges, by_id, kind, sides):
    """每根线从起点框的哪一边出、从终点框的哪一边进：(出 {线号: 边}, 进 {线号: 边},
    直接拐一个直角进终点底边的线, 从终点下方空隙过来的线)。

    一个框每一边只出一根线：往下一行的线挑一根当主线从底下出（实线、正对着的优先），别的往下一行的线
    从朝着目标的那一边出，那边占了换另一边，都占了才挤到底下；往通道去的线进框时通道那一边能直接进就直接进，
    不然往回走的从底下进、往下走的从顶上进；出框占通道那一边（框在那一边最靠外，或者底下已经有主线了），否则从底下出。
    """
    where = locate(cols)
    used: set[tuple[str, str]] = set()
    exits: dict[int, str] = {}
    entries: dict[int, str] = {}
    mains: set[int] = set()
    for src in dict.fromkeys(edge.src for edge in edges):
        downs = [i for i, edge in enumerate(edges) if edge.src == src and kind[i] == "down"]
        if downs:
            a = by_id[src]
            main = min(downs, key=lambda i: (edges[i].dashed, abs(by_id[edges[i].dst].cx - a.cx), i))
            exits[main] = "bottom"
            mains.add(main)
            used.add((src, "bottom"))
    for index, (edge, how) in enumerate(zip(edges, kind)):
        if how == "side":
            exits[index] = "right"
            used |= {(edge.src, "right"), (edge.dst, "left")}
    for index, (edge, how) in enumerate(zip(edges, kind)):
        if how != "down" or index in exits:
            continue
        a, b = by_id[edge.src], by_id[edge.dst]
        order = ("right", "left") if b.cx >= a.cx else ("left", "right")
        # 从左边出还要往左拐一截，贴着画布左边的框没这个地方
        free = [side for side in order if (edge.src, side) not in used and (side == "right" or a.left >= STUB)]
        exits[index] = free[0] if free else "bottom"
        used.add((edge.src, exits[index]))
    # 实线（主流程）先挑、虚线（退回）后挑，跨的行少的先挑
    span = {index: (edges[index].dashed, kind[index] != "cross", abs(where[edges[index].src][1] - where[edges[index].dst][1]))
            for index in sides}
    order = sorted(sides, key=lambda one: span[one] + (one,))
    lifts: set[int] = set()
    for index in order:
        # 往回走的线（终点在上方）：终点在起点侧面外头、中间没框挡着，就从起点侧面横出去、往上直接进终点底边，
        # 一个直角（原来绕到通道里、从终点侧面或顶上进，「总经理审批 → 退回」绕了一大圈）
        a, b = by_id[edges[index].src], by_id[edges[index].dst]
        (c, ra, _), (cb, rb, _) = where[a.id], where[b.id]
        side = "right" if b.cx > a.cx else "left"
        sign = 1.0 if side == "right" else -1.0
        rim = a.right if side == "right" else a.left
        # 底边以后可能再并排进一两根线（见 ports），进框的竖线会挪到底边 1/4～3/4 之间：这一截都得在起点侧面外头、
        # 没框挡着（终点正在起点头顶上时横出去就是往框里拐，原来乘积等于 0 没拦住）
        band = (b.left + b.w / 4, b.right - b.w / 4)
        lo, hi = min(rim, *band), max(rim, *band)
        if (kind[index] != "around" or rb >= ra or min((x - rim) * sign for x in band) < STUB
                or (a.id, side) in used or (b.id, "bottom") in used):
            continue
        if any(node is not a and node.left < hi + 6.0 and node.right > lo - 6.0 for node in cols[c][ra]):
            continue
        if any(node.left - 6.0 < band[1] and node.right + 6.0 > band[0] for r in range(rb + 1, ra) for node in cols[c][r]):
            continue
        lifts.add(index)
        exits[index], entries[index] = side, "bottom"
        used |= {(a.id, side), (b.id, "bottom")}
    # 每根线先挑进框，再挑出框：进不了侧面只能绕，出框挑不到侧面还能从底下出。
    # 往回走的线进框只从侧面、底下进（从下方空隙过来），不绕到顶上；接到下一列的线进那一列第一个框的顶上
    tops = {edge.dst for edge, how in zip(edges, kind) if how == "down"}
    below: set[int] = set()
    for index in order:
        if index in lifts:
            continue
        (ca, ra, _), (cb, rb, _) = where[edges[index].src], where[edges[index].dst]
        back = (ca == cb and rb < ra) or cb < ca
        onward = kind[index] == "cross" and cb > ca
        dst, side = edges[index].dst, sides[index][1]
        far = "left" if side == "right" else "right"
        if onward and rb == 0 and dst not in tops:
            entries[index] = "top"
        elif outermost(cols, where, dst, side) and (dst, side) not in used:
            entries[index] = side
        elif back and (dst, "bottom") not in used:
            entries[index] = "bottom"
        elif (dst in tops or back) and (dst, far) not in used and (far == "right" or by_id[dst].left >= STUB):
            # 顶上已经有线进来了，再从顶上进会叠一截（虚线被实线盖住）：绕到另一边进
            entries[index] = far
        else:
            # 往回走的线侧面、底边都占了，也还是从底边进：底边上并排开几个口、按来向错开（见 ports），不绕到顶上
            entries[index] = "bottom" if back else "top"
        if entries[index] == "top":
            tops.add(dst)
        elif back and entries[index] != side:
            below.add(index)
        used.add((dst, entries[index]))
        src, side = edges[index].src, sides[index][0]
        other = "left" if side == "right" else "right"
        # 通道那一边占了、底下也有主线了，就从另一边出（拐下去再横过去），别跟主线叠一截；
        # 一列的最后一个框接到下一列，从底下出（往下走、再从下一列顶上进，像蛇一样接着读）
        last = onward and ra == len(cols[ca]) - 1
        choices = ["bottom"] * last + ([side] if outermost(cols, where, src, side) else []) + ["bottom", side, other]
        exits[index] = next((one for one in choices if (src, one) not in used), "bottom")
        used.add((src, exits[index]))
    return exits, entries, lifts, below, mains


def ports(by_id, edges, kind, exits, entries, mains, approach) -> dict:
    """几根线头挤在一个框的同一条横边（顶边、底边）上时各占一个口：{(线号, "out" / "in"): 口的 x}。
    一条边上只有一处线头就在正中（跟原来一样）。主线（往下一行的那根）、从上面汇过来的往下的线还在正中，
    别的按从哪边来（approach 给出横着从哪个 x 过来）分到左右两半、各自等分；没有正中那根就整条边等分。
    来处越靠外的口越靠外，套着走不交叉（配合 above：口靠外的那根横线离框近）。
    原来一条边只有正中一个口，侧面、底边都占了的往回线只能绕到顶上进。"""
    groups: dict[tuple, dict] = {}
    for index, edge in enumerate(edges):
        side_in = "left" if kind[index] == "side" else entries.get(index, "top")
        for nid, side, role in ((edge.src, exits[index], "out"), (edge.dst, side_in, "in")):
            if side in ("top", "bottom"):
                # 往下一行的线汇到同一个框顶上（线型一样）共用一个口，别的线头各占一个
                key = ("down", edge.dashed) if role == "in" and kind[index] == "down" else (index, role)
                groups.setdefault((nid, side), {}).setdefault(key, []).append((index, role))
    out = {}
    for (nid, side), found in groups.items():
        node = by_id[nid]
        middle = next((key for key in (("down", False), ("down", True)) if key in found), None)
        middle = middle or next((key for key in found if key[1] == "out" and key[0] in mains), None)
        rest = sorted((key for key in found if key != middle), key=lambda key: approach(*found[key][0]))
        if len(found) == 1:
            places = {key: node.cx for key in found}
        elif middle is None:
            places = {key: node.left + node.w * (k + 1) / (len(rest) + 1) for k, key in enumerate(rest)}
        else:
            left = [key for key in rest if approach(*found[key][0]) < node.cx]
            right = rest[len(left):]
            places = {middle: node.cx}
            places.update({key: node.left + node.w / 2 * (k + 1) / (len(left) + 1) for k, key in enumerate(left)})
            places.update({key: node.cx + node.w / 2 * (k + 1) / (len(right) + 1) for k, key in enumerate(right)})
        for key, x in places.items():
            for end in found[key]:
                out[end] = x
    return out


def edge_y(node, x: float, side: str) -> float:
    """框顶边、底边上横坐标 x 那一点的 y：菱形是斜边上的点，别的框就是上下边。"""
    if node.shape != "diamond":
        return node.top if side == "top" else node.bottom
    inset = node.h / 2 * min(1.0, abs(x - node.cx) / (node.w / 2))
    return node.top + inset if side == "top" else node.bottom - inset


def route(cols, edges, by_id, bounds, v_gap: float, label_font: float):
    """定每行的 y（行间空隙按轨道数变高），再给每根线定走法。bounds 是每列框区的 (左, 右)。

    返回 (总高, [(折线的点们, (起点 id, 起点那一边, 终点 id, 终点那一边), 标签放哪的提示)])。
    边是 top / left / bottom / right；提示是 [(right / left / near, x, y)]：贴着竖线放右边、左边，或放在点附近。
    """
    kind = kinds(cols, edges)
    where = locate(cols)
    sides = ends(cols, edges, kind)
    exits, entries, lifts, below, mains = assign(cols, edges, by_id, kind, sides)
    lanes = channels(cols, edges, kind, sides, lifts)
    inner = {c: sum(1 for used in lanes.values() for key, _ in used if key == ("right", c)) for c in range(len(cols))}

    def lane_x(key, number) -> float:
        place, c = key
        if place == "left":
            return bounds[c][0] - LANE_START - LANE * number
        # 两列中间的通道排在左边那列自己的右侧通道外面
        return bounds[c][1] + LANE_START + LANE * (number + (inner[c] if place == "gap" else 0))

    xs = {index: [lane_x(key, number) for key, number in used] for index, used in lanes.items()}
    outer = {}
    for index, used in lanes.items():
        for (key, _), x in zip(used, xs[index]):
            outer[key] = (min if key[0] == "left" else max)(outer.get(key, x), x)

    def approach(index: int, role: str) -> float:
        """这个线头横着从哪个 x 过来：通道里的竖线、往下一行的另一头、直接拐进底边的那根从起点哪一侧出来。"""
        edge = edges[index]
        if index in lifts:
            a = by_id[edge.src]
            return a.right if exits[index] == "right" else a.left
        if index in xs:
            return xs[index][0 if role == "out" else -1]
        return by_id[edge.dst if role == "out" else edge.src].cx

    port = ports(by_id, edges, kind, exits, entries, mains, approach)

    def into_x(index: int) -> float:
        """进终点框顶边、底边的那根竖线的 x（一条边上几根线并排进时各占一个口）。"""
        return port.get((index, "in"), by_id[edges[index].dst].cx)

    def exit_x(index: int) -> float:
        """出框以后往下走的那根竖线在哪：从底下出就是它在底边上的口；从侧面出先拐出 STUB 那么远（菱形从尖上直接往下，
        下半截是斜边、碰不着），目标就在那一侧、中间又没别的框挡着时直接横着拐到目标正上方，一个直角就进框。"""
        a, b = by_id[edges[index].src], by_id[edges[index].dst]
        if exits[index] == "bottom":
            return port.get((index, "out"), a.cx)
        sign = 1.0 if exits[index] == "right" else -1.0
        rim = a.right if sign > 0 else a.left
        c, r, _ = where[a.id]
        bx = into_x(index)
        if kind[index] == "down" and (bx - rim) * sign >= STUB:
            lo, hi = sorted((rim, bx))
            if not any(node is not a and node.left < hi + 6.0 and node.right > lo - 6.0 for node in cols[c][r]):
                return bx
        return rim + sign * (0.0 if a.shape == "diamond" else STUB)

    def direct(index: int) -> bool:
        """从通道那一边出、框在那一边最靠外：横着一根就到通道。"""
        side = exits[index]
        return side == sides[index][0] and outermost(cols, where, edges[index].src, side)

    def entry_x(index: int) -> float:
        """不从通道那一边直接进的线，沿上方（往回走的是下方）空隙走到哪拐向框：从顶上、底下进是它在那条边上的口，
        绕到另一边进是那一边外面一点。"""
        b, side = by_id[edges[index].dst], entries[index]
        if side in ("top", "bottom"):
            return into_x(index)
        return b.left - STUB * (b.shape != "diamond") if side == "left" else b.right + STUB * (b.shape != "diamond")

    # 先排出框的、再排往下的、最后排进框的：出框的在上、进框的在下，竖线少穿横线
    items = []
    for index, (edge, how) in enumerate(zip(edges, kind)):
        a, b = by_id[edge.src], by_id[edge.dst]
        (ca, ra, _), (cb, rb, _) = where[a.id], where[b.id]
        if index in lifts:
            continue
        if how in ("around", "cross"):
            if not direct(index):
                x0, lx = exit_x(index), xs[index][0]
                items.append((0, index, ((ca, ra + 1), min(x0, lx), max(x0, lx), a.id, b.id, ("exit", index), x0,
                                         None, edge.dashed)))
            if entries[index] != sides[index][1]:
                # 从下方空隙往上进框的那截竖线在轨道上面，跟「从上面下来的竖线」一样排先后
                lx, ex = xs[index][-1], entry_x(index)
                up = index in below
                items.append((2, index, ((cb, rb + up), min(lx, ex), max(lx, ex), None, b.id, ("entry", index),
                                         ex if up else None, None if up else ex, edge.dashed)))
            if len(xs[index]) > 1:
                lo, hi = sorted(xs[index])
                items.append((3, index, (("top",), lo, hi, a.id, b.id, ("top", index), None, None, edge.dashed)))
        elif how == "down" and abs(exit_x(index) - into_x(index)) >= 0.5:
            x0, bx = exit_x(index), into_x(index)
            items.append((1, index, ((cb, rb), min(x0, bx), max(x0, bx), a.id, b.id, ("down", index), x0, bx,
                                     edge.dashed)))
    tracks: dict[tuple, list[list[tuple]]] = {}
    slot: dict[tuple, tuple] = {}
    pending = [item for _, _, item in sorted(items, key=lambda one: one[:2])]
    while pending:
        # 先排没有「得在谁下面」等着的；两列交叉、互相等的，按原来的先后（那一截叠线躲不开）
        item = next((one for one in pending if not any(above(other, one) for other in pending)), pending[0])
        pending.remove(item)
        gap = tracks.setdefault(item[0], [])
        low = max([n + 1 for n, track in enumerate(gap) for other in track if above(other, item)], default=0)
        number = next((n for n in range(low, len(gap)) if not any(overlap(item, other) for other in gap[n])), len(gap))
        if number == len(gap):
            gap.append([])
        gap[number].append(item)
        slot[item[5]] = (item[0], number)

    # 空隙里有横线、又有一根带标签的直竖线：标签放在横线下面，空隙多留一个标签高
    labeled = {(where[edge.dst][0], where[edge.dst][1]) for index, (edge, how) in enumerate(zip(edges, kind))
               if how == "down" and edge.label and abs(exit_x(index) - into_x(index)) < 0.5}

    def gap_h(c: int, g: int) -> float:
        """行间空隙：头一条轨道在正中（跟只有一根横线时一样），多出来的轨道往下排、空隙跟着长；
        每列最上面、最下面补的那截只放轨道。"""
        count = len(tracks.get((c, g), []))
        if 0 < g < len(cols[c]):
            return v_gap + TRACK * max(0, count - 1) + (label_font * 1.45 + 4.0 if count and (c, g) in labeled else 0.0)
        return TRACK * (count + 1) if count else 0.0

    # 隔列绕过去的线在所有列上面走，先把那一截让出来
    band = TRACK * (len(tracks.get(("top",), [])) + 1) if tracks.get(("top",)) else 0.0
    # 各列第一个框顶齐：最上面补的那截按最高的一列算
    first_gap = max(gap_h(c, 0) for c in range(len(cols)))
    tops: dict[tuple, float] = {}
    height = 0.0
    for c, rows in enumerate(cols):
        y = band
        for r, row in enumerate(rows):
            tops[(c, r)] = y
            y += gap_h(c, r) if r else first_gap
            row_h = max(node.h for node in row)
            for node in row:
                node.y = y + (row_h - node.h) / 2
            y += row_h
        tops[(c, len(rows))] = y
        height = max(height, y + gap_h(c, len(rows)))

    def track_y(key) -> float:
        gap, number = slot[key]
        if gap == ("top",):
            return TRACK * (number + 1)
        c, g = gap
        first = v_gap / 2 if 0 < g < len(cols[c]) else TRACK
        return tops[(c, g)] + first + TRACK * number

    out = []
    for index, (edge, how) in enumerate(zip(edges, kind)):
        a, b = by_id[edge.src], by_id[edge.dst]
        if how == "side":
            points = [(a.right, a.cy), (b.left, b.cy)]
            hints = [("near", (a.right + b.left) / 2, a.cy - label_font * 1.8)]
            out.append((points, (a.id, "right", b.id, "left"), hints))
            continue
        bx = into_x(index)
        if index in lifts:
            side = exits[index]
            rim = a.right if side == "right" else a.left
            points = [(rim, a.cy), (bx, a.cy), (bx, edge_y(b, bx, "bottom"))]
            beside = "left" if side == "left" else "right"
            hints = [(beside, rim, a.cy - label_font)] + [(beside, bx, b.bottom + (a.cy - b.bottom) * part)
                                                          for part in (0.5, 0.3, 0.7)]
            out.append((points, (a.id, side, b.id, "bottom"), hints))
            continue
        side, x0 = exits[index], exit_x(index)
        outward = "left" if side == "left" else "right"
        if side == "bottom":
            head, hints = [(x0, edge_y(a, x0, "bottom"))], []
        else:
            rim = a.right if side == "right" else a.left
            head = [(rim, a.cy), (x0, a.cy)]
            # 侧面出的线，标签先放在出口那截的上方、紧挨着框：「是」「否」各自跟着自己的线
            hints = [(outward, rim, a.cy - label_font)]
        if how == "down" and abs(x0 - bx) < 0.5:
            top = head[-1][1]
            along = [top + (b.top - top) * part for part in (0.5, 0.3, 0.7)]
            points = head + [(bx, edge_y(b, bx, "top"))]
            hints += [(one, bx, at) for at in along for one in (outward, "left" if outward == "right" else "right")]
        elif how == "down":
            t = track_y(("down", index))
            points = head + [(x0, t), (bx, t), (bx, edge_y(b, bx, "top"))]
            if side != "bottom":
                hints.append((outward, x0, (a.cy + t) / 2))
            # 横线两头拐角的外侧（横线没伸过去的那边）正好空着，行距收紧了也放得下
            ahead, back = ("right", "left") if bx > x0 else ("left", "right")
            hints += [(ahead, bx, t), (back, x0, t)]
            # 再放横线中间的上方，再试靠终点那头、靠起点那头，再试贴着进框那截竖线
            hints += [("near", x0 + (bx - x0) * part, t - label_font * 1.9) for part in (0.5, 0.75, 0.25)]
            hints += [("right", bx, (t + b.top) / 2), ("left", bx, (t + b.top) / 2)]
        else:
            first, last = xs[index][0], xs[index][-1]
            if direct(index):
                y1, start = a.cy, [head[0]]
            else:
                y1 = track_y(("exit", index))
                start = head + [(x0, y1)]
                toward = "left" if first > x0 else "right"
                hints += [(outward, x0, ((a.cy if side != "bottom" else a.bottom) + y1) / 2), (toward, x0, y1)]
            rim = b.right if entries[index] == "right" else b.left
            if entries[index] == sides[index][1]:
                y2 = b.cy
                finish = [(last, b.cy), (rim, b.cy)]
            else:
                y2, ex = track_y(("entry", index)), entry_x(index)
                into = ([(ex, edge_y(b, ex, entries[index]))] if entries[index] in ("top", "bottom")
                        else [(ex, b.cy), (rim, b.cy)])
                finish = [(last, y2), (ex, y2)] + into
            via = [(first, y1)]
            if first != last:
                y_top = track_y(("top", index))
                via += [(first, y_top), (last, y_top)]
            points = start + via + finish
            # 再贴着自己那条竖线放外侧（那里留了地方），中间被挡着就沿线上下挪；都不行放里侧，再不行放到最外面那条外侧
            key = lanes[index][0][0]
            away, near = ("left", "right") if key[0] == "left" else ("right", "left")
            low = y_top if first != last else y2
            along = [y1 + (low - y1) * part for part in (0.5, 0.25, 0.75)]
            hints += [(away, first, at) for at in along] + [(near, first, along[0]), (away, outer[key], along[0])]
        points = [one for k, one in enumerate(points) if k == 0 or abs(one[0] - points[k - 1][0]) + abs(one[1] - points[k - 1][1]) > 0.01]
        out.append((points, (a.id, side, b.id, entries.get(index, "top")), hints))
    return height, out
