import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { pendingActionsDir } from './config.js';

const execFileAsync = promisify(execFile);

export interface WriteActionSummary {
  action: string;
  title: string;
  target: string;
  details: string[];
  warning?: string;
}

export class ConfirmationDeniedError extends Error {
  constructor(message = '用户取消了该写操作，未向 Canvas 发送任何修改请求。') {
    super(message);
    this.name = 'ConfirmationDeniedError';
  }
}

export class ConfirmationPendingError extends Error {
  readonly token: string;
  readonly summary: WriteActionSummary;

  constructor(token: string, summary: WriteActionSummary) {
    super(
      `当前环境无桌面弹窗或交互终端，已拦截写操作「${summary.title}」。请用户本人在终端执行：\n  sjtu-canvas confirm ${token}\n（3 分钟内有效）`,
    );
    this.name = 'ConfirmationPendingError';
    this.token = token;
    this.summary = summary;
  }
}

export interface PendingActionRecord {
  token: string;
  summary: WriteActionSummary;
  createdAt: number;
  expiresAt: number;
  approved: boolean;
}

function escapeAppleScriptString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

export function formatConfirmationText(summary: WriteActionSummary): string {
  const lines = [
    `操作类型：${summary.title}`,
    `目标对象：${summary.target}`,
    ...summary.details,
  ];
  if (summary.warning) {
    lines.push(`⚠️ 注意：${summary.warning}`);
  }
  return lines.join('\n');
}

async function confirmViaMacDialog(summary: WriteActionSummary): Promise<boolean> {
  const body = formatConfirmationText(summary);
  const clipped = body.length > 900 ? `${body.slice(0, 900)}…` : body;
  const script = `display dialog "${escapeAppleScriptString(clipped)}" with title "SJTU Canvas 写操作确认" buttons {"取消", "确认执行"} default button "取消" cancel button "取消" with icon caution`;
  try {
    const { stdout } = await execFileAsync('osascript', ['-e', script], {
      timeout: 180_000,
    });
    return stdout.includes('确认执行');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 用户点击「取消」或按 Esc 时 osascript 返回 -128
    if (message.includes('-128') || message.includes('User canceled')) {
      return false;
    }
    throw err;
  }
}

async function confirmViaTty(summary: WriteActionSummary): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    return false;
  }
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    process.stderr.write('\n================ SJTU Canvas 写操作确认 ================\n');
    process.stderr.write(`${formatConfirmationText(summary)}\n`);
    process.stderr.write('========================================================\n');
    const answer = (await rl.question('请输入 yes 确认执行（其他任意输入取消）：')).trim().toLowerCase();
    return answer === 'yes';
  } finally {
    rl.close();
  }
}

export function createPendingAction(summary: WriteActionSummary, ttlMs = 180_000): PendingActionRecord {
  const token = randomBytes(6).toString('hex');
  const now = Date.now();
  const record: PendingActionRecord = {
    token,
    summary,
    createdAt: now,
    expiresAt: now + ttlMs,
    approved: false,
  };
  const path = join(pendingActionsDir(), `${token}.json`);
  writeFileSync(path, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  return record;
}

export function approvePendingAction(token: string): PendingActionRecord {
  if (!/^[0-9a-f]{12}$/.test(token)) {
    throw new Error('确认码格式无效');
  }
  const path = join(pendingActionsDir(), `${token}.json`);
  if (!existsSync(path)) {
    throw new Error('未找到对应的待确认操作或已过期');
  }
  const record = JSON.parse(readFileSync(path, 'utf8')) as PendingActionRecord;
  if (Date.now() > record.expiresAt) {
    rmSync(path, { force: true });
    throw new Error('该确认码已过期，请重新发起操作');
  }
  record.approved = true;
  writeFileSync(path, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
  return record;
}

export function consumeApprovedAction(token: string, expectedAction: string): boolean {
  if (!/^[0-9a-f]{12}$/.test(token)) return false;
  const path = join(pendingActionsDir(), `${token}.json`);
  if (!existsSync(path)) return false;
  try {
    const record = JSON.parse(readFileSync(path, 'utf8')) as PendingActionRecord;
    if (!record.approved || Date.now() > record.expiresAt || record.summary.action !== expectedAction) {
      return false;
    }
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 所有 Canvas 写操作的强制人工确认守卫。
 * - 默认在 macOS 弹出本机原生确认对话框（默认聚焦「取消」），模型无法模拟点击。
 * - 终端交互环境可通过 SJTU_CANVAS_CONFIRM_MODE=tty 走终端输入 yes 确认。
 * - 无桌面且非 TTY 环境退回一次性确认码，由用户本人在终端执行 sjtu-canvas confirm <token>。
 */
export async function requireHumanConfirmation(
  summary: WriteActionSummary,
  confirmToken?: string,
): Promise<void> {
  if (confirmToken && consumeApprovedAction(confirmToken, summary.action)) {
    return;
  }

  const mode = process.env.SJTU_CANVAS_CONFIRM_MODE ?? 'auto';

  if (mode === 'tty') {
    if (process.stdin.isTTY && process.stderr.isTTY) {
      const ok = await confirmViaTty(summary);
      if (!ok) throw new ConfirmationDeniedError();
      return;
    }
    const pending = createPendingAction(summary);
    throw new ConfirmationPendingError(pending.token, summary);
  }

  if (mode === 'token') {
    const pending = createPendingAction(summary);
    throw new ConfirmationPendingError(pending.token, summary);
  }

  // auto 模式：macOS 优先原生弹窗，其次 TTY，最后 token 降级
  if (process.platform === 'darwin') {
    try {
      const ok = await confirmViaMacDialog(summary);
      if (!ok) throw new ConfirmationDeniedError();
      return;
    } catch (err) {
      if (err instanceof ConfirmationDeniedError) throw err;
      // 无法弹窗（例如 SSH 无 GUI 会话）时尝试 TTY 或 token
    }
  }

  if (process.stdin.isTTY && process.stderr.isTTY) {
    const ok = await confirmViaTty(summary);
    if (!ok) throw new ConfirmationDeniedError();
    return;
  }

  const pending = createPendingAction(summary);
  throw new ConfirmationPendingError(pending.token, summary);
}
