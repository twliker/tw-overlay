/**
 * TWeak(트윅) 전환 안내의 공통 값. 배포하는 날 바뀌는 값은 이 파일에서만 관리한다.
 * - 정하지 않은 값은 빈 문자열로 두며, 화면은 빈 값을 표시하지 않는다.
 */
/** GitHub 설치본이 여는 TWeak 다운로드 페이지. */
export const TWEAK_RELEASE_URL = 'https://github.com/twliker/tweak/releases/latest';
/** Store 등록 뒤 제품 ID를 넣으면 Store 설치본이 Store 페이지를 연다. 비어 있으면 안내 사이트를 연다. */
export const TWEAK_STORE_PRODUCT_ID: string = '';
/** 전환 안내 사이트. TW-Overlay 저장소는 비공개로 바뀌므로 계속 남는 TWeak 사이트를 쓴다. */
export const TWEAK_GUIDE_URL = 'https://twliker.github.io/tweak/';
/** TW-Overlay 다운로드·안내 페이지를 유지하는 마지막 날(YYYY-MM-DD). 다음 날 저장소를 비공개로 바꾼다. 출시일 + 3개월로 배포할 때 넣는다. 3.4.3 이후 수정판은 내지 않는다. */
export const DOWNLOAD_END_DATE: string = '';

export const TWEAK_SYNC_PAUSED_REASON =
  'TWeak이 설치되어 있어 이 앱의 Google 동기화를 멈췄습니다. 이 PC의 데이터는 계속 저장됩니다. 동기화는 TWeak에서 이어서 사용해 주세요.';

export interface TweakTransitionState {
  tweakInstalled: boolean;
  downloadEndDate: string;
}

export function tweakDownloadUrl(isStoreInstall: boolean, storeProductId = TWEAK_STORE_PRODUCT_ID): string {
  if (!isStoreInstall) return TWEAK_RELEASE_URL;
  return storeProductId
    ? `ms-windows-store://pdp/?productid=${encodeURIComponent(storeProductId)}`
    : TWEAK_GUIDE_URL;
}
