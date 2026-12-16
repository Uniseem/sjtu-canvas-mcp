import { describe, expect, it } from 'vitest';
import {
  currentSemester,
  semesterSchema,
  toTeachingTermParams,
  jcourseSetNotification,
  panMkdir,
  ConfirmationPendingError,
} from '../src/core/index.js';

describe('teaching semester helpers', () => {
  it('computes currentSemester correctly across academic calendar boundaries', () => {
    expect(currentSemester(new Date('2026-10-15T00:00:00Z'))).toBe('2026-2027-1');
    expect(currentSemester(new Date('2026-01-10T00:00:00Z'))).toBe('2025-2026-1');
    expect(currentSemester(new Date('2026-03-15T00:00:00Z'))).toBe('2025-2026-2');
    expect(currentSemester(new Date('2026-07-15T00:00:00Z'))).toBe('2025-2026-3');
  });

  it('validates consecutive years and converts term codes', () => {
    expect(toTeachingTermParams('2025-2026-1')).toEqual({ xnm: '2025', xqm: '3' });
    expect(toTeachingTermParams('2025-2026-2')).toEqual({ xnm: '2025', xqm: '12' });
    expect(toTeachingTermParams('2025-2026-3')).toEqual({ xnm: '2025', xqm: '16' });
    expect(() => semesterSchema.parse('2024-2026-1')).toThrow();
    expect(() => semesterSchema.parse('2025-2026-4')).toThrow();
  });
});

describe('campus write confirmation guards', () => {
  it('blocks panMkdir and jcourseSetNotification in token confirmation mode without token', async () => {
    const prev = process.env.SJTU_CANVAS_CONFIRM_MODE;
    process.env.SJTU_CANVAS_CONFIRM_MODE = 'token';
    try {
      await expect(panMkdir('/test-dir')).rejects.toBeInstanceOf(ConfirmationPendingError);
      await expect(jcourseSetNotification(123, 1)).rejects.toBeInstanceOf(
        ConfirmationPendingError,
      );
    } finally {
      if (prev === undefined) delete process.env.SJTU_CANVAS_CONFIRM_MODE;
      else process.env.SJTU_CANVAS_CONFIRM_MODE = prev;
    }
  });
});
