# sjtu-campus (`sjtu-canvas-mcp`)

面向 **上海交通大学（SJTU）** 的通用校园 **MCP Server + CLI + Agent Skill** 工具集，一套纯 Node.js 核心代码（零 Electron / 零浏览器依赖）覆盖 7 大校园服务，适配 DeepSeek Harness (`dsh`)、Claude Code、Codex、Cursor、Claude Desktop、pi 等宿主。

## 核心特性

- **默认 jAccount 扫码登录，一次扫码打通全校园**：
  - 纯 HTTP + WebSocket 对接 `jaccount.sjtu.edu.cn`，持久化 `CookieJar`（`0600`）。
  - Canvas 自动签发长期 Personal Access Token 跨月免重扫；交大视频（`v.sjtu.edu.cn`）、教学信息服务网（`i.sjtu.edu.cn`）、研究生教务（`yjs.sjtu.edu.cn`）、交大云盘（`pan.sjtu.edu.cn`）均复用同一份 jAccount SSO 会话静默登录。
- **7 大校园服务全覆盖**：
  - **Canvas (`oc.sjtu.edu.cn`)**：课程、文件树与 S3 下载、作业与评语、成绩、公告/讨论、模块、Wiki、大纲、待办、站内信 + 全量写操作（提交作业、讨论、站内信、日历）。
  - **课堂回放 (`v.sjtu.edu.cn`)**：课程录像、多机位 MP4 下载、AI 语音转写字幕分段读取与批量导出。
  - **教学信息服务网 (`i.sjtu.edu.cn`)**：本科生个人课表（按学期/教学周含官方日期）、考试安排、个人成绩与分项成绩、官方 GPA / 学积分与同年级同专业排名、个人修业进度、培养计划与原版培养方案下载、课程替代对照、全校开课/教学班、官方课程大纲（考核方式/章节/教材）与教学进度。
  - **研究生课表 (`yjs.sjtu.edu.cn`)**：研究生个人课表与周次解析。
  - **教务处通知 (`jwc.sjtu.edu.cn`)**：公开抓取面向学生通知列表、正文 Markdown 与附件链接（无需登录）。
  - **交大云盘 (`pan.sjtu.edu.cn`)**：列目录、查元信息、流式下载、建目录、4MB 分块上传 + SHA-256 校验。
  - **选课社区 (`course.sjtu.plus`)**：API Key 认证，支持搜课程/教师/热门课/评价/评分趋势/个人选课记录，以及发布/编辑/删除评价、投票、关注管理。
- **写操作物理级人工确认守卫**：
  - Canvas、交大云盘、选课社区的所有写操作均强制触发原生弹窗（macOS `osascript` 默认聚焦「取消」）或终端 `yes` / 一次性确认码，模型无法绕过。

## 一句话安装（给 Codex / Claude Code / dsh）

直接对 Codex / Claude Code / dsh 说：

> 帮我安装并配置 https://github.com/Uniseem/sjtu-canvas-mcp ，运行它的 `scripts/install.sh` 一键安装脚本，安装完后帮我执行 `sjtu login` 扫码登录并用 `sjtu status --all` 验证。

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
