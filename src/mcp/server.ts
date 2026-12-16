#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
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
  getActiveQrSession,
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
import { registerCampusTools } from './campus-tools.js';

const server = new McpServer({
  name: 'sjtu-campus',
  version: '0.2.0',
});

function okJson(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

// 1. auth_status
server.tool(
  'auth_status',
  'Check current SJTU Canvas, Classroom (v.sjtu.edu.cn), Teaching Site (i.sjtu.edu.cn), and jCourse login status.',
  {
    checkClassroom: z
      .boolean()
      .optional()
      .describe('Also verify v.sjtu.edu.cn classroom session (may trigger silent LTI login).'),
    checkTeaching: z
      .boolean()
      .optional()
      .describe('Also verify i.sjtu.edu.cn teaching site session (may trigger silent jAccount SSO).'),
    checkJcourse: z
      .boolean()
      .optional()
      .describe('Also verify course.sjtu.plus API key.'),
  },
  async ({ checkClassroom, checkTeaching, checkJcourse }) => {
    try {
      const creds = loadCredentials();
      const hasToken = Boolean(getConfiguredAccessToken());
      let profile = null;
      let canvasConnected = false;
      try {
        profile = await getSelfProfile();
        canvasConnected = true;
      } catch {
        canvasConnected = false;
      }
      const classroomConnected =
        checkClassroom && canvasConnected ? await checkClassroomLogin() : undefined;
      const teachingConnected = checkTeaching ? await checkTeachingLogin() : undefined;
      let jcourseUser = undefined;
      if (checkJcourse) {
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
      return okJson({
        canvasConnected,
        hasLongLivedToken: hasToken,
        tokenSource: creds.tokenSource ?? (process.env.CANVAS_TOKEN ? 'env' : null),
        profile,
        classroomConnected,
        teachingConnected,
        jcourseConfigured: Boolean(getConfiguredJcourseKey()),
        jcourseUser,
      });
    } catch (error) {
      return errText(error);
    }
  },
);

// 2. auth_login_qr
server.tool(
  'auth_login_qr',
  'Default SJTU jAccount QR code login (one-time scan auto-mints a long-lived Canvas token to avoid repeated scanning). Supports start/wait/auto steps, manual token fallback, or logout.',
  {
    mode: z
      .enum(['auto', 'start', 'wait', 'token', 'logout'])
      .default('auto')
      .describe(
        'auto: open QR image locally & wait for scan; start: return QR image + sessionId; wait: wait for an existing sessionId; token: save manual Canvas Access Token; logout: clear credentials.',
      ),
    sessionId: z.string().optional().describe('Required when mode="wait".'),
    token: z.string().optional().describe('Required when mode="token".'),
    forceFresh: z.boolean().optional().describe('Force a new QR login even if SSO cookie exists.'),
    timeoutSeconds: z.number().int().min(10).max(300).default(180),
  },
  async ({ mode, sessionId, token, forceFresh, timeoutSeconds }) => {
    try {
      if (mode === 'logout') {
        clearCredentials();
        return okJson({ ok: true, message: '已清除本地 Canvas 与交大视频凭据' });
      }
      if (mode === 'token') {
        if (!token?.trim()) throw new Error('mode="token" 时必须提供 token');
        saveManualAccessToken(token.trim());
        const profile = await getSelfProfile();
        return okJson({ ok: true, mode: 'token', profile });
      }
      if (mode === 'wait') {
        if (!sessionId) throw new Error('mode="wait" 时必须提供 sessionId');
        const session = getActiveQrSession(sessionId);
        if (!session) throw new Error('未找到对应的扫码会话或已过期，请重新调用 start');
        const result = await session.waitForLogin(timeoutSeconds * 1000);
        return okJson({ ok: true, ...result });
      }

      const started = await startJaccountQrLogin({
        openImage: true,
        forceFresh,
      });
      if (started.alreadyLoggedIn) {
        return okJson({
          ok: true,
          message: '检测到有效会话，已静默完成登录（无需扫码）',
          ...started.result,
        });
      }

      if (mode === 'start') {
        return {
          content: [
            {
              type: 'image' as const,
              data: started.session.qrImageBase64,
              mimeType: 'image/png',
            },
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  status: 'waiting_for_scan',
                  sessionId: started.session.sessionId,
                  qrImagePath: started.session.qrImagePath,
                  instruction:
                    '请使用微信或交我办扫描二维码（已自动在系统预览打开），扫码确认后调用 auth_login_qr(mode="wait", sessionId=...) 完成登录。',
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      // mode === 'auto'
      const result = await started.session.waitForLogin(timeoutSeconds * 1000);
      return okJson({ ok: true, ...result });
    } catch (error) {
      return errText(error);
    }
  },
);

// 3. canvas_list_courses
server.tool(
  'canvas_list_courses',
  'List SJTU Canvas courses with term info and optional scores.',
  {
    activeOnly: z.boolean().optional().describe('Only return active enrollments.'),
    latestTermOnly: z.boolean().optional().describe('Only return courses in the latest term.'),
    term: z.string().optional().describe('Filter by term substring.'),
    query: z.string().optional().describe('Filter by course name, code, or ID.'),
  },
  async (args) => {
    try {
      return okJson(await listCourses(args));
    } catch (error) {
      return errText(error);
    }
  },
);

// 4. canvas_course_overview
server.tool(
  'canvas_course_overview',
  'Fetch a specific section of a Canvas course: files, assignments, announcements, discussions, modules, pages, syllabus, or grades.',
  {
    courseId: z.number().int().positive(),
    kind: z.enum([
      'files',
      'assignments',
      'announcements',
      'discussions',
      'modules',
      'pages',
      'syllabus',
      'grades',
    ]),
  },
  async ({ courseId, kind }) => {
    try {
      switch (kind) {
        case 'files':
          return okJson(await listCourseFiles(courseId));
        case 'assignments':
          return okJson(await listAssignments(courseId));
        case 'announcements':
          return okJson(await listDiscussions(courseId, true));
        case 'discussions':
          return okJson(await listDiscussions(courseId, false));
        case 'modules':
          return okJson(await listModules(courseId));
        case 'pages':
          return okJson(await listPages(courseId));
        case 'syllabus':
          return okJson(await getCourseSyllabus(courseId));
        case 'grades':
          return okJson(await getCourseGrades(courseId));
      }
    } catch (error) {
      return errText(error);
    }
  },
);

// 5. canvas_get_detail
server.tool(
  'canvas_get_detail',
  'Read full Markdown details of a Canvas assignment, discussion/announcement (with reply tree), or wiki page.',
  {
    courseId: z.number().int().positive(),
    kind: z.enum(['assignment', 'discussion', 'page']),
    id: z.number().int().positive().optional().describe('Assignment ID or Discussion Topic ID.'),
    pageUrl: z.string().optional().describe('Wiki page URL slug when kind="page".'),
  },
  async ({ courseId, kind, id, pageUrl }) => {
    try {
      if (kind === 'assignment') {
        if (!id) throw new Error('kind="assignment" 必须提供 id');
        return okJson(await getAssignmentDetail(courseId, id));
      }
      if (kind === 'discussion') {
        if (!id) throw new Error('kind="discussion" 必须提供 id');
        return okJson(await getDiscussionDetail(courseId, id));
      }
      if (!pageUrl) throw new Error('kind="page" 必须提供 pageUrl');
      return okJson(await getPageDetail(courseId, pageUrl));
    } catch (error) {
      return errText(error);
    }
  },
);

// 6. canvas_download_file
server.tool(
  'canvas_download_file',
  'Download a single Canvas file by fileId, or batch-download all files in a course to local disk and return local paths.',
  {
    fileId: z.number().int().positive().optional().describe('Download a single file by ID.'),
    courseId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Download ALL files in this course when fileId is omitted.'),
    targetDir: z.string().optional().describe('Optional absolute local directory.'),
  },
  async ({ fileId, courseId, targetDir }) => {
    try {
      if (fileId) {
        return okJson(await downloadCanvasFile(fileId, targetDir));
      }
      if (courseId) {
        return okJson(await downloadAllCourseFiles(courseId, targetDir));
      }
      throw new Error('必须提供 fileId 或 courseId');
    } catch (error) {
      return errText(error);
    }
  },
);

// 7. canvas_todo_and_calendar
server.tool(
  'canvas_todo_and_calendar',
  'Get upcoming Canvas todos and calendar events.',
  {
    startDate: z.string().optional().describe('ISO date, e.g. 2026-03-01'),
    endDate: z.string().optional().describe('ISO date, e.g. 2026-03-31'),
  },
  async (args) => {
    try {
      return okJson(await getTodoAndCalendar(args));
    } catch (error) {
      return errText(error);
    }
  },
);

// 8. canvas_conversations
server.tool(
  'canvas_conversations',
  'List Canvas inbox conversations or read a specific conversation thread.',
  {
    conversationId: z.number().int().positive().optional(),
    scope: z.enum(['inbox', 'unread', 'sent', 'archived']).default('inbox'),
  },
  async ({ conversationId, scope }) => {
    try {
      if (conversationId) {
        return okJson(await getConversationDetail(conversationId));
      }
      return okJson(await listConversations(scope));
    } catch (error) {
      return errText(error);
    }
  },
);

// 9. canvas_write_action (ALL write operations enforced by human confirmation)
server.tool(
  'canvas_write_action',
  'Execute a Canvas write operation (submit assignment, comment, post/reply discussion, send message, mark read, create/delete calendar event). ALWAYS requires explicit manual human confirmation via local dialog/terminal.',
  {
    action: z.enum([
      'submit_assignment',
      'comment_submission',
      'create_discussion',
      'reply_discussion',
      'send_message',
      'mark_read',
      'create_calendar_event',
      'delete_calendar_event',
    ]),
    courseId: z.number().int().positive().optional(),
    assignmentId: z.number().int().positive().optional(),
    submissionType: z.enum(['online_text_entry', 'online_url', 'online_upload']).optional(),
    body: z.string().optional(),
    url: z.string().optional(),
    filePaths: z.array(z.string()).optional(),
    comment: z.string().optional(),
    title: z.string().optional(),
    message: z.string().optional(),
    isAnnouncement: z.boolean().optional(),
    topicId: z.number().int().positive().optional(),
    entryId: z.number().int().positive().optional(),
    conversationId: z.number().int().positive().optional(),
    recipients: z.array(z.string()).optional(),
    subject: z.string().optional(),
    readKind: z.enum(['discussion', 'conversation']).optional(),
    targetId: z.number().int().positive().optional(),
    contextCode: z.string().optional(),
    startAt: z.string().optional(),
    endAt: z.string().optional(),
    description: z.string().optional(),
    locationName: z.string().optional(),
    eventId: z.number().int().positive().optional(),
    cancelReason: z.string().optional(),
    confirmToken: z
      .string()
      .optional()
      .describe('Only used in headless mode after the human runs `sjtu-canvas confirm <token>`.'),
  },
  async (args) => {
    try {
      switch (args.action) {
        case 'submit_assignment':
          if (!args.courseId || !args.assignmentId || !args.submissionType) {
            throw new Error('submit_assignment 必须提供 courseId、assignmentId、submissionType');
          }
          return okJson(
            await submitAssignment({
              courseId: args.courseId,
              assignmentId: args.assignmentId,
              submissionType: args.submissionType,
              body: args.body,
              url: args.url,
              filePaths: args.filePaths,
              comment: args.comment,
              confirmToken: args.confirmToken,
            }),
          );
        case 'comment_submission':
          if (!args.courseId || !args.assignmentId || !args.comment) {
            throw new Error('comment_submission 必须提供 courseId、assignmentId、comment');
          }
          return okJson(
            await commentOnSubmission({
              courseId: args.courseId,
              assignmentId: args.assignmentId,
              comment: args.comment,
              confirmToken: args.confirmToken,
            }),
          );
        case 'create_discussion':
          if (!args.courseId || !args.title || !args.message) {
            throw new Error('create_discussion 必须提供 courseId、title、message');
          }
          return okJson(
            await createDiscussion({
              courseId: args.courseId,
              title: args.title,
              message: args.message,
              isAnnouncement: args.isAnnouncement,
              confirmToken: args.confirmToken,
            }),
          );
        case 'reply_discussion':
          if (!args.courseId || !args.topicId || !args.message) {
            throw new Error('reply_discussion 必须提供 courseId、topicId、message');
          }
          return okJson(
            await replyDiscussion({
              courseId: args.courseId,
              topicId: args.topicId,
              message: args.message,
              entryId: args.entryId,
              confirmToken: args.confirmToken,
            }),
          );
        case 'send_message':
          if (!args.body) throw new Error('send_message 必须提供 body');
          return okJson(
            await sendConversation({
              conversationId: args.conversationId,
              recipients: args.recipients,
              subject: args.subject,
              body: args.body,
              confirmToken: args.confirmToken,
            }),
          );
        case 'mark_read':
          if (!args.readKind || !args.targetId) {
            throw new Error('mark_read 必须提供 readKind 与 targetId');
          }
          return okJson(
            await markRead({
              kind: args.readKind,
              courseId: args.courseId,
              id: args.targetId,
              confirmToken: args.confirmToken,
            }),
          );
        case 'create_calendar_event':
          if (!args.contextCode || !args.title || !args.startAt) {
            throw new Error('create_calendar_event 必须提供 contextCode、title、startAt');
          }
          return okJson(
            await createCalendarEvent({
              contextCode: args.contextCode,
              title: args.title,
              startAt: args.startAt,
              endAt: args.endAt,
              description: args.description,
              locationName: args.locationName,
              confirmToken: args.confirmToken,
            }),
          );
        case 'delete_calendar_event':
          if (!args.eventId) throw new Error('delete_calendar_event 必须提供 eventId');
          return okJson(
            await deleteCalendarEvent({
              eventId: args.eventId,
              cancelReason: args.cancelReason,
              confirmToken: args.confirmToken,
            }),
          );
      }
    } catch (error) {
      return errText(error);
    }
  },
);

// 10. classroom_list_courses
server.tool(
  'classroom_list_courses',
  'List current-term SJTU Classroom (v.sjtu.edu.cn) courses. Automatically renews video session via Canvas LTI without re-scanning.',
  {
    query: z.string().optional().describe('Filter by course name or code.'),
  },
  async ({ query }) => {
    try {
      return okJson(await listClassroomCourses(query));
    } catch (error) {
      return errText(error);
    }
  },
);

// 11. classroom_list_videos
server.tool(
  'classroom_list_videos',
  'List classroom recordings and their video IDs for a course on v.sjtu.edu.cn.',
  {
    courseId: z.number().int().positive(),
  },
  async ({ courseId }) => {
    try {
      return okJson(await listClassroomVideos(courseId));
    } catch (error) {
      return errText(error);
    }
  },
);

// 12. classroom_get_streams
server.tool(
  'classroom_get_streams',
  'Get signed MP4 video stream URLs (multiple camera views) for a classroom recording, or download a view to local disk.',
  {
    videoId: z.number().int().positive(),
    download: z.boolean().optional().describe('If true, download the MP4 to local disk.'),
    view: z.number().int().positive().optional().describe('Camera view number when downloading.'),
    targetDir: z.string().optional(),
  },
  async ({ videoId, download, view, targetDir }) => {
    try {
      if (download) {
        return okJson(await downloadClassroomVideo(videoId, view, targetDir));
      }
      return okJson(await getClassroomStreams(videoId));
    } catch (error) {
      return errText(error);
    }
  },
);

// 13. classroom_read_transcript
server.tool(
  'classroom_read_transcript',
  'Read AI speech-to-text transcript paragraphs overlapping a time range in seconds (default first 5 minutes). Use nextOffset or nextStartSeconds to paginate.',
  {
    videoId: z.number().int().positive(),
    startSeconds: z.number().nonnegative().default(0),
    endSeconds: z.number().positive().optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(15000).default(6000),
  },
  async (args) => {
    try {
      return okJson(await readClassroomTranscriptRange(args));
    } catch (error) {
      return errText(error);
    }
  },
);

// 14. classroom_export_transcripts
server.tool(
  'classroom_export_transcripts',
  'Batch export full AI transcripts for one or more classroom recordings as local .txt files.',
  {
    courseId: z.number().int().positive().optional(),
    videoIds: z.array(z.number().int().positive()).min(1).max(100),
    directory: z.string().optional(),
  },
  async (args) => {
    try {
      return okJson(await exportClassroomTranscripts(args));
    } catch (error) {
      return errText(error);
    }
  },
);

// 15. canvas_search
server.tool(
  'canvas_search',
  'Search locally cached Canvas files, assignments, discussions, announcements, and pages by keyword.',
  {
    query: z.string().default(''),
    limit: z.number().int().min(1).max(100).default(30),
  },
  async ({ query, limit }) => {
    try {
      return okJson(searchCachedCanvasSources(query, limit));
    } catch (error) {
      return errText(error);
    }
  },
);

registerCampusTools(server);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('sjtu-canvas-mcp fatal error:', err);
  process.exit(1);
});
