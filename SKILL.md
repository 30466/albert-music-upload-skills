---
name: albert-music-upload
description: Batch upload audio files to abm48.com with automatic metadata extraction, site dedup, and web search fallback for original artist info.
---

# Albert Music Upload

## Overview

批量上传音频文件到 albert-music 网站 (abm48.com)。自动从文件夹结构提取翻唱者和日期，从文件名提取歌名，在网站搜索已有同名词条复用原唱/语种信息，未匹配则联网搜索。

Token 全程由本地脚本管理，**不出现在 LLM 上下文或命令行参数中**，零隐私风险。

## Script Reference

脚本路径: `scripts/abm_upload.mjs`

Token 文件: `~/.abm48_token.json`（自动管理）

| 命令 | 用途 |
|------|------|
| `node abm_upload.mjs scan <dir>` | 递归扫描目录中所有音频文件，按目录分组输出 JSON |
| `node abm_upload.mjs search <title>` | 调用网站搜索接口查找同名歌曲（case-insensitive） |
| `node abm_upload.mjs meta` | 获取可用封面列表、语种列表、状态列表 |
| `node abm_upload.mjs upload '<json>' <audioPath> [coverPath]` | 上传单首歌曲 |
| `node abm_upload.mjs date <folderName>` | 解析时间文件夹，应用 06:00 边界，输出 `YYYYMMDD` |
| `node abm_upload.mjs token-save` | 交互式保存 token（粘贴模式） |
| `node abm_upload.mjs token-status` | 检查 token 有效期，过期自动刷新 |
| `node abm_upload.mjs whoami` | 显示当前登录用户名 |

**注意**: `search`/`meta`/`upload` 命令不再需要传 token，脚本自动从 `~/.abm48_token.json` 读取并管理。

## Workflow

### Step 0: 加载 Skill

阅读本 SKILL.md 获取完整工作流指令。加载后先告知用户已就绪。

### Step 0.5: 检查环境

**1. Node.js**

```bash
node --version
```

| 结果 | 操作 |
|------|------|
| 输出版本号如 `v18.0.0` | ✅ 继续 |
| `command not found: node` | ❌ 引导安装 |

安装指引：
- **macOS**: `brew install node`
- **Linux**: `apt install nodejs` 或 `dnf install nodejs`
- **Windows**: 从 https://nodejs.org 下载 LTS 版本安装

安装后再次运行 `node --version` 确认。

**2. Playwright MCP**

检查当前环境是否有 `playwright_browser_navigate` 等浏览器工具可用。
- **有** → 跳过本步
- **没有** → 告知用户需要安装 Playwright MCP，在终端运行：

  ```bash
  npx @playwright/mcp
  ```

  然后在 opencode.json 的 mcpServers 中配置：

  ```json
  {
    "mcpServers": {
      "@playwright/mcp": {
        "command": "npx",
        "args": ["@playwright/mcp"]
      }
    }
  }
  ```

  配置后重启对话。安装完成后继续后续步骤。

### Step 1: 获取 Token（零上下文暴露）

1. 使用 Playwright 打开浏览器，导航到 `https://abm48.com`
2. 告诉用户：**请在浏览器中登录你的账号，登录完成后通知我**
3. 用户登录后，调用 `playwright_browser_run_code_unsafe` 执行以下代码：

```js
async (page) => {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const accessToken = await page.evaluate(() => localStorage.getItem('access_token'));
  const refreshToken = await page.evaluate(() => localStorage.getItem('refresh_token'));
  const tokenFile = path.join(os.homedir(), '.abm48_token.json');
  fs.writeFileSync(tokenFile, JSON.stringify({
    access_token: accessToken,
    refresh_token: refreshToken,
    updated_at: Date.now()
  }, null, 2));
  return 'Token saved to ' + tokenFile;
}
```

4. 你只会看到返回的 `"Token saved to /Users/xxx/.abm48_token.json"`，**token 值永不进入对话上下文**

**备用方案**（若 Playwright 不可用）：让用户在终端运行：
```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs token-save
```
然后从浏览器 Console 复制粘贴 `access_token` 和 `refresh_token`。

### Step 2: 扫描音频文件并展示目录结构

```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs scan /Users/cbj/Documents/48
```

展示结果给用户，按目录分组列出，例如：

```
📁 谭思慧/
├── 2026-06-14~00.07.51/
│   ├── Let Me Down Slowly.mp3
│   ├── stay.mp3
│   ├── 可可托海的牧羊人.mp3
│   ├── 太阳与地球.mp3
│   └── 行走的鱼.mp3
├── 2026-06-19~23.13.57/    (仅弹幕分析，无音频)
├── 2026-06-21~23.59.26/
...
📁 minilive/
├── river.mp3
├── 你曾是少年.mp3
...
```

**告诉用户哪些文件夹有音频文件，让用户决定哪些不需要处理。**

用户确认后，对需要处理的文件进入下一步。

### Step 3: 推荐分批上传

如果扫描结果包含多个文件夹/演唱者/时间批次，**推荐分批次上传**：

> 检测到多个时间批次/文件夹。**推荐分批次上传**，这样更安全更保险——如果一次上传全部文件，一旦中间某个文件出错可能需要全部重新排查处理。

问用户选择哪种方式：
- **分批上传（推荐）** → 每次处理一个时间/文件夹批次，逐个确认，更安全
- **一次全部上传** → 所有文件一次性处理

用户确认方式后，按选定的范围处理。分批模式下，问"先处理哪一批？"（如"先处理谭思慧 6月14号的"）。剩余文件留到后续批次。

每个批次执行一次以下 Step 4~6 流程。

### Step 4: 逐首收集元数据（本步仅收集，不上传）

对当前批次中的每首歌曲，按以下子步骤收集元数据（**注意：本步不执行上传，所有数据收集完毕后会在 Step 5 汇总确认**）：

#### 4a. 提取基础信息

- **歌曲标题** = 文件名去掉扩展名
- **翻唱者** = 上层目录的人名（如 `谭思慧`）
- **日期** = 时间文件夹名

```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs date "2026-06-14~00.07.51"
```

输出 `YYYYMMDD` 格式的 `cover_date`。

**06:00 边界规则**：
- 文件夹 `2026-06-14~00.07.51` → 时间为凌晨 00:07，< 06:00 → 归档前一日 → `20260613`
- 文件夹 `2026-06-14~23.14.59` → 时间为 23:14，>= 06:00 → 当天 → `20260614`
- 文件夹 `2026-06-21~23.59.26` → 23:59 > 06:00 → 当天 → `20260621`

**⚠️ 无法提取时的处理**：如果以上三项中任何一项无法从文件路径自动提取（如文件位于根目录、文件名不是歌名格式等），**必须主动询问用户**：

- **歌名不明** → 问："这首歌的歌名是什么？"
- **翻唱者不明** → 问："这首歌是谁翻唱的？"
- **日期不明** → 问："这首歌的翻唱日期是什么？（YYYY-MM-DD 格式）"

不要跳过或猜测，获取后再继续后续步骤。

#### 4b. 搜网站查重 + 标记来源

```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs search "<song_title>"
```

脚本返回 `matched`（精确 case-insensitive 匹配）和 `all`（模糊匹配）。无需传 token，脚本自动读取本地 token。

**关键：同时记录 `original_artist_source`**，该字段会在 Step 5 汇总表中展示来源。

- **有精确匹配**：
  - 检查所有 `matched` 条目的 `original_artists`：
    - **全部一致** → 直接复用该原唱，不询问。标记 `original_artist_source = "网站搜索"`
    - **存在不一致**（同名但原唱不同）→ 列出不同版本让用户选择，用户选定后标记 `original_artist_source = "网站搜索"`
  - 复用字段：`language_name`、`song_type`
  - 如果翻唱者字段与文件夹名不同，记录差异后续询问
- **无精确匹配**：
  - 联网搜索：搜索 `"<song_title>" 原唱` 确定原唱者和语种
  - 标记 `original_artist_source = "联网搜索"`
  - 默认 `song_type` = `翻唱`
  - 语种从网站列表选择：`国语歌(河外)`、`日语歌`、`河曲`、`粤语歌`、`英语歌`、`韩语歌`
  - 如果是新语种（如泰语、法语等），直接使用语种名称（网站支持新增）

**如果用户在任何环节直接提供了原创者信息**（如用户说"这首原唱是XXX"），则标记 `original_artist_source = "用户提供"`。

#### 4c. 确认翻唱者

如果从文件夹名确定了翻唱者为某人（单人），**主动问用户**：

> 翻唱者是否为单人：**[翻唱者名]**？

- 用户确认 → 单人，使用该名字
- 用户否决 → 询问多人翻唱的具体名单，使用中英文分号分隔（如 `谭思慧；陈珂` 或 `谭思慧; 陈珂`）

**多人翻唱**：用户主动说明此类特殊情况。但如果未说明且文件夹名为单人，按上一条确认。

#### 4d. 获取状态和封面元数据

先获取一次元数据（可缓存供整批使用）：

```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs meta
```

返回：
- `covers`：已有封面路径列表（如 `/static/covers/tansihui.jpg`）
- `languages`：语种列表
- `statuses`：状态列表

#### 4e. 询问批量参数

**对整批的第一首歌**，先问：

> 这批所有歌都用同一个状态和封面吗？

- 是 → 问一次状态和封面，整批统一
- 否 → 每首各自问

**状态**：先展示 `/api/statuses` 列表让用户选择，用户也可以输入新的状态名称（如 `巡演` 不在列表中也可直接使用，后端会自动新增）。

**封面**：让用户二选一：
- **使用已有封面**：从 `/api/covers` 列表中选一个路径
- **上传新封面**：用户提供本地图片路径 → `cover_art_url = "new_upload"`，上传时附带 `coverFile`

当前批次中所有歌曲的元数据收集完毕后，进入 Step 5。

### Step 5: 本批上传前汇总确认

在**本批次所有歌曲的元数据都收集完毕**后、执行任何 upload 命令之前，**必须**展示汇总表供用户确认。

表格格式：

```
+----+------------------------------+----------------------+----------+----------+------+--------------+
| #  | 文件路径                     | 歌名                | 翻唱者   | 原创者   | 语种 | 原创者来源   |
+----+------------------------------+----------------------+----------+----------+------+--------------+
| 1  | 谭思慧/2026-06-14~/Let Me... | Let Me Down Slowly   | 谭思慧   | 周杰伦   | 国语  | 网站搜索     |
| 2  | minilive/river.mp3           | river                | minilive | XXX      | 英语  | 联网搜索     |
+----+------------------------------+----------------------+----------+----------+------+--------------+
```

**原创者来源**列的值：
| 值 | 含义 |
|----|------|
| `用户提供` | 用户直接告知的原创者 |
| `网站搜索` | 网站已有同名词条，复用了网站上的原唱信息 |
| `联网搜索` | 网站上无匹配，通过联网搜索查到的原唱信息 |

展示后，明确告知用户：

> 以上是本批所有歌曲的完整元数据。请仔细检查每一列，**尤其是原创者是否准确**。如有错误请指出需要修改的条目和字段，我会修正。确认无误后，回复"**确认上传**"开始上传。

**用户修正流程**：
- 用户指出某条有误 → 修改对应字段，必要时重新搜索
- 修改后重新展示更新后的汇总表，再次确认
- 循环直到用户确认无误

### Step 6: 确认后执行上传

用户确认后，遍历本批次所有歌曲，逐条执行 upload 命令：

```bash
node /Users/cbj/Documents/48/skills/albert-music-upload/scripts/abm_upload.mjs upload \
  '{"title":"晴天","cover_artists":"谭思慧","original_artists":"周杰伦","language":"国语歌(河外)","status":"直播","cover_date":"20250613","song_type":"翻唱","cover_art_url":"/static/covers/tansihui.jpg"}' \
  /path/to/audio.mp3 \
  [/path/to/cover.jpg]
```

若无需上传新封面则不传 `coverPath` 参数。无需传 token，脚本自动读取本地 token。

**构造 JSON 字段规则**：
- `cover_artists` 和 `original_artists` 中的多人名单必须使用英文分号 `;` 或中文分号 `；` 分隔；推荐统一输出英文分号加空格，例如 `陈珂; 谭思慧`
- 先 trim 每个名字再拼接；不要使用英文逗号、中文逗号或空格作为歌手分隔符
- 如果用户提供的是逗号分隔名单，先将其规范化为分号格式后再上传

每首上传后报告结果。所有上传完毕后进入 Step 7。

### Step 7: 进入下一批

当批次上传完成后，问用户是否继续处理其他批次。

- **是** → 返回 Step 3，让用户选择下一批
- **否** → 输出全部完成汇总

全部完成后输出最终汇总。

## API 字段映射

| 上传字段 | 来源 |
|----------|------|
| `title` | 文件名去扩展名 |
| `cover_artists` | 文件夹名（需确认）或用户指定，多人使用英文分号 `;` 或中文分号 `；` 分隔 |
| `original_artists` | 网站查重复用 or 联网搜索 |
| `language` | 网站查重复用 or 联网搜索后从语种列表选择 |
| `status` | 用户从 `/api/statuses` 选择或输入新值 |
| `cover_date` | `/api/date` 命令输出（06:00 边界） |
| `song_type` | 默认 `翻唱`，网站查重命中则复用 |
| `cover_art_url` | `"new_upload"` 或已有封面路径 |
| `uploader_username` | 可选，不填则脚本自动从当前登录用户获取 |

## 注意

- 上传后歌曲进入审核队列，不会立即出现在公开列表
- 多人翻唱或多人原唱名单用英文分号 `;` 或中文分号 `；` 分隔；上传前不得使用逗号或空格拼接多人名单
- Token 存储在 `~/.abm48_token.json`，自动续期，30 天免登录
- 脚本依赖 Node.js 18+（原生 fetch + FormData + Blob）
