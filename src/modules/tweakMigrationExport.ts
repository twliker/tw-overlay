/**
 * 기능 계약 — TWeak 가져오기용 화면 저장 값 내보내기
 * - TWeak은 Chromium 저장소를 직접 읽지 않는다. 앱 소유 localStorage 키를 userData/migration에 JSON으로 남긴다.
 *   renderer-storage.json: captureRendererStorage() 결과 그대로(schemaVersion 1, values).
 *   manifest.json: {version:1, exportedAt, appVersion, files}. 값 파일을 바꾼 뒤에만 쓴다.
 * - 메인 화면을 시작한 뒤 한 번, 정상 종료할 때 한 번 내보낸다. 종료 때 다시 써야 마지막 실행에서 바꾼 값도 옮겨진다.
 * - 임시 파일에 쓴 뒤 교체하므로 중단되거나 실패해도 이전 내보내기가 남는다. 실패는 기록만 하고 앱은 계속한다.
 * - 원본 저장소는 읽기만 한다. 인증 정보·외부 페이지 저장소는 포함하지 않는다.
 * - 형식을 바꾸면 TWeak의 tw-import renderer.rs도 함께 바꾼다. 회귀: check-tweak-transition.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { RENDERER_STORAGE_FILE } from '../shared/rendererStorage';
import { captureRendererStorage } from './rendererStorageBackup';
import { renameSyncWithRetry } from './atomicRename';
import { log } from './logger';

export const MIGRATION_DIRECTORY = 'migration';
export const MIGRATION_MANIFEST_FILE = 'manifest.json';

let tail: Promise<unknown> = Promise.resolve();

function writeAtomic(filePath: string, value: unknown): void {
  const temporary = `${filePath}.tmp`;
  const fd = fs.openSync(temporary, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  renameSyncWithRetry(() => fs.renameSync(temporary, filePath));
}

async function exportNow(): Promise<boolean> {
  try {
    const snapshot = await captureRendererStorage();
    const directory = path.join(app.getPath('userData'), MIGRATION_DIRECTORY);
    fs.mkdirSync(directory, { recursive: true });
    writeAtomic(path.join(directory, RENDERER_STORAGE_FILE), snapshot);
    writeAtomic(path.join(directory, MIGRATION_MANIFEST_FILE), {
      version: 1, exportedAt: Date.now(), appVersion: app.getVersion(), files: [RENDERER_STORAGE_FILE],
    });
    log(`[TWEAK] 화면 저장 값 ${Object.keys(snapshot.values).length}개를 TWeak 가져오기용으로 내보냈습니다.`);
    return true;
  } catch (error) {
    log(`[TWEAK] 화면 저장 값을 내보내지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** 시작·종료 내보내기가 겹치면 순서대로 실행해 나중 값이 남게 한다. */
export function exportRendererStorageForTweak(): Promise<boolean> {
  const next = tail.then(exportNow);
  tail = next;
  return next;
}
