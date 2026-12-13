import { describe, expect, it } from 'vitest';
import {
  assertCanvasUrl,
  compareCanvasTerms,
  evaluateAssignmentStatus,
  htmlToMarkdown,
  isAllowedDownloadHost,
  latestTermOf,
  parseCanvasNextPage,
  safeFileName,
} from '../src/core/index.js';

describe('Canvas helpers & security', () => {
  it('parses Link rel="next" and rejects cross-origin pagination', () => {
    const valid =
      '<https://oc.sjtu.edu.cn/api/v1/courses?page=2>; rel="next", <https://oc.sjtu.edu.cn/api/v1/courses?page=5>; rel="last"';
    expect(parseCanvasNextPage(valid)).toBe('https://oc.sjtu.edu.cn/api/v1/courses?page=2');
    expect(parseCanvasNextPage(null)).toBeNull();
    expect(() =>
      parseCanvasNextPage('<https://evil.example.com/api/v1/courses?page=2>; rel="next"'),
    ).toThrow();
  });

  it('validates allowed Canvas API paths', () => {
    expect(assertCanvasUrl('courses?per_page=50').href).toBe(
      'https://oc.sjtu.edu.cn/api/v1/courses?per_page=50',
    );
    expect(assertCanvasUrl('/login/session_token?return_to=x').pathname).toBe(
      '/login/session_token',
    );
    expect(() => assertCanvasUrl('https://evil.example.com/api/v1/courses')).toThrow();
    expect(() => assertCanvasUrl('/profile/settings')).toThrow();
  });

  it('whitelists only oc.sjtu.edu.cn and *.s3.jcloud.sjtu.edu.cn for file download redirects', () => {
    expect(isAllowedDownloadHost(new URL('https://oc.sjtu.edu.cn/files/1'))).toBe(true);
    expect(isAllowedDownloadHost(new URL('https://s3.jcloud.sjtu.edu.cn/bucket/a.pdf'))).toBe(true);
    expect(isAllowedDownloadHost(new URL('https://canvas.s3.jcloud.sjtu.edu.cn/a.pdf'))).toBe(true);
    expect(isAllowedDownloadHost(new URL('http://s3.jcloud.sjtu.edu.cn/a.pdf'))).toBe(false);
    expect(isAllowedDownloadHost(new URL('https://evil.com/s3.jcloud.sjtu.edu.cn/a.pdf'))).toBe(
      false,
    );
  });

  it('evaluates assignment status strictly from submission facts', () => {
    expect(evaluateAssignmentStatus({ submission: { excused: true } }).status).toBe('done');
    expect(evaluateAssignmentStatus({ submission: { redo_request: true } }).status).toBe('open');
    expect(
      evaluateAssignmentStatus({
        submission: { submitted_at: '2026-03-01T10:00:00Z', workflow_state: 'graded' },
      }),
    ).toEqual({ status: 'done', statusLabel: '已批改' });
    // 0分未提交仍应判为未完成
    expect(
      evaluateAssignmentStatus({
        submission: { workflow_state: 'graded', submitted_at: null, score: 0 },
      }).status,
    ).toBe('open');
    expect(
      evaluateAssignmentStatus({
        submission_types: ['on_paper'],
        submission: { workflow_state: 'unsubmitted' },
      }).status,
    ).toBe('unknown');
  });

  it('sorts Canvas terms descending and picks latest term', () => {
    const terms = ['2024-2025-Fall', '2025-2026-Spring', '2025-2026-Fall', '未标注学期'];
    expect([...terms].sort(compareCanvasTerms)[0]).toBe('2025-2026-Spring');
    expect(latestTermOf(terms.map((term) => ({ term })))).toBe('2025-2026-Spring');
  });

  it('sanitizes HTML to Markdown and resolves relative links', () => {
    const md = htmlToMarkdown(
      '<h2>Lab 1</h2><script>alert(1)</script><p>See <a href="/courses/1/files/2">spec</a></p>',
    );
    expect(md).toContain('## Lab 1');
    expect(md).not.toContain('alert');
    expect(md).toContain('https://oc.sjtu.edu.cn/courses/1/files/2');
  });

  it('sanitizes filenames safely', () => {
    expect(safeFileName('ch01: intro / notes?.pdf ')).toBe('ch01_ intro _ notes_.pdf');
  });
});
