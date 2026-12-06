"""「画流程图」技能脚本的用例；用随包 Python 运行本文件。"""

import importlib.util
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "app" / "skills-recommended" / "sidemate-diagram" / "scripts" / "draw_diagram.py"

FLOW = {
    "type": "flow",
    "title": "报销审批流程",
    "nodes": [
        {"id": "n1", "text": "员工提出申请"},
        {"id": "n2", "text": "直属主管审核"},
        {"id": "n3", "text": "金额超过 5000 元？", "shape": "diamond"},
        {"id": "n4", "text": "财务总监加签"},
        {"id": "n5", "text": "出纳打款"},
    ],
    "edges": [
        {"from": "n1", "to": "n2", "label": "提交"},
        {"from": "n2", "to": "n3", "label": "通过"},
        {"from": "n3", "to": "n4", "label": "是"},
        {"from": "n4", "to": "n5", "label": "通过"},
        {"from": "n3", "to": "n2", "label": "驳回", "style": "dashed"},
    ],
    "output": {"format": "pptx", "file": "flow.pptx"},
}

ORG = {
    "type": "org",
    "title": "项目分工",
    "nodes": [
        {"id": "root", "text": "项目负责人"},
        {"id": "a", "text": "内容组（文案 2 人、设计 1 人）", "parent": "root"},
        {"id": "b", "text": "技术组（后端 2 人、前端 1 人）", "parent": "root"},
        {"id": "c", "text": "文案组", "parent": "a"},
        {"id": "d", "text": "设计组", "parent": "a"},
    ],
    "output": {"format": "docx", "file": "org.docx"},
}

TIMELINE = {
    "type": "timeline",
    "title": "项目时间线",
    "nodes": [
        {"id": "t1", "text": "立项"},
        {"id": "t2", "text": "需求评审"},
        {"id": "t3", "text": "开发"},
        {"id": "t4", "text": "上线"},
    ],
    "output": {"format": "pptx", "file": "timeline.pptx"},
}

EMU = 12700  # 1 pt

# 16 个节点的组织图：挤在一页里，字不能缩到看不清
def _big_org():
    nodes = [{"id": "root", "text": "项目负责人"}]
    for group in ("内容组", "技术组", "设计组", "市场组"):
        nodes.append({"id": group, "text": group, "parent": "root"})
        for k in range(1, 4):
            nodes.append({"id": f"{group}{k}", "text": f"{group} {k} 号", "parent": group})
    return {"type": "org", "title": "项目分工", "nodes": nodes,
            "output": {"format": "pptx", "file": "big.pptx"}}


BIG_ORG = _big_org()

# 长字的时间线：Word 里字不能掉出框
LONG_TIMELINE = {
    "type": "timeline",
    "title": "项目时间线",
    "nodes": [
        {"id": "t1", "text": "立项评审"},
        {"id": "t2", "text": "需求确认与方案评审"},
        {"id": "t3", "text": "开发与联调"},
        {"id": "t4", "text": "上线发布"},
    ],
    "output": {"format": "docx", "file": "long_timeline.docx"},
}

# 三个顶层节点、各带 4 个下级的组织图：每棵树一块，块要摆在页里、互不压着
def _multi_root_org(depts=("市场部", "技术部", "财务部")):
    nodes = []
    for dept in depts:
        nodes.append({"id": dept, "text": dept})
        for k in "一二三四":
            nodes.append({"id": f"{dept}{k}", "text": f"{dept}{k}组", "parent": dept})
    return {"type": "org", "title": "部门分工", "nodes": nodes,
            "output": {"format": "pptx", "file": "multi_root.pptx"}}


MULTI_ROOT_ORG = _multi_root_org()
# 六个部门：Word 里一页放不下，要拆成两页
MANY_ROOT_ORG = _multi_root_org(("市场部", "技术部", "财务部", "人事部", "行政部", "法务部"))


def _chain_flow(texts, title=""):
    nodes = [{"id": f"s{k}", "text": text} for k, text in enumerate(texts, 1)]
    edges = [{"from": f"s{k}", "to": f"s{k + 1}"} for k in range(1, len(texts))]
    return {"type": "flow", "title": title, "nodes": nodes, "edges": edges,
            "output": {"format": "pptx", "file": "chain.pptx"}}


# 8 步直线流程、不写标题：不该替没有的标题让位，最后一个框不许掉出页底
UNTITLED_FLOW = _chain_flow([f"第 {k} 步" for k in range(1, 9)])
# 有标题的 7 步流程（两步字长、折两行）：第一页要扣掉标题那截高度再排
TITLED_FLOW = _chain_flow(["提交申请", "部门经理审核并签署初步意见后转交财务部门复核", "财务复核",
                           "分管领导审批并确认预算科目与报销额度是否相符", "出纳付款", "凭证归档",
                           "流程结束"], title="报销流程")

# 「否」从判断框直接跳到两层下面的归档：这根线不许从中间两个审批框上穿过去
SKIP_FLOW = {
    "type": "flow",
    "title": "用印流程",
    "nodes": [
        {"id": "s", "text": "提交用印申请"},
        {"id": "q", "text": "需要审批？", "shape": "diamond"},
        {"id": "d", "text": "部门审批"},
        {"id": "g", "text": "总经理审批"},
        {"id": "f", "text": "归档"},
    ],
    "edges": [
        {"from": "s", "to": "q", "label": "提交"},
        {"from": "q", "to": "d", "label": "是"},
        {"from": "d", "to": "g"},
        {"from": "g", "to": "f"},
        {"from": "q", "to": "f", "label": "否"},
    ],
    "output": {"format": "pptx", "file": "skip.pptx"},
}

# 在上面基础上再加一根「驳回」回到开头：往回的线和跨层的线各走各的竖线，不叠在一起
BACK_SKIP_FLOW = dict(SKIP_FLOW, edges=SKIP_FLOW["edges"] + [
    {"from": "g", "to": "s", "label": "驳回", "style": "dashed"}])


def _flow(nodes, edges, title=""):
    return {"type": "flow", "title": title, "nodes": [{"id": k, "text": t} for k, t in nodes],
            "edges": [dict(zip(("from", "to", "label", "style"), e)) for e in edges],
            "output": {"format": "pptx", "file": "flow.pptx"}}


# 「补齐材料」右边还有「受理登记」：从它出去、回到它的绕行线都不许横穿右边这个框
SIBLING_FLOW = _flow(
    [("s", "提交申请"), ("q", "材料齐全？"), ("a", "补齐材料"), ("b", "受理登记"), ("c", "部门审核"), ("e", "办结")],
    [("s", "q", "提交"), ("q", "a", "否"), ("q", "b", "是"), ("b", "c"), ("c", "e"),
     ("a", "q", "重新提交", "dashed"), ("c", "a", "退回", "dashed")], title="受理流程")
SIBLING_FLOW["nodes"][1]["shape"] = "diamond"
# 一层 6 个长框放不下、折成两行：往下一层的线不许穿过下面那行的框
SPLIT_FLOW = _flow([("s", "启动")] + [(f"t{k}", f"第{k}组：整理材料") for k in range(1, 7)] + [("e", "汇总")],
                   [("s", f"t{k}") for k in range(1, 7)] + [(f"t{k}", "e") for k in range(1, 7)], title="分组整理")
# 带回路的流程：节点在 JSON 里怎么排，分层都一样
LOOP_FLOW = _flow([("a", "提交"), ("b", "初审"), ("c", "复核"), ("d", "批准"), ("e", "归档")],
                  [("a", "b"), ("b", "c"), ("c", "b", "退回", "dashed"), ("c", "d"), ("d", "e")])
# 上一轮真模型写的报销流程（diagram2 场景 1）：判断框「是」往下一行、「否」跨一层，旁边还有退回框
S1_FLOW = _flow([("n1", "提交报销单及票据"), ("n2", "部门负责人审核"), ("n3", "财务初审（票据、预算）"),
                 ("n4", "是否超授权额度？"), ("n5", "分管领导审批"), ("n6", "财务复核并付款"), ("n7", "归档"),
                 ("n8", "退回申请人补正")],
                [("n1", "n2", "提交"), ("n2", "n3", "通过"), ("n3", "n4", "通过"), ("n4", "n5", "是"),
                 ("n5", "n6", "审批通过"), ("n4", "n6", "否"), ("n6", "n7", "付款完成"),
                 ("n3", "n8", "不通过", "dashed"), ("n8", "n1", "补正后重提", "dashed")], title="审批路径与关键节点")
S1_FLOW["nodes"][3]["shape"] = "diamond"
# 场景 3：两个判断框，字一行放不下
DECISION_FLOW = _flow([("n1", "员工提交报销单"), ("n2", "部门经理审批通过？"), ("n3", "金额超过 5000 元？"),
                       ("n4", "总经理审批"), ("n5", "财务打款"), ("n6", "报销完成"), ("n7", "退回：员工修改单据")],
                      [("n1", "n2"), ("n2", "n3", "通过"), ("n3", "n4", "是"), ("n4", "n5", "通过"), ("n3", "n5", "否"),
                       ("n5", "n6"), ("n2", "n7", "退回", "dashed"), ("n7", "n1", "重新提交", "dashed")], title="报销审批流程")
for _node in DECISION_FLOW["nodes"][1:3]:
    _node["shape"] = "diamond"
# 上一轮真模型场景 B 的第一版：三条退回（两条汇到「退回重交」、一条回到开头）加一条跨层的「否」。
# 原来全挤在右侧一条通道里、几根线叠着，模型嫌乱，把一条退回从图里删了
RETURN_FLOW = _flow([("n1", "提交报销单"), ("n2", "部门经理审核"), ("n3", "金额是否超过 5000 元？"), ("n4", "总经理审批"),
                     ("n5", "财务打款"), ("n6", "退回重交"), ("n7", "流程结束")],
                    [("n1", "n2", "提交"), ("n2", "n3", "通过"), ("n2", "n6", "退回", "dashed"), ("n3", "n4", "是"),
                     ("n3", "n5", "否"), ("n4", "n5", "通过"), ("n4", "n6", "退回", "dashed"),
                     ("n6", "n1", "修改后重交", "dashed"), ("n5", "n7", "完成")], title="报销流程")
RETURN_FLOW["nodes"][2]["shape"] = "diamond"
# 场景 B 第三版：总经理审批后再判断「审批是否通过？」，两条退回汇到「退回重交」再回到开头
B3_FLOW = _flow([("n1", "提交报销单"), ("n2", "部门经理审核"), ("n3", "金额是否超过 5000 元？"), ("n4", "总经理审批"),
                 ("n5", "审批是否通过？"), ("n6", "财务打款"), ("n7", "退回重交"), ("n8", "流程结束")],
                [("n1", "n2", "提交"), ("n2", "n3", "通过"), ("n2", "n7", "退回", "dashed"), ("n3", "n4", "是"),
                 ("n3", "n6", "否"), ("n4", "n5"), ("n5", "n6", "是"), ("n5", "n7", "否", "dashed"),
                 ("n7", "n1", "修改后重交", "dashed"), ("n6", "n8", "完成")], title="报销流程")
for _node in (B3_FLOW["nodes"][2], B3_FLOW["nodes"][4]):
    _node["shape"] = "diamond"
# 第二轮真模型场景 B 自己写的图谱：「退回」和「重新提交」一去一回，原来两条虚线贴着并排走、看着像叠在一起
REAL_B_FLOW = _flow([("n1", "提交报销申请"), ("n2", "部门经理审核"), ("n3", "金额超 5000 元？"), ("n4", "总经理审批"),
                     ("n5", "财务打款"), ("n6", "报销完成"), ("n7", "退回修改后重交")],
                    [("n1", "n2", "提交"), ("n2", "n3", "通过"), ("n2", "n7", "退回", "dashed"), ("n3", "n4", "是"),
                     ("n3", "n5", "否"), ("n4", "n5", "通过"), ("n4", "n7", "退回", "dashed"), ("n5", "n6", "打款到账"),
                     ("n7", "n1", "重新提交", "dashed")], title="报销审批流程")
REAL_B_FLOW["nodes"][2]["shape"] = "diamond"
# 三道审批都把「否」退回开头：「提交申请」底边有主线出去、左边进了第一条退回、右边进了第二条，
# 第三条原来只能绕到顶上进；现在底边上并排开口，从底下进
CONTESTED_FLOW = _flow([("n1", "提交申请"), ("n2", "部门审核通过？"), ("n3", "财务审核通过？"), ("n4", "总经理审批通过？"),
                        ("n5", "归档")],
                       [("n1", "n2", "提交"), ("n2", "n3", "是"), ("n3", "n4", "是"), ("n4", "n5", "是"),
                        ("n2", "n1", "否", "dashed"), ("n3", "n1", "否", "dashed"), ("n4", "n1", "否", "dashed")],
                       title="三级审批流程")
for _node in CONTESTED_FLOW["nodes"][1:4]:
    _node["shape"] = "diamond"
# 随机造图找出来的两张：幻灯片上排成三列、「补充材料」隔一列退回「部门审核」（原来先横穿到终点那头的通道，
# 从中间那列的判断框上穿过去）；两条退回进「财务复核？」的左右两边，原来在下面空隙里叠着走一截
FAR_BACK_FLOW = _flow([("n0", "提交申请"), ("n1", "部门审核"), ("n2", "财务复核"), ("n3", "总经理审批？"), ("n4", "出纳付款"),
                       ("n5", "归档"), ("n6", "补充材料"), ("n7", "法务审查"), ("n8", "现场核查？")],
                      [(f"n{k}", f"n{k + 1}") for k in range(8)]
                      + [("n6", "n1", "退回", "dashed"), ("n7", "n6", "退回", "dashed"), ("n3", "n8", "跳过")])
TWO_SIDES_FLOW = _flow([("n0", "提交申请"), ("n1", "部门审核？"), ("n2", "财务复核？"), ("n3", "总经理审批"), ("n4", "出纳付款"),
                        ("n5", "归档"), ("n6", "补充材料"), ("n7", "法务审查")],
                       [(f"n{k}", f"n{k + 1}") for k in range(7)]
                       + [("n4", "n3", "退回", "dashed"), ("n7", "n2", "退回", "dashed"), ("n0", "n5", "跳过"),
                          ("n6", "n2", "退回", "dashed")])
for _spec in (FAR_BACK_FLOW, TWO_SIDES_FLOW):
    for _node in _spec["nodes"]:
        if _node["text"].endswith("？"):
            _node["shape"] = "diamond"
# 11 层、每框两行的流程，带三条退回：幻灯片上一列放不下（原来报「拆成两张图」）
LONG_FLOW = _flow([(f"s{k}", text) for k, text in enumerate((
    "提出需求\n业务部门填写需求单", "需求评审\n产品经理组织评审", "立项审批\n分管领导审批立项", "方案设计\n技术负责人出方案",
    "方案评审\n评审委员会审方案", "开发实现\n开发组按方案开发", "测试验收\n测试组完成测试", "试点上线\n选两家门店试运行",
    "问题整改\n汇总问题限期整改", "全面推广\n分三批全部上线", "项目结项\n归档并总结经验"), 1)],
                  [(f"s{k}", f"s{k + 1}") for k in range(1, 11)]
                  + [("s2", "s1", "退回", "dashed"), ("s5", "s4", "不通过", "dashed"), ("s7", "s6", "退回修改", "dashed")],
                  title="门店会员系统升级实施流程")


def dept_org(count):
    """总经理带几个部门、每个部门经理、专员、助理三个岗位（场景 2 的样子）。"""
    nodes = [{"id": "gm", "text": "总经理"}]
    for dept in ("市场部", "技术部", "财务部", "人事部", "行政部")[:count]:
        nodes.append({"id": dept, "text": dept, "parent": "gm"})
        nodes += [{"id": dept + job, "text": dept + job, "parent": dept} for job in ("经理", "专员", "助理")]
    return {"type": "org", "title": "公司组织架构图", "nodes": nodes, "output": {"format": "docx", "file": "org.docx"}}

OFF_EXT = r"<a:off x=\"(-?\d+)\" y=\"(-?\d+)\"/><a:ext cx=\"(\d+)\" cy=\"(\d+)\"/>"
ANCHOR = (r"<wp:positionH relativeFrom=\"page\"><wp:posOffset>(-?\d+)</wp:posOffset></wp:positionH>"
          r"<wp:positionV relativeFrom=\"page\"><wp:posOffset>(-?\d+)</wp:posOffset></wp:positionV>"
          r"<wp:extent cx=\"(\d+)\" cy=\"(\d+)\"/>")


def copy_text(key, **values):
    """脚本回的话在 app/copy 里：按同一份文案算出该报的那句。"""
    spec = importlib.util.spec_from_file_location("sidemate_copy", ROOT / "app" / "copy" / "copy.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.t(key, **values)


def overlaps(a, b):
    """两个 (x, y, 宽, 高) 有没有压着；线是宽或高为 0 的矩形，贴边不算。"""
    return a[0] < b[0] + b[2] and a[0] + a[2] > b[0] and a[1] < b[1] + b[3] and a[1] + a[3] > b[1]


def connector_points(body):
    """PPT 连接线照 DrawingML 的预设几何还原成折线的点（单位 pt）：直线、bentConnector2～5，
    先翻转、再绕中心转。跟脚本是两份写法，对得上才说明脚本写的折线 PowerPoint 里真是那么画的。"""
    xfrm = re.search(r"<a:xfrm([^>]*)>", body).group(1)
    x, y, w, h = (int(value) / EMU for value in re.search(OFF_EXT, body).groups())
    rot = re.search(r'rot="(-?\d+)"', xfrm)
    rot = math.radians(int(rot.group(1)) / 60000) if rot else 0.0
    flip_h, flip_v = 'flipH="1"' in xfrm, 'flipV="1"' in xfrm
    prst = re.search(r'prst="(\w+)"', body).group(1)
    adj = {name: int(value) / 100000 for name, value in re.findall(r'<a:gd name="(adj\d)" fmla="val (-?\d+)"/>', body)}
    a1, a2, a3 = (adj.get(f"adj{k}", 0.5) for k in (1, 2, 3))
    local = {"bentConnector2": [(0, 0), (w, 0), (w, h)],
             "bentConnector3": [(0, 0), (a1 * w, 0), (a1 * w, h), (w, h)],
             "bentConnector4": [(0, 0), (a1 * w, 0), (a1 * w, a2 * h), (w, a2 * h), (w, h)],
             "bentConnector5": [(0, 0), (a1 * w, 0), (a1 * w, a2 * h), (a3 * w, a2 * h), (a3 * w, h), (w, h)],
             }.get(prst, [(0, 0), (w, h)])
    out = []
    for px, py in local:
        px, py = (w - px if flip_h else px) - w / 2, (h - py if flip_v else py) - h / 2
        out.append((x + w / 2 + px * math.cos(rot) - py * math.sin(rot), y + h / 2 + px * math.sin(rot) + py * math.cos(rot)))
    return out


def segment_rects(points):
    """折线拆成一段一段的矩形 (x, y, 宽, 高)：横线高 0，竖线宽 0。"""
    return [(min(x1, x2), min(y1, y2), abs(x2 - x1), abs(y2 - y1)) for (x1, y1), (x2, y2) in zip(points, points[1:])]


def pptx_geometry(slide):
    """一页里的框 {id: (字, 矩形)}、标签 [(字, 矩形)]、连线 [[起点框 id, 终点框 id, [每段的矩形]]]，单位 pt。
    一条连线一个连接线形状。"""
    boxes, labels, edges = {}, [], []
    for match in re.finditer(r"<p:(sp|cxnSp)>.*?</p:\1>", slide, re.S):
        body = match.group(0)
        if match.group(1) == "sp":
            rect = tuple(int(value) / EMU for value in re.search(OFF_EXT, body).groups())
            text = "".join(re.findall(r"<a:t>([^<]*)</a:t>", body))
            if 'txBox="1"' in body:
                labels.append((text, rect))
            else:
                boxes[re.search(r"<p:cNvPr id=\"(\d+)\"", body).group(1)] = (text, rect)
            continue
        start = re.search(r"<a:stCxn id=\"(\d+)\"", body)
        end = re.search(r"<a:endCxn id=\"(\d+)\"", body)
        edges.append([start and start.group(1), end and end.group(1), segment_rects(connector_points(body))])
    return boxes, labels, edges


def connection_sites(body):
    """一个形状的连接点在页面上的位置（pt），照 ECMA-376 presetShapeDefinitions 另算一遍、不用脚本的数：
    矩形、圆角矩形、菱形是上、左、下、右边的正中；椭圆 8 个（上、左上、左、左下、下、右下、右、右上，
    斜着的四个在 45° 上）；自定义形状照它自己的 cxnLst 算（脚本只写 hc、t 这些和「*/ w 分子 分母」这种 guide）。"""
    x, y, w, h = (int(value) / EMU for value in re.search(OFF_EXT, body).groups())
    prst = re.search(r'<a:prstGeom prst="(\w+)"', body)
    if prst and prst.group(1) == "ellipse":
        dx, dy = w / 2 * math.cos(math.pi / 4), h / 2 * math.sin(math.pi / 4)
        il, ir, it, ib = w / 2 - dx, w / 2 + dx, h / 2 - dy, h / 2 + dy
        local = [(w / 2, 0), (il, it), (0, h / 2), (il, ib), (w / 2, h), (ir, ib), (w, h / 2), (ir, it)]
    elif prst:
        local = [(w / 2, 0), (0, h / 2), (w / 2, h), (w, h / 2)]
    else:
        named = {"l": 0.0, "t": 0.0, "r": w, "b": h, "hc": w / 2, "vc": h / 2}
        for name, var, num, den in re.findall(r'<a:gd name="(\w+)" fmla="\*/ ([wh]) (\d+) (\d+)"/>', body):
            named[name] = (w if var == "w" else h) * int(num) / int(den)
        local = [(named[px], named[py]) for px, py in re.findall(r'<a:pos x="(\w+)" y="(\w+)"/>', body)]
    return [(x + px, y + py) for px, py in local]


def shape_bodies(slide):
    """一页里每个形状（不含连接线）的 {id: XML}。"""
    return {re.search(r'<p:cNvPr id="(\d+)"', body).group(1): body for body in re.findall(r"<p:sp>.*?</p:sp>", slide, re.S)}


def collinear(a, b):
    """两段横线（或两段竖线）叠在同一条线上的那一截有多长，不叠就是 0。"""
    if a[2] < 0.01 and b[2] < 0.01 and abs(a[0] - b[0]) < 0.5:
        return min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    if a[3] < 0.01 and b[3] < 0.01 and abs(a[1] - b[1]) < 0.5:
        return min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    return 0.0


W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def docx_body(path):
    """Word 的 body 下面按顺序的子节点：[(标签, 锚定形状数, 内嵌图片数, 前面要不要分页, 节点本身)]。"""
    from lxml import etree

    document, _ = docx_xml(path)
    body = etree.fromstring(document.encode("utf-8")).find(f"{W_NS}body")
    out = []
    for child in body:
        xml = etree.tostring(child, encoding="unicode")
        breaks = "<w:pageBreakBefore/>" in xml or 'w:type="page"' in xml
        out.append((child.tag.replace(W_NS, ""), xml.count("<wp:anchor "), xml.count("<wp:inline"), breaks, child))
    return out


def run_script(spec, out_name, tmpdir, extra=None):
    """跑一次脚本，返回 (退出码, 标准输出 JSON)。"""
    spec = dict(spec)
    spec["output"] = dict(spec.get("output", {}))
    spec["output"]["file"] = out_name
    path = Path(tmpdir) / "spec.json"
    path.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
    cmd = [sys.executable, str(SCRIPT), str(path)]
    if extra:
        cmd.extend(extra)
    done = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=180, cwd=tmpdir)
    try:
        payload = json.loads(done.stdout.strip().splitlines()[-1]) if done.stdout.strip() else {}
    except (ValueError, IndexError):
        payload = {}
    return done.returncode, payload, done.stdout


def pptx_parts(path):
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        slide = zf.read("ppt/slides/slide1.xml").decode("utf-8")
        media = [name for name in names if name.startswith("ppt/media/")]
    return slide, media


def docx_xml(path):
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        document = zf.read("word/document.xml").decode("utf-8")
        media = [name for name in names if name.startswith("word/media/")]
    return document, media


def shape_boxes(slide_xml):
    """取出每个形状实际占的 (x, y, 宽, 高)，单位 pt；连接线按还原出来的折线算（转了 90° 的，xfrm 里是转之前的框）。"""
    boxes = []
    for match in re.finditer(r"<p:(sp|cxnSp)>.*?</p:\1>", slide_xml, re.S):
        if match.group(1) == "cxnSp":
            points = connector_points(match.group(0))
            xs, ys = [x for x, _ in points], [y for _, y in points]
            boxes.append((min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)))
        else:
            boxes.append(tuple(int(value) / EMU for value in re.search(OFF_EXT, match.group(0)).groups()))
    return boxes


def text_width(text, size):
    """字宽：全角一个字宽，半角 0.55 个。"""
    total = 0.0
    for ch in text:
        code = ord(ch)
        wide = (0x2E80 <= code <= 0xA4CF or 0xAC00 <= code <= 0xD7A3 or 0xF900 <= code <= 0xFAFF
                or 0xFF00 <= code <= 0xFF60 or 0xFFE0 <= code <= 0xFFE6)
        total += size if wide else size * 0.55
    return total


def pptx_presentation(path):
    with zipfile.ZipFile(path) as zf:
        return zf.read("ppt/presentation.xml").decode("utf-8")


def pptx_slides(path):
    """按页序取出每页幻灯片的 XML。"""
    with zipfile.ZipFile(path) as zf:
        names = [name for name in zf.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)]
        names.sort(key=lambda name: int(re.search(r"(\d+)\.xml$", name).group(1)))
        return [zf.read(name).decode("utf-8") for name in names]


def shape_extent(slides):
    """所有页上的形状和线合起来的最左、最上、最右、最下，单位 pt。"""
    boxes = [box for slide in slides for box in shape_boxes(slide)]
    return (min(x for x, _, _, _ in boxes), min(y for _, y, _, _ in boxes),
            max(x + w for x, _, w, _ in boxes), max(y + h for _, y, _, h in boxes))


def docx_geometry(path):
    """Word 里的框 [(字, 形状, 矩形)] 和线 [(起点, 终点, 带不带箭头)]，按页面算，单位 pt。"""
    document, _ = docx_xml(path)
    boxes, lines = [], []
    for match in re.finditer(r"<wp:anchor .*?</wp:anchor>", document, re.S):
        body = match.group(0)
        x, y, w, h = (int(value) / EMU for value in re.search(ANCHOR, body).groups())
        prst = re.search(r'prst="(\w+)"', body).group(1)
        if prst != "line":
            boxes.append(("".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", body)), prst, (x, y, w, h)))
            continue
        # 竖线、横线的宽或高写成 1pt，线在正中
        x1, x2 = (x + w / 2,) * 2 if w <= 1.01 else ((x + w, x) if 'flipH="1"' in body else (x, x + w))
        y1, y2 = (y + h / 2,) * 2 if h <= 1.01 else ((y + h, y) if 'flipV="1"' in body else (y, y + h))
        lines.append(((x1, y1), (x2, y2), "<a:tailEnd" in body))
    return boxes, lines


def diamonds(path):
    """PPT / Word 里每个菱形的 (宽, 高, 每行的字, 字号)。"""
    if path.suffix == ".pptx":
        bodies = [body for slide in pptx_slides(path) for body in re.findall(r"<p:sp>.*?</p:sp>", slide, re.S)]
        texts, size = r"<a:t>([^<]*)</a:t>", r'sz="(\d+)"'
    else:
        bodies = re.findall(r"<wps:wsp>.*?</wps:wsp>", docx_xml(path)[0], re.S)
        texts, size = r"<w:t[^>]*>([^<]*)</w:t>", r'<w:sz w:val="(\d+)"/>'
    out = []
    for body in bodies:
        if 'prst="diamond"' in body:
            w, h = (int(value) / EMU for value in re.search(r'<a:ext cx="(\d+)" cy="(\d+)"/>', body).groups())
            scale = 100 if path.suffix == ".pptx" else 2
            out.append((w, h, re.findall(texts, body), int(re.search(size, body).group(1)) / scale))
    return out


def docx_shapes(path):
    """取出 Word 里每个形状的 (宽, 高, 每行的字, 字号)，单位 pt。"""
    document, _ = docx_xml(path)
    out = []
    for match in re.finditer(r"<wps:wsp>.*?</wps:wsp>", document, re.S):
        body = match.group(0)
        ext = re.search(r"<a:ext cx=\"(\d+)\" cy=\"(\d+)\"/>", body)
        texts = re.findall(r"<w:t xml:space=\"preserve\">([^<]*)</w:t>", body)
        sizes = [int(value) / 2 for value in re.findall(r"<w:sz w:val=\"(\d+)\"/>", body)]
        if not texts:
            continue
        out.append((int(ext.group(1)) / EMU, int(ext.group(2)) / EMU, texts,
                    max(sizes) if sizes else 0.0))
    return out


class DiagramScriptTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def test_flow_pptx_has_editable_shapes(self):
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        self.assertEqual(payload["images"], 0, "pptx 里不该有位图")
        self.assertGreaterEqual(payload["shapes"], 6)
        self.assertGreaterEqual(payload["connectors"], 4)
        out = Path(payload["path"])
        slide, media = pptx_parts(out)
        self.assertEqual(media, [], "pptx 里不该有图片文件")
        self.assertGreaterEqual(slide.count("<p:sp>"), 6)
        self.assertGreaterEqual(slide.count("<p:cxnSp>"), 4)
        for text in ("员工提出申请", "直属主管审核", "财务总监加签", "出纳打款", "驳回"):
            self.assertIn(text, slide)

    def test_flow_shapes_stay_inside_the_slide(self):
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, _ = pptx_parts(Path(payload["path"]))
        for x, y, width, height in shape_boxes(slide):
            self.assertGreaterEqual(x, -0.5, "形状左边超出页面")
            self.assertGreaterEqual(y, -0.5, "形状上边超出页面")
            self.assertLessEqual(x + width, 960.5, "形状右边超出页面")
            self.assertLessEqual(y + height, 540.5, "形状下边超出页面")

    def test_dashed_loop_edge_exists(self):
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, _ = pptx_parts(Path(payload["path"]))
        self.assertIn('val="dash"', slide, "回路那条线要画成虚线")

    def test_long_text_wraps_and_box_grows(self):
        spec = {
            "type": "flow",
            "title": "长字",
            "nodes": [
                {"id": "s", "text": "短"},
                {"id": "l", "text": "这是一段很长的说明文字，用来检查换行和框子长高是不是都做到了"},
            ],
            "edges": [{"from": "s", "to": "l"}],
            "output": {"format": "pptx", "file": "long.pptx"},
        }
        code, payload, _ = run_script(spec, "long.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, _ = pptx_parts(Path(payload["path"]))
        texts = re.findall(r"<a:t>([^<]*)</a:t>", slide)
        joined = "".join(texts)
        self.assertIn("这是一段很长的说明文字", joined, "长字要出现在图里")
        pieces = [text for text in texts if text and text in "这是一段很长的说明文字，用来检查换行和框子长高是不是都做到了"]
        self.assertGreater(len(pieces), 1, "长字要断成几行")
        boxes = shape_boxes(slide)
        heights = [height for _, _, _, height in boxes]
        self.assertGreater(max(heights), min(heights), "长字的框要更高")

    def test_org_docx_has_shapes_and_text(self):
        code, payload, _ = run_script(ORG, "org.docx", self.dir)
        self.assertEqual(code, 0, payload)
        document, media = docx_xml(Path(payload["path"]))
        self.assertEqual(media, [], "docx 里不该有图片文件")
        self.assertGreaterEqual(document.count("<wps:wsp>"), 5)
        for text in ("项目负责人", "内容组", "技术组", "文案组", "设计组"):
            self.assertIn(text, document)
        self.assertIn("微软雅黑", document)

    def test_docx_straight_lines_have_zero_width_or_height(self):
        # Word 的 line 形状从框的一角画到对角：竖线宽、横线高写成 1pt 时，真 Word 里线就斜 1pt（用真 Word 打开看到「线有点歪」）
        code, payload, _ = run_script(ORG, "org.docx", self.dir)
        self.assertEqual(code, 0, payload)
        document, _ = docx_xml(Path(payload["path"]))
        lines = re.findall(r"<wp:anchor\b(?:(?!</wp:anchor>).)*?prst=\"line\"(?:(?!</wp:anchor>).)*?</wp:anchor>", document, re.S)
        self.assertGreater(len(lines), 3)
        for one in lines:
            cx, cy = map(int, re.search(r"<wp:extent cx=\"(\d+)\" cy=\"(\d+)\"/>", one).groups())
            self.assertTrue(cx == 0 or cy == 0 or (cx > 12700 and cy > 12700), (cx, cy))

    def test_timeline_pptx_has_axis_and_milestones(self):
        code, payload, _ = run_script(TIMELINE, "timeline.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, media = pptx_parts(Path(payload["path"]))
        self.assertEqual(media, [])
        self.assertGreaterEqual(slide.count("<p:sp>"), 5)
        self.assertGreaterEqual(slide.count("<p:cxnSp>"), 1)
        for text in ("立项", "需求评审", "开发", "上线"):
            self.assertIn(text, slide)

    def test_bad_json_gives_human_message(self):
        path = Path(self.dir) / "bad.json"
        path.write_text('{"type": "flow", "nodes": [', encoding="utf-8")
        done = subprocess.run(
            [sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True, encoding="utf-8", timeout=60, cwd=self.dir
        )
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("JSON", done.stdout)

    def test_unknown_node_in_edge_gives_human_message(self):
        spec = dict(FLOW)
        spec["edges"] = [{"from": "n1", "to": "nope"}]
        path = Path(self.dir) / "bad_edge.json"
        path.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        done = subprocess.run(
            [sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True, encoding="utf-8", timeout=60, cwd=self.dir
        )
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("nope", done.stdout)

    def test_bad_shape_gives_human_message(self):
        spec = dict(FLOW)
        spec["nodes"] = [{"id": "n1", "text": "甲", "shape": "star"}]
        path = Path(self.dir) / "bad_shape.json"
        path.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        done = subprocess.run(
            [sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True, encoding="utf-8", timeout=60, cwd=self.dir
        )
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("shape", done.stdout)

    def test_insert_into_existing_docx_and_pptx(self):
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        base = Path(payload["path"])
        code, payload, _ = run_script(ORG, "org.docx", self.dir)
        self.assertEqual(code, 0, payload)
        docx_base = Path(payload["path"])
        # 插进已有的 pptx 和 docx 末尾
        code, payload, _ = run_script(FLOW, "flow2.pptx", self.dir, extra=["--into", str(base)])
        self.assertEqual(code, 0, payload)
        with zipfile.ZipFile(base) as zf:
            slides = [name for name in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml", name)]
        self.assertGreaterEqual(len(slides), 2, "插进已有 pptx 要多出一页")
        code, payload, _ = run_script(ORG, "org2.docx", self.dir, extra=["--into", str(docx_base)])
        self.assertEqual(code, 0, payload)
        document, _ = docx_xml(docx_base)
        self.assertIn("内容组", document)

    def test_many_nodes_keep_font_readable(self):
        """节点多的时候折行、改布局，字不能缩到看不清。"""
        code, payload, _ = run_script(BIG_ORG, "big.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, _ = pptx_parts(Path(payload["path"]))
        sizes = [int(value) / 100 for value in re.findall(r"sz=\"(\d+)\"", slide)]
        self.assertTrue(sizes, "图里得有字")
        self.assertGreaterEqual(min(sizes), 9.0, "字号不能小于 9pt")
        for x, y, width, height in shape_boxes(slide):
            self.assertGreaterEqual(x, -0.5, "形状左边超出页面")
            self.assertGreaterEqual(y, -0.5, "形状上边超出页面")
            self.assertLessEqual(x + width, 960.5, "形状右边超出页面")
            self.assertLessEqual(y + height, 540.5, "形状下边超出页面")

    def assert_inside_page(self, slides, name, width=960.0, height=540.0):
        """每页上的形状和线都在页面里；报错时带上实际范围。"""
        left, top, right, bottom = shape_extent(slides)
        where = f"{name}：x {left:.1f}～{right:.1f}，y {top:.1f}～{bottom:.1f}"
        self.assertGreaterEqual(left, -0.5, f"形状左边超出页面（{where}）")
        self.assertGreaterEqual(top, -0.5, f"形状上边超出页面（{where}）")
        self.assertLessEqual(right, width + 0.5, f"形状右边超出页面（{where}）")
        self.assertLessEqual(bottom, height + 0.5, f"形状下边超出页面（{where}）")

    def test_org_multi_roots_stay_inside_the_page(self):
        """好几个顶层节点：每棵树一块，块要摆在页里，块和块不许压着。"""
        code, payload, _ = run_script(MULTI_ROOT_ORG, "multi_root.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slides = pptx_slides(Path(payload["path"]))
        self.assert_inside_page(slides, "三棵树的组织图")
        # 框里的字都以部门名开头：按部门归成块，量每块的外框
        sizes = {}
        for slide in slides:
            blocks = {}
            for match in re.finditer(r"<p:sp>.*?</p:sp>", slide, re.S):
                body = match.group(0)
                if 'txBox="1"' in body:
                    continue
                ext = re.search(r"<a:off x=\"(-?\d+)\" y=\"(-?\d+)\"/><a:ext cx=\"(\d+)\" cy=\"(\d+)\"/>", body)
                x, y, w, h = (int(value) / EMU for value in ext.groups())
                dept = "".join(re.findall(r"<a:t>([^<]*)</a:t>", body))[:3]
                blocks.setdefault(dept, []).append((x, y, x + w, y + h))
                sizes[dept] = sizes.get(dept, 0) + 1
            outer = {dept: (min(r[0] for r in rects), min(r[1] for r in rects),
                            max(r[2] for r in rects), max(r[3] for r in rects))
                     for dept, rects in blocks.items()}
            names = sorted(outer)
            for i, a in enumerate(names):
                for b in names[i + 1:]:
                    ra, rb = outer[a], outer[b]
                    overlap = ra[0] < rb[2] and ra[2] > rb[0] and ra[1] < rb[3] and ra[3] > rb[1]
                    self.assertFalse(overlap, f"{a} 和 {b} 两块压着了：{ra} / {rb}")
        self.assertEqual(sizes, {"市场部": 5, "技术部": 5, "财务部": 5}, "每个部门一块、各 5 个框")

    def test_flow_pages_leave_room_for_the_title_only_when_titled(self):
        """分页按每页真能用的高度排：有标题的第一页扣掉标题，没标题不扣；框不许掉出页底。"""
        for spec, name in ((UNTITLED_FLOW, "8 步无标题流程"), (TITLED_FLOW, "7 步有标题流程")):
            out = "untitled_flow.pptx" if spec is UNTITLED_FLOW else "titled_flow.pptx"
            code, payload, _ = run_script(spec, out, self.dir)
            self.assertEqual(code, 0, payload)
            self.assert_inside_page(pptx_slides(Path(payload["path"])), name)

    def test_docx_many_nodes_keep_font_readable(self):
        """Word 里页窄，也不能把字缩到 9pt 以下。"""
        spec = dict(BIG_ORG)
        spec["output"] = {"format": "docx", "file": "big.docx"}
        code, payload, _ = run_script(spec, "big.docx", self.dir)
        self.assertEqual(code, 0, payload)
        document, _ = docx_xml(Path(payload["path"]))
        sizes = [int(value) / 2 for value in re.findall(r"<w:sz w:val=\"(\d+)\"/>", document)]
        self.assertTrue(sizes, "图里得有字")
        self.assertGreaterEqual(min(sizes), 9.0, "字号不能小于 9pt")

    def test_pptx_page_is_16_9(self):
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        presentation = pptx_presentation(Path(payload["path"]))
        match = re.search(r"<p:sldSz cx=\"(\d+)\" cy=\"(\d+)\"", presentation)
        self.assertIsNotNone(match, "幻灯片要写页面尺寸")
        width, height = int(match.group(1)), int(match.group(2))
        self.assertAlmostEqual(width / height, 16 / 9, places=2, msg="PPT 页面要 16:9")

    def test_pptx_connectors_are_attached_to_shapes(self):
        """每条连线是一个折线连接线、两头都绑在形状上，拖形状线跟着走（原来折线拆成几段直线，每段只绑一头，
        一拖就断）；线头正好落在绑的那个连接点上，PowerPoint 和预览才不会自己改道。连接点的位置照 ECMA-376 另算
        （connection_sites）：边上并排的口是自定义形状多出来的连接点，时间线横轴绑在编号圆点（椭圆）左右两点上；
        只有时间线横轴最左、最右那两个空着的线头不绑。"""
        for spec, name in ((FLOW, "flow"), (S1_FLOW, "s1"), (SIBLING_FLOW, "sibling"), (BIG_ORG, "big_org"),
                           (dept_org(3), "dept_org"), (TIMELINE, "timeline"), (CONTESTED_FLOW, "contested")):
            code, payload, _ = run_script(spec, f"{name}.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            for slide in pptx_slides(Path(payload["path"])):
                bodies = shape_bodies(slide)
                loose = 0
                for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S):
                    points = connector_points(body)
                    for tag, point in (("stCxn", points[0]), ("endCxn", points[-1])):
                        found = re.search(rf'<a:{tag} id="(\d+)" idx="(\d+)"/>', body)
                        if found is None:
                            loose += 1
                            continue
                        site = connection_sites(bodies[found.group(1)])[int(found.group(2))]
                        self.assertLess(math.dist(site, point), 0.6, f"{name}：线头 {point} 不在连接点 {site} 上")
                self.assertEqual(loose, 2 if spec is TIMELINE else 0, f"{name}：有连线只绑了一头")

    def test_docx_timeline_text_stays_inside_the_box(self):
        """Word 时间线里长一点的字不能掉出方框。"""
        code, payload, _ = run_script(LONG_TIMELINE, "long_timeline.docx", self.dir)
        self.assertEqual(code, 0, payload)
        shapes = docx_shapes(Path(payload["path"]))
        self.assertTrue(shapes)
        for width, height, texts, size in shapes:
            widest = max(text_width(text, size) for text in texts)
            self.assertLessEqual(widest, width + 0.5, f"字比框宽：{texts}")
            self.assertLessEqual(len(texts) * size * 1.35, height + 0.5, f"字比框高：{texts}")

    def test_docx_fonts_leaves_diagram_text_alone(self):
        """Word 后处理换字体不许动图里的字：图里的字是照框宽排好的。"""
        code, payload, _ = run_script(ORG, "org.docx", self.dir)
        self.assertEqual(code, 0, payload)
        path = Path(payload["path"])
        # 造一个字挂主题字体的图（Word 里常见的写法），跑一遍后处理
        with zipfile.ZipFile(path) as zf:
            members = [(info, zf.read(info.filename)) for info in zf.infolist()]
        patched = []
        for info, data in members:
            if info.filename == "word/document.xml":
                text = data.decode("utf-8")
                text = text.replace('<w:rFonts w:ascii="微软雅黑"', '<w:rFonts w:eastAsiaTheme="minorEastAsia" w:ascii="微软雅黑"', 1)
                data = text.encode("utf-8")
            patched.append((info, data))
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
            for info, data in patched:
                zf.writestr(info, data)
        fonts = ROOT / "app" / "dsh" / "docx_fonts.py"
        done = subprocess.run([sys.executable, str(fonts), "--body", "宋体", "--head", "黑体", str(path)],
                              capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr)
        document, _ = docx_xml(path)
        drawing = document[document.find("<w:drawing>"):]
        self.assertTrue("minorEastAsia" in drawing, "图里的字不该被后处理换掉")
        self.assertTrue("微软雅黑" in drawing, "图里的字要留着画图时写的字体")

    def test_edge_labels_do_not_cover_boxes(self):
        """线上标签要偏开线和框。"""
        code, payload, _ = run_script(FLOW, "flow.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide, _ = pptx_parts(Path(payload["path"]))
        labels, boxes = [], []
        for match in re.finditer(r"<p:sp>.*?</p:sp>", slide, re.S):
            body = match.group(0)
            ext = re.search(r"<a:off x=\"(-?\d+)\" y=\"(-?\d+)\"/><a:ext cx=\"(\d+)\" cy=\"(\d+)\"/>", body)
            if not ext:
                continue
            x, y, cx, cy = (int(value) / EMU for value in ext.groups())
            if "txBox=\"1\"" in body:
                labels.append((x, y, cx, cy))
            else:
                boxes.append((x, y, cx, cy))
        self.assertTrue(labels, "图里得有标签")
        for lx, ly, lw, lh in labels:
            for bx, by, bw, bh in boxes:
                overlap = lx < bx + bw and lx + lw > bx and ly < by + bh and ly + lh > by
                self.assertFalse(overlap, "标签压着框了")

    def test_flow_lines_do_not_cross_other_boxes(self):
        """线不穿过别的框，也不和别的线叠成一根（同一个起点分叉、同一个终点汇合的可以共用一截）：
        跨层的线、旁边还有兄弟框的绕行线、往回和跨层两根绕行线、一层折成两行，都要这样。"""
        cases = ((SKIP_FLOW, "skip"), (FLOW, "flow"), (BACK_SKIP_FLOW, "back_skip"),
                 (SIBLING_FLOW, "sibling"), (SPLIT_FLOW, "split"))
        for spec, name in cases:
            code, payload, _ = run_script(spec, f"{name}.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            slides = pptx_slides(Path(payload["path"]))
            self.assertEqual(len(slides), 1, name)
            self.assert_inside_page(slides, name)
            boxes, _, edges = pptx_geometry(slides[0])
            self.assertEqual(len(edges), len(spec["edges"]), name)
            if spec in (SKIP_FLOW, FLOW):
                self.assertEqual(sorted(len(segments) for _, _, segments in edges), [1, 1, 1, 1, 3],
                                 f"{name}：四根往下一层的直线、一根绕右侧的线")
            for index, (start, end, segments) in enumerate(edges):
                ends = f"{boxes[start][0]} → {boxes[end][0]}"
                for segment in segments:
                    for key, (text, (x, y, w, h)) in boxes.items():
                        if key in (start, end):
                            continue
                        inner = (x + 0.5, y + 0.5, w - 1.0, h - 1.0)
                        self.assertFalse(overlaps(segment, inner), f"{name}：{ends} 这根线穿过了「{text}」")
                for other_start, other_end, others in edges[index + 1:]:
                    if start == other_start or end == other_end:
                        continue
                    shared = max(collinear(a, b) for a in segments for b in others)
                    self.assertLessEqual(shared, 0.5, f"{name}：{ends} 和 {boxes[other_start][0]} → "
                                                      f"{boxes[other_end][0]} 叠在一起 {shared:.1f}pt")

    def test_flow_levels_do_not_depend_on_node_order(self):
        """带回路的流程，节点在 JSON 里怎么排，每个框在第几行都一样（原来倒着写会把「归档」排到最上面）。"""
        rows = []
        for order in (list(LOOP_FLOW["nodes"]), list(reversed(LOOP_FLOW["nodes"])), LOOP_FLOW["nodes"][2:] + LOOP_FLOW["nodes"][:2]):
            code, payload, _ = run_script(dict(LOOP_FLOW, nodes=order), "loop.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            boxes, _, _ = pptx_geometry(pptx_parts(Path(payload["path"]))[0])
            rows.append({text: round(rect[1] + rect[3] / 2, 1) for text, rect in boxes.values()})
        self.assertEqual(rows[1], rows[0], "倒着写节点")
        self.assertEqual(rows[2], rows[0], "从中间写起")
        tops = [rows[0][text] for text in ("提交", "初审", "复核", "批准", "归档")]
        self.assertEqual(tops, sorted(tops), "顺着主线从上往下排")

    def test_edge_labels_sit_beside_lines(self):
        """线上的标签放在线旁边：不压任何一根线，也不出画布（Word 里标签是白底，会把线盖住）。"""
        for spec, name in ((FLOW, "flow.pptx"), (SKIP_FLOW, "skip.pptx"), (BACK_SKIP_FLOW, "back_skip.pptx"),
                           (SIBLING_FLOW, "sibling.pptx")):
            code, payload, _ = run_script(spec, name, self.dir)
            self.assertEqual(code, 0, payload)
            _, labels, edges = pptx_geometry(pptx_parts(Path(payload["path"]))[0])
            segments = [segment for _, _, parts in edges for segment in parts]
            texts = [text for text, _ in labels]
            for want in [edge["label"] for edge in spec["edges"] if edge.get("label")]:
                self.assertIn(want, texts)
            for text, rect in labels:
                for segment in segments:
                    self.assertFalse(overlaps(rect, segment), f"{name}：标签「{text}」压着线了")
                self.assertGreaterEqual(rect[0], 30.0 - 0.5, f"{name}：标签「{text}」出了左边距")
                self.assertLessEqual(rect[0] + rect[2], 930.0 + 0.5, f"{name}：标签「{text}」出了右边距")

    def test_org_parent_cycle_gives_human_message(self):
        """parent 绕成圈的节点不许悄悄丢掉：报是哪几个节点绕的圈，不报「一页放不下」；parent 写错也报清楚。"""
        root = {"id": "R", "text": "总经理"}
        cases = (
            ([root, {"id": "A", "text": "甲", "parent": "B"}, {"id": "B", "text": "乙", "parent": "A"},
              {"id": "C", "text": "丙", "parent": "C"}], "diagram.orgCycle", {"id": "A", "chain": "A → B → A"}),
            ([root, {"id": "C", "text": "丙", "parent": "C"}], "diagram.orgCycle", {"id": "C", "chain": "C → C"}),
            ([{"id": "D", "text": "丁", "parent": "A"}, {"id": "A", "text": "甲", "parent": "B"},
              {"id": "B", "text": "乙", "parent": "A"}], "diagram.orgCycle", {"id": "A", "chain": "A → B → A"}),
            ([root, {"id": "A", "text": "甲", "parent": "X"}], "diagram.parentMissing", {"id": "A", "parent": "X"}),
        )
        for nodes, key, values in cases:
            spec = {"type": "org", "nodes": nodes, "output": {"format": "pptx", "file": "cycle.pptx"}}
            code, payload, _ = run_script(spec, "cycle.pptx", self.dir)
            self.assertEqual(code, 2, payload)
            self.assertEqual(payload.get("error"), copy_text(key, **values))

    def assert_inside_margins(self, path, name):
        """Word 里每个形状、每根线都在页边距以内（按这份文档自己的页面和页边距算）。"""
        document, _ = docx_xml(path)
        size = re.findall(r"<w:pgSz [^>]*>", document)[-1]
        margin = re.findall(r"<w:pgMar [^>]*>", document)[-1]

        def twips(tag, key):
            return int(re.search(rf"w:{key}=\"(-?\d+)\"", tag).group(1)) / 20

        right_edge = twips(size, "w") - twips(margin, "right")
        bottom_edge = twips(size, "h") - twips(margin, "bottom")
        rects = [tuple(int(value) / EMU for value in found) for found in re.findall(ANCHOR, document)]
        self.assertTrue(rects, f"{name}：图里得有形状")
        left = min(x for x, _, _, _ in rects)
        top = min(y for _, y, _, _ in rects)
        right = max(x + w for x, _, w, _ in rects)
        bottom = max(y + h for _, y, _, h in rects)
        where = f"{name}：x {left:.1f}～{right:.1f}（边距 {twips(margin, 'left'):.1f}～{right_edge:.1f}），y {top:.1f}～{bottom:.1f}（边距 {twips(margin, 'top'):.1f}～{bottom_edge:.1f}）"
        self.assertGreaterEqual(left, twips(margin, "left") - 0.6, where)
        self.assertLessEqual(right, right_edge + 0.6, where)
        self.assertGreaterEqual(top, twips(margin, "top") - 0.6, where)
        self.assertLessEqual(bottom, bottom_edge + 0.6, where)

    def test_docx_shapes_stay_inside_the_margins(self):
        """新建的 Word 和插进页边距很大的已有 Word（公文 37/35/28/26mm），图都不出页边距。"""
        from docx import Document
        from docx.shared import Mm

        spec = dict(BIG_ORG)
        spec["output"] = {"format": "docx", "file": "big.docx"}
        code, payload, _ = run_script(spec, "big.docx", self.dir)
        self.assertEqual(code, 0, payload)
        self.assert_inside_margins(Path(payload["path"]), "新建的 Word")
        base = Path(self.dir) / "公文.docx"
        doc = Document()
        section = doc.sections[0]
        section.page_width, section.page_height = Mm(210), Mm(297)
        section.top_margin, section.bottom_margin = Mm(37), Mm(35)
        section.left_margin, section.right_margin = Mm(28), Mm(26)
        doc.add_paragraph("正文第一段")
        doc.save(str(base))
        code, payload, _ = run_script(BIG_ORG, "unused.pptx", self.dir, extra=["--into", str(base)])
        self.assertEqual(code, 0, payload)
        self.assert_inside_margins(base, "插进已有的 Word")

    def test_docx_pages_are_one_paragraph_each_and_body_stays_valid(self):
        """body 最后一个子节点要是 sectPr（排在它后面是坏结构）；一页图的形状挂在同一个段落上
        （一个形状一段，段落多了挤到下一页，图就被劈成两半）；图有几页就分几页，png 模式也是。"""
        cases = ((BIG_ORG, [], 1), (MANY_ROOT_ORG, [], 0), (MANY_ROOT_ORG, ["--mode", "png"], 0))
        for spec, extra, want in cases:
            name = f"{len(spec['nodes'])} 个节点 {' '.join(extra) or '形状'}"
            spec = dict(spec, output={"format": "docx", "file": "pages.docx"})
            code, payload, _ = run_script(spec, "pages.docx", self.dir, extra=extra)
            self.assertEqual(code, 0, payload)
            body = docx_body(Path(payload["path"]))
            self.assertEqual(body[-1][0], "sectPr", f"{name}：body 最后一个子节点不是 sectPr")
            pages = [index for index, (_, anchors, inline, _, _) in enumerate(body) if anchors or inline]
            if extra:
                self.assertEqual(len(pages), payload["images"], name)
            else:
                self.assertEqual(sum(body[index][1] for index in pages), payload["shapes"] + payload["connectors"], name)
            if want:
                self.assertEqual(len(pages), want, f"{name}：一页图的形状要挂在同一个段落上")
            else:
                self.assertGreaterEqual(len(pages), 2, f"{name}：该拆成两页")
            for prev, cur in zip(pages, pages[1:]):
                self.assertTrue(any(body[k][3] for k in range(prev + 1, cur + 1)), f"{name}：两页图之间没分页")

    def test_docx_into_keeps_the_original_and_starts_on_a_new_page(self):
        """插进已有 Word：原文一个字不动、顺序不变，图从原文后面新起的一页开始，不压原文最后一页。"""
        from docx import Document
        from lxml import etree

        for mode in ("shapes", "png"):
            base = Path(self.dir) / f"通知-{mode}.docx"
            doc = Document()
            doc.add_heading("关于项目分工的通知", level=1)
            for text in ("各部门：", "现将项目分工通知如下。", "特此通知。"):
                doc.add_paragraph(text)
            doc.save(str(base))
            before = [etree.tostring(item[4]) for item in docx_body(base)]
            code, payload, _ = run_script(ORG, "unused.docx", self.dir, extra=["--into", str(base), "--mode", mode])
            self.assertEqual(code, 0, payload)
            after = docx_body(base)
            kept = len(before) - 1
            self.assertEqual([etree.tostring(item[4]) for item in after[:kept]], before[:-1], f"{mode}：原文变了")
            self.assertEqual(etree.tostring(after[-1][4]), before[-1], f"{mode}：页面设置变了")
            first = next(index for index, item in enumerate(after) if item[1] or item[2])
            self.assertGreaterEqual(first, kept, f"{mode}：图跑到原文前面去了")
            self.assertTrue(any(after[k][3] for k in range(kept, first + 1)), f"{mode}：图前面没分页，会压着原文最后一页")

    def test_org_lines_stay_between_boxes(self):
        """组织图的线只在框和框之间的空隙里走，不穿框；带箭头的只有进框那一截，箭头尖挨着框。
        原来三个部门在 A4 竖版里叠成三排，总经理的竖线从中间四个框上穿过去、画在框上面，干线末端还有指向空处的箭头尖。
        三个部门：岗位竖排，竖版就放得下；四个部门竖版放不下，纸转成横的。"""
        for count, landscape in ((3, False), (4, True)):
            code, payload, _ = run_script(dept_org(count), "org.docx", self.dir)
            self.assertEqual(code, 0, payload)
            path = Path(payload["path"])
            boxes, lines = docx_geometry(path)
            self.assertEqual(len(boxes), 2 + 4 * count, "标题、总经理、部门、岗位")
            for start, end, arrow in lines:
                segment = (min(start[0], end[0]), min(start[1], end[1]), abs(end[0] - start[0]), abs(end[1] - start[1]))
                for text, _, (x, y, w, h) in boxes:
                    self.assertFalse(overlaps(segment, (x + 1, y + 1, w - 2, h - 2)), f"{count} 个部门：线 {start}→{end} 穿过「{text}」")
                if arrow:
                    self.assertTrue(any(x - 1 <= end[0] <= x + w + 1 and y - 1 <= end[1] <= y + h + 1
                                        for _, _, (x, y, w, h) in boxes), f"{count} 个部门：箭头尖 {end} 不挨着框")
            size = re.findall(r'<w:pgSz w:w="(\d+)" w:h="(\d+)"', docx_xml(path)[0])[-1]
            self.assertEqual(int(size[0]) > int(size[1]), landscape, f"{count} 个部门：纸张方向 {size}")
            self.assert_inside_margins(path, f"{count} 个部门")

    def test_diamond_text_fits_inside(self):
        """Word、PPT 都只在菱形正中那块（宽、高各一半）里排字：字要全放得下，字号不低于下限。
        原来按整个宽度量，「部门经理审批通过？」后半句被折到第二行、又被菱形切掉。"""
        for fmt, floor in (("docx", 9.0), ("pptx", 12.0)):
            code, payload, _ = run_script(dict(DECISION_FLOW, output={"format": fmt}), f"decision.{fmt}", self.dir)
            self.assertEqual(code, 0, payload)
            found = diamonds(Path(payload["path"]))
            self.assertEqual(len(found), 2, fmt)
            for w, h, lines, size in found:
                self.assertGreaterEqual(size, floor, f"{fmt}：{lines}")
                self.assertLessEqual(max(text_width(line, size) for line in lines), w / 2 + 0.5, f"{fmt}：{lines} 比菱形中间宽")
                self.assertLessEqual(len(lines) * size * 1.32, h / 2 + 0.5, f"{fmt}：{lines} 比菱形中间高")
                self.assertNotIn(len(lines[-1]), (0, 1), f"{fmt}：{lines} 最后一行只剩一个字")

    def test_decision_exits_leave_from_different_sides(self):
        """一个框的几条出口各从一边出去，不从同一点出来、叠一截（原来「是」「否」都从菱形底下出来，
        先叠 15pt、再沿同一条横线走 71pt，分不清哪根是哪根，模型干脆把退回路径删了）。"""
        for spec, name in ((S1_FLOW, "s1"), (SIBLING_FLOW, "sibling"), (SKIP_FLOW, "skip"), (DECISION_FLOW, "decision")):
            code, payload, _ = run_script(spec, f"{name}.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            slide = pptx_slides(Path(payload["path"]))[0]
            boxes, _, edges = pptx_geometry(slide)
            sites = re.findall(r'<a:stCxn id="(\d+)" idx="(\d)"/>', slide)
            for key, (text, _) in boxes.items():
                mine = [site for box, site in sites if box == key]
                self.assertEqual(len(mine), len(set(mine)), f"{name}：「{text}」有两条出口从同一边出去")
                outs = [segments for start, _, segments in edges if start == key]
                for k, one in enumerate(outs):
                    for other in outs[k + 1:]:
                        shared = max(collinear(a, b) for a in one for b in other)
                        self.assertLessEqual(shared, 0.5, f"{name}：「{text}」的两条出口叠了 {shared:.1f}pt")

    def test_docx_into_ignores_the_body_style(self):
        """插进首行缩进 2 字、1.5 倍行距的 Word：图里的段落自己写死不缩进、单倍行距、段前段后 0。
        原来照着原文正文样式排，字整体右偏 14～20pt，行距大点就撑出框。"""
        from docx import Document
        from docx.shared import Pt

        base = Path(self.dir) / "方案.docx"
        doc = Document()
        style = doc.styles["Normal"].paragraph_format
        style.first_line_indent, style.line_spacing = Pt(24), 1.5
        doc.styles["Normal"].element.get_or_add_pPr().get_or_add_ind().set(
            "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}firstLineChars", "200")
        doc.add_paragraph("一、项目背景")
        doc.save(str(base))
        code, payload, _ = run_script(FLOW, "unused.docx", self.dir, extra=["--into", str(base)])
        self.assertEqual(code, 0, payload)
        boxes = re.findall(r"<w:txbxContent>(.*?)</w:txbxContent>", docx_xml(base)[0], re.S)
        self.assertTrue(boxes)
        for box in boxes:
            for ppr in re.findall(r"<w:p><w:pPr>(.*?)</w:pPr>", box, re.S):
                ind = re.search(r"<w:ind ([^>]*)/>", ppr)
                spacing = re.search(r"<w:spacing ([^>]*)/>", ppr)
                self.assertIsNotNone(ind, "框里的段落要写明缩进")
                for key in ("left", "firstLine", "firstLineChars", "hanging"):
                    self.assertIn(f'w:{key}="0"', ind.group(1))
                self.assertIsNotNone(spacing, "框里的段落要写明行距")
                for key in ('w:line="240"', 'w:lineRule="auto"', 'w:before="0"', 'w:after="0"'):
                    self.assertIn(key, spacing.group(1))

    def test_relative_paths_follow_the_current_folder(self):
        """图谱放在 .sidemate 里，output.file、--out、--into 写的相对路径都按当前文件夹（交付的地方）算，
        跟技能说明一致。原来按图谱所在的目录算，成品落进 .sidemate，或者报找不到 .sidemate\\.sidemate\\…"""
        work = Path(self.dir)
        (work / ".sidemate").mkdir()
        spec = work / ".sidemate" / "flow.json"
        spec.write_text(json.dumps(dict(FLOW, output={"format": "pptx", "file": "报销流程.pptx"}), ensure_ascii=False),
                        encoding="utf-8")
        for extra, want in (([], "报销流程.pptx"), (["--out", "流程图.docx", "--format", "docx"], "流程图.docx"),
                            (["--into", "报销流程.pptx"], "报销流程.pptx")):
            done = subprocess.run([sys.executable, str(SCRIPT), str(spec)] + extra, capture_output=True, text=True,
                                  encoding="utf-8", timeout=180, cwd=self.dir)
            self.assertEqual(done.returncode, 0, done.stdout)
            self.assertEqual(Path(json.loads(done.stdout)["path"]), (work / want).resolve(), extra)
        self.assertEqual(len(pptx_slides(work / "报销流程.pptx")), 2, "--into 要插进当前文件夹里的那份")
        self.assertEqual(sorted(p.name for p in (work / ".sidemate").iterdir()), ["flow.json"], "成品不该落进 .sidemate")

    def test_pptx_font_is_big_enough_for_slides(self):
        """幻灯片上框里默认 18pt，层多时最多缩到 12pt（原来跟 Word 一样 14pt 起，8 层的流程缩到 10.5pt）。"""
        for spec, name, least in ((FLOW, "flow", 18.0), (UNTITLED_FLOW, "untitled", 14.0), (S1_FLOW, "s1", 12.0),
                                  (BIG_ORG, "big_org", 12.0)):
            code, payload, _ = run_script(spec, f"{name}.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            boxes = [body for slide in pptx_slides(Path(payload["path"]))
                     for body in re.findall(r"<p:sp>.*?</p:sp>", slide, re.S) if 'txBox="1"' not in body]
            sizes = [int(value) / 100 for body in boxes for value in re.findall(r'sz="(\d+)"', body)]
            self.assertGreaterEqual(min(sizes), least, name)

    def assert_lines_clean(self, boxes, edges, name):
        """线不穿过别的框（自己两头的框除外），任何两根线都不叠在一起（汇合、分叉也不行），单位 pt。
        boxes 是 [(字, 矩形)]，edges 是 [(起点框序号或 None, 终点框序号或 None, [每段的矩形])]。"""
        for index, (start, end, segments) in enumerate(edges):
            for segment in segments:
                for key, (text, (x, y, w, h)) in enumerate(boxes):
                    if key not in (start, end):
                        self.assertFalse(overlaps(segment, (x + 0.5, y + 0.5, w - 1.0, h - 1.0)),
                                         f"{name}：线 {segment} 穿过「{text}」")
            for _, _, others in edges[index + 1:]:
                shared = max(collinear(a, b) for a in segments for b in others)
                self.assertLessEqual(shared, 0.5, f"{name}：两根线叠了 {shared:.1f}pt：{segments} / {others}")

    def test_returns_and_skips_keep_their_own_lanes(self):
        """退回线和跨层的线分在框两边走，每根各占一条竖线，几根线进同一个框各从一边进：一根都不叠、不穿框。
        用上一轮场景 B 的第一版图谱（三条退回 + 一条跨层），原来全挤在右边一条通道里，虚线被实线盖住。"""
        code, payload, _ = run_script(RETURN_FLOW, "returns.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slides = pptx_slides(Path(payload["path"]))
        self.assertEqual(len(slides), 1)
        self.assert_inside_page(slides, "PPT")
        boxes, _, edges = pptx_geometry(slides[0])
        keys = list(boxes)
        self.assertEqual(len(edges), len(RETURN_FLOW["edges"]))
        self.assert_lines_clean(list(boxes.values()), [(keys.index(a), keys.index(b), s) for a, b, s in edges], "PPT")
        code, payload, _ = run_script(dict(RETURN_FLOW, output={"format": "docx"}), "returns.docx", self.dir)
        self.assertEqual(code, 0, payload)
        boxes, lines = docx_geometry(Path(payload["path"]))
        # Word 里线是一段一段的，几根线共用的那截只画一回：每段当一根线查
        segments = [(None, None, segment_rects([start, end])) for start, end, _ in lines]
        self.assert_lines_clean([(text, rect) for text, _, rect in boxes], segments, "Word")

    def test_long_flow_folds_into_columns(self):
        """11 层、每框两行的流程：幻灯片上一列竖着放不下，分成几列接着排，字不小于 12pt、在页面里、线不穿框不叠线
        （原来报「拆成两张图」）；Word 竖版也一样，不再缩到 9pt 硬塞。"""
        for fmt, least in (("pptx", 12.0), ("docx", 12.0)):
            code, payload, _ = run_script(dict(LONG_FLOW, output={"format": fmt}), f"long.{fmt}", self.dir)
            self.assertEqual(code, 0, f"{fmt}：{payload}")
            path = Path(payload["path"])
            if fmt == "pptx":
                slides = pptx_slides(path)
                self.assertEqual(len(slides), 1, "一页放下")
                self.assert_inside_page(slides, "PPT")
                boxes, _, edges = pptx_geometry(slides[0])
                keys = list(boxes)
                self.assert_lines_clean(list(boxes.values()), [(keys.index(a), keys.index(b), s) for a, b, s in edges], "PPT")
                rects = [rect for _, rect in boxes.values()]
                sizes = [int(v) / 100 for slide in slides for body in re.findall(r"<p:sp>.*?</p:sp>", slide, re.S)
                         if 'txBox="1"' not in body for v in re.findall(r'sz="(\d+)"', body)]
            else:
                found, lines = docx_geometry(path)
                self.assert_inside_margins(path, "Word")
                rects = [rect for text, _, rect in found if text != LONG_FLOW["title"]]
                sizes = [int(v) / 2 for body in re.findall(r"<wps:wsp>.*?</wps:wsp>", docx_xml(path)[0], re.S)
                         if 'prst="roundRect"' in body for v in re.findall(r'<w:sz w:val="(\d+)"/>', body)]
                self.assertEqual(sum(1 for item in docx_body(path) if item[1]), 1, "Word 一页放下")
            self.assertGreaterEqual(min(sizes), least, fmt)
            columns = sorted({round(x + w / 2) for x, _, w, _ in rects})
            self.assertGreater(columns[-1] - columns[0], 150, f"{fmt}：没分列")

    def test_timeline_short_text_stays_on_one_line(self):
        """幻灯片上五个节点的时间线，字短的框不折行：框宽按字宽和页宽分（原来一律给「页宽 ÷ 个数」，五个都折成两行）。"""
        spec = {"type": "timeline", "title": "六个月推进节奏", "output": {"format": "pptx", "file": "t.pptx"},
                "nodes": ["1 月 · 选址", "2–3 月 · 装修", "4 月 · 招聘培训", "5 月 · 试营业", "6 月 · 正式开业"]}
        code, payload, _ = run_script(spec, "timeline.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slides = pptx_slides(Path(payload["path"]))
        self.assert_inside_page(slides, "时间线")
        for body in re.findall(r"<p:sp>.*?</p:sp>", slides[0], re.S):
            texts = [t for t in re.findall(r"<a:t>([^<]*)</a:t>", body)]
            if "月" in "".join(texts):
                self.assertEqual(len(texts), 1, f"折行了：{texts}")

    def test_word_font_is_one_size_smaller_with_room_to_spare(self):
        """Word 框里默认小四（12pt），菱形正中那块四边都留着余量：真 Word 里四号（14pt）看着偏大，
        菱形里的字比估的宽，贴着边就溢出来一点。"""
        code, payload, _ = run_script(dict(DECISION_FLOW, output={"format": "docx"}), "decision.docx", self.dir)
        self.assertEqual(code, 0, payload)
        document = docx_xml(Path(payload["path"]))[0]
        boxes = [body for body in re.findall(r"<wps:wsp>.*?</wps:wsp>", document, re.S) if 'prst="roundRect"' in body]
        self.assertEqual({int(v) / 2 for body in boxes for v in re.findall(r'<w:sz w:val="(\d+)"/>', body)}, {12.0})
        found = diamonds(Path(payload["path"]))
        # 折两行时断在词和词、数字前后，不断成「部门经理审」+「批通过？」「金额超过 5」+「000 元？」
        self.assertEqual([lines for _, _, lines, _ in found], [["部门经理", "审批通过？"], ["金额超过", "5000 元？"]])
        for w, h, lines, size in found:
            widest = max(sum(size if 0x2E80 <= ord(ch) <= 0xFFE6 else size * 0.6 for ch in line) for line in lines)
            self.assertGreaterEqual(w / 2 - widest, 12.0 - 0.5, f"{lines} 左右余量不够")
            self.assertGreaterEqual(h / 2 - len(lines) * size * 1.32, 8.0, f"{lines} 上下余量不够")

    def test_back_edges_come_in_from_below_or_side(self):
        """往回走的线（终点在上方）从终点的底边或侧边进，不绕到顶上；几根线各走各的，不叠、也不贴着并排走。
        02 号「总经理审批 → 退回」原来绕到右边通道、从侧面进，应该回到「退回」框的底下；
        真模型 B 的「退回」和「重新提交」原来两条虚线隔 10pt 并排走，看着像叠在一起。"""
        cases = ((RETURN_FLOW, "n4", "n6"), (B3_FLOW, "n5", "n7"), (REAL_B_FLOW, "n4", "n7"))
        for spec, back_src, back_dst in cases:
            name = spec["title"] + back_src
            code, payload, _ = run_script(spec, "back.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            slide = pptx_slides(Path(payload["path"]))[0]
            boxes, _, edges = pptx_geometry(slide)
            keys = list(boxes)
            ids = {text: key for key, (text, _) in boxes.items()}
            node_text = {node["id"]: node["text"] for node in spec["nodes"]}
            self.assert_lines_clean(list(boxes.values()), [(keys.index(a), keys.index(b), s) for a, b, s in edges], name)
            for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S):
                start = re.search(r'<a:stCxn id="(\d+)"', body).group(1)
                end, site = re.search(r'<a:endCxn id="(\d+)" idx="(\d)"', body).groups()
                (sx, sy, sw, _), (ex, ey, ew, _) = boxes[start][1], boxes[end][1]
                if ey < sy and abs(sx + sw / 2 - ex - ew / 2) < 250:   # 同一列里往上走（分列时接到下一列顶上的不算）
                    self.assertNotEqual(site, "0", f"{name}：往回走的线 {boxes[start][0]} → {boxes[end][0]} 绕到了顶上")
                if (start, end) == (ids[node_text[back_src]], ids[node_text[back_dst]]):
                    self.assertEqual(site, "2", f"{name}：{boxes[start][0]} → {boxes[end][0]} 应该回到底下")
            dashed = [segment for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S) if 'val="dash"' in body
                      for segment in segment_rects(connector_points(body)) if segment[2] < 0.01 and segment[3] > 20]
            for k, a in enumerate(dashed):
                for b in dashed[k + 1:]:
                    side_by_side = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
                    self.assertFalse(abs(a[0] - b[0]) < 12 and side_by_side > 20, f"{name}：两条虚线贴着并排走 {a} / {b}")

    def test_back_edges_share_a_busy_bottom_instead_of_the_top(self):
        """「提交申请」底边有主线出去、左右两边都进了退回线，第三条退回原来只能绕到顶上进：
        现在底边上并排开口（主线还在正中），从底下进；每根线进出框的点都不一样，线不叠、不穿框。
        PPT 里这个口是框多出来的连接点，线头绑在上面、正好落在那一点（另算见 connection_sites）。"""
        code, payload, _ = run_script(CONTESTED_FLOW, "contested.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide = pptx_slides(Path(payload["path"]))[0]
        boxes, _, edges = pptx_geometry(slide)
        keys = list(boxes)
        bodies = shape_bodies(slide)
        self.assert_lines_clean(list(boxes.values()), [(keys.index(a), keys.index(b), s) for a, b, s in edges], "PPT")
        ends = []
        for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S):
            points = connector_points(body)
            start = re.search(r'<a:stCxn id="(\d+)"', body).group(1)
            end, site = re.search(r'<a:endCxn id="(\d+)" idx="(\d+)"', body).groups()
            (_, (_, sy, _, _)), (text, (ex, ey, ew, eh)) = boxes[start], boxes[end]
            if ey < sy:
                self.assertGreater(points[-1][1], ey + 0.5, f"往回走的线 {boxes[start][0]} → {text} 从顶上进了")
                self.assertEqual(connection_sites(bodies[end])[int(site)], min(connection_sites(bodies[end]),
                                 key=lambda one: math.dist(one, points[-1])))
            ends += [points[0], points[-1]]
        for k, a in enumerate(ends):
            for b in ends[k + 1:]:
                self.assertGreater(math.dist(a, b), 1.0, f"两根线共用一个进出点 {a}")
        code, payload, _ = run_script(dict(CONTESTED_FLOW, output={"format": "docx"}), "contested.docx", self.dir)
        self.assertEqual(code, 0, payload)
        found, lines = docx_geometry(Path(payload["path"]))
        segments = [(None, None, segment_rects([start, end])) for start, end, _ in lines]
        self.assert_lines_clean([(text, rect) for text, _, rect in found], segments, "Word")
        (x, y, w, h), = [rect for text, _, rect in found if text == "提交申请"]
        heads = [end for _, end, arrow in lines if arrow]
        self.assertFalse([end for end in heads if abs(end[1] - y) < 0.6 and x <= end[0] <= x + w], "Word：有线从顶上进「提交申请」")
        self.assertEqual(len({(round(px), round(py)) for px, py in heads}), len(heads), "Word：两根线进同一个点")

    def test_far_returns_and_two_side_entries_stay_clean(self):
        """随机造图找出来的两种：隔一列退回的线先走起点那头的通道、从所有列上面绕过去，不从中间那列的框上穿；
        两条退回分别进同一个框的左右两边，各走各的轨道，不在下面空隙里叠着走一截。"""
        for spec, name in ((FAR_BACK_FLOW, "隔列退回"), (TWO_SIDES_FLOW, "两边进")):
            code, payload, _ = run_script(spec, "clean.pptx", self.dir)
            self.assertEqual(code, 0, payload)
            for slide in pptx_slides(Path(payload["path"])):
                boxes, _, edges = pptx_geometry(slide)
                keys = list(boxes)
                self.assert_lines_clean(list(boxes.values()), [(keys.index(a), keys.index(b), s) for a, b, s in edges], name)

    def test_timeline_axis_is_bound_to_the_markers(self):
        """PPT 时间线的横轴一段一段绑在编号圆点（椭圆）上：每段左头绑前一个圆点的右连接点（6）、右头绑后一个圆点的
        左连接点（2），线头正好落在那两点上（照 ECMA-376 的椭圆连接点另算）。原来横轴两头都没绑，拖圆点轴线不跟着走。"""
        spec = {"type": "timeline", "title": "六个月推进节奏", "output": {"format": "pptx", "file": "t.pptx"},
                "nodes": ["1 月 · 选址", "2–3 月 · 装修", "4 月 · 招聘培训", "5 月 · 试营业", "6 月 · 正式开业"]}
        code, payload, _ = run_script(spec, "timeline.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide = pptx_slides(Path(payload["path"]))[0]
        bodies = shape_bodies(slide)
        markers = sorted((key for key, body in bodies.items() if 'prst="ellipse"' in body),
                         key=lambda key: connection_sites(bodies[key])[0][0])
        self.assertEqual(len(markers), 5)
        axis = sorted((body for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S)
                       if abs(connector_points(body)[0][1] - connector_points(body)[-1][1]) < 0.01),
                      key=lambda body: connector_points(body)[0][0])
        self.assertEqual(len(axis), 6, "五个圆点把轴线分成六段")
        for k, body in enumerate(axis):
            points = connector_points(body)
            for tag, marker, site, point in (("stCxn", k - 1, "6", points[0]), ("endCxn", k, "2", points[-1])):
                found = re.search(rf'<a:{tag} id="(\d+)" idx="(\d+)"/>', body)
                if not 0 <= marker < len(markers):
                    self.assertIsNone(found, f"第 {k + 1} 段的空线头不该绑")
                    continue
                self.assertIsNotNone(found, f"第 {k + 1} 段的 {tag} 没绑在圆点上")
                self.assertEqual(found.groups(), (markers[marker], site))
                self.assertLess(math.dist(connection_sites(bodies[markers[marker]])[int(site)], point), 0.01)

    def test_columns_continue_into_the_top_of_the_next_column(self):
        """长流程分列以后，接到下一列的线进那一列第一个框的顶上（原来从侧面进）；PPT、Word 都一样。"""
        code, payload, _ = run_script(LONG_FLOW, "long.pptx", self.dir)
        self.assertEqual(code, 0, payload)
        slide = pptx_slides(Path(payload["path"]))[0]
        boxes, _, _ = pptx_geometry(slide)
        crossing = 0
        for body in re.findall(r"<p:cxnSp>.*?</p:cxnSp>", slide, re.S):
            start = boxes[re.search(r'<a:stCxn id="(\d+)"', body).group(1)][1]
            end_key, site = re.search(r'<a:endCxn id="(\d+)" idx="(\d)"', body).groups()
            end = boxes[end_key][1]
            if abs(start[0] - end[0]) > 150 and 'val="dash"' not in body:
                crossing += 1
                self.assertEqual(site, "0", f"跨列的线从侧面进了「{boxes[end_key][0]}」")
                self.assertEqual(end[1], min(rect[1] for _, rect in boxes.values() if abs(rect[0] - end[0]) < 100))
        self.assertGreaterEqual(crossing, 1, "没分列")
        code, payload, _ = run_script(dict(LONG_FLOW, output={"format": "docx"}), "long.docx", self.dir)
        self.assertEqual(code, 0, payload)
        found, lines = docx_geometry(Path(payload["path"]))
        rects = [rect for text, prst, rect in found if prst == "roundRect"]
        firsts = [r for r in rects if r[1] == min(o[1] for o in rects if abs(o[0] + o[2] / 2 - r[0] - r[2] / 2) < 60)]
        self.assertGreaterEqual(len(firsts), 2, "没分列")
        for x, y, w, _ in sorted(firsts)[1:]:
            self.assertTrue(any(arrow and abs(end[0] - (x + w / 2)) < 0.6 and abs(end[1] - y) < 0.6 and start[1] < end[1]
                                for start, end, arrow in lines), f"下一列第一个框 ({x:.0f}, {y:.0f}) 不是从顶上进的")

    def test_timeline_lines_do_not_cross_text(self):
        """时间线的轴线在编号圆点处断开，任何一根线都不压着有字的形状（原来轴线从圆点正中穿过去，盖住了数字）。"""
        spec = {"type": "timeline", "title": "六个月推进节奏",
                "nodes": ["1 月 · 选址", "2–3 月 · 装修", "4 月 · 招聘培训", "5 月 · 试营业", "6 月 · 正式开业"]}
        for fmt in ("pptx", "docx"):
            code, payload, _ = run_script(dict(spec, output={"format": fmt}), f"timeline.{fmt}", self.dir)
            self.assertEqual(code, 0, payload)
            if fmt == "pptx":
                boxes, labels, edges = pptx_geometry(pptx_slides(Path(payload["path"]))[0])
                shapes = list(boxes.values()) + labels
                segments = [segment for _, _, parts in edges for segment in parts]
            else:
                found, lines = docx_geometry(Path(payload["path"]))
                shapes = [(text, rect) for text, _, rect in found]
                segments = segment_rects([point for start, end, _ in lines for point in (start, end)])[::2]
            for text, (x, y, w, h) in shapes:
                for segment in segments:
                    self.assertFalse(overlaps(segment, (x + 1, y + 1, w - 2, h - 2)), f"{fmt}：线 {segment} 压着「{text}」")

    def test_skill_doc_writes_the_new_rules(self):
        """技能说明里要写清：最小字号、分支并回主线、PPT 16:9、Word 连线为什么绑不上、跨层的线怎么走、
        parent 不能绕圈、插进已有 Word 时图从新的一页开始。"""
        text = (ROOT / "app" / "skills-recommended" / "sidemate-diagram" / "SKILL.md").read_text(encoding="utf-8")
        for words in ("9pt", "并回主线", "16:9", "起止连接", "跨层的线", "绕成圈", "新的一页",
                      "12pt", "按当前文件夹算", "不用读脚本源码", "浅灰细框", "不要为了好看自己删边", "分成两三列",
                      "小四", "底边或侧边进", "各占一个口", "绑在编号圆点上"):
            self.assertIn(words, text)


if __name__ == "__main__":
    unittest.main()
