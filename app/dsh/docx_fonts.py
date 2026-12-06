# Word 成品的中文字体兜底。桌伴每轮结束对任务文件夹里新出来、改过的 .docx 跑一遍。
#
# 问题：python-docx 的空白模板里，主题的中文字体（a:ea）是空的、东亚语言写的是 en-US，
# 模型没单独给中文定字体时，Word 只能自己挑一个字体顶上，中文看着不对；标题还是模板的蓝色。
#
# 只在「主题里的中文字体是空的」时才动，动的只有 styles.xml 和 document.xml 里跟中文字体有关的几处：
#   1. 默认字体（docDefaults）：中文字体写成正文字体，东亚语言写成 zh-CN；
#   2. 样式和正文里只挂着主题中文字体（eastAsiaTheme）的：换成实在的字体（标题用标题字体，别的用正文字体）；
#      已经写了中文字体、又挂着主题的（python-docx 常见的坑：主题会盖掉写的字体）：去掉主题，留它写的；
#   3. 标题样式（Title、Subtitle、Heading 1-9）的颜色还是模板主题色的：改成黑色。
# 模型自己写了中文字体的地方不改。图（绘图、文本框）里的字也不改：图里的字是照框宽排好的，
# 换了字体字会变宽、掉出框。文件被 Word 打开着（写不进去）就跳过。
#
# 顺手再做一件：正文里原样留着的 Markdown 链接 [标题](https://…)（新闻转 Word 时来源行常这样），
# 换成能点的超链接，字只留标题。只动整段链接落在同一个文字块里的，拆开的不碰。
#
# 用法：python docx_fonts.py --body <正文字体> --head <标题字体> a.docx b.docx …
# 改了的文件一行一个打出来。

import argparse
import copy
import os
import re
import sys
import tempfile
import zipfile

from lxml import etree

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
HEADS = {'Title', 'Subtitle'} | {'Heading%d' % n for n in range(1, 10)}
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
RELS = 'word/_rels/document.xml.rels'
XML_SPACE = '{http://www.w3.org/XML/1998/namespace}space'
MD_LINK = re.compile(r'\[([^\[\]\r\n]+)\]\((https?://[^\s()<>]+)\)')
# rPr 里子元素得按 schema 的先后排，乱了 Word 打开会说文件有问题：颜色、下划线照这个顺序插
RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline',
             'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing',
             'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText',
             'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange']


def q(tag):
    return '{%s}%s' % (W, tag)


def theme_ea_empty(z):
    names = sorted(n for n in z.namelist() if re.match(r'word/theme/theme\d*\.xml$', n))
    if not names:
        return True
    root = etree.fromstring(z.read(names[0]))
    eas = root.findall('.//{%s}fontScheme//{%s}ea' % (A, A))
    return all(not (e.get('typeface') or '').strip() for e in eas)


def fix_fonts(rfonts, font):
    # 只挂主题：换成实在的字体；写了又挂主题：去掉主题
    theme = rfonts.get(q('eastAsiaTheme'))
    if theme is None:
        return False
    del rfonts.attrib[q('eastAsiaTheme')]
    if not rfonts.get(q('eastAsia')):
        rfonts.set(q('eastAsia'), font)
    return True


def ensure_rfonts(rpr):
    f = rpr.find(q('rFonts'))
    if f is None:
        f = etree.Element(q('rFonts'))
        rpr.insert(0, f)
    return f


def fix_styles(xml, body, head):
    root = etree.fromstring(xml)
    changed = False
    rpr = root.find('%s/%s/%s' % (q('docDefaults'), q('rPrDefault'), q('rPr')))
    if rpr is not None:
        f = ensure_rfonts(rpr)
        if f.get(q('eastAsiaTheme')) is not None or not f.get(q('eastAsia')):
            f.attrib.pop(q('eastAsiaTheme'), None)
            f.set(q('eastAsia'), f.get(q('eastAsia')) or body)
            changed = True
        lang = rpr.find(q('lang'))
        if lang is None:
            lang = etree.SubElement(rpr, q('lang'))
        if lang.get(q('eastAsia')) != 'zh-CN':
            lang.set(q('eastAsia'), 'zh-CN')
            changed = True
    for style in root.findall(q('style')):
        sid = style.get(q('styleId')) or ''
        srpr = style.find(q('rPr'))
        if srpr is None:
            continue
        f = srpr.find(q('rFonts'))
        if f is not None:
            theme = f.get(q('eastAsiaTheme')) or ''
            if fix_fonts(f, head if theme.startswith('major') else body):
                changed = True
        color = srpr.find(q('color'))
        if sid in HEADS and color is not None and color.get(q('themeColor')):
            for k in ('themeColor', 'themeShade', 'themeTint'):
                color.attrib.pop(q(k), None)
            color.set(q('val'), '000000')
            changed = True
    return etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True) if changed else None


def in_drawing(node) -> bool:
    """这个字在图里吗（绘图、文本框）？图里的字不动。"""
    for parent in node.iterancestors():
        name = etree.QName(parent).localname if isinstance(parent.tag, str) else ''
        if name in ('drawing', 'txbxContent', 'pict', 'AlternateContent'):
            return True
    return False


def fix_document(xml, body, head):
    root = etree.fromstring(xml)
    changed = False
    for f in root.iter(q('rFonts')):
        if in_drawing(f):
            continue
        theme = f.get(q('eastAsiaTheme')) or ''
        if fix_fonts(f, head if theme.startswith('major') else body):
            changed = True
    return etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True) if changed else None


def put_rpr(rpr, tag, val):
    # 换掉原来那个，按 RPR_ORDER 插到该在的位置
    old = rpr.find(q(tag))
    if old is not None:
        rpr.remove(old)
    node = etree.Element(q(tag))
    node.set(q('val'), val)
    rank = RPR_ORDER.index(tag)
    for i, child in enumerate(rpr):
        name = etree.QName(child).localname if isinstance(child.tag, str) else ''
        if name in RPR_ORDER and RPR_ORDER.index(name) > rank:
            rpr.insert(i, node)
            return
    rpr.append(node)


def text_run(rpr, text):
    # 跟原来那段同样子的一小段字
    run = etree.Element(q('r'))
    if rpr is not None:
        run.append(copy.deepcopy(rpr))
    t = etree.SubElement(run, q('t'))
    t.text = text
    t.set(XML_SPACE, 'preserve')
    return run


def fix_links(xml, rels_xml):
    # [标题](链接) 换成超链接：字是标题，蓝色带下划线，链接记进 document.xml.rels
    root = etree.fromstring(xml)
    rels = etree.fromstring(rels_xml)
    used = {one.get('Id') for one in rels}
    changed = False

    def new_rel(url):
        n = len(used) + 1
        while 'rId%d' % n in used:
            n += 1
        rid = 'rId%d' % n
        used.add(rid)
        rel = etree.SubElement(rels, '{%s}Relationship' % PKG)
        rel.set('Id', rid)
        rel.set('Type', R + '/hyperlink')
        rel.set('Target', url)
        rel.set('TargetMode', 'External')
        return rid

    for t in list(root.iter(q('t'))):
        run = t.getparent()
        text = t.text or ''
        if run is None or run.tag != q('r') or not MD_LINK.search(text):
            continue
        # 只动段落里直接放着、只有这一块字的那一小段：别的样子拆了容易坏
        parent = run.getparent()
        if parent is None or parent.tag != q('p') or [c for c in run if c.tag != q('rPr')] != [t]:
            continue
        rpr = run.find(q('rPr'))
        nodes = []
        pos = 0
        for m in MD_LINK.finditer(text):
            if m.start() > pos:
                nodes.append(text_run(rpr, text[pos:m.start()]))
            link = etree.Element(q('hyperlink'))
            link.set('{%s}id' % R, new_rel(m.group(2)))
            inner = text_run(rpr, m.group(1))
            lrpr = inner.find(q('rPr'))
            if lrpr is None:
                lrpr = etree.Element(q('rPr'))
                inner.insert(0, lrpr)
            put_rpr(lrpr, 'color', '0563C1')
            put_rpr(lrpr, 'u', 'single')
            link.append(inner)
            nodes.append(link)
            pos = m.end()
        if pos < len(text):
            nodes.append(text_run(rpr, text[pos:]))
        index = parent.index(run)
        parent.remove(run)
        for offset, node in enumerate(nodes):
            parent.insert(index + offset, node)
        changed = True
    if not changed:
        return None
    dump = lambda one: etree.tostring(one, xml_declaration=True, encoding='UTF-8', standalone=True)
    return dump(root), dump(rels)


def fix(path, body, head):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        new = {}
        if 'word/styles.xml' in names and theme_ea_empty(z):
            styles = fix_styles(z.read('word/styles.xml'), body, head)
            if styles is not None:
                new['word/styles.xml'] = styles
            doc = fix_document(z.read('word/document.xml'), body, head) if 'word/document.xml' in names else None
            if doc is not None:
                new['word/document.xml'] = doc
        # 链接不管字体动没动都看一遍
        if 'word/document.xml' in names and RELS in names:
            linked = fix_links(new.get('word/document.xml') or z.read('word/document.xml'), z.read(RELS))
            if linked is not None:
                new['word/document.xml'], new[RELS] = linked
        if not new:
            return False
        # 先全读出来、关掉原文件（Windows 上开着的文件换不掉），再写临时文件、整个换过去
        members = [(info, new.get(info.filename) or z.read(info.filename)) for info in z.infolist()]
    fd, tmp = tempfile.mkstemp(suffix='.docx', dir=os.path.dirname(os.path.abspath(path)))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as out:
            for info, data in members:
                out.writestr(info, data)
        os.replace(tmp, path)
    except OSError:
        if os.path.exists(tmp):
            os.remove(tmp)
        return False
    return True


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--body', required=True)
    p.add_argument('--head', required=True)
    p.add_argument('files', nargs='*')
    args = p.parse_args()
    for path in args.files:
        try:
            if fix(path, args.body, args.head):
                print(path)
        except Exception as err:  # 一份坏了不影响别的
            print('skip %s: %s' % (path, err), file=sys.stderr)


if __name__ == '__main__':
    main()
