import { createWriteStream, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import { z } from 'zod';
import {
  CANVAS_ORIGIN,
  VIDEO_API_BASE,
  VIDEO_HOME,
  VIDEO_ME_URL,
  VIDEO_ORIGIN,
  downloadsRoot,
} from './config.js';
import { canvasJson, canvasList, fetchWithPersistedJar } from './auth.js';
import {
  formatTranscriptSegments,
  safeFileName,
  type TranscriptSegment,
} from './format.js';

const objSchema = z.record(z.string(), z.unknown());
const posInt = z.coerce.number().int().positive();

const VIDEO_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  Referer: VIDEO_HOME,
};

export interface ClassroomCourse {
  id: number;
  code: string;
  name: string;
}

export interface ClassroomVideo {
  id: number;
  start: string;
  end: string;
  room: string;
  period: string;
}

export interface ClassroomStream {
  url: string;
  view: number;
  duration: number;
}

export interface ClassroomTranscript {
  videoId: number;
  segments: TranscriptSegment[];
}

class VideoAuthError extends Error {
  constructor(message = '交大视频会话已失效') {
    super(message);
    this.name = 'VideoAuthError';
  }
}

function checkIdentityPayload(payload: unknown): void {
  const parsed = objSchema.safeParse(payload);
  if (
    !parsed.success ||
    String(parsed.data.code) !== '0' ||
    !objSchema.safeParse(parsed.data.result).data?.user
  ) {
    throw new VideoAuthError();
  }
}

async function rawVideoGet(
  url: string,
  extraHeaders?: Record<string, string>,
  loginStatus?: number,
): Promise<unknown> {
  const resp = await fetchWithPersistedJar(url, {
    method: 'GET',
    headers: { ...VIDEO_HEADERS, ...extraHeaders },
  });

  if (
    resp.status === 401 ||
    resp.status === 403 ||
    resp.status === loginStatus ||
    (resp.status >= 300 && resp.status < 400)
  ) {
    await resp.body?.cancel();
    throw new VideoAuthError();
  }

  if (!resp.ok) {
    await resp.body?.cancel();
    const err = new Error(`交大视频接口返回 HTTP ${resp.status}`);
    if ([408, 500, 502, 503, 504].includes(resp.status)) {
      err.cause = 'transient';
    }
    throw err;
  }

  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new VideoAuthError('交大视频返回非 JSON 数据，会话可能已失效');
  }
}

/** 借道 Canvas LTI 换取直达交大视频的一次性登录链接（无需用户再次扫码）。 */
async function resolveCanvasClassroomLoginUrl(): Promise<string> {
  const courses = await canvasList('courses?enrollment_state=active&per_page=100');
  for (const course of courses) {
    const cid = typeof course.id === 'number' ? course.id : 0;
    if (!cid) continue;
    const tabs = await canvasList(`courses/${cid}/tabs`).catch(() => []);
    const tab = tabs.find((t) => {
      const label = typeof t.label === 'string' ? t.label : '';
      return label.includes('课堂视频') && !label.includes('旧版');
    });
    if (!tab || typeof tab.html_url !== 'string') continue;
    const toolUrl = new URL(tab.html_url, CANVAS_ORIGIN);
    if (toolUrl.origin !== CANVAS_ORIGIN) continue;

    const sessionResp = await canvasJson(
      `/login/session_token?${new URLSearchParams({ return_to: toolUrl.href })}`,
    );
    const sessionUrl = z.object({ session_url: z.string() }).parse(sessionResp).session_url;
    const parsed = new URL(sessionUrl);
    if (parsed.origin !== CANVAS_ORIGIN) {
      throw new Error('Canvas 返回了非法课堂登录地址');
    }
    return parsed.href;
  }
  throw new Error('当前活跃的 Canvas 课程中未找到「课堂视频」LTI 入口');
}

let loginInFlight: Promise<void> | null = null;

/** 无感通过 Canvas LTI 自动登录交大视频（纯 HTTP + Cheerio 自动提交 LTI 表单）。 */
export async function loginClassroomViaCanvas(): Promise<void> {
  if (loginInFlight) return loginInFlight;
  loginInFlight = (async () => {
    let url = new URL(await resolveCanvasClassroomLoginUrl());
    let method: 'GET' | 'POST' = 'GET';
    let body: string | undefined;

    for (let step = 0; step < 15; step++) {
      if (![CANVAS_ORIGIN, VIDEO_ORIGIN].includes(url.origin)) {
        throw new Error(`课堂视频登录跳转到了非预期站点：${url.origin}`);
      }

      if (url.origin === VIDEO_ORIGIN && url.pathname === new URL(VIDEO_HOME).pathname) {
        const token =
          url.searchParams.get('jwt_token') ??
          new URLSearchParams(url.hash.split('?')[1] ?? '').get('jwt_token');
        if (token) {
          const identity = await rawVideoGet(VIDEO_ME_URL, { 'jwt-token': token }, 500);
          checkIdentityPayload(identity);
          return;
        }
      }

      const resp = await fetchWithPersistedJar(url.href, {
        method,
        body,
        headers:
          body === undefined
            ? undefined
            : { 'Content-Type': 'application/x-www-form-urlencoded' },
      });

      const location = resp.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(resp.status) && location) {
        url = new URL(location, url);
        if (![307, 308].includes(resp.status)) {
          method = 'GET';
          body = undefined;
        }
        await resp.body?.cancel();
        continue;
      }

      if (resp.status !== 200) {
        await resp.body?.cancel();
        throw new Error(`课堂视频 LTI 登录返回 HTTP ${resp.status}`);
      }

      const html = await resp.text();
      const $ = load(html);
      const form = $('#tool_form, #authorization_redirect_form').first();
      if (!form.length || form.attr('method')?.toLowerCase() !== 'post' || !form.attr('action')) {
        throw new Error('课堂视频 LTI 登录表单结构已变化');
      }
      const values = new URLSearchParams();
      form.find('input[name]').each((_, el) => {
        const name = $(el).attr('name');
        if (name) values.append(name, $(el).attr('value') ?? '');
      });
      url = new URL(form.attr('action')!, url);
      method = 'POST';
      body = values.toString();
    }

    throw new Error('课堂视频 LTI 登录跳转次数过多');
  })().finally(() => {
    loginInFlight = null;
  });
  return loginInFlight;
}

async function videoRequestJson(url: string): Promise<unknown> {
  const loginStatus = url === VIDEO_ME_URL ? 500 : undefined;
  const attempt = async () => {
    try {
      return await rawVideoGet(url, undefined, loginStatus);
    } catch (err) {
      if (err instanceof VideoAuthError) {
        await loginClassroomViaCanvas();
        return await rawVideoGet(url, undefined, loginStatus);
      }
      throw err;
    }
  };

  try {
    return await attempt();
  } catch (err) {
    if (err instanceof Error && err.cause === 'transient') {
      await delay(300);
      return await attempt();
    }
    throw err;
  }
}

function unwrapVideoPayload(payload: unknown): unknown {
  const parsed = objSchema.safeParse(payload);
  if (!parsed.success) throw new Error('交大视频返回数据格式异常');
  const data = parsed.data;
  if (data.status === 401 || data.status === 403 || String(data.code) === '-1') {
    throw new VideoAuthError();
  }
  if (
    data.ok === false ||
    data.dataOk === false ||
    (typeof data.status === 'number' && data.status !== 200)
  ) {
    throw new Error('交大视频接口请求失败');
  }
  return data.result ?? data.data;
}

export async function checkClassroomLogin(): Promise<boolean> {
  try {
    const resp = await videoRequestJson(VIDEO_ME_URL);
    checkIdentityPayload(resp);
    return true;
  } catch {
    return false;
  }
}

async function allVideoPages(path: string, params: Record<string, string>): Promise<unknown[]> {
  const records: unknown[] = [];
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({
      ...params,
      'page.pageIndex': String(page),
      'page.pageSize': '1000',
    });
    const response = await videoRequestJson(`${VIDEO_API_BASE}/${path}?${query}`);
    const data = unwrapVideoPayload(response);
    // 官方空列表第一页返回 records: null
    if (
      page === 1 &&
      z.object({ ok: z.literal(true), dataOk: z.literal(true) }).safeParse(response).success &&
      z
        .object({ records: z.null(), rowCount: z.literal(0), pageCount: z.literal(0) })
        .safeParse(data).success
    ) {
      return [];
    }
    const parsed = z
      .object({
        records: z.array(z.unknown()),
        pageCount: z.number().int().nonnegative().optional(),
      })
      .safeParse(data);
    if (!parsed.success) throw new Error('交大视频分页列表格式已变化');
    records.push(...parsed.data.records);
    if (
      parsed.data.pageCount !== undefined
        ? page >= parsed.data.pageCount
        : parsed.data.records.length < 1000
    ) {
      return records;
    }
  }
}

export async function listClassroomCourses(query?: string): Promise<ClassroomCourse[]> {
  await videoRequestJson(VIDEO_ME_URL);
  const termResp = await videoRequestJson(`${VIDEO_API_BASE}/list/termYear`);
  const terms = z
    .array(z.object({ id: posInt, currentTerm: z.boolean().optional() }))
    .safeParse(Array.isArray(termResp) ? termResp : unwrapVideoPayload(termResp));
  if (!terms.success) throw new Error('交大视频学期列表格式已变化');
  const term = terms.data.find((t) => t.currentTerm) ?? terms.data.at(-1);
  if (!term) return [];

  const records = await allVideoPages('myself/curriculum', {
    acteId: String(term.id),
    courBeginTime: '',
    courEndTime: '',
  });

  const vodExtra = await allVideoPages('group_subject_vod_list/t-1', {
    'page.orders[0].asc': 'false',
    'page.orders[0].field': 'courBeginTime',
  });
  for (const raw of vodExtra) {
    const parsed = z.object({ acteId: posInt }).safeParse(raw);
    if (parsed.success && parsed.data.acteId === term.id) {
      records.push(raw);
    }
  }

  const courses = new Map<number, ClassroomCourse>();
  for (const raw of records) {
    const c = z
      .object({ teclId: posInt.nullable(), subjCode: z.string().nullish(), subjName: z.string() })
      .safeParse(raw);
    if (c.success && c.data.teclId) {
      courses.set(c.data.teclId, {
        id: c.data.teclId,
        code: c.data.subjCode ?? '',
        name: c.data.subjName,
      });
    }
  }

  let result = [...courses.values()];
  if (query?.trim()) {
    const q = query.trim().toLowerCase();
    result = result.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q),
    );
  }
  return result;
}

export async function listClassroomVideos(courseId: number): Promise<ClassroomVideo[]> {
  const cid = posInt.parse(courseId);
  const records = await allVideoPages('subject_vod_list_new', {
    teclIds: String(cid),
    'page.orders[0].asc': 'false',
    'page.orders[0].field': 'courBeginTime',
  });
  return records.map((raw) => {
    const v = z
      .object({
        id: posInt,
        courBeginTime: z.string(),
        courEndTime: z.string(),
        clroName: z.string().nullish(),
        letiNumber: z.union([z.string(), z.number()]).nullish(),
      })
      .parse(raw);
    return {
      id: v.id,
      start: v.courBeginTime,
      end: v.courEndTime,
      room: v.clroName ?? '',
      period: String(v.letiNumber ?? ''),
    };
  });
}

export function parseClassroomStreams(payload: unknown): ClassroomStream[] {
  const parsed = z
    .object({
      courseVodViewList: z.array(
        z.object({
          url: z.string(),
          viewNum: posInt,
          vodTime: z.coerce.number().nonnegative().nullish(),
        }),
      ),
    })
    .safeParse(payload);
  if (!parsed.success) throw new Error('暂未获取到可播放录像，请稍后重试');
  return parsed.data.courseVodViewList.map((stream) => {
    const url = new URL(stream.url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'live.sjtu.edu.cn' ||
      (url.port && url.port !== '443') ||
      url.username ||
      url.password ||
      !url.pathname.toLowerCase().endsWith('.mp4')
    ) {
      throw new Error(`交大视频返回了不支持的媒体地址：${url.hostname}`);
    }
    return {
      url: url.href,
      view: stream.viewNum,
      duration: stream.vodTime ?? 0,
    };
  });
}

export async function getClassroomStreams(videoId: number): Promise<ClassroomStream[]> {
  const vid = posInt.parse(videoId);
  const resp = await videoRequestJson(`${VIDEO_API_BASE}/course_vod_urls_new?courseId=${vid}`);
  return parseClassroomStreams(unwrapVideoPayload(resp));
}

export async function downloadClassroomVideo(
  videoId: number,
  view?: number,
  targetDir?: string,
): Promise<{ videoId: number; view: number; path: string; duration: number }> {
  const streams = await getClassroomStreams(videoId);
  if (!streams.length) throw new Error('该录像暂无可用视频流');
  const chosen = view ? streams.find((s) => s.view === view) : streams[0];
  if (!chosen) throw new Error(`未找到机位画面 ${view}（可用：${streams.map((s) => s.view).join(', ')}）`);

  const dir = targetDir ?? join(downloadsRoot(), 'videos');
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, safeFileName(`video-${videoId}-view${chosen.view}.mp4`));

  const resp = await fetch(chosen.url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(600_000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`下载课堂视频失败（HTTP ${resp.status}）`);
  }
  await pipeline(Readable.fromWeb(resp.body as never), createWriteStream(filePath));
  return {
    videoId,
    view: chosen.view,
    path: filePath,
    duration: chosen.duration,
  };
}

const segmentSchema = z
  .object({
    bg: z.number().nonnegative(),
    ed: z.number().nonnegative(),
    res: z.string(),
  })
  .refine((v) => v.ed >= v.bg);

const transcriptDataSchema = z.object({
  afterAssemblyList: z.array(segmentSchema),
});

export function parseClassroomTranscript(
  data: unknown,
  videoId: number,
): ClassroomTranscript | null {
  if (data === null) return null;
  const parsed = transcriptDataSchema.safeParse(data);
  if (!parsed.success) throw new Error('交大视频 AI 字幕数据格式已变化');
  const segments = parsed.data.afterAssemblyList
    .map(({ bg, ed, res }) => ({ startMs: bg, endMs: ed, text: res.trim() }))
    .filter(({ text }) => text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);
  return segments.length ? { videoId, segments } : null;
}

const transcriptCache = new Map<number, { data: ClassroomTranscript | null; expiresAt: number }>();

export async function getClassroomTranscript(videoId: number): Promise<ClassroomTranscript | null> {
  const vid = posInt.parse(videoId);
  const cached = transcriptCache.get(vid);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const response = await videoRequestJson(
    `${VIDEO_API_BASE}/course/ai/translate/${vid}?useOriginal=true`,
  );
  const isEmpty = z
    .object({ code: z.null(), status: z.literal(200), ok: z.literal(true), data: z.null() })
    .safeParse(response).success;

  const transcript = parseClassroomTranscript(isEmpty ? null : unwrapVideoPayload(response), vid);
  transcriptCache.set(vid, { data: transcript, expiresAt: Date.now() + 5 * 60_000 });
  return transcript;
}

export async function readClassroomTranscriptRange(input: {
  videoId: number;
  startSeconds?: number;
  endSeconds?: number;
  offset?: number;
  limit?: number;
}) {
  const startSeconds = input.startSeconds ?? 0;
  const endSeconds = input.endSeconds ?? startSeconds + 300;
  const offset = input.offset ?? 0;
  const limit = Math.min(Math.max(input.limit ?? 6000, 1), 15000);

  if (endSeconds <= startSeconds) {
    throw new Error('endSeconds 必须大于 startSeconds');
  }

  const transcript = await getClassroomTranscript(input.videoId);
  const segments =
    transcript?.segments.filter(
      (s) => s.endMs > startSeconds * 1000 && s.startMs < endSeconds * 1000,
    ) ?? [];
  const fullText = segments.length ? formatTranscriptSegments(segments) : '';

  return {
    videoId: input.videoId,
    available: transcript !== null,
    startSeconds,
    endSeconds,
    text: fullText.slice(offset, offset + limit),
    totalCharacters: fullText.length,
    nextOffset: offset + limit < fullText.length ? offset + limit : null,
    nextStartSeconds: transcript?.segments.some((s) => s.endMs > endSeconds * 1000)
      ? endSeconds
      : null,
  };
}

export async function exportClassroomTranscripts(input: {
  courseId?: number;
  videoIds: number[];
  directory?: string;
}) {
  const dir = input.directory ?? join(downloadsRoot(), 'transcripts');
  mkdirSync(dir, { recursive: true });

  let courseName = '';
  const videoMeta = new Map<number, ClassroomVideo>();
  if (input.courseId) {
    const courses = await listClassroomCourses();
    courseName = courses.find((c) => c.id === input.courseId)?.name ?? `course-${input.courseId}`;
    const videos = await listClassroomVideos(input.courseId);
    for (const v of videos) videoMeta.set(v.id, v);
  }

  const results: Array<{
    videoId: number;
    status: 'saved' | 'unavailable' | 'failed';
    path?: string;
    error?: string;
  }> = [];

  for (const vid of [...new Set(input.videoIds)]) {
    try {
      const transcript = await getClassroomTranscript(vid);
      if (!transcript) {
        results.push({ videoId: vid, status: 'unavailable' });
        continue;
      }
      const meta = videoMeta.get(vid);
      const header = meta
        ? `${courseName} · ${meta.start} · 第 ${meta.period || '?'} 节\n录像 ID：${vid}\n\n`
        : `录像 ID：${vid}\n\n`;
      const baseName = meta
        ? safeFileName(`${courseName}-${meta.start}-${vid}`)
        : safeFileName(`transcript-${vid}`);
      const filePath = join(dir, `${baseName}.txt`);
      await writeFile(filePath, `${header}${formatTranscriptSegments(transcript.segments)}`, 'utf8');
      results.push({ videoId: vid, status: 'saved', path: filePath });
    } catch (err) {
      results.push({
        videoId: vid,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { directory: dir, results };
}
