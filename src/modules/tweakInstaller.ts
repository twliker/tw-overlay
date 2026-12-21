/**
 * 기능 계약 — TWeak 설치 파일 받기와 실행 (GitHub 설치본 전용)
 * - twliker/tweak의 최신 정식 릴리즈에서 TWeak-Setup-<버전>.exe만 받는다. 이름·주소·크기·SHA-256 중 하나라도 없거나 다르면 실행하지 않는다.
 * - 임시 폴더에 받아 검사한 뒤 조용히(/S) 설치하고 끝나면 지운다. userData에는 두지 않는다(TWeak이 그 폴더를 통째로 백업한다).
 * - 이 앱은 관리자 권한이라 설치할 때 Windows가 다시 묻지 않는다. TWeak을 켜는 일은 tweakTransition이 이 앱을 끝낼 때 한다.
 * - 데이터는 옮기지 않는다. 가져오기는 나중에도 고칠 수 있는 TWeak이 맡는다.
 * 회귀: check-tweak-transition.ts
 */
import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { app, net } from 'electron';

const LATEST_RELEASE_API = 'https://api.github.com/repos/twliker/tweak/releases/latest';
const ASSET_PREFIX = 'https://github.com/twliker/tweak/releases/download/';
const SETUP_NAME = /^TWeak-Setup-\d+\.\d+\.\d+\.exe$/;
const MAX_SETUP_BYTES = 300 * 1024 * 1024;
/** 이 시간 동안 받은 것이 없으면 실패로 본다. */
const STALL_MS = 60_000;

export interface TweakSetup {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export function pickTweakSetup(release: unknown): TweakSetup | null {
  const assets = (release as { assets?: unknown } | null)?.assets;
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    const { name, browser_download_url: url, size, digest } = (asset ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !SETUP_NAME.test(name)) continue;
    const sha256 = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1] : undefined;
    if (typeof url === 'string' && url.startsWith(ASSET_PREFIX) && sha256
      && typeof size === 'number' && size > 0 && size <= MAX_SETUP_BYTES) return { name, url, size, sha256 };
  }
  return null;
}

export async function findTweakSetup(signal: AbortSignal): Promise<TweakSetup> {
  const response = await net.fetch(LATEST_RELEASE_API, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) throw new Error(`릴리즈 확인 HTTP ${response.status}`);
  const setup = pickTweakSetup(await response.json());
  if (!setup) throw new Error('릴리즈에 확인할 수 있는 설치 파일이 없습니다.');
  return setup;
}

/** 내려받으며 크기와 SHA-256을 확인한다. 돌려준 파일은 부른 쪽이 discardTweakSetup으로 지운다. */
export async function downloadTweakSetup(
  setup: TweakSetup,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<string> {
  const directory = fs.mkdtempSync(path.join(app.getPath('temp'), 'tw-overlay-tweak-'));
  const file = path.join(directory, setup.name);
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALL_MS);
  let fd: number | null = null;
  try {
    const response = await net.fetch(setup.url, { signal: AbortSignal.any([signal, stalled.signal]) });
    if (!response.ok || !response.body) throw new Error(`설치 파일 HTTP ${response.status}`);
    fd = fs.openSync(file, 'wx');
    const hash = crypto.createHash('sha256');
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(), STALL_MS);
      received += value.byteLength;
      if (received > setup.size) throw new Error('설치 파일 크기가 릴리즈 정보와 다릅니다.');
      hash.update(value);
      fs.writeSync(fd, value);
      onProgress(Math.floor((received / setup.size) * 100));
    }
    if (received !== setup.size || hash.digest('hex') !== setup.sha256) {
      throw new Error('설치 파일이 릴리즈 정보와 다릅니다.');
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    return file;
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    discardTweakSetup(file);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function discardTweakSetup(file: string): void {
  try { fs.rmSync(path.dirname(file), { recursive: true, force: true, maxRetries: 3 }); } catch { /* 임시 폴더라 Windows가 정리한다. */ }
}

export function runTweakSetup(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['/S'], { cwd: path.dirname(file), stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`설치 프로그램 종료 코드 ${code}`));
    });
  });
}
