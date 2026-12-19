---
name: sidemate-office-check
description: 做完或改完 Word / PPT / Excel、交给用户之前自查一遍：材料里没有的事不编、数字对得上出处、合计和环比写成公式并算得出来、PPT 的字不出框、Word 的中文字体和标题颜色对、草稿和占位字没混进来、临时文件收拾干净、改动真的落进了文件。
whenToUse: 生成或修改 .docx / .pptx / .xlsx 之后、交付之前自查；用户说「检查一下」「交付前过一遍」「还有没有漏」时使用。
---

# 交出去之前，自己看一遍

只查跟这次成品有关的几条：只写了 Word 就不用查公式，没有图就不用查图里的字。查出来能改的直接改，改不了的在回话里说，不要藏。改的是工作区里的副本，用户的原件不碰。

查用随包 Python 里的 python-docx、python-pptx、openpyxl，加上 office_render、office_recalculate 两个工具。

**当前模型看不了图时**（office_render 报「does not accept images」）：不要再调 office_render，第 4、5 条改用下面给的脚本量，回话里说一句「排版是按尺寸估的，没有看图」。

## 1. 材料里没有的事，不编

- 怎么查：把成品里的时间、地点、人名、联系人、电话、金额、日期和其它数字逐个回到材料里找。只在成品里有、材料里找不到的，单独记下来。通知里最常见的是开会的具体几点、会议室和联系人。
- 怎么办：删掉，或者写「另行通知」「待定」；在回话里列出哪几处材料没给，请用户补。不要按常识填一个看起来合理的。
- 外部事实（放假安排、政策规定、文号、价格这类材料没给、又会变的）：回话和成品里说到的，这一轮搜过并在回话里带了出处吗？没搜过就别说「查不到」「还没发布」，先搜官方来源，查到了带出处改进去。出处链接从搜索结果或打开过的网页地址里原样复制，不凭记忆敲；交付前把成品和回话里的每个链接用读网页工具再打开一次，打不开的换成能打开的，换不了就只写文件名和文号、不写链接。搜了没找到，照实说搜了什么，正文留「待正式通知」，不编。材料里已给的照材料写，不用搜。

## 2. 数字对得上，合计和环比写成公式

- 怎么查：成品里的数字都要能在材料里找到同一处。合计、小计、占比、环比要能用明细重新算出来；同一个数在正文、表格、PPT、Excel 里写法要一样。写了星期几的日期，算一下那天是不是；材料里只说了月日的，按成文那天往后取最近的一个（十二月说的一月就是第二年），正文里写清年份。
- 怎么查（趋势）：结论里用了「一路」「持续」「连续」「逐月」「始终」「每个月都」这类说趋势的词，交付前用代码把逐期数据过一遍：中间有一期反过来，结论就照实写（不说「从 1 月一路降到 9 月」，说「1 月 307 万元降到 9 月 96 万元，中间 4、5、8 月回升过」）。
- Excel 里的合计、小计、占比、环比写成公式，不写算好的死数，这样用户改了明细，后面会跟着变。写完用 office_recalculate（format: "xlsx"）重算，再用 openpyxl 打开两次：data_only=False 看公式还在不在，data_only=True 看算出来的值。不能有 #REF!、#DIV/0!、#VALUE!、#NAME?、#N/A。
- 怎么办：对不上的以材料为准改；材料自己前后矛盾的，不替用户挑一个，在回话里点出是哪两处。重算后还有错误值，就点名是哪个单元格，不要换成死数交出去。
- 建议和结论只写数据支持得了的：表里没有排班、促销、动作这些数，就写「建议核实 12 月冲高的原因」，不写「复制 12 月排班与促销节奏」这类把原因当事实的话。

## 3. Excel 插行、加合计，不能盖掉原来的数据

- 怎么查：动结构之前和之后各数一遍每张表的行数，再拿原表最后几行对一下内容。交付前跟原表逐行比一遍：原来每一行的数据都还在，一格没被盖。
- 怎么办：加小计、合计或者新行，用 `ws.insert_rows` / `ws.insert_cols` 插进去，不要往已有的行上写。openpyxl 插行不会跟着改公式里的行号，也不会挪合并单元格，插完自己把公式引用和合并范围改对。对不上就从原文件重做一遍，不在已经乱了的文件上接着改。

## 4. PPT 的字看得清

- 怎么查：改过的幻灯片用 office_render 渲成图，一张一张看：字有没有跑出文本框、压到别的东西、小到看不清、深色底上配深色字。
- 看不了图时，按字数和字号估每个文本框装不装得下（中文一个字宽约等于字号，数字和英文约一半，行高按 1.2 倍），再看有没有小于 9 磅的字（页码、出处 9–10 磅是正常的）：

  ```python
  import math
  from pptx import Presentation
  from pptx.enum.text import MSO_AUTO_SIZE
  wide = lambda t: sum(1 if ord(c) > 0x2E7F else 0.5 for c in t)
  for i, s in enumerate(Presentation('成品.pptx').slides, 1):
      for sh in s.shapes:
          if not sh.has_text_frame or not sh.text_frame.text.strip(): continue
          sizes = [r.font.size.pt for p in sh.text_frame.paragraphs for r in p.runs if r.font.size]
          if sizes and min(sizes) < 9: print(f'第{i}页「{sh.text_frame.text[:12]}」有 {min(sizes):.0f} 磅的小字')
          if sh.text_frame.auto_size == MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT: continue  # 框跟着字长高，不会溢出
          pt = max(sizes, default=18)
          room = sh.width / 12700 - 14  # 减去左右边距
          lines = sum(max(1, math.ceil(wide(p.text) * pt / max(room, pt))) for p in sh.text_frame.paragraphs)
          if lines * pt * 1.2 > sh.height / 12700 + 4: print(f'第{i}页「{sh.text_frame.text[:12]}」可能装不下：{lines} 行 × {pt:.0f} 磅，框高 {sh.height / 12700:.0f} 磅')
  ```

- 怎么办：把话缩短或调字号、挪位置。改完只重新检查改过的那几张。估算是粗的、偏保守：只改明显装不下的（多出一行以上），改完再跑一遍上面那段就停，不要自己另写更细的量法一行一行地抠（11-28 e2e：抠了 29 次，花了 3 倍的钱，成品看不出差别）。

## 5. Word 的中文字体和标题颜色

python-docx 的空白模板没给中文定字体（主题里的东亚字体是空的、语言是 en-US），只写 `run.font.name` 也不管中文：打开以后中文显示成什么字体全看电脑自己挑，标题还是模板的蓝色。

- 怎么查：用下面这段读 styles.xml，看正文（docDefaults、Normal）和各级标题有没有 `w:eastAsia` 字体、标题有没有挂着主题颜色；能看图的话再用 office_render 渲第一页，看中文字体和标题颜色对不对（看不了图就只靠这段）。

  ```python
  import zipfile, re
  xml = zipfile.ZipFile('成品.docx').read('word/styles.xml').decode('utf8')
  print('东亚字体:', re.findall(r'w:eastAsia="([^"]+)"', xml)[:8])
  print('东亚语言:', re.findall(r'<w:lang [^>]*w:eastAsia="([^"]+)"', xml)[:2])
  for sid in ('Title', 'Heading1', 'Heading2', 'Heading3'):
      m = re.search(r'<w:style [^>]*w:styleId="%s".*?</w:style>' % sid, xml, re.S)
      if m: print(sid, '东亚字体', re.findall(r'w:eastAsia="([^"]+)"', m.group(0)), '颜色', re.findall(r'<w:color [^>]*/>', m.group(0)))
  ```

- 怎么办：用户给了范本或要求的，照范本；没给的，正文宋体、标题黑体（公文照 sidemate-writing 里的要求）。每个要改的样式或 run 都要同时设 `w:eastAsia`：`rPr = style.element.get_or_add_rPr(); rPr.rFonts.set(qn('w:eastAsia'), '宋体')`，并删掉 `w:eastAsiaTheme`；标题颜色设成黑色 `style.font.color.rgb = RGBColor(0, 0, 0)`。改完重新跑上面那段和 office_render 确认。
- 桌伴在每轮结束时也会给没定中文字体的 Word 补一遍，但那是兜底，交付前还是要自己查；回话里不要写「中文字体正常」，除非你真的这样查过。
- 字体名得是这台电脑装了的（怎么挑见 sidemate-writing「公文里的时间和格式」）：没装的名字 Word 会自己挑一个顶上，看着像设了其实不是。
- 纸张：python-docx 新建的文档默认是美国的 Letter 纸（21.59×27.94 cm），国内打印要 A4（21×29.7 cm）。用户给了范本就照范本；没给的，每一节都设成 A4：`section.page_width = Cm(21); section.page_height = Cm(29.7)`。查：读 `section.page_width.cm`、`section.page_height.cm`。
- 公文的落款（发文单位和日期）不能单独占一页：用 office_render 看最后一页，落款前面没有正文就调紧行距或段距，让它跟正文在同一页。

## 6. 草稿和占位字没混进成品

- 怎么查：材料里标着「草稿」「不要摘」「仅供参考」「待定」的句子，还有 XXX、待补、TODO、【】、单击此处这类占位字，在成品的全部文字里搜一遍。表格和文本框里的字也要读。
- 怎么办：删掉，或者换成材料里正式的说法；该由用户自己填的，在回话里点名是哪一处。

## 7. 图里认不清的字，不当成认清了

- 怎么查：截图、扫描件里看不全的字和数字，当场记下是哪张图的哪个位置。当前模型看不了图时，直接说图里的内容没读到。
- 怎么办：从扫描件、图片往表里抄数时，认不清的那一格写成「【看不清】」或者加批注，不要猜一个原样抄进表里；交付时点名哪几格要用户核对。回话里请用户确认。不要照着上下文补一个通顺的。

## 8. 成品里的字从头读一遍

- Word 的正文、PPT 的标题和要点、Excel 的表头和说明，都从头读一遍。
- 句子要写完整：不留「本次会议研究确定」这种没说确定什么的半句。
- 照 sidemate-writing「交稿前去 AI 味」那一节，改掉空话和「不是……而是……」「靠 X，不靠 Y」这类拔高的对仗句。
- 通知写在事前：用「定于」「请」，不要写得像会已经开完。

## 9. 收拾干净，改动落进文件

- 自查用的临时文件（重算的副本、草稿脚本）放进工作区的 .sidemate/ 文件夹。交付之前，工作区里你自己临时生成的文件都删掉，只留成品。
- 重新打开成品，确认改动真的在里面，用户没让动的部分也还在。
- 看一眼目录里有没有「名字 2.docx」「名字 (1).docx」：成品被另存成了这种名字，就在回话里说清楚成品是哪个文件。

## 交付时

成品路径、这次改了什么、哪些地方要用户确认（材料没给的、对不上的、看不清的），分开写清楚。有一项没查就直说没查、为什么，不要写成查过了。

回话里讲成品的样子（几页、什么纸、哪一页有什么图表、改了哪些字、有没有改文字），要回到做好的文件里查过再写，不要照你动手前的打算写：比如说「文字一字没改」之前，先把改前改后的字逐段比一遍。你自己拟的日期、日程、数字、人名，要在「要用户确认」里一项一项点出来。

## 借了什么、改了哪里

部分条目参考 anthropics/skills（Apache-2.0）改写

- 自查项的取舍和「怎么查 + 怎么办」的写法参考了 anthropics/skills 里 docx / pptx / xlsx 三份的检查经验，条目按桌伴能用的库和工具重写，未复制原文段落。许可证见 `licenses/anthropic-skills-LICENSE.txt`。
- 11-24 的 A/B 对比之后精简过：只留对成品有实际用处的几条，加了「不编」「合计写公式」「收拾临时文件」三条（docs/0.4/office-check-来源.md）。
- 11-28 把「Word 的中文字体」加回来（第 5 条）：精简时删掉了，结果实测发现模型用 python-docx 空白模板交的 Word 中文字体是乱的、标题是蓝的，回话里还写了「中文字体正常」。
