// dshLaunch 起进程前写的那份桌伴全局说明（<DSH_AGENTS_HOME>/AGENTS.md）：
// 内容一样不重写，别的不碰。dsh 那边读不读它，依据写在回报里（payload 的
// dsh-agent-instructions 会把 <agentsHome>/AGENTS.md 当 user-global 说明收进开场白）。

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { dshLaunch } from '../../app/dsh/index.mjs'
import { AGENTS_GUIDE, agentsGuideText, writeAgentsGuide } from '../../app/dsh/agents-guide.mjs'

const roots = []
const scratch = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

test(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

test('writeAgentsGuide：写得出那两句；内容一样不重写，别的不碰', () => {
  const home = scratch('sidemate-agents-')
  const path = join(home, 'agents', 'AGENTS.md')
  // 目录还没建也能写
  writeAgentsGuide(join(home, 'agents'))
  assert.equal(existsSync(path), true)
  assert.equal(readFileSync(path, 'utf8'), `${agentsGuideText()}\n`)
  // 内容一样就不重写：改改时间戳当指纹，再跑一遍不该动它
  const before = statSync(path)
  const stamp = new Date(Date.now() - 60_000)
  utimesSync(path, stamp, stamp)
  writeAgentsGuide(join(home, 'agents'))
  assert.equal(statSync(path).mtimeMs, stamp.getTime())
  // 写坏了 / 被改过的换回桌伴自己的那份
  writeFileSync(path, '别的工具写的\n', 'utf8')
  writeAgentsGuide(join(home, 'agents'))
  assert.equal(readFileSync(path, 'utf8'), `${agentsGuideText()}\n`)
  // agents 目录里别的文件不碰
  writeFileSync(join(home, 'agents', '别的.txt'), '留着\n', 'utf8')
  writeAgentsGuide(join(home, 'agents'))
  assert.equal(readFileSync(join(home, 'agents', '别的.txt'), 'utf8'), '留着\n')
})

test('全局说明里写着今天的日期：模型写通知、落款不用自己猜一个 [20XX]', () => {
  const text = agentsGuideText(new Date(2026, 10, 13))
  assert.ok(text.includes('今天的日期是 2026年11月13日'), text)
  assert.ok(text.startsWith(AGENTS_GUIDE), text)
})

test('全局规矩带上了：生成文件和自查拆开；被拒了只跳那一步（12-14 测试报告 P1-1：拒掉自查，连生成都没了）', () => {
  assert.ok(AGENTS_GUIDE.includes('生成文件和自查拆成两条命令'), AGENTS_GUIDE)
  assert.ok(AGENTS_GUIDE.includes('只跳过那一步'), AGENTS_GUIDE)
  assert.ok(AGENTS_GUIDE.includes('回话里说清哪一步没做'), AGENTS_GUIDE)
})

test('dshLaunch：起进程前把那份说明放进 agents 目录，DSH_AGENTS_HOME 指着它', () => {
  const lowRoot = scratch('sidemate-low-')
  const workspace = scratch('sidemate-ws-')
  const launch = dshLaunch({ lowRoot, workspace, taskId: 'agents-guide' })
  assert.equal(launch.env.DSH_AGENTS_HOME, join(lowRoot, 'agents'))
  const path = join(lowRoot, 'agents', 'AGENTS.md')
  assert.equal(existsSync(path), true)
  assert.equal(readFileSync(path, 'utf8'), `${agentsGuideText()}\n`)
  // 那几句就写在文件里，不多不少
  assert.equal(AGENTS_GUIDE, '回话用 Markdown。分几件事说时，每件用「### 小标题」开头；粗体只用一对 **。给用户看的话一律用中文。工具没拿到结果、影响成品的，在回话里直接说哪一项没拿到、你是怎么处理的。生成文件和自查拆成两条命令做；哪一步被拒了就只跳过那一步，其余照做完（自查被拒就不自查，文件照样生成），回话里说清哪一步没做。材料里没有的时间、地点、人名、数字，不要自己补；缺了就写「待定」或「另行通知」，并在回话里说一声。放假安排、政策、文号这类会变的外部事实材料里没给的，先用联网搜索查官方来源：查到了带出处写（链接照搜索结果原样复制），没查到照实说；没搜过不要说「查不到」「还没发布」。要生成或修改 Word、PPT、Excel 文件时，动手前先用 skill 工具加载对应的技能（写中文材料加载 sidemate-writing），交给用户之前加载 sidemate-office-check 照着查一遍；用户只说「测试一下」也一样。要画流程图、组织架构图、分工图、时间线并做成文件（包括放进 Word、PPT 的），先加载 sidemate-diagram，用它带的脚本画，不要自己用表格拼、也不要画成图片。回话里说成品几页、什么纸、哪页有什么、改了什么之前，先打开成品查过再写。要用户回答问题时，最后一句用问号结尾。没有真的查过的东西，不要在成品或回话里写「正常」「已检查」。干活过程中你说的每一段话用户都看得到：用用户听得懂的话说你在做什么、为什么，不提工具名、命令和报错原文；说自己接下来要做的事，用「我把标题里的符号去掉再排一遍」这样的说法，别写成「请改一下……」，那像是在叫用户动手。任务窗能直接画统计图：用户要看数字的对比、趋势、占比时，在回话里写一个 chart 代码块——```chart 单独一行，JSON 另起一行，``` 单独一行收尾，type 写 bar、line 或 pie：\n```chart\n{"type":"bar","title":"三家门店本周客流","unit":"人次","categories":["东湖店","南站店"],"series":[{"name":"本周","data":[2160,1980]}],"source":"门店客流.xlsx · Sheet1 B2:B3"}\n```\n数字只用材料里的，source 写出处。画了 chart 就不要再用 Python 另画一张图片，用户要图片文件时才画。任务窗也能直接画流程图：用户要看流程、步骤、分工时，在回话里写一个 mermaid 代码块（flowchart、sequenceDiagram、timeline 都行），节点文字用中文。任务窗也能显示图片和公式：图片用 ![说明](文件名) 引用工作区里的图片文件；公式用 $...$（行内）或 $$...$$（单独一段）。')
})

test('11-28 Word 字体那次：全局说明要求做 Office 文件前加载技能、交付前加载 sidemate-office-check，没查过不写「正常」', () => {
  assert.match(AGENTS_GUIDE, /skill 工具加载/)
  assert.match(AGENTS_GUIDE, /sidemate-office-check/)
  assert.match(AGENTS_GUIDE, /sidemate-writing/)
  assert.match(AGENTS_GUIDE, /「测试一下」也一样/)
  assert.match(AGENTS_GUIDE, /没有真的查过的东西，不要在成品或回话里写「正常」/)
})

test('11-28 office-check 把 Word 中文字体那条加回来：查 w:eastAsia、主题颜色，渲第一页看', () => {
  const skill = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'skills', 'sidemate-office-check', 'SKILL.md'), 'utf8')
  assert.match(skill, /## 5\. Word 的中文字体和标题颜色/)
  for (const word of ['w:eastAsia', 'eastAsiaTheme', '<w:color', 'office_render', "qn('w:eastAsia')", 'does not accept images', 'SHAPE_TO_FIT_TEXT']) assert.ok(skill.includes(word), word)
  assert.match(skill.split('\n').find((l) => l.startsWith('description:')), /中文字体/)
})
