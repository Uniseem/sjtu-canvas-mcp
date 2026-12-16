import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const CANVAS_ORIGIN = 'https://oc.sjtu.edu.cn';
export const CANVAS_API_ROOT = `${CANVAS_ORIGIN}/api/v1/`;
export const JACCOUNT_ORIGIN = 'https://jaccount.sjtu.edu.cn';
export const VIDEO_ORIGIN = 'https://v.sjtu.edu.cn';
export const VIDEO_HOME = `${VIDEO_ORIGIN}/jy-application-resourcemanage-ui/`;
export const VIDEO_API_BASE = `${VIDEO_ORIGIN}/jy-application-resourcemanage/v1`;
export const VIDEO_ME_URL = `${VIDEO_ORIGIN}/jy-application-resourcemanage/authority/me`;
export const TEACHING_ORIGIN = 'https://i.sjtu.edu.cn';
export const GRADUATE_ORIGIN = 'https://yjs.sjtu.edu.cn';
export const JWC_ORIGIN = 'https://jwc.sjtu.edu.cn';
export const PAN_ORIGIN = 'https://pan.sjtu.edu.cn';
export const JCOURSE_ORIGIN = 'https://course.sjtu.plus';

export function dataDir(): string {
  const custom = process.env.SJTU_HOME ?? process.env.SJTU_CANVAS_HOME;
  const dir = custom ? resolve(custom) : join(homedir(), '.sjtu-canvas');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function credentialsPath(): string {
  return join(dataDir(), 'credentials.json');
}

export function cachePath(): string {
  return join(dataDir(), 'cache.json');
}

export function downloadsRoot(): string {
  const dir = process.env.SJTU_CANVAS_DOWNLOAD_DIR
    ? resolve(process.env.SJTU_CANVAS_DOWNLOAD_DIR)
    : join(dataDir(), 'downloads');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function pendingActionsDir(): string {
  const dir = join(dataDir(), 'pending-actions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
