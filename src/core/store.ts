import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { cachePath, credentialsPath } from './config.js';

export interface StoredCredentials {
  /** 长期 Canvas Personal Access Token（扫码后自动签发或手动提供） */
  accessToken?: string;
  tokenSource?: 'auto-qr' | 'manual';
  /** 选课社区 (course.sjtu.plus) API Key */
  jcourseApiKey?: string;
  /** 序列化后的 tough-cookie CookieJar（包含 oc / jaccount / v / i / yjs / pan 等交大站点） */
  cookieJar?: ReturnType<CookieJar['serializeSync']>;
  updatedAt: string;
}

export interface CachedCourse {
  id: number;
  name: string;
  code: string;
  term: string;
}

export interface CachedItem {
  id: string;
  courseId: number;
  courseName: string;
  kind: 'file' | 'assignment' | 'discussion' | 'announcement' | 'page' | 'module';
  title: string;
  url?: string;
  dueAt?: string | null;
}

export interface LocalCache {
  courses: CachedCourse[];
  items: CachedItem[];
  filePaths: Record<string, string>;
  updatedAt?: string;
}

function atomicWriteJson(filePath: string, data: unknown, mode?: number): void {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  renameSync(tmp, filePath);
}

export function loadCredentials(): StoredCredentials {
  const path = credentialsPath();
  if (!existsSync(path)) {
    return { updatedAt: new Date(0).toISOString() };
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as StoredCredentials;
  } catch {
    return { updatedAt: new Date(0).toISOString() };
  }
}

export function saveCredentials(creds: StoredCredentials): void {
  atomicWriteJson(
    credentialsPath(),
    { ...creds, updatedAt: new Date().toISOString() },
    0o600,
  );
}

export function clearCredentials(): void {
  saveCredentials({ updatedAt: new Date().toISOString() });
}

export function loadCookieJar(): CookieJar {
  const creds = loadCredentials();
  if (creds.cookieJar) {
    try {
      return CookieJar.deserializeSync(creds.cookieJar);
    } catch {
      return new CookieJar();
    }
  }
  return new CookieJar();
}

export function saveCookieJar(jar: CookieJar): void {
  const creds = loadCredentials();
  creds.cookieJar = jar.serializeSync();
  saveCredentials(creds);
}

export function loadCache(): LocalCache {
  const path = cachePath();
  if (!existsSync(path)) {
    return { courses: [], items: [], filePaths: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<LocalCache>;
    return {
      courses: Array.isArray(parsed.courses) ? parsed.courses : [],
      items: Array.isArray(parsed.items) ? parsed.items : [],
      filePaths: parsed.filePaths && typeof parsed.filePaths === 'object' ? parsed.filePaths : {},
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return { courses: [], items: [], filePaths: {} };
  }
}

export function saveCache(cache: LocalCache): void {
  atomicWriteJson(cachePath(), { ...cache, updatedAt: new Date().toISOString() });
}

export function upsertCacheCourses(courses: CachedCourse[]): void {
  const cache = loadCache();
  const map = new Map(cache.courses.map((c) => [c.id, c]));
  for (const c of courses) map.set(c.id, c);
  cache.courses = [...map.values()];
  saveCache(cache);
}

export function upsertCacheItems(courseId: number, kind: CachedItem['kind'], items: CachedItem[]): void {
  const cache = loadCache();
  cache.items = [
    ...cache.items.filter((i) => !(i.courseId === courseId && i.kind === kind)),
    ...items,
  ];
  saveCache(cache);
}

export function getCachedFilePath(key: string): string | undefined {
  const cache = loadCache();
  const path = cache.filePaths[key];
  return path && existsSync(path) ? path : undefined;
}

export function setCachedFilePath(key: string, path: string): void {
  const cache = loadCache();
  cache.filePaths[key] = path;
  saveCache(cache);
}
