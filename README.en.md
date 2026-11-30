<p align="center">
  <img src="docs/images/icon.png" width="96" height="96" alt="sidemate icon">
</p>

<h1 align="center">sidemate (桌伴)</h1>

<p align="center">
  A small helper that sits at the top of your Windows screen. Drop files on it, say what you need, and it hands back a finished Word, PowerPoint or Excel file.
</p>

<p align="center">
  <a href="https://github.com/deskware-team/sidemate/releases"><img src="https://img.shields.io/github/v/release/deskware-team/sidemate?include_prereleases&sort=semver&label=release&color=22201c" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-22201c" alt="Platform: Windows 10 / 11">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22201c" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://github.com/deskware-team/sidemate/releases">Download</a> ·
  <a href="https://deskware.cn/sidemate">Website</a> ·
  <a href="README.md">中文</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="560" alt="The island at the top of the screen with the task window below it: a meeting note turned into a Word notice, with a result card in the conversation">
</p>

sidemate is developed on DeepSeek Harness. It sits at the top edge of the screen and normally shows nothing but a pair of eyes; click it to open the task window, right-click it for news and settings. The interface is in Chinese.

## What it does

- **Drop files, say a sentence, get a document**: drop Word, Excel or PDF files on the island and say what you want. It reads them, writes the result and hands back a Word, PowerPoint or Excel file. It does not make up times, places or numbers that are not in your materials; it writes "TBD" and tells you instead.
- **Task window**: add a message while it works; each result is a card in the conversation that you can preview, save elsewhere or drag to the desktop; type again to keep refining.
- **Preview**: read Word, PowerPoint, PDF, Excel, image and web files inside sidemate, with zoom and "Save as".
- **Visuals in the conversation**: charts, flowcharts and formulas show up right in the reply; right-click a chart to save it as an image.
- **Skills and MCP**: import a skill folder or .zip, or ask for a skill in a conversation (it shows a confirmation card and installs only after you click). For MCP, paste the standard `mcpServers` config your provider gives you, including streamableHttp and headers; "Test" and "Save" are separate, so you can save even if the test fails.
- **Scheduled news**: for each topic, say in one sentence what you want to read and when; up to 5 topics. At that time it searches and reads the original pages itself, and every item links to a page it actually opened. You can turn the result into a Word file.
- **Usage**: how much you used each month for the last 6 months, split into cached input, uncached input and output, and by model.
- **Display**: four text sizes and three island sizes.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/task-steer.png" alt="Task window: a message added while it works; the status line shows which sheet it is reading">
      <br><b>Add a message mid-task</b><br>No need to wait until it finishes; say it and it changes course.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/task-chart.png" alt="Task window: a bar chart, a formula and a flowchart in the reply">
      <br><b>Charts right in the conversation</b><br>Bar, line and pie charts, flowcharts and formulas, with numbers taken from your materials and their source noted.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/settings-caps.png" alt="Settings · Abilities: skills, web search, MCP">
      <br><b>Skills, web and MCP</b><br>Built-in writing and pre-delivery check skills, plus a recommended flowchart skill. Web search follows your default model.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/settings-mcp.png" alt="Add MCP: after pasting an mcpServers config, name, URL and headers are filled in">
      <br><b>Add MCP by pasting a config</b><br>A whole block or a single entry both work; name, URL and headers are filled in for you.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/settings-news.png" alt="Settings · News: two topics, each with a sentence and a time">
      <br><b>Scheduled news</b><br>One sentence for what you want; every day, workdays or Mondays, at the time you pick.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/settings-usage.png" alt="Settings · Usage: bars for the last 6 months and this month's breakdown">
      <br><b>Usage</b><br>Monthly totals, breakdown, per-model split, and the last 10 tasks.
    </td>
  </tr>
</table>

## Getting started

1. **Install**: download `sidemate-setup-<version>.exe` from [Releases](https://github.com/deskware-team/sidemate/releases) and run it. The installer is not signed, so when Windows warns you, click "More info" and then "Run anyway".
2. **Pick a model**: on first launch sidemate asks how you want to use a model: paste a DeepSeek API key and click "Test connection", enter a sidemate pass trial code, or set up another model yourself. See the next section.
3. **Start working**: drop files on the island at the top of the screen, or click it to open the task window and type as if sending a message. Finished files appear in the conversation.

## Which model to use

| | DeepSeek (recommended) | sidemate pass | Your own setup |
| --- | --- | --- | --- |
| What you need | A DeepSeek API key | A 16-character trial code | Endpoint address, key and model ID |
| Cost | You pay DeepSeek for what you use | No paid plans; you use the code's quota, which refills weekly or monthly | You pay that provider |
| Where requests go | Straight from your computer to DeepSeek | Through sidemate's servers to DeepSeek | Straight from your computer to that provider |

- **DeepSeek**: sidemate is built on DeepSeek Harness and works best with DeepSeek. Get an API key from the [DeepSeek platform](https://platform.deepseek.com/); it needs identity verification and a balance.
- **sidemate pass**: a model channel provided by sidemate that calls the DeepSeek Flash model on the DeepSeek open platform. A trial code is 16 letters and digits; type the four groups from the card into the four boxes. One code can be bound to up to 5 computers. Signing in with the WeChat mini program will be switched on from the server later, with no new version to install. The rules are in the "sidemate pass Terms of Use" in the app.
- **Your own setup**: any service compatible with the OpenAI or Anthropic API format; enter the address, key and model ID.

You change the default model under Settings > Models, not in the task window.

<p align="center">
  <img src="docs/images/settings-models.png" width="560" alt="Settings · Models: DeepSeek, sidemate pass and a custom model">
</p>

## Privacy

- Your keys, files and conversations are stored on your own computer.
- With DeepSeek or your own setup, content goes straight from your computer to that service and does not pass through our servers.
- With the sidemate pass, content is relayed through sidemate's servers to DeepSeek. The servers keep only usage statistics and the records the law requires (such as the time, usage, device and network address of each request); for a request blocked by content-safety review, the content and handling record of that request are kept as well; these records are kept for 6 months. Each request carries this computer's device ID (generated at random when installed), computer name and sidemate version.
- **Check for updates automatically**: on by default. Once a day sidemate asks whether there is a new version, sending only the version number. It only tells you; it never downloads or installs anything by itself.
- **Share usage statistics**: on by default. With the daily check (and when you click "Check for updates" yourself) sidemate also sends the device ID, daily usage (input, cached input and output, number of tasks and searches, split by model) and how many skills and external tool services are installed. It never sends task names, conversations or file contents, nor the names of skills or services.
- Both switches are under Settings > About. With both off and the sidemate pass not in use, sidemate does not contact our servers.
- Answers are generated by AI and can be wrong. Every answer in the task window carries a label saying so; please check before you use it.

The full text is in [PRIVACY.en.md](PRIVACY.en.md).

<p align="center">
  <img src="docs/images/settings-about.png" width="560" alt="Settings · About: the automatic update check and usage statistics switches">
</p>

## Upgrading

- **From 0.4.0 to 0.4.1**: just install the new version; there is no need to uninstall first. Your keys, conversations, news, skills and MCP servers carry over. The third-party model route built into 0.4.0 is gone in 0.4.1: if it was your default model, the upgrade switches you to the sidemate pass (if you are signed in) or DeepSeek; if neither is set up, sidemate asks you to pick a model when it opens. After the upgrade, "Check for updates automatically" and "Share usage statistics" are on; you can turn them off under Settings > About.
- **From 0.3 to 0.4**: just install the new version; your API key, conversations, news and settings carry over.
- **From 0.2 to 0.3**: 0.3 does not read 0.2's API key or records, so paste your API key again; 0.2's files are still in `C:\Users\<your user name>\桌伴`.

For what changed in each version, see [Releases](https://github.com/deskware-team/sidemate/releases) and the release notes in [docs](docs).

## FAQ

**Windows says it protected my PC and won't run the installer.**
The installer is not signed. Click "More info", then "Run anyway". Each installer on the Releases page comes with a `.sha256` file you can use to check your download.

**Is there a Mac version?**
Not yet. sidemate has been tested only on Windows 10 / 11. Mac and Linux versions are planned for 0.6.

**Where are the finished files?**
On the result card in the conversation: "Preview" opens it, "Save as" copies it wherever you like, or drag the card to the desktop. Right-click the card for "Show in folder".

**Does uninstalling delete my files?**
Not by default. The uninstaller has one option, unticked by default, to also delete all configuration and records; leave it unticked to remove only the program and keep your conversations and files. Uninstalling does not delete your sidemate pass account.

## Licence and trademarks

sidemate's own source code in this repository is released under the MIT License; see [LICENSE](LICENSE). That licence does not apply to third-party components. sidemate is developed on DeepSeek Harness (copyright DeepSeek, MIT License); DeepSeek Harness and the other third-party components shipped with sidemate are distributed under their own licences, listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

The names DeepSeek, DeepSeek Harness and related marks belong to their respective owners. sidemate is an independently developed, unofficial project with no affiliation, cooperation, authorisation or endorsement from those owners; this document mentions those names only to identify the open-source components sidemate uses or the third-party services it is compatible with.

## Security and contact

Please report security problems by email to hello@deskware.cn instead of opening a public issue; see [SECURITY.md](SECURITY.md). Other questions and suggestions are welcome at the same address, or visit the [website](https://deskware.cn/sidemate).
