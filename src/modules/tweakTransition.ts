/**
 * 기능 계약 — TWeak 전환 안내
 * - 이 버전은 TWeak보다 먼저 배포한다. 출시 파일(TWEAK_MARKER_URL)이 이 설치본의 출시를 알릴 때까지 안내를 열지 않는다.
 *   파일이 없거나 인터넷이 끊겼거나 형식이 다르면 출시 전으로 보고 평소처럼 동작한다. 안내를 다시 끄면 열린 창도 닫는다.
 * - 출시된 뒤에는 시작할 때마다 안내 창을 연다(windowManager.closeSplashWindow). 켜 둔 동안에는 3시간마다 확인해
 *   처음 출시를 알았을 때 한 번 열며, 게임 입력을 빼앗지 않게 포커스를 주지 않는다.
 * - 실행 중에 TWeak이 설치되면 한 번 더 열고 진행 중이던 Google 전송을 취소한다. TWeak을 지우면 동기화를 다시 시작한다.
 *   새 전송을 막는 기준은 ProfileCloudSync가 isTweakInstalled()로 직접 확인한다.
 * - 설치: 출시 파일이 정한 곳에서 받는다. Store면 TWeak의 Store 페이지를 열고, 설치가 확인되면 옮기기 버튼을 보인다.
 *   GitHub 설치 파일이면 받아서 조용히 설치하고 옮기기까지 잇는다. Store 설치본은 늘 Store만 쓴다.
 *   내려받는 중에 창을 닫으면 취소한다. 설치 중에 닫으면 설치만 끝내고 이 앱을 끄지 않는다.
 * - 옮기기: 저장하지 않은 입력을 확인하는 정상 종료를 거쳐, 데이터를 모두 저장한 다음 TWeak을 켠다. 종료를 취소하면 켜지 않는다.
 *   기록 가져오기는 TWeak이 한다. 이 앱의 데이터와 설치는 지우지 않는다.
 * - 화면은 주소나 파일을 보내지 않는다. 제거는 Windows 설정에서 사용자가 직접 한다.
 * 회귀: check-tweak-transition.ts
 */
import { spawn } from 'child_process';
import * as path from 'path';
import { app, net, shell } from 'electron';
import {
  parseTweakRelease, TWEAK_MARKER_URL, TWEAK_NOT_RELEASED, TWEAK_RELEASE_URL, TWEAK_STORE_URL,
  type TweakInstallStep, type TweakRelease, type TweakTransitionState,
} from '../shared/tweakTransition';
import { forgetTweakDetection, isTweakInstalled, tweakLaunchTarget } from './tweakDetector';
import * as installer from './tweakInstaller';
import { getProfileCloudSync } from './profileCloudSync';
import { broadcastToAllWindows } from './windowMessaging';
import { log } from './logger';

const INSTALL_CHECK_MS = 30_000;
const RELEASE_CHECK_MS = 3 * 60 * 60_000;
const RELEASE_TIMEOUT_MS = 5_000;
export const INSTALL_FAILED = 'TWeak을 설치하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하거나, 다운로드 페이지에서 직접 받아 주세요.';
export const LAUNCH_FAILED = 'TWeak을 찾지 못했습니다. 시작 메뉴에서 TWeak을 직접 켜 주세요.';

/** 안내 창을 여닫는 일. windowManager가 하며 main이 연결한다. */
export interface TweakTransitionView {
  open(active: boolean): void;
  close(): void;
  isOpen(): boolean;
}

let view: TweakTransitionView | null = null;
let timers: NodeJS.Timeout[] = [];
let installed = false;
let release: TweakRelease = TWEAK_NOT_RELEASED;
let firstCheck: Promise<void> = Promise.resolve();
let step: TweakInstallStep = 'idle';
let percent = 0;
let errorText = '';
let download: AbortController | null = null;

const isStoreInstall = () => process.windowsStore === true;
const viaStore = () => release.viaStore || isStoreInstall();
const busy = () => step === 'downloading' || step === 'installing' || step === 'launching';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function getTweakTransitionState(): TweakTransitionState {
  return { ...release, viaStore: viaStore(), tweakInstalled: isTweakInstalled(), step, percent, error: errorText };
}

function broadcast(): void {
  broadcastToAllWindows('tweak-transition-changed', getTweakTransitionState());
}

function setStep(next: TweakInstallStep, nextPercent = 0, error = ''): void {
  if (step === next && percent === nextPercent && errorText === error) return;
  step = next; percent = nextPercent; errorText = error;
  broadcast();
}

async function readRelease(): Promise<TweakRelease> {
  const response = await net.fetch(TWEAK_MARKER_URL, {
    cache: 'no-store', signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS),
  });
  if (response.status === 404) return TWEAK_NOT_RELEASED;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseTweakRelease(await response.json(), isStoreInstall());
}

/** 출시 파일을 다시 읽는다. 읽지 못하면 마지막으로 안 상태를 둔다. */
export async function refreshTweakRelease(announce: boolean): Promise<void> {
  let next: TweakRelease;
  try {
    next = await readRelease();
  } catch (error) {
    log(`[TWEAK] 출시 여부를 확인하지 못했습니다: ${message(error)}`);
    return;
  }
  if (next.available === release.available && next.viaStore === release.viaStore && next.downloadEndDate === release.downloadEndDate) return;
  const opened = next.available && !release.available;
  release = next;
  log(`[TWEAK] 전환 안내: ${next.available ? '켜짐' : '꺼짐'}`);
  broadcast();
  if (opened && announce && !isTweakInstalled()) view?.open(false);
  if (!next.available && !isTweakInstalled() && !busy()) view?.close();
}

/** 시작할 때 안내를 열지. 첫 확인이 끝나기를 기다린다(인터넷이 느리면 5초까지). */
export async function shouldOpenTweakTransition(): Promise<boolean> {
  if (!isTweakInstalled()) await firstCheck;
  return isTweakInstalled() || release.available;
}

export function checkTweakInstallation(): void {
  const next = isTweakInstalled();
  if (next === installed) return;
  installed = next;
  log(`[TWEAK] ${next ? '설치를 확인해 Google 동기화를 멈춥니다.' : '설치되어 있지 않아 Google 동기화를 다시 사용합니다.'}`);
  getProfileCloudSync()?.tweakInstallationChanged(next);
  broadcast();
  if (next) view?.open(true);
  else if (!release.available) view?.close();
}

export function startTweakTransition(nextView: TweakTransitionView): void {
  if (timers.length) return;
  view = nextView;
  installed = isTweakInstalled();
  if (installed) log('[TWEAK] 설치되어 있어 Google 동기화를 시작하지 않습니다.');
  firstCheck = refreshTweakRelease(false);
  timers = [
    setInterval(checkTweakInstallation, INSTALL_CHECK_MS),
    setInterval(() => void refreshTweakRelease(true), RELEASE_CHECK_MS),
  ];
  for (const timer of timers) timer.unref();
}

export function stopTweakTransition(): void {
  for (const timer of timers) clearInterval(timer);
  timers = [];
  cancelTweakDownload();
}

/** 안내 창을 닫으면 내려받기를 그만둔다. */
export function cancelTweakDownload(): void {
  download?.abort();
}

export async function installTweak(): Promise<void> {
  if (viaStore()) { await shell.openExternal(TWEAK_STORE_URL); return; }
  if (busy()) return;
  const controller = new AbortController();
  download = controller;
  let file = '';
  setStep('downloading');
  try {
    const setup = await installer.findTweakSetup(controller.signal);
    log(`[TWEAK] 설치 파일을 받습니다: ${setup.name}`);
    file = await installer.downloadTweakSetup(setup, value => setStep('downloading', value), controller.signal);
    controller.signal.throwIfAborted();
    download = null;
    setStep('installing', 100);
    await installer.runTweakSetup(file);
    forgetTweakDetection();
    if (!isTweakInstalled()) throw new Error('설치가 끝났지만 TWeak.exe가 없습니다.');
    log('[TWEAK] 설치했습니다.');
  } catch (error) {
    if (controller.signal.aborted) {
      log('[TWEAK] 내려받기를 취소했습니다.');
      setStep('idle');
    } else {
      log(`[TWEAK] 설치하지 못했습니다: ${message(error)}`);
      setStep('error', 0, INSTALL_FAILED);
    }
    return;
  } finally {
    if (download === controller) download = null;
    if (file) installer.discardTweakSetup(file);
  }
  const watching = view?.isOpen() === true;
  setStep('idle');
  checkTweakInstallation();
  if (watching) moveToTweak();
}

/** 이 앱을 정상 종료한 뒤 TWeak을 켠다. */
export function moveToTweak(): void {
  if (busy()) return;
  forgetTweakDetection();
  if (!tweakLaunchTarget()) { setStep('error', 0, LAUNCH_FAILED); return; }
  setStep('launching');
  app.quit();
}

/** 저장하지 않은 입력 때문에 종료를 취소했다. */
export function cancelMoveToTweak(): void {
  if (step === 'launching') setStep('idle');
}

/** 종료 마지막 단계에서 부른다. 이때는 이 앱의 데이터를 모두 저장하고 닫은 뒤다. */
export function launchTweakOnExit(): void {
  if (step !== 'launching') return;
  const target = tweakLaunchTarget();
  if (!target) { log('[TWEAK] 켤 TWeak을 찾지 못했습니다.'); return; }
  // Electron이 자식에게만 쓰는 값이 TWeak에 넘어가지 않게 한다.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_|NODE_|CHROME_)/i.test(key)));
  const child = target.kind === 'exe'
    ? spawn(target.path, ['--import'], { cwd: path.dirname(target.path), detached: true, stdio: 'ignore', env })
    : spawn('explorer.exe', [target.uri], { detached: true, stdio: 'ignore', env });
  child.on('error', error => log(`[TWEAK] TWeak을 켜지 못했습니다: ${error.message}`));
  child.unref();
  log('[TWEAK] TWeak을 켰습니다.');
}

export async function openTweakDownloadPage(): Promise<void> {
  await shell.openExternal(viaStore() ? TWEAK_STORE_URL : TWEAK_RELEASE_URL);
}

export async function openAppUninstallSettings(): Promise<void> {
  await shell.openExternal('ms-settings:appsfeatures');
}
