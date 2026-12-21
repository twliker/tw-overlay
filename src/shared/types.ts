/**
 * 공유 타입 정의 — 메인 프로세스와 렌더러 프로세스 양쪽에서 사용
 * constants.ts와 preload.ts 모두 여기서 import합니다.
 */

// ── ChatParser 이벤트 타입 맵 ──
// chatParser.emit() / chatParser.on() 에서 컴파일 타임 타입 검증에 사용
import type {DiaryRecordAttribution} from './diaryProfiles';

export const MAIN_CHAR_ID = 'char-main';
export const DEFAULT_CHAR_NAME = '본캐';

export interface ChatParserEventMap {
    ORIGIN_OF_DOOM_ACTIVITY: { date: string; timestamp: string; message: string; phase: 'started' | 'finished' };
    SUPPLY_RECAPTURE: SupplyInstruction & { date: string; timestamp: string; message: string };
    REWARD_CHAT: { date:string;timestamp:string;message:string;color:string };
    SEED_GAINED: { date: string; timestamp: string; amount: number; message: string };
    ABANDONED_FEE: { date: string; timestamp: string; amount: number; message: string };
    ABANDONED_ENTRY: { date: string; timestamp: string; region: string; count: number; message: string };
    MAGIC_STONE_GAIN: { date: string; timestamp: string; grade: string; count: number; message: string };
    MAGIC_STONE_LOSS: { date: string; timestamp: string; grade: string; count: number; message: string };
    ABANDONED_NU_ACQUISITION: { date: string; timestamp: string; grade?: string; message: string };
    ITEM_LOOTED: {
        date: string;
        timestamp: string;
        message: string;
        itemName: string;
        count: number;
        source: 'direct' | 'pet' | 'other';
        isOwn: boolean;
    };
    XP_CHANGED: { date: string; timestamp: string; amount: number; message: string };
    TRADE_SHOUT: { date: string; timestamp: string; sender: string; message: string; shoutKind?: ShoutKind };
    BUFF_USED: { date: string; timestamp: string; buffId: string; usedBy: string; message: string };
    PITTA_ENTRY: { date: string; timestamp: string; energy: number; grade: string; message: string };
    PITTA_CLEAR: { date: string; timestamp: string; grade: string; itemName: string; message: string };
    ETHOS_PASSWORD: { date: string; timestamp: string; password: string; message: string };
    ECLIPSE_BOSS_CLEAR: { date: string; timestamp: string; bossName: string; count: number; message: string };
    ECLIPSE_SUPPLIES_CLEAR: { date: string; timestamp: string; count: number; message: string };
    ECLIPSE_SPECIAL_FORCE_CLEAR: { date: string; timestamp: string; count: number; message: string };
    MERCURIAL_BOSS_CLEAR: { date: string; timestamp: string; bossName: string; count: number; message: string };
    CORE_MASTER_CLEAR: { date: string; timestamp: string; contentName: string; count: number; isIncrement?: boolean; message: string };
    RELIC_SANCTUARY_CLEAR: { date: string; timestamp: string; count: number; message: string };
    TESIS_CORE_CLEAR: { date: string; timestamp: string; message: string };
    POWER_ROOT_CLEAR: { date: string; timestamp: string; count: number; message: string };
    ABYSS_TREASURE_ENTRY: { date: string; timestamp: string; count: number; message: string };
    ABYSS_TREASURE_COMPLETE: { date: string; timestamp: string; message: string };
    FORTRESS_GHOST_CLEAR: { date: string; timestamp: string; count: number; message: string };
    DIGSITE_ENTRY: { date: string; timestamp: string; count?: number; message: string };
    DIGSITE_NORMAL_REWARD: { date: string; timestamp: string; message: string };
    DIGSITE_PORTAL_VISIT: { date: string; timestamp: string; portal: 1 | 2 | 3 | 4; message: string };
    DIGSITE_PORTAL_REWARD: { date: string; timestamp: string; message: string };
    DIGSITE_ALTERNATE_REWARD: { date: string; timestamp: string; message: string };
    CONTENT_SHINJO_NEST_CLEAR: { date: string; timestamp: string; count: number; message: string };
    ABYSS_DUNGEON_CLEAR: { date: string; timestamp: string; depth: string; count: number; message: string };
    ABYSS_BOSS_EX_CLEAR: { date: string; timestamp: string; count: number; message: string };
    PRAVA_DEFENSE_CLEAR: { date: string; timestamp: string; count: number; message: string };
    CATACOMB_CLEAR: { date: string; timestamp: string; count: number; message: string };
    SIOKAN_BOSS_CLEAR: { date: string; timestamp: string; count: number; message: string };
    THURSDAY_CLEAN_CLEAR: { date: string; timestamp: string; message: string };
    ETA_DAILY_BOX_GAIN: { date: string; timestamp: string; message: string };
    ETA_WILL_UPGRADE_GAIN: { date: string; timestamp: string; message: string };
    CLUB_POINT_500_GAIN: { date: string; timestamp: string; message: string };
    SPECIAL_MONSTER_SPAWN: { date: string; timestamp: string; message: string };
    GOLGOTHA_SPECIAL_MONSTER_SPAWN: { date: string; timestamp: string; message: string };
    ETERNAL_FLOOR_CLEAR: { date: string; timestamp: string; message: string };

    VESTIGE_CLEAR: { date: string; timestamp: string; message: string };
    APETHIRIA_RAID_CLEAR: { date: string; timestamp: string; count: number; message: string };
    ORLY_DEFENSE_CLEAR: { date: string; timestamp: string; message: string };
    SIOKAN_ODIN_CLEAR: { date: string; timestamp: string; count: number; message: string };
    ECLIPSE_BOSS_SUBJUGATION_CLEAR: { date: string; timestamp: string; count: number; message: string };
    MOON_QUEEN_TRAINING_CLEAR: { date: string; timestamp: string; count: number; message: string };
    CONFUSED_LAND_CLEAR: { date: string; timestamp: string; message: string };
    COLORLESS_LAND_CLEAR: { date: string; timestamp: string; message: string };
    ARCHITECT_MINE_CLEAR: { date: string; timestamp: string; message: string };
    GOLGOTHA_DEFENSE_CLEAR: { date: string; timestamp: string; message: string };
    FINAL_BATTLE_CLEAR: { date: string; timestamp: string; message: string };
    JOY_CLEAR: { date: string; timestamp: string; difficulty: '일반' | '어려움'; message: string };
    SORROW_CLEAR: { date: string; timestamp: string; difficulty: '일반' | '어려움'; message: string };
    NORMAL_CHAT: { date: string; timestamp: string; sender: string; message: string; color: string };
    ABYSS_APOSTLE_PATTERN: { date: string; timestamp: string; message: string };
    WAVE_MONSTER_WARNING: { date: string; timestamp: string; message: string };
    LOKAGOS_PATTERN: { date: string; timestamp: string; type: 'EXCLUDE' | 'TARGET'; zone: '알파' | '브라보' | '찰리' | '델타'; message: string };
}

// ── 어벤던로드 상태 타입 ──
export interface AbandonedRoadState {
    regions: Record<string, number>;
    profit: number;
    isActive: boolean;
    isEnabled: boolean;
    stoneGains: Record<string, number>;
    stoneLosses: Record<string, number>;
    totalFee: number;
    unassignedFee?: number;
    currentRegion: string;
    nuEncounters?: number;
    regionDetails: Record<string, {
        count: number;
        totalFee: number;
        stoneGains: Record<string, number>;
        stoneLosses: Record<string, number>;
        nuEncounters?: number;
    }>;
    lastNuBroadcastTime?: number;
    lastNuBroadcastText?: string;
}

export interface QuickSlotItem {
    label: string;
    icon: string;
    url: string;
    external: boolean;
    iconType?: 'icon' | 'text';
    textChar?: string;
}

export interface WatchedPost {
    title: string;
    commentCount: number;
    addedAt: number;
}

export interface WindowPosition {
    offsetX: number;
    offsetY: number;
}

/** 한 번의 발굴지 입장에서만 유지되는 게임 오버레이 현황판 상태입니다. */
export interface DigsiteBoardState {
    isActive: boolean;
    normalRewards: number;
    portalRewards: number;
    portalVisits: Record<1 | 2 | 3 | 4, boolean>;
    alternateRewards: number;
    startedAt: number | null;
    expiresAt: number | null;
}

/** 게임 창 따라가기를 끈 동안 유지하는 화면 절대 좌표입니다. */
export interface ScreenPosition {
    x: number;
    y: number;
}

export interface HudPosition {
    left: number;
    bottom?: number;
    top?: number;
}

/** 일반 설정 수신과 구분해야 하는, 저장 성공한 HUD 좌표 입력의 갱신 정보. */
export interface ConfigDataContext {
    savedHudPositionKeys?: Array<'todaySummaryHudPos' | 'forgeQuestHudPos'>;
}

export interface HuntingExpDoping {
    id: string;
    name: string;
    percent: number;
    duration: string;
    enabled: boolean;
    note: string;
}

export interface HuntingExpGround {
    id: string;
    name: string;
    baseXp: number;
}

export type WindowPositionKey =
    | 'overlay' | 'settings' | 'gallery' | 'abbreviation' | 'equipmentDic' | 'buffs'
    | 'bossSettings' | 'etaRanking' | 'trade' | 'coefficientCalculator' | 'contentsChecker'
    | 'focusedChat' | 'evolutionCalculator' | 'thesisCoreCalculator' | 'magicStoneCalculator'
    | 'customAlert' | 'diary' | 'profiles' | 'pinnedNote' | 'alarmHistory' | 'uniformColor' | 'swordEnhance' | 'qteChallenge' | 'shoutHistory'
    | 'gameOverlay' | 'buffTimer' | 'xpHud' | 'scamDetector' | 'sienaAura' | 'wordAlarm'
    | 'discordAlarm' | 'huntingPathSimulator' | 'stopwatch' | 'chatOverlay'
    | 'chatOverlaySub' | 'chatOverlaySub2' | 'huntingExpCalculator' | 'relicCalculator' | 'equipmentSimulator' | 'luminaCorridor' | 'dock';

export interface ManagedWindowSize {
    width: number;
    height: number;
}

export interface XpStats {
    total: number;
    huntingXp?: number;
    epm: number;
    movingEpm: number;
    startTime: number;
    history: number[];
    kills: number;
    essenceCount: number;
    xpSinceLastExchange: number;
    accumulatedTime: number;
    isActive: boolean;
    pauseReason?: 'manual' | 'idle' | null;
    efficiency?: XpEfficiencyState;
    lastGain?: number;
}

export interface XpEfficiencyWarning {
    at: number;
    average: number;
    current: number;
    dropPercent: number;
}

export interface XpEfficiencyState {
    status: 'disabled' | 'paused' | 'warming' | 'ready' | 'low';
    average: number;
    sampleCount: number;
    warmupSeconds: number;
    warning: XpEfficiencyWarning | null;
}

export interface BossEntryWindow {
    id: string;
    name: string;
    opensAt: number;
    closesAt: number;
}

export type ChatChannel = 'general' | 'team' | 'club' | 'shout' | 'whisper' | 'system';
export type ShoutKind = 'free' | 'paid' | 'notice';
export type ChatOverlayTab = 'Basic' | 'General' | 'Team' | 'Club' | 'Shout' | 'Whisper' | 'System';

export type SystemColorGroup = 'purple' | 'yellow' | 'red' | 'green' | 'blue' | 'gray';

export interface CustomChatTab {
    id: string;
    name: string;
    channels: ChatChannel[];
    systemColorFilters?: SystemColorGroup[];
}

export interface ChatItem {
    shoutKind?: ShoutKind;
    id: string;
    type: ChatChannel;
    timestamp: string;
    sender: string;
    message: string;
    color: string;
    level: number | null;
    characterCode: number | null;
    isSelf?: boolean;
}

export interface FocusedChatState {
    selfNickname: string;
    targets: string[];
    knownNicknames: string[];
}

export interface EquipmentDictionaryItem {
    name: string;
    category?: string;
    subCategory?: string;
    [key: string]: unknown;
}

export type ChatOverlayBuiltInTab = 'Basic' | 'General' | 'Whisper' | 'Team' | 'Club' | 'Shout' | 'System';

/**
 * 장비 사전에서 진화 계산기로 넘기는 최소 선택 정보.
 *
 * 장비 사전 원본의 `name`과 계산기가 소비하는 `itemName`은 의미가 비슷하지만 서로 다른
 * IPC 계약이다. 공용 장비 객체 검증으로 이 payload를 검사하면 정상 클릭도 폐기되므로,
 * 계산기 전용 타입과 검증 경계를 유지한다.
 */
export interface EvolutionCalculatorSelection {
    category: 'weapon' | 'equipment';
    part: '' | 'helm' | 'armor' | 'gloves' | 'boots' | 'wings' | 'amulet' | 'shield';
    itemName: string;
}

export interface IncompleteContentItem {
    charName: string;
    name: string;
    category: string;
    type: ResetRule['type'];
}

export interface ProfileIncompleteContents {
    profileId: string;
    profileName: string;
    userServer: number | null;
    items: IncompleteContentItem[];
}

export interface GameExitReminderContents {
    profiles: ProfileIncompleteContents[];
    activeProfileId?: string;
    unavailable?: boolean;
}

/** 이전 알림 발신자의 배열도 계속 표시한다. 새 발신자는 완료한 프로필까지 포함한다. */
export type IncompleteContentsPayload = GameExitReminderContents | IncompleteContentItem[];

export interface GameExitReminderApi {
    onReminderMessage(callback: (message: string) => void): void;
    onIncompleteContents(callback: (contents: IncompleteContentsPayload) => void): void;
}

export interface AbyssApostleAlert { message:string; endsAt:number }

export interface GameRect {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Win32 GWL_STYLE. 창모드/창모드 전체화면 전환의 테두리 변경을 판별할 때 사용합니다. */
    windowStyle?: number;
    gameHwnd?: string;
    isForeground?: boolean;
}

export interface GameNotRunning {
    notRunning: true;
}

export interface GameError {
    error: string;
}

export type GameQueryResult = GameRect | GameNotRunning | GameError | null | undefined;

export interface BossSetting {
    name: string;
    enabled: boolean;
    soundFile: string;
}

export interface CustomAlert {
    id: string;
    enabled: boolean;
    type: 'daily' | 'hourly';  // daily: 매일 HH:mm, hourly: 매시 ?분
    time?: string;      // 'daily' 전용: "HH:mm"
    minute?: number;    // 'hourly' 전용: 0~59
    offsets: number[];  // e.g. [10, 5, 0]
    message: string;
    soundFile: string;
    volume?: number;    // 알림 재생 볼륨 (0~100)
}

export interface ShortcutsConfig {
    /** 전체 창 일시 숨김·복원. 미지정 시 트레이에서 사용한다. */
    toggleAllWindows?: string;
    /** 창 투과(Click-through) 토글 */
    toggleClickThrough: string;
    /** 숙제 체크 리스트 창 토글 */
    toggleContentsChecker?: string;
    /** 버프 타이머 HUD 표시 토글 */
    toggleBuffHud?: string;
    /** 오늘 요약 HUD 표시 토글 */
    toggleTodaySummaryHud?: string;
    /** 어벤던로드 HUD 보이기/숨기기 토글 */
    toggleAbandonedHud?: string;
    /** Dock 바 토글 */
    toggleDock?: string;
    /** 채팅창 오버레이 토글/싱크 */
    toggleChatOverlaySync?: string;
    /** 경험치 세션 초기화 */
    resetXpSession?: string;
    /** 경험치 세션 시작/중지 토글 */
    toggleXpSession?: string;
    /** 버프 타이머 버프 전체 삭제 */
    clearAllBuffs?: string;
    /** 시간 측정 시작/종료 토글 */
    toggleTimer?: string;
}

/** 채팅 로그 버프 감지 트리거 */
export type ChatPatternType = 'SELF_USE' | 'PARTY_ITEM' | 'EFFECT_APPLIED' | 'FIXED_MSG';

export interface ChatTrigger {
    pattern: ChatPatternType;
    keyword: string;
    matchType?: 'exact' | 'contains'; // 기본값: 'exact'
}

export interface BuffEffects {
    exp?: number;          // 경험치 (%)
    expTeam?: number;      // 파티원 경험치 (%)
    rare?: number;         // 레어 드랍율 (%)
    stat?: number;         // 모든 능력치 고정값
    statRate?: number;     // 모든 능력치 비율 (%)
    damage?: number;       // 대미지 증가 (%)
    critical?: number;     // 크리티컬 확률 (%)
    speed?: number;        // 이동속도
    attribute?: number;    // 속성 (화, 수, 풍 등)
    accuracy?: number;     // 명중률 (%)
    evasion?: number;      // 회피율 (%)
    defense?: number;      // 방어력 / 피해 감소 (%)
    maxHp?: number;        // 최대 HP 고정값/비율
    maxMp?: number;        // 최대 MP 고정값/비율
    maxSp?: number;        // 최대 SP 고정값/비율
}

/** buffs.json 단일 항목 타입 */
export interface BuffDefinition {
    id: string;
    name: string;
    category: string;
    effect: string;
    duration: string;
    durationMs: number;
    group: string;
    removeOnExit?: boolean;
    removeOnDeath?: boolean;
    image: string;
    chatTriggers: ChatTrigger[];
    description: string;
    effects?: BuffEffects;
}

export interface BuffTimerState {
    buffId: string;
    name: string;
    image: string;
    durationMs: number;
    remainingMs: number;
    usedBy: string;
    phase: 'normal' | 'warn1' | 'warn2';
}


export interface ResetRule {
    type: 'daily' | 'weekly';
    dayOfWeek?: number;
    hour?: number;
}

export interface ContentsCheckerItem {
    id: string;
    name: string;
    category: string;
    isVisible: boolean;
    isCustom?: boolean;
    resetRule: ResetRule;
    maxCount?: number; // 최대 완료 필요 횟수 (생략 시 기본값: 1)
    auto?: boolean;    // 실시간 채팅 로그를 통한 자동 체크 지원 여부
    autoType?: 'semi'; // 반자동 여부 (예: 골고다 협곡 방어전 1시간 완주 감지 등)
    autoDescription?: string; // 자동/반자동 완료 조건 안내 툴팁

    /** 캐릭터별 완료 상태 (다중 캐릭터 지원) */
    completedState: {
        [characterId: string]: {
            isCompleted: boolean;
            lastCompletedAt?: number;
            progressExpiresAt?: number;
            isExcluded?: boolean; // 캐릭터별 참여 제외 여부
            currentCount?: number; // 현재 완료 횟수 (0 ~ maxCount)
        }
    };
}

export interface CharacterPreset {
    id: string;   // 고유 ID (예: 'char-1')
    name: string; // 사용자 지정 이름 (예: '본캐', '티치엘')
}

export interface PendingHomework {
    id: string;         // 숙제 ID (예: 'weekly-eclipse-boss-ethos')
    count: number;      // 감지된 횟수
    isIncrement: boolean; // 횟수 누적 방식 여부
    timestamp: number;  // 감지된 시간
    /** 같은 채팅 로그의 재처리를 막는 안정적인 이벤트 ID 목록 (레거시 데이터에는 없음) */
    sourceEventIds?: string[];
    /** 서로 다른 일일/주간 리셋 주기의 이벤트가 합쳐지지 않도록 하는 주기 키 */
    resetCycleKey?: string;
}

export interface DiscordKeywordRule {
    keyword: string;          // 감지할 키워드
    targetNormal: boolean;    // 일반 채팅 감지 여부 (#ffffff & #c8ffc8)
    targetClub: boolean;      // 클럽 채팅 감지 여부 (#94ddfa)
    targetShout: boolean;     // 외치기 감지 여부 (#c896c8)
    targetSender?: string;    // 특정 보낸 사람 필터 (비어있으면 전체 감지)
}

export interface TradeSearchState {
    version: 1;
    server: string;
    cursors: Array<{ keyword: string; postNo: number; initialized: boolean }>;
    /** 아직 뒤처진 키워드가 다시 찾을 수 있는, 이미 알린 글 번호의 정렬된 구간. */
    notifiedRanges: Array<[number, number]>;
}

export interface NicknameInfo { level: number | null; characterName: string | null; collectDate: string | null; stale: boolean; }

export interface NicknameNote { server: number; nickname: string; note: string; }
export type SupplyPadColor = '파랑' | '노랑' | '빨강' | '검정' | '흰색';
export interface SupplyInstruction { phase: 'start' | 'order' | 'end'; colors?: SupplyPadColor[]; }
export interface SupplyRunState { expiresAt: number; orderExpiresAt: number; colors: SupplyPadColor[]; }
export interface ActivityPreset {
    id: string; name: string; updatedAt: number;
    settings: Partial<AppConfig>; openWindows: WindowPositionKey[];
}
export interface NotificationPoint {
    left: number;
    top: number;
}
export type NotificationAnchor =
    | 'default'
    | 'top-left' | 'top-center' | 'top-right'
    | 'middle-left' | 'middle-center' | 'middle-right'
    | 'bottom-left' | 'bottom-center' | 'bottom-right'
    | NotificationPoint;
export type NotificationPositions = Record<'center' | 'buff' | 'hunting' | 'toast', NotificationAnchor>;

export interface AppConfig {
    /** 기기 전용 프로필 선택 상태. 프로필 본문은 app-data.db가 원본이다. */
    activePlayProfileId?: string;
    profileDeviceId?: string;
    profileSessionId?: string;
    profileSelectionRequired?: boolean;
    /** 모든 소리 전역 음소거. 기본 꺼짐. */
    masterMute?: boolean;
    /** 숙제창을 사용하지 않을 때 제목줄로 접기. 기본 꺼짐. */
    contentsAutoCollapse?: boolean;
    activityPresets?: ActivityPreset[];
    notificationPositions?: NotificationPositions;
    width: number;
    height: number;
    opacity: number;
    url: string;
    homeUrl: string;
    quickSlots: QuickSlotItem[];
    galleryLastSeen?: number;
    galleryWatched?: Record<string, WatchedPost>;
    galleryNotify?: boolean;
    overlayVisible?: boolean;
    autoLaunch?: boolean;
    autoOpenContentsChecker?: boolean;
    contentsCheckerEnabled?: boolean;
    autoUpdateEnabled?: boolean;
    hasSeenWelcomeGuide?: boolean;
    lastNoticeVersion?: string;
    galleryKeywords?: string[];
    hiddenMenuIds?: string[];
    visibleMenuIds?: string[];
    fieldBossNotifyEnabled?: boolean;
    fieldBossNotifyOffsets?: number[];
    fieldBossNotifyVolume?: number;
    fieldBossSettings?: Record<string, BossSetting>;
    bossEntryCountdownBosses?: string[];
    notifyWhenGameClosed?: boolean;
    positions?: Partial<Record<WindowPositionKey, WindowPosition>>;
    /** 창모드 전체화면에서만 사용하는 게임 기준 상대 위치. 일반 창모드 위치와 분리해 보존합니다. */
    windowedFullscreenPositions?: Partial<Record<WindowPositionKey, WindowPosition>>;
    storedPositionKeys?: WindowPositionKey[];
    fixedWindowPositions?: Partial<Record<WindowPositionKey, ScreenPosition>>;
    fixedWindowPositionsActive?: boolean;
    tradeServer?: string;
    tradeKeywords?: string[];
    tradeNotify?: boolean;
    tradeLastSeen?: number;
    /** PC별 거래 검색 확인 위치와 중복 알림 억제 상태. 클라우드에는 올리지 않는다. */
    tradeSearchState?: TradeSearchState;
    gameExitReminderEnabled?: boolean;
    gameExitReminderMessage?: string;
    contentsCheckerItems?: ContentsCheckerItem[];
    characterPresets?: CharacterPreset[];
    selectedCharacterId?: string;
    pendingHomeworks?: PendingHomework[];
    contentsAutoAssignSingleCandidate?: boolean;
    lastContentsResetCheck?: number;
    shortcuts?: ShortcutsConfig;
    customAlerts?: CustomAlert[];
    customSounds?: { name: string; file: string }[];

    // --- Chat Log Settings ---
    chatLogPath?: string;
    chatLogAutoDeleteDays?: number;
    diaryKeepDays?: number;
    /** 익명화된 앱 사용 통계를 Google Analytics로 전송할지 여부 (PC별 로컬 설정). */
    analyticsEnabled?: boolean;
    lootKeywords?: string[];
    lootKeywordsMigratedV2?: boolean;
    quickSlotsMigratedV2?: boolean;
    /** 3.1.0 HUD 편집 중 숨김 좌표 오염 복구를 한 번만 적용하는 로컬 센티널. */
    hudHiddenPositionRepairV1?: boolean;
    shoutKeywords?: string[];
    ethosAlertEnabled?: boolean;
    abyssApostleAlertEnabled?: boolean;
    wordAlarmEnabled?: boolean;
    wordAlarmKeywords?: string[];
    wordAlarmSound?: string;
    wordAlarmVolume?: number;
    wordAlarmHistoryEnabled?: boolean;
    showXpWidget?: boolean;
    xpAutoStart?: boolean;
    xpAutoPauseEnabled?: boolean;
    xpAutoPauseSeconds?: number;
    xpEfficiencyAlertEnabled?: boolean;
    xpEfficiencyDropPercent?: number;
    xpEfficiencyMinAmount?: number;
    xpEfficiencyAlertSound?: string;
    xpEfficiencyAlertVolume?: number;
    ignoreNegativeXp?: boolean;
    xpWidgetPos?: HudPosition;
    showTodaySummaryHud?: boolean;
    todaySummaryCollapsed?: boolean;
    todaySummaryHudPos?: HudPosition;
    todaySummaryOpacity?: number;
    huntingExpDopings?: HuntingExpDoping[];
    huntingExpGrounds?: HuntingExpGround[];
    huntingExpSelectedGroundId?: string;
    huntingExpKillsPerHour?: number;
    huntingExpHappyHour?: boolean;
    waveMonsterWarningEnabled?: boolean;
    waveMonsterWarningSound?: string;
    waveMonsterWarningVolume?: number;
    ethosAlertSound?: string;
    ethosAlertVolume?: number;
    ethosAlertColor?: 'magenta' | 'yellow' | 'cyan' | 'red';
    ethosAlertSize?: number;
    ethosAlertRadius?: number;
    ethosAlertShowText?: boolean;
    abyssApostleStartSound?: string;
    abyssApostleEndSound?: string;
    abyssApostleVolume?: number;
    lokagosAlertEnabled?: boolean;
    lokagosAlertSound?: string;
    lokagosAlertVolume?: number;

    // --- Buff Timer Settings ---
    buffTimerEnabled?: boolean;
    showBuffHud?: boolean;
    showHudShortcuts?: boolean;
    buffTimerWarnSeconds?: number[];
    buffTimerAudioAlert?: boolean;
    buffTimerVisualAlert?: boolean;
    buffTimerVolume?: number;
    buffTimerSound?: string;
    buffTimerBuffs?: { [buffId: string]: boolean }; // buffId → 감지 활성화 여부
    buffTimerCenterAlert?: boolean;
    buffTimerHudPos?: HudPosition;

    // --- Essence Alert Settings ---
    essenceAlertEnabled?: boolean;
    essenceAlertSound?: string;
    essenceAlertVolume?: number;

    // --- Overlay Alerts Settings ---
    specialMonsterAlertEnabled?: boolean;
    specialMonsterAlertSound?: string;
    specialMonsterAlertVolume?: number;
    golgothaAlertEnabled?: boolean;
    golgothaAlertSound?: string;
    golgothaAlertVolume?: number;
    abandonedAlertEnabled?: boolean;
    abandonedAlertSound?: string;
    abandonedAlertVolume?: number;
    pittaHillAlertEnabled?: boolean;
    questCompleteAlertEnabled?: boolean;
    questCompleteAlertSound?: string;
    questCompleteAlertVolume?: number;
    abyssTreasureAlertEnabled?: boolean;
    abyssTreasureAlertSound?: string;
    abyssTreasureAlertVolume?: number;

    // --- Abandoned Road Settings ---
    abandonedAutoHideMinutes?: number;
    abandonedEnabled?: boolean;
    abandonedWidgetPos?: HudPosition;
    digsiteHudEnabled?: boolean;
    digsiteWidgetPos?: HudPosition;

    // --- Scam Detector Settings ---
    scamDetectorEnabled?: boolean;
    msgerLogPath?: string;
    scamAlertSound?: string;
    scamGpuVariant?: LlamaServerVariant;
    scamLlmDisabled?: boolean;

    // --- Discord Webhook Settings ---
    discordWebhookUrl?: string;
    discordAlertEnabled?: boolean;
    discordKeywords?: string[];
    discordRules?: DiscordKeywordRule[];

    // --- Sound Settings ---
    volumeContentsChecker?: number;
    volumeCalculators?: number;
    sidebarPosition?: 'left' | 'right' | 'dock' | 'dock-top';

    // --- Chat Overlay Settings ---
    chatOverlayEnabled?: boolean;
    chatOverlaySubEnabled?: boolean; // 신규 추가
    chatOverlaySub2Enabled?: boolean;
    chatOverlayOpacity?: number;
    chatOverlaySubOpacity?: number;
    chatOverlaySub2Opacity?: number;
    chatOverlayFontSize?: number;
    chatOverlayShowFreeShout?: boolean;
    chatOverlayShowPaidShout?: boolean;
    chatOverlayShowNoticeShout?: boolean;
    chatNicknameNotesCompact?: boolean;
    chatCompactDisplay?: boolean;
    chatEtaColorsEnabled?: boolean;
    chatEtaColors?: string[];
    nicknameNotes?: NicknameNote[];
    pinnedNoteEnabled?: boolean;
    pinnedNoteText?: string;
    pinnedNoteFontSize?: number;
    pinnedNoteColor?: string;
    pinnedNoteBackground?: boolean;
    windowSnapEnabled?: boolean;
    pinnedNotePos?: HudPosition;
    supplyHelperEnabled?: boolean;
    /** 이전 설정/프리셋 호환용. 발판 기믹 알림은 지도 옵션과 HUD 좌표를 사용하지 않는다. */
    supplyMapEnabled?: boolean;
    supplyMapLarge?: boolean;
    supplyHudPos?: HudPosition;
    chatOverlayFontFamily?: string;
    chatOverlaySubFontSize?: number;
    chatOverlaySubFontFamily?: string;
    chatOverlaySub2FontSize?: number;
    chatOverlaySub2FontFamily?: string;
    chatOverlayClickThrough?: boolean;
    chatOverlayVisibleTabs?: ChatOverlayBuiltInTab[];
    chatOverlayKeywords?: string[];
    userServer?: number; // 16: 네냐플, 7: 하이아칸
    etaDataUrl?: string;
    chatOverlayWidth?: number;
    chatOverlayHeight?: number;
    focusedChatWidth?: number;
    focusedChatHeight?: number;
    etaRankingWidth?: number;
    etaRankingHeight?: number;
    contentsCheckerWidth?: number;
    contentsCheckerHeight?: number;
    managedWindowSizes?: Partial<Record<WindowPositionKey, ManagedWindowSize>>;
    followGameWindow?: boolean;
    chatOverlaySelectedChannels?: string[];
    chatOverlaySubWidth?: number;
    chatOverlaySubHeight?: number;
    chatOverlayTab?: string;
    chatOverlaySubTab?: string;
    chatOverlaySub2Width?: number;
    chatOverlaySub2Height?: number;
    chatOverlaySub2Tab?: string;
    chatOverlayShowNpcChat?: boolean;
    chatOverlayBlacklistFilters?: string[];
    chatOverlayShowXpGain?: boolean;
    chatOverlayShowElsoGain?: boolean;
    chatOverlayHighlightScamNicknames?: boolean;
    chatOverlayColorGeneral?: string;
    chatOverlayColorWhisper?: string;
    chatOverlayColorTeam?: string;
    chatOverlayColorClub?: string;
    chatOverlayColorShout?: string;
    chatOverlayNicknameColorMode?: 'same' | 'custom';
    chatOverlayNicknameColorGeneral?: string;
    chatOverlayNicknameColorWhisper?: string;
    chatOverlayNicknameColorTeam?: string;
    chatOverlayNicknameColorClub?: string;
    chatOverlayNicknameColorShout?: string;
    focusedChatSelfNickname?: string;
    forgeQuestHudPos?: HudPosition;
    questHudPos?: HudPosition;
    showSidebarToastOnOverlay?: boolean;
    setupCompleted?: boolean;
    chatOverlayCustomTabs?: CustomChatTab[];

    // --- Google Drive Sync Settings ---
    googleSyncEnabled?: boolean;
    googleSyncAutoSync?: boolean;
    googleSyncLastTime?: number;
    googleSyncUserEmail?: string;
}

export interface GoogleUserProfile {
    email: string;
    name?: string;
    picture?: string;
}

export interface GoogleAuthTokens {
    access_token: string;
    refresh_token?: string;
    expiry_date?: number;
    token_type?: string;
    scope?: string;
}

export interface GoogleDriveFileMeta {
    id: string;
    name: string;
    modifiedTime?: string;
    size?: string;
}

export type GoogleSyncProfileState = 'fresh' | 'established' | 'needs-confirmation';
export type GoogleSyncDataKind = 'settings' | 'checklist';

export interface GoogleSyncFileRestoreResult {
    kind: GoogleSyncDataKind;
    selected: boolean;
    status: 'available' | 'restored' | 'unchanged' | 'missing' | 'invalid' | 'incompatible' | 'generation-mismatch' | 'skipped';
    fileName?: string;
    revision?: string;
    lastSyncedAt?: number;
    error?: string;
}

export interface GoogleSyncChangeSummary {
    kind: GoogleSyncDataKind;
    addedKeys: string[];
    changedKeys: string[];
    preservedLocalKeys: string[];
    unchangedCount: number;
}

export interface GoogleSyncFileStatus {
    kind: GoogleSyncDataKind;
    localChecksum: string;
    cloudRevision?: string;
    pendingChanges: number;
    retryCount: number;
    lastError?: string;
}

export interface GoogleSyncStatus {
    profileSync?:import('./profileSync').ProfileSyncDetails;
    pausedReason?: string;
    isLinked: boolean;
    /** 사용자가 연결 해제한 것이 아니라 저장된 인증이 만료되어 다시 로그인이 필요한 상태 */
    reauthRequired?: boolean;
    email?: string;
    lastSyncedAt?: number;
    isSyncing?: boolean;
    syncActivity?: 'upload' | 'download' | 'checking' | 'preview' | 'rollback';
    autoSync?: boolean;
    fileName?: string;
    cloudModifiedTime?: string;
    fileCount?: number;
    files?: GoogleDriveFileMeta[];
    profileState?: GoogleSyncProfileState;
    restoreResults?: GoogleSyncFileRestoreResult[];
    restorePartial?: boolean;
    localBackupAvailable?: boolean;
    localBackupCreatedAt?: number;
    fileStatuses?: GoogleSyncFileStatus[];
    pullRetryCount?: number;
    error?: string;
}

export interface GoogleSyncPayload {
    schemaVersion: number;
    appVersion: string;
    lastSyncedAt: number;
    updatedBy: string;
    kind?: 'settings' | 'checklist';
    revision?: string;
    generationId?: string;
    checksum?: string;
    operations?: GoogleChecklistSyncOperation[];
    operationsChecksum?: string;
    data: Partial<AppConfig>;
}

export interface GoogleChecklistSyncOperation {
    id: string;
    deviceId: string;
    createdAt: number;
    keys: string[];
    mutations: GoogleChecklistSyncMutation[];
    /** ID별 값 변경과 독립적인 사용자 정렬 변경. 기존 operation은 이 필드 없이 재생된다. */
    orders?: Partial<Record<'contentsCheckerItems' | 'characterPresets', { before: string[]; after: string[] }>>;
}

export interface GoogleChecklistSyncMutation {
    path: string[];
    beforeExists: boolean;
    afterExists: boolean;
    before?: unknown;
    after?: unknown;
}

export interface GoogleSyncMetaPayload {
    schemaVersion: number;
    generationId: string;
    updatedAt: number;
    files: {
        settings?: { id: string; name: string };
        checklist?: { id: string; name: string };
    };
}

export interface GoogleSyncResult {
    success: boolean;
    message?: string;
    lastSyncedAt?: number;
    fileName?: string;
    cloudModifiedTime?: string;
    fileCount?: number;
    files?: GoogleDriveFileMeta[];
    profileState?: GoogleSyncProfileState;
    restoreResults?: GoogleSyncFileRestoreResult[];
    changeSummaries?: GoogleSyncChangeSummary[];
    partial?: boolean;
    error?: string;
}

export interface SyncProgressInfo {
    phase?: 'preparing' | 'analyzing' | 'catching-up' | 'finalizing';
    currentFile: string;
    currentFileIndex: number;
    totalFiles: number;
    percent: number;
    date: string;
    processedLines: number;
    lootsAdded: number;
    shoutsAdded: number;
    homeworkUpdated: number;
    seedsAdded: number;
    elsoPointsAdded: number;
    failedFiles?: Array<{ fileName: string; date: string; error: string }>;
}

export interface SyncResultReport {
    profileId?:string;
    profileName?:string;
    pendingReplayWarning?:string;
    success: boolean;
    startDate: string;
    endDate: string;
    totalFiles: number;
    totalLines: number;
    // 신규 반영 결과 (DB에 새로 추가/갱신된 수량)
    lootsAdded: number;
    homeworkUpdated: number;
    /** 과거 로그에서 리셋 주기별 완료로 확정해 모험일지에 반영한 숙제 수. */
    homeworkLogsDetected?: number;
    shoutsAdded: number;
    seedsAdded: number;
    elsoPointsAdded: number;
    essencesAdded: number;
    // 로그 총 검출 결과 (로그 파일에서 감지된 총 수량)
    lootsDetected: number;
    homeworkDetected: number;
    shoutsDetected: number;
    seedsDetected: number;
    elsoPointsDetected: number;
    essencesDetected: number;
    /** 오늘 파일 snapshot이 분석 중 바뀌지 않아 자동 기록을 정확히 재구성했는지 여부. */
    todayRebuilt?: boolean;
    /** 분석 중 오늘 파일이 추가 기록되어 안전을 위해 기존 row를 보존하고 병합했는지 여부. */
    todayRebuildDeferred?: boolean;
    /** 오늘 snapshot 이후에 추가된 로그까지 실시간 처리 경로로 따라잡았는지 여부. */
    todayCatchUpProcessed?: boolean;
    /** 오늘 snapshot 이후 catch-up한 원본 로그 byte 수. */
    todayCatchUpBytes?: number;
    /** 사용자가 이미 완료된 파일까지 전체 재분석하도록 요청했는지 여부. */
    reanalyzedCompletedLogs?: boolean;
    /** 파일 전체 분석 후 기존 자동 기록을 안전하게 교체한 날짜 수. */
    automaticRecordsRebuiltDates?: number;
    activityRecordsHeld?: number;
    /** 분석 중 변경되거나 최종 확인에 실패해 기존 자동 기록을 보존한 파일 목록. */
    automaticRecordRebuildDeferredFiles?: string[];
    partial?: boolean;
    failedFiles?: Array<{ fileName: string; date: string; error: string }>;
    error?: string;
}

export interface GalleryPost {
    no: number;
    title: string;
    writer: string;
    replyCount: number;
    time: string;
}

export interface GalleryActivity {
    type: string;
    count: number;
    postNo?: string;
}

export interface UpdateStatusInfo {
    state: 'checking' | 'available' | 'latest' | 'downloading' | 'ready' | 'error' | 'dev-mode' | 'mandatory';
    /** 업데이트 공급자. 생략 시 기존 GitHub 설치본으로 간주한다. */
    source?: 'github' | 'store';
    isMandatory?: boolean;
    /** 자동 설치가 중단되어 사용자의 재시도 또는 Store 열기 동작이 필요한 상태. */
    actionRequired?: boolean;
    version?: string;
    percent?: number;
    message?: string;
    releaseNotes?: string;
}

export interface EtaRankingEntry {
    rank: number;
    character: string;
    nickname: string;
    level: number;
    point: number;
}

export interface EtaRankingResult {
    lastUpdate: string;
    entries: EtaRankingEntry[];
}

export interface EtaRankingParams {
    sc?: number;
    cc?: number;
    page?: number;
    search?: string;
}

export interface TradePost {
    no: number;
    title: string;
    writer: string;
    date: string;
    url: string;
}

export interface TradeActivity {
    type: string;
    count: number;
}

// --- Scam Detector Types ---

export interface MessengerMessage {
  timestamp: string;
  sender: string;
  content: string;
  isSystem: boolean;
  etaLevel?: number | null;
  isSelf?: boolean;
}

export interface ScamAnalysisResult {
  verdict: 'SCAM' | 'SUSPICIOUS' | 'SAFE' | 'UNKNOWN';
  detectedScamTypes: string;
  analysisReason: string;
  actionGuidance: string;
  rawResponse: string;
  filePath: string;
  analyzedAt: number;
}

export interface ModelStatus {
  downloaded: boolean;
  downloading: boolean;
  progress: number;
  modelPath: string;
  serverBinaryReady: boolean;
  serverBinaryPresent?: boolean;
}

export interface ServerStatus {
  running: boolean;
  ready: boolean;
  pid: number | null;
  activeSessions: number;
}

export interface SessionState {
  filePath: string;
  fileName: string;
  messageCount: number;
  newSinceLastAnalysis: number;
  analyzing: boolean;
  debounceActive: boolean;
  lastVerdict: 'SCAM' | 'SUSPICIOUS' | 'SAFE' | 'UNKNOWN';
  lastMessageTime: number;
  lastAnalysisAt: number;
  messages?: MessengerMessage[];
}

export type LlamaServerVariant = 'cuda-13.1' | 'cuda-12.4' | 'vulkan' | 'cpu';

export interface GpuDetectionResult {
  gpuType: 'nvidia' | 'amd' | 'intel' | 'none';
  gpuName: string;
  cudaVersion?: string;     // e.g. "12.4", "13.1"
  binaryVariant: LlamaServerVariant;
  binaryUrl: string;
  cudartUrl?: string;       // CUDA 빌드 전용 — 런타임 DLL zip
}

// --- Diary (Adventure Log) System Types ---

export interface DiaryEntry {
    date: string;         // YYYY-MM-DD
    total_score: number;
    monster_id: string;
    daily_done: number;
    daily_total: number;
    weekly_done: number;
    weekly_total: number;
}

export interface HomeworkLog extends DiaryRecordAttribution {
    id?: number;
    date: string;         // YYYY-MM-DD
    content_id: string;
    content_name: string;
    category: string;
    type: 'daily' | 'weekly';
    completed_at: number; // Timestamp
    source?: 'checklist' | 'chat-log-sync';
}

export interface ActivityLog extends DiaryRecordAttribution {
  /** diary_visible_activity_logs: 복원과 겹칠 수 있는 구버전 일합계(1). 모든 합계·목록에서 제외하고 '확인 필요'로만 표시한다. */
  legacy_review?:number;
  /** legacy_review 중 금화 주머니(calc) 행. */
  legacy_gold_review?:number;
    id?: number;
    date: string;         // YYYY-MM-DD
    type: 'boss' | 'calc' | 'memo' | 'loot' | 'homework' | 'elso';
    content: string;
    time: string;         // HH:mm:ss
    amount: number;
    source?: 'manual' | 'automatic' | 'legacy-unknown';
}

export interface DiaryData {
    diary: DiaryEntry | null;
    homeworkLogs: HomeworkLog[];
    activityLogs: ActivityLog[];
}

export interface TodaySummaryLootItem {
    name: string;
    count: number;
}

export interface TodaySummaryHomeworkItem {
    name: string;
    category: string;
    type: ResetRule['type'];
    currentCount: number;
    maxCount: number;
}

export interface TodaySummaryDetectedHomework {
    name: string;
    currentCount: number;
    maxCount: number;
}

export interface TodaySummary {
    date: string;
    totalSeed: number;
    totalElso: number;
    totalEssence: number;
    bossKills: number;
    totalLootCount: number;
    lootItems: TodaySummaryLootItem[];
    detectedHomework: TodaySummaryDetectedHomework | null;
    homework: {
        characterName: string;
        completedCount: number;
        totalCount: number;
        remainingCount: number;
        remainingItems: TodaySummaryHomeworkItem[];
    };
}

export const ALARM_LOG_TYPES = ['boss', 'custom', 'word', 'wave', 'buff', 'etc'] as const;
export type AlarmLogType = typeof ALARM_LOG_TYPES[number];
export interface AlarmLog extends DiaryRecordAttribution {
    id?: number;
    timestamp: number;
    scheduledAt: number;
    recordedAt: number;
    deliveryStatus: 'fired' | 'missed-sleep';
    dedupeKey?: string | null;
    type: AlarmLogType;
    title: string;
    message: string;
}
export interface StopwatchState {
    revision: number;
    running: boolean;
    startedAt: number | null;
    stoppedAt: number | null;
    duration: number;
    profileMode?: boolean;
    profileId?: string | null;
    profileName?: string;
    selectionRequired?: boolean;
    busy?: boolean;
    profiles?: import('./playProfiles').PlayProfile[];
}

export interface TimerRecord extends DiaryRecordAttribution {
    id?: number;
    date: string;          // YYYY-MM-DD HH:mm:ss
    duration: number;      // 소요 시간 (밀리초)
    title: string;
    series: string;
    core_master: string;
    coefficient: number;
    char_main: number;
    char_sub: number;
    base_main: number;
    enchant_main: number;
    base_sub: number;
    enchant_sub: number;
    accuracy: number;
    raw_profile_data: string; // 계수 계산기 설정의 스냅샷 JSON 텍스트
}

export type StopwatchRecordMutation = {kind:'title';id:number;title:string}
    | {kind:'recalculate';id:number;series:string | null;core:string | null} | {kind:'delete';id:number};
export interface StopwatchRecordResult {success:boolean;error?:string}

export interface UpdateNoticeSection {
    badge?: string;
    badgeColor?: 'purple' | 'orange' | 'blue' | 'green' | 'teal' | 'red' | 'amber';
    title: string;
    description: string;
    items?: string[];
    image?: string;
    imageCaption?: string;
}

export interface UpdateNoticeData {
    version: string;
    title: string;
    date?: string;
    summary: string;
    sections: UpdateNoticeSection[];
    images?: string[];
}

export interface RunningGamePathResult {
    found: boolean;
    installPath?: string;
    chatLogPath?: string;
    message: string;
}

export interface ChatLogValidationResult {
    valid: boolean;
    exists: boolean;
    isDirectory: boolean;
    fileCount: number;
    latestFile?: string;
    suggestedPath?: string;
    message: string;
}

// ── 루미나의 회랑 관련 타입 ──
export type LuminaDifficulty = 'normal' | 'hard' | 'hell';

export type LuminaMissionId =
    | 'ancient_weapon'
    | 'overload'
    | 'debuff'
    | 'boss_mutation'
    | 'attr_counter'
    | 'attr_zone'
    | 'attr_tile'
    | 'two_faced'
    | 'role_division'
    | 'wheel_of_fortune'
    | 'escape_room'
    | 'scale_of_sin';

export type DifficultyType = LuminaDifficulty;
export type LuminaSearchMode = 'highScore' | 'maxNodes' | 'fastClear' | 'highest_score' | 'max_nodes' | 'shortest';
export type RouteMode = 'highScore' | 'maxNodes' | 'fastClear';
export type PartySize = 1 | 2 | 3 | 4;
export type MissionTag = '추천' | '보통' | '비추천';
export type MissionCategory = 'BOSS' | 'TILE' | 'CORE' | 'ESCAPE' | 'OVERLOAD' | 'SURVIVAL';

export interface MissionMetadata {
    id: string;
    nameKo: string;
    category: MissionCategory;
    defaultTimeBonus: number;     // 1x base time bonus (+1 per 15s remaining)
    fastTimeBonus: number;        // When user clears boss in <= 14s (4:45+ remaining)
    expectedClearSec: number;     // Used for '최단 쾌속' (Fastest Clear) mode & tie-breaking
    tag: MissionTag;              // UI badge: 추천 | 보통 | 비추천
    iconFileName?: string;
    guideTip?: string;
    hellScores?: number[];
}

export interface EvalOptions {
    difficulty: DifficultyType;
    partySize: PartySize;
    isUltraFastBossClear?: boolean; // Optional toggle: <=14s boss clear (+19 instead of +18)
    avoidNotRecommended?: boolean;  // Optional toggle: avoid '비추천' missions if possible
}

export interface StepEvaluation {
    nodeScore: number;
    estimatedSec: number;
    hasConsecutivePenalty: boolean;
    penaltyAmount: number;
}

export interface LuminaMissionMeta extends MissionMetadata {
    tier: 1 | 2 | 3;
    recommendation: MissionTag;
}

export interface LuminaNodeCoordinate {
    row: number; // 0..9 (1단계~10단계)
    col: number; // 0..4 (1열~5열)
}

export interface LuminaNodeData extends LuminaNodeCoordinate {
    missionId?: string;
    baseScore: number;
}

export interface LuminaGridConnections {
    horizontal: boolean[][];       // [row 0..9][col 0..3]: (r, c) <-> (r, c+1)
    vertical?: boolean[][];        // [row 0..8][col 0..4]: (r, c) -> (r+1, c)
    diagDownLeft: boolean[][];     // [row 0..8][col 1..4]: (r, c) -> (r+1, c-1)
    diagDownRight: boolean[][];    // [row 0..8][col 0..3]: (r, c) -> (r+1, c+1)
}

export interface LuminaRewardCut {
    rankPercent: string;
    minScore: number;
    sealCount: number;
}

export interface LuminaPathResult {
    path: LuminaNodeCoordinate[];
    totalScore: number;            // finalScore (다캐릭 가산점 반영)
    rawTotalScore?: number;        // 원본 점수
    finalScore?: number;
    nodeCount: number;
    totalTimeSec?: number;
    notRecommendedCount?: number;
    stepDetails?: StepEvaluation[];
    achievedReward?: LuminaRewardCut;
    nextReward?: {
        target: LuminaRewardCut;
        neededScore: number;
    };
}

export interface SetupWizardInput {
    profileId?: string;
    chatLogPath?: string;
    userServer?: number;
    userServerEdited?: boolean;
    lootKeywords?: string[];
    chatLogAutoDeleteDays?: number;
    diaryKeepDays?: number;
}

export type SetupWizardResult = { success: true } | { success: false; error: string };
