import { z } from 'zod';
import { GRADUATE_ORIGIN, JACCOUNT_ORIGIN } from './config.js';
import { AuthRequiredError, fetchWithPersistedJar } from './auth.js';
import { loadCookieJar, saveCookieJar } from './store.js';
import { currentSemester, semesterSchema } from './teaching.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const GRAD_ENTRY_URL = `${GRADUATE_ORIGIN}/gsapp/sys/wdkbapp/*default/index.do?THEME=purple&EMAP_LANG=zh#/xskcb`;
const GRAD_SCHEDULE_URL = `${GRADUATE_ORIGIN}/gsapp/sys/wdkbapp/modules/xskcb/xspkjgcx.do`;
const GRAD_COURSES_URL = `${GRADUATE_ORIGIN}/gsapp/sys/wdkbapp/modules/xskcb/xsjxrwcx.do`;

function toGradTermCode(semester: string): string {
  const valid = semesterSchema.parse(semester);
  const [startYear, endYear, term] = valid.split('-');
  const suffixMap: Record<string, string> = { '1': '09', '2': '02', '3': '06' };
  const year = term === '1' ? startYear! : endYear!;
  return `${year}${suffixMap[term!]!}`;
}

function decodeWeekMask(mask: string): number[] {
  const weeks: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === '1') weeks.push(i + 1);
  }
  return weeks;
}

/** 通过现有 jAccount CookieJar 静默建立研究生教学系统 (yjs.sjtu.edu.cn) 会话。 */
async function renewGraduateSession(): Promise<boolean> {
  const jar = loadCookieJar();
  let current = new URL(GRAD_ENTRY_URL);

  for (let hop = 0; hop < 14; hop++) {
    if (current.origin !== GRADUATE_ORIGIN && current.origin !== JACCOUNT_ORIGIN) {
      return false;
    }
    const cookie = jar.getCookieStringSync(current.href);
    const resp = await fetch(current.href, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });

    for (const sc of resp.headers.getSetCookie()) {
      try {
        jar.setCookieSync(sc, current.href);
      } catch {
        // ignore
      }
    }

    const location = resp.headers.get('location');
    await resp.body?.cancel();

    if (resp.status === 200 && current.origin === GRADUATE_ORIGIN) {
      saveCookieJar(jar);
      return true;
    }
    if (resp.status >= 300 && resp.status < 400 && location) {
      current = new URL(location, current);
      continue;
    }
    break;
  }

  saveCookieJar(jar);
  return false;
}

const gradEnvelopeSchema = z.object({
  code: z.union([z.string(), z.number()]),
  msg: z.string().nullish(),
  datas: z.record(z.string(), z.unknown()).nullish(),
});

async function gradPostJson(url: string, params: Record<string, string>) {
  const sendOnce = () =>
    fetchWithPersistedJar(url, {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_UA,
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Referer: GRAD_ENTRY_URL,
      },
      body: new URLSearchParams(params).toString(),
    });

  let resp = await sendOnce();
  const needsAuth = (r: Response) =>
    r.status === 401 ||
    (r.status >= 300 && r.status < 400) ||
    (r.headers.get('content-type') ?? '').includes('text/html');

  if (needsAuth(resp)) {
    await resp.body?.cancel();
    const ok = await renewGraduateSession();
    if (!ok) {
      throw new AuthRequiredError('研究生教务系统会话已失效，请运行 sjtu login 重新扫码登录');
    }
    resp = await sendOnce();
    if (needsAuth(resp)) {
      await resp.body?.cancel();
      throw new AuthRequiredError('研究生教务系统会话已失效，请运行 sjtu login 重新扫码登录');
    }
  }

  if (!resp.ok) {
    throw new Error(`研究生教务系统 HTTP ${resp.status}`);
  }
  const raw = await resp.json();
  const parsed = gradEnvelopeSchema.parse(raw);
  if (String(parsed.code) !== '0') {
    throw new Error(`研究生教务系统返回错误：${parsed.msg ?? parsed.code}`);
  }
  return parsed.datas ?? {};
}

const gradScheduleRowSchema = z.object({
  BJDM: z.string().min(1),
  BJMC: z.string().nullish(),
  JASMC: z.string().nullish(),
  JSJCDM: z.coerce.number().int().min(1).max(20),
  JSXM: z.string().nullish(),
  KBBZ: z.string().nullish(),
  KCDM: z.string().nullish(),
  KCMC: z.string().min(1),
  KSJCDM: z.coerce.number().int().min(1).max(20),
  WID: z.string().nullish(),
  XQ: z.coerce.number().int().min(1).max(7),
  ZCBH: z.string().regex(/^[01]+$/),
  ZCMC: z.string().nullish(),
});

const gradCourseRowSchema = z.object({
  BJDM: z.string().min(1),
  BJMC: z.string().nullish(),
  KCDM: z.string().nullish(),
  KCMC: z.string().nullish(),
  RKJS: z.string().nullish(),
  SCSKRQ: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}/)
    .transform((v) => v.slice(0, 10))
    .nullish(),
  XKBZ: z.string().nullish(),
  XQDM_DISPLAY: z.string().nullish(),
});

export async function getGraduateSchedule(options?: { semester?: string }) {
  const semester = options?.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const xnxqdm = toGradTermCode(semester);

  const [scheduleData, coursesData] = await Promise.all([
    gradPostJson(GRAD_SCHEDULE_URL, { XNXQDM: xnxqdm, pageNumber: '1', pageSize: '500' }),
    gradPostJson(GRAD_COURSES_URL, { XNXQDM: xnxqdm, pageNumber: '1', pageSize: '500' }),
  ]);

  const rawScheduleRows =
    (scheduleData.xspkjgcx as { rows?: unknown[] } | undefined)?.rows ?? [];
  const rawCourseRows =
    (coursesData.xsjxrwcx as { rows?: unknown[] } | undefined)?.rows ?? [];

  const scheduleRows = rawScheduleRows
    .map((r) => gradScheduleRowSchema.safeParse(r))
    .filter((r) => r.success)
    .map((r) => r.data);

  const courseRows = rawCourseRows
    .map((r) => gradCourseRowSchema.safeParse(r))
    .filter((r) => r.success)
    .map((r) => r.data);

  // 推算学期第一周周一日期
  const startCandidates = new Set<string>();
  for (const c of courseRows) {
    if (!c.SCSKRQ) continue;
    const offsets = scheduleRows
      .filter((s) => s.BJDM === c.BJDM)
      .flatMap((s) => {
        const firstWeek = decodeWeekMask(s.ZCBH)[0];
        return firstWeek !== undefined ? [(firstWeek - 1) * 7 + (s.XQ - 1)] : [];
      });
    if (offsets.length === 0) continue;
    const firstDate = new Date(`${c.SCSKRQ}T00:00:00Z`);
    if (Number.isFinite(firstDate.getTime())) {
      const monday = new Date(firstDate.getTime() - Math.min(...offsets) * 86_400_000);
      startCandidates.add(monday.toISOString().slice(0, 10));
    }
  }
  const semesterStartMonday = startCandidates.size === 1 ? [...startCandidates][0]! : null;

  const courseByClass = new Map(courseRows.map((c) => [c.BJDM, c]));

  return {
    semester,
    termCode: xnxqdm,
    semesterStartMonday,
    items: scheduleRows.map((r) => {
      const meta = courseByClass.get(r.BJDM);
      return {
        courseCode: r.KCDM ?? meta?.KCDM ?? undefined,
        courseName: r.KCMC,
        classCode: r.BJDM,
        className: r.BJMC ?? meta?.BJMC ?? undefined,
        teacher: r.JSXM ?? meta?.RKJS ?? undefined,
        weekday: r.XQ,
        startPeriod: r.KSJCDM,
        endPeriod: r.JSJCDM,
        weeks: decodeWeekMask(r.ZCBH),
        weeksLabel: r.ZCMC ?? undefined,
        campus: meta?.XQDM_DISPLAY ?? undefined,
        classroom: r.JASMC ?? undefined,
        note: r.KBBZ ?? meta?.XKBZ ?? undefined,
      };
    }),
  };
}
