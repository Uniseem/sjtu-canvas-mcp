import { describe, expect, it } from 'vitest';
import {
  formatTimestampMs,
  formatTranscriptSegments,
  parseClassroomStreams,
  parseClassroomTranscript,
} from '../src/core/index.js';

describe('Classroom transcript & streams', () => {
  it('parses AI transcript segments, trims blanks, and sorts by startMs', () => {
    const parsed = parseClassroomTranscript(
      {
        afterAssemblyList: [
          { bg: 5000, ed: 9200, res: '  第二句  ' },
          { bg: 1000, ed: 4500, res: '第一句' },
          { bg: 9500, ed: 10000, res: '   ' },
        ],
      },
      12345,
    );
    expect(parsed).toEqual({
      videoId: 12345,
      segments: [
        { startMs: 1000, endMs: 4500, text: '第一句' },
        { startMs: 5000, endMs: 9200, text: '第二句' },
      ],
    });
    expect(parseClassroomTranscript(null, 12345)).toBeNull();
  });

  it('formats transcript timestamps with milliseconds', () => {
    expect(formatTimestampMs(3661250)).toBe('01:01:01.250');
    const text = formatTranscriptSegments([
      { startMs: 1200, endMs: 5400, text: '同学们好' },
    ]);
    expect(text).toBe('[00:00:01.200–00:00:05.400] 同学们好\n');
  });

  it('validates live.sjtu.edu.cn mp4 stream URLs strictly', () => {
    const streams = parseClassroomStreams({
      courseVodViewList: [
        { url: 'https://live.sjtu.edu.cn/vod/abc/1.mp4?sign=xyz', viewNum: 1, vodTime: 5400 },
      ],
    });
    expect(streams).toEqual([
      { url: 'https://live.sjtu.edu.cn/vod/abc/1.mp4?sign=xyz', view: 1, duration: 5400 },
    ]);

    expect(() =>
      parseClassroomStreams({
        courseVodViewList: [{ url: 'https://evil.com/a.mp4', viewNum: 1 }],
      }),
    ).toThrow();

    expect(() =>
      parseClassroomStreams({
        courseVodViewList: [{ url: 'https://live.sjtu.edu.cn/vod/a.m3u8', viewNum: 1 }],
      }),
    ).toThrow();
  });
});
