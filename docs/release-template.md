# 桌伴 x.y.z

## 新增功能

- 一行一件事，用户看得懂的话，不写怎么实现的

## 优化

- 原来就有、这版变好用了的

## 修复

- 原来不对、这版改对了的

<!--
发版说明的标准模板（11-30 定：GitHub Release 和管理台发版只用一份说明）。

- 每发一版写 docs/release-<版本号>.md（中文，必须有）和 docs/release-<版本号>.en.md（英文，有就写）。
  预览版（0.4.2-beta.3 这种）不另写，用正式版那份。
- 第一行「# 桌伴 <版本号>」（英文「# sidemate <版本号>」）；下面只能有「新增功能」「优化」「修复」三段，
  英文对应「New」「Improved」「Fixed」，按这个顺序，用不上的段整段删掉；每段一行一条，以「- 」开头。
  别的标题、段落、链接都不放（test/build/release-notes.test.mjs 会查）。
- 这份进公开仓（build/snapshot.mjs），推 tag 时 GitHub Actions 拿它当 Release 正文（去掉第一行）；
  管理台「发版」从 GitHub Release 拉这份说明，不在管理台另写。
- 桌伴检查更新只看版本号，不拉说明。
-->
