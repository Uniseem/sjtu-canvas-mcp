import { load } from 'cheerio';
import TurndownService from 'turndown';
import { JWC_ORIGIN } from './config.js';

const JWC_STUDENT_NOTICES_URL = `${JWC_ORIGIN}/index/mxxsdtz.htm`;

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

export interface JwcNoticeItem {
  id: string;
  title: string;
  summary: string;
  date: string;
  url: string;
}

export interface JwcAttachment {
  id: string;
  name: string;
  url: string;
}

export interface JwcNoticeDetail {
  title: string;
  url: string;
  markdown: string;
  attachments: JwcAttachment[];
  note?: string;
}

function parseNoticeListHtml(html: string, pageUrl: string): {
  items: JwcNoticeItem[];
  nextPageUrl: string | null;
} {
  const $ = load(html);
  const clickIds = [...html.matchAll(/['"]dynclicks_u\d+_(\d+)['"]/g)].map((m) => m[1]);
  const items: JwcNoticeItem[] = [];

  $('.ny_right_con .Newslist > ul > li').each((idx, el) => {
    const row = $(el);
    const link = row.find('.wz a');
    const href = link.attr('href');
    if (!href) return;
    const url = new URL(href, pageUrl);
    const id =
      clickIds[idx] ??
      url.searchParams.get('wbnewsid') ??
      url.pathname.match(/\/(\d+)\.htm$/)?.[1] ??
      String(idx + 1);
    const title = link.find('h2').text().trim();
    const ym = row.find('.sj p').text().trim().replace('.', '-');
    const day = row.find('.sj h2').text().trim().padStart(2, '0');
    const date = `${ym}-${day}`;
    if (!title) return;
    items.push({
      id,
      title,
      summary: row.find('.wz p').text().trim(),
      date,
      url: url.href,
    });
  });

  const nextHref = $('.p_next a').attr('href');
  let nextPageUrl: string | null = null;
  if (nextHref) {
    const nextUrl = new URL(nextHref, pageUrl);
    if (nextUrl.origin === JWC_ORIGIN) {
      nextPageUrl = nextUrl.href;
    }
  }

  return { items, nextPageUrl };
}

/** 列出教务处「面向学生通知」（公开页面，无需登录）。 */
export async function listJwcNotices(options?: { page?: number; limit?: number }) {
  const targetPage = Math.max(1, options?.page ?? 1);
  let currentUrl: string | null = JWC_STUDENT_NOTICES_URL;
  let parsed: { items: JwcNoticeItem[]; nextPageUrl: string | null } = {
    items: [],
    nextPageUrl: null,
  };

  for (let p = 1; p <= targetPage; p++) {
    if (!currentUrl) {
      return { page: p, hasMore: false, items: [] as JwcNoticeItem[] };
    }
    const resp = await fetch(currentUrl, { signal: AbortSignal.timeout(20_000) });
    if (!resp.ok) {
      throw new Error(`教务处通知列表请求失败（HTTP ${resp.status}）`);
    }
    parsed = parseNoticeListHtml(await resp.text(), currentUrl);
    currentUrl = parsed.nextPageUrl;
  }

  const limit = options?.limit ? Math.max(1, options.limit) : undefined;
  const items = limit ? parsed.items.slice(0, limit) : parsed.items;
  return {
    page: targetPage,
    hasMore: Boolean(parsed.nextPageUrl),
    items,
  };
}

/** 读取单篇教务处通知正文（转为 Markdown）及附件链接。 */
export async function getJwcNoticeDetail(noticeUrl: string): Promise<JwcNoticeDetail> {
  const url = new URL(noticeUrl);
  if (url.origin !== JWC_ORIGIN) {
    throw new Error(`该通知位于外部站点（${url.origin}），请直接在浏览器打开：${url.href}`);
  }
  const resp = await fetch(url.href, { signal: AbortSignal.timeout(20_000) });
  if (!resp.ok) {
    throw new Error(`教务处通知正文请求失败（HTTP ${resp.status}）`);
  }
  const $ = load(await resp.text());
  const content = $('.v_news_content');
  if (!content.length) {
    throw new Error(`未能解析通知正文，请直接在浏览器查看：${url.href}`);
  }

  const title =
    $('h1, .News_title h2, .v_news_title, title').first().text().trim() || url.href;

  const attachments: JwcAttachment[] = [];
  $('.Newslist2 a[href], .v_news_content a[href]').each((_, el) => {
    const link = $(el);
    const href = link.attr('href');
    if (!href) return;
    let target: URL;
    try {
      target = new URL(href, url.href);
    } catch {
      return;
    }
    const fileId = target.searchParams.get('wbfileid');
    if (
      target.origin === JWC_ORIGIN &&
      target.pathname === '/system/_content/download.jsp' &&
      fileId &&
      !attachments.some((a) => a.id === fileId)
    ) {
      attachments.push({
        id: fileId,
        name: link.text().trim() || `attachment-${fileId}`,
        url: target.href,
      });
    }
  });

  const markdown = turndown.turndown(content.html() ?? '').trim();
  return {
    title,
    url: url.href,
    markdown,
    attachments,
    ...(attachments.length > 0
      ? { note: '教务处附件下载受图形验证码保护，请在浏览器中打开对应附件链接手动下载。' }
      : {}),
  };
}
