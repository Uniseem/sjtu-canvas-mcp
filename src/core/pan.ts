import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { z } from 'zod';
import { JACCOUNT_ORIGIN, PAN_ORIGIN, downloadsRoot } from './config.js';
import { AuthRequiredError } from './auth.js';
import { requireHumanConfirmation } from './confirm.js';
import { loadCookieJar, saveCookieJar } from './store.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PAN_SSO_URL = `${PAN_ORIGIN}/user/v1/sign-in/sso-login-redirect/xpw8ou8y?auto_redirect=true&from=web&custom_state=4ycSqbzfqM9mPuzOKmvTUQ%25253D%25253D`;
const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB

const panSpaceSchema = z.object({
  accessToken: z.string(),
  libraryId: z.string(),
  spaceId: z.string(),
});

const panEntrySchema = z.object({
  name: z.string(),
  type: z.enum(['dir', 'file']),
  size: z.union([z.number(), z.string()]).optional(),
  localModificationTime: z.string().nullish(),
  modificationTime: z.string().nullish(),
  creationTime: z.string().nullish(),
});

const panUploadInitSchema = z.object({
  confirmKey: z.string(),
  domain: z.string(),
  path: z.string(),
  uploadId: z.string(),
  parts: z.record(z.string(), z.object({ headers: z.record(z.string(), z.string()) })),
});

export type PanEntry = z.infer<typeof panEntrySchema>;

interface PanSession {
  libraryId: string;
  spaceId: string;
  accessToken: string;
  expiresAt: number;
}

let cachedPanSession: PanSession | null = null;

function normalizeRemotePath(remotePath: string): string {
  return remotePath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

async function panSsoGetCode(): Promise<string> {
  const jar = loadCookieJar();
  let current = new URL(PAN_SSO_URL);

  for (let hop = 0; hop < 14; hop++) {
    if (!current.hostname.endsWith('.sjtu.edu.cn') && current.origin !== JACCOUNT_ORIGIN) {
      break;
    }
    const cookie = jar.getCookieStringSync(current.href);
    const resp = await fetch(current.href, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_UA,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });

    for (const sc of resp.headers.getSetCookie()) {
      try {
        jar.setCookieSync(sc, current.href);
      } catch {
        // ignore
      }
    }

    const location = resp.headers.get('location');
    await resp.body?.cancel();
    if (!location || resp.status < 300 || resp.status >= 400) break;

    const next = new URL(location, current);
    if (next.origin === PAN_ORIGIN && next.searchParams.has('code')) {
      saveCookieJar(jar);
      return next.searchParams.get('code')!;
    }
    current = next;
  }

  saveCookieJar(jar);
  throw new AuthRequiredError('交大云盘 SSO 登录失败（jAccount 会话已过期），请运行 sjtu login 重新扫码');
}

async function panJsonRequest(
  url: URL,
  method: 'GET' | 'POST' | 'PUT' = 'GET',
  body?: object,
): Promise<Record<string, unknown>> {
  const resp = await fetch(url, {
    method,
    headers: {
      'User-Agent': BROWSER_UA,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });

  if (resp.status === 401 || resp.status === 403) {
    cachedPanSession = null;
    await resp.body?.cancel();
    throw new AuthRequiredError(`交大云盘鉴权失败（HTTP ${resp.status}），请重试或重新扫码`);
  }
  if (resp.status === 404) {
    await resp.body?.cancel();
    const err = new Error('云盘路径不存在');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  if (resp.status === 409) {
    await resp.body?.cancel();
    const err = new Error('云盘目标路径已存在冲突');
    (err as Error & { status?: number }).status = 409;
    throw err;
  }
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`交大云盘 HTTP ${resp.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
  }

  const text = await resp.text();
  if (!text.trim()) return {};
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (parsed.status != null && Number(parsed.status) !== 0) {
    throw new Error(`交大云盘拒绝操作：${String(parsed.message ?? parsed.status)}`);
  }
  return parsed;
}

async function getPanSession(): Promise<PanSession> {
  if (cachedPanSession && Date.now() < cachedPanSession.expiresAt) {
    return cachedPanSession;
  }
  const code = await panSsoGetCode();

  const verifyUrl = new URL('/user/v1/sign-in/verify-account-login/xpw8ou8y', PAN_ORIGIN);
  verifyUrl.search = new URLSearchParams({
    device_id: 'Chrome 131.0.0.0',
    type: 'sso',
    credential: code,
  }).toString();
  const loginRes = z
    .object({ userToken: z.string() })
    .parse(await panJsonRequest(verifyUrl, 'POST'));

  const spaceUrl = new URL('/user/v1/space/1/personal', PAN_ORIGIN);
  spaceUrl.searchParams.set('user_token', loginRes.userToken);
  const space = panSpaceSchema.parse(await panJsonRequest(spaceUrl, 'POST'));

  cachedPanSession = {
    ...space,
    expiresAt: Date.now() + 20 * 60_000,
  };
  return cachedPanSession;
}

function buildPanUrl(
  session: PanSession,
  kind: 'directory' | 'file',
  remotePath: string,
  query: Record<string, string> = {},
): URL {
  const norm = normalizeRemotePath(remotePath);
  const encodedPath = norm ? `/${norm.split('/').map(encodeURIComponent).join('/')}` : '';
  const url = new URL(
    `/api/v1/${kind}/${encodeURIComponent(session.libraryId)}/${encodeURIComponent(session.spaceId)}${encodedPath}`,
    PAN_ORIGIN,
  );
  url.search = new URLSearchParams({ ...query, access_token: session.accessToken }).toString();
  return url;
}

/** 获取交大云盘中指定文件或目录的元信息。 */
export async function panInfo(remotePath: string): Promise<PanEntry | null> {
  const session = await getPanSession();
  try {
    const data = await panJsonRequest(buildPanUrl(session, 'directory', remotePath, { info: '' }));
    return panEntrySchema.parse(data);
  } catch (err) {
    if ((err as { status?: number })?.status === 404) return null;
    throw err;
  }
}

/** 列出交大云盘指定目录的内容（根目录传 "" 或 "/"）。 */
export async function panList(remotePath = ''): Promise<{ path: string; items: PanEntry[] }> {
  const session = await getPanSession();
  const norm = normalizeRemotePath(remotePath);
  const items: PanEntry[] = [];

  for (let page = 1; page <= 50; page++) {
    const data = await panJsonRequest(
      buildPanUrl(session, 'directory', norm, {
        page: String(page),
        page_size: '200',
        order_by: 'name',
        order_by_type: 'asc',
      }),
    );
    const parsed = z
      .object({
        contents: z.array(panEntrySchema),
        totalNum: z.coerce.number().optional(),
      })
      .parse(data);
    items.push(...parsed.contents);
    if (
      parsed.contents.length < 200 ||
      (parsed.totalNum !== undefined && items.length >= parsed.totalNum)
    ) {
      break;
    }
  }

  return { path: `/${norm}`, items };
}

/** 从交大云盘下载单个文件到本地磁盘。 */
export async function panDownload(remotePath: string, destinationPath?: string) {
  const session = await getPanSession();
  const norm = normalizeRemotePath(remotePath);
  if (!norm) throw new Error('请指定要下载的云盘文件路径');

  const firstResp = await fetch(buildPanUrl(session, 'file', norm), {
    method: 'GET',
    headers: { 'User-Agent': BROWSER_UA },
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });

  const targetPath = destinationPath
    ? resolve(destinationPath)
    : join(downloadsRoot(), 'pan', basename(norm));
  mkdirSync(dirname(targetPath), { recursive: true });

  const location = firstResp.headers.get('location');
  if (firstResp.status >= 300 && firstResp.status < 400 && location) {
    await firstResp.body?.cancel();
    const downloadUrl = new URL(location);
    if (downloadUrl.protocol !== 'https:') {
      throw new Error(`云盘返回了非 HTTPS 下载地址：${downloadUrl.href}`);
    }
    const fileResp = await fetch(downloadUrl.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(1_800_000),
    });
    if (!fileResp.ok || !fileResp.body) {
      throw new Error(`云盘文件下载失败（HTTP ${fileResp.status}）`);
    }
    await pipeline(
      Readable.fromWeb(fileResp.body as ReadableStream),
      createWriteStream(targetPath),
    );
  } else if (firstResp.ok && firstResp.body) {
    await pipeline(
      Readable.fromWeb(firstResp.body as ReadableStream),
      createWriteStream(targetPath),
    );
  } else {
    throw new Error(`云盘文件下载失败（HTTP ${firstResp.status}）`);
  }

  const stat = statSync(targetPath);
  return { remotePath: `/${norm}`, localPath: targetPath, size: stat.size };
}

/** 在交大云盘创建目录（需人工确认）。 */
export async function panMkdir(remotePath: string, confirmToken?: string) {
  const norm = normalizeRemotePath(remotePath);
  if (!norm) throw new Error('请指定要创建的云盘目录路径');

  await requireHumanConfirmation(
    {
      action: 'pan_mkdir',
      title: '交大云盘创建目录',
      target: `/${norm}`,
      details: [`将在个人交大云盘创建目录：/${norm}`],
    },
    confirmToken,
  );

  const session = await getPanSession();
  try {
    await panJsonRequest(
      buildPanUrl(session, 'directory', norm, { conflict_resolution_strategy: 'ask' }),
      'PUT',
    );
    return { created: true, path: `/${norm}` };
  } catch (err) {
    if ((err as { status?: number })?.status === 409) {
      const existing = await panInfo(norm);
      if (existing?.type === 'dir') {
        return { created: false, alreadyExists: true, path: `/${norm}` };
      }
    }
    throw err;
  }
}

/** 上传本地文件到交大云盘（4MB 分块上传 + SHA-256 校验，需人工确认）。 */
export async function panUpload(
  localFilePath: string,
  remotePath: string,
  options?: { overwrite?: boolean; confirmToken?: string },
) {
  const absLocal = resolve(localFilePath);
  if (!existsSync(absLocal)) {
    throw new Error(`本地文件不存在：${absLocal}`);
  }
  const st = statSync(absLocal);
  if (!st.isFile()) {
    throw new Error(`路径不是普通文件：${absLocal}`);
  }
  const norm = normalizeRemotePath(remotePath);
  if (!norm) throw new Error('请指定目标云盘文件路径');

  await requireHumanConfirmation(
    {
      action: 'pan_upload',
      title: '上传文件到交大云盘',
      target: `/${norm}`,
      details: [
        `本地文件：${absLocal}`,
        `文件大小：${st.size} bytes`,
        `覆盖策略：${options?.overwrite ? '覆盖同名文件 (overwrite)' : '冲突时报错 (ask)'}`,
      ],
      warning: options?.overwrite ? '若云盘已存在同名文件将被覆盖。' : undefined,
    },
    options?.confirmToken,
  );

  const session = await getPanSession();
  const strategy = options?.overwrite ? 'overwrite' : 'ask';
  const totalParts = Math.max(1, Math.ceil(st.size / CHUNK_SIZE));

  let initData = panUploadInitSchema.parse(
    await panJsonRequest(
      buildPanUrl(session, 'file', norm, {
        multipart: '',
        conflict_resolution_strategy: strategy,
      }),
      'POST',
      { partNumberRange: Array.from({ length: Math.min(50, totalParts) }, (_, i) => i + 1) },
    ),
  );

  const handle = await open(absLocal, 'r');
  const sha256 = createHash('sha256');
  try {
    for (let part = 1; part <= totalParts; part++) {
      if (part > 1 && (part - 1) % 50 === 0) {
        const renewed = await panJsonRequest(
          buildPanUrl(session, 'file', initData.confirmKey, { renew: '' }),
          'POST',
          {
            partNumberRange: Array.from(
              { length: Math.min(50, totalParts - part + 1) },
              (_, i) => part + i,
            ),
          },
        );
        initData = panUploadInitSchema.parse({ ...initData, ...renewed });
      }

      const len = Math.min(CHUNK_SIZE, st.size - (part - 1) * CHUNK_SIZE);
      const buf = Buffer.alloc(len);
      let offset = 0;
      while (offset < len) {
        const res = await handle.read(buf, offset, len - offset, (part - 1) * CHUNK_SIZE + offset);
        if (res.bytesRead === 0) break;
        offset += res.bytesRead;
      }
      sha256.update(buf);

      const signed = initData.parts[String(part)];
      if (!signed) throw new Error(`云盘缺少第 ${part} 块上传签名`);

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(signed.headers)) {
        if (!['host', 'content-length', 'cookie', 'cookie2', 'proxy-authorization'].includes(k.toLowerCase())) {
          headers[k] = v;
        }
      }

      const partUrl = new URL(`https://${initData.domain}${initData.path}`);
      partUrl.search = new URLSearchParams({
        uploadId: initData.uploadId,
        partNumber: String(part),
      }).toString();

      const putResp = await fetch(partUrl, {
        method: 'PUT',
        headers,
        body: buf,
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });
      if (!putResp.ok) {
        await putResp.body?.cancel();
        throw new Error(`云盘分块 #${part} 上传失败（HTTP ${putResp.status}）`);
      }
      await putResp.body?.cancel();
    }

    await panJsonRequest(
      buildPanUrl(session, 'file', initData.confirmKey, {
        confirm: '',
        conflict_resolution_strategy: strategy,
      }),
      'POST',
      { localModificationTime: st.mtime.toISOString() },
    );

    return {
      uploaded: true,
      localPath: absLocal,
      remotePath: `/${norm}`,
      size: st.size,
      sha256: sha256.digest('hex'),
    };
  } finally {
    await handle.close();
  }
}
