import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfirmationPendingError,
  approvePendingAction,
  requireHumanConfirmation,
} from '../src/core/index.js';

describe('Human confirmation guard for write actions', () => {
  let tempHome: string;
  const origHome = process.env.SJTU_CANVAS_HOME;
  const origMode = process.env.SJTU_CANVAS_CONFIRM_MODE;

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'sjtu-canvas-test-'));
    process.env.SJTU_CANVAS_HOME = tempHome;
    process.env.SJTU_CANVAS_CONFIRM_MODE = 'token';
  });

  afterEach(() => {
    if (origHome === undefined) delete process.env.SJTU_CANVAS_HOME;
    else process.env.SJTU_CANVAS_HOME = origHome;
    if (origMode === undefined) delete process.env.SJTU_CANVAS_CONFIRM_MODE;
    else process.env.SJTU_CANVAS_CONFIRM_MODE = origMode;
    rmSync(tempHome, { recursive: true, force: true });
  });

  it('blocks write actions without human approval and allows one-time execution after approval', async () => {
    const summary = {
      action: 'submit_assignment',
      title: '提交 Canvas 作业',
      target: '课程 #100 · Lab 1',
      details: ['提交方式：online_upload'],
    };

    let token = '';
    try {
      await requireHumanConfirmation(summary);
      expect.unreachable('should have thrown ConfirmationPendingError');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfirmationPendingError);
      token = (err as ConfirmationPendingError).token;
    }

    // 未经人工 approve 时，即使传了 token 也必须继续拦截
    await expect(requireHumanConfirmation(summary, token)).rejects.toThrow(
      ConfirmationPendingError,
    );

    // 模拟用户在终端执行 sjtu-canvas confirm <token>
    approvePendingAction(token);

    // action 不匹配时不得放行
    await expect(
      requireHumanConfirmation({ ...summary, action: 'create_discussion' }, token),
    ).rejects.toThrow(ConfirmationPendingError);

    // 匹配且已人工批准，放行一次
    await expect(requireHumanConfirmation(summary, token)).resolves.toBeUndefined();

    // 一次性令牌消耗后不得复用
    await expect(requireHumanConfirmation(summary, token)).rejects.toThrow(
      ConfirmationPendingError,
    );
  });
});
