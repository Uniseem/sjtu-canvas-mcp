# sjtu-canvas-mcp

覆盖 **上海交通大学 Canvas (`oc.sjtu.edu.cn`) 全量读写能力** 与 **交大课堂回放/AI 字幕 (`v.sjtu.edu.cn`)** 的统一工具集，一套核心代码同时提供 **MCP Server**、**CLI** 和 **Agent Skill**，适配 DeepSeek Harness (`dsh`)、Claude Code、Cursor、Claude Desktop、pi 等宿主。

## 核心特性

- **默认 jAccount 扫码登录，一次扫码长期免重扫**：
  - 纯 HTTP + WebSocket 对接 `jaccount.sjtu.edu.cn`，零浏览器/Playwright 依赖。
  - 首次扫码后自动调用 Canvas `/profile/tokens` 签发长期 Personal Access Token，配合 Cookie 原子持久化与 jAccount SSO 静默续期，彻底解决频繁重扫痛点。
  - 交大视频（`v.sjtu.edu.cn`）通过 Canvas LTI 静默自动登录，无需二次扫码。
- **全量能力覆盖**：
  - Canvas 只读：课程与学期、文件目录树与 S3 安全下载、作业与提交状态/评语、成绩单、公告与讨论（含完整回复树）、课程模块、Wiki 页面、大纲、待办与日历、站内信、本地缓存检索。
  - 课堂回放：本学期课程、录像列表、多机位 MP4 签名直链与下载、AI 语音转写字幕（按时间段分页读取 & 批量导出 `.txt`）。
  - Canvas 写操作：提交作业（文本 / 链接 / 三步文件上传）、作业评语、发/回讨论、发/回站内信、标记已读、创建/删除日历事件。
- **写操作物理级人工确认守卫**：
  - 所有写操作强制弹窗（macOS 原生 `osascript` 对话框，默认聚焦「取消」）或终端输入 `yes` / 一次性确认码，模型无法绕过或自动提交。

## 一句话安装（给 Codex / Claude Code / dsh）

直接对 Codex / Claude Code / dsh 说：

> 帮我安装并配置 https://github.com/Uniseem/sjtu-canvas-mcp ，运行它的 `scripts/install.sh` 一键安装脚本，安装完后帮我执行 `sjtu-canvas login` 扫码登录。

或者直接在终端运行一行命令（自动拉取、编译、安装 CLI + Skill，并自动注册到 Codex / Claude Code MCP）：

```bash
curl -fsSL https://raw.githubusercontent.com/Uniseem/sjtu-canvas-mcp/main/scripts/install.sh | bash
```

## 手动安装与构建

```bash
pnpm install
pnpm build
```

## 快速开始

### 1. CLI 扫码登录与使用

```bash
# 默认 jAccount 扫码登录（自动打开二维码图片，一次扫码长期有效）
node dist/cli/index.js login

# 查看登录状态（含交大视频）
node dist/cli/index.js status --classroom

# 查看本学期课程 / 作业 / 课堂回放字幕
node dist/cli/index.js courses --latest
node dist/cli/index.js classroom courses
node dist/cli/index.js classroom transcript <videoId> --start 0 --end 300
```

### 2. 配置为 MCP Server（`dsh` / Cursor / Claude Desktop / Claude Code）

在宿主 MCP 配置中加入：

```json
{
  "mcpServers": {
    "sjtu-canvas": {
      "command": "node",
      "args": ["/path/to/sjtu-canvas-mcp/dist/mcp/server.js"]
    }
  }
}
```

### 3. 作为 Agent Skill 使用

将 `skills/sjtu-canvas/SKILL.md` 挂载到支持 Skill 的 Agent（如 `dsh` / Claude Code / pi），并全局链接或把 `dist/cli/index.js` 加入 `PATH`（`npm link`）。

## 环境变量（可选）

- `CANVAS_TOKEN`：手动指定 Canvas Personal Access Token（不设则默认使用扫码自动生成的凭据）。
- `SJTU_CANVAS_HOME`：自定义凭据与缓存目录（默认 `~/.sjtu-canvas`）。
- `SJTU_CANVAS_DOWNLOAD_DIR`：自定义课件/视频/字幕默认下载目录（默认 `~/.sjtu-canvas/downloads`）。
- `SJTU_CANVAS_CONFIRM_MODE`：写操作确认模式，`auto`（默认，macOS 优先系统弹窗）/ `tty`（终端输入 `yes`）/ `token`（生成一次性确认码，用户手动执行 `sjtu-canvas confirm <token>`）。
