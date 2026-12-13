import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { CookieJar } from 'tough-cookie';
import { CANVAS_ORIGIN, JACCOUNT_ORIGIN, dataDir } from './config.js';
import { loadCookieJar, loadCredentials, saveCredentials } from './store.js';

export interface QrLoginCompleteResult {
  alreadyLoggedIn: boolean;
  mintedLongLivedToken: boolean;
  user?: {
    id: number;
    name: string;
    loginId?: string;
  };
}

export interface ActiveQrSession {
  sessionId: string;
  qrImagePath: string;
  qrImageBase64: string;
  qrUrl: string;
  createdAt: string;
  waitForLogin: (timeoutMs?: number) => Promise<QrLoginCompleteResult>;
  cancel: () => void;
}

const activeSessions = new Map<string, ActiveQrSession>();

export function getActiveQrSession(sessionId: string): ActiveQrSession | undefined {
  return activeSessions.get(sessionId);
}

/** 跟随重定向并把每一跳的 Set-Cookie 写入 CookieJar。 */
export async function followRedirectsWithJar(
  startUrl: string,
  jar: CookieJar,
  maxHops = 15,
): Promise<{ finalUrl: string; response: Response; body: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop < maxHops; hop++) {
    const cookieHeader = jar.getCookieStringSync(currentUrl);
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    if (cookieHeader) headers.Cookie = cookieHeader;

    const response = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });

    for (const sc of response.headers.getSetCookie()) {
      try {
        jar.setCookieSync(sc, currentUrl);
      } catch {
        // 忽略个别格式异常的非关键 cookie
      }
    }

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }

    const body = await response.text();
    return { finalUrl: currentUrl, response, body };
  }
  throw new Error('登录重定向次数过多，请重试');
}

/** 尝试用已登录的 Canvas 网页会话自动签发一枚长期 Personal Access Token，避免后续频繁重扫。 */
export async function tryMintLongLivedToken(jar: CookieJar): Promise<string | null> {
  const cookies = jar.getCookiesSync(CANVAS_ORIGIN);
  const csrfCookie = cookies.find((c) => c.key === '_csrf_token');
  if (!csrfCookie?.value) return null;

  const csrfToken = decodeURIComponent(csrfCookie.value);
  const cookieHeader = jar.getCookieStringSync(`${CANVAS_ORIGIN}/profile/tokens`);

  const form = new URLSearchParams({
    'access_token[purpose]': `sjtu-canvas-mcp (${new Date().toISOString().slice(0, 10)})`,
    'access_token[expires_at]': '',
  });

  try {
    const response = await fetch(`${CANVAS_ORIGIN}/profile/tokens`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Referer: `${CANVAS_ORIGIN}/profile/settings`,
      },
      body: form.toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });

    for (const sc of response.headers.getSetCookie()) {
      try {
        jar.setCookieSync(sc, `${CANVAS_ORIGIN}/profile/tokens`);
      } catch {
        // ignore
      }
    }

    if (!response.ok) return null;
    const data = (await response.json()) as Record<string, unknown>;
    const token =
      typeof data.visible_token === 'string' && data.visible_token.trim()
        ? data.visible_token.trim()
        : typeof data.real_token === 'string' && data.real_token.trim()
          ? data.real_token.trim()
          : null;
    return token;
  } catch {
    return null;
  }
}

async function fetchSelfProfileWithAuth(
  jar: CookieJar,
  token?: string | null,
): Promise<{ id: number; name: string; loginId?: string } | undefined> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else {
    const cookie = jar.getCookieStringSync(`${CANVAS_ORIGIN}/api/v1/users/self/profile`);
    if (cookie) headers.Cookie = cookie;
  }
  const resp = await fetch(`${CANVAS_ORIGIN}/api/v1/users/self/profile`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) return undefined;
  const data = (await resp.json()) as Record<string, unknown>;
  if (typeof data.id !== 'number') return undefined;
  return {
    id: data.id,
    name: typeof data.name === 'string' ? data.name : String(data.id),
    loginId: typeof data.login_id === 'string' ? data.login_id : undefined,
  };
}

function openFileInSystemViewer(filePath: string): void {
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'linux') {
      const child = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', filePath], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
  } catch {
    // 无图形界面环境忽略
  }
}

async function finalizeCanvasSession(
  jar: CookieJar,
  alreadyLoggedIn: boolean,
): Promise<QrLoginCompleteResult> {
  const creds = loadCredentials();
  let mintedToken: string | null = null;

  // 若还没有自动签发的长期 Token，立即换取一枚长期 Token，彻底避免后续频繁重扫
  if (!creds.accessToken) {
    mintedToken = await tryMintLongLivedToken(jar);
  }

  const effectiveToken = mintedToken ?? creds.accessToken;
  saveCredentials({
    ...creds,
    accessToken: effectiveToken,
    tokenSource: mintedToken ? 'auto-qr' : creds.tokenSource,
    cookieJar: jar.serializeSync(),
    updatedAt: new Date().toISOString(),
  });

  const user = await fetchSelfProfileWithAuth(jar, effectiveToken);
  return {
    alreadyLoggedIn,
    mintedLongLivedToken: Boolean(mintedToken),
    user,
  };
}

/**
 * 发起 jAccount 扫码登录（纯 HTTP + WebSocket，无需浏览器）。
 * 如果本地 jAccount SSO Cookie 依然有效，会直接静默完成登录并返回 alreadyLoggedIn=true。
 */
export async function startJaccountQrLogin(options?: {
  openImage?: boolean;
  forceFresh?: boolean;
}): Promise<{ alreadyLoggedIn: true; result: QrLoginCompleteResult } | { alreadyLoggedIn: false; session: ActiveQrSession }> {
  const jar = options?.forceFresh ? new CookieJar() : loadCookieJar();
  const { finalUrl, body } = await followRedirectsWithJar(
    `${CANVAS_ORIGIN}/login/openid_connect`,
    jar,
  );

  // 如果已经静默跳转回 Canvas（jAccount SSO 仍有效），直接落盘完成
  if (new URL(finalUrl).origin === CANVAS_ORIGIN) {
    const result = await finalizeCanvasSession(jar, true);
    if (result.user) {
      return { alreadyLoggedIn: true, result };
    }
  }

  const uuidMatch = body.match(/uuid:\s*"([0-9a-fA-F-]+)"/);
  if (!uuidMatch?.[1]) {
    throw new Error('未能从 jAccount 登录页解析到扫码 UUID，登录页面可能已变化');
  }
  const uuid = uuidMatch[1];
  const jaccountCookie = jar.getCookieStringSync(`${JACCOUNT_ORIGIN}/jaccount/jalogin`);
  const wsUrl = `wss://jaccount.sjtu.edu.cn/jaccount/sub/${uuid}`;

  const ws = new WebSocket(wsUrl, {
    headers: {
      Origin: JACCOUNT_ORIGIN,
      ...(jaccountCookie ? { Cookie: jaccountCookie } : {}),
    },
  });

  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let loginResolve: ((result: QrLoginCompleteResult) => void) | undefined;
  let loginReject: ((err: Error) => void) | undefined;
  let loginFinished = false;
  let qrResolved = false;

  const sessionId = randomUUID();
  const qrImagePath = join(dataDir(), 'qr-login.png');

  const cleanup = () => {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
    activeSessions.delete(sessionId);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  };

  const loginPromise = new Promise<QrLoginCompleteResult>((resolve, reject) => {
    loginResolve = resolve;
    loginReject = reject;
  });

  const firstQr = await new Promise<{ qrUrl: string; qrImageBase64: string }>((resolveQr, rejectQr) => {
    const qrTimeout = setTimeout(() => {
      if (!qrResolved) {
        cleanup();
        rejectQr(new Error('获取 jAccount 二维码超时'));
      }
    }, 20_000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'UPDATE_QR_CODE' }));
      refreshTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'UPDATE_QR_CODE' }));
        }
      }, 55_000);
      refreshTimer.unref();
    });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type?: string;
          payload?: { ts?: string | number; sig?: string };
        };

        if (msg.type === 'UPDATE_QR_CODE' && msg.payload?.ts && msg.payload?.sig) {
          const qrUrl = `${JACCOUNT_ORIGIN}/jaccount/qrcode?uuid=${encodeURIComponent(uuid)}&ts=${encodeURIComponent(String(msg.payload.ts))}&sig=${encodeURIComponent(msg.payload.sig)}`;
          const imgResp = await fetch(qrUrl, {
            headers: jaccountCookie ? { Cookie: jaccountCookie } : undefined,
            signal: AbortSignal.timeout(15_000),
          });
          if (!imgResp.ok) throw new Error(`下载二维码图片失败 (HTTP ${imgResp.status})`);
          const buf = Buffer.from(await imgResp.arrayBuffer());
          writeFileSync(qrImagePath, buf);
          const qrImageBase64 = buf.toString('base64');

          if (!qrResolved) {
            qrResolved = true;
            clearTimeout(qrTimeout);
            if (options?.openImage !== false) {
              openFileInSystemViewer(qrImagePath);
            }
            resolveQr({ qrUrl, qrImageBase64 });
          }
        } else if (msg.type === 'LOGIN' && !loginFinished) {
          loginFinished = true;
          cleanup();
          try {
            const expressUrl = `${JACCOUNT_ORIGIN}/jaccount/expresslogin?uuid=${encodeURIComponent(uuid)}`;
            const landed = await followRedirectsWithJar(expressUrl, jar);
            if (new URL(landed.finalUrl).origin !== CANVAS_ORIGIN) {
              throw new Error(`扫码完成后未回到 Canvas（停留在 ${landed.finalUrl}）`);
            }
            const result = await finalizeCanvasSession(jar, false);
            if (!result.user) {
              throw new Error('扫码完成但无法校验 Canvas 用户身份');
            }
            loginResolve?.(result);
          } catch (err) {
            loginReject?.(err instanceof Error ? err : new Error(String(err)));
          }
        }
      } catch (err) {
        if (!qrResolved) {
          qrResolved = true;
          clearTimeout(qrTimeout);
          cleanup();
          rejectQr(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    ws.on('error', (err) => {
      if (!qrResolved) {
        qrResolved = true;
        clearTimeout(qrTimeout);
        cleanup();
        rejectQr(new Error(`jAccount WebSocket 连接失败：${err.message}`));
      } else if (!loginFinished) {
        loginFinished = true;
        cleanup();
        loginReject?.(new Error(`jAccount WebSocket 中断：${err.message}`));
      }
    });

    ws.on('close', () => {
      if (!qrResolved) {
        qrResolved = true;
        clearTimeout(qrTimeout);
        rejectQr(new Error('jAccount 二维码连接已提前关闭'));
      } else if (!loginFinished) {
        loginFinished = true;
        activeSessions.delete(sessionId);
        loginReject?.(new Error('扫码会话已关闭或超时，请重新获取二维码'));
      }
    });
  });

  const session: ActiveQrSession = {
    sessionId,
    qrImagePath,
    qrImageBase64: firstQr.qrImageBase64,
    qrUrl: firstQr.qrUrl,
    createdAt: new Date().toISOString(),
    waitForLogin(timeoutMs = 180_000) {
      return new Promise<QrLoginCompleteResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!loginFinished) {
            loginFinished = true;
            cleanup();
            reject(new Error('等待扫码超时（3 分钟），请重新发起登录'));
          }
        }, timeoutMs);
        timer.unref();
        loginPromise.then(
          (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          },
        );
      });
    },
    cancel() {
      if (!loginFinished) {
        loginFinished = true;
        cleanup();
        loginReject?.(new Error('用户取消了扫码登录'));
      }
    },
  };

  activeSessions.set(sessionId, session);
  return { alreadyLoggedIn: false, session };
}
