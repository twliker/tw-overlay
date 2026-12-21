/**
 * 기능 계약 — TWeak 설치 감지
 * - 실제 실행 파일이 있을 때만 설치로 본다. 데이터 폴더나 남은 레지스트리만으로 판단하면 TWeak을 지운 사용자의
 *   Google 동기화가 계속 멈춘다.
 * - 기본 설치 폴더와, TWeak 설치 프로그램(tools/installer/tweak.nsi)이 쓰는 HKCU 제거 정보의 InstallLocation을 확인한다.
 * - Microsoft Store로 설치한 TWeak은 패키지 등록으로 확인한다. 지운 뒤에도 남을 수 있는 패키지 데이터 폴더는 보지 않는다.
 * - 동기화 스케줄러가 자주 부르므로 결과를 잠깐 보관한다.
 * - 개발 실행과 검사는 이 PC에 설치한 TWeak의 영향을 받지 않게 TW_OVERLAY_TWEAK_EXE로 지정한 파일만 확인한다.
 * 회귀: check-tweak-transition.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { isPackageFamilyInstalled, readCurrentUserRegistryString } from './win32';

const UNINSTALL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TWeak';
const EXECUTABLE = 'TWeak.exe';
/** Store판 TWeak의 패키지 계열 이름 (TWeak tools/store/identity.json의 name + 게시자 해시. 게시자는 이 앱과 같다). */
export const TWEAK_PACKAGE_FAMILY = 'FilbertLab.TWeak_f5qg8d8cz1kn2';
const CACHE_MS = 5_000;
let cached: { at: number; installed: boolean } | null = null;

export function tweakExecutableCandidates(
  localAppData: string | undefined,
  installLocation: string | null,
): string[] {
  return [
    localAppData ? path.join(localAppData, 'Programs', 'TWeak', EXECUTABLE) : '',
    installLocation ? path.join(installLocation, EXECUTABLE) : '',
  ].filter(candidate => path.isAbsolute(candidate));
}

export type TweakLaunchTarget = { kind: 'exe'; path: string } | { kind: 'package'; uri: string };

/** 켤 TWeak. 설치되어 있지 않으면 null. Store판은 Windows 탐색기로 연다(패키지 안의 실행 파일은 직접 켤 수 없다). */
export function tweakLaunchTarget(): TweakLaunchTarget | null {
  if (!app.isPackaged) {
    const override = process.env.TW_OVERLAY_TWEAK_EXE;
    return override && fs.existsSync(override) ? { kind: 'exe', path: override } : null;
  }
  const exe = tweakExecutableCandidates(process.env.LOCALAPPDATA, readCurrentUserRegistryString(UNINSTALL_KEY, 'InstallLocation'))
    .find(candidate => fs.existsSync(candidate));
  if (exe) return { kind: 'exe', path: exe };
  return isPackageFamilyInstalled(TWEAK_PACKAGE_FAMILY)
    ? { kind: 'package', uri: `shell:AppsFolder\\${TWEAK_PACKAGE_FAMILY}!TWeak` } : null;
}

/** 방금 설치했을 때 보관한 결과를 버린다. */
export function forgetTweakDetection(): void {
  cached = null;
}

export function isTweakInstalled(now = Date.now()): boolean {
  if (!cached || now < cached.at || now - cached.at >= CACHE_MS) cached = { at: now, installed: tweakLaunchTarget() !== null };
  return cached.installed;
}
