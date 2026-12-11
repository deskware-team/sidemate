import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import { dshLaunch, patchFiles, payloadLayout, runTask } from '../../app/dsh/index.mjs'
import { agentsGuideText } from '../../app/dsh/agents-guide.mjs'
import { abilityFiles } from '../../app/abilities/launch.mjs'
import { listSkills, setEnabled, skillsPatchYaml } from '../../app/abilities/skills.mjs'
import { startFake } from './fake-messages.mjs'
import { writeGlobal } from './global.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const KEY = 'sidemate-test-key'
const layout = payloadLayout()
const roots = []

function scratch(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function ensureNode() {
  if (existsSync(layout.node)) return
  mkdirSync(join(layout.root, 'node'), { recursive: true })
  copyFileSync(process.execPath, layout.node)
  chmodSync(layout.node, 0o755)
}

after(() => {
  for (const dir of roots) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows 上进程刚收掉还占着文件：删不掉就留给系统清 */ } }
})

// 挂哪些技能目录只由全局配置定（「能力」页按开关写）。原来起 dsh 时另叠一份固定的 skill-dirs.patch.yml：
// --patch 比全局配置后叠、整块 config 换掉，「能力」页写的目录全被盖掉——画图技能从没挂上，关掉的技能照样在。
// 用户自己装的一个技能（my-notes）也放进去：能关的只有这种，自带的一直开（12-10）
function writeSkills(lowRoot, off = []) {
  const files = abilityFiles({ repo: root, deskRoot: lowRoot })
  mkdirSync(join(files.userDir, 'my-notes'), { recursive: true })
  writeFileSync(join(files.userDir, 'my-notes', 'SKILL.md'), '---\nname: my-notes\ndescription: 用户自己装的记笔记技能\n---\n\n记笔记\n')
  for (const [source, id] of off) setEnabled(files.stateFile, source, id, false)
  writeGlobal(lowRoot, [skillsPatchYaml(listSkills(files))])
}

test('no fixed skill-dirs patch is stacked at launch: the global config owns the skill dirs', () => {
  assert.equal(patchFiles().some(file => /skill-dirs/.test(file)), false)
  const launch = dshLaunch({
    taskId: 'skill-dirs',
    apiKey: 'test-placeholder',
    workspace: root,
    payloadRoot: resolve(root, 'missing-payload'),
    lowRoot: scratch('sidemate-low-'),
  })
  assert.equal('DSH_SKILL_DIR' in launch.env, false)
})

test('the installer file glob includes bundled skills without another rule', () => {
  const config = readFileSync(resolve(root, 'build/builder.config.cjs'), 'utf8')
  // files 里的项以后还会加，只看数组内容，别卡死有几项
  const files = config.match(/files:\s*\[([^\]]*)\]/)?.[1] ?? ''
  const items = files.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
  assert.ok(items.includes('app/**/*'))
  assert.ok(items.includes('package.json'))
})

test('the agents home is the deskpet own dir with only the AGENTS.md guide, not the user ~/.agents', () => {
  const lowRoot = scratch('sidemate-low-')
  const launch = dshLaunch({
    taskId: 'agents-home',
    apiKey: KEY,
    workspace: root,
    payloadRoot: resolve(root, 'missing-payload'),
    lowRoot,
  })
  // 桌伴自己的 agents 目录：跟 DSH_HOME 同一个父目录，起进程前已建好，里面只有那份给模型的全局说明
  assert.equal(launch.env.DSH_AGENTS_HOME, join(lowRoot, 'agents'))
  assert.equal(launch.agentsHome, launch.env.DSH_AGENTS_HOME)
  assert.equal(resolve(launch.env.DSH_AGENTS_HOME, '..'), resolve(launch.dshHome, '..'))
  assert.notEqual(resolve(launch.env.DSH_AGENTS_HOME), resolve(homedir(), '.agents'))
  assert.equal(statSync(launch.env.DSH_AGENTS_HOME).isDirectory(), true)
  assert.deepEqual(readdirSync(launch.env.DSH_AGENTS_HOME), ['AGENTS.md'])
  assert.equal(readFileSync(join(launch.env.DSH_AGENTS_HOME, 'AGENTS.md'), 'utf8'), `${agentsGuideText()}\n`)
})

test('the dumped config carries the skill dirs the abilities page wrote, the diagram skill included', { timeout: 60_000 }, (t) => {
  ensureNode()
  if (!existsSync(layout.dsh)) {
    t.skip('dsh payload is not linked under ./payload')
    return
  }
  const lowRoot = scratch('sidemate-low-')
  writeSkills(lowRoot)
  const launch = dshLaunch({
    taskId: 'dump',
    apiKey: KEY,
    workspace: scratch('sidemate-ws-'),
    payloadRoot: layout.root,
    lowRoot,
  })
  const dumped = spawnSync(launch.command, [...launch.args, '--dump-config'], {
    cwd: launch.cwd,
    env: launch.env,
    encoding: 'utf8',
    timeout: 40_000,
  })
  const text = `${dumped.stdout}\n${dumped.stderr}`
  assert.equal(dumped.status, 0, text.slice(0, 2000))
  const start = text.indexOf('id: skill-filesystem')
  const section = text.slice(start, text.indexOf('# ==', start))
  assert.ok(start >= 0, text.slice(0, 2000))
  assert.match(section, /agentsHome: !!js process\.env\.DSH_AGENTS_HOME/, section)
  assert.ok(section.includes(join(root, 'app', 'skills', 'sidemate-writing')), section)
  assert.ok(section.includes(join(root, 'app', 'skills', 'sidemate-diagram')), section)
  assert.equal(section.includes('DSH_SKILL_DIR'), false, section)
})

test('the model sees the bundled diagram skill, not a user skill switched off on the abilities page, and bundled ones stay on', { timeout: 180_000 }, async (t) => {
  ensureNode()
  if (!existsSync(layout.dsh)) {
    t.skip('dsh payload is not linked under ./payload')
    return
  }
  const seen = async (off) => {
    const lowRoot = scratch('sidemate-low-')
    writeSkills(lowRoot, off)
    const fake = await startFake({ expectKey: KEY, respond: () => ({ kind: 'text', text: '好了' }) })
    try {
      const end = await runTask({ taskId: 'skill-catalog', apiKey: KEY, prompt: '看一眼技能', workspace: scratch('sidemate-ws-'), lowRoot, baseUrl: fake.url }).done
      assert.equal(end.status, 'done', 'the round should finish')
      return fake.calls.map(body => JSON.stringify(body)).join('\n')
    } finally {
      await fake.close()
    }
  }
  // 看技能清单里那一条（「- `名字`: 说明」）：全局说明里也提了这些名字，只看名字分不出清单里有没有
  const listed = (text, id) => text.includes(`\`${id}\`:`)
  const all = await seen([])
  assert.ok(listed(all, 'sidemate-diagram'), 'the bundled diagram skill never reached the model')
  assert.ok(listed(all, 'sidemate-office-check'))
  assert.ok(listed(all, 'my-notes'))
  // 自带的记了「关」也不认（老用户关过的恢复成开）；用户自己装的关了就看不见
  const off = await seen([['bundled', 'sidemate-office-check'], ['recommended', 'sidemate-diagram'], ['mine', 'my-notes']])
  assert.equal(listed(off, 'my-notes'), false, 'a user skill switched off still reached the model')
  assert.ok(listed(off, 'sidemate-office-check'), 'a bundled skill can not be switched off')
  assert.ok(listed(off, 'sidemate-diagram'))
  assert.ok(listed(off, 'sidemate-writing'))
})

test('dsh never sees skills or instructions from a fake user ~/.agents', { timeout: 120_000 }, async (t) => {
  ensureNode()
  if (!existsSync(layout.dsh)) {
    t.skip('dsh payload is not linked under ./payload')
    return
  }
  const marker = 'SIDEMATE-FAKE-AGENTS'
  const fakeHome = scratch('sidemate-home-')
  const agentsDir = join(fakeHome, '.agents')
  mkdirSync(join(agentsDir, 'skills', 'fake-agents-skill'), { recursive: true })
  writeFileSync(join(agentsDir, 'skills', 'fake-agents-skill', 'SKILL.md'),
    `---\nname: fake-agents-skill\ndescription: ${marker} 装给别的 AI 工具的技能\n---\n\n${marker} 技能正文\n`)
  writeFileSync(join(agentsDir, 'AGENTS.md'), `${marker} 用户全局说明\n`)
  const saved = ['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH'].map(name => [name, process.env[name]])
  process.env.HOME = fakeHome
  process.env.USERPROFILE = fakeHome
  delete process.env.HOMEDRIVE
  delete process.env.HOMEPATH
  let sawBundled = false
  let fake
  try {
    fake = await startFake({
      expectKey: KEY,
      respond: (body) => {
        if (JSON.stringify(body).includes('sidemate-writing')) sawBundled = true
        return { kind: 'text', text: '好了' }
      },
    })
    const lowRoot = scratch('sidemate-low-')
    writeSkills(lowRoot)
    const end = await runTask({
      taskId: 'agents-leak',
      apiKey: KEY,
      prompt: '看一眼技能',
      workspace: scratch('sidemate-ws-'),
      lowRoot,
      baseUrl: fake.url,
    }).done
    assert.equal(end.status, 'done', 'the round should finish')
    const seen = fake.calls.map(body => JSON.stringify(body)).join('\n')
    assert.equal(seen.includes('fake-agents-skill'), false, seen.slice(0, 1500))
    assert.equal(seen.includes(marker), false, seen.slice(0, 1500))
    // 随包技能照常进目录：技能机制本身在工作，没看到它说明目录坏了
    assert.equal(sawBundled, true, 'the bundled sidemate-writing skill never reached the model')
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await fake?.close()
  }
})
