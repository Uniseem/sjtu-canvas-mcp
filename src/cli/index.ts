#!/usr/bin/env node
import { Command } from 'commander';
import {
  approvePendingAction,
  checkClassroomLogin,
  checkTeachingLogin,
  clearCredentials,
  commentOnSubmission,
  createCalendarEvent,
  createDiscussion,
  deleteCalendarEvent,
  downloadAllCourseFiles,
  downloadCanvasFile,
  downloadClassroomVideo,
  exportClassroomTranscripts,
  getAssignmentDetail,
  getClassroomStreams,
  getConfiguredAccessToken,
  getConfiguredJcourseKey,
  getConversationDetail,
  getCourseGrades,
  getCourseSyllabus,
  getDiscussionDetail,
  getPageDetail,
  getSelfProfile,
  getTodoAndCalendar,
  jcourseMe,
  listAssignments,
  listClassroomCourses,
  listClassroomVideos,
  listConversations,
  listCourseFiles,
  listCourses,
  listDiscussions,
  listModules,
  listPages,
  loadCredentials,
  markRead,
  readClassroomTranscriptRange,
  replyDiscussion,
  saveManualAccessToken,
  searchCachedCanvasSources,
  sendConversation,
  startJaccountQrLogin,
  submitAssignment,
} from '../core/index.js';
import { registerCampusCommands } from './campus-commands.js';

function print(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function intArg(val: string, name: string): number {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} 必须是正整数，收到：${val}`);
  }
  return n;
}

const program = new Command();
program
  .name('sjtu')
  .description('SJTU 通用校园工具 CLI：Canvas、课堂回放、教学信息网、研究生课表、教务处通知、交大云盘、选课社区')
  .version('0.2.0');

// ==================== 认证 ====================
program
  .command('login')
  .description('默认 jAccount 扫码登录（一次扫码自动换取长期 Token，避免重复扫码）')
  .option('--token <token>', '手动绑定 Canvas Access Token（备选方案）')
  .option('--fresh', '忽略已有 SSO 会话，强制重新扫码')
  .option('--no-open', '不自动打开系统图片预览')
  .action(async (opts) => {
    if (opts.token) {
      saveManualAccessToken(opts.token);
      const profile = await getSelfProfile();
      print({ ok: true, mode: 'token', profile });
      return;
    }
    const started = await startJaccountQrLogin({
      openImage: opts.open !== false,
      forceFresh: Boolean(opts.fresh),
    });
    if (started.alreadyLoggedIn) {
      print({ ok: true, message: '已有有效会话，已静默完成登录', ...started.result });
      return;
    }
    process.stderr.write(
      `\n请用微信或「交我办」扫描二维码完成登录：\n  二维码图片已保存到：${started.session.qrImagePath}\n  等待扫码确认中（最长 3 分钟）...\n`,
    );
    const result = await started.session.waitForLogin(180_000);
    print({ ok: true, ...result });
  });

program
  .command('status')
  .description('查看 Canvas、交大视频、教学信息网与选课社区登录状态')
  .option('--classroom', '同时校验交大视频会话')
  .option('--teaching', '同时校验教学信息服务网 (i.sjtu.edu.cn) 会话')
  .option('--jcourse', '同时校验选课社区 (course.sjtu.plus) API Key')
  .option('--all', '校验全部校园服务状态')
  .action(async (opts) => {
    const creds = loadCredentials();
    let profile = null;
    let canvasConnected = false;
    try {
      profile = await getSelfProfile();
      canvasConnected = true;
    } catch {
      canvasConnected = false;
    }
    const classroomConnected =
      (opts.classroom || opts.all) && canvasConnected ? await checkClassroomLogin() : undefined;
    const teachingConnected =
      opts.teaching || opts.all ? await checkTeachingLogin() : undefined;
    let jcourseUser = undefined;
    if (opts.jcourse || opts.all) {
      if (getConfiguredJcourseKey()) {
        try {
          jcourseUser = await jcourseMe();
        } catch {
          jcourseUser = null;
        }
      } else {
        jcourseUser = null;
      }
    }
    print({
      canvasConnected,
      hasLongLivedToken: Boolean(getConfiguredAccessToken()),
      tokenSource: creds.tokenSource ?? (process.env.CANVAS_TOKEN ? 'env' : null),
      profile,
      classroomConnected,
      teachingConnected,
      jcourseConfigured: Boolean(getConfiguredJcourseKey()),
      jcourseUser,
    });
  });

program
  .command('logout')
  .description('清除本地保存的 Canvas Token 与 Cookie')
  .action(() => {
    clearCredentials();
    print({ ok: true, message: '已清除本地凭据' });
  });

program
  .command('confirm <token>')
  .description('在无图形界面环境下，由用户本人确认放行一条待执行的写操作')
  .action((token: string) => {
    const record = approvePendingAction(token);
    print({
      ok: true,
      message: '已确认放行，请携带此 confirmToken 重试原写操作',
      token: record.token,
      action: record.summary.action,
      target: record.summary.target,
    });
  });

// ==================== Canvas 只读 ====================
program
  .command('courses')
  .description('列出 Canvas 课程')
  .option('--active', '仅活跃课程')
  .option('--latest', '仅最新学期')
  .option('--term <term>', '按学期筛选')
  .option('-q, --query <query>', '按课程名/代码筛选')
  .action(async (opts) => {
    print(
      await listCourses({
        activeOnly: Boolean(opts.active),
        latestTermOnly: Boolean(opts.latest),
        term: opts.term,
        query: opts.query,
      }),
    );
  });

program
  .command('files <courseId>')
  .description('列出课程文件目录')
  .action(async (courseId: string) => {
    print(await listCourseFiles(intArg(courseId, 'courseId')));
  });

program
  .command('download')
  .description('下载单个课件文件或整门课的全部课件')
  .option('--file <fileId>', '按 fileId 下载单个文件')
  .option('--course <courseId>', '下载整门课的全部文件')
  .option('-d, --dir <targetDir>', '目标本地目录')
  .action(async (opts) => {
    if (opts.file) {
      print(await downloadCanvasFile(intArg(opts.file, 'fileId'), opts.dir));
    } else if (opts.course) {
      print(await downloadAllCourseFiles(intArg(opts.course, 'courseId'), opts.dir));
    } else {
      throw new Error('请指定 --file <fileId> 或 --course <courseId>');
    }
  });

program
  .command('assignments <courseId>')
  .description('列出课程作业及提交状态')
  .action(async (courseId: string) => {
    print(await listAssignments(intArg(courseId, 'courseId')));
  });

program
  .command('assignment <courseId> <assignmentId>')
  .description('查看单个作业详情（Markdown）')
  .action(async (courseId: string, assignmentId: string) => {
    print(
      await getAssignmentDetail(
        intArg(courseId, 'courseId'),
        intArg(assignmentId, 'assignmentId'),
      ),
    );
  });

program
  .command('grades <courseId>')
  .description('查看课程成绩')
  .action(async (courseId: string) => {
    print(await getCourseGrades(intArg(courseId, 'courseId')));
  });

program
  .command('announcements <courseId>')
  .description('列出课程公告')
  .action(async (courseId: string) => {
    print(await listDiscussions(intArg(courseId, 'courseId'), true));
  });

program
  .command('discussions <courseId>')
  .description('列出课程讨论')
  .action(async (courseId: string) => {
    print(await listDiscussions(intArg(courseId, 'courseId'), false));
  });

program
  .command('discussion <courseId> <topicId>')
  .description('查看讨论/公告正文及完整回复树')
  .action(async (courseId: string, topicId: string) => {
    print(await getDiscussionDetail(intArg(courseId, 'courseId'), intArg(topicId, 'topicId')));
  });

program
  .command('modules <courseId>')
  .description('列出课程模块')
  .action(async (courseId: string) => {
    print(await listModules(intArg(courseId, 'courseId')));
  });

program
  .command('pages <courseId>')
  .description('列出课程 Wiki 页面')
  .action(async (courseId: string) => {
    print(await listPages(intArg(courseId, 'courseId')));
  });

program
  .command('page <courseId> <pageUrl>')
  .description('查看单个 Wiki 页面正文（Markdown）')
  .action(async (courseId: string, pageUrl: string) => {
    print(await getPageDetail(intArg(courseId, 'courseId'), pageUrl));
  });

program
  .command('syllabus <courseId>')
  .description('查看课程大纲')
  .action(async (courseId: string) => {
    print(await getCourseSyllabus(intArg(courseId, 'courseId')));
  });

program
  .command('todo')
  .description('查看全局待办与日历事件')
  .option('--start <date>', '开始日期 (ISO)')
  .option('--end <date>', '结束日期 (ISO)')
  .action(async (opts) => {
    print(await getTodoAndCalendar({ startDate: opts.start, endDate: opts.end }));
  });

program
  .command('messages')
  .description('查看站内信列表或单条会话')
  .option('--id <conversationId>', '查看单条会话详情')
  .option('--scope <scope>', 'inbox | unread | sent | archived', 'inbox')
  .action(async (opts) => {
    if (opts.id) {
      print(await getConversationDetail(intArg(opts.id, 'conversationId')));
    } else {
      print(await listConversations(opts.scope));
    }
  });

program
  .command('search [query]')
  .description('搜索本地缓存的课程文件/作业/公告/讨论/页面')
  .option('-l, --limit <n>', '返回条数上限', '30')
  .action((query = '', opts) => {
    print(searchCachedCanvasSources(query, Number(opts.limit) || 30));
  });

// ==================== Canvas 写操作（全部强制人工确认） ====================
program
  .command('submit <courseId> <assignmentId>')
  .description('提交作业（强制人工确认）')
  .requiredOption('--type <type>', 'online_text_entry | online_url | online_upload')
  .option('--body <text>', '在线文本正文')
  .option('--url <url>', '提交链接')
  .option('--file <paths...>', '待上传的本地文件路径（可多个）')
  .option('--comment <text>', '附带提交评语')
  .option('--confirm-token <token>', '无桌面环境确认码')
  .action(async (courseId: string, assignmentId: string, opts) => {
    print(
      await submitAssignment({
        courseId: intArg(courseId, 'courseId'),
        assignmentId: intArg(assignmentId, 'assignmentId'),
        submissionType: opts.type,
        body: opts.body,
        url: opts.url,
        filePaths: opts.file,
        comment: opts.comment,
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('comment <courseId> <assignmentId> <text>')
  .description('在作业提交下追加评语（强制人工确认）')
  .option('--confirm-token <token>')
  .action(async (courseId: string, assignmentId: string, text: string, opts) => {
    print(
      await commentOnSubmission({
        courseId: intArg(courseId, 'courseId'),
        assignmentId: intArg(assignmentId, 'assignmentId'),
        comment: text,
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('post-discussion <courseId>')
  .description('发表课程讨论帖（强制人工确认）')
  .requiredOption('--title <title>', '标题')
  .requiredOption('--message <message>', '正文')
  .option('--announcement', '作为公告发布')
  .option('--confirm-token <token>')
  .action(async (courseId: string, opts) => {
    print(
      await createDiscussion({
        courseId: intArg(courseId, 'courseId'),
        title: opts.title,
        message: opts.message,
        isAnnouncement: Boolean(opts.announcement),
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('reply-discussion <courseId> <topicId>')
  .description('回复讨论帖或指定楼层（强制人工确认）')
  .requiredOption('--message <message>', '回复内容')
  .option('--entry <entryId>', '楼中楼回复的目标 entryId')
  .option('--confirm-token <token>')
  .action(async (courseId: string, topicId: string, opts) => {
    print(
      await replyDiscussion({
        courseId: intArg(courseId, 'courseId'),
        topicId: intArg(topicId, 'topicId'),
        message: opts.message,
        entryId: opts.entry ? intArg(opts.entry, 'entryId') : undefined,
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('send-message')
  .description('发送或回复站内信（强制人工确认）')
  .requiredOption('--body <text>', '正文')
  .option('--conversation <id>', '回复已有会话 ID')
  .option('--to <recipients...>', '接收人 ID 列表')
  .option('--subject <subject>', '主题')
  .option('--confirm-token <token>')
  .action(async (opts) => {
    print(
      await sendConversation({
        conversationId: opts.conversation ? intArg(opts.conversation, 'conversationId') : undefined,
        recipients: opts.to,
        subject: opts.subject,
        body: opts.body,
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('mark-read <kind> <id>')
  .description('标记讨论或站内信已读（kind: discussion|conversation，强制人工确认）')
  .option('--course <courseId>', 'kind=discussion 时必填')
  .option('--confirm-token <token>')
  .action(async (kind: string, id: string, opts) => {
    if (kind !== 'discussion' && kind !== 'conversation') {
      throw new Error('kind 必须是 discussion 或 conversation');
    }
    print(
      await markRead({
        kind,
        courseId: opts.course ? intArg(opts.course, 'courseId') : undefined,
        id: intArg(id, 'id'),
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('calendar-create')
  .description('创建 Canvas 日历事件（强制人工确认）')
  .requiredOption('--context <contextCode>', '例如 user_12345')
  .requiredOption('--title <title>', '标题')
  .requiredOption('--start <iso>', '开始时间 ISO')
  .option('--end <iso>', '结束时间 ISO')
  .option('--desc <text>', '描述')
  .option('--location <loc>', '地点')
  .option('--confirm-token <token>')
  .action(async (opts) => {
    print(
      await createCalendarEvent({
        contextCode: opts.context,
        title: opts.title,
        startAt: opts.start,
        endAt: opts.end,
        description: opts.desc,
        locationName: opts.location,
        confirmToken: opts.confirmToken,
      }),
    );
  });

program
  .command('calendar-delete <eventId>')
  .description('删除 Canvas 日历事件（强制人工确认）')
  .option('--reason <text>', '取消原因')
  .option('--confirm-token <token>')
  .action(async (eventId: string, opts) => {
    print(
      await deleteCalendarEvent({
        eventId: intArg(eventId, 'eventId'),
        cancelReason: opts.reason,
        confirmToken: opts.confirmToken,
      }),
    );
  });

// ==================== 交大课堂回放 & 字幕 ====================
const classroom = program.command('classroom').description('交大课堂回放（v.sjtu.edu.cn）与 AI 字幕');

classroom
  .command('courses')
  .description('列出本学期课堂回放课程（自动借道 Canvas LTI 无感登录）')
  .option('-q, --query <query>', '按课程名/代码筛选')
  .action(async (opts) => {
    print(await listClassroomCourses(opts.query));
  });

classroom
  .command('videos <courseId>')
  .description('列出某门课的录像列表')
  .action(async (courseId: string) => {
    print(await listClassroomVideos(intArg(courseId, 'courseId')));
  });

classroom
  .command('streams <videoId>')
  .description('获取录像多机位 MP4 签名直链')
  .action(async (videoId: string) => {
    print(await getClassroomStreams(intArg(videoId, 'videoId')));
  });

classroom
  .command('download <videoId>')
  .description('下载课堂录像 MP4 到本地')
  .option('--view <viewNum>', '指定机位画面编号')
  .option('-d, --dir <targetDir>', '目标目录')
  .action(async (videoId: string, opts) => {
    print(
      await downloadClassroomVideo(
        intArg(videoId, 'videoId'),
        opts.view ? intArg(opts.view, 'view') : undefined,
        opts.dir,
      ),
    );
  });

classroom
  .command('transcript <videoId>')
  .description('按时间段分页读取课堂 AI 字幕')
  .option('--start <seconds>', '起始秒数', '0')
  .option('--end <seconds>', '结束秒数（默认 start + 300）')
  .option('--offset <chars>', '字符偏移', '0')
  .option('--limit <chars>', '最大字符数', '6000')
  .action(async (videoId: string, opts) => {
    print(
      await readClassroomTranscriptRange({
        videoId: intArg(videoId, 'videoId'),
        startSeconds: Number(opts.start) || 0,
        endSeconds: opts.end !== undefined ? Number(opts.end) : undefined,
        offset: Number(opts.offset) || 0,
        limit: Number(opts.limit) || 6000,
      }),
    );
  });

classroom
  .command('export-transcripts <videoIds...>')
  .description('批量导出完整 AI 字幕为本地 .txt 文件')
  .option('--course <courseId>', '可选：附带课程与节次标题信息')
  .option('-d, --dir <directory>', '输出目录')
  .action(async (videoIds: string[], opts) => {
    print(
      await exportClassroomTranscripts({
        courseId: opts.course ? intArg(opts.course, 'courseId') : undefined,
        videoIds: videoIds.map((v) => intArg(v, 'videoId')),
        directory: opts.dir,
      }),
    );
  });

registerCampusCommands(program);

program.parseAsync(process.argv).catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
