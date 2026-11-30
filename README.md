<p align="center">
  <img src="docs/images/icon.png" width="96" height="96" alt="桌伴图标">
</p>

<h1 align="center">桌伴 sidemate</h1>

<p align="center">
  待在 Windows 屏幕顶上的小帮手。把文件拖给它，说一句要做什么，它把写好的 Word、PPT、Excel 交给你。
</p>

<p align="center">
  <a href="https://github.com/deskware-team/sidemate/releases"><img src="https://img.shields.io/github/v/release/deskware-team/sidemate?include_prereleases&sort=semver&label=%E7%89%88%E6%9C%AC&color=22201c" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%2010%20%7C%2011-22201c" alt="平台：Windows 10 / 11">
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-22201c" alt="许可：MIT"></a>
</p>

<p align="center">
  <a href="https://github.com/deskware-team/sidemate/releases">下载</a> ·
  <a href="https://deskware.cn/sidemate">官网</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="560" alt="屏幕顶上的小岛和它下面的任务窗：把会议纪要整理成一份 Word 通知，对话里出一张成品卡">
</p>

桌伴基于 DeepSeek Harness 开发。它贴在屏幕顶边，平时只露一双眼睛；点它打开任务窗，右键它看新闻、开设置。

## 它能做什么

- **拖文件，说一句，拿成品**：把 Word、Excel、PDF 拖到小岛上，说要做什么。它读完写好，交回 Word、PPT、Excel。材料里没有的时间、地点、数字不编，缺了写「待定」，并告诉你。
- **任务窗**：干到一半能插话；成品在对话里是一张卡，能预览、另存为、直接拖到桌面；做完了再说一句接着改。
- **预览**：Word、PPT、PDF、Excel、图片和网页，在桌伴里直接看，能缩放、另存为。
- **对话里的图**：统计图、流程图和公式直接显示在回话里，图上右键能另存为图片。
- **技能和 MCP**：导入技能文件夹或 .zip，也能在对话里让它找技能，先给你看确认卡，你点了才装。MCP 直接贴服务商给的 `mcpServers` 配置，支持 streamableHttp 和请求头；「测试」「保存」分开，测不通也能先存下。
- **定时新闻**：每个主题说一句想看什么、几点出，最多订 5 个。到点它自己去搜、去读原文，每条都带它打开过的链接，能接着转成 Word。
- **用量**：最近 6 个月每月用了多少，缓存命中、没命中和输出各占多少，按模型分开。
- **显示**：字号四档，小岛大小三档。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/task-steer.png" alt="任务窗：干活中插了一句，状态行写着正在读哪份表">
      <br><b>干到一半插一句</b><br>不用等它做完，想到什么直接说，它接着改方向。
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/task-chart.png" alt="任务窗：回话里有一张柱状图、一个公式和一张流程图">
      <br><b>图直接画在对话里</b><br>柱状图、折线图、饼图、流程图和公式，数字照材料来，标明出处。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/settings-caps.png" alt="设置 · 能力：技能列表、联网搜索、MCP">
      <br><b>技能、联网和 MCP</b><br>自带「写材料」「交付前自查」，推荐装「画流程图」。联网搜索跟着默认模型走。
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/settings-mcp.png" alt="添加 MCP：贴一段 mcpServers 配置后自动填好名称、网址和请求头">
      <br><b>贴一段配置就能加 MCP</b><br>整段或其中一条都认，名称、网址、请求头自动填好。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/settings-news.png" alt="设置 · 新闻：两个订阅主题，各自一句话和出的时间">
      <br><b>定时新闻</b><br>一句话说想看什么，选每天、工作日或每周一，几点出一份。
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/settings-usage.png" alt="设置 · 用量：最近 6 个月的柱子和这个月的组成">
      <br><b>用量</b><br>每月合计、组成、按模型分，最近 10 个任务各用了多少。
    </td>
  </tr>
</table>

## 开始用

1. **安装**：从 [Releases](https://github.com/deskware-team/sidemate/releases) 下载 `sidemate-setup-<版本号>.exe`，双击安装。安装包没有签名，Windows 弹出提示时，点「更多信息」，再点「仍要运行」。
2. **选模型**：第一次打开会请你选怎么用模型：贴上 DeepSeek 的 API key 点「测试连接」，或者输入桌伴通行证的体验码，也可以自己配置。怎么选见下一节。
3. **开始干活**：把文件拖到屏幕顶上的小岛上，或者点它打开任务窗，像发消息一样说一句。做好的文件就在对话里。

## 选哪个模型

| | DeepSeek（推荐） | 桌伴通行证 | 自己配置 |
| --- | --- | --- | --- |
| 要准备什么 | DeepSeek 的 API key | 16 位体验码 | 接口地址、密钥、模型 ID |
| 费用 | 你按用量付给 DeepSeek | 没有付费服务，按体验码的额度用，额度按周或按月回满 | 你付给那家服务 |
| 内容发到哪 | 从你的电脑直接发给 DeepSeek | 经 sidemate 的服务器转给 DeepSeek | 从你的电脑直接发给那家服务 |

- **DeepSeek**：桌伴基于 DeepSeek Harness，跟 DeepSeek 配合得最好。API key 在 [DeepSeek 开放平台](https://platform.deepseek.com/) 申请，需要实名认证并充值。
- **桌伴通行证**：sidemate 提供的模型通道，调用 DeepSeek 开放平台的 DeepSeek Flash 模型。体验码是 16 位字母和数字，照卡上的四组输进四个格子；一个体验码最多绑 5 台电脑。以后还能用微信小程序登录，到时从服务器打开，不用装新版。使用规则见程序里的《桌伴通行证使用须知》。
- **自己配置**：兼容 OpenAI 或 Anthropic 接口格式的服务都行，填地址、密钥和模型 ID。

默认模型在「设置 · 模型」里换，任务窗里不换。

<p align="center">
  <img src="docs/images/settings-models.png" width="560" alt="设置 · 模型：DeepSeek、桌伴通行证、自己配置三块">
</p>

## 隐私

- 密钥、文件和对话都存在你自己的电脑上。
- 用 DeepSeek 或自己配置的模型：内容从你的电脑直接发给那家服务，不经过我们的服务器。
- 用桌伴通行证：内容经 sidemate 的服务器转给 DeepSeek。服务器只留用量统计和法律要求留存的记录（每次请求的时间、用量、设备和网络地址等），被内容安全审核拦下的请求另留那一次的内容和处置记录，都保存 6 个月。每次请求会带上这台电脑的设备编号（安装时随机生成）、电脑名称和桌伴版本号。
- **自动检查更新**：默认开，每天问一次有没有新版本，只发版本号；只提醒，不自动下载安装。
- **同意分享统计数据**：默认开。随每天那次检查（和你手动点「检查更新」时）一起发：设备编号、每天的用量（输入、命中缓存的输入、输出，任务和搜索次数，按模型分开），以及装了几个技能、几个外部工具服务。不含任务名、对话和文件内容，也不含技能和服务的名字。
- 这两项都在「设置 · 关于」里关。都关掉、又不用桌伴通行证，桌伴就不连我们的服务器。
- 回答由 AI 生成，可能有错。任务窗每次回答下面都有一行标注，用之前请自己核对。

完整说明见 [PRIVACY.md](PRIVACY.md)。

<p align="center">
  <img src="docs/images/settings-about.png" width="560" alt="设置 · 关于：自动检查更新和同意分享统计数据两个开关">
</p>

## 升级

- **从 0.4.0 升到 0.4.1**：直接装新版，不用先卸载；密钥、对话、新闻、技能和 MCP 都接着用。0.4.0 内置的第三方模型线路在 0.4.1 去掉了：默认模型是它的，升级后换成桌伴通行证（登录了的话）或 DeepSeek；两样都没配，打开时会请你重新选一个模型。升级后「自动检查更新」和「同意分享统计数据」是开着的，不想要可以在「设置 · 关于」里关掉。
- **从 0.3 升到 0.4**：直接装新版，API key、对话、新闻和设置都接着用。
- **从 0.2 升到 0.3**：0.3 不读 0.2 的 API key 和记录，要重新贴一次 API key；0.2 的文件还在 `C:\Users\<你的用户名>\桌伴` 里。

每一版具体改了什么，见 [Releases](https://github.com/deskware-team/sidemate/releases) 和 [docs](docs) 里的发版说明。

## 常见问题

**Windows 说「已保护你的电脑」，装不上？**
安装包没有签名，点「更多信息」，再点「仍要运行」。Releases 里每个安装包旁边有一份 `.sha256`，可以拿来核对下载的文件。

**支持 Mac 吗？**
现在还不支持，只在 Windows 10 / 11 上测过。Mac 和 Linux 版计划在 0.6 做。

**做好的文件在哪？**
在对话里那张成品卡上：点「预览」直接看，点「另存为」存到你想放的地方，也可以直接拖到桌面。右键还有「在文件夹里显示」。

**卸载会删掉我的文件吗？**
默认不会。卸载时有一项默认不勾的「同时删除全部配置和记录」，不勾就只删程序，对话和文件都留着。卸载不会注销桌伴通行证的账户。

## 许可与商标

本仓库中桌伴自身的源代码依照 MIT 许可发布，见 [LICENSE](LICENSE)；该许可不适用于第三方组件。桌伴基于 DeepSeek Harness（著作权人 DeepSeek，MIT 许可）开发，随包分发的 DeepSeek Harness 及其他第三方组件按其各自的许可协议分发，见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。

DeepSeek、DeepSeek Harness 等名称及相关标识归其各自权利人所有。桌伴是独立开发的非官方项目，与上述权利人不存在隶属、合作、授权或背书关系；本文提及上述名称，仅用于说明所使用的开源组件或所兼容的第三方服务。

## 安全问题与联系

发现安全问题请发邮件到 hello@deskware.cn，不要开公开 issue，详见 [SECURITY.md](SECURITY.md)。别的问题和建议也可以发到这个邮箱，或者看看 [官网](https://deskware.cn/sidemate)。
