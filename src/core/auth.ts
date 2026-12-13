import { z } from 'zod';
import { CANVAS_API_ROOT, CANVAS_ORIGIN } from './config.js';
import { loadCookieJar, loadCredentials, saveCookieJar, saveCredentials } from './store.js';
import { followRedirectsWithJar, tryMintLongLivedToken } from './jaccount-qr.js';

export class AuthRequiredError extends Error {
  constructor(message = 'Canvas 登录已失效，请运行扫码登录（auth_login_qr / sjtu-canvas login）') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export function getConfiguredAccessToken(): string | null {
  const envToken = process.env.CANVAS_TOKEN?.trim();
  if (envToken) return envToken;
  const stored = loadCredentials().accessToken?.trim();
  return stored || null;
}

export function saveManualAccessToken(token: string): void {
  const creds = loadCredentials();
  saveCredentials({
    ...creds,
    accessToken: token.trim(),
    tokenSource: 'manual',
    updatedAt: new Date().toISOString(),
  });
}

let renewInFlight: Promise<boolean> | null = null;

/**
 * 静默续期：尝试用已保存的 jAccount SSO Cookie 重新走一次 /login/openid_connect。
 * 若 SSO 仍有效，自动刷新 Canvas Session（并补签长期 Access Token），用户完全无感、无需重扫。
 */
export async function silentRenewCanvasSession(options?: {
  dropOldAutoToken?: boolean;
}): Promise<boolean> {
  if (renewInFlight) return renewInFlight;
  renewInFlight = (async () => {
    try {
      const jar = loadCookieJar();
      const { finalUrl } = await followRedirectsWithJar(
        `${CANVAS_ORIGIN}/login/openid_connect`,
        jar,
      );
      if (new URL(finalUrl).origin !== CANVAS_ORIGIN) {
        return false;
      }
      const creds = loadCredentials();
      const minted = await tryMintLongLivedToken(jar);
      const keepOldToken = !(options?.dropOldAutoToken && creds.tokenSource === 'auto-qr');
      const nextToken = minted ?? (keepOldToken ? creds.accessToken : undefined);
      saveCredentials({
        ...creds,
        accessToken: nextToken,
        tokenSource: minted ? 'auto-qr' : nextToken ? creds.tokenSource : undefined,
        cookieJar: jar.serializeSync(),
        updatedAt: new Date().toISOString(),
      });
      return true;
    } catch {
      return false;
    } finally {
      renewInFlight = null;
    }
  })();
  return renewInFlight;
}

function getCanvasCsrfToken(): string | null {
  const jar = loadCookieJar();
  const cookie = jar.getCookiesSync(CANVAS_ORIGIN).find((c) => c.key === '_csrf_token');
  return cookie?.value ? decodeURIComponent(cookie.value) : null;
}

export function assertCanvasUrl(pathOrUrl: string): URL {
  const url = new URL(pathOrUrl, CANVAS_API_ROOT);
  if (
    url.origin !== CANVAS_ORIGIN ||
    !(url.pathname.startsWith('/api/v1/') || url.pathname === '/login/session_token')
  ) {
    throw new Error(`非法 Canvas 请求地址：${url.href}`);
  }
  return url;
}

async function rawCanvasFetch(
  url: URL,
  init: RequestInit,
  mode: 'token' | 'cookie',
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');

  if (mode === 'token') {
    const token = getConfiguredAccessToken();
    if (!token) throw new AuthRequiredError();
    headers.set('Authorization', `Bearer ${token}`);
  } else {
    const jar = loadCookieJar();
    const cookieHeader = jar.getCookieStringSync(url.href);
    if (!cookieHeader) throw new AuthRequiredError();
    headers.set('Cookie', cookieHeader);
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      const csrf = getCanvasCsrfToken();
      if (csrf) headers.set('X-CSRF-Token', csrf);
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(`无法连接交大 Canvas：${err instanceof Error ? err.message : String(err)}`);
  }

  if (mode === 'cookie') {
    const setCookies = response.headers.getSetCookie();
    if (setCookies.length > 0) {
      const jar = loadCookieJar();
      for (const sc of setCookies) {
        try {
          jar.setCookieSync(sc, url.href);
        } catch {
          // ignore
        }
      }
      saveCookieJar(jar);
    }
  }

  return response;
}

/**
 * 统一 Canvas API 请求：
 * 1. 优先用长期 Access Token（跨月免重扫）；
 * 2. 若无 Token 或 Token 401，回退到持久化 CookieJar；
 * 3. 若依然 401/302，静默尝试 jAccount SSO 续期并重试一次；
 * 4. 全部失败才抛出 AuthRequiredError 提示重新扫码。
 */
export async function canvasRequest(
  pathOrUrl: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = assertCanvasUrl(pathOrUrl);
  const hasToken = Boolean(getConfiguredAccessToken());

  const isAuthFailure = (resp: Response) =>
    resp.status === 401 || (resp.status >= 300 && resp.status < 400);

  let response: Response;
  if (hasToken) {
    response = await rawCanvasFetch(url, init, 'token');
    if (isAuthFailure(response)) {
      await response.body?.cancel();
      // 1. 先尝试直接用已保存的 Cookie 回退（避免 Token 被撤销时立刻中断）
      let recovered = false;
      try {
        const cookieResp = await rawCanvasFetch(url, init, 'cookie');
        if (!isAuthFailure(cookieResp)) {
          response = cookieResp;
          recovered = true;
        } else {
          await cookieResp.body?.cancel();
        }
      } catch {
        // 没有可用 Cookie，继续尝试 SSO 静默续期
      }

      // 2. Cookie 也失效则尝试 jAccount SSO 静默续期并丢弃失效的 auto-qr token、尝试补签新 Token
      if (!recovered) {
        if (await silentRenewCanvasSession({ dropOldAutoToken: true })) {
          const mode = getConfiguredAccessToken() ? 'token' : 'cookie';
          response = await rawCanvasFetch(url, init, mode);
        } else {
          throw new AuthRequiredError();
        }
      }
    }
  } else {
    try {
      response = await rawCanvasFetch(url, init, 'cookie');
    } catch (err) {
      if (!(err instanceof AuthRequiredError)) throw err;
      if (await silentRenewCanvasSession()) {
        const mode = getConfiguredAccessToken() ? 'token' : 'cookie';
        response = await rawCanvasFetch(url, init, mode);
      } else {
        throw err;
      }
    }
    if (isAuthFailure(response)) {
      await response.body?.cancel();
      if (await silentRenewCanvasSession()) {
        const mode = getConfiguredAccessToken() ? 'token' : 'cookie';
        response = await rawCanvasFetch(url, init, mode);
      } else {
        throw new AuthRequiredError();
      }
    }
  }

  if (isAuthFailure(response)) {
    await response.body?.cancel();
    throw new AuthRequiredError();
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const hint =
      response.status === 403
        ? '（无权访问或该课程模块未开放）'
        : response.status === 404
          ? '（资源不存在或不可用）'
          : '';
    throw new Error(`Canvas HTTP ${response.status}${hint}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }

  return response;
}

export function parseCanvasNextPage(linkHeader: string | null): string | null {
  const next = linkHeader
    ?.split(',')
    .find((part) => /rel="next"/.test(part))
    ?.match(/<([^>]+)>/)?.[1];
  if (!next) return null;
  const url = assertCanvasUrl(next);
  return url.href;
}

const rowSchema = z.record(z.string(), z.unknown());
export type JsonRow = Record<string, unknown>;

export async function canvasList(path: string, maxPages = 50): Promise<JsonRow[]> {
  let next: string | null = assertCanvasUrl(path).href;
  const visited = new Set<string>();
  const results: JsonRow[] = [];
  let pageCount = 0;

  while (next && pageCount < maxPages) {
    if (visited.has(next)) throw new Error('Canvas 返回了重复分页链接');
    visited.add(next);
    pageCount++;
    const resp = await canvasRequest(next);
    const data = z.array(rowSchema).parse(await resp.json());
    results.push(...data);
    next = parseCanvasNextPage(resp.headers.get('link'));
  }

  return results;
}

export async function canvasJson<T = JsonRow>(path: string, init?: RequestInit): Promise<T> {
  const resp = await canvasRequest(path, init);
  return (await resp.json()) as T;
}

/** 通用带持久化 CookieJar 的单跳 fetch（供交大视频等站点的 Cookie 维持）。 */
export async function fetchWithPersistedJar(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const jar = loadCookieJar();
  const headers = new Headers(init.headers);
  const cookie = jar.getCookieStringSync(url);
  if (cookie) headers.set('Cookie', cookie);

  const response = await fetch(url, {
    ...init,
    headers,
    redirect: 'manual',
    signal: init.signal ?? AbortSignal.timeout(20_000),
  });

  const setCookies = response.headers.getSetCookie();
  if (setCookies.length > 0) {
    const latest = loadCookieJar();
    for (const sc of setCookies) {
      try {
        latest.setCookieSync(sc, url);
      } catch {
        // ignore
      }
    }
    saveCookieJar(latest);
  }

  return response;
}
