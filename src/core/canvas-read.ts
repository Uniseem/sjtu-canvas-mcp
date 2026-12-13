import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { copyFile, link, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CANVAS_ORIGIN, downloadsRoot } from './config.js';
import {
  canvasJson,
  canvasList,
  getConfiguredAccessToken,
  type JsonRow,
} from './auth.js';
import {
  compareCanvasTerms,
  htmlToMarkdown,
  latestTermOf,
  safeFileName,
} from './format.js';
import {
  getCachedFilePath,
  loadCache,
  loadCookieJar,
  setCachedFilePath,
  upsertCacheCourses,
  upsertCacheItems,
} from './store.js';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const row = (v: unknown): JsonRow =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonRow) : {};

export interface CanvasProfile {
  id: number;
  name: string;
  shortName: string;
  loginId: string;
  primaryEmail: string;
}

export interface CanvasCourseSummary {
  id: number;
  name: string;
  code: string;
  term: string;
  workflowState: string;
  currentScore?: number | null;
  currentGrade?: string | null;
}

export interface CanvasFileEntry {
  id: number;
  folderId: number;
  folderPath: string;
  name: string;
  size: number;
  mime: string;
  updatedAt: string | null;
  url?: string;
}

export interface AssignmentStatusInfo {
  status: 'done' | 'open' | 'unknown';
  statusLabel: string;
}

/** 仅按 Canvas 明确返回的提交事实判定；成绩（包括零分）本身不代表完成。 */
export function evaluateAssignmentStatus(assignment: JsonRow): AssignmentStatusInfo {
  const sub = row(assignment.submission);
  if (!Object.keys(sub).length) return { status: 'unknown', statusLabel: '待同步确认' };
  if (sub.excused === true) return { status: 'done', statusLabel: '已豁免' };
  if (sub.redo_request === true) return { status: 'open', statusLabel: '需重新提交' };
  if (
    sub.submitted_at ||
    sub.workflow_state === 'submitted' ||
    sub.workflow_state === 'pending_review'
  ) {
    return {
      status: 'done',
      statusLabel: sub.workflow_state === 'graded' ? '已批改' : '已提交',
    };
  }
  const types = assignment.submission_types;
  if (
    Array.isArray(types) &&
    types.length > 0 &&
    types.every((t) => t === 'on_paper' || t === 'none')
  ) {
    return sub.workflow_state === 'graded' && sub.missing !== true
      ? { status: 'done', statusLabel: '已批改' }
      : { status: 'unknown', statusLabel: '线下 / 无需在线提交' };
  }
  if (
    sub.workflow_state === 'unsubmitted' ||
    sub.missing === true ||
    sub.workflow_state === 'graded'
  ) {
    return { status: 'open', statusLabel: '未完成' };
  }
  return { status: 'unknown', statusLabel: '待同步确认' };
}

export function isAllowedDownloadHost(target: URL): boolean {
  if (target.protocol !== 'https:') return false;
  const host = target.hostname.toLowerCase();
  return (
    host === new URL(CANVAS_ORIGIN).hostname ||
    host === 's3.jcloud.sjtu.edu.cn' ||
    host.endsWith('.s3.jcloud.sjtu.edu.cn')
  );
}

export async function getSelfProfile(): Promise<CanvasProfile> {
  const data = await canvasJson('users/self/profile');
  return {
    id: num(data.id),
    name: str(data.name),
    shortName: str(data.short_name),
    loginId: str(data.login_id),
    primaryEmail: str(data.primary_email),
  };
}

export async function listCourses(options?: {
  activeOnly?: boolean;
  term?: string;
  latestTermOnly?: boolean;
  query?: string;
}): Promise<{ latestTerm?: string; courses: CanvasCourseSummary[] }> {
  const params = new URLSearchParams({
    per_page: '50',
  });
  params.append('include[]', 'term');
  params.append('include[]', 'total_scores');
  if (options?.activeOnly) {
    params.set('enrollment_state', 'active');
  }
  const raw = await canvasList(`courses?${params.toString()}`);

  const all: CanvasCourseSummary[] = raw
    .filter((c) => num(c.id) > 0)
    .map((c) => {
      const enrollments = Array.isArray(c.enrollments) ? c.enrollments : [];
      const studentEnrollment = row(enrollments[0]);
      return {
        id: num(c.id),
        name: str(c.name) || str(c.course_code) || `课程 ${num(c.id)}`,
        code: str(c.course_code),
        term: str(row(c.term).name) || '未标注学期',
        workflowState: str(c.workflow_state),
        currentScore:
          typeof studentEnrollment.computed_current_score === 'number'
            ? studentEnrollment.computed_current_score
            : null,
        currentGrade:
          typeof studentEnrollment.computed_current_grade === 'string'
            ? studentEnrollment.computed_current_grade
            : null,
      };
    });

  upsertCacheCourses(all.map(({ id, name, code, term }) => ({ id, name, code, term })));

  const latestTerm = latestTermOf(all);
  let filtered = all;
  if (options?.latestTermOnly && latestTerm) {
    filtered = filtered.filter((c) => c.term === latestTerm);
  } else if (options?.term) {
    const t = options.term.toLowerCase();
    filtered = filtered.filter((c) => c.term.toLowerCase().includes(t));
  }
  if (options?.query) {
    const q = options.query.toLowerCase();
    filtered = filtered.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        String(c.id).includes(q),
    );
  }

  filtered.sort((a, b) => compareCanvasTerms(a.term, b.term) || a.name.localeCompare(b.name));
  return { latestTerm, courses: filtered };
}

function resolveCourseNameFromCache(courseId: number): string {
  return loadCache().courses.find((c) => c.id === courseId)?.name ?? `course-${courseId}`;
}

export async function listCourseFiles(courseId: number): Promise<CanvasFileEntry[]> {
  const [folders, files] = await Promise.all([
    canvasList(`courses/${courseId}/folders?per_page=50`),
    canvasList(`courses/${courseId}/files?per_page=50`),
  ]);

  const folderMap = new Map<number, { name: string; parentId: number | null }>();
  for (const f of folders) {
    const id = num(f.id);
    if (!id) continue;
    folderMap.set(id, {
      name: str(f.name),
      parentId: typeof f.parent_folder_id === 'number' ? f.parent_folder_id : null,
    });
  }

  const folderPathOf = (folderId: number): string => {
    const parts: string[] = [];
    const seen = new Set<number>();
    let cur: number | null = folderId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const info = folderMap.get(cur);
      if (!info) break;
      if (info.parentId !== null) {
        parts.unshift(info.name);
      }
      cur = info.parentId;
    }
    return parts.join('/');
  };

  const courseName = resolveCourseNameFromCache(courseId);
  const entries: CanvasFileEntry[] = files
    .filter((f) => num(f.id) > 0)
    .map((f) => {
      const id = num(f.id);
      const folderId = num(f.folder_id);
      return {
        id,
        folderId,
        folderPath: folderPathOf(folderId),
        name: str(f.display_name) || str(f.filename) || `file-${id}`,
        size: num(f.size),
        mime: str(f['content-type']),
        updatedAt: str(f.updated_at) || null,
        url: str(f.url) || undefined,
      };
    });

  upsertCacheItems(
    courseId,
    'file',
    entries.map((e) => ({
      id: `canvas-file:${e.id}`,
      courseId,
      courseName,
      kind: 'file',
      title: e.folderPath ? `${e.folderPath}/${e.name}` : e.name,
    })),
  );

  return entries;
}

/** 按 fileId 下载单个 Canvas 文件到本地，处理 S3 重定向并剥离鉴权头，原子落盘。 */
export async function downloadCanvasFile(
  fileId: number,
  targetDir?: string,
  subPath?: string,
): Promise<{ fileId: number; name: string; path: string; size: number; mime: string; cached: boolean }> {
  const metadata = await canvasJson(`files/${fileId}`);
  const name = str(metadata.display_name) || str(metadata.filename) || `file-${fileId}`;
  const updatedAt = str(metadata.updated_at);
  const expectedSize = num(metadata.size);
  const mime = str(metadata['content-type']) || 'application/octet-stream';

  const cacheKey = createHash('sha256').update(`${fileId}:${updatedAt}`).digest('hex');
  const existingCached = !targetDir ? getCachedFilePath(cacheKey) : undefined;
  if (existingCached && existsSync(existingCached)) {
    return {
      fileId,
      name,
      path: existingCached,
      size: expectedSize || (await stat(existingCached)).size,
      mime,
      cached: true,
    };
  }

  const downloadUrl = new URL(str(metadata.url), CANVAS_ORIGIN);
  if (downloadUrl.origin !== CANVAS_ORIGIN) {
    throw new Error('Canvas 返回了非法下载地址');
  }

  const authHeaders: Record<string, string> = {};
  const token = getConfiguredAccessToken();
  if (token) {
    authHeaders.Authorization = `Bearer ${token}`;
  } else {
    const cookie = loadCookieJar().getCookieStringSync(downloadUrl.href);
    if (cookie) authHeaders.Cookie = cookie;
  }

  const first = await fetch(downloadUrl, {
    headers: authHeaders,
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });

  let response = first;
  if (first.status >= 300 && first.status < 400) {
    const location = first.headers.get('location') || '';
    const target = new URL(location, CANVAS_ORIGIN);
    if (!isAllowedDownloadHost(target)) {
      await first.body?.cancel();
      throw new Error(`Canvas 下载重定向到了非允许域名：${target.hostname}`);
    }
    await first.body?.cancel();
    // 签名存储链接本身就是凭据，绝不转发 Canvas Authorization/Cookie
    response = await fetch(target, {
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    });
  }

  if (!response.ok || !response.body) {
    throw new Error(`文件下载失败（HTTP ${response.status}）`);
  }

  const destDir = targetDir
    ? subPath
      ? join(targetDir, ...subPath.split('/').filter(Boolean).map(safeFileName))
      : targetDir
    : join(downloadsRoot(), 'files', String(fileId));
  mkdirSync(destDir, { recursive: true });

  const destPath = join(destDir, safeFileName(name));
  const tempPath = `${destPath}.${randomUUID()}.part`;

  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      createWriteStream(tempPath, { flags: 'wx' }),
    );
    const actualSize = (await stat(tempPath)).size;
    if (expectedSize > 0 && actualSize !== expectedSize) {
      throw new Error(`文件下载不完整（预期 ${expectedSize} 字节，实际 ${actualSize} 字节）`);
    }
    if (existsSync(destPath)) {
      await rm(destPath, { force: true });
    }
    try {
      await link(tempPath, destPath);
    } catch {
      await copyFile(tempPath, destPath, constants.COPYFILE_EXCL);
    }
    await rm(tempPath, { force: true });
    if (!targetDir) {
      setCachedFilePath(cacheKey, destPath);
    }
    return { fileId, name, path: destPath, size: actualSize, mime, cached: false };
  } catch (err) {
    await rm(tempPath, { force: true });
    throw err;
  }
}

export async function downloadAllCourseFiles(
  courseId: number,
  targetDir?: string,
): Promise<{ directory: string; downloaded: number; failed: Array<{ fileId: number; name: string; error: string }> }> {
  const courseName = resolveCourseNameFromCache(courseId);
  const baseDir = targetDir ?? join(downloadsRoot(), 'courses', safeFileName(`${courseName} [${courseId}]`));
  mkdirSync(baseDir, { recursive: true });

  const files = await listCourseFiles(courseId);
  let downloaded = 0;
  const failed: Array<{ fileId: number; name: string; error: string }> = [];

  for (const file of files) {
    try {
      await downloadCanvasFile(file.id, baseDir, file.folderPath);
      downloaded++;
    } catch (err) {
      failed.push({
        fileId: file.id,
        name: file.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { directory: baseDir, downloaded, failed };
}

export async function listAssignments(courseId: number) {
  const rows = await canvasList(
    `courses/${courseId}/assignments?include[]=submission&per_page=50`,
  );
  const courseName = resolveCourseNameFromCache(courseId);
  const assignments = rows
    .filter((a) => num(a.id) > 0 && a.published !== false)
    .map((a) => {
      const sub = row(a.submission);
      const status = evaluateAssignmentStatus(a);
      const attachments = Array.isArray(sub.attachments)
        ? sub.attachments.map((att) => {
            const f = row(att);
            return {
              id: num(f.id),
              name: str(f.display_name) || str(f.filename),
              size: num(f.size),
            };
          })
        : [];
      return {
        id: num(a.id),
        name: str(a.name),
        dueAt: str(a.due_at) || null,
        lockAt: str(a.lock_at) || null,
        pointsPossible: typeof a.points_possible === 'number' ? a.points_possible : null,
        submissionTypes: Array.isArray(a.submission_types) ? (a.submission_types as string[]) : [],
        status: status.status,
        statusLabel: status.statusLabel,
        score: typeof sub.score === 'number' ? sub.score : null,
        grade: typeof sub.grade === 'string' ? sub.grade : null,
        submittedAt: str(sub.submitted_at) || null,
        attachments,
        htmlUrl: str(a.html_url),
      };
    });

  upsertCacheItems(
    courseId,
    'assignment',
    assignments.map((a) => ({
      id: `canvas-assignment:${a.id}`,
      courseId,
      courseName,
      kind: 'assignment',
      title: a.name,
      url: a.htmlUrl,
      dueAt: a.dueAt,
    })),
  );

  return assignments;
}

export async function getAssignmentDetail(courseId: number, assignmentId: number) {
  const a = await canvasJson(
    `courses/${courseId}/assignments/${assignmentId}?include[]=submission`,
  );
  const sub = row(a.submission);
  const status = evaluateAssignmentStatus(a);
  const comments = Array.isArray(sub.submission_comments)
    ? sub.submission_comments.map((c) => {
        const cm = row(c);
        return {
          author: str(cm.author_name),
          comment: str(cm.comment),
          createdAt: str(cm.created_at),
        };
      })
    : [];

  return {
    id: num(a.id),
    courseId,
    name: str(a.name),
    dueAt: str(a.due_at) || null,
    lockAt: str(a.lock_at) || null,
    pointsPossible: typeof a.points_possible === 'number' ? a.points_possible : null,
    submissionTypes: Array.isArray(a.submission_types) ? (a.submission_types as string[]) : [],
    status: status.status,
    statusLabel: status.statusLabel,
    score: typeof sub.score === 'number' ? sub.score : null,
    grade: typeof sub.grade === 'string' ? sub.grade : null,
    submittedAt: str(sub.submitted_at) || null,
    comments,
    htmlUrl: str(a.html_url),
    descriptionMarkdown: htmlToMarkdown(str(a.description), str(a.html_url) || CANVAS_ORIGIN),
  };
}

export async function getCourseGrades(courseId: number) {
  const [enrollments, assignments] = await Promise.all([
    canvasList(`courses/${courseId}/enrollments?user_id=self&per_page=10`),
    listAssignments(courseId),
  ]);
  const self = row(enrollments[0]);
  const grades = row(self.grades);
  return {
    courseId,
    currentScore: typeof grades.current_score === 'number' ? grades.current_score : null,
    finalScore: typeof grades.final_score === 'number' ? grades.final_score : null,
    currentGrade: str(grades.current_grade) || null,
    finalGrade: str(grades.final_grade) || null,
    assignments: assignments.map((a) => ({
      id: a.id,
      name: a.name,
      score: a.score,
      pointsPossible: a.pointsPossible,
      grade: a.grade,
      statusLabel: a.statusLabel,
      dueAt: a.dueAt,
    })),
  };
}

export async function listDiscussions(courseId: number, onlyAnnouncements = false) {
  const query = onlyAnnouncements
    ? `courses/${courseId}/discussion_topics?per_page=50&only_announcements=true`
    : `courses/${courseId}/discussion_topics?per_page=50`;
  const rows = await canvasList(query);
  const courseName = resolveCourseNameFromCache(courseId);
  const list = rows
    .filter((d) => num(d.id) > 0)
    .map((d) => ({
      id: num(d.id),
      title: str(d.title),
      author: str(row(d.author).display_name),
      postedAt: str(d.posted_at) || null,
      lastReplyAt: str(d.last_reply_at) || null,
      readState: str(d.read_state),
      replyCount: num(d.discussion_subentry_count),
      htmlUrl: str(d.html_url),
      messagePreview: htmlToMarkdown(str(d.message), str(d.html_url) || CANVAS_ORIGIN).slice(0, 300),
    }));

  upsertCacheItems(
    courseId,
    onlyAnnouncements ? 'announcement' : 'discussion',
    list.map((d) => ({
      id: `canvas-discussion:${courseId}:${d.id}`,
      courseId,
      courseName,
      kind: onlyAnnouncements ? 'announcement' : 'discussion',
      title: d.title,
      url: d.htmlUrl,
    })),
  );

  return list;
}

export async function getDiscussionDetail(courseId: number, topicId: number) {
  const [topic, view] = await Promise.all([
    canvasJson(`courses/${courseId}/discussion_topics/${topicId}`),
    canvasJson(`courses/${courseId}/discussion_topics/${topicId}/view`).catch(() => ({}) as JsonRow),
  ]);

  const participants = new Map<number, string>();
  if (Array.isArray(view.participants)) {
    for (const p of view.participants) {
      const pr = row(p);
      if (num(pr.id)) participants.set(num(pr.id), str(pr.display_name));
    }
  }

  const formatEntry = (entry: JsonRow): Record<string, unknown> => ({
    id: num(entry.id),
    author: participants.get(num(entry.user_id)) ?? str(entry.user_name) ?? String(num(entry.user_id)),
    createdAt: str(entry.created_at),
    messageMarkdown: htmlToMarkdown(str(entry.message), str(topic.html_url) || CANVAS_ORIGIN),
    replies: Array.isArray(entry.replies) ? entry.replies.map((r) => formatEntry(row(r))) : [],
  });

  const entries = Array.isArray(view.view) ? view.view.map((e) => formatEntry(row(e))) : [];

  return {
    id: num(topic.id),
    courseId,
    title: str(topic.title),
    author: str(row(topic.author).display_name),
    postedAt: str(topic.posted_at) || null,
    htmlUrl: str(topic.html_url),
    messageMarkdown: htmlToMarkdown(str(topic.message), str(topic.html_url) || CANVAS_ORIGIN),
    entries,
  };
}

export async function listModules(courseId: number) {
  const modules = await canvasList(`courses/${courseId}/modules?per_page=50`);
  const result = [];
  for (const m of modules) {
    const mid = num(m.id);
    if (!mid) continue;
    const items = await canvasList(`courses/${courseId}/modules/${mid}/items?per_page=50`);
    result.push({
      id: mid,
      name: str(m.name),
      position: num(m.position),
      items: items.map((i) => ({
        id: num(i.id),
        title: str(i.title),
        type: str(i.type),
        contentId: typeof i.content_id === 'number' ? i.content_id : null,
        pageUrl: str(i.page_url) || null,
        externalUrl: str(i.external_url) || null,
        htmlUrl: str(i.html_url) || null,
      })),
    });
  }
  return result;
}

export async function listPages(courseId: number) {
  const rows = await canvasList(`courses/${courseId}/pages?per_page=50`);
  const courseName = resolveCourseNameFromCache(courseId);
  const pages = rows.map((p) => ({
    url: str(p.url),
    title: str(p.title),
    updatedAt: str(p.updated_at) || null,
    frontPage: p.front_page === true,
    htmlUrl: str(p.html_url),
  }));

  upsertCacheItems(
    courseId,
    'page',
    pages.map((p) => ({
      id: `canvas-page:${courseId}:${p.url}`,
      courseId,
      courseName,
      kind: 'page',
      title: p.title,
      url: p.htmlUrl,
    })),
  );

  return pages;
}

export async function getPageDetail(courseId: number, pageUrl: string) {
  const p = await canvasJson(`courses/${courseId}/pages/${encodeURIComponent(pageUrl)}`);
  return {
    url: str(p.url),
    title: str(p.title),
    updatedAt: str(p.updated_at) || null,
    htmlUrl: str(p.html_url),
    bodyMarkdown: htmlToMarkdown(str(p.body), str(p.html_url) || CANVAS_ORIGIN),
  };
}

export async function getCourseSyllabus(courseId: number) {
  const c = await canvasJson(`courses/${courseId}?include[]=syllabus_body`);
  return {
    courseId,
    name: str(c.name),
    code: str(c.course_code),
    syllabusMarkdown: htmlToMarkdown(str(c.syllabus_body), CANVAS_ORIGIN),
  };
}

export async function getTodoAndCalendar(options?: { startDate?: string; endDate?: string }) {
  const params = new URLSearchParams({ per_page: '50' });
  if (options?.startDate) params.set('start_date', options.startDate);
  if (options?.endDate) params.set('end_date', options.endDate);
  else params.set('all_events', 'false');

  const [todos, events] = await Promise.all([
    canvasList('users/self/todo?per_page=50').catch(() => []),
    canvasList(`calendar_events?${params.toString()}`).catch(() => []),
  ]);

  return {
    todos: todos.map((t) => {
      const a = row(t.assignment);
      return {
        type: str(t.type),
        courseId: num(t.course_id),
        contextName: str(t.context_name),
        assignmentId: num(a.id) || null,
        title: str(a.name) || str(t.title),
        dueAt: str(a.due_at) || null,
        htmlUrl: str(t.html_url),
      };
    }),
    calendarEvents: events.map((e) => ({
      id: num(e.id),
      title: str(e.title),
      contextCode: str(e.context_code),
      contextName: str(e.context_name),
      startAt: str(e.start_at) || null,
      endAt: str(e.end_at) || null,
      locationName: str(e.location_name) || null,
      descriptionMarkdown: htmlToMarkdown(str(e.description), CANVAS_ORIGIN),
      htmlUrl: str(e.html_url),
    })),
  };
}

export async function listConversations(scope: 'inbox' | 'unread' | 'sent' | 'archived' = 'inbox') {
  const rows = await canvasList(`conversations?scope=${scope}&per_page=30`, 5);
  return rows.map((c) => ({
    id: num(c.id),
    subject: str(c.subject),
    workflowState: str(c.workflow_state),
    lastMessage: str(c.last_message),
    lastMessageAt: str(c.last_message_at) || null,
    messageCount: num(c.message_count),
    participants: Array.isArray(c.participants)
      ? c.participants.map((p) => ({ id: num(row(p).id), name: str(row(p).name) }))
      : [],
  }));
}

export async function getConversationDetail(conversationId: number) {
  const c = await canvasJson(`conversations/${conversationId}`);
  const participants = new Map<number, string>();
  if (Array.isArray(c.participants)) {
    for (const p of c.participants) {
      const pr = row(p);
      if (num(pr.id)) participants.set(num(pr.id), str(pr.name));
    }
  }
  return {
    id: num(c.id),
    subject: str(c.subject),
    workflowState: str(c.workflow_state),
    messages: Array.isArray(c.messages)
      ? c.messages.map((m) => {
          const mr = row(m);
          return {
            id: num(mr.id),
            author: participants.get(num(mr.author_id)) ?? String(num(mr.author_id)),
            createdAt: str(mr.created_at),
            body: str(mr.body),
          };
        })
      : [],
  };
}

export function searchCachedCanvasSources(query: string, limit = 30) {
  const cache = loadCache();
  const q = query.trim().toLowerCase();
  const matched = cache.items.filter(
    (item) =>
      !q ||
      item.title.toLowerCase().includes(q) ||
      item.courseName.toLowerCase().includes(q),
  );
  return {
    total: matched.length,
    items: matched.slice(0, limit),
    cacheUpdatedAt: cache.updatedAt ?? null,
  };
}
