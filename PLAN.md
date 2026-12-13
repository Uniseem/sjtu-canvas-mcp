# SJTU Canvas & 课堂回放全功能工具（MCP + CLI + Skill）实施计划

> 目标：打造一套覆盖 **交大 Canvas（`oc.sjtu.edu.cn`）全量读写能力** 与 **交大课堂回放/AI 字幕（`v.sjtu.edu.cn`）** 的纯 Node.js/TypeScript 工具集，默认采用 **jAccount 扫码登录**，以 **一核双壳（Core + MCP + CLI/Skill）** 形态同时适配 DeepSeek Harness（`dsh`）、Claude Code、Cursor、Claude Desktop、pi 等所有主流 Agent 宿主。

---

## 一、整体架构

```text
sjtu-canvas/
├── PLAN.md
├── package.json
├── tsconfig.json
├── src/
│   ├── core/
│   │   ├── config.ts          # 本机数据目录 (~/.sjtu-canvas/)、配置与安全路径工具
│   │   ├── store.ts           # CookieJar 持久化 (0600)、元数据缓存、下载目录管理
│   │   ├── jaccount-qr.ts     # 纯 HTTP + WebSocket jAccount 扫码登录引擎
│   │   ├── auth.ts            # 统一认证层（默认扫码 Session + CSRF，兼容 Access Token）
│   │   ├── canvas-read.ts     # Canvas 全量只读 API（含分页、目录树、S3 安全下载）
│   │   ├── canvas-write.ts    # Canvas 全量写 API（作业提交/文件上传、讨论、站内信、日历等）
│   │   ├── classroom.ts       # 交大视频 v.sjtu.edu.cn（SSO/LTI 自动登录、录像、多机位、AI 字幕）
│   │   ├── confirm.ts         # 写操作强制人工确认守卫（原生弹窗 / 终端交互 / 两阶段令牌）
│   │   └── format.ts          # HTML -> Markdown 清洗、字幕时间戳格式化、安全文件名
│   ├── mcp/
│   │   └── server.ts          # MCP Server (stdio)，聚合型工具 (~15 个)，大文件落盘返回路径
│   └── cli/
│       └── index.ts           # CLI 入口（支持 JSON 输出，方便人用 & Agent Skill 调用）
├── skills/
│   └── sjtu-canvas/
│       └── SKILL.md           # 给终端型 Agent（dsh / Claude Code / pi）的 Skill 文档
└── tests/
    ├── canvas.test.ts         # Canvas 分页、状态判定、S3 重定向、HTML 转 Markdown 单测
    ├── classroom.test.ts      # 字幕解析、分页、LTI/SSO 跳转单测
    └── confirm.test.ts        # 写操作拦截、超时失效、防绕过单测
```

---

## 二、认证设计：默认 jAccount 扫码登录

### 1. 纯 HTTP + WebSocket 扫码流程（零浏览器依赖）
经实测 `oc.sjtu.edu.cn/login/openid_connect` 跳转链路：
1. `GET https://oc.sjtu.edu.cn/login/openid_connect`（携带 CookieJar 跟随跳转至 `jaccount.sjtu.edu.cn/jaccount/jalogin?...`），从登录页 HTML 提取 `uuid`。
2. 建立 WebSocket：`wss://jaccount.sjtu.edu.cn/jaccount/sub/<uuid>`（携带 `jaccount` 的 `JSESSIONID`）。
3. 连接建立后发送 `{ "type": "UPDATE_QR_CODE" }`（每 60s 刷新一次）。
4. 收到 `{ "type": "UPDATE_QR_CODE", "payload": { "ts", "sig" } }`：
   - 拉取官方二维码图片 `https://jaccount.sjtu.edu.cn/jaccount/qrcode?uuid=<uuid>&ts=<ts>&sig=<sig>`，保存到本机临时路径。
   - **CLI 模式**：保存 PNG + 自动调用系统打开图片（macOS `open`），并同时在终端提示扫码。
   - **MCP 模式**：支持两步扫码（`auth_login_start` 返回二维码图片 `image/png` + 本地路径 + `sessionId`，`auth_login_wait` 阻塞等待扫码完成），或直接拉起本机二维码窗口等待确认。
5. 用户用「交我办 / 微信」扫码确认后，WebSocket 推送 `{ "type": "LOGIN" }`。
6. 请求 `GET https://jaccount.sjtu.edu.cn/jaccount/expresslogin?uuid=<uuid>` 并跟随重定向回到 `https://oc.sjtu.edu.cn/login/oauth2/callback`，自动落盘：
   - `oc.sjtu.edu.cn` 的 `_normandy_session` + `_csrf_token`（用于 Canvas 读写 API）；
   - `jaccount.sjtu.edu.cn` 的 SSO Cookie（用于无感续期 & 免密登录交大视频）。

### 2. 解决「频繁重扫」：一次扫码，长期免登（三层保活机制）
为彻底避免“隔几小时或每次调用都要重新扫码”，登录与保活严格按三层优先级运作：
1. **第一层（核心）：扫码成功后自动换取长期 Canvas Access Token**
   - 首次扫码拿到 `oc.sjtu.edu.cn` 会话 Cookie + `_csrf_token` 后，立即自动调用 Canvas 内置接口 `POST https://oc.sjtu.edu.cn/profile/tokens`（`purpose: "sjtu-canvas-mcp"`，不设过期时间）签发一枚**长期 Personal Access Token** 并安全落盘。
   - 此后所有 Canvas 读写接口默认走 `Authorization: Bearer <token>`，**跨重启、跨月长期有效，彻底摆脱短命网页 Cookie**。
2. **第二层：交大视频（`v.sjtu.edu.cn`）永久无感续登**
   - `v.sjtu.edu.cn` 会话过期时，不提示扫码，而是后台自动用长期 Canvas Token 走 LTI 链路（`/api/v1/courses/:id/tabs` → 课堂视频 tab → `/login/session_token` → 自动提交 `#tool_form` 拿 `jwt_token` → 调 `/authority/me` 换新 Cookie）并落盘，全程静默完成。
3. **第三层（兜底）：Cookie 原子持久化 + jAccount SSO 静默续期**
   - 若某天学校限制了自动签发 Token，则退回使用持久化 CookieJar（每次响应有 `Set-Cookie` 都原子写盘 `tmp + rename`，CLI 与 MCP 共享最新会话）；
   - Session 失效时先静默请求 `/login/openid_connect` 尝试用 `jaccount` Cookie 自动续期；
   - **只有当长期 Token 失效、Session 失效且 SSO 静默续期全部失败时**，才提示用户重新扫码。
   - 并发请求共用同一把 `authRefreshLock`，避免同时弹出多个二维码。
   - 同时保留手动 `CANVAS_TOKEN` 环境变量作为备选。

### 3. 安全存储
- CookieJar 与可选 Token 保存在 `~/.sjtu-canvas/credentials.json`（文件权限强制 `0600`），绝不输出到 stdout 或暴露给模型上下文。

---

## 三、全量能力清单

### A. Canvas 只读能力（`src/core/canvas-read.ts`）
| 模块 | Canvas API | 说明 |
| :--- | :--- | :--- |
| 用户信息 | `GET /api/v1/users/self/profile` | 校验登录态、获取姓名/学号 |
| 课程与学期 | `GET /api/v1/courses?include[]=term&include[]=total_scores&per_page=50` | 全部课程、学期解析、最新学期识别 |
| 文件与目录树 | `GET /api/v1/courses/:id/folders`, `.../files` | 还原完整文件夹层级 |
| 文件下载 | `GET /api/v1/files/:fileId` + S3 重定向 | 校验 `oc.sjtu.edu.cn` / `*.s3.jcloud.sjtu.edu.cn` 白名单，重定向剥离凭据，原子落盘并校验大小 |
| 作业与提交 | `GET /api/v1/courses/:id/assignments?include[]=submission` | 作业详情（HTML→MD）、截止时间、精准状态判定、个人提交附件与评语 |
| 成绩单 | `GET /api/v1/courses/:id/enrollments?user_id=self`, `.../students/submissions` | 总评与各作业得分/评语 |
| 公告与讨论 | `GET /api/v1/courses/:id/discussion_topics`（普通 & `only_announcements=true` 分开拉）<br>`GET /api/v1/courses/:id/discussion_topics/:topicId/view` | 公告列表、讨论列表、完整楼层回复树 |
| 课程模块 | `GET /api/v1/courses/:id/modules`, `.../modules/:mid/items` | 模块结构与子项引用 |
| Wiki 页面 & 大纲 | `GET /api/v1/courses/:id/pages`, `.../pages/:url`, `GET /api/v1/courses/:id?include[]=syllabus_body` | 课程页面正文与大纲（转 Markdown） |
| 待办与日历 | `GET /api/v1/users/self/todo`, `GET /api/v1/calendar_events` | 全局待办与日程 |
| 站内信 | `GET /api/v1/conversations`, `GET /api/v1/conversations/:id` | 收件箱与会话详情 |

### B. 课堂回放与字幕（`src/core/classroom.ts`）
| 模块 | `v.sjtu.edu.cn` API | 说明 |
| :--- | :--- | :--- |
| 身份校验 | `GET /jy-application-resourcemanage/authority/me` | 识别 HTTP 500 / `code: -1` 未登录并自动触发无感续登 |
| 课程列表 | `GET /v1/list/termYear` + `/v1/myself/curriculum` + `/v1/group_subject_vod_list/t-1` | 合并本学期课表与点播课程 |
| 录像列表 | `GET /v1/subject_vod_list_new` | 返回每节课 `videoId`、起止时间、教室、节次 |
| 视频直链 | `GET /v1/course_vod_urls_new?courseId=<videoId>` | 返回多机位 `live.sjtu.edu.cn/*.mp4` 签名地址与时长，支持本地下载 |
| **AI 字幕** | `GET /v1/course/ai/translate/<videoId>?useOriginal=true` | 解析 `afterAssemblyList (bg/ed/res)`，支持**按时间段分页读取**与**导出完整 `.txt` 到本地** |

### C. Canvas 写操作（`src/core/canvas-write.ts`，全部受人工确认守卫保护）
| 操作 | Canvas API | 关键流程 |
| :--- | :--- | :--- |
| **提交作业** | `POST /api/v1/courses/:id/assignments/:aid/submissions` | 支持 `online_text_entry`、`online_url`、`online_upload`（先走 Canvas 三步文件上传协议拿到 `file_id` 再提交） |
| **发讨论 / 回帖** | `POST /api/v1/courses/:id/discussion_topics`<br>`POST /api/v1/courses/:id/discussion_topics/:tid/entries`<br>`POST .../entries/:eid/replies` | 新建讨论、回复主贴、楼中楼回复 |
| **发/回站内信** | `POST /api/v1/conversations`<br>`POST /api/v1/conversations/:id/add_message` | 给老师/助教/同学发消息或回复 |
| **标已读** | `PUT /api/v1/courses/:id/discussion_topics/:tid/read`<br>`PUT /api/v1/conversations/:id` | 标记公告/讨论/站内信为已读 |
| **个人日历/待办** | `POST /api/v1/calendar_events` / `DELETE /api/v1/calendar_events/:id` | 创建或删除个人日程 |
| **作业评语** | `PUT /api/v1/courses/:id/assignments/:aid/submissions/self` | 在已提交作业下追加文字评语 |

---

## 四、写操作强制人工确认机制（`src/core/confirm.ts`）

**核心原则：模型绝对无法绕过人工确认自动提交作业或发帖。**

1. **所有写请求统一经过 `requireHumanConfirmation(action)`**，包含完整人类可读摘要：
   - 操作类型（如「提交作业」「发表讨论」「发送站内信」）
   - 目标对象（课程名、作业名/帖子标题、接收人）
   - 实际内容预览（正文前 500 字、待上传本地文件路径与大小、是否覆盖已有提交）
2. **确认方式（按优先级）**：
   - **默认：本机原生确认弹窗**（macOS 使用 `osascript` `display dialog` 弹出系统对话框，按钮「取消 / 确认执行」，默认聚焦「取消」）。模型完全无法模拟系统点击，物理阻断自动提交。
   - **CLI 交互模式**：终端打印高亮操作摘要，要求用户手动输入 `yes` 回车确认（检测到非 TTY 时自动回退到系统弹窗，拒绝静默通过）。
   - **无桌面环境降级**：返回 `pendingToken`（3 分钟过期），需用户本人在终端执行 `sjtu-canvas confirm <token>` 放行。

---

## 五、MCP 工具与 CLI 设计（精简聚合，控制上下文）

MCP Server 共暴露 **15 个高内聚工具**，避免工具爆炸：

1. `auth_status` — 查看 Canvas & 交大视频登录状态、当前用户信息
2. `auth_login_qr` — 发起 jAccount 扫码登录（返回二维码图片/路径并等待扫码完成）
3. `canvas_list_courses` — 列出课程（支持按学期、关键字、活跃状态过滤）
4. `canvas_course_overview` — 获取课程结构（`kind`: `files` / `assignments` / `discussions` / `announcements` / `modules` / `pages` / `syllabus` / `grades`）
5. `canvas_get_detail` — 获取单条作业/公告/讨论（含回复树）/Wiki 页面详情（自动转 Markdown）
6. `canvas_download_file` — 按 `fileId` 下载课件到本地目录，返回本地路径（支持批量下载整门课文件）
7. `canvas_todo_and_calendar` — 获取全局待办、即将截止作业与日历事件
8. `canvas_conversations` — 查看站内信列表或单条会话内容
9. `canvas_write_action` — **统一写操作入口**（`submit_assignment` / `comment_submission` / `create_discussion` / `reply_discussion` / `send_message` / `mark_read` / `create_calendar_event` / `delete_calendar_event`），**强制触发本机人工确认弹窗**
10. `classroom_list_courses` — 列出本学期交大视频课程
11. `classroom_list_videos` — 列出某门课的所有课堂录像
12. `classroom_get_streams` — 获取录像多机位 MP4 直链（可选直接下载到本地）
13. `classroom_read_transcript` — 按时间范围（`startSeconds`/`endSeconds`）+ 字符分页读取 AI 字幕
14. `classroom_export_transcripts` — 批量导出完整字幕为本地 `.txt` 文件
15. `canvas_search` — 在已同步课程/文件/作业/公告中按关键字检索

CLI 入口 `sjtu-canvas` 提供一一对应的子命令（如 `sjtu-canvas login`、`sjtu-canvas courses`、`sjtu-canvas transcript <videoId>`、`sjtu-canvas submit ...`），支持 `--json` 输出。

---

## 六、分阶段实施里程碑

- **M1（项目初始化 & 基础设施）**：初始化 `package.json`、`tsconfig.json`、配置与安全存储 `config.ts` / `store.ts`、`format.ts`。
- **M2（认证引擎）**：实现 `jaccount-qr.ts`（纯 HTTP + WebSocket 扫码登录 + 二维码保存/打开）与 `auth.ts`（Session + CSRF 自动管理 + Access Token 兜底）。
- **M3（Canvas 全量读写 + 确认守卫）**：实现 `confirm.ts`、`canvas-read.ts`、`canvas-write.ts`（含作业三步文件上传）。
- **M4（交大课堂回放 & 字幕）**：实现 `classroom.ts`（SSO/LTI 自动登录、课程/录像、多机位直链下载、AI 字幕分页读取与批量导出）。
- **M5（MCP Server + CLI + Skill）**：实现 `src/mcp/server.ts`、`src/cli/index.ts`、`skills/sjtu-canvas/SKILL.md` 及 `README.md`（含 `dsh` / Claude Code / Cursor 配置示例）。
- **M6（测试与验收）**：编写 Vitest 单元测试覆盖核心解析、分页、S3 白名单、字幕格式化、写操作确认拦截，运行 `typecheck` + `build` + `test` 全部通过。
