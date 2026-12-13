import { load } from 'cheerio';
import TurndownService from 'turndown';
import { CANVAS_ORIGIN } from './config.js';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

/** 将 Canvas HTML 正文安全转换为 Markdown，清理危险标签并补全相对链接。 */
export function htmlToMarkdown(html: string | null | undefined, baseUrl = CANVAS_ORIGIN): string {
  if (!html || !html.trim()) return '';
  const $ = load(html, null, false);
  $('script,style,iframe,object,embed').remove();
  for (const el of $('a[href], img[src]').toArray()) {
    const attr = el.tagName === 'img' ? 'src' : 'href';
    const raw = $(el).attr(attr);
    if (!raw) continue;
    try {
      const parsed = new URL(raw, baseUrl);
      if (['https:', 'http:', 'mailto:'].includes(parsed.protocol)) {
        $(el).attr(attr, parsed.href);
      } else {
        $(el).removeAttr(attr);
      }
    } catch {
      $(el).removeAttr(attr);
    }
  }
  return turndown.turndown($.html()).trim();
}

/** 跨平台安全文件名：非法字符与控制字符替换为下划线，移除末尾点/空格，限长 120。 */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'untitled';
}

/** 学期降序比较（如 2025-2026-Spring / 2025-2026学年秋季学期）。 */
export function compareCanvasTerms(a: string, b: string): number {
  const order = (term: string): number => {
    const match = term.match(
      /(?:^|\D)(\d{4})(?:\s*-\s*(\d{4}))?\s*(?:学年|年)?[\s_-]*(Fall|Spring|Summer|秋季?|春季?|夏季?)(?:学期)?\s*$/i,
    );
    if (!match) return 0;
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (match[2] && end !== start + 1) return 0;
    const season = /^(Fall|秋)/i.test(match[3]!) ? 2 : /^(Summer|夏)/i.test(match[3]!) ? 1 : 0;
    return (season === 2 ? start : end) * 3 + season;
  };
  return order(b) - order(a) || b.localeCompare(a);
}

export function latestTermOf(courses: Array<{ term: string }>): string | undefined {
  return [...new Set(courses.map((c) => c.term))]
    .sort(compareCanvasTerms)
    .find((term) => term && term !== '未标注学期');
}

export function formatTimestampMs(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const s = seconds % 60;
  const time = [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  return `${time}.${String(Math.floor(ms % 1000)).padStart(3, '0')}`;
}

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export function formatTranscriptSegments(segments: TranscriptSegment[]): string {
  return `${segments
    .map(({ startMs, endMs, text }) => `[${formatTimestampMs(startMs)}–${formatTimestampMs(endMs)}] ${text}`)
    .join('\n\n')}\n`;
}
