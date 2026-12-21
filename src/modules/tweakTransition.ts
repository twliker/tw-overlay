/**
 * 기능 계약 — TWeak 전환 안내
 * - 안내 창은 시작할 때마다 연다(windowManager.closeSplashWindow). 실행 중에 TWeak이 설치되면 한 번 더 열고,
 *   그때 진행 중이던 Google 전송을 취소한다. TWeak을 지우면 다음 확인에서 동기화를 다시 시작한다.
 * - 새 전송을 막는 기준은 ProfileCloudSync가 isTweakInstalled()로 직접 확인한다. 이 감시는 화면과 진행 중 전송만 다룬다.
 * - 다운로드·제거 버튼은 정해진 주소만 연다. 화면이 주소를 보내지 않는다. 제거는 Windows 설정에서 사용자가 직접 한다.
 * 회귀: check-tweak-transition.ts
 */
import { shell } from 'electron';
import { DOWNLOAD_END_DATE, tweakDownloadUrl, type TweakTransitionState } from '../shared/tweakTransition';
import { isTweakInstalled } from './tweakDetector';
import { getProfileCloudSync } from './profileCloudSync';
import { broadcastToAllWindows } from './windowMessaging';
import { log } from './logger';

const CHECK_INTERVAL_MS = 30_000;
let timer: NodeJS.Timeout | null = null;
let installed = false;

export function getTweakTransitionState(): TweakTransitionState {
  return { tweakInstalled: isTweakInstalled(), downloadEndDate: DOWNLOAD_END_DATE };
}

export function checkTweakInstallation(onInstalled: () => void): void {
  const next = isTweakInstalled();
  if (next === installed) return;
  installed = next;
  log(`[TWEAK] ${next ? '설치를 확인해 Google 동기화를 멈춥니다.' : '설치되어 있지 않아 Google 동기화를 다시 사용합니다.'}`);
  getProfileCloudSync()?.tweakInstallationChanged(next);
  broadcastToAllWindows('tweak-transition-changed', getTweakTransitionState());
  if (next) onInstalled();
}

export function startTweakTransition(onInstalled: () => void): void {
  if (timer) return;
  installed = isTweakInstalled();
  if (installed) log('[TWEAK] 설치되어 있어 Google 동기화를 시작하지 않습니다.');
  timer = setInterval(() => checkTweakInstallation(onInstalled), CHECK_INTERVAL_MS);
  timer.unref();
}

export function stopTweakTransition(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function openTweakDownload(): Promise<void> {
  await shell.openExternal(tweakDownloadUrl(process.windowsStore === true));
}

export async function openAppUninstallSettings(): Promise<void> {
  await shell.openExternal('ms-settings:appsfeatures');
}
