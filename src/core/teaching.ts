import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'cheerio';
import { z } from 'zod';
import { JACCOUNT_ORIGIN, TEACHING_ORIGIN, downloadsRoot } from './config.js';
import { AuthRequiredError, fetchWithPersistedJar } from './auth.js';
import { loadCookieJar, saveCookieJar } from './store.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const TEACHING_LOGIN_URL = `${TEACHING_ORIGIN}/jaccountlogin`;

/** 返回当前交大学期字符串（YYYY-YYYY-N，1=秋 2=春 3=夏）。 */
export function currentSemester(now = new Date()): string {
  // 按东八区计算当前年月
  const shanghai = new Date(now.getTime() + 8 * 60 * 60_000);
  const year = shanghai.getUTCFullYear();
  const month = shanghai.getUTCMonth() + 1;
  if (month >= 9) return `${year}-${year + 1}-1`;
  if (month === 1) return `${year - 1}-${year}-1`;
  if (month >= 2 && month <= 6) return `${year - 1}-${year}-2`;
  return `${year - 1}-${year}-3`;
}

export const semesterSchema = z
  .string()
  .regex(/^\d{4}-\d{4}-[123]$/, '学期格式须为 YYYY-YYYY-N（1=秋，2=春，3=夏）')
  .refine(
    (s) => Number(s.slice(5, 9)) === Number(s.slice(0, 4)) + 1,
    '学年必须为相邻两年（例如 2025-2026-2）',
  );

export function toTeachingTermParams(semester: string): { xnm: string; xqm: string } {
  const valid = semesterSchema.parse(semester);
  const [year, , term] = valid.split('-');
  const termMap: Record<string, string> = { '1': '3', '2': '12', '3': '16' };
  return { xnm: year!, xqm: termMap[term!]! };
}

function formatSemesterFromCodes(xnm: string, xqm: string): string {
  const termMap: Record<string, string> = { '3': '1', '12': '2', '16': '3' };
  const y = Number(xnm);
  return `${xnm}-${Number.isFinite(y) ? y + 1 : ''}-${termMap[xqm] ?? xqm}`;
}

function htmlToPlainText(html: string): string {
  const $ = load(html, {}, false);
  $('script,style,iframe').remove();
  $('br').replaceWith('\n');
  $('p,li,div,tr').append('\n');
  return $.root()
    .text()
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function formPostInit(params: Record<string, string>, referer: string): RequestInit {
  return {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_UA,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: referer,
    },
    body: new URLSearchParams(params).toString(),
  };
}

/**
 * 通过已保存的 jAccount SSO Cookie 静默建立教学信息服务网 (i.sjtu.edu.cn) 会话。
 */
export async function renewTeachingSession(): Promise<boolean> {
  const jar = loadCookieJar();
  let current = new URL(TEACHING_LOGIN_URL);

  for (let hop = 0; hop < 12; hop++) {
    if (current.origin !== TEACHING_ORIGIN && current.origin !== JACCOUNT_ORIGIN) {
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
        // ignore malformed cookies
      }
    }

    const location = resp.headers.get('location');
    await resp.body?.cancel();

    if (resp.status === 200 && current.origin === TEACHING_ORIGIN) {
      saveCookieJar(jar);
      return true;
    }
    if (resp.status >= 300 && resp.status < 400 && location) {
      const next = new URL(location, current);
      if (next.origin === 'http://i.sjtu.edu.cn') {
        next.protocol = 'https:';
      }
      current = next;
      continue;
    }
    break;
  }

  saveCookieJar(jar);
  return false;
}

function isTeachingAuthFailure(resp: Response): boolean {
  if (resp.status === 901 || resp.status === 401) return true;
  if (resp.status >= 300 && resp.status < 400) {
    const loc = resp.headers.get('location') ?? '';
    return loc.includes('jaccount') || loc.includes('login');
  }
  return false;
}

async function teachingFetchRaw(url: string, init: RequestInit = {}): Promise<Response> {
  const parsed = new URL(url, TEACHING_ORIGIN);
  if (parsed.origin !== TEACHING_ORIGIN) {
    throw new Error(`非法教学信息服务网地址：${parsed.href}`);
  }
  const headers = new Headers(init.headers);
  if (!headers.has('User-Agent')) headers.set('User-Agent', BROWSER_UA);
  if (!headers.has('X-Requested-With')) headers.set('X-Requested-With', 'XMLHttpRequest');
  return fetchWithPersistedJar(parsed.href, { ...init, headers });
}

/** 带自动 jAccount SSO 静默续期的教学信息服务网请求。 */
export async function teachingRequest(url: string, init: RequestInit = {}): Promise<Response> {
  let resp = await teachingFetchRaw(url, init);
  if (isTeachingAuthFailure(resp)) {
    await resp.body?.cancel();
    const ok = await renewTeachingSession();
    if (!ok) {
      throw new AuthRequiredError('教学信息服务网会话已失效，请运行 sjtu login 重新扫码登录');
    }
    resp = await teachingFetchRaw(url, init);
    if (isTeachingAuthFailure(resp)) {
      await resp.body?.cancel();
      throw new AuthRequiredError('教学信息服务网会话已失效，请运行 sjtu login 重新扫码登录');
    }
  }
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`教学信息服务网 HTTP ${resp.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
  }
  return resp;
}

async function teachingText(url: string, init: RequestInit = {}): Promise<string> {
  const resp = await teachingRequest(url, init);
  return resp.text();
}

function parseTeachingJson<T>(text: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('教学信息服务网未返回 JSON（可能会话失效或无权限），请尝试重新扫码登录');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`教学信息服务网返回格式与预期不符：${parsed.error.issues[0]?.message ?? 'unknown'}`);
  }
  return parsed.data;
}

async function queryTeachingPage<T>(
  path: string,
  params: Record<string, string>,
  rowSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
  page = 1,
  referer?: string,
) {
  const fullUrl = new URL(path, TEACHING_ORIGIN).href;
  const text = await teachingText(
    fullUrl,
    formPostInit(
      {
        ...params,
        'queryModel.showCount': '30',
        'queryModel.currentPage': String(page),
      },
      referer ? new URL(referer, TEACHING_ORIGIN).href : fullUrl,
    ),
  );
  const data = parseTeachingJson(
    text,
    z.object({
      totalResult: z.number(),
      totalPage: z.number(),
      items: z.array(rowSchema),
    }),
  );
  return {
    total: data.totalResult,
    page,
    nextPage: page < data.totalPage ? page + 1 : null,
    items: data.items,
  };
}

/** 检测教学信息服务网登录状态（会尝试用现有 jAccount Cookie 静默登录）。 */
export async function checkTeachingLogin(): Promise<boolean> {
  try {
    const html = await teachingText('/xjyj/xsxyqk_ckXsXyxxHtmlView.html?gnmkdm=N551225');
    return html.includes('xh_id') || html.includes('xsxyqk');
  } catch {
    return false;
  }
}

// ==================== 1. 个人课表与考试 ====================

const lessonRowSchema = z.object({
  kcmc: z.string(),
  kch: z.string().optional(),
  xm: z.string().optional(),
  xf: z.string().optional(),
  xqj: z.string().regex(/^[1-7]$/),
  jc: z.string().optional(),
  jcs: z.string().optional(),
  zcd: z.string().optional(),
  xqmc: z.string().optional(),
  cdmc: z.string().optional(),
  jxbmc: z.string().optional(),
});

const scheduleResponseSchema = z.object({
  kbList: z.array(lessonRowSchema),
  zs: z.coerce.number().int().optional(),
  rqazcList: z.array(z.object({ xqj: z.number(), rq: z.string() })).optional(),
  sjkList: z
    .array(
      z.object({
        kcmc: z.string(),
        jsxm: z.string().optional(),
        sksj: z.string().optional(),
        jxdd: z.string().optional(),
        qsjsz: z.string().optional(),
        xf: z.string().optional(),
      }),
    )
    .optional(),
});

export async function getTeachingSchedule(options?: { semester?: string; week?: number }) {
  const semester = options?.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const term = toTeachingTermParams(semester);
  const week = options?.week;

  const isWeekly = week !== undefined;
  const url = isWeekly
    ? `${TEACHING_ORIGIN}/kbcx/xskbcxMobile_cxXsKb.html?gnmkdm=N2154`
    : `${TEACHING_ORIGIN}/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151`;
  const referer = isWeekly
    ? `${TEACHING_ORIGIN}/kbcx/xskbcxZccx_cxXskbcxIndex.html?gnmkdm=N2154`
    : `${TEACHING_ORIGIN}/kbcx/xskbcx_cxXsgrkbIndex.html?gnmkdm=N2151`;
  const body = isWeekly
    ? { ...term, zs: String(week), kblx: '1', doType: 'app', xh: '' }
    : { ...term, kzlx: 'ck', xsdm: '' };

  const text = await teachingText(url, formPostInit(body, referer));
  const data = parseTeachingJson(text, scheduleResponseSchema);
  if (isWeekly && data.zs !== undefined && data.zs !== week) {
    throw new Error(`教务网未返回第 ${week} 周课表，请核对学期和教学周`);
  }

  return {
    semester,
    week: week ?? null,
    items: data.kbList.map((r) => ({
      courseName: r.kcmc,
      courseCode: r.kch,
      className: r.jxbmc,
      teacher: r.xm,
      credits: r.xf,
      weekday: Number(r.xqj),
      date: isWeekly ? data.rqazcList?.find((d) => d.xqj === Number(r.xqj))?.rq : undefined,
      periods: r.jc || r.jcs,
      weeks: r.zcd,
      campus: r.xqmc,
      classroom: r.cdmc,
    })),
    practice: (data.sjkList ?? []).map((p) => ({
      courseName: p.kcmc,
      teacher: p.jsxm,
      credits: p.xf,
      time: p.sksj,
      weeks: p.qsjsz,
      location: p.jxdd,
    })),
  };
}

const examRowSchema = z
  .object({
    kcmc: z.string(),
    kch: z.string().optional(),
    ksmc: z.string().optional(),
    kssj: z.string().optional(),
    cdmc: z.string().optional(),
    cdxqmc: z.string().optional(),
    ksfs: z.string().optional(),
    khfs: z.string().optional(),
    jxbmc: z.string().optional(),
  })
  .transform((r) => ({
    courseName: r.kcmc,
    courseCode: r.kch,
    exam: r.ksmc,
    time: r.kssj,
    campus: r.cdxqmc,
    room: r.cdmc,
    format: r.ksfs,
    assessment: r.khfs,
    className: r.jxbmc,
  }));

export async function getTeachingExams(options?: { semester?: string; page?: number }) {
  const semester = options?.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const page = options?.page ?? 1;
  const result = await queryTeachingPage(
    '/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105',
    toTeachingTermParams(semester),
    examRowSchema,
    page,
  );
  return { semester, timezone: 'Asia/Shanghai', ...result };
}

// ==================== 2. 成绩、分项成绩、官方 GPA 与排名 ====================

const gradeRowSchema = z
  .object({
    xnm: z.string(),
    xqm: z.enum(['3', '12', '16']),
    kch: z.string(),
    kcmc: z.string(),
    cj: z.string(),
    xf: z.string().optional(),
    bfzcj: z.union([z.string(), z.number()]).optional(),
    jd: z.union([z.string(), z.number()]).optional(),
    kcxzmc: z.string().optional(),
    kclbmc: z.string().optional(),
    ksxz: z.string().optional(),
    khfsmc: z.string().optional(),
    jsxm: z.string().optional(),
    kkbmmc: z.string().optional(),
    cjxzmc: z.string().optional(),
    jxbmc: z.string().optional(),
  })
  .transform((r) => ({
    semester: formatSemesterFromCodes(r.xnm, r.xqm),
    courseCode: r.kch,
    courseName: r.kcmc,
    className: r.jxbmc,
    score: r.cj,
    percent: r.bfzcj,
    credits: r.xf,
    gradePoint: r.jd,
    nature: r.kcxzmc,
    category: r.kclbmc,
    examType: r.ksxz,
    gradeType: r.cjxzmc,
    assessment: r.khfsmc,
    teacher: r.jsxm,
    department: r.kkbmmc,
  }));

export async function getTeachingGrades(options?: { semester?: string; page?: number }) {
  const params = options?.semester ? toTeachingTermParams(options.semester) : { xnm: '', xqm: '' };
  return queryTeachingPage(
    '/cjcx/cjcx_cxXsgrcj.html?doType=query&gnmkdm=N305005',
    params,
    gradeRowSchema,
    options?.page ?? 1,
  );
}

const gradedCourseSchema = z.object({
  kch: z.string(),
  kcmc: z.string(),
  jxb_id: z.string().min(1),
  jxbmc: z.string().optional(),
  xf: z.string().optional(),
  zpcj: z.string().optional(),
});

const scoreComponentSchema = z
  .object({
    xmblmc: z.string(),
    xmcj: z.union([z.number(), z.string()]).optional(),
  })
  .transform((r) => ({ name: r.xmblmc, score: r.xmcj }));

export async function getTeachingGradeDetails(options: {
  semester: string;
  courseCode?: string;
  className?: string;
  page?: number;
  componentPage?: number;
}) {
  const semester = semesterSchema.parse(options.semester);
  const term = toTeachingTermParams(semester);
  const page = options.page ?? 1;
  const list = await queryTeachingPage(
    '/cjcx/cjcx_cxXsKcList.html?gnmkdm=N305007',
    term,
    gradedCourseSchema,
    page,
  );
  const summaryCourses = list.items.map((r) => ({
    courseCode: r.kch,
    courseName: r.kcmc,
    className: r.jxbmc,
    credits: r.xf,
    totalScore: r.zpcj,
  }));

  if (!options.courseCode) {
    return { ...list, semester, items: summaryCourses };
  }

  const matched = list.items.filter(
    (r) => r.kch === options.courseCode && (!options.className || r.jxbmc === options.className),
  );
  if (matched.length === 0) {
    throw new Error('本页未找到指定课程代码，请先列出该学期课程并核对页码');
  }
  if (matched.length > 1) {
    throw new Error('同一课程存在多个教学班，请补充 className 参数');
  }
  const target = matched[0]!;
  const components = await queryTeachingPage(
    '/cjcx/cjcx_cxXsXmcjList.html?gnmkdm=N305007',
    { ...term, jxb_id: target.jxb_id },
    scoreComponentSchema,
    options.componentPage ?? 1,
  );
  return {
    semester,
    course: summaryCourses[list.items.indexOf(target)],
    components,
  };
}

const gpaDefaultsSchema = z.array(
  z.object({
    szz: z.string().nullish(),
    szzlx: z.coerce.string(),
    zdm: z.string().regex(/^\w+$/),
  }),
);

const gpaSummarySchema = z.object({
  tj_id: z.string().min(1),
  kcfw: z.string(),
  gpa: z.string().optional(),
  gpapm: z.string().optional(),
  xjf: z.string().optional(),
  xjfpm: z.string().optional(),
  ms: z.string(),
  bjgms: z.string().optional(),
  zxf: z.string().optional(),
  hdxf: z.string().optional(),
  bjgxf: z.string().optional(),
  tgl: z.string().optional(),
});

function compactTermCode(semester: string): string {
  const { xnm, xqm } = toTeachingTermParams(semester);
  return `${xnm}${xqm.padStart(2, '0')}`;
}

export async function getTeachingGpa(options: {
  startSemester: string;
  endSemester: string;
  scope?: 'core' | 'all';
  detail?: 'counted' | 'all';
  page?: number;
}) {
  const startSemester = semesterSchema.parse(options.startSemester);
  const endSemester = semesterSchema.parse(options.endSemester);
  if (startSemester > endSemester) {
    throw new Error('起始学期不能晚于结束学期');
  }

  const gpaPageUrl = `${TEACHING_ORIGIN}/cjpmtj/gpapmtj_cxGpaxjfcxIndex.html?gnmkdm=N309131`;
  const html = await teachingText(`${gpaPageUrl}&layout=default`);
  const $ = load(html);
  const from = compactTermCode(startSemester);
  const to = compactTermCode(endSemester);

  if (
    !$('#btn_tj').length ||
    !$(`#qsXnxq option[value="${from}"]`).length ||
    !$(`#zzXnxq option[value="${to}"]`).length
  ) {
    throw new Error('教务网未开放该统计学期区间，请核对起止学期');
  }

  const defaultFieldsRaw = await teachingText('/cjgl/common_cxGnzdxxList.html?gnmkdm=N309130');
  const defaultFields = parseTeachingJson(defaultFieldsRaw, gpaDefaultsSchema);
  for (const field of defaultFields) {
    if (!field.szz) continue;
    if (field.szzlx === '3' || field.szzlx === '4') {
      const vals = field.szz.split(',');
      $(`input[name="${field.zdm}"]`).each((_, el) => {
        if (vals.includes($(el).attr('value') ?? '')) {
          $(el).attr('checked', 'checked');
        }
      });
    } else {
      $(`#${field.zdm}${field.szzlx === '5' ? '_id' : ''}`).val(field.szz);
    }
  }

  const checkedVals = (name: string) =>
    $(`input[name="${name}"]:checked`)
      .map((_, el) => $(el).attr('value'))
      .get();
  const fieldVal = (id: string) => String($(`#${id}`).val() ?? '');

  const params: Record<string, string> = {
    qsXnxq: from,
    zzXnxq: to,
    tjgx: checkedVals('tjgx').join(),
    alsfj: (checkedVals('bkalsfj').length ? 'bk' : '') + (checkedVals('cxalsfj').length ? 'cx' : ''),
    sspjfblws: fieldVal('cjblws'),
    pjjdblws: fieldVal('jdblws'),
    bjpjf: checkedVals('bjpjf').join() || 'wbz',
    bjjd: checkedVals('bjjd').join() || 'wbz',
    kch_ids: fieldVal('tjqckc_id'),
    bcjkc_id: fieldVal('bcjkc_id'),
    bcjkz_id: fieldVal('bcjkz_id'),
    cjkz_id: fieldVal('cjkz_id'),
    cjxzm: checkedVals('cjxzm').join(),
    kcfw: options.scope ? (options.scope === 'all' ? 'qbkc' : 'hxkc') : fieldVal('cjcx'),
    tjfw: fieldVal('tjfw'),
  };

  for (const flag of checkedVals('atjc')) {
    if (flag === '1' || flag === '2') params.xjzt = flag === '1' ? '1' : '0';
    if (flag === '3' || flag === '4') params.zczt = flag === '3' ? '1' : '0';
    if (flag === '5' || flag === '6') params.sfzx = flag === '5' ? '1' : '0';
  }

  if (
    !params.sspjfblws ||
    !params.pjjdblws ||
    !params.cjxzm ||
    params.tjfw !== 'njzy' ||
    !['hxkc', 'qbkc'].includes(params.kcfw!)
  ) {
    throw new Error('未能确认学校默认 GPA 统计规则，请到教务网手动核对');
  }

  const triggerText = await teachingText(
    '/cjpmtj/gpapmtj_tjGpapmtj.html?gnmkdm=N309131',
    formPostInit(params, gpaPageUrl),
  );
  if (parseTeachingJson(triggerText, z.string()) !== '统计成功！') {
    throw new Error('教务网未返回“统计成功！”，请到教务网核对');
  }

  const queryRes = await queryTeachingPage(
    '/cjpmtj/gpapmtj_cxGpaxjfcxIndex.html?gnmkdm=N309131&doType=query',
    params,
    gpaSummarySchema,
    1,
    gpaPageUrl,
  );
  const row = queryRes.items[0];
  const expectedScopeLabel = params.kcfw === 'hxkc' ? '核心课程' : '全部课程';
  if (!row || queryRes.total !== 1 || row.kcfw !== expectedScopeLabel) {
    throw new Error('未取得匹配范围的个人 GPA 统计结果');
  }

  const output = {
    startSemester,
    endSemester,
    scope: row.kcfw,
    rankingGroup: '同年级同专业',
    gpa: row.gpa,
    gpaRank: row.gpapm,
    academicScore: row.xjf,
    academicScoreRank: row.xjfpm,
    courses: row.ms,
    failedCourses: row.bjgms,
    totalCredits: row.zxf,
    earnedCredits: row.hdxf,
    failedCredits: row.bjgxf,
    passRate: row.tgl,
  };

  if (!options.detail) return output;

  const detailAction = options.detail === 'counted' ? 'cxTjmxView' : 'cxAllCjxx';
  const records = await queryTeachingPage(
    `/cjpmtj/gpapmtj_${detailAction}.html?doType=query&gnmkdm=N309131`,
    { tj_id: row.tj_id },
    gradeRowSchema,
    options.page ?? 1,
    gpaPageUrl,
  );
  return { ...output, detail: options.detail, records };
}

// ==================== 3. 修业进度、培养计划、培养方案、课程替代 ====================

const htmlLabelSchema = z.string().transform((v) => load(v).text().trim());

const progressNodeSchema = z.object({
  level2: htmlLabelSchema,
  level3: htmlLabelSchema,
  level4: htmlLabelSchema.optional(),
  level5: htmlLabelSchema.optional(),
  yqzdxf: z.string().optional(),
  hdxf: z.string(),
  xfyqjd_id: z.string().min(1),
});

const progressCourseSchema = z.object({
  kch: z.string().optional(),
  kcmc: z.string(),
  xf: z.string().optional(),
  xdzt: z.string().optional(),
  jyxdxnmc: z.string().optional(),
  jyxdxqmc: z.string().optional(),
});

const STUDY_STATUS_MAP: Record<string, string> = {
  '1': '在修',
  '2': '未过',
  '3': '未修',
  '4': '已修',
  '5': '校内被替代课程',
  '6': '校内替代课程',
  '7': '校内课程替节点',
  '8': '校外课程替代/校外课程替代节点',
  '9': '校内被认定课',
};

export async function getStudyProgress(options?: { module?: number }) {
  const pageUrl = `${TEACHING_ORIGIN}/xjyj/xsxyqk_ckXsXyxxHtmlView.html?gnmkdm=N551225`;
  const html = await teachingText(pageUrl);
  const $ = load(html);
  const studentId = $('input#xh_id').attr('value');
  if (!studentId) {
    throw new Error('未能读取个人修业信息（缺少 xh_id），请检查校园登录状态与查询权限');
  }

  const body = { xh_id: studentId };
  const listText = await teachingText(`${pageUrl}&doType=query`, formPostInit(body, pageUrl));
  const { items } = parseTeachingJson(listText, z.object({ items: z.array(progressNodeSchema) }));

  const modules = items.map((r, idx) => ({
    module: idx + 1,
    path: [r.level2, r.level3, r.level4, r.level5].filter(Boolean),
    requiredCredits: r.yqzdxf ?? null,
    earnedCredits: r.hdxf,
  }));

  if (!options?.module) {
    return { modules };
  }

  const target = items[options.module - 1];
  if (!target) {
    throw new Error(`修业模块 #${options.module} 不存在（共 ${items.length} 个模块）`);
  }

  const detailText = await teachingText(
    '/xjyj/xsxyqk_ckDynamicGridData.html?doType=query&gnmkdm=N551225',
    formPostInit({ ...body, xfyqjd_id: target.xfyqjd_id }, pageUrl),
  );
  const courses = parseTeachingJson(detailText, z.object({ items: z.array(progressCourseSchema) }));
  return {
    ...modules[options.module - 1],
    courses: courses.items.map((c) => ({
      courseCode: c.kch,
      courseName: c.kcmc,
      credits: c.xf,
      status: c.xdzt ? (STUDY_STATUS_MAP[c.xdzt] ?? `状态码 ${c.xdzt}`) : null,
      recommendedYear: c.jyxdxnmc,
      recommendedTerm: c.jyxdxqmc,
    })),
  };
}

async function resolveMajorId(
  cohort: string,
  major: string,
  menuCode: string,
): Promise<{ id: string } | { cohort: string; majorChoices: string[] }> {
  const text = await teachingText(
    `/xtgl/comm_cxZydmList.html?gnmkdm=${encodeURIComponent(menuCode)}&njdm_id=${encodeURIComponent(cohort)}`,
  );
  const majors = parseTeachingJson(
    text,
    z.array(z.object({ zymc: z.string(), zyh_id: z.string().min(1) })),
  );
  const exact = majors.filter((m) => m.zymc === major);
  const candidates = exact.length > 0 ? exact : majors.filter((m) => m.zymc.includes(major));
  if (candidates.length === 1) return { id: candidates[0]!.zyh_id };
  return { cohort, majorChoices: candidates.map((m) => m.zymc) };
}

const trainingPlanRowSchema = z
  .object({
    njdm_id: z.string(),
    zymc: z.string().optional(),
    jgmc: z.string().optional(),
    zyfxmc: z.string().optional(),
    kch: z.string(),
    kcmc: z.string(),
    xf: z.string().optional(),
    zxs: z.number().optional(),
    kcxzmc: z.string().optional(),
    kclbmc: z.string().optional(),
    xfyqjdmc: z.string().optional(),
    jyxdxnm: z.string().optional(),
    jyxdxqm: z.string().optional(),
    yyxdxnxqmc: z.string().optional(),
    kkbmmc: z.string().optional(),
    zyhxkcbj: z.string().optional(),
  })
  .transform((r) => ({
    cohort: r.njdm_id,
    school: r.jgmc,
    major: r.zymc,
    direction: r.zyfxmc,
    courseCode: r.kch,
    courseName: r.kcmc,
    credits: r.xf,
    hours: r.zxs,
    category: r.kclbmc,
    nature: r.kcxzmc,
    module: r.xfyqjdmc,
    core: r.zyhxkcbj,
    recommendedYear: r.jyxdxnm,
    recommendedTerm: r.jyxdxqm,
    allowedTerms: r.yyxdxnxqmc,
    department: r.kkbmmc,
  }));

export async function getTrainingPlan(options: {
  cohort: string;
  major?: string;
  course?: string;
  semester?: string;
  page?: number;
}) {
  if (!/^\d{4}$/.test(options.cohort)) {
    throw new Error('年级 cohort 须为 4 位年份（例如 2024）');
  }
  if (!options.major && !options.course) {
    throw new Error('查询培养计划至少需要提供 major 或 course 之一');
  }
  const params: Record<string, string> = { njdm_id: options.cohort };
  if (options.major) {
    const resolved = await resolveMajorId(options.cohort, options.major, 'N153521');
    if ('majorChoices' in resolved) return resolved;
    params.zyh_id = resolved.id;
  }
  if (options.course) params.kch = options.course;
  if (options.semester) {
    const { xnm, xqm } = toTeachingTermParams(options.semester);
    params.jyxdxnm = xnm;
    params.jyxdxqm = xqm;
  }
  const planIndexUrl = '/jxzxjhgl/pyjhkcxxcx_cxPyjhkcxxIndex.html?gnmkdm=N153521';
  return queryTeachingPage(
    `${planIndexUrl}&doType=query`,
    params,
    trainingPlanRowSchema,
    options.page ?? 1,
    planIndexUrl,
  );
}

const programRowSchema = z.object({
  jxzxjhxx_id: z.string().min(1),
  njdm: z.string(),
  zymc: z.string(),
  zyh: z.string().optional(),
  xqmc: z.string().optional(),
  xz: z.string().optional(),
  zdxf: z.string().optional(),
  kcs: z.string().optional(),
  fjm: z.string().optional(),
  fjsclj: z.string().optional(),
});

async function queryProgramPlansRaw(options: { cohort: string; major?: string; page?: number }) {
  if (!/^\d{4}$/.test(options.cohort)) {
    throw new Error('年级 cohort 须为 4 位年份（例如 2024）');
  }
  const params: Record<string, string> = { njdm_id: options.cohort };
  if (options.major) {
    const resolved = await resolveMajorId(options.cohort, options.major, 'N153540');
    if ('majorChoices' in resolved) return resolved;
    params.zyh_id = resolved.id;
  }
  return queryTeachingPage(
    '/jxzxjhgl/jxzxjhck_cxJxzxjhckIndex.html?doType=query&gnmkdm=N153540',
    params,
    programRowSchema,
    options.page ?? 1,
  );
}

export async function getProgramPlans(options: { cohort: string; major?: string; page?: number }) {
  const res = await queryProgramPlansRaw(options);
  if ('majorChoices' in res) return res;
  return {
    ...res,
    items: res.items.map((r) => ({
      programId: r.jxzxjhxx_id,
      cohort: r.njdm,
      major: r.zymc,
      majorCode: r.zyh,
      campus: r.xqmc,
      duration: r.xz,
      minimumCredits: r.zdxf,
      courseCount: r.kcs,
      attachment: r.fjsclj ? r.fjm : undefined,
    })),
  };
}

function detectDocumentExt(buf: Buffer): 'pdf' | 'docx' | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return 'docx';
  }
  return null;
}

function uniqueFilePath(dir: string, filename: string): string {
  const safe = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  let candidate = join(dir, safe);
  for (let i = 1; existsSync(candidate); i++) {
    candidate = join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}

export async function downloadProgramPlan(options: {
  cohort: string;
  major?: string;
  page?: number;
  programId: string;
  destinationDir?: string;
}) {
  const res = await queryProgramPlansRaw(options);
  if ('majorChoices' in res) {
    throw new Error(`专业名称有歧义，请使用完整名称：${res.majorChoices.join(' / ')}`);
  }
  const target = res.items.find(
    (r) => r.jxzxjhxx_id === options.programId && r.njdm === options.cohort,
  );
  if (!target?.fjm || !target.fjsclj) {
    throw new Error('未找到对应的培养方案附件，请核对 cohort、major、page 和 programId');
  }

  const referer = `${TEACHING_ORIGIN}/jxzxjhgl/jxzxjhck_cxJxzxjhckIndex.html?doType=query&gnmkdm=N153540`;
  const resp = await teachingRequest(
    '/xtgl/file_cxDownFile.html?gnmkdm=N153540',
    formPostInit({ fjm: target.fjm, fjsclj: target.fjsclj }, referer),
  );
  const bytes = Buffer.from(await resp.arrayBuffer());
  const ext = detectDocumentExt(bytes);
  if (!ext) {
    throw new Error('培养方案附件未返回有效的 PDF 或 DOCX 文件');
  }

  const destDir = options.destinationDir
    ? resolve(options.destinationDir)
    : join(downloadsRoot(), 'program-plans');
  mkdirSync(destDir, { recursive: true });
  const filename = `${target.fjm.replace(/\.(pdf|docx)$/i, '')}.${ext}`;
  const filePath = uniqueFilePath(destDir, filename);
  writeFileSync(filePath, bytes);
  return {
    path: filePath,
    size: bytes.length,
    ext,
    major: target.zymc,
    cohort: target.njdm,
  };
}

const equivalenceRowSchema = z
  .object({
    thkch: z.string(),
    thkcmc: z.string(),
    thxf: z.string().optional(),
    tkkch: z.string(),
    tkkcmc: z.string(),
    tkxf: z.string().optional(),
    ccgx: z.string().optional(),
    tybj: z.string(),
  })
  .transform((r) => ({
    left: { courseCode: r.thkch, courseName: r.thkcmc, credits: r.thxf },
    relation: r.ccgx,
    right: { courseCode: r.tkkch, courseName: r.tkkcmc, credits: r.tkxf },
    enabled: r.tybj === '0',
  }));

export async function getCourseEquivalences(options: { course: string; page?: number }) {
  return queryTeachingPage(
    '/kcthgl/kcthxxwh_cxKcthjbxxIndex.html?doType=query&gnmkdm=N151505',
    { kch: options.course.trim() },
    equivalenceRowSchema,
    options.page ?? 1,
  );
}

// ==================== 4. 全校开课、课程大纲、教学进度 ====================

const offeringRowSchema = z
  .object({
    kcdm: z.string(),
    kcmc: z.string(),
    jxbmc: z.string().optional(),
    kkbm: z.string().optional(),
    rkjs: z.string().optional(),
    kcap: z.string().optional(),
    js: z.string().optional(),
    xkrs: z.number().optional(),
    xf: z.string().optional(),
    xs: z.number().optional(),
    skyy: z.string().optional(),
    sftsk: z.string().optional(),
    kzmc: z.string().optional(),
    nj: z.string().optional(),
    xkbz: z.string().optional(),
  })
  .transform((r) => ({
    courseCode: r.kcdm,
    courseName: r.kcmc,
    className: r.jxbmc,
    department: r.kkbm,
    teacher: r.rkjs?.replace(/\w+\|/g, ''),
    schedule: r.kcap ? htmlToPlainText(r.kcap) : undefined,
    classroom: r.js,
    enrolled: r.xkrs,
    credits: r.xf,
    hours: r.xs,
    language: r.skyy,
    generalEducation: r.sftsk,
    module: r.kzmc,
    cohort: r.nj,
    note: r.xkbz,
  }));

export async function searchTeachingOfferings(options?: {
  semester?: string;
  course?: string;
  department?: string;
  cohort?: string;
  className?: string;
  generalEducation?: boolean;
  page?: number;
}) {
  const semester = options?.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const params: Record<string, string> = toTeachingTermParams(semester);
  if (options?.course) params.kcdm = options.course.trim();
  if (options?.className) params.jxbmc = options.className.trim();
  if (options?.cohort) params.nj = options.cohort.trim();
  if (options?.generalEducation !== undefined) {
    params.sftsk = options.generalEducation ? '是' : '否';
  }

  const offeringsPage = '/design/viewFunc_cxDesignFuncPageIndex.html?gnmkdm=N2199113&layout=default';
  if (options?.department) {
    const html = await teachingText(offeringsPage);
    const $ = load(html);
    const choices = $('select[name=kkbm_id] option')
      .toArray()
      .filter((el) => el.attribs.value && $(el).text().includes(options.department!));
    const match =
      choices.find((el) => $(el).text().trim() === options.department) ??
      (choices.length === 1 ? choices[0] : undefined);
    if (!match) {
      return { semester, departmentChoices: choices.map((el) => $(el).text().trim()) };
    }
    params.kkbm_id = match.attribs.value!;
  }

  const result = await queryTeachingPage(
    '/design/funcData_cxFuncDataList.html?func_widget_guid=8B04B7BBB49C4455E0530200A8C06482&gnmkdm=N2199113',
    params,
    offeringRowSchema,
    options?.page ?? 1,
    offeringsPage,
  );
  return { semester, ...result };
}

const syllabusListRowSchema = z
  .object({
    kcdg_id: z.string().regex(/^[\w-]{1,100}$/),
    kch: z.string(),
    kcmc: z.string(),
    kcfzrmc: z.string().optional(),
    kkbmmc: z.string().optional(),
    xf: z.string().optional(),
    zxs: z.string().optional(),
    kclxmc: z.string().optional(),
  })
  .transform((r) => ({
    syllabusId: r.kcdg_id,
    courseCode: r.kch,
    courseName: r.kcmc,
    coordinator: r.kcfzrmc?.replace(/\(\w+\)/g, ''),
    department: r.kkbmmc,
    credits: r.xf,
    hours: r.zxs,
    type: r.kclxmc,
  }));

export async function searchTeachingSyllabi(options: {
  semester?: string;
  course: string;
  page?: number;
}) {
  const semester = options.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const result = await queryTeachingPage(
    '/kckgl/kcdgwh_cxKcdgwhIndex.html?doType=query&gnmkdm=N151029',
    { ...toTeachingTermParams(semester), kch: options.course.trim() },
    syllabusListRowSchema,
    options.page ?? 1,
  );
  return { semester, ...result };
}

const richTextSchema = z.string().transform(htmlToPlainText).optional();
const syllabusChapterSchema = z
  .object({
    zj: richTextSchema,
    jxnr: richTextSchema,
    xs: z.string().optional(),
    jxfs: richTextSchema,
    kcrrd: richTextSchema,
    dykcmb: richTextSchema,
  })
  .transform((r) => ({
    chapter: r.zj,
    content: r.jxnr,
    hours: r.xs,
    method: r.jxfs,
    focus: r.kcrrd,
    objectives: r.dykcmb,
  }));

const syllabusBookSchema = z
  .object({
    jcmc: z.string(),
    jczz: z.string().optional(),
    cbs: z.string().optional(),
    cbrq: z.string().optional(),
  })
  .transform((r) => ({
    title: r.jcmc,
    authors: r.jczz,
    publisher: r.cbs,
    publicationDate: r.cbrq,
  }));

export async function getTeachingSyllabus(syllabusId: string) {
  if (!/^[\w-]{1,100}$/.test(syllabusId)) {
    throw new Error('syllabusId 格式无效');
  }
  const detailUrl = `${TEACHING_ORIGIN}/kckgl/kcdgwh_ckKcdgxx.html?gnmkdm=N151029&kcdg_id=${encodeURIComponent(syllabusId)}`;
  const html = await teachingText(detailUrl);
  const $ = load(html);
  const val = (id: string) => String($(`#${id}`).val() ?? '').trim();

  if (!val('kch_id') || !val('xnm') || !val('xqm') || !val('kcmc_cx')) {
    throw new Error('未找到对应的课程大纲，请先查询大纲列表核对 syllabusId');
  }

  const query = new URLSearchParams({
    gnmkdm: 'N151029',
    'model.kch_id': val('kch_id'),
    'model.xnm': val('xnm'),
    'model.xqm': val('xqm'),
  });
  const chaptersRaw = await teachingText(
    `/kckgl/kcdgwh_cxJxnrjdxx.html?doType=query&${query.toString()}`,
    formPostInit({}, detailUrl),
  );
  query.set('model.lyFlag', val('lyFlag'));
  const booksRaw = await teachingText(
    `/kckgl/kcdgwh_cxJckcxx.html?${query.toString()}`,
    formPostInit({}, detailUrl),
  );

  return {
    syllabusId,
    courseCode: val('kch'),
    courseName: val('kcmc_cx'),
    credits: val('xf'),
    hours: val('zxs'),
    coordinator: val('kcfzrmc').replace(/\(\w+\)/g, ''),
    language: val('kcsyfwhskyymc'),
    prerequisites: val('xxkcmc'),
    followUp: val('hxkcmc'),
    introduction: htmlToPlainText(val('zwkcjj')),
    introductionEn: htmlToPlainText(val('ywkcjj')),
    objectives: htmlToPlainText(val('kcmb')),
    assessment: htmlToPlainText(val('khfs')),
    chapters: parseTeachingJson(chaptersRaw, z.object({ items: z.array(syllabusChapterSchema) })).items,
    textbooks: parseTeachingJson(booksRaw, z.object({ items: z.array(syllabusBookSchema) })).items,
  };
}

const teachingProgressRowSchema = z
  .object({
    kch: z.string(),
    kcmc: z.string(),
    jxbmc: z.string().optional(),
    xsmc: z.string().optional(),
    skxzmc: z.string().optional(),
    xiaoqmc: z.string().optional(),
    xf: z.string().optional(),
    zhxs: z.number().optional(),
    kcxzmc: z.string().optional(),
    rlztmc: z.string().optional(),
  })
  .transform((r) => ({
    courseCode: r.kch,
    courseName: r.kcmc,
    className: r.jxbmc,
    hourType: r.xsmc,
    instruction: r.skxzmc,
    campus: r.xiaoqmc,
    credits: r.xf,
    hours: r.zhxs,
    nature: r.kcxzmc,
    status: r.rlztmc,
  }));

export async function getTeachingProgress(options: {
  semester?: string;
  courseCode: string;
  teacher?: string;
  className?: string;
  week?: number;
  page?: number;
}) {
  const semester = options.semester ? semesterSchema.parse(options.semester) : currentSemester();
  const result = await queryTeachingPage(
    '/jxjcgl/jxjcwh_cxJxjdcxdcIndex.html?doType=query&gnmkdm=N155325',
    {
      ...toTeachingTermParams(semester),
      kch: options.courseCode.trim(),
      jsxm: options.teacher?.trim() ?? '',
      jxbmc: options.className?.trim() ?? '',
      zc: options.week ? String(options.week) : '',
    },
    teachingProgressRowSchema,
    options.page ?? 1,
  );
  return { semester, ...result };
}
