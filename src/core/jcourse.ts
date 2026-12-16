import { z } from 'zod';
import { JCOURSE_ORIGIN } from './config.js';
import { requireHumanConfirmation } from './confirm.js';
import { loadCredentials, saveCredentials } from './store.js';

export function getConfiguredJcourseKey(): string | null {
  const envKey = process.env.SJTU_JCOURSE_API_KEY?.trim();
  if (envKey) return envKey;
  const stored = loadCredentials().jcourseApiKey?.trim();
  return stored || null;
}

export function saveJcourseKey(key: string): void {
  const creds = loadCredentials();
  saveCredentials({
    ...creds,
    jcourseApiKey: key.trim(),
    updatedAt: new Date().toISOString(),
  });
}

export function clearJcourseKey(): void {
  const creds = loadCredentials();
  delete creds.jcourseApiKey;
  saveCredentials({
    ...creds,
    updatedAt: new Date().toISOString(),
  });
}

interface JcourseRequestOptions {
  key?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | boolean | string[] | undefined>;
  body?: object;
}

export async function jcourseRequest(
  path: string,
  options: JcourseRequestOptions = {},
): Promise<unknown> {
  const apiKey = options.key?.trim() || getConfiguredJcourseKey();
  if (!apiKey) {
    throw new Error(
      '尚未配置选课社区 (course.sjtu.plus) API Key。请运行 `sjtu jcourse login --key <API_KEY>` 或设置环境变量 `SJTU_JCOURSE_API_KEY`。',
    );
  }

  const url = new URL(`${JCOURSE_ORIGIN}/api/${path.replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(options.query ?? {})) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) url.searchParams.append(k, item);
    } else if (typeof v === 'boolean') {
      url.searchParams.set(k, v ? '1' : '0');
    } else {
      url.searchParams.set(k, String(v));
    }
  }

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(
      options.method && options.method !== 'GET'
        ? `连接选课社区时中断，请先核对操作结果避免重复提交：${err instanceof Error ? err.message : String(err)}`
        : `无法连接选课社区：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (resp.status === 401) {
    throw new Error('选课社区 API Key 无效或已过期，请重新生成并绑定');
  }
  if (resp.status === 403) {
    throw new Error('选课社区拒绝访问（HTTP 403），请检查账号权限');
  }
  if (resp.status === 429) {
    throw new Error('选课社区请求过于频繁（HTTP 429），请稍后再试');
  }
  if ([404, 405].includes(resp.status) && options.method === 'POST' && path.endsWith('/enrollment')) {
    throw new Error(
      '选课社区不支持手动添加该选课记录，请前往 https://course.sjtu.plus/course/mine?type=enrolled 同步',
    );
  }
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`选课社区 HTTP ${resp.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
  }
  if (resp.status === 204) return null;
  return resp.json();
}

const jcourseUserSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().min(1),
});

export async function jcourseMe(key?: string) {
  const data = await jcourseRequest('auth/me', { key });
  return jcourseUserSchema.parse(data);
}

export async function jcourseConnect(key: string) {
  const user = await jcourseMe(key);
  saveJcourseKey(key);
  return user;
}

// ==================== 只读接口 ====================

export function jcourseCourseFilters() {
  return jcourseRequest('course/filter');
}

export function jcourseSearchCourses(options?: {
  q?: string;
  teacherId?: number;
  list?: 'followed' | 'ignored';
  department?: string;
  language?: string;
  categories?: string[];
  targetYears?: string[];
  credit?: number;
  hasReview?: boolean;
  orderBy?: 'rating_score' | 'rating_count' | 'rating_avg';
  ascend?: boolean;
  page?: number;
  pageSize?: number;
}) {
  if (options?.teacherId && options?.list) {
    throw new Error('teacherId 与 list 不能同时指定');
  }
  const path = options?.teacherId
    ? `teacher/${options.teacherId}/course`
    : `course/${options?.list ?? ''}`;
  return jcourseRequest(path, {
    query: {
      q: options?.q,
      department: options?.department,
      language: options?.language,
      categories: options?.categories,
      target_years: options?.targetYears,
      credit: options?.credit,
      has_review: options?.hasReview,
      order_by: options?.orderBy,
      ascend: options?.ascend,
      page: options?.page,
      page_size: options?.pageSize,
    },
  });
}

export function jcourseHotCourses(options?: { period?: 'week' | 'month'; limit?: number }) {
  return jcourseRequest('course/hot', {
    query: { period: options?.period, limit: options?.limit },
  });
}

export function jcourseGetCourse(courseId: number) {
  return jcourseRequest(`course/${courseId}`);
}

export function jcourseTeacherFilters() {
  return jcourseRequest('teacher/filter');
}

export function jcourseSearchTeachers(options?: {
  q?: string;
  department?: string;
  title?: string;
  page?: number;
  pageSize?: number;
}) {
  return jcourseRequest('teacher/', {
    query: {
      q: options?.q,
      department: options?.department,
      title: options?.title,
      page: options?.page,
      page_size: options?.pageSize,
    },
  });
}

export function jcourseGetTeacher(teacherId: number) {
  return jcourseRequest(`teacher/${teacherId}`);
}

export function jcourseReviewFilters(courseId: number) {
  return jcourseRequest(`course/${courseId}/review/filter`);
}

export function jcourseReviewTrend(courseId: number) {
  return jcourseRequest(`course/${courseId}/review/trend`);
}

export async function jcourseSearchReviews(options?: {
  courseId?: number;
  list?: 'mine' | 'followed';
  q?: string;
  semester?: string;
  rating?: number;
  orderBy?: 'like_count' | 'created_at' | 'updated_at';
  ascend?: boolean;
  page?: number;
  pageSize?: number;
}) {
  if (options?.courseId && options?.list) {
    throw new Error('courseId 与 list 不能同时指定');
  }
  const query = {
    q: options?.q,
    semester: options?.semester,
    rating: options?.rating,
    order_by: options?.orderBy,
    ascend: options?.ascend,
    page: options?.page,
    page_size: options?.pageSize,
  };
  if (options?.courseId) {
    return jcourseRequest(`course/${options.courseId}/review`, { query });
  }
  if (options?.list === 'mine') {
    const me = await jcourseMe();
    return jcourseRequest(`user/${me.id}/review`, { query });
  }
  return jcourseRequest(options?.list === 'followed' ? 'review/followed' : 'review', { query });
}

export function jcourseGetReview(reviewId: number) {
  return jcourseRequest(`review/${reviewId}`);
}

export function jcourseEnrollments() {
  return jcourseRequest('course/enrolled');
}

export async function jcoursePoints(options?: { page?: number; pageSize?: number }) {
  const me = await jcourseMe();
  return jcourseRequest(`user/${me.id}/point`, {
    query: { page: options?.page, page_size: options?.pageSize },
  });
}

export function jcourseAnnouncements() {
  return jcourseRequest('announcement/');
}

// ==================== 写操作（强制人工确认） ====================

export async function jcourseSetNotification(
  courseId: number,
  level: 0 | 1 | 2,
  confirmToken?: string,
) {
  const labels = { 0: '普通 (0)', 1: '关注 (1)', 2: '忽略 (2)' } as const;
  await requireHumanConfirmation(
    {
      action: 'jcourse_set_notification',
      title: '修改选课社区课程关注状态',
      target: `课程 #${courseId}`,
      details: [`状态将设为：${labels[level]}`],
    },
    confirmToken,
  );
  return jcourseRequest(`course/${courseId}/notification`, {
    method: 'POST',
    body: { level },
  });
}

export async function jcourseCreateReview(
  input: {
    courseId: number;
    rating: number;
    content: string;
    score?: string;
    semester?: string;
  },
  confirmToken?: string,
) {
  await requireHumanConfirmation(
    {
      action: 'jcourse_create_review',
      title: '发布选课社区课程评价',
      target: `课程 #${input.courseId}`,
      details: [
        `评分：${input.rating} / 5`,
        ...(input.semester ? [`学期：${input.semester}`] : []),
        ...(input.score ? [`成绩：${input.score}`] : []),
        `内容预览：${input.content.slice(0, 200)}`,
      ],
      warning: '评价发布后将在选课社区公开展示。',
    },
    confirmToken,
  );
  return jcourseRequest('review/', {
    method: 'POST',
    body: {
      course_id: input.courseId,
      rating: input.rating,
      content: input.content,
      score: input.score,
      semester: input.semester,
    },
  });
}

export async function jcourseUpdateReview(
  input: {
    reviewId: number;
    rating: number;
    content: string;
    score?: string;
    semester?: string;
  },
  confirmToken?: string,
) {
  await requireHumanConfirmation(
    {
      action: 'jcourse_update_review',
      title: '修改选课社区课程评价',
      target: `评价 #${input.reviewId}`,
      details: [
        `评分：${input.rating} / 5`,
        ...(input.semester ? [`学期：${input.semester}`] : []),
        ...(input.score ? [`成绩：${input.score}`] : []),
        `内容预览：${input.content.slice(0, 200)}`,
      ],
    },
    confirmToken,
  );
  return jcourseRequest(`review/${input.reviewId}`, {
    method: 'PUT',
    body: {
      rating: input.rating,
      content: input.content,
      score: input.score,
      semester: input.semester,
    },
  });
}

export async function jcourseDeleteReview(reviewId: number, confirmToken?: string) {
  await requireHumanConfirmation(
    {
      action: 'jcourse_delete_review',
      title: '删除选课社区课程评价',
      target: `评价 #${reviewId}`,
      details: [`将永久删除选课社区评价 #${reviewId}`],
      warning: '删除后无法恢复。',
    },
    confirmToken,
  );
  return jcourseRequest(`review/${reviewId}`, { method: 'DELETE' });
}

export async function jcourseVoteReview(
  reviewId: number,
  voteType: -1 | 0 | 1,
  confirmToken?: string,
) {
  const label = voteType === 1 ? '赞同 (+1)' : voteType === -1 ? '反对 (-1)' : '取消投票 (0)';
  await requireHumanConfirmation(
    {
      action: 'jcourse_vote_review',
      title: '对选课社区评价投票',
      target: `评价 #${reviewId}`,
      details: [`投票操作：${label}`],
    },
    confirmToken,
  );
  return jcourseRequest(`review/${reviewId}/vote`, {
    method: 'POST',
    body: { vote_type: voteType },
  });
}

export async function jcourseAddEnrollment(
  courseId: number,
  semester: string,
  confirmToken?: string,
) {
  await requireHumanConfirmation(
    {
      action: 'jcourse_add_enrollment',
      title: '添加选课社区个人选课记录',
      target: `课程 #${courseId}`,
      details: [`学期：${semester}`, '注意：仅记录在选课社区，不会影响学校教务系统选课。'],
    },
    confirmToken,
  );
  return jcourseRequest(`course/${courseId}/enrollment`, {
    method: 'POST',
    body: { semester },
  });
}

export async function jcourseDeleteEnrollment(enrollmentId: number, confirmToken?: string) {
  await requireHumanConfirmation(
    {
      action: 'jcourse_delete_enrollment',
      title: '删除选课社区个人选课记录',
      target: `记录 #${enrollmentId}`,
      details: [`仅删除选课社区中的个人记录 #${enrollmentId}。`],
    },
    confirmToken,
  );
  return jcourseRequest(`course/enrollment/${enrollmentId}`, { method: 'DELETE' });
}
