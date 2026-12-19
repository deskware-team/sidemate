# 把一份文件读成文字（Markdown），给 app/files/doc-cache.mjs 用（0.5.1「读过的文件不再读」）。
# 照微软 MarkItDown（MIT）的分格式做法：Word 走 python-docx、PPT 走 python-pptx、表格走 openpyxl、PDF 走 pypdf，
# 只用随包 Python 里已经有的库（MarkItDown 新版要带 magika / onnxruntime，安装包要大几十 MB，不引）。
# 用法：python -I read_document.py <文件>；stdout 一行 JSON：{"ok": true, "kind": "docx", "text": "..."} 或 {"ok": false, "error": "..."}

import json
import os
import sys

MAX_ROWS = 300      # 一张表最多读几行
MAX_SHEETS = 20     # 一个工作簿最多读几张表
OLE_SIGNATURE = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'   # OLE 文件的头（老版 Office、加了密码的 Office 都是这个）
ENCRYPTED_STREAM = 'EncryptedPackage'.encode('utf-16-le')  # 加了密码的 Office 里有这个流（照 msoffcrypto 的判断）
OLE_SCAN_LIMIT = 4 * 1024 * 1024   # 找这个流只看前面这么多（目录在前面，别整个文件读进内存）
OLE_EXTS = ('.docx', '.xlsx', '.xlsm', '.pptx')   # 这些后缀要是 OLE 头的，多半是加密或老版改了后缀

# 写进文字里的几处小标（第几页、备注、表没读完、空表、没文字的页）：字在 app/copy（harness.mjs 的 readDoc.labels），
# 由 doc-cache.mjs 放进环境变量 SIDEMATE_READ_LABELS 传进来；没传就用下面这几句英文
LABELS = {'page': 'Page {n}', 'notes': 'Notes: ', 'moreRows': '(only the first {n} rows were read, {total} rows in total)', 'emptySheet': '(empty sheet)', 'noText': '(no text on this page; it may be a scan)'}
try:
    LABELS.update(json.loads(os.environ.get('SIDEMATE_READ_LABELS') or '{}'))
except ValueError:
    pass


def label(name, **values):
    text = str(LABELS.get(name, ''))
    for key, value in values.items():
        text = text.replace('{' + key + '}', str(value))
    return text


def cell_text(value):
    text = '' if value is None else str(value)
    return text.replace('|', '\\|').replace('\r', ' ').replace('\n', ' ').strip()


def md_table(rows):
    rows = [[cell_text(c) for c in row] for row in rows]
    rows = [row for row in rows if any(row)]
    if not rows:
        return ''
    width = max(len(row) for row in rows)
    rows = [row + [''] * (width - len(row)) for row in rows]
    lines = ['| ' + ' | '.join(rows[0]) + ' |', '| ' + ' | '.join(['---'] * width) + ' |']
    lines += ['| ' + ' | '.join(row) + ' |' for row in rows[1:]]
    return '\n'.join(lines)


def read_docx(path):
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    doc = docx.Document(path)
    out = []
    # 照文档里的先后：段落和表格交错着来
    for child in doc.element.body.iterchildren():
        tag = child.tag.rsplit('}', 1)[-1]
        if tag == 'p':
            para = Paragraph(child, doc)
            text = para.text.strip()
            if not text:
                continue
            style = (para.style.name if para.style is not None else '') or ''
            level = 0
            if style.lower().startswith('heading'):
                digits = ''.join(ch for ch in style if ch.isdigit())
                level = int(digits) if digits else 1
            elif style.lower() == 'title':
                level = 1
            out.append(('#' * min(level, 6) + ' ' + text) if level else text)
        elif tag == 'tbl':
            table = Table(child, doc)
            out.append(md_table([[cell.text for cell in row.cells] for row in table.rows]))
    return '\n\n'.join(part for part in out if part)


def read_pptx(path):
    import pptx
    deck = pptx.Presentation(path)
    out = []
    for index, slide in enumerate(deck.slides, 1):
        parts = ['## ' + label('page', n=index)]
        for shape in slide.shapes:
            if getattr(shape, 'has_table', False) and shape.has_table:
                parts.append(md_table([[cell.text for cell in row.cells] for row in shape.table.rows]))
            elif getattr(shape, 'has_text_frame', False) and shape.has_text_frame:
                text = shape.text_frame.text.strip()
                if text:
                    parts.append(text)
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                parts.append(label('notes') + notes)
        out.append('\n\n'.join(parts))
    return '\n\n'.join(out)


def read_xlsx(path):
    import openpyxl
    book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for sheet in book.worksheets[:MAX_SHEETS]:
        rows = []
        total = 0
        # 超过 MAX_ROWS 的不再存，但接着数完一共多少行（小标里要写总数）
        for row in sheet.iter_rows(values_only=True):
            total += 1
            if len(rows) < MAX_ROWS:
                rows.append(list(row))
        table = md_table(rows)
        more = '\n\n' + label('moreRows', n=MAX_ROWS, total=total) if total > MAX_ROWS else ''
        out.append(f'## {sheet.title}\n\n{table}{more}' if table else f'## {sheet.title}\n\n' + label('emptySheet'))
    book.close()
    return '\n\n'.join(out)


def read_pdf(path):
    import pypdf
    reader = pypdf.PdfReader(path)
    out = []
    for index, page in enumerate(reader.pages, 1):
        text = (page.extract_text() or '').strip()
        head = '## ' + label('page', n=index)
        out.append(f'{head}\n\n{text}' if text else f'{head}\n\n' + label('noText'))
    return '\n\n'.join(out)


def cjk_score(text):
    # 汉字算好，假的谚文、假名不算：短短一份中文文件，charset_normalizer 常把 GBK 当韩文、Big5 当日文
    good = sum(1 for ch in text if '\u4e00' <= ch <= '\u9fff')
    bad = sum(1 for ch in text if '\u3040' <= ch <= '\u30ff' or '\uac00' <= ch <= '\ud7af')
    return good - bad


def detect_text(raw):
    # 装了 charset_normalizer 就用它判断编码（照 MarkItDown 的做法）；挑最像中文的一份，
    # 分数一样再看它自己说的乱不乱
    try:
        from charset_normalizer import from_bytes
    except ImportError:
        return None
    best = None
    for match in from_bytes(raw):
        text = str(match)
        score = cjk_score(text)
        if best is None or score > best[0] or (score == best[0] and match.chaos < best[1]):
            best = (score, match.chaos, text)
    return best[2] if best else None


def read_text(path):
    raw = open(path, 'rb').read()
    # UTF-16 带 BOM 的先认：不然 gb18030 会把它解成乱码
    if raw.startswith(b'\xff\xfe') or raw.startswith(b'\xfe\xff'):
        return raw.decode('utf-16')
    text = detect_text(raw)
    if text is not None:
        return text
    for encoding in ('utf-8-sig', 'gb18030'):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode('utf-8', errors='replace')


READERS = {
    '.docx': ('docx', read_docx),
    '.pptx': ('pptx', read_pptx),
    '.xlsx': ('xlsx', read_xlsx),
    '.xlsm': ('xlsx', read_xlsx),
    '.pdf': ('pdf', read_pdf),
    '.txt': ('text', read_text),
    '.md': ('text', read_text),
    '.csv': ('text', read_text),
}


def ole_state(path):
    """照 msoffcrypto：OLE 文件里有 EncryptedPackage 流就是加了密码；只是 OLE 头就是老版 Office 改了后缀。"""
    try:
        with open(path, 'rb') as handle:
            if handle.read(8) != OLE_SIGNATURE:
                return None
            handle.seek(0)
            chunk = handle.read(OLE_SCAN_LIMIT)
    except OSError:
        return None
    return 'encrypted' if ENCRYPTED_STREAM in chunk else 'oldFormat'


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else ''
    ext = os.path.splitext(path)[1].lower()
    if ext not in READERS:
        print(json.dumps({'ok': False, 'error': 'unsupported', 'ext': ext}, ensure_ascii=False))
        return
    try:
        size = os.path.getsize(path)
    except OSError:
        size = -1
    if size == 0:
        print(json.dumps({'ok': False, 'error': 'empty'}, ensure_ascii=False))
        return
    if ext in OLE_EXTS:
        state = ole_state(path)
        if state:
            print(json.dumps({'ok': False, 'error': state}, ensure_ascii=False))
            return
    kind, reader = READERS[ext]
    try:
        text = reader(path)
    except Exception as error:  # 文件坏了、加了密码这些：说一声，别让伙伴卡住
        print(json.dumps({'ok': False, 'error': 'failed', 'detail': f'{type(error).__name__}: {error}'[:300]}, ensure_ascii=False))
        return
    print(json.dumps({'ok': True, 'kind': kind, 'text': text}, ensure_ascii=False))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
