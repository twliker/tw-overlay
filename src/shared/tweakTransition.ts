/**
 * TWeak(트윅) 전환 안내의 공통 값.
 * - TW-Overlay 3.4.3은 TWeak보다 먼저 배포한다. 안내를 켜고 끄는 것과 날짜는 앱에 넣지 않고 TWEAK_MARKER_URL의 파일로 정한다.
 */
/** TWeak을 받을 수 있는지 적은 공개 파일. 파일이 없거나 읽지 못하면 출시 전으로 본다. */
export const TWEAK_MARKER_URL = 'https://raw.githubusercontent.com/twliker/tw-overlay-data/main/tweak-release.json';
/** 직접 설치하다 실패했을 때 여는 TWeak 다운로드 페이지. */
export const TWEAK_RELEASE_URL = 'https://github.com/twliker/tweak/releases/latest';
/** TWeak의 Store 페이지. */
export const TWEAK_STORE_URL = 'ms-windows-store://pdp/?productid=9NMJLL75HPLQ';

export const TWEAK_SYNC_PAUSED_REASON =
  'TWeak이 설치되어 있어 이 앱의 Google 동기화를 멈췄습니다. 이 PC의 데이터는 계속 저장됩니다. 동기화는 TWeak에서 이어서 사용해 주세요.';

export interface TweakRelease {
  /** 이 설치본의 사용자가 지금 TWeak을 받을 수 있는지 */
  available: boolean;
  /** TWeak을 Store에서 받는지. 아니면 GitHub 릴리즈의 설치 파일로 이 앱이 설치한다. */
  viaStore: boolean;
  /** TW-Overlay 설치 파일과 안내 페이지를 유지하는 마지막 날(YYYY-MM-DD). 정하지 않았으면 빈 문자열. */
  downloadEndDate: string;
}

export const TWEAK_NOT_RELEASED: TweakRelease = { available: false, viaStore: false, downloadEndDate: '' };

export type TweakInstallStep = 'idle' | 'downloading' | 'installing' | 'launching' | 'error';

export interface TweakTransitionState extends TweakRelease {
  tweakInstalled: boolean;
  step: TweakInstallStep;
  /** 내려받은 비율(0~100) */
  percent: number;
  error: string;
}

/**
 * 출시 파일 `{"version":1,"github":false,"store":true,"downloadEndDate":"2027-04-30"}`을 읽는다. 모르는 형식은 출시 전으로 본다.
 * `store`는 TWeak의 Store 페이지, `github`는 GitHub 릴리즈의 설치 파일이 열렸다는 뜻이다. GitHub 설치본은 `github`가 켜져 있으면
 * 직접 설치하고 아니면 Store로 안내한다. Store 설치본은 늘 Store만 쓴다.
 */
export function parseTweakRelease(value: unknown, isStoreInstall: boolean): TweakRelease {
  if (!value || typeof value !== 'object') return TWEAK_NOT_RELEASED;
  const marker = value as Record<string, unknown>;
  const setup = marker.github === true && !isStoreInstall;
  if (marker.version !== 1 || !(setup || marker.store === true)) return TWEAK_NOT_RELEASED;
  const date = marker.downloadEndDate;
  return { available: true, viaStore: !setup, downloadEndDate: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '' };
}
