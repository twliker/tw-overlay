import type { AppConfig, ContentsCheckerItem } from './types';

/** 사용자와 합의한 소유권 목록. 공통/기기 설정을 프로필 전체 복사로 오염시키지 않는다. */
export const PROFILE_SETTING_KEYS = [
  'userServer', 'lootKeywords', 'customAlerts', 'buffTimerEnabled', 'buffTimerBuffs',
  'buffTimerWarnSeconds', 'buffTimerAudioAlert', 'buffTimerVisualAlert', 'buffTimerCenterAlert',
  'xpAutoStart', 'xpAutoPauseEnabled', 'xpAutoPauseSeconds', 'xpEfficiencyAlertEnabled',
  'xpEfficiencyDropPercent', 'xpEfficiencyMinAmount', 'ignoreNegativeXp',
  'huntingExpDopings', 'huntingExpGrounds', 'huntingExpSelectedGroundId',
  'huntingExpKillsPerHour', 'huntingExpHappyHour', 'fieldBossNotifyEnabled',
  'fieldBossNotifyOffsets', 'fieldBossSettings', 'bossEntryCountdownBosses',
  'pinnedNoteText', 'abandonedEnabled', 'abandonedAutoHideMinutes', 'digsiteHudEnabled',
  'essenceAlertEnabled', 'specialMonsterAlertEnabled', 'golgothaAlertEnabled',
  'abandonedAlertEnabled', 'pittaHillAlertEnabled', 'questCompleteAlertEnabled',
  'abyssTreasureAlertEnabled', 'waveMonsterWarningEnabled', 'ethosAlertEnabled',
  'abyssApostleAlertEnabled', 'lokagosAlertEnabled', 'supplyHelperEnabled',
] as const satisfies readonly (keyof AppConfig)[];

/** 프로필 공통 DB 데이터. Google 전송 여부는 별도 허용 목록(닉네임 메모 제외)을 따른다. */
export const SHARED_SETTING_KEYS = [
  'tradeServer', 'tradeKeywords', 'tradeNotify', 'wordAlarmEnabled', 'wordAlarmKeywords',
  'wordAlarmHistoryEnabled', 'shoutKeywords', 'galleryKeywords', 'galleryNotify',
  'nicknameNotes', 'discordKeywords', 'discordRules',
] as const satisfies readonly (keyof AppConfig)[];

export const CHECKLIST_PROJECTION_KEYS = [
  'contentsCheckerItems', 'characterPresets', 'selectedCharacterId', 'pendingHomeworks',
  'lastContentsResetCheck', 'contentsAutoAssignSingleCandidate',
] as const satisfies readonly (keyof AppConfig)[];

export const DATABASE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  ...PROFILE_SETTING_KEYS, ...SHARED_SETTING_KEYS, ...CHECKLIST_PROJECTION_KEYS, 'activityPresets',
]);

export interface PlayProfile {
  id: string;
  name: string;
  /** 기존 환경설정 userServer와 같은 값이며 별도 서버 필드가 아니다. */
  userServer: number | null;
  createdAt: number;
  lastUsedAt: number | null;
  deletedAt: number | null;
}

export interface ProfileClockStamp {
  utcMs: number;
  source: 'internet' | 'unverified';
  uncertaintyMs: number | null;
}

export interface ProfileHomeworkProgress {
  daily:{done:number;total:number};
  weekly:{done:number;total:number};
}
export interface ProfileHomeworkSnapshot {
  generatedAt:number;
  nextResetAt:number | null;
  profiles:Record<string,ProfileHomeworkProgress>;
}

/** 미배정 원문 한 줄을 배정하면 무엇으로 남는지(프로필 창 배지): 득템·엘소·수익·지출·숙제, 남지 않거나 알 수 없으면 기타. */
export type ProfilePendingBadge='loot' | 'elso' | 'income' | 'expense' | 'homework' | 'other';

/** 숙제는 항목·초기화 주기별 한 줄이다. isIncrement면 더할 횟수, 아니면 그 주기에 반영될 누적 횟수다.
 * cycleStart는 그 주기의 시작 시각(원문 시각이나 초기화 규칙을 모르면 없음). */
export interface ProfilePendingRecordSummary {
  firstLoggedAt?:number;
  lastLoggedAt?:number;
  elso:number;
  income:number;
  expense:number;
  loot:Array<{name:string;count:number}>;
  homework:Array<{name:string;cycleStart?:number;count:number;isIncrement:boolean}>;
}

export interface ProfilePendingSessionDetails {
  count:number;
  firstOccurredAt:number;
  lastOccurredAt:number;
  categories:Array<{label:string;count:number;unit?:'건' | '묶음'}>;
  samples:Array<{occurredAt:number;text:string;badge?:ProfilePendingBadge}>;
  /** 배정하면 일지·숙제에 기록되는 내용의 합계(세션의 남은 원문 전체). 게임 로그 시각 범위를 함께 준다. */
  recordSummary?:ProfilePendingRecordSummary;
  unassignableCount?:number;
  orphanedCount?:number;
  /** 확인창에서 본 원본 집합과 무시할 집합이 같은지 메인에서 검증한다. */
  snapshotToken?:string;
}

export interface PlayProfileStatus {
  profiles: PlayProfile[];
  activeProfileId: string;
  selectionRequired: boolean;
  sessionId: string | null;
  busy: boolean;
  pendingReplay?:{processed:number;total:number};
  pendingSessions: Array<{sessionId:string;count:number;firstOccurredAt:number;lastOccurredAt:number}>;
  /** 프로필 화면의 명시적 조회에서만 계산한다. 조회 실패/복구 대기는 null, 일반 상태 알림은 생략한다. */
  homeworkProgress?:ProfileHomeworkSnapshot | null;
  /** 로컬 프로필 화면의 명시적 조회에서만 전달하는 요약. 원문 전체나 DB 상태는 보내지 않는다. */
  pendingDetails?:Record<string,ProfilePendingSessionDetails> | null;
  pendingPage?:{index:number;size:number};
}

export interface PlayProfileResult { success:boolean; error?:string; profileId?:string; status:PlayProfileStatus }

export interface PlayProfilesApi {
  getPlayProfiles(pendingPage?:number): Promise<PlayProfileStatus | null>;
  getPlayProfilePendingSession(id:string):Promise<ProfilePendingSessionDetails | null>;
  createPlayProfile(name:string,userServer:number,copySettingsFrom?:string): Promise<PlayProfileResult>;
  updatePlayProfile(id:string,name?:string,userServer?:number): Promise<PlayProfileResult>;
  selectPlayProfile(id:string): Promise<PlayProfileResult>;
  deletePlayProfile(id:string): Promise<PlayProfileResult>;
  assignPlayProfileSession(sessionId:string,profileId:string,snapshotToken:string): Promise<PlayProfileResult>;
  releaseOrphanedPlayProfileSession(sessionId:string,snapshotToken:string): Promise<PlayProfileResult>;
  ignorePlayProfileSession(sessionId:string,snapshotToken:string): Promise<PlayProfileResult>;
  reorderPlayProfiles(profileIds:readonly string[]):Promise<PlayProfileResult>;
  onPlayProfilesChanged(callback:(status:PlayProfileStatus) => void): void;
  closePlayProfiles(): void;
}

export type HomeworkState = ContentsCheckerItem['completedState'][string];

export function isProfileServer(value: unknown): value is number {
  return value === 7 || value === 16;
}

// v3.2.2 캐릭터 이름과 같은 상한으로 이전, 선택 및 동기화 파일의 이름을 보존한다.
export const MAX_PROFILE_NAME_LENGTH=100;
export function assertProfileName(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_PROFILE_NAME_LENGTH
    || /[\u0000-\u001f]/u.test(value)) throw new Error(`프로필 이름은 1~${MAX_PROFILE_NAME_LENGTH}자로 입력하세요.`);
}

export function deviceConfigOnly(config: Partial<AppConfig>): Partial<AppConfig> {
  return Object.fromEntries(Object.entries(config).filter(([key]) => !DATABASE_CONFIG_KEYS.has(key)));
}
