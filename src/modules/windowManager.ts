import { cancelGameOverlayEdit } from './gameOverlayEditSession';
/**
 * 기능 계약 — Electron 창 생명주기·배치·오버레이 상태
 *
 * - 모든 기능 창은 이 모듈과 `managedWindowRegistry`를 통해 하나의 창 참조, 크기 정책, 저장 위치를
 *   공유합니다. 같은 기능 창을 중복 생성하거나 renderer에서 별도 BrowserWindow 상태를 만들지 않습니다.
 * - 게임 기준 배치는 `tracker`가 제공한 물리 좌표를 사용하고 DPI 변환은 한 번만 적용합니다. 사용자가
 *   직접 드래그한 위치와 프로그램이 재배치한 위치를 구분해 자동 이동을 사용자 설정으로 저장하지 않습니다.
 * - 사용자가 옮긴 보조 창은 일반 창모드와 창모드 전체화면의 상대 오프셋을 분리하고, Electron 화면
 *   기준 절대 좌표도 함께 저장합니다. 게임 창의 테두리·해상도가 바뀌는 짧은 전환 구간에는 보조 창과
 *   화면 이탈 복구를 동결하여 중간 좌표가 사용자 설정을 덮지 않게 합니다. 게임 HUD·사이드바·독은
 *   전환 중에도 항상 게임에 붙습니다.
 * - 게임/TW-Overlay가 전경일 때만 게임 바로 위에 오버레이를 샌드위치 배치하고, 다른 앱이 전경이면
 *   그 앱을 가리지 않아야 합니다. 이 계약은 관리자 권한의 게임과 같은 무결성 수준에서 Win32 z-order를
 *   제어하는 전제이므로 `package.json`의 `requireAdministrator`를 유지합니다.
 * - 창 닫힘과 기능 비활성화는 다릅니다. 게임 상태 변화로 일시적으로 닫힌 창이 사용자 가시성 설정을
 *   false로 덮어쓰지 않도록, 영구 설정 변경은 명시적인 toggle/apply 경로에서만 수행합니다.
 * - 설정 적용은 기존 창과 새 창 모두 같은 config를 받게 해야 하며, 소리·토스트는 여러 창에 표시해도
 *   실제 오디오는 한 번만 재생해야 합니다.
 */
import { BrowserWindow, WebContentsView, dialog, screen } from 'electron';
import {PROFILE_WINDOW_TIMEOUT_MS,runProfileWindowScript} from './profileSettingsTransition';
import {hasRendererFailure,needsRendererReplacement,setWindowMouseMode} from './rendererHealthGuard';
import {exitDialogText,MANDATORY_UPDATE_RESTART_BUTTON,MANDATORY_UPDATE_RESTART_MESSAGE,mandatoryUpdateSaveDetail,type ExitPurpose} from './exitConfirmationText';
import type { WebContents } from 'electron';
import * as path from 'path';
import { MIN_W, MIN_H, IS_DEV, SHOULD_AUTO_OPEN_DEVTOOLS, WindowPosition, SIDEBAR_HEIGHT, SIDEBAR_WIDTH, OVERLAY_TOOLBAR_HEIGHT, GameRect, POSITION_THRESHOLD, AppConfig, appState, FOCUS_RESTORE_DELAY_MS } from './constants';
import * as config from './config';
import * as bossNotifier from './bossNotifier';
import * as gallery from './galleryMonitor';
import * as trade from './tradeMonitor';
import * as tracker from './tracker';
import { log } from './logger';
import { buffTimerManager } from './buffTimerManager';
import * as diaryDb from './diaryDb';
import type { ConfigDataContext, EquipmentDictionaryItem, EvolutionCalculatorSelection, ScreenPosition, WindowPositionKey } from '../shared/types';
import { copyDefaultWindowPosition } from '../shared/windowPositions';
import { ACTIVITY_WINDOWS, captureActivitySettings } from '../shared/activityPresets';
import {collectProfileIncompleteContents} from './gameExitReminderContents';
import {getProfileRuntime} from './profileRuntime';
import { getStandardOptions, isValidCoordinate } from './windowOptions';
import { createManagedWindowRegistry } from './managedWindowRegistry';
import type { ManagedWindow } from './managedWindowRegistry';
import { centerWindowInWorkArea, centerWindowOverGame, isWindowVisibleOnDisplays } from './windowPlacement';
import { createManagedWindowSizePatch, resolveManagedWindowSizing } from './managedWindowSizing';
import { WindowFocusController } from './windowFocusController';
import { ProgrammaticMoveTracker } from './programmaticMoveTracker';
import { attachWindowMovePersistence } from './windowMovePersistence';
import { UserWindowVisibility } from './userWindowVisibility';
import { ContentsWindowCollapse } from './contentsWindowCollapse';
import { snapReleasedWindow } from './windowSnap';
import { EmbeddedWebTool } from './embeddedWebTool';
import { OverlayToolbarController } from './overlayToolbarController';
import { createDisplayTopologySignature, DisplayTopologyStabilizer } from './displayTopologyStabilizer';
import { resolveFixedScreenPosition, supportsFixedScreenPosition, toRelativePosition, toScreenPosition } from './windowPositionPolicy';
import { GameWindowModeController } from './gameWindowModePolicy';
import type { GameWindowMode } from './gameWindowModePolicy';
import {
  calculateAttachedWindowPosition,
  calculateBrowserOverlayPosition,
  calculateSidebarBounds,
  calculateSidebarResizeBounds,
  hasBoundsChanged,
  hasPositionChanged,
  resizeBounds,
  resolvePhysicalGameRect,
} from './windowLayout';


// --- 상태 관리 ---
let pendingCoefficientItem: EquipmentDictionaryItem | null = null;
let pendingEvolutionItem: EvolutionCalculatorSelection | null = null;
let pendingSettingsTab: string | null = null;
let readySettingsContents: WebContents | null = null;
let minimizedPinnedNote: BrowserWindow | null = null;

/** 게임/TW-Overlay가 전경일 때 우리 창만 게임 바로 위에 샌드위치로 배치한다. */
function bringGameAndOverlaysToTop(): void {
  if (!gameRect || programmaticMoves.isAnyUserDragging()) return;
  const gameHwndStr = tracker.getGameHwnd();
  if (!gameHwndStr) return;
  tracker.reconcileGameZOrder(gameHwndStr, getAllWindowHwnds());
}

export const isAnyUserDragging = () => programmaticMoves.isAnyUserDragging();

let mainWindow: BrowserWindow | null = null;
let isMainWindowRendererReady = false;
let splashWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let uniformColorTool: EmbeddedWebTool | null = null;
let swordEnhanceTool: EmbeddedWebTool | null = null;
let gameOverlayWindow: BrowserWindow | null = null;
let welcomeGuideWindow: BrowserWindow | null = null;
let updateNoticeWindow: BrowserWindow | null = null;
let tweakTransitionWindow: BrowserWindow | null = null;
let gameExitReminderWindow: BrowserWindow | null = null;
const userWindowVisibility = new UserWindowVisibility();
const contentsWindowCollapse = new ContentsWindowCollapse((x, y) => setProgrammaticMove('contentsChecker', x, y));
// 최초 위치 적용 전의 창만 등록한다. 로딩 중 프리셋/공유 배치는 마지막 요청으로 교체한다.
const pendingManagedWindowLayouts = new WeakMap<BrowserWindow, (() => void) | null>();
const centeredProfileWindows=new WeakSet<BrowserWindow>();
const profileWindowShowReasons=new WeakMap<BrowserWindow,ManagedWindowShowReason>();
const pendingProfilePlacements=new WeakMap<BrowserWindow,symbol>();

export function setContentsCheckerCollapsed(sender: WebContents, collapsed: boolean): boolean {
  const win = windowRegistry.contentsChecker.ref;
  if (!win || win.isDestroyed() || win.webContents !== sender) return false;
  const cfg = config.load();
  if (collapsed && (cfg.contentsAutoCollapse !== true || !win.isVisible() || (cfg.pendingHomeworks?.length ?? 0) > 0)) return false;
  return contentsWindowCollapse.set(win, collapsed);
}

export const areAllWindowsHidden = (): boolean => userWindowVisibility.isHidden();

function snapUserWindow(key: string, win: BrowserWindow): void {
  if (areAllWindowsHidden() || config.load().windowSnapEnabled !== true) return;
  const peers = Object.entries(windowRegistry).filter(([name]) => name !== 'dock').map(([, entry]) => entry.ref)
    .filter((peer): peer is BrowserWindow => !!peer);
  if (overlayWindow) peers.push(overlayWindow);
  snapReleasedWindow(win, peers, (x, y) => setProgrammaticMove(key, x, y));
}

/** 표시 경로가 공유하는 일시 숨김 가드. 자동 로딩 완료도 숨김을 해제하지 않는다. */
export function showWindowUnlessHidden(win: BrowserWindow | null | undefined, active = false): boolean {
  if (!win || hasRendererFailure(win) || !userWindowVisibility.canShow(win)) return false;
  if (active) win.show();
  else win.showInactive();
  return true;
}

function canRestoreUserWindow(win: BrowserWindow): boolean {
  if (appState.isQuitting || mandatoryUpdateLock || hasRendererFailure(win)) return false;
  if(win===windowRegistry.profiles.ref && (pendingManagedWindowLayouts.has(win) || pendingProfilePlacements.has(win)))return false;
  const cfg = config.load();
  if (win === mainWindow) return !!gameRect && cfg.sidebarPosition !== 'dock' && cfg.sidebarPosition !== 'dock-top';
  if (win === gameOverlayWindow) return !!gameRect;
  if (win === overlayWindow) return !!gameRect && isOverlayVisible;
  if (win === windowRegistry.dock.ref) return !!gameRect && isDockVisible && (cfg.sidebarPosition === 'dock' || cfg.sidebarPosition === 'dock-top');
  if (win === windowRegistry.chatOverlay.ref) return !!gameRect && isChatOverlayVisible;
  if (win === windowRegistry.chatOverlaySub.ref) return !!gameRect && isChatOverlayVisible && isChatOverlaySubVisible;
  if (win === windowRegistry.chatOverlaySub2.ref) return !!gameRect && isChatOverlayVisible && isChatOverlaySub2Visible;
  return true;
}

export function restoreWindowAfterRendererRecovery(win:BrowserWindow):void {
  if (canRestoreUserWindow(win)) showWindowUnlessHidden(win);
}

function isWindowActiveCandidate(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false;
  if (win.isVisible() && !win.isMinimized()) return true;
  const cfg = config.load();
  if (win === mainWindow) return cfg.sidebarPosition !== 'dock' && cfg.sidebarPosition !== 'dock-top';
  if (win === gameOverlayWindow) return true;
  if (win === overlayWindow) return isOverlayVisible;
  const dockRef = windowRegistry.dock.ref;
  if (win === dockRef) return isDockVisible && (cfg.sidebarPosition === 'dock' || cfg.sidebarPosition === 'dock-top');
  if (win === windowRegistry.chatOverlay.ref) return isChatOverlayVisible;
  if (win === windowRegistry.chatOverlaySub.ref) return isChatOverlayVisible && isChatOverlaySubVisible;
  if (win === windowRegistry.chatOverlaySub2.ref) return isChatOverlayVisible && isChatOverlaySub2Visible;
  if (win === windowRegistry.contentsChecker.ref) return cfg.autoOpenContentsChecker === true;
  return false;
}

export function restoreUserHiddenWindows(): void {
  userWindowVisibility.restore(() => false);
  focusController.setRestoreSuppressed(false);
  // 게임 최소화 중 숨겨졌던 창들에 걸렸던 영구 억제를 해제하여 정상적인 표시 라이프사이클로 복귀시킨다.
  const appWindows = [
    mainWindow, overlayWindow, gameOverlayWindow,
    windowRegistry.dock.ref, windowRegistry.chatOverlay.ref,
    windowRegistry.chatOverlaySub.ref, windowRegistry.chatOverlaySub2.ref,
    windowRegistry.contentsChecker.ref,
  ];
  for (const win of appWindows) {
    if (win && !win.isDestroyed() && isWindowActiveCandidate(win)) {
      userWindowVisibility.allowExplicitOpen(win);
    }
  }
  // 숨긴 사이 화면이 이동했어도 현재 게임 좌표로 배치한 뒤 사용한다.
  if (physicalGameRect) syncOverlay(physicalGameRect);
  userWindowVisibility.resume(canRestoreUserWindow);
  void import('./tray').then(mod => mod.updateTrayMenu());
}

export function toggleAllWindowsHidden(): boolean {
  if (appState.isQuitting || mandatoryUpdateLock) return false;
  if (areAllWindowsHidden()) restoreUserHiddenWindows();
  else {
    focusController.cancelPendingRestore();
    focusController.setRestoreSuppressed(true);
    userWindowVisibility.hide(
      BrowserWindow.getAllWindows().filter(win => win !== splashWindow),
      isWindowActiveCandidate
    );
    void import('./tray').then(mod => mod.updateTrayMenu());
  }
  return areAllWindowsHidden();
}

/** 숨긴 창을 개별 메뉴로 열면 전체 숨김을 해제하고 기존 renderer를 그대로 표시한다. */
function reopenUserHiddenWindow(win: BrowserWindow | null | undefined): boolean {
  const wasHidden = areAllWindowsHidden();
  if (!wasHidden && (!win || !userWindowVisibility.owns(win))) return false;
  if (wasHidden) restoreUserHiddenWindows();
  if (!win || win.isDestroyed()) return false;
  userWindowVisibility.allowExplicitOpen(win);
  if (!wasHidden && win.isVisible()) return false;
  if (!canRestoreUserWindow(win)) return false;
  showWindowUnlessHidden(win, true);
  return true;
}

export function createGameOverlayWindow(): void {
  if (gameOverlayWindow) return;
  gameOverlayWindow = new BrowserWindow(getStandardOptions(0, 0, {
    skipTaskbar: true,
    alwaysOnTop: false,
    focusable: false,
    hasShadow: false
  }));
  setWindowMouseMode(gameOverlayWindow,true);
  gameOverlayWindow.loadFile(path.join(__dirname, '..', 'game-overlay.html'));
  focusController.attach(gameOverlayWindow);

  // 개발 환경에서만 테스트 편의를 위해 개발자 도구 자동 활성화
  if (SHOULD_AUTO_OPEN_DEVTOOLS) {
    gameOverlayWindow.webContents.openDevTools({ mode: 'detach' });
  }

  gameOverlayWindow.once('ready-to-show', () => {
    if (gameOverlayWindow && !gameOverlayWindow.isDestroyed()) {
      showWindowUnlessHidden(gameOverlayWindow);
      // 생성 직후 최신 설정 전송 (경험치 HUD 위치 등 반영용)
      const currentConfig = config.load();
      gameOverlayWindow.webContents.send('config-data', currentConfig);
      gameOverlayWindow.webContents.send('today-summary-config', currentConfig);
    }
  });

  // HTML 파싱 및 스크립트 로드 완료 후 확실하게 한 번 더 전송 (Race Condition 방지)
  gameOverlayWindow.webContents.on('did-finish-load', () => {
    if (gameOverlayWindow && !gameOverlayWindow.isDestroyed()) {
      const currentConfig = config.load();
      gameOverlayWindow.webContents.send('config-data', currentConfig);
      gameOverlayWindow.webContents.send('today-summary-config', currentConfig);
    }
  });

  gameOverlayWindow.on('closed', () => {
    gameOverlayWindow = null;
  });
}

function applyChatOverlayClickThrough(win: BrowserWindow): void {
  const cfg = config.load();
  if (cfg.chatOverlayClickThrough) {
    setWindowMouseMode(win,true,{ forward: true });
  }
}

const windowRegistry = createManagedWindowRegistry();

Object.assign(windowRegistry.chatOverlay, {
  onOpen: (win) => {
    applyChatOverlayClickThrough(win);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chat-overlay-status', true);
    }
    win.webContents.send('chat-overlay-mode', 'main');
  },
  onClose: () => {
    // 게임 창 최소화/숨김 시 닫히는 경우와 사용자가 직접 닫은 경우를 구분하기 위해,
    // config 저장 및 isChatOverlayVisible 변수 갱신은 toggleChatOverlayWindow()에서만 수행합니다.
    // 여기서는 닫혔을 때 UI 상태 갱신 및 서브 창 닫기 동작만 수행합니다.
    const updated = config.load();

    const dockCfg = windowRegistry['dock'];
    [mainWindow, dockCfg?.ref].forEach(win => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('config-data', updated);
      }
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('chat-overlay-status', false);
    }

    // 서브 창들도 함께 닫아줌
    ['chatOverlaySub', 'chatOverlaySub2'].forEach(key => {
      const subWindow = windowRegistry[key].ref;
      if (subWindow && !subWindow.isDestroyed()) {
        subWindow.close();
      }
    });
  },
} satisfies Partial<ManagedWindow>);

Object.assign(windowRegistry.chatOverlaySub, {
  onOpen: (win) => {
    applyChatOverlayClickThrough(win);
    win.webContents.send('chat-overlay-mode', 'sub1');
  },
  onClose: () => {
    // 게임 창 최소화 등으로 인해 닫히는 동작에서는 설정 저장을 무시하기 위해,
    // config 저장 및 isChatOverlaySubVisible 변수 갱신은 toggleSubWindow()에서만 수행합니다.
    broadcastConfig();
  },
} satisfies Partial<ManagedWindow>);

Object.assign(windowRegistry.chatOverlaySub2, {
  onOpen: (win) => {
    applyChatOverlayClickThrough(win);
    win.webContents.send('chat-overlay-mode', 'sub2');
  },
  onClose: () => {
    // 게임 창 최소화 등으로 인해 닫히는 동작에서는 설정 저장을 무시하기 위해,
    // config 저장 및 isChatOverlaySub2Visible 변수 갱신은 toggleSubWindow()에서만 수행합니다.
    broadcastConfig();
  },
} satisfies Partial<ManagedWindow>);

Object.assign(windowRegistry.settings, {
  onClose: () => {
    cancelGameOverlayEdit();
    if (pendingFullscreenDockLayoutRestore) {
      setTimeout(() => {
        if (appState.isQuitting || !pendingFullscreenDockLayoutRestore) return;
        tracker.restoreGameAfterOwnedWindowClose('settings-dock-layout-change');
      }, FOCUS_RESTORE_DELAY_MS);
    }
  },
} satisfies Partial<ManagedWindow>);
Object.assign(windowRegistry.contentsChecker, {
  onClose: () => broadcastConfig(),
} satisfies Partial<ManagedWindow>);
Object.assign(windowRegistry.focusedChat, {
  onClose: () => { void import('./chatLogProcessor').then(mod => mod.chatLogProcessor.clearFocusedChatSession()); },
} satisfies Partial<ManagedWindow>);
Object.assign(windowRegistry.dock, {
  onOpen: (_win) => {
    sendActiveWindowsStatus();
  },
  onClose: () => {
    isDockVisible = false;
  },
  calcPosition: (gr, _pos) => {
    const cfg = config.load();
    const targetX = Math.round(gr.x + (gr.width - 800) / 2);
    const isTop = cfg.sidebarPosition === 'dock-top';
    const targetY = isTop
      ? Math.round(gr.y + 20)
      : Math.round(gr.y + gr.height - 380 - 20);
    return { x: targetX, y: targetY };
  },
} satisfies Partial<ManagedWindow>);

let gameRect: GameRect | null = null;
let lastKnownGameRect: GameRect | null = null;
let physicalGameRect: GameRect | null = null;
let lastForegroundSize: { width: number; height: number } | null = null;
let isGameFullscreen = false;
const gameWindowModeController = new GameWindowModeController();
let activeGameWindowMode: GameWindowMode | null = null;
let gameWindowModeTransitioning = false;
// 독 상/하단 전환은 표시 중인 투명 창을 곧바로 이동하면 Windows Shell의
// 전체화면 판정과 내부 Z-order가 흔들릴 수 있으므로 게임이 전경으로 돌아온 뒤 적용합니다.
let pendingDockLayoutChange = false;
let pendingFullscreenDockLayoutRestore = false;

/** 게임이 실행 중이거나, 최소화/종료 직전 마지막으로 감지되었던 게임창 모니터(주/서브)의 작업 영역 중앙 좌표를 계산합니다. */
function resolveFallbackWindowPosition(
  width: number,
  height: number,
): { x: number; y: number } {
  const targetRect = gameRect || lastKnownGameRect;
  if (targetRect) {
    const targetDisplay = screen.getDisplayNearestPoint({ x: targetRect.x, y: targetRect.y });
    return centerWindowInWorkArea(width, height, targetDisplay.workArea);
  }
  const primaryDisplay = screen.getPrimaryDisplay();
  return centerWindowInWorkArea(width, height, primaryDisplay.workArea);
}

let overlayPos: WindowPosition = copyDefaultWindowPosition('overlay');
let isTracking = false;
const programmaticMoves = new ProgrammaticMoveTracker(POSITION_THRESHOLD, 1000);
let isClickThrough = false;
let isApplyingSize = false;
let isToolbarShown = true;
let isSidebarCollapsed = false;
let isOverlayVisible = false;
let isChatOverlayVisible = false;
let isChatOverlaySubVisible = false; // 신규 추가
let isChatOverlaySub2Visible = false; // 신규 추가
let isContentsCheckerVisible = false;
let onOverlayReady: (() => void) | null = null;
let mandatoryUpdateLock = false;

const focusController = new WindowFocusController({
  isDev: IS_DEV,
  focusDebounceMs: 50,
  focusRestoreDelayMs: FOCUS_RESTORE_DELAY_MS,
  onWindowFocused: bringGameAndOverlaysToTop,
  canScheduleRestore: () => !appState.isQuitting && gameRect !== null && tracker.canAutomaticallyRestoreGameFocus(),
  canRestoreFocus: () => gameRect !== null && tracker.canAutomaticallyRestoreGameFocus(),
  restoreFocus: () => tracker.focusGameWindow(),
});

function setProgrammaticMove(key: string, x?: number, y?: number): void {
  if (x === undefined || y === undefined) return;
  const win = key === 'main'
    ? mainWindow
    : key === 'overlay'
      ? overlayWindow
      : windowRegistry[key as WindowPositionKey]?.ref;
  const bounds = win && !win.isDestroyed() ? win.getBounds() : { x, y };
  programmaticMoves.record(key, { x, y }, bounds);
}

function consumeProgrammaticMove(key: string, win?: BrowserWindow | null): boolean {
  const bounds = win && !win.isDestroyed() ? win.getBounds() : undefined;
  return programmaticMoves.consume(key, bounds);
}

function init() {
  const cfg = config.load();
  isChatOverlayVisible = !!cfg.chatOverlayEnabled;
  isChatOverlaySubVisible = !!cfg.chatOverlaySubEnabled; // 신규 추가
  isChatOverlaySub2Visible = !!cfg.chatOverlaySub2Enabled; // 신규 추가
  isContentsCheckerVisible = !!cfg.contentsCheckerEnabled;
  if (cfg.positions) {
    if (cfg.positions.overlay) overlayPos = { ...cfg.positions.overlay };
    Object.keys(windowRegistry).forEach(key => {
      const pos = cfg.positions![key as keyof typeof cfg.positions];
      if (pos) windowRegistry[key].pos = { ...pos };
    });
  }
}
init();

type RelativeWindowPositionMap = Partial<Record<WindowPositionKey, WindowPosition>>;

function getModePositions(cfg: AppConfig, mode: GameWindowMode): RelativeWindowPositionMap {
  return mode === 'windowed-fullscreen'
    ? { ...(cfg.windowedFullscreenPositions || {}) }
    : { ...(cfg.positions || {}) };
}

function createModePositionsPatch(
  mode: GameWindowMode,
  positions: RelativeWindowPositionMap,
): Partial<AppConfig> {
  return mode === 'windowed-fullscreen'
    ? { windowedFullscreenPositions: positions }
    : { positions };
}

function getActiveMode(): GameWindowMode {
  return activeGameWindowMode || 'windowed';
}

/** 선택한 게임 화면 모드의 상대 위치를 모든 런타임 창 설정에 한 번에 반영합니다. */
function applyRuntimeModePositions(positions: RelativeWindowPositionMap): void {
  if (positions.overlay) overlayPos = { ...positions.overlay };
  Object.keys(windowRegistry).forEach(rawKey => {
    const key = rawKey as WindowPositionKey;
    const position = positions[key];
    if (position) windowRegistry[key].pos = { ...position };
  });
}

/**
 * 전체화면 프로필을 처음 만들 때는 직전 안정 모드의 저장 위치를 실제 화면 좌표로 바꾼 뒤 새 게임
 * 좌표 기준으로 변환합니다. 현재 BrowserWindow 좌표를 읽지 않으므로 게임이 없거나 최소화된 동안
 * 중앙에 임시 표시한 창을 옮겨도 그 좌표가 게임용 프로필에 섞이지 않습니다.
 */
function activateGameWindowMode(
  mode: GameWindowMode,
  anchorRect: GameRect,
  previousStableBounds: GameRect | null,
): AppConfig {
  let cfg = config.load();
  let positions = getModePositions(cfg, mode);

  if (mode === 'windowed-fullscreen') {
    const sourcePositions = getModePositions(cfg, activeGameWindowMode || 'windowed');
    const sourceAnchor = previousStableBounds || anchorRect;
    let changed = false;
    for (const rawKey of Object.keys(cfg.positions || {})) {
      const key = rawKey as WindowPositionKey;
      if (!supportsFixedScreenPosition(key) || positions[key]) continue;
      const sourcePosition = sourcePositions[key] || cfg.positions?.[key];
      if (!sourcePosition) continue;
      const screenPosition = toScreenPosition(key, sourceAnchor, sourcePosition);
      positions[key] = toRelativePosition(key, anchorRect, screenPosition);
      changed = true;
    }
    if (changed) {
      config.saveImmediate(createModePositionsPatch(mode, positions));
      cfg = config.load();
      positions = getModePositions(cfg, mode);
    }
  }

  applyRuntimeModePositions(positions);
  activeGameWindowMode = mode;
  log(`[WINDOW_MODE] 안정 모드 적용: ${mode}`);
  return cfg;
}

function savePosition(winType: WindowPositionKey, pos: WindowPosition, immediate = false) {
  const currentCfg = config.load();
  const mode = getActiveMode();
  const positions = { ...getModePositions(currentCfg, mode), [winType]: { ...pos } };
  config.markStoredPosition(winType);
  const patch = createModePositionsPatch(mode, positions);
  if (immediate) config.saveImmediate(patch);
  else config.save(patch);
}

/**
 * 사용자가 옮긴 창은 현재 게임 화면 모드의 상대 오프셋과 화면 절대 좌표를 함께 갱신합니다.
 * 현재 따라가기 설정만 저장하면 ON/OFF 전환 때 창이 이전 좌표로 튀므로 두 표현을 항상 같은 시점의
 * 좌표로 맞춥니다. `storedPositionKeys`는 실제 사용자 이동/안전 복구에서만 표시합니다.
 */
function saveUserWindowPosition(
  winType: WindowPositionKey,
  screenPosition: ScreenPosition,
  anchorRect: GameRect,
  immediate = false,
): void {
  if(winType==='profiles' && windowRegistry.profiles.ref)centeredProfileWindows.delete(windowRegistry.profiles.ref);
  const currentCfg = config.load();
  const mode = getActiveMode();
  const relative = toRelativePosition(winType, anchorRect, screenPosition);
  const positions = { ...getModePositions(currentCfg, mode), [winType]: relative };
  const fixedWindowPositions = {
    ...(currentCfg.fixedWindowPositions || {}),
    [winType]: { ...screenPosition },
  };
  config.markStoredPosition(winType);
  if (winType === 'overlay') overlayPos = relative;
  else if (windowRegistry[winType]) windowRegistry[winType].pos = relative;
  const patch = { ...createModePositionsPatch(mode, positions), fixedWindowPositions };
  if (immediate) config.saveImmediate(patch);
  else config.save(patch);
}

function resolveManagedWindowPosition(
  key: WindowPositionKey,
  anchorRect: GameRect,
  winCfg: ManagedWindow,
  calcPosition?: (gr: GameRect, pos: WindowPosition) => { x: number; y: number },
): ScreenPosition {
  if(key==='profiles' && winCfg.ref && centeredProfileWindows.has(winCfg.ref)) {
    const bounds=winCfg.ref.getBounds();
    return centerWindowOverGame(bounds.width,bounds.height,anchorRect,screen.getDisplayMatching(anchorRect).workArea);
  }
  const cfg = config.load();
  const fixed = cfg.followGameWindow === false && cfg.fixedWindowPositionsActive === true
    ? cfg.fixedWindowPositions?.[key]
    : undefined;
  if (supportsFixedScreenPosition(key) && fixed) return { ...fixed };
  return (calcPosition || winCfg.calcPosition)
    ? (calcPosition || winCfg.calcPosition)!(anchorRect, winCfg.pos)
    : calculateAttachedWindowPosition(anchorRect, winCfg.pos);
}

/**
 * `게임창 따라가기` 설정과 저장 좌표 표현을 원자적으로 맞춥니다.
 * 구버전 설정에는 절대 좌표가 없으므로 OFF 상태의 첫 게임 동기화에서 현재 상대 위치를 한 번 변환합니다.
 */
function synchronizeWindowPositionMode(anchorRect: GameRect, mode: GameWindowMode): AppConfig {
  let cfg = config.load();
  const fixedShouldBeActive = cfg.followGameWindow === false;
  const fixedWasActive = cfg.fixedWindowPositionsActive === true;
  const positions = getModePositions(cfg, mode);
  const fixedWindowPositions = { ...(cfg.fixedWindowPositions || {}) };
  let changed = false;

  if (fixedShouldBeActive) {
    overlayPos = positions.overlay ? { ...positions.overlay } : overlayPos;
    if (!fixedWasActive || !fixedWindowPositions.overlay) {
      fixedWindowPositions.overlay = resolveFixedScreenPosition(
        'overlay',
        anchorRect,
        overlayPos,
        fixedWindowPositions.overlay,
        fixedWasActive,
      );
      changed = true;
    }
    for (const [rawKey, winCfg] of Object.entries(windowRegistry)) {
      const key = rawKey as WindowPositionKey;
      if (!supportsFixedScreenPosition(key)) continue;
      if (positions[key]) winCfg.pos = { ...positions[key]! };
      if (!fixedWasActive || !fixedWindowPositions[key]) {
        fixedWindowPositions[key] = resolveFixedScreenPosition(
          key,
          anchorRect,
          winCfg.pos,
          fixedWindowPositions[key],
          fixedWasActive,
        );
        changed = true;
      }
    }
    // 게임이 OFF 상태에서 움직였더라도 다시 Follow를 켤 때 현재 화면 위치가 유지되도록
    // 런타임 상대 오프셋은 최신 게임 좌표에 맞춰 둡니다. 절대 좌표 자체는 바꾸지 않습니다.
    overlayPos = toRelativePosition('overlay', anchorRect, fixedWindowPositions.overlay!);
    positions.overlay = { ...overlayPos };
    for (const [rawKey, winCfg] of Object.entries(windowRegistry)) {
      const key = rawKey as WindowPositionKey;
      const fixed = fixedWindowPositions[key];
      if (!supportsFixedScreenPosition(key) || !fixed) continue;
      winCfg.pos = toRelativePosition(key, anchorRect, fixed);
      positions[key] = { ...winCfg.pos };
    }
    if (changed) {
      config.saveImmediate({ fixedWindowPositions, fixedWindowPositionsActive: true });
      cfg = config.load();
    }
    return cfg;
  }

  if (fixedWasActive) {
    const overlayFixed = fixedWindowPositions.overlay;
    if (overlayFixed) {
      overlayPos = toRelativePosition('overlay', anchorRect, overlayFixed);
      positions.overlay = { ...overlayPos };
    }
    for (const [rawKey, winCfg] of Object.entries(windowRegistry)) {
      const key = rawKey as WindowPositionKey;
      const fixed = fixedWindowPositions[key];
      if (!supportsFixedScreenPosition(key) || !fixed) continue;
      winCfg.pos = toRelativePosition(key, anchorRect, fixed);
      positions[key] = { ...winCfg.pos };
    }
    config.saveImmediate({ ...createModePositionsPatch(mode, positions), fixedWindowPositionsActive: false });
    cfg = config.load();
  }
  return cfg;
}

export const getSplashWindow = () => splashWindow;
export const getOverlayWindow = () => overlayWindow;
export const getSettingsWindow = () => windowRegistry.settings.ref;
export const getGalleryWindow = () => windowRegistry.gallery.ref;
export const getAbbreviationWindow = () => windowRegistry.abbreviation.ref;
export const getEquipmentDicWindow = () => windowRegistry.equipmentDic.ref;
export const getBuffsWindow = () => windowRegistry.buffs.ref;
export const getBossSettingsWindow = () => windowRegistry.bossSettings.ref;
export const getEtaRankingWindow = () => windowRegistry.etaRanking.ref;
export const getTradeWindow = () => windowRegistry.trade.ref;
export const getCoefficientCalculatorWindow = () => windowRegistry.coefficientCalculator.ref;
export const getContentsCheckerWindow = () => windowRegistry.contentsChecker.ref;
export const getEvolutionCalculatorWindow = () => windowRegistry.evolutionCalculator.ref;
export const getCustomAlertWindow = () => windowRegistry.customAlert.ref;
export const getUniformColorWindow = () => windowRegistry.uniformColor.ref;
export const getScamDetectorWindow = () => windowRegistry.scamDetector.ref;
export const getView = () => { if (overlayWindow) return view; return null; };
export const getIsOverlayVisible = () => isOverlayVisible;
export const getGameRect = () => gameRect;
export const getDockWindow = () => windowRegistry.dock.ref;
export const getIsDockVisible = () => isDockVisible;
export const getGameOverlayWindow = () => gameOverlayWindow;

export function onOverlayWindowReady(callback: () => void): void { onOverlayReady = callback; }

/** 스플래시의 평상시 표시 상태. 확인 대화상자에 양보하는 동안에는 이 값과 무관하게 내려 두고,
 * 양보가 끝나면 이 값으로 되돌린다. 포커스를 받을 수 있을 때만 클릭도 받는다. */
let splashOnTop = true;
let splashInteractive = false;
/** 종료·업데이트 확인(대화상자·저장 안내로 다시 보여 준 편집 창)이 진행 중인 수. */
let splashYieldDepth = 0;

function applySplashPresentation(): void {
  const splash = splashWindow;
  if (!splash || splash.isDestroyed()) return;
  const yielding = splashYieldDepth > 0;
  const interactive = !yielding && splashInteractive;
  setWindowMouseMode(splash, !interactive);
  splash.setFocusable(interactive);
  splash.setAlwaysOnTop(!yielding && splashOnTop);
}

export function createSplashWindow(): BrowserWindow {
  if (splashWindow && !splashWindow.isDestroyed()) {
    if (splashYieldDepth === 0) splashWindow.focus();
    return splashWindow;
  }
  splashOnTop = true;
  splashInteractive = false;
  splashWindow = new BrowserWindow(getStandardOptions(400, 500, {
    center: true, skipTaskbar: true, resizable: false, movable: false, focusable: false, alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, '..', 'splashPreload.js'), contextIsolation: true, nodeIntegration: false }
  }));
  applySplashPresentation();
  splashWindow.loadFile(path.join(__dirname, '..', 'splash.html'));
  splashWindow.once('ready-to-show', () => { splashWindow?.show(); });
  return splashWindow;
}

/** 종료·업데이트 확인 중 스플래시 양보 계약.
 * - 업데이트 잠금 스플래시(그리고 시작 단계 스플래시)는 항상 위(topmost)라서, 부모 없는 확인 대화상자와
 *   저장하라고 다시 보여 준 편집 창이 그 아래에 깔려 앱이 멈춘 것처럼 보일 수 있다.
 * - work가 끝날 때까지 스플래시를 항상 위에서 내리고 포커스·클릭도 받지 않게 한다(창은 계속 보인다).
 *   그 사이 잠금이 새로 걸려도 스플래시를 올리거나 다른 창을 숨기지 않고 확인이 끝난 뒤 적용한다.
 * - 확인이 끝나면(겹친 확인은 마지막 확인이 끝날 때) 다음 틱에 원래 상태를 되돌린다. 그때도 잠겨 있으면
 *   잠금 상태를 다시 적용해 스플래시를 올리고, 확인 중 보여 준 창을 다시 숨긴다(잠금을 풀 때 함께 복원).
 *   확인 결과로 바로 잠금을 푸는 경로(재시작 미룸)는 그 사이 해제되므로 스플래시가 다시 깜박이지 않는다.
 * main의 단일 확인 진입점(confirmUnsavedWorkBeforeExit)이 모든 종료·업데이트 확인을 이 안에서 실행한다.
 * 회귀: check-window-visibility.ts(확인 중 스플래시 양보와 잠금 재적용). */
export async function whileSplashYieldsToPrompt<T>(work: () => Promise<T>): Promise<T> {
  splashYieldDepth++;
  if (splashYieldDepth === 1) applySplashPresentation();
  try {
    return await work();
  } finally {
    splashYieldDepth--;
    if (splashYieldDepth === 0) setImmediate(restoreSplashAfterPrompt);
  }
}

function restoreSplashAfterPrompt(): void {
  // 승인된 종료는 이미 모든 창을 숨겼다(hideAllForShutdown). 스플래시를 다시 띄우지 않는다.
  if (splashYieldDepth > 0 || appState.isQuitting) return;
  if (mandatoryUpdateLock) applyUpdateLock();
  else applySplashPresentation();
}

export const getWelcomeGuideWindow = () => welcomeGuideWindow;

export function createWelcomeGuideWindow(): void {
  if (welcomeGuideWindow && !welcomeGuideWindow.isDestroyed()) {
    if (userWindowVisibility.canShow(welcomeGuideWindow)) welcomeGuideWindow.focus();
    return;
  }
  const width = 870;
  const height = 720;
  const { x, y } = resolveFallbackWindowPosition(width, height);

  welcomeGuideWindow = new BrowserWindow(getStandardOptions(width, height, {
    x,
    y,
    center: false,
    resizable: false,
    focusable: true
  }));
  welcomeGuideWindow.loadFile(path.join(__dirname, '..', 'welcome-guide.html'));
  focusController.attach(welcomeGuideWindow);
  welcomeGuideWindow.once('ready-to-show', () => {
    showWindowUnlessHidden(welcomeGuideWindow, true);
  });
  welcomeGuideWindow.on('closed', () => {
    welcomeGuideWindow = null;
    const current=config.loadFields(['hasSeenWelcomeGuide','setupCompleted']);
    if (!current.hasSeenWelcomeGuide || !current.setupCompleted) config.save({ hasSeenWelcomeGuide: true, setupCompleted: true });
  });
}

export function toggleWelcomeGuideWindow(): boolean {
  if (reopenUserHiddenWindow(welcomeGuideWindow)) return true;
  if (welcomeGuideWindow && !welcomeGuideWindow.isDestroyed()) {
    welcomeGuideWindow.close();
    welcomeGuideWindow = null;
    return false;
  }
  createWelcomeGuideWindow();
  return true;
}

export const getUpdateNoticeWindow = () => updateNoticeWindow;

export function createUpdateNoticeWindow(): void {
  if (updateNoticeWindow && !updateNoticeWindow.isDestroyed()) {
    if (userWindowVisibility.canShow(updateNoticeWindow)) updateNoticeWindow.focus();
    return;
  }
  const width = 640;
  const height = 680;
  const { x, y } = resolveFallbackWindowPosition(width, height);
  const customOptions: Electron.BrowserWindowConstructorOptions = {
    x,
    y,
    center: false,
    resizable: false,
    alwaysOnTop: false,
    focusable: true
  };

  updateNoticeWindow = new BrowserWindow(getStandardOptions(width, height, customOptions));
  updateNoticeWindow.loadFile(path.join(__dirname, '..', 'update-notice.html'));
  focusController.attach(updateNoticeWindow);
  updateNoticeWindow.once('ready-to-show', () => {
    showWindowUnlessHidden(updateNoticeWindow, true);
  });
  updateNoticeWindow.on('closed', () => {
    updateNoticeWindow = null;
  });
}

export function closeUpdateNoticeWindow(): void {
  if (updateNoticeWindow && !updateNoticeWindow.isDestroyed()) {
    updateNoticeWindow.close();
    updateNoticeWindow = null;
  }
}

export function toggleUpdateNoticeWindow(): boolean {
  if (reopenUserHiddenWindow(updateNoticeWindow)) return true;
  if (updateNoticeWindow && !updateNoticeWindow.isDestroyed()) {
    updateNoticeWindow.close();
    updateNoticeWindow = null;
    return false;
  }
  createUpdateNoticeWindow();
  return true;
}

export const getTweakTransitionWindow = () => tweakTransitionWindow;

/** TWeak 전환 안내. 게임 위로 고정하지 않는다. onClosed는 앱을 종료하며 닫힐 때는 부르지 않는다.
 * active가 false면 게임을 하는 중일 수 있으므로 포커스를 가져오지 않는다. */
export function createTweakTransitionWindow(onClosed?: () => void, active = true): void {
  if (tweakTransitionWindow && !tweakTransitionWindow.isDestroyed()) {
    if (active && userWindowVisibility.canShow(tweakTransitionWindow)) tweakTransitionWindow.focus();
    return;
  }
  const width = 560;
  const height = 720;
  const { x, y } = resolveFallbackWindowPosition(width, height);
  const win = new BrowserWindow(getStandardOptions(width, height, {
    x,
    y,
    center: false,
    resizable: false,
    focusable: true
  }));
  tweakTransitionWindow = win;
  win.loadFile(path.join(__dirname, '..', 'tweak-transition.html'));
  focusController.attach(win);
  win.once('ready-to-show', () => {
    showWindowUnlessHidden(win, active);
  });
  win.on('closed', () => {
    tweakTransitionWindow = null;
    void import('./tweakTransition').then(transition => transition.cancelTweakDownload());
    if (!appState.isQuitting) onClosed?.();
  });
}

export function closeTweakTransitionWindow(): void {
  if (tweakTransitionWindow && !tweakTransitionWindow.isDestroyed()) tweakTransitionWindow.close();
}

/** 스플래시를 닫고, 정상 진입이면 최초 실행 가이드나 (TWeak이 나온 뒤에는) TWeak 전환 안내를 이어서 연다.
 * 새 버전 공지는 전환 안내와 겹치지 않게 그 창을 닫은 뒤 한 번 연다.
 * 시작 실패로 곧 종료하는 경로는 showFollowUpWindows:false로 후속 창 없이 닫는다.
 * 회귀: check-window-visibility.ts(후속 창 생략), check-refactor-regressions.ts(main 시작 실패 경로). */
export function closeSplashWindow(options: { showFollowUpWindows?: boolean } = {}): void {
  if (mandatoryUpdateLock) return; // 필수 업데이트 진행 중에는 스플래시 유지
  if (splashWindow) {
    const closingSplashWindow = splashWindow;
    splashWindow = null;
    if (!closingSplashWindow.isDestroyed()) closingSplashWindow.close();
    if (options.showFollowUpWindows === false) return;

    // 스플래시가 닫힌 후, 최초 실행(가이드/마법사를 한 번도 확인하지 않은 경우)에만 웰컴 가이드를 띄움
    const cfg = config.load();
    const hasSeen = cfg.hasSeenWelcomeGuide === true || cfg.setupCompleted === true;
    if (!hasSeen) {
      createWelcomeGuideWindow();
    } else {
      // 기존 사용자는 TWeak이 나왔으면 전환 안내를 닫은 뒤, 아니면 바로 새 버전 업데이트 공지 확인
      const showNotice = () => {
        import('./noticeManager').then(nm => {
          if (nm.shouldShowUpdateNotice()) {
            createUpdateNoticeWindow();
          }
        });
      };
      void import('./tweakTransition').then(transition => transition.shouldOpenTweakTransition()).then(due => {
        if (appState.isQuitting) return;
        if (due) createTweakTransitionWindow(showNotice);
        else showNotice();
      });
    }
  }
}

/** 업데이트 잠금이 숨긴 등록 창. 잠금을 풀 때 다시 보여 준다(사용자가 숨긴 창과 구분). */
const windowsHiddenByUpdateLock = new Set<BrowserWindow>();

function restoreWindowsHiddenByUpdateLock(): void {
  const windows = [...windowsHiddenByUpdateLock];
  windowsHiddenByUpdateLock.clear();
  // 사이드바·오버레이·독 등 게임 연동 창은 현재 게임 좌표로 다시 배치하며 표시한다.
  if (physicalGameRect) syncOverlay(physicalGameRect);
  for (const win of windows) {
    if (!win.isDestroyed() && !win.isVisible() && canRestoreUserWindow(win)) showWindowUnlessHidden(win);
  }
}

/** 잠금 중 화면: 스플래시만 앞에 두고 나머지 창은 숨긴다(보이던 등록 창은 해제 때 복원하도록 기억).
 * 확인 중(whileSplashYieldsToPrompt)이면 상태만 기록하고 화면 적용은 확인이 끝난 뒤로 미룬다. */
function applyUpdateLock(): void {
  if (!splashWindow || splashWindow.isDestroyed()) createSplashWindow();
  splashOnTop = true;
  splashInteractive = true;
  if (splashYieldDepth > 0) return;
  applySplashPresentation();
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.show();
    splashWindow.focus();
  }
  // 사이드바, 오버레이, 모든 독립 창 숨기기
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
  Object.values(windowRegistry).forEach(winCfg => {
    if (winCfg.ref && !winCfg.ref.isDestroyed()) {
      if (winCfg.ref.isVisible()) windowsHiddenByUpdateLock.add(winCfg.ref);
      winCfg.ref.hide();
    }
  });
}

/** 업데이트 잠금 계약 — 잠금 중에는 스플래시만 표시한다.
 * - 잠금을 걸 때 보이던 등록 창을 기억했다가, 풀 때 다시 보여 준다(초안이 남은 편집 창 포함).
 * - 메인 앱이 뜨기 전(시작 단계)에는 스플래시가 유일한 창이다. 이때 스플래시를 닫으면
 *   window-all-closed로 앱이 종료되므로, 스플래시는 시작 진입(launchMainApp)이 닫게 둔다.
 * - 잠그지 않은 상태에서 풀어도(업데이트 확인 실패 등) 아무 창도 닫거나 열지 않는다.
 * - 종료·업데이트 확인 중(whileSplashYieldsToPrompt)에는 스플래시를 올리거나 창을 숨기지 않고 확인 뒤 적용한다.
 * 회귀: check-window-visibility.ts(잠그지 않은 해제의 스플래시 유지, 잠금 해제 뒤 창 복원, 확인 중 양보). */
export function setMandatoryUpdateLock(lock: boolean): void {
  const wasLocked = mandatoryUpdateLock;
  mandatoryUpdateLock = lock;
  if (lock) {
    applyUpdateLock();
  } else {
    if (!wasLocked) return;
    splashOnTop = false;
    applySplashPresentation();
    // 시작 단계라면 스플래시를 유지한다. 실행 중이면 시작 안내(가이드·공지)는 이미 지났으므로 후속 창 없이 닫는다.
    if (mainWindow && !mainWindow.isDestroyed()) closeSplashWindow({ showFollowUpWindows: false });
    restoreWindowsHiddenByUpdateLock();
  }
}

export function createMainWindow(): BrowserWindow {
  const cfg = config.load();
  isOverlayVisible = cfg.overlayVisible !== false;
  isClickThrough = !!cfg.chatOverlayClickThrough;
  log(`[OVERLAY_VISIBILITY] startup sidebar=${cfg.sidebarPosition || 'right'} chat=${!!cfg.chatOverlayEnabled} sub1=${!!cfg.chatOverlaySubEnabled} sub2=${!!cfg.chatOverlaySub2Enabled} clickThrough=${isClickThrough}`);
  // focusable: true로 변경하여 클릭 신호 수신 안정화
  isMainWindowRendererReady = false;
  mainWindow = new BrowserWindow(getStandardOptions(SIDEBAR_WIDTH, SIDEBAR_HEIGHT, { skipTaskbar: true, resizable: false, thickFrame: false, focusable: true, acceptFirstMouse: true }));
  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));

  const sendUpdateInfo = () => {
    import('./updater').then(mod => {
      const info = mod.getCurrentStatus();
      if (info && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-status', info);
      }
    });
  };

  mainWindow.once('ready-to-show', () => {
    isMainWindowRendererReady = true;
    if (SHOULD_AUTO_OPEN_DEVTOOLS) mainWindow?.webContents.openDevTools({ mode: 'detach' });
    mainWindow?.webContents.send('config-data', config.load());
    mainWindow?.webContents.send('click-through-status', isClickThrough);
    sendUpdateInfo();
    const sidebarPosition = config.load().sidebarPosition || 'right';
    if (gameRect && sidebarPosition !== 'dock' && sidebarPosition !== 'dock-top'
      && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      showWindowUnlessHidden(mainWindow);
    }
  });
  mainWindow.webContents.on('did-finish-load', () => {
    sendUpdateInfo();
  });
  mainWindow.on('move', () => { consumeProgrammaticMove('main', mainWindow); });
  mainWindow.on('closed', () => { isMainWindowRendererReady = false; });
  focusController.attach(mainWindow);
  return mainWindow;
}

function createOverlayWindow(targetUrl?: string): void {
  if (overlayWindow) return;
  const cfg = config.load();
  let isClosing = false;
  const fallbackPosition = gameRect ? {} : resolveFallbackWindowPosition(cfg.width, cfg.height);
  overlayWindow = new BrowserWindow(getStandardOptions(cfg.width, cfg.height, {
    minWidth: MIN_W,
    minHeight: MIN_H,
    skipTaskbar: true,
    ...fallbackPosition,
  }));
  overlayWindow.setOpacity(cfg.opacity);
  overlayWindow.loadFile(path.join(__dirname, '..', 'overlay.html'));
  view = new WebContentsView({ webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, '..', 'overlay-view-preload.js') } });
  overlayWindow.contentView.addChildView(view);
  view.webContents.setWindowOpenHandler(({ url }) => { if (view) view.webContents.loadURL(url); return { action: 'deny' }; });
  view.webContents.loadURL(targetUrl || cfg.url || cfg.homeUrl);
  const updateUrl = () => {
    if (view && overlayWindow && !overlayWindow.isDestroyed()) {
      const currentUrl = view.webContents.getURL();
      overlayWindow.webContents.send('url-change', currentUrl);
      config.save({ url: currentUrl });
    }
  };
  view.webContents.on('did-navigate', updateUrl);
  view.webContents.on('did-navigate-in-page', updateUrl);
  overlayWindow.on('close', () => {
    isClosing = true;
  });
  attachWindowMovePersistence(overlayWindow, {
    key: 'overlay',
    beforeSaveDrag: () => { if (overlayWindow) snapUserWindow('overlay', overlayWindow); },
    tracker: programmaticMoves,
    canSave: () => !isClosing && !isApplyingSize && !gameWindowModeTransitioning && isTracking && !!gameRect,
    savePosition: b => {
      if (isTracking && gameRect) {
        saveUserWindowPosition('overlay', { x: b.x, y: b.y }, gameRect);
      }
    },
  });

  // 헤더 자동 숨김: 이벤트 기반 (mouseenter/mouseleave IPC)
  isToolbarShown = false;

  const toolbarController = new OverlayToolbarController({
    hideDelayMs: 300,
    canHide: () => !!overlayWindow && !overlayWindow.isDestroyed(),
    // bounds 변경으로 인한 허위 leave 이벤트 방어: 실제 커서 위치 1회 검증
    isCursorInsideWindow: () => {
      if (!overlayWindow || overlayWindow.isDestroyed()) return false;
      const cursor = screen.getCursorScreenPoint();
      const b = overlayWindow.getBounds();
      return cursor.x >= b.x && cursor.x < b.x + b.width
        && cursor.y >= b.y && cursor.y < b.y + b.height;
    },
    show: () => {
      if (!isToolbarShown && !isClickThrough) {
        isToolbarShown = true;
        updateViewBounds();
      }
    },
    hide: () => {
      isToolbarShown = false;
      updateViewBounds();
    },
  });

  // WCV 영역 마우스 이벤트 (overlay-view-preload에서 전송)
  view.webContents.ipc.on('overlay-wcv-mouse-enter', () => toolbarController.enterContent());
  view.webContents.ipc.on('overlay-wcv-mouse-leave', () => toolbarController.leaveContent());

  // 툴바 영역 마우스 이벤트 (overlay.html에서 전송)
  overlayWindow.webContents.ipc.on('toolbar-mouse-enter', () => toolbarController.enterToolbar());
  overlayWindow.webContents.ipc.on('toolbar-mouse-leave', () => toolbarController.leaveToolbar());

  overlayWindow.once('ready-to-show', () => {
    updateViewBounds();
    if (isOverlayVisible) {
      showWindowUnlessHidden(overlayWindow);
      sendActiveWindowsStatus();
      if (physicalGameRect) { isTracking = false; syncOverlay(physicalGameRect); }
    }
    overlayWindow?.webContents.send('config-data', config.load());
    if (SHOULD_AUTO_OPEN_DEVTOOLS) { overlayWindow?.webContents.openDevTools({ mode: 'detach' }); view?.webContents.openDevTools({ mode: 'detach' }); }
    if (onOverlayReady) onOverlayReady();
  });
  overlayWindow.on('closed', () => {
    toolbarController.dispose();
    if (view) { try { view.webContents.close(); } catch (e) { } view = null; }
    overlayWindow = null; isTracking = false; isClickThrough = false;
    sendActiveWindowsStatus();
  });
  focusController.attach(overlayWindow);
}

let _displayListenersRegistered = false;
let displayChangeTimer: NodeJS.Timeout | null = null;
let displayChangeGeneration = 0;
const DISPLAY_CHANGE_DEBOUNCE_MS = 300;
const DISPLAY_STABILITY_CHECK_MS = 250;
const DISPLAY_STABILITY_MAX_WAIT_MS = 2000;
const displayTopologyStabilizer = new DisplayTopologyStabilizer(
  DISPLAY_STABILITY_CHECK_MS,
  DISPLAY_STABILITY_MAX_WAIT_MS,
);

function recoverVisibleWindowsWithoutGame(): void {
  const allDisplays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();

  Object.keys(windowRegistry).forEach((k) => {
    const key = k as WindowPositionKey;
    // 독은 게임 내부 고정 배치이므로 독립 창 복구 대상으로 취급하지 않습니다.
    if (key === 'dock' || programmaticMoves.isUserDragging(key)) return;
    const win = windowRegistry[key].ref;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const bounds = win.getBounds();
    if (isWindowVisibleOnDisplays(bounds, allDisplays)) return;

    const { x, y } = centerWindowInWorkArea(bounds.width, bounds.height, primary.workArea);
    log(`[WINDOW] 화면 밖으로 이탈된 창(${key})을 주 모니터 중앙으로 임시 복구: (${x}, ${y})`);
    // 게임 기준 좌표를 알 수 없는 동안에는 저장 오프셋을 변경하지 않습니다.
    setProgrammaticMove(key, x, y);
    win.setPosition(x, y);
  });

  if (!overlayWindow || overlayWindow.isDestroyed() || !overlayWindow.isVisible()
    || programmaticMoves.isUserDragging('overlay')) return;
  const bounds = overlayWindow.getBounds();
  if (isWindowVisibleOnDisplays(bounds, allDisplays)) return;
  const { x, y } = centerWindowInWorkArea(bounds.width, bounds.height, primary.workArea);
  log(`[WINDOW] 화면 밖으로 이탈된 브라우저 오버레이를 주 모니터 중앙으로 임시 복구: (${x}, ${y})`);
  setProgrammaticMove('overlay', x, y);
  overlayWindow.setPosition(x, y);
}

async function recoverWindowsAfterStableDisplayChange(generation: number): Promise<void> {
  if (appState.isQuitting || generation !== displayChangeGeneration) return;
  const currentRect = await tracker.queryGameRect();
  if (appState.isQuitting || generation !== displayChangeGeneration) return;

  if (currentRect && 'x' in currentRect) {
    // 최신 물리 게임 좌표를 다시 DIP로 변환하여 DPI 변경에 따른 모든 창 좌표를 한 번만 재계산합니다.
    syncOverlay(currentRect);
    return;
  }

  recoverVisibleWindowsWithoutGame();
}

function checkDisplayTopologyStability(generation: number): void {
  if (appState.isQuitting || generation !== displayChangeGeneration) return;
  const signature = createDisplayTopologySignature(screen.getAllDisplays());
  if (!displayTopologyStabilizer.observe(signature, Date.now())) {
    displayChangeTimer = setTimeout(
      () => checkDisplayTopologyStability(generation),
      DISPLAY_STABILITY_CHECK_MS,
    );
    return;
  }
  displayChangeTimer = null;
  void recoverWindowsAfterStableDisplayChange(generation).catch(error => {
    log(`[WINDOW] 디스플레이 변경 후 창 위치 복구 실패: ${error}`);
  });
}

function scheduleDisplayChangeRecovery(): void {
  displayChangeGeneration++;
  const generation = displayChangeGeneration;
  displayTopologyStabilizer.begin(Date.now());
  if (displayChangeTimer) clearTimeout(displayChangeTimer);
  displayChangeTimer = setTimeout(
    () => checkDisplayTopologyStability(generation),
    DISPLAY_CHANGE_DEBOUNCE_MS,
  );
}

export function setupDisplayChangeListeners(): void {
  if (_displayListenersRegistered) return;
  _displayListenersRegistered = true;

  const handleDisplayChange = () => {
    log('[WINDOW] 디스플레이 변경 감지, 안정화 후 창 위치 복구 예약');
    scheduleDisplayChangeRecovery();
  };

  screen.on('display-added', handleDisplayChange);
  screen.on('display-removed', handleDisplayChange);
  screen.on('display-metrics-changed', handleDisplayChange);
}

function isVisibleOnScreens(x: number, y: number, width: number, height: number): boolean {
  return isWindowVisibleOnDisplays({ x, y, width, height }, screen.getAllDisplays());
}

function recoverCompletelyOffscreenWindow(
  key: WindowPositionKey,
  anchorRect: GameRect,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; recovered: boolean } {
  // 독바는 게임 내부 고정 배치이며 사용자 저장 위치를 사용하지 않습니다.
  // 게임 화면 모드 전환 중 또는 사용자가 드래그 중일 때는 중간 좌표를 화면 이탈로 오인해
  // 중앙으로 옮기거나 그 좌표를 저장하지 않습니다.
  if (gameWindowModeTransitioning || key === 'dock' || programmaticMoves.isUserDragging(key)
    || isVisibleOnScreens(x, y, width, height)) return { x, y, recovered: false };

  const targetDisplay = screen.getDisplayNearestPoint({ x: anchorRect.x, y: anchorRect.y });
  const { x: recoveredX, y: recoveredY } = centerWindowInWorkArea(width, height, targetDisplay.workArea);

  log(`[WINDOW_POS] Window ${key} is completely outside all displays (x=${x}, y=${y}). Centering window.`);
  saveUserWindowPosition(key, { x: recoveredX, y: recoveredY }, anchorRect);
  return { x: recoveredX, y: recoveredY, recovered: true };
}

function recoverCompletelyOffscreenBrowserOverlay(
  anchorRect: GameRect,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; recovered: boolean } {
  if (gameWindowModeTransitioning || programmaticMoves.isUserDragging('overlay')
    || isVisibleOnScreens(x, y, width, height)) return { x, y, recovered: false };

  const targetDisplay = screen.getDisplayNearestPoint({ x: anchorRect.x, y: anchorRect.y });
  const { x: recoveredX, y: recoveredY } = centerWindowInWorkArea(width, height, targetDisplay.workArea);

  log(`[WINDOW_POS] Browser overlay is completely outside all displays (x=${x}, y=${y}). Centering window.`);
  saveUserWindowPosition('overlay', { x: recoveredX, y: recoveredY }, anchorRect);
  return { x: recoveredX, y: recoveredY, recovered: true };
}

type ManagedWindowShowReason = 'user-open' | 'game-resync' | 'settings-apply' | 'preload';

const WINDOWS_WITH_OWN_RESIZE_HANDLE = new Set<WindowPositionKey>([
  'chatOverlay',
  'chatOverlaySub',
  'chatOverlaySub2',
  'focusedChat',
]);

function updateManagedWindowResizeHandle(
  win: BrowserWindow,
  key: WindowPositionKey,
  minWidth: number | undefined,
  minHeight: number | undefined,
): void {
  if (WINDOWS_WITH_OWN_RESIZE_HANDLE.has(key) || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('managed-window-resize-enabled', {
    minWidth: minWidth ?? 100,
    minHeight: minHeight ?? 100,
  });
}

function enableManagedWindowResizeHandle(
  win: BrowserWindow,
  key: WindowPositionKey,
  minWidth: number | undefined,
  minHeight: number | undefined,
): void {
  if (WINDOWS_WITH_OWN_RESIZE_HANDLE.has(key)) return;
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    // 로딩 중 프리셋 적용이나 새로고침 뒤에도 생성 당시 값 대신 현재 최소 크기를 사용한다.
    const [currentMinWidth, currentMinHeight] = win.getMinimumSize();
    updateManagedWindowResizeHandle(win, key, currentMinWidth || minWidth, currentMinHeight || minHeight);
  });
}

/** 전환 도중 새 창이 열리면 흔들리는 최신 rect 대신 직전 안정 게임 위치를 기준으로 둡니다. */
function getStablePlacementAnchorRect(): GameRect | null {
  if (!gameWindowModeTransitioning) return gameRect;
  const stableBounds = gameWindowModeController.getStableBounds();
  return stableBounds ? { ...stableBounds } : gameRect;
}

function createToggleableWindow(key: WindowPositionKey, callbacks?: {
  onReady?: (win: BrowserWindow) => void,
  calcPosition?: (gr: GameRect, pos: WindowPosition) => { x: number, y: number }
}, showReason: ManagedWindowShowReason = 'user-open'): boolean {
  const winCfg = windowRegistry[key];
  // 숨겨진 실패 창을 닫기 토글로 처리하면 한 번 더 눌러야 열린다. 버리고 새로 연다.
  discardRendererFailedWindow(winCfg?.ref);
  if (showReason === 'user-open' && reopenUserHiddenWindow(winCfg?.ref)) return true;
  if (!winCfg || (winCfg.ref && !winCfg.ref.isDestroyed())) {
    if (winCfg?.ref && !winCfg.ref.isDestroyed()) {
      winCfg.ref.close();
    }
    return false; // 닫힘
  }

  // 새 창이 열리므로 예약된 포커스 복구 취소 (레이스 컨디션 방지)
  focusController.cancelPendingRestore();

  // 현재 게임 창이 있는 모니터(없으면 주 모니터)의 작업 영역 확인
  const display = gameRect
    ? screen.getDisplayNearestPoint({ x: gameRect.x, y: gameRect.y })
    : screen.getPrimaryDisplay();

  const sizing = resolveManagedWindowSizing(key, winCfg.width, winCfg.height, config.load(), display.workAreaSize);
  const finalW = sizing.width;
  const finalH = sizing.height;
  // Electron frameless + transparent 창은 Windows에서 네이티브 테두리 리사이즈 핸들이 작동하지 않음
  // contentsChecker는 불투명 창이므로 transparent: false로 두어 네이티브 리사이즈 활성화
  // chatOverlay 계열은 HTML 내 자체 드래그 핸들러를 사용하므로 투명도(transparent: true)를 강제 유지
  const needsTransparent = sizing.isTransparent;
  const isPassiveOverlay = key === 'dock'
    || key === 'chatOverlay'
    || key === 'chatOverlaySub'
    || key === 'chatOverlaySub2';

  let isClosing = false;
  const win = new BrowserWindow(getStandardOptions(finalW, finalH, {
    skipTaskbar: !!winCfg.skipTaskbar,
    resizable: sizing.isResizable,
    thickFrame: sizing.isResizable,
    minWidth: sizing.minWidth,
    minHeight: sizing.minHeight,
    transparent: needsTransparent,
    backgroundColor: needsTransparent ? undefined : '#0f0e1a',
  }));
  if (sizing.isResizable) {
    win.setResizable(true);
    enableManagedWindowResizeHandle(win, key, sizing.minWidth, sizing.minHeight);
  }
  // 독은 플라이아웃 배치 공간을 포함한 큰 투명 창이므로, 로딩 전부터 빈 영역의 입력을
  // 게임에 전달합니다. renderer가 실제 독 패널 위에서만 입력을 다시 활성화합니다.
  if (key === 'dock') {
    setWindowMouseMode(win,true,{ forward: true });
  }
  winCfg.ref = win;
  if(key==='profiles') {centeredProfileWindows.add(win);profileWindowShowReasons.set(win,showReason);}
  // 창 생성 시 Windows가 기본 위치에 배치하면서 move 이벤트가 발생하므로,
  // ready-to-show에서 올바른 위치를 설정하기 전까지 위치 저장을 차단합니다.
  // 로딩 시간이 200ms를 넘을 수 있으므로 시간 기반 가드로 처리하면 안 됩니다.
  let isInitialPositionApplied = false;
  pendingManagedWindowLayouts.set(win, null);
  focusController.attach(win);
  if (key === 'settings') {
    win.webContents.on('did-start-loading', () => { readySettingsContents = null; });
  }
  win.loadFile(path.join(__dirname, '..', winCfg.html));
  win.on('close', () => {
    // Draft protection can cancel close while the editor remains usable.
    if (key!=='profiles' && key!=='pinnedNote') isClosing = true;
  });
  // 초안 차단(beforeunload)은 종료 승인 뒤에만 해제한다. 승인은 main의 종료 경로에서
  // confirmProfileEditorsShutdown(profileEditorWindows.ts)이 사용자 확인을 받은 경우에만 설정된다.
  if (key==='profiles' || key==='pinnedNote') win.webContents.on('will-prevent-unload',event=>{
    if (appState.isQuitting) event.preventDefault();
  });

  win.on('resize', () => {
    if (isClosing || contentsWindowCollapse.isTemporarySize(win)) return;
    const b = win.getBounds();
    const sizePatch = createManagedWindowSizePatch(key, b.width, b.height, config.load().managedWindowSizes);
    if (sizePatch) config.save(sizePatch);
  });

  // 최초 렌더링 뒤 한 번만 배치·표시합니다. reload/DevTools 연결 등으로
  // ready-to-show가 다시 발생해도 show/showInactive를 반복하지 않습니다.
  const finishInitialShow = (profilePosition?:ScreenPosition) => {
    if(isClosing || win.isDestroyed())return;
    const placementAnchor = getStablePlacementAnchorRect();
    if(profilePosition) {
      setProgrammaticMove(key,profilePosition.x,profilePosition.y);win.setPosition(profilePosition.x,profilePosition.y);
    } else if (placementAnchor) {
      let { x, y } = resolveManagedWindowPosition(key, placementAnchor, winCfg, callbacks?.calcPosition);

      // 채팅 오버레이 창(Main/Sub1/Sub2)의 경우
      if (key === 'chatOverlay' || key === 'chatOverlaySub' || key === 'chatOverlaySub2') {
        const hasSavedPos = config.hasStoredPosition(key as WindowPositionKey);
        const positionConfig = config.load();
        const hasFixedPos = positionConfig.followGameWindow === false
          && !!positionConfig.fixedWindowPositions?.[key];

        // 사용자가 수동 드래그하여 저장한 위치가 없을 때(최초 오픈)만 게임창 내부 범위로 강제 클램핑 처리
        if (!hasSavedPos && !hasFixedPos) {
          const minY = placementAnchor.y;
          const maxY = Math.max(minY, placementAnchor.y + placementAnchor.height - finalH);
          y = Math.max(minY, Math.min(y, maxY));

          const minX = placementAnchor.x;
          const maxX = Math.max(minX, placementAnchor.x + placementAnchor.width - finalW);
          x = Math.max(minX, Math.min(x, maxX));
        }
      }

      // 숙제 체크리스트를 포함한 모든 보조 창에 동일한 완전 이탈 복구 규칙을 적용합니다.
      // 일부만 화면에 걸친 상태라면 isVisibleOnScreens가 true이므로 사용자 위치를 유지합니다.
      ({ x, y } = recoverCompletelyOffscreenWindow(key, placementAnchor, x, y, finalW, finalH));

      setProgrammaticMove(key, x, y);
      win.setPosition(x, y);
    } else {
      const { x, y } = resolveFallbackWindowPosition(finalW, finalH);
      setProgrammaticMove(key, x, y);
      win.setPosition(x, y);
    }
    const restorePendingLayout = pendingManagedWindowLayouts.get(win);
    pendingManagedWindowLayouts.delete(win);
    restorePendingLayout?.();
    isInitialPositionApplied = true;
    win.webContents.send('config-data', config.load());
    if (callbacks?.onReady || winCfg.onOpen) (callbacks?.onReady || winCfg.onOpen)!(win);
    const effectiveShowReason=key==='profiles' ? profileWindowShowReasons.get(win) || showReason : showReason;
    const shouldShowPreloadedDock = effectiveShowReason === 'preload' && key === 'dock' && isDockVisible;
    let showMethod = 'preload-hidden';
    if (effectiveShowReason === 'user-open' && !isPassiveOverlay) {
      showWindowUnlessHidden(win, true);
      showMethod = 'show';
    } else if (effectiveShowReason !== 'preload' || shouldShowPreloadedDock) {
      showWindowUnlessHidden(win);
      showMethod = 'showInactive';
    }
    log(`[WINDOW_SHOW] ${key} reason=${effectiveShowReason} method=${showMethod}`);
    sendActiveWindowsStatus();
    if (SHOULD_AUTO_OPEN_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  };
  win.once('ready-to-show', () => {
    if(key==='profiles')void resolveProfileWindowPosition(win).then(finishInitialShow);
    else finishInitialShow();
  });
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('config-data', config.load());
    if (key === 'chatOverlay') {
      win.webContents.send('chat-overlay-mode', 'main');
    } else if (key === 'chatOverlaySub') {
      win.webContents.send('chat-overlay-mode', 'sub1');
    } else if (key === 'chatOverlaySub2') {
      win.webContents.send('chat-overlay-mode', 'sub2');
    } else if (key === 'settings') {
      import('./updater').then(mod => {
        const info = mod.getCurrentStatus();
        if (info && win && !win.isDestroyed()) {
          win.webContents.send('update-status', info);
        }
      });
    }
  });
  attachWindowMovePersistence(win, {
    key,
    beforeSaveDrag: () => snapUserWindow(key, win),
    tracker: programmaticMoves,
    canSave: () => !isClosing && isInitialPositionApplied && !!gameRect && !gameWindowModeTransitioning,
    savePosition: b => {
      if (gameRect) saveUserWindowPosition(key, { x: b.x, y: b.y }, gameRect);
    },
  });
  win.on('closed', () => {
    if (config.hasPending()) {
      config.saveImmediate();
    }
    if (winCfg.onClose) winCfg.onClose();
    winCfg.ref = null;
    sendActiveWindowsStatus();

    // 창이 renderer-ready를 보내기 전에 닫히면 pending 항목이 남아
    // 다음 오픈 시 잘못 자동 선택될 수 있으므로 정리한다.
    if (key === 'coefficientCalculator') pendingCoefficientItem = null;
    if (key === 'evolutionCalculator') pendingEvolutionItem = null;
    if (key === 'settings') {
      pendingSettingsTab = null;
      readySettingsContents = null;
    }

    // 창이 닫히면 앱 종료·hideAll·게임 미추적 상태를 확인한 뒤 게임 포커스를 복구합니다.
    focusController.scheduleRestore();
  });
  return true; // 열림
}

export function toggleSettingsWindow(tabId?: string): void {
  if (tabId === 'trade' || tabId === 'gallery') {
    if (!showExistingManagedWindow(tabId)) {
      if (tabId === 'trade') toggleTradeWindow();
      else toggleGalleryWindow();
    }
    const contents = windowRegistry[tabId].ref?.webContents;
    if (contents?.isLoadingMainFrame()) contents.once('did-finish-load', () => contents.send('open-monitor-settings'));
    else contents?.send('open-monitor-settings');
    return;
  }
  if (tabId === 'memo' || tabId === 'pinned-note') {
    if (!showExistingManagedWindow('pinnedNote')) togglePinnedNoteWindow();
    return;
  }
  if (tabId === 'alarm-log' || tabId === 'sound:log') {
    if (!showExistingManagedWindow('alarmHistory')) toggleAlarmHistoryWindow();
    return;
  }
  if (areAllWindowsHidden()) restoreUserHiddenWindows();
  const winCfg = windowRegistry['settings'];
  discardRendererFailedWindow(winCfg.ref);
  if (winCfg.ref) userWindowVisibility.allowExplicitOpen(winCfg.ref);
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    showWindowUnlessHidden(winCfg.ref, true);
    if (userWindowVisibility.canShow(winCfg.ref)) winCfg.ref.focus();
    import('./updater').then(mod => {
      const info = mod.getCurrentStatus();
      if (info && winCfg.ref && !winCfg.ref.isDestroyed()) {
        winCfg.ref.webContents.send('update-status', info);
      }
    });
    if (tabId) {
      // loadFile이 끝났더라도 수신 리스너 등록 신호를 받기 전에는 마지막 목적지를 보관한다.
      if (readySettingsContents !== winCfg.ref.webContents) {
        pendingSettingsTab = tabId;
      } else {
        winCfg.ref.webContents.send('open-settings-tab', tabId);
        pendingSettingsTab = null;
      }
    }
    return;
  }
  pendingSettingsTab = tabId || null;
  createToggleableWindow('settings', {
    onReady: (win) => {
      import('./updater').then(mod => {
        const info = mod.getCurrentStatus();
        if (info && win && !win.isDestroyed()) {
          win.webContents.send('update-status', info);
        }
      });
    }
  });
}
export function togglePinnedNoteWindow(): boolean {
  if (minimizedPinnedNote===windowRegistry.pinnedNote.ref && minimizedPinnedNote && !minimizedPinnedNote.isDestroyed()) {
    minimizedPinnedNote=null;
    if (showExistingManagedWindow('pinnedNote')) return true;
  }
  return createToggleableWindow('pinnedNote');
}
export function toggleAlarmHistoryWindow(): boolean { return createToggleableWindow('alarmHistory'); }
export function toggleGalleryWindow(): boolean {
  return createToggleableWindow('gallery', {
    onReady: (win) => { gallery.updateWindows(null, win, null); if (onOverlayReady) onOverlayReady(); }
  });
}
export function toggleHuntingPathSimulatorWindow(): boolean { return createToggleableWindow('huntingPathSimulator'); }
export function toggleLuminaCorridorWindow(): boolean { return createToggleableWindow('luminaCorridor'); }
export function toggleAbbreviationWindow(): boolean { return createToggleableWindow('abbreviation'); }
export function toggleEquipmentDicWindow(): boolean { return createToggleableWindow('equipmentDic'); }
export function toggleBuffsWindow(): boolean { return createToggleableWindow('buffs'); }
export function toggleBossSettingsWindow(): boolean {
  return createToggleableWindow('bossSettings', {
    onReady: (win) => {
      const bossTimes: Record<string, string[]> = {};
      const bosses = ['골론', '파멸의 기원', '스페르첸드', '골모답', '아칸', '혼란한 대지'];
      bosses.forEach(name => { bossTimes[name] = bossNotifier.getBossTimes(name); });
      win.webContents.send('boss-times-data', bossTimes);
    }
  });
}
export function toggleEtaRankingWindow(): boolean { return createToggleableWindow('etaRanking'); }
export function toggleTradeWindow(): boolean {
  return createToggleableWindow('trade', {
    onReady: (win) => { trade.updateWindows(null, win); }
  });
}

/** renderer 실패 창 교체 계약.
 * 화면 프로세스 종료·로드 실패로 rendererHealthGuard가 숨긴 창은 참조가 남아 있어도
 * 사용자가 볼 수 없다. 이런 창을 '이미 열린 창'으로 재사용하면 설정 바로가기·사이드바 토글·
 * 게임 재감지의 프로필 자동 열기·게임 종료 안내가 아무것도 표시하지 않거나 두 번 눌러야 열린다.
 * 따라서 기존 창을 재사용하는 모든 진입점은 먼저 이 함수로 실패 창을 버리고 새로 만든다.
 * 일시적인 무응답 창은 'responsive'로 스스로 회복하고 초안도 남아 있으므로 교체하지 않는다(needsRendererReplacement).
 * destroy()는 beforeunload/will-prevent-unload를 거치지 않으므로 초안 보호가 교체를 막지 않으며,
 * 'closed'가 동기 발생해 레지스트리 참조도 즉시 비워진다. 회귀: check-window-visibility.ts. */
function discardRendererFailedWindow(win: BrowserWindow | null | undefined): boolean {
  if (!win || win.isDestroyed() || !needsRendererReplacement(win)) return false;
  log(`[RENDERER_HEALTH] 실패한 창을 새 창으로 교체합니다. id=${win.id}`);
  win.destroy();
  return true;
}

/** 이미 열린 관리 창을 전면에 표시합니다. 열려 있지 않으면(또는 renderer 실패로 버렸으면) false를 반환합니다. */
function showExistingManagedWindow(key: string): boolean {
  const win = windowRegistry[key]?.ref;
  if (!win || win.isDestroyed() || discardRendererFailedWindow(win)) return false;
  reopenUserHiddenWindow(win);
  showWindowUnlessHidden(win, true);
  if (userWindowVisibility.canShow(win)) win.focus();
  return true;
}

/** 이미 열린 관리 창으로 데이터를 전달하고 전면에 표시합니다. */
function sendToExistingManagedWindow(key: string, channel: string, payload: unknown): boolean {
  const win = windowRegistry[key]?.ref;
  if (!win || win.isDestroyed() || discardRendererFailedWindow(win)) return false;
  reopenUserHiddenWindow(win);
  win.webContents.send(channel, payload);
  showWindowUnlessHidden(win, true);
  if (userWindowVisibility.canShow(win)) win.focus();
  return true;
}

export function toggleCoefficientCalculatorWindow(): boolean { return createToggleableWindow('coefficientCalculator'); }
export function openCoefficientCalculatorWindow(): void {
  if (!showExistingManagedWindow('coefficientCalculator')) createToggleableWindow('coefficientCalculator');
}
export function sendEquipmentToCoefficient(item: EquipmentDictionaryItem): void {
  if (sendToExistingManagedWindow('coefficientCalculator', 'auto-select-equipment', item)) return;
  pendingCoefficientItem = item;
  openCoefficientCalculatorWindow();
}
export function sendEquipmentToEvolution(item: EvolutionCalculatorSelection): void {
  if (sendToExistingManagedWindow('evolutionCalculator', 'auto-select-evolution', item)) return;
  pendingEvolutionItem = item;
  openEvolutionCalculatorWindow();
}
export function handleRendererReady(windowKey: string, webContents: WebContents): void {
  // ready 신호는 우리가 소유한 창(레지스트리 ref)에서 온 것만 신뢰한다.
  // 임의 렌더러가 windowKey를 위조해 pending payload를 가로채는 것을 방지.
  const winCfg = windowRegistry[windowKey];
  if (!winCfg || !winCfg.ref || winCfg.ref.isDestroyed() || winCfg.ref.webContents !== webContents) return;

  if (windowKey === 'coefficientCalculator' && pendingCoefficientItem) {
    winCfg.ref.webContents.send('auto-select-equipment', pendingCoefficientItem);
    pendingCoefficientItem = null;
  } else if (windowKey === 'evolutionCalculator' && pendingEvolutionItem) {
    winCfg.ref.webContents.send('auto-select-evolution', pendingEvolutionItem);
    pendingEvolutionItem = null;
  } else if (windowKey === 'settings') {
    readySettingsContents = webContents;
    import('./updater').then(mod => {
      const info = mod.getCurrentStatus();
      if (info && winCfg.ref && !winCfg.ref.isDestroyed()) {
        winCfg.ref.webContents.send('update-status', info);
      }
    });
  }
  if (windowKey === 'settings' && pendingSettingsTab) {
    winCfg.ref.webContents.send('open-settings-tab', pendingSettingsTab);
    pendingSettingsTab = null;
  }
}
export function toggleFocusedChatWindow(): boolean { return createToggleableWindow('focusedChat'); }
export function toggleEvolutionCalculatorWindow(): boolean { return createToggleableWindow('evolutionCalculator'); }
export function openEvolutionCalculatorWindow(): void {
  if (!showExistingManagedWindow('evolutionCalculator')) createToggleableWindow('evolutionCalculator');
}
export function toggleThesisCoreCalculatorWindow(): boolean { return createToggleableWindow('thesisCoreCalculator'); }
export function openThesisCoreCalculatorWindow(): void {
  if (!showExistingManagedWindow('thesisCoreCalculator')) createToggleableWindow('thesisCoreCalculator');
}
export function toggleMagicStoneCalculatorWindow(): boolean { return createToggleableWindow('magicStoneCalculator'); }
export function toggleHuntingExpCalculatorWindow(): boolean { return createToggleableWindow('huntingExpCalculator'); }
export function toggleRelicCalculatorWindow(): boolean { return createToggleableWindow('relicCalculator'); }
export function toggleEquipmentSimulatorWindow(): boolean { return createToggleableWindow('equipmentSimulator'); }
export function toggleCustomAlertWindow(): boolean { return createToggleableWindow('customAlert'); }
export function toggleQteChallengeWindow(): boolean { return createToggleableWindow('qteChallenge'); }
export function toggleUniformColorWindow(): void {
  discardRendererFailedWindow(windowRegistry.uniformColor.ref);
  if (reopenUserHiddenWindow(windowRegistry.uniformColor.ref)) return;
  const winCfg = windowRegistry['uniformColor'];
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.close();
    return;
  }

  // 1. 독립 창 생성 및 로드
  const display = gameRect
    ? screen.getDisplayNearestPoint({ x: gameRect.x, y: gameRect.y })
    : screen.getPrimaryDisplay();
  const sizing = resolveManagedWindowSizing('uniformColor', winCfg.width, winCfg.height, config.load(), display.workAreaSize);
  const win = new BrowserWindow(getStandardOptions(sizing.width, sizing.height, {
    resizable: sizing.isResizable,
    thickFrame: sizing.isResizable,
  }));
  enableManagedWindowResizeHandle(win, 'uniformColor', sizing.minWidth, sizing.minHeight);
  winCfg.ref = win;
  focusController.attach(win);
  win.loadFile(path.join(__dirname, '..', winCfg.html));

  // 제복 도구 계약: 손잡이·프리셋·작은 작업 영역으로 창 크기가 바뀌어도 외부 view는
  // 헤더와 푸터(크기 손잡이)를 덮지 않는다. 원본 페이지의 고정 높이보다 작을 때는
  // 본문을 스크롤해 마지막 색상 선택란까지 접근한다. 외부 페이지 내용/선택은 유지한다.
  // 회귀: check-embedded-tools.ts의 실제 생성/preload/크기 IPC/native view/CSS 검사.
  uniformColorTool = new EmbeddedWebTool(win, {
    url: 'https://twsnowflower.github.io/uniform_color/spin.html',
    preloadPath: path.join(__dirname, '..', 'overlay-view-preload.js'),
    headerHeight: 56,
    footerHeight: 28,
    followWindowResize: true,
    css: 'html { overflow-y: auto !important; } body { overflow: visible !important; margin-top: -79px !important; margin-left: 0px !important; background: #0f121e !important; }',
  });

  let isInitialPositionApplied = false;
  let isClosing = false;
  win.on('close', () => { isClosing = true; });
  win.on('resize', () => {
    if (isClosing) return;
    const bounds = win.getBounds();
    const sizePatch = createManagedWindowSizePatch(
      'uniformColor',
      bounds.width,
      bounds.height,
      config.load().managedWindowSizes,
    );
    if (sizePatch) config.save(sizePatch);
  });

  win.once('ready-to-show', () => {
    const placementAnchor = getStablePlacementAnchorRect();
    if (placementAnchor) {
      let { x, y } = resolveManagedWindowPosition('uniformColor', placementAnchor, winCfg);
      ({ x, y } = recoverCompletelyOffscreenWindow('uniformColor', placementAnchor, x, y, sizing.width, sizing.height));
      setProgrammaticMove('uniformColor', x, y);
      win.setPosition(x, y);
    } else {
      const { x, y } = resolveFallbackWindowPosition(sizing.width, sizing.height);
      setProgrammaticMove('uniformColor', x, y);
      win.setPosition(x, y);
    }
    isInitialPositionApplied = true;
    if (SHOULD_AUTO_OPEN_DEVTOOLS) {
      win.webContents.openDevTools({ mode: 'detach' });
      uniformColorTool?.openDevTools();
    }
    showWindowUnlessHidden(win, true);
  });

  attachWindowMovePersistence(win, {
    key: 'uniformColor',
    beforeSaveDrag: () => snapUserWindow('uniformColor', win),
    tracker: programmaticMoves,
    canSave: () => !isClosing && isInitialPositionApplied && !!gameRect && !gameWindowModeTransitioning,
    savePosition: b => {
      if (gameRect) saveUserWindowPosition('uniformColor', { x: b.x, y: b.y }, gameRect);
    },
  });

  win.on('closed', () => {
    uniformColorTool?.dispose();
    uniformColorTool = null;
    winCfg.ref = null;

    focusController.scheduleRestore();
  });
}

export function toggleSwordEnhanceWindow(): void {
  discardRendererFailedWindow(windowRegistry.swordEnhance.ref);
  if (reopenUserHiddenWindow(windowRegistry.swordEnhance.ref)) return;
  const winCfg = windowRegistry.swordEnhance;
  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.close();
    return;
  }

  const display = gameRect
    ? screen.getDisplayNearestPoint({ x: gameRect.x, y: gameRect.y })
    : screen.getPrimaryDisplay();
  const sizing = resolveManagedWindowSizing('swordEnhance', winCfg.width, winCfg.height, config.load(), display.workAreaSize);
  const win = new BrowserWindow(getStandardOptions(sizing.width, sizing.height, {
    resizable: sizing.isResizable,
    thickFrame: sizing.isResizable,
    minWidth: sizing.minWidth,
    minHeight: sizing.minHeight,
  }));
  enableManagedWindowResizeHandle(win, 'swordEnhance', sizing.minWidth, sizing.minHeight);
  winCfg.ref = win;
  focusController.attach(win);
  win.loadFile(path.join(__dirname, '..', winCfg.html));

  swordEnhanceTool = new EmbeddedWebTool(win, {
    url: 'https://twliker.github.io/tw-sword-enhance/',
    preloadPath: path.join(__dirname, '..', 'overlay-view-preload.js'),
    headerHeight: 56,
    footerHeight: 28,
    followWindowResize: true,
  });

  let isInitialPositionApplied = false;
  let isClosing = false;
  win.on('close', () => { isClosing = true; });
  win.on('resize', () => {
    if (isClosing) return;
    const bounds = win.getBounds();
    const sizePatch = createManagedWindowSizePatch(
      'swordEnhance',
      bounds.width,
      bounds.height,
      config.load().managedWindowSizes,
    );
    if (sizePatch) config.save(sizePatch);
  });

  win.once('ready-to-show', () => {
    const placementAnchor = getStablePlacementAnchorRect();
    if (placementAnchor) {
      let { x, y } = resolveManagedWindowPosition('swordEnhance', placementAnchor, winCfg);
      ({ x, y } = recoverCompletelyOffscreenWindow('swordEnhance', placementAnchor, x, y, sizing.width, sizing.height));
      setProgrammaticMove('swordEnhance', x, y);
      win.setPosition(x, y);
    } else {
      const { x, y } = resolveFallbackWindowPosition(sizing.width, sizing.height);
      setProgrammaticMove('swordEnhance', x, y);
      win.setPosition(x, y);
    }
    isInitialPositionApplied = true;
    if (SHOULD_AUTO_OPEN_DEVTOOLS) {
      win.webContents.openDevTools({ mode: 'detach' });
      swordEnhanceTool?.openDevTools();
    }
    showWindowUnlessHidden(win, true);
  });

  attachWindowMovePersistence(win, {
    key: 'swordEnhance',
    beforeSaveDrag: () => snapUserWindow('swordEnhance', win),
    tracker: programmaticMoves,
    canSave: () => !isClosing && isInitialPositionApplied && !!gameRect && !gameWindowModeTransitioning,
    savePosition: bounds => {
      if (gameRect) saveUserWindowPosition('swordEnhance', { x: bounds.x, y: bounds.y }, gameRect);
    },
  });

  win.on('closed', () => {
    swordEnhanceTool?.dispose();
    swordEnhanceTool = null;
    winCfg.ref = null;

    focusController.scheduleRestore();
  });
}

export function toggleShoutHistoryWindow(): boolean { return createToggleableWindow('shoutHistory'); }
export function toggleDiaryWindow(): boolean { return createToggleableWindow('diary'); }
/** 프로필 선택/관리 창은 표시 전에 최신 게임 HWND 좌표를 DIP로 바꿔 중앙에 놓는다.
 * 저장 위치/고정 배치보다 열기 시 중앙을 우선하며, 사용자가 직접 옮기면 기존 이동 정책을 따른다.
 * 게임이 없거나 최소화되면 기존 모니터 중앙 fallback을 사용하고 게임을 복원하지 않는다.
 * 회귀: check-profile-windows.ts, check-profile-placement.ts, check-window-visibility.ts. */
async function resolveProfileWindowPosition(win:BrowserWindow):Promise<ScreenPosition | undefined> {
  let anchor=getStablePlacementAnchorRect();
  try {
    if(typeof tracker.queryGameRect==='function') {
      const current=await tracker.queryGameRect();
      if(current && 'x' in current)anchor=screen.screenToDipRect(null,current);
      else if(current===null || current && 'notRunning' in current)anchor=null;
    }
  } catch(error) {log(`[PROFILE] 선택창 게임 좌표 조회 실패, 기존 배치 기준 사용: ${String(error)}`);}
  if(win.isDestroyed())return;
  const bounds=win.getBounds();
  return anchor ? centerWindowOverGame(bounds.width,bounds.height,anchor,screen.getDisplayMatching(anchor).workArea)
    : resolveFallbackWindowPosition(bounds.width,bounds.height);
}
export function toggleProfilesWindow(): boolean {
  const win=windowRegistry.profiles.ref;
  if(win && !win.isDestroyed() && (areAllWindowsHidden() || userWindowVisibility.owns(win) && !win.isVisible())) {
    openProfilesWindow();return true;
  }
  return createToggleableWindow('profiles');
}
export function openProfilesWindow(reason:'user-open' | 'game-resync'='user-open'): void {
  discardRendererFailedWindow(windowRegistry.profiles.ref);
  const win=windowRegistry.profiles.ref;
  if (win && !win.isDestroyed()) {
    if (reason==='user-open' && win.isVisible() && !win.isMinimized() && !areAllWindowsHidden()) {
      showWindowUnlessHidden(win,true);
      return;
    }
    centeredProfileWindows.add(win);profileWindowShowReasons.set(win,reason);
    if(pendingManagedWindowLayouts.has(win)) {
      if(reason==='user-open')reopenUserHiddenWindow(win);
      return;
    }
    const request=Symbol('profile-placement');pendingProfilePlacements.set(win,request);
    // 명시적 열기의 숨김 해제는 요청 시 수행한다. 좌표 조회 뒤에 해제하면 그사이 새로 누른
    // 전체 숨김까지 늦은 응답이 되돌린다. 위치 준비 중 이 창의 자동 복원/빈 화면 표시는 보류한다.
    if(reason==='user-open')reopenUserHiddenWindow(win);
    void resolveProfileWindowPosition(win).then(position=>{
      if(win.isDestroyed() || windowRegistry.profiles.ref!==win || pendingProfilePlacements.get(win)!==request)return;
      pendingProfilePlacements.delete(win);
      if(position && centeredProfileWindows.has(win)) {setProgrammaticMove('profiles',position.x,position.y);win.setPosition(position.x,position.y);}
      if (reason==='user-open' && win.isMinimized() && userWindowVisibility.canShow(win) && !hasRendererFailure(win)) win.restore();
      showWindowUnlessHidden(win,reason==='user-open');
    });
    return;
  }
  createToggleableWindow('profiles',undefined,reason);
}
export function closeProfilesWindow(): void { windowRegistry.profiles.ref?.close(); }

/** 종료로 창을 숨기기 전에 입력을 확인한다. 취소하면 같은 창과 초안을 계속 사용한다.
 * purpose는 profileEditorWindows.confirmProfileEditorsShutdown과 같은 의미다. 필수 업데이트는
 * 입력 잠금을 풀고 창을 보여 준 뒤 저장할 기회를 한 번 안내하고 진행한다.
 * 회귀: check-profile-windows.ts. */
export async function confirmProfileWindowShutdown(purpose:ExitPurpose='quit'):Promise<boolean> {
  const win=windowRegistry.profiles.ref;
  if (!win || win.isDestroyed()) return true;
  const text=exitDialogText(purpose);
  let approved=false;
  const closeCrashedWindow=()=>{
    if (win.isDestroyed()) return true;
    if (!win.webContents.isCrashed()) return false;
    win.destroy();return true;
  };
  try {
    if (closeCrashedWindow()) return true;
    const result=await runProfileWindowScript(win,`window.profileShutdown?.prepare(${Date.now()+PROFILE_WINDOW_TIMEOUT_MS})`);
    if (win.isDestroyed()) return true;
    if (result==='ready' || (result===undefined && win.webContents.isLoading())) {
      approved=true;
      return true;
    }
    const dirty=result==='dirty';
    if (purpose==='mandatory-update') {
      await runProfileWindowScript(win,'window.profileShutdown?.cancel()').catch(()=>undefined);
      if (!win.isDestroyed()) {win.show();win.focus();}
      await dialog.showMessageBox({type:'warning',title:text.title,message:MANDATORY_UPDATE_RESTART_MESSAGE,
        detail:mandatoryUpdateSaveDetail('‘프로필 관리’'),buttons:[MANDATORY_UPDATE_RESTART_BUTTON],defaultId:0,cancelId:0});
      approved=true;
      return true;
    }
    const options:Electron.MessageBoxOptions=dirty ? {
      type:'question',title:text.title,message:text.dirtyMessage,
      detail:['저장하지 않은 프로필 이름과 서버 설정이 있습니다.',text.dirtyHint].filter(Boolean).join('\n'),
      buttons:['계속 사용',text.discardButton],defaultId:0,cancelId:0,
    } : {
      type:'info',title:text.title,message:`프로필 ${text.busySuffix}`,
      buttons:['확인'],defaultId:0,cancelId:0,
    };
    // 업데이트 잠금 화면이 창을 숨긴 상태일 수 있어 업데이트 확인은 창을 다시 보여 준 뒤 묻는다.
    if (purpose!=='quit' && !win.isVisible()) win.show();
    const answer=await (win.isVisible() ? dialog.showMessageBox(win,options) : dialog.showMessageBox(options));
    if (!dirty || answer.response!==1) return false;
    if (!win.isDestroyed()) {
      try {await runProfileWindowScript(win,'window.profileShutdown?.approve()');}
      catch {if (!win.isDestroyed()) win.destroy();}
    }
    approved=true;
    return true;
  } catch (error) {
    if (closeCrashedWindow()) return true;
    log('[PROFILE] 종료 확인 실패: '+String(error));
    // 필수 업데이트는 응답하지 않는 창 때문에 멈추지 않는다.
    const answer=purpose==='mandatory-update' ? {response:1} : await dialog.showMessageBox({
      type:'warning',title:text.title,message:'프로필 관리 창이 응답하지 않습니다.',
      detail:purpose==='quit' ? '지금 종료하면 프로필 관리 창의 저장하지 않은 입력을 잃을 수 있습니다.'
        : '지금 앱을 다시 시작하면 프로필 관리 창의 저장하지 않은 입력을 잃을 수 있습니다.',
      buttons:['계속 사용',text.proceedButton],defaultId:0,cancelId:0,
    }).catch(dialogError=>{
      log('[PROFILE] 종료 대화상자 표시 실패: '+String(dialogError));
      return null;
    });
    if (answer?.response!==1) return false;
    if (!win.isDestroyed()) win.destroy();
    approved=true;
    return true;
  } finally {
    if (!approved && !win.isDestroyed()) {
      void runProfileWindowScript(win,'window.profileShutdown?.cancel()').catch(()=>{ /* 창이 닫혔거나 응답하지 않는다. */ });
    }
  }
}
/** 승인한 종료·업데이트가 실제로 진행되지 않았을 때(설치 실패 등) 프로필 관리 창의 입력 잠금을 푼다. */
export async function releaseProfileWindowAfterCancelledExit():Promise<void> {
  const win=windowRegistry.profiles.ref;
  if (!win || win.isDestroyed()) return;
  await runProfileWindowScript(win,'window.profileShutdown?.cancel()').catch(()=>undefined);
}
export function openScamDetectorWindow(): boolean {
  // 새 대화의 자동 열기는 전체 숨김을 해제하지 않는다. 세션 기록은 계속된다.
  if (areAllWindowsHidden()) return false;
  const winCfg = windowRegistry['scamDetector'];
  discardRendererFailedWindow(winCfg?.ref);
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    showWindowUnlessHidden(winCfg.ref, true);
    if (userWindowVisibility.canShow(winCfg.ref)) winCfg.ref.focus();
    return true;
  }
  return createToggleableWindow('scamDetector');
}

export function toggleScamDetectorWindow(): boolean { return createToggleableWindow('scamDetector'); }
export function toggleBuffTimerWindow(): boolean { return createToggleableWindow('buffTimer'); }
export function toggleXpHudWindow(): boolean { return createToggleableWindow('xpHud'); }
export function toggleSienaAuraWindow(): boolean { return createToggleableWindow('sienaAura'); }
export function toggleWordAlarmWindow(): boolean { return createToggleableWindow('wordAlarm'); }
export function toggleDiscordAlarmWindow(): boolean { return createToggleableWindow('discordAlarm'); }
export function toggleChatOverlayWindow(): boolean {
  if (reopenUserHiddenWindow(windowRegistry.chatOverlay.ref)) return true;
  isChatOverlayVisible = !isChatOverlayVisible;
  config.save({ chatOverlayEnabled: isChatOverlayVisible });

  const updated = { ...config.load(), chatOverlayEnabled: isChatOverlayVisible };
  const dockCfg = windowRegistry['dock'];
  [mainWindow, dockCfg?.ref].forEach(win => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('config-data', updated);
    }
  });

  const chatWinCfg = windowRegistry['chatOverlay'];
  const subWinCfg = windowRegistry['chatOverlaySub'];
  const sub2WinCfg = windowRegistry['chatOverlaySub2'];

  if (isChatOverlayVisible) {
    if (!chatWinCfg.ref || chatWinCfg.ref.isDestroyed()) {
      createToggleableWindow('chatOverlay');
    }

    // Main 창이 켜질 때, 설정에 저장되어 있던 활성화 상태에 따라 sub1, sub2도 복원
    const cfg = config.load();
    if (cfg.chatOverlaySubEnabled) {
      isChatOverlaySubVisible = true;
      if (!subWinCfg.ref || subWinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub');
      }
    }
    if (cfg.chatOverlaySub2Enabled) {
      isChatOverlaySub2Visible = true;
      if (!sub2WinCfg.ref || sub2WinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub2');
      }
    }
  } else {
    // 꺼질 때는 Main 및 모든 서브 창 닫기
    if (chatWinCfg.ref && !chatWinCfg.ref.isDestroyed()) {
      chatWinCfg.ref.close();
    }
    if (subWinCfg.ref && !subWinCfg.ref.isDestroyed()) {
      subWinCfg.ref.close();
    }
    if (sub2WinCfg.ref && !sub2WinCfg.ref.isDestroyed()) {
      sub2WinCfg.ref.close();
    }
  }
  return isChatOverlayVisible;
}

export function broadcastConfig(): void {
  const cfg = config.load();
  const dockCfg = windowRegistry['dock'];
  const chatWin = windowRegistry['chatOverlay'];
  const sub1Win = windowRegistry['chatOverlaySub'];
  const sub2Win = windowRegistry['chatOverlaySub2'];

  [mainWindow, dockCfg?.ref, chatWin?.ref, sub1Win?.ref, sub2Win?.ref].forEach(win => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('config-data', cfg);
    }
  });
}

export function toggleSubWindow(subNum: 1 | 2): void {
  if (reopenUserHiddenWindow(windowRegistry[subNum === 1 ? 'chatOverlaySub' : 'chatOverlaySub2'].ref)) return;
  if (subNum === 1) {
    const winCfg = windowRegistry['chatOverlaySub'];
    if (!isChatOverlaySubVisible) {
      isChatOverlaySubVisible = true;
      config.saveImmediate({ chatOverlaySubEnabled: true });
      if (!winCfg.ref || winCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub');
      }
    } else {
      isChatOverlaySubVisible = false;
      config.saveImmediate({ chatOverlaySubEnabled: false });
      if (winCfg.ref && !winCfg.ref.isDestroyed()) {
        winCfg.ref.close();
      }
    }
    broadcastConfig();
  } else if (subNum === 2) {
    const winCfg = windowRegistry['chatOverlaySub2'];
    if (!isChatOverlaySub2Visible) {
      isChatOverlaySub2Visible = true;
      config.saveImmediate({ chatOverlaySub2Enabled: true });
      if (!winCfg.ref || winCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub2');
      }
    } else {
      isChatOverlaySub2Visible = false;
      config.saveImmediate({ chatOverlaySub2Enabled: false });
      if (winCfg.ref && !winCfg.ref.isDestroyed()) {
        winCfg.ref.close();
      }
    }
    broadcastConfig();
  }
}

let isDockVisible = false;
export function toggleDockWindow(): void {
  const cfg = config.load();
  if (cfg.sidebarPosition !== 'dock' && cfg.sidebarPosition !== 'dock-top') return;

  if (areAllWindowsHidden()) { restoreUserHiddenWindows(); return; }
  if (windowRegistry.dock.ref) userWindowVisibility.allowExplicitOpen(windowRegistry.dock.ref);

  const winCfg = windowRegistry['dock'];
  discardRendererFailedWindow(winCfg.ref);
  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    const isPreloading = winCfg.ref.webContents.isLoadingMainFrame();
    if (winCfg.ref.isVisible() || (isPreloading && isDockVisible)) {
      isDockVisible = false;
      // 독은 단축키로 자주 토글되므로 renderer를 파괴하지 않고 숨겨 즉시 재사용합니다.
      if (winCfg.ref.isVisible()) winCfg.ref.hide();
    } else {
      isDockVisible = true;
      if (gameRect) {
        const { x, y } = winCfg.calcPosition!(gameRect, winCfg.pos);
        if (isValidCoordinate(x) && isValidCoordinate(y)) {
          setProgrammaticMove('dock', x, y);
          winCfg.ref.setPosition(x, y);
        }
      }
      // 위치를 먼저 확정한 뒤 기존 renderer를 표시해 재생성 지연과 화면 점프를 없앱니다.
      if (!isPreloading) {
        showWindowUnlessHidden(winCfg.ref);
        bringGameAndOverlaysToTop();
        sendActiveWindowsStatus();
        log('[DOCK_TOGGLE] 기존 독 창 즉시 표시');
      } else {
        log('[DOCK_TOGGLE] 독 사전 로딩 완료 후 표시 예약');
      }
    }
  } else {
    isDockVisible = true;
    createToggleableWindow('dock');
  }
}
export function toggleContentsCheckerWindow(): boolean {
  const win = windowRegistry.contentsChecker.ref;
  const restored = reopenUserHiddenWindow(win);
  const existing = win && !win.isDestroyed() ? win : null;
  // 저장 플래그는 자동 복원 의도다. 메뉴 토글은 실제 창을 기준으로 판단한다.
  // 첫 표시를 기다리는 창은 이미 열기 요청을 받았으므로 연속 토글로 닫을 수 있다.
  const shouldOpen = restored || !existing || (!pendingManagedWindowLayouts.has(existing)
    && (!existing.isVisible() || existing.isMinimized()));
  isContentsCheckerVisible = shouldOpen;
  config.save({ contentsCheckerEnabled: shouldOpen });

  if (!shouldOpen) {
    existing?.close();
  } else if (!existing) {
    createToggleableWindow('contentsChecker', {
      onReady: (readyWindow) => {
        import('./contentsChecker').then(mod => {
          mod.init();
          if (!readyWindow.isDestroyed()) readyWindow.webContents.send('config-data', config.load());
        });
      }
    });
  } else if (!restored && userWindowVisibility.canShow(existing)) {
    if (existing.isMinimized()) existing.restore();
    showWindowUnlessHidden(existing, true);
  }
  broadcastConfig();
  return shouldOpen;
}

export function toggleStopwatchWindow(): boolean {
  return createToggleableWindow('stopwatch');
}


export function getAllWindowHwnds(): string[] {
  const dockWin = windowRegistry.dock?.ref;
  return focusController.getOrderedWindowHandles(mainWindow, dockWin, gameOverlayWindow);
}

export function setDockInteractive(win: BrowserWindow, active: boolean): void {
  if (win !== windowRegistry.dock.ref) return;
  if (focusController.setDockInteractive(win, active)) bringGameAndOverlaysToTop();
}

/**
 * 외부 앱에서 TW-Overlay 작업표시줄 창을 사용자가 직접 활성화한 경우에만
 * 최소화되지 않은 게임을 먼저 올리고, 선택한 우리 창을 다시 foreground로 복구한다.
 * 최종 관계는 `외부 앱 < 게임 < TW-Overlay`이며 자동 표시 경로에서는 호출하지 않는다.
 */
export function activateGameBehindAppWindow(focusedAppHwnd: string): boolean {
  if (!getAllWindowHwnds().includes(focusedAppHwnd)) return false;
  // 상시 노출 런처/오버레이(사이드바, 독, 게임오버레이)는 작업표시줄 창이 아니므로
  // 사용자가 메뉴를 클릭할 때 게임 창을 동반 활성화하여 포커스를 가로채지 않습니다.
  const launcherHwnds = [mainWindow, windowRegistry.dock?.ref, gameOverlayWindow]
    .filter((win): win is BrowserWindow => Boolean(win && !win.isDestroyed()))
    .map(win => {
      try {
        const handle = win.getNativeWindowHandle();
        return handle.length >= 8 ? handle.readBigUint64LE().toString() : handle.readUInt32LE(0).toString();
      } catch { return null; }
    })
    .filter((handle): handle is string => typeof handle === 'string');
  if (launcherHwnds.includes(focusedAppHwnd)) return false;

  if (!tracker.focusGameForAppActivation(focusedAppHwnd)) return false;
  const refocused = focusController.refocusVisibleWindowByHandle(focusedAppHwnd);
  if (refocused) bringGameAndOverlaysToTop();
  log(`[WINDOW_FOCUS] Explicit app group activation ${refocused ? 'succeeded' : 'failed'} app=${focusedAppHwnd}`);
  return refocused;
}
export function updateViewBounds(): void {
  if (!overlayWindow || !view) return;
  const b = overlayWindow.getBounds();
  if (isToolbarShown) {
    view.setBounds({ x: 0, y: OVERLAY_TOOLBAR_HEIGHT, width: b.width, height: b.height - OVERLAY_TOOLBAR_HEIGHT });
  } else {
    view.setBounds({ x: 0, y: 0, width: b.width, height: b.height });
  }
}
export function setOverlayVisible(visible: boolean, targetUrl?: string): boolean {
  if (visible) reopenUserHiddenWindow(overlayWindow);
  if (mandatoryUpdateLock) return isOverlayVisible; // 필수 업데이트 중에는 오버레이 조작 차단
  if (isOverlayVisible === visible && (visible ? !!overlayWindow : !overlayWindow)) { if (visible && targetUrl && view) view.webContents.loadURL(targetUrl); return isOverlayVisible; }
  isOverlayVisible = visible;
  if (isOverlayVisible) createOverlayWindow(targetUrl);
  else if (overlayWindow) {
    savePosition('overlay', overlayPos, true);
    if (view) { try { overlayWindow.contentView.removeChildView(view); view.webContents.close(); } catch (e) { } view = null; }
    overlayWindow.close(); overlayWindow = null; isTracking = false;
  }
  if (mainWindow) mainWindow.webContents.send('overlay-status', isOverlayVisible);
  config.save({ overlayVisible: isOverlayVisible });
  return isOverlayVisible;
}
export function toggleOverlay(): boolean {
  if (reopenUserHiddenWindow(overlayWindow)) return true;
  return setOverlayVisible(!isOverlayVisible);
}

export function syncOverlay(currentRect: GameRect): void {
  if (!mainWindow || isApplyingSize) return;
  if (mandatoryUpdateLock) return; // 필수 업데이트 중에는 창 동기화 중지
  if (currentRect && currentRect.x > -10000) {
    let cfg = config.load();
    if (!gameRect) {
      // 게임 최소화 중 전체 숨김을 시작했더라도, 게임 복귀는 새 자동 표시 시점이므로
      // 활성 설정 대상 창들이 영구히 excluded에 갇히지 않도록 억제를 해제한다.
      [mainWindow, overlayWindow, gameOverlayWindow,
        windowRegistry.dock.ref, windowRegistry.chatOverlay.ref,
        windowRegistry.chatOverlaySub.ref, windowRegistry.chatOverlaySub2.ref,
        ...(cfg.autoOpenContentsChecker ? [windowRegistry.contentsChecker.ref] : []),
      ].forEach(win => {
        if (win && !win.isDestroyed() && isWindowActiveCandidate(win)) {
          userWindowVisibility.allowExplicitOpen(win);
        }
      });
    }
    const sidebarPos = cfg.sidebarPosition || 'right';

    if (sidebarPos === 'dock' || sidebarPos === 'dock-top') {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
        log(`[WINDOW_SHOW] sidebar reason=dock-mode method=hide mode=${sidebarPos}`);
      }
      const dockCfg = windowRegistry['dock'];
      if (!isDockVisible) {
        if (!dockCfg.ref || dockCfg.ref.isDestroyed()) {
          // 독 모드 진입 시 renderer를 숨은 상태로 준비해 첫 단축키 표시도 즉시 처리합니다.
          createToggleableWindow('dock', undefined, 'preload');
        } else if (dockCfg.ref.isVisible()) {
          // 독 모드에서는 숨긴 창을 유지해 다음 단축키 입력에서 즉시 재사용합니다.
          dockCfg.ref.hide();
        }
      }
    } else {
      if (isMainWindowRendererReady && !mainWindow.isVisible()) {
        showWindowUnlessHidden(mainWindow);
        log(`[WINDOW_SHOW] sidebar reason=game-resync method=showInactive mode=${sidebarPos}`);
      }
      const dockCfg = windowRegistry['dock'];
      if (dockCfg.ref && !dockCfg.ref.isDestroyed()) {
        dockCfg.ref.close();
      }
    }

    if (overlayWindow && isOverlayVisible && !overlayWindow.isVisible()) showWindowUnlessHidden(overlayWindow);

    // 포커스 상태에 따른 게임 해상도 크기 보정 (비활성화 시 해상도 축소 방어)
    const resolvedPhysicalRect = resolvePhysicalGameRect(currentRect, lastForegroundSize);
    lastForegroundSize = resolvedPhysicalRect.foregroundSize;
    // 물리 좌표를 보존 — applySettings에서 syncOverlay 재호출 시 이중 DIP 변환 방지
    physicalGameRect = resolvedPhysicalRect.physicalRect;
    // Win32 물리 좌표를 Electron 논리 좌표(DIP)로 변환
    // null을 전달하면 rect에 가장 가까운 모니터(= 게임 창이 있는 모니터)의 DPI를 자동 적용함.
    // mainWindow(사이드바)를 전달하면 사이드바가 다른 모니터에 있을 때 잘못된 DPI가 적용되므로 부적합.
    const dipRect = screen.screenToDipRect(null, {
      x: currentRect.x,
      y: currentRect.y,
      width: physicalGameRect.width,
      height: physicalGameRect.height
    });
    const gX = dipRect.x, gY = dipRect.y, gW = dipRect.width, gH = dipRect.height;
    const scaledGameRect: GameRect = {
      x: gX,
      y: gY,
      width: gW,
      height: gH,
      windowStyle: currentRect.windowStyle,
      gameHwnd: currentRect.gameHwnd,
      isForeground: currentRect.isForeground,
    };

    // 최소화 중 hideAll()이 gameRect를 비운 뒤 복원되는 첫 동기화에서도
    // 자동 복원 창이 저장 오프셋을 기준으로 배치되도록 최신 좌표를 먼저 게시한다.
    gameRect = scaledGameRect;
    lastKnownGameRect = scaledGameRect;
    const display = screen.getDisplayMatching(dipRect);
    const modeResult = gameWindowModeController.observe({
      bounds: dipRect,
      displayBounds: display.bounds,
      windowStyle: currentRect.windowStyle,
    });
    gameWindowModeTransitioning = modeResult.phase === 'transitioning';
    isGameFullscreen = modeResult.mode === 'windowed-fullscreen';

    if (!gameWindowModeTransitioning) {
      if (activeGameWindowMode !== modeResult.mode) {
        cfg = activateGameWindowMode(
          modeResult.mode,
          scaledGameRect,
          modeResult.previousStableBounds,
        );
      }
      cfg = synchronizeWindowPositionMode(scaledGameRect, modeResult.mode);
    }

    if (areAllWindowsHidden()) return;

    // 창모드/창모드 전체화면 자체는 모두 정상 배치 모드입니다. 테두리와 해상도가 연속해서
    // 바뀌는 짧은 전환 구간에만 보조 창 이동·중앙 복구·위치 저장을 멈춥니다.
    const skipPositionSync = gameWindowModeTransitioning;

    if (overlayWindow && isOverlayVisible && !programmaticMoves.isUserDragging('overlay')) {
      const b = overlayWindow.getBounds();
      const newW = b.width, newH = b.height;
      if (!isTracking) isTracking = true;
      const fixedOverlayPosition = cfg.followGameWindow === false && cfg.fixedWindowPositionsActive === true
        ? cfg.fixedWindowPositions?.overlay
        : undefined;
      let { x: finalX, y: finalY } = fixedOverlayPosition
        ? { ...fixedOverlayPosition }
        : calculateBrowserOverlayPosition(scaledGameRect, overlayPos);
      // 추적을 중단한 상태에서는 계산된 예정 좌표가 아니라 실제 창이 사라졌는지 검사해야 합니다.
      const recoveryBounds = skipPositionSync
        ? { x: b.x, y: b.y, width: b.width, height: b.height }
        : { x: finalX, y: finalY, width: newW, height: newH };
      const recoveredOverlay = recoverCompletelyOffscreenBrowserOverlay(
        scaledGameRect,
        recoveryBounds.x,
        recoveryBounds.y,
        recoveryBounds.width,
        recoveryBounds.height,
      );
      if (recoveredOverlay.recovered) {
        finalX = recoveredOverlay.x;
        finalY = recoveredOverlay.y;
      }
      // 전체화면 과도기 상태(skipPositionSync)일 때는 사용자 오버레이 창 위치 조정을 건너뜀
      // 단, 화면에서 완전히 사라진 창의 안전 복구는 전체화면/추적 해제 설정보다 우선합니다.
      const targetBounds = { x: finalX, y: finalY, width: newW, height: newH };
      if (!programmaticMoves.isUserDragging('overlay') && (!skipPositionSync || recoveredOverlay.recovered) && hasBoundsChanged(b, targetBounds, POSITION_THRESHOLD)) {
        if (isValidCoordinate(finalX) && isValidCoordinate(finalY) && isValidCoordinate(newW) && isValidCoordinate(newH)) {
          setProgrammaticMove('overlay', finalX, finalY); overlayWindow.setBounds(targetBounds);
        }
      }
    } else if (isOverlayVisible && !overlayWindow) createOverlayWindow();

    // --- 게임 전용 오버레이 동기화 ---
    // 게임 전용 오버레이는 게임 화면을 그대로 덮어야 하므로 전체화면 여부와 무관하게 항상 해상도를 맞춰야 합니다.
    if (!gameOverlayWindow) createGameOverlayWindow();
    if (gameOverlayWindow) {
      const b = gameOverlayWindow.getBounds();
      const targetBounds = { x: gX, y: gY, width: gW, height: gH };
      if (hasBoundsChanged(b, targetBounds, POSITION_THRESHOLD)) {
        if (isValidCoordinate(gX) && isValidCoordinate(gY) && isValidCoordinate(gW) && isValidCoordinate(gH)) {
          gameOverlayWindow.setBounds(targetBounds);
        }
      }
      // 게임 복귀 시 숨겨진 상태면 다시 표시 (isDestroyed 재확인 후 처리)
      if (!gameOverlayWindow.isDestroyed() && !gameOverlayWindow.isVisible()) showWindowUnlessHidden(gameOverlayWindow);
    }

    // --- 채팅 오버레이 자동 동기화 및 띄우기 ---
    if (isChatOverlayVisible) {
      const chatWinCfg = windowRegistry['chatOverlay'];
      if (!chatWinCfg.ref || chatWinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlay', undefined, 'game-resync');
      } else {
        if (!chatWinCfg.ref.isVisible()) {
          showWindowUnlessHidden(chatWinCfg.ref);
        }
      }
    } else {
      const chatWinCfg = windowRegistry['chatOverlay'];
      if (chatWinCfg.ref && !chatWinCfg.ref.isDestroyed()) {
        chatWinCfg.ref.close();
      }
    }

    // --- 채팅 오버레이 자동 동기화 및 띄우기 (Sub) ---
    if (isChatOverlayVisible && isChatOverlaySubVisible) {
      const subWinCfg = windowRegistry['chatOverlaySub'];
      if (!subWinCfg.ref || subWinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub', undefined, 'game-resync');
      } else {
        if (!subWinCfg.ref.isVisible()) {
          showWindowUnlessHidden(subWinCfg.ref);
        }
      }
    } else {
      const subWinCfg = windowRegistry['chatOverlaySub'];
      if (subWinCfg.ref && !subWinCfg.ref.isDestroyed()) {
        subWinCfg.ref.close();
      }
    }

    // --- 채팅 오버레이 자동 동기화 및 띄우기 (Sub 2) ---
    if (isChatOverlayVisible && isChatOverlaySub2Visible) {
      const sub2WinCfg = windowRegistry['chatOverlaySub2'];
      if (!sub2WinCfg.ref || sub2WinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlaySub2', undefined, 'game-resync');
      } else {
        if (!sub2WinCfg.ref.isVisible()) {
          showWindowUnlessHidden(sub2WinCfg.ref);
        }
      }
    } else {
      const sub2WinCfg = windowRegistry['chatOverlaySub2'];
      if (sub2WinCfg.ref && !sub2WinCfg.ref.isDestroyed()) {
        sub2WinCfg.ref.close();
      }
    }

    // --- 숙제 체크리스트 자동 동기화 및 띄우기 ---
    if (cfg.autoOpenContentsChecker && isContentsCheckerVisible) {
      const contentsWinCfg = windowRegistry['contentsChecker'];
      if (!contentsWinCfg.ref || contentsWinCfg.ref.isDestroyed()) {
        createToggleableWindow('contentsChecker', {
          onReady: (win) => {
            import('./contentsChecker').then(mod => {
              mod.init();
              win.webContents.send('config-data', config.load());
            });
          }
        }, 'game-resync');
      } else {
        if (!contentsWinCfg.ref.isVisible()) {
          showWindowUnlessHidden(contentsWinCfg.ref);
        }
      }
    }

    if (sidebarPos === 'dock' || sidebarPos === 'dock-top') {
      const dockCfg = windowRegistry['dock'];
      if (isDockVisible) {
        const { x, y } = dockCfg.calcPosition!(scaledGameRect, dockCfg.pos);
        // 설정창이 전경이면 닫히기 전에 독 이동·재표시를 모두 끝냅니다.
        // 게임 복귀 뒤 showInactive가 마지막 이벤트가 되면 Windows Shell이
        // 작업표시줄을 다시 노출할 수 있으므로 실제 외부 앱 전경일 때만 연기합니다.
        const deferDockLayout = pendingDockLayoutChange && !tracker.isGameOrAppForeground();
        if (deferDockLayout) {
          log(`[WINDOW_FOCUS] 게임이 전경으로 돌아올 때까지 독 재배치를 연기합니다. target=(${x},${y})`);
        } else {
          if (!dockCfg.ref || dockCfg.ref.isDestroyed()) {
            createToggleableWindow('dock', undefined, 'game-resync');
          } else {
            if (!dockCfg.ref.isVisible()) showWindowUnlessHidden(dockCfg.ref);
            const b = dockCfg.ref.getBounds();
            // 독바는 전체화면 모드일 때도 게임 창 가장자리에 항상 도킹되어 보여야 함
            if (hasPositionChanged(b, { x, y }, POSITION_THRESHOLD)) {
              if (isValidCoordinate(x) && isValidCoordinate(y)) {
                const shouldRestoreVisibleDock = pendingDockLayoutChange
                  && isDockVisible
                  && dockCfg.ref.isVisible();
                if (shouldRestoreVisibleDock) {
                  // 표시 중인 투명 Electron 창의 화면 반대편 이동은 Windows Shell의
                  // 작업표시줄 판정을 깨뜨릴 수 있으므로 숨긴 상태에서만 이동합니다.
                  dockCfg.ref.hide();
                  log(`[DOCK_LAYOUT] 표시 중인 독을 숨긴 뒤 재배치합니다. target=(${x},${y})`);
                }
                setProgrammaticMove('dock', x, y);
                dockCfg.ref.setPosition(x, y);
                if (shouldRestoreVisibleDock && !dockCfg.ref.isDestroyed()) {
                  showWindowUnlessHidden(dockCfg.ref);
                }
              }
            }
            if (pendingDockLayoutChange) {
              pendingDockLayoutChange = false;
              log(`[DOCK_LAYOUT] 독 재배치 완료 target=(${x},${y})`);
            }
          }
          if (pendingFullscreenDockLayoutRestore && currentRect.isForeground === true) {
            pendingFullscreenDockLayoutRestore = false;
            tracker.restoreGameAfterOwnedWindowClose('fullscreen-dock-layout-applied');
          }
          // hide/showInactive 또는 위치 변경으로 흔들릴 수 있는 TW-Overlay 내부 순서를
          // 독이 입력 가능한 층에 놓이도록 즉시 다시 확정합니다.
          if (tracker.isGameOrAppForeground()) bringGameAndOverlaysToTop();
        }
      }
    } else {
      const currentSidebarB = mainWindow.getBounds();
      const edgePhysX = sidebarPos === 'left'
        ? currentRect.x
        : currentRect.x + currentRect.width;
      const samplePhysX = sidebarPos === 'left' ? edgePhysX : Math.max(currentRect.x, edgePhysX - 1);
      const edgeDipX = sidebarPos === 'left'
        ? screen.screenToDipRect(null, { x: edgePhysX, y: currentRect.y, width: 1, height: 1 }).x
        : screen.screenToDipRect(null, { x: samplePhysX, y: currentRect.y, width: 1, height: 1 }).x + 1;
      const sidebarBounds = calculateSidebarBounds(sidebarPos, scaledGameRect, edgeDipX, currentSidebarB);

      // 사이드바는 전체화면 모드일 때도 게임 창 가장자리에 항상 도킹되어 보여야 함
      if (hasBoundsChanged(currentSidebarB, sidebarBounds, POSITION_THRESHOLD)) {
        if (isValidCoordinate(sidebarBounds.x) && isValidCoordinate(sidebarBounds.y) && isValidCoordinate(sidebarBounds.width) && isValidCoordinate(sidebarBounds.height)) {
          setProgrammaticMove('main', sidebarBounds.x, sidebarBounds.y);
          mainWindow.setBounds(sidebarBounds);
        }
      }
    }

    Object.keys(windowRegistry).forEach(key => {
      if (key === 'dock') return;
      // 놓기 전에는 저장된 이전 위치를 이용한 화면 이탈 복구도 실행하지 않습니다.
      if (programmaticMoves.isUserDragging(key)) return;
      const winCfg = windowRegistry[key];
      if (winCfg.ref && !winCfg.ref.isDestroyed() && winCfg.ref.isVisible()) {
        // 스케일링된 좌표(gX, y 등)를 기반으로 위치 계산
        let { x, y } = resolveManagedWindowPosition(key as WindowPositionKey, scaledGameRect, winCfg);

        const b = winCfg.ref.getBounds();
        // 추적 중에는 예정 좌표를, 추적 중단/전체화면 상태에서는 실제 창 좌표를 검사합니다.
        // 어느 경우든 창이 모든 화면에서 완전히 사라진 경우에는 중앙 복구를 우선합니다.
        const recovery = recoverCompletelyOffscreenWindow(
          key as WindowPositionKey,
          scaledGameRect,
          skipPositionSync ? b.x : x,
          skipPositionSync ? b.y : y,
          b.width,
          b.height,
        );
        if (recovery.recovered) {
          x = recovery.x;
          y = recovery.y;
        }

        if (!programmaticMoves.isUserDragging(key) && (!skipPositionSync || recovery.recovered) && hasPositionChanged(b, { x, y }, POSITION_THRESHOLD)) {
          if (isValidCoordinate(x) && isValidCoordinate(y)) {
            setProgrammaticMove(key, x, y);
            winCfg.ref.setPosition(x, y);
          }
        }
      }
    });
    userWindowVisibility.resume(canRestoreUserWindow);
    if (minimizedPinnedNote) {
      const note=minimizedPinnedNote;
      minimizedPinnedNote=null;
      if (note===windowRegistry.pinnedNote.ref && canRestoreUserWindow(note)) showWindowUnlessHidden(note);
    }
    sendActiveWindowsStatus();
  } else {
    // 게임 창을 찾을 수 없는 경우: 사이드바/오버레이 숨김 및 추적 해제
    hideOverlayWindows();
    gameRect = null;
    physicalGameRect = null;
  }
}

export function applySettings(
  newSettings: Partial<AppConfig> & { isSidebarResize?: boolean },
  excludedWebContents?: WebContents,
  configDataContext?: ConfigDataContext,
): boolean {
  if (newSettings.isSidebarResize && mainWindow) {
    const b = mainWindow.getBounds();
    const cfg = config.load();
    const sidebarPos = cfg.sidebarPosition || 'right';
    const resizedBounds = calculateSidebarResizeBounds(sidebarPos, b, newSettings.width!);
    // X(right 방향)와 Y/H는 syncOverlay가 관리 — stale gameRect 사용 금지
    setProgrammaticMove('main', Math.round(resizedBounds.x), resizedBounds.y);
    if (mainWindow.isVisible()) {
      if (isValidCoordinate(resizedBounds.x) && isValidCoordinate(resizedBounds.y) && isValidCoordinate(resizedBounds.width) && isValidCoordinate(resizedBounds.height)) {
        mainWindow.setBounds({ ...resizedBounds, x: Math.round(resizedBounds.x) });
      }
    }

    // 열려있는 자식 창들도 재배치 (사이드바 X 변경에 따른 오프셋 보정).
    // 안정된 전체화면은 자체 위치 프로필을 사용하고, 실제 전환 중에만 재배치를 멈춥니다.
    if (gameRect && !gameWindowModeTransitioning) {
      Object.keys(windowRegistry).forEach(key => {
        const winCfg = windowRegistry[key];
        if (winCfg.ref && !winCfg.ref.isDestroyed() && winCfg.ref.isVisible()) {
          const { x, y } = resolveManagedWindowPosition(key as WindowPositionKey, gameRect!, winCfg);

          const b = winCfg.ref.getBounds();
          if (!programmaticMoves.isUserDragging(key) && hasPositionChanged(b, { x, y }, POSITION_THRESHOLD)) {
            if (isValidCoordinate(x) && isValidCoordinate(y)) {
              setProgrammaticMove(key, x, y);
              winCfg.ref.setPosition(x, y);
            }
          }
        }
      });
    }
    return true;
  }
  const sanitizedSettings = { ...newSettings };
  const current = config.load(), updated = { ...current, ...sanitizedSettings };
  const isDockPositionChange = sanitizedSettings.sidebarPosition !== undefined
    && sanitizedSettings.sidebarPosition !== current.sidebarPosition
    && (sanitizedSettings.sidebarPosition === 'dock' || sanitizedSettings.sidebarPosition === 'dock-top')
    && (current.sidebarPosition === 'dock' || current.sidebarPosition === 'dock-top');
  const { isSidebarResize, ...saveSettings } = sanitizedSettings;
  const saveSucceeded = config.saveConfirmed(saveSettings);
  if (!saveSucceeded) {
    // 실패한 변경은 창에 적용하지 않되, 기존 저장 UI가 기다리는 갱신은 승인 표식 없이 보낸다.
    [mainWindow, overlayWindow, gameOverlayWindow, ...Object.values(windowRegistry).map(entry => entry.ref)].forEach(win => {
      if (win && !win.isDestroyed() && win.webContents !== excludedWebContents) win.webContents.send('config-data', current);
    });
    return false;
  }
  if (isDockPositionChange) {
    pendingDockLayoutChange = true;
    pendingFullscreenDockLayoutRestore = isGameFullscreen;
    log(`[WINDOW_FOCUS] 독 배치 변경 대기: ${current.sidebarPosition} -> ${sanitizedSettings.sidebarPosition}, fullscreen=${isGameFullscreen}`);
  }
  if (saveSucceeded && (newSettings.positions || newSettings.windowedFullscreenPositions)) {
    applyRuntimeModePositions(getModePositions(config.load(), getActiveMode()));
  }
  if (saveSucceeded && newSettings.chatOverlaySubEnabled !== undefined) isChatOverlaySubVisible = newSettings.chatOverlaySubEnabled;
  if (saveSucceeded && newSettings.chatOverlaySub2Enabled !== undefined) isChatOverlaySub2Visible = newSettings.chatOverlaySub2Enabled;
  if (overlayWindow) {
    isApplyingSize = true;
    const b = overlayWindow.getBounds();
    overlayWindow.setBounds({ x: b.x, y: b.y, width: Math.max(MIN_W, updated.width), height: Math.max(MIN_H, updated.height) });
    overlayWindow.setOpacity(updated.opacity);
    updateViewBounds();
    setTimeout(() => { isApplyingSize = false; }, 300);
  }
  const sendUpdatedConfig = (win: BrowserWindow | null | undefined): void => {
    if (!win || win.isDestroyed() || win.webContents === excludedWebContents) return;
    // 저장에 실패한 좌표가 사용자 초안을 저장 완료로 처리하지 않도록 성공한 요청만 표시한다.
    win.webContents.send('config-data', updated, saveSucceeded ? configDataContext : undefined);
  };
  [mainWindow, overlayWindow, gameOverlayWindow].forEach(sendUpdatedConfig);
  Object.values(windowRegistry).forEach(winCfg => {
    sendUpdatedConfig(winCfg.ref);
  });

  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed()
    && gameOverlayWindow.webContents !== excludedWebContents) {
    gameOverlayWindow.webContents.send('today-summary-config', updated);
  }

  if (updated.contentsAutoCollapse !== true && windowRegistry.contentsChecker.ref) {
    contentsWindowCollapse.set(windowRegistry.contentsChecker.ref, false);
  }

  if (newSettings.chatOverlayClickThrough !== undefined) {
    applyClickThrough(newSettings.chatOverlayClickThrough);
  }

  if (newSettings.chatOverlayEnabled !== undefined) {
    isChatOverlayVisible = newSettings.chatOverlayEnabled;
    const chatWinCfg = windowRegistry['chatOverlay'];
    if (isChatOverlayVisible) {
      if (gameRect && (!chatWinCfg.ref || chatWinCfg.ref.isDestroyed())) {
        createToggleableWindow('chatOverlay', undefined, 'settings-apply');
      }
    } else {
      if (chatWinCfg.ref && !chatWinCfg.ref.isDestroyed()) {
        chatWinCfg.ref.close();
      }
    }
  }

  if (newSettings.chatOverlayWidth !== undefined || newSettings.chatOverlayHeight !== undefined) {
    const chatWinCfg = windowRegistry['chatOverlay'];
    if (chatWinCfg.ref && !chatWinCfg.ref.isDestroyed()) {
      const b = chatWinCfg.ref.getBounds();
      chatWinCfg.ref.setBounds(resizeBounds(b, newSettings.chatOverlayWidth, newSettings.chatOverlayHeight));
    }
  }

  if (newSettings.chatOverlaySubWidth !== undefined || newSettings.chatOverlaySubHeight !== undefined) {
    const subWinCfg = windowRegistry['chatOverlaySub'];
    if (subWinCfg.ref && !subWinCfg.ref.isDestroyed()) {
      const b = subWinCfg.ref.getBounds();
      subWinCfg.ref.setBounds(resizeBounds(b, newSettings.chatOverlaySubWidth, newSettings.chatOverlaySubHeight));
    }
  }

  if (newSettings.chatOverlaySub2Width !== undefined || newSettings.chatOverlaySub2Height !== undefined) {
    const sub2WinCfg = windowRegistry['chatOverlaySub2'];
    if (sub2WinCfg.ref && !sub2WinCfg.ref.isDestroyed()) {
      const b = sub2WinCfg.ref.getBounds();
      sub2WinCfg.ref.setBounds(resizeBounds(b, newSettings.chatOverlaySub2Width, newSettings.chatOverlaySub2Height));
    }
  }

  if (newSettings.contentsCheckerEnabled !== undefined) {
    isContentsCheckerVisible = newSettings.contentsCheckerEnabled;
  }

  // buffTimerManager warnSeconds 캐시 갱신
  buffTimerManager.refreshConfig();

  // 설정 변경 즉시 반영 (물리 좌표 사용 — DIP 이중 변환 방지)
  if (physicalGameRect) syncOverlay(physicalGameRect);

  // 설정 저장 시 트레이 메뉴(숨김 메뉴 등) 즉시 동기화
  import('./tray').then(mod => {
    if (mod.updateTrayMenu) mod.updateTrayMenu();
  }).catch(e => log(`[WINDOW_MANAGER] 트레이 메뉴 업데이트 실패: ${e}`));
  return saveSucceeded;
}

/** 프리셋과 단축키는 브라우저·채팅 3창·아이콘·다음 토글에 같은 투과 상태를 적용한다. */
function applyClickThrough(enabled: boolean): void {
  const chatWin = windowRegistry.chatOverlay.ref;
  const subWin = windowRegistry.chatOverlaySub.ref;
  const sub2Win = windowRegistry.chatOverlaySub2.ref;
  isClickThrough = enabled;

  // 1. 웹 브라우저 오버레이 투과 제어
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    setWindowMouseMode(overlayWindow,isClickThrough,isClickThrough ? { forward: true } : undefined);
    if (isClickThrough && isToolbarShown) { isToolbarShown = false; updateViewBounds(); }
    overlayWindow.webContents.send('click-through-status', isClickThrough);
  }

  // 2. 채팅 오버레이 투과 제어 (설정 저장과 config-data 전송은 호출자가 담당)
  if (chatWin && !chatWin.isDestroyed()) {
    setWindowMouseMode(chatWin,isClickThrough,{ forward: true });
  }
  if (subWin && !subWin.isDestroyed()) {
    setWindowMouseMode(subWin,isClickThrough,{ forward: true });
  }
  if (sub2Win && !sub2Win.isDestroyed()) {
    setWindowMouseMode(sub2Win,isClickThrough,{ forward: true });
  }

  // Z-Order 재정렬 강제 적용 (비동기 스타일 갱신 딜레이 150ms 감안하여 지연 정렬 수행)
  setTimeout(() => {
    const gameHwndStr = tracker.getGameHwnd();
    if (gameHwndStr) {
      const hwnds = getAllWindowHwnds();
      if (hwnds.length > 0) {
        // 지연 시간 사이 외부 프로그램으로 전환했다면 그 창의 Z-order를 침범하지 않는다.
        tracker.reconcileGameZOrder(gameHwndStr, hwnds);
      }
    }
  }, 150);

  [mainWindow, windowRegistry.dock.ref].forEach(win => {
    if (win && !win.isDestroyed()) win.webContents.send('click-through-status', isClickThrough);
  });
}

export function toggleClickThrough(): boolean {
  const chatWin = windowRegistry.chatOverlay.ref;
  const subWin = windowRegistry.chatOverlaySub.ref;
  const sub2Win = windowRegistry.chatOverlaySub2.ref;
  // 오버레이 창들이 모두 닫혀 있다면 작동 무시
  if (!overlayWindow && (!chatWin || chatWin.isDestroyed()) && (!subWin || subWin.isDestroyed()) && (!sub2Win || sub2Win.isDestroyed())) {
    return false;
  }

  applyClickThrough(!isClickThrough);
  config.save({ chatOverlayClickThrough: isClickThrough });
  const updatedCfg = config.load();
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send('config-data', updatedCfg);
  if (subWin && !subWin.isDestroyed()) subWin.webContents.send('config-data', updatedCfg);
  if (sub2Win && !sub2Win.isDestroyed()) sub2Win.webContents.send('config-data', updatedCfg);

  const dockWin = windowRegistry.dock.ref;
  [mainWindow, dockWin].forEach(win => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('config-data', config.load());
  });

  // 설정 화면이 켜져 있는 경우 UI 체크박스 실시간 반응을 위해 config 재송신
  const settingsWin = windowRegistry.settings.ref;
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('config-data', config.load());
  }

  return isClickThrough;
}

export function toggleSidebar(): boolean {
  isSidebarCollapsed = !isSidebarCollapsed;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sidebar-status', isSidebarCollapsed);
  }
  return isSidebarCollapsed;
}

export function hideAll(options: { preserveForResume?: boolean } = {}): void {
  const preserveForResume = options.preserveForResume === true;
  const cfg = config.load();
  // 게임 종료/최소화 시 포커스 복구 억제 (closed 이벤트가 동기 발생하는 경우 방어)
  focusController.setRestoreSuppressed(true);

  // 최소화 복원에서는 브라우저 renderer와 WebContentsView를 유지하고, 게임 종료 때만 정리합니다.
  if (overlayWindow) {
    savePosition('overlay', overlayPos, true);
    if ((preserveForResume || userWindowVisibility.preserves(overlayWindow)) && !overlayWindow.isDestroyed()) {
      if (overlayWindow.isVisible()) overlayWindow.hide();
    } else {
      if (view) { try { overlayWindow.contentView.removeChildView(view); view.webContents.close(); } catch (e) { } view = null; }
      overlayWindow.close();
      overlayWindow = null;
    }
  }

  // 사이드바는 숨김 (Hide) - 앱 실행 유지를 위함
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.hide();
  }

  // 게임 전용 오버레이 숨김
  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed() && gameOverlayWindow.isVisible()) {
    gameOverlayWindow.hide();
  }

  // 최소화 때 자동 복원 대상은 숨겨 재사용하고, 나머지는 기존 계약대로 닫습니다.
  Object.entries(windowRegistry).forEach(([key, winCfg]) => {
    if (winCfg.ref && !winCfg.ref.isDestroyed()) {
      // 프로필 선택/편집은 게임 최소화·종료 중에도 이어간다. 사용자의 전체 숨김은 존중한다.
      if (key==='profiles' && !areAllWindowsHidden()) return;
      if (key==='pinnedNote' && preserveForResume && winCfg.ref.isVisible() && !areAllWindowsHidden()) {
        minimizedPinnedNote=winCfg.ref;
      }
      const shouldPreserve = userWindowVisibility.preserves(winCfg.ref) || preserveForResume && (
        (key === 'chatOverlay' && isChatOverlayVisible)
        || (key === 'chatOverlaySub' && isChatOverlayVisible && isChatOverlaySubVisible)
        || (key === 'chatOverlaySub2' && isChatOverlayVisible && isChatOverlaySub2Visible)
        || (key === 'contentsChecker' && cfg.autoOpenContentsChecker && isContentsCheckerVisible)
        || key === 'pinnedNote'
        || (key === 'dock' && (cfg.sidebarPosition === 'dock' || cfg.sidebarPosition === 'dock-top'))
      );
      if (shouldPreserve) {
        if (winCfg.ref.isVisible()) winCfg.ref.hide();
      } else {
        winCfg.ref.close(); // closed 이벤트에 의해 winCfg.ref = null 처리됨
      }
    }
  });

  focusController.setRestoreSuppressed(areAllWindowsHidden());

  // closed 이벤트가 비동기 발생하는 경우를 대비하여 gameRect를 먼저 null 처리
  // → 타이머 콜백의 gameRect 체크가 최종 방어선 역할
  isTracking = false;
  gameRect = null; // 게임 상태 초기화
  physicalGameRect = null;
  // 최소화 전 전체화면 상태가 복원 후 첫 위치 동기화를 막지 않도록 전환 상태를 끊습니다.
  isGameFullscreen = false;
  gameWindowModeController.reset();
  gameWindowModeTransitioning = false;
  programmaticMoves.clear();

  // 동기 closed에서 설정된 타이머도 정리
  focusController.cancelPendingRestore();
}

/** 종료 flush를 기다리는 동안 사용자에게 앱이 남아 보이지 않도록 모든 Electron 창만 즉시 숨긴다. */
export function hideAllForShutdown(): void {
  focusController.setRestoreSuppressed(true);
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && window.isVisible()) window.hide();
  }
}

export function getMainWindow(): BrowserWindow | null {
  return (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : null;
}

export function hideOverlayWindows(): void {
  if (areAllWindowsHidden()) { hideAll({ preserveForResume: true }); return; }
  // 오버레이 창 종료 (Close)
  if (overlayWindow) {
    savePosition('overlay', overlayPos, true);
    if (view) { try { overlayWindow.contentView.removeChildView(view); view.webContents.close(); } catch (e) { } view = null; }
    overlayWindow.close();
    overlayWindow = null;
  }

  // 사이드바 숨김 (Hide)
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.hide();
  }

  // 게임 전용 오버레이 숨김 (게임 창 최소화/종료 시)
  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed() && gameOverlayWindow.isVisible()) {
    gameOverlayWindow.hide();
  }

  // 독바 숨김
  const dockCfg = windowRegistry['dock'];
  if (dockCfg && dockCfg.ref && !dockCfg.ref.isDestroyed() && dockCfg.ref.isVisible()) {
    dockCfg.ref.hide();
  }

  // 채팅 오버레이 닫기
  const chatWinCfg = windowRegistry['chatOverlay'];
  if (chatWinCfg && chatWinCfg.ref && !chatWinCfg.ref.isDestroyed()) {
    chatWinCfg.ref.close();
  }
  const subWinCfg = windowRegistry['chatOverlaySub'];
  if (subWinCfg && subWinCfg.ref && !subWinCfg.ref.isDestroyed()) {
    subWinCfg.ref.close();
  }
  const sub2WinCfg = windowRegistry['chatOverlaySub2'];
  if (sub2WinCfg && sub2WinCfg.ref && !sub2WinCfg.ref.isDestroyed()) {
    sub2WinCfg.ref.close();
  }

  isTracking = false;
  gameRect = null; // 게임 상태 초기화
  physicalGameRect = null;
  isGameFullscreen = false;
  gameWindowModeController.reset();
  gameWindowModeTransitioning = false;
  programmaticMoves.clear();
}

/** 게임 프로세스가 끝났을 때만 세션에 종속된 해상도 캐시를 폐기합니다. */
export function resetGameSessionState(): void {
  lastForegroundSize = null;
  lastKnownGameRect = null;
  isGameFullscreen = false;
  activeGameWindowMode = null;
  gameWindowModeController.reset();
  gameWindowModeTransitioning = false;
  applyRuntimeModePositions(getModePositions(config.load(), 'windowed'));
}

/** 폴링 루프가 rect 정지 뒤에도 안정화 완료 관측을 한 번 더 수행하는 데 사용합니다. */
export function isGameWindowModeTransitioning(): boolean {
  return gameWindowModeTransitioning;
}
/** 종료 감지가 반복돼도 안내 창 하나를 재사용한다. 최신 내용만 갱신하고 사용자가
 * 보고 있는 프로필 탭은 렌더러의 기존 보존 정책을 따른다. 로딩 중 재호출도 중복 생성하지
 * 않으며 ready 시점에 설정을 다시 확인한다. 검사: test:game-exit-reminder. */
export function showGameExitReminder(): void {
  const cfg = config.load();
  if (!cfg.gameExitReminderEnabled) return;

  const updateAndShow=(win:BrowserWindow)=>{
    if(win.isDestroyed())return;
    const latest=config.load();
    if(!latest.gameExitReminderEnabled) {win.close();return;}
    win.webContents.send('reminder-message',latest.gameExitReminderMessage?.trim() || '');
    win.webContents.send('incomplete-contents',collectProfileIncompleteContents(latest,getProfileRuntime()));
    if(win.isMinimized())win.restore();
    showWindowUnlessHidden(win,true);
    if(userWindowVisibility.canShow(win))win.focus();
  };
  discardRendererFailedWindow(gameExitReminderWindow);
  if(gameExitReminderWindow && !gameExitReminderWindow.isDestroyed()) {
    if(!gameExitReminderWindow.webContents.isLoadingMainFrame())updateAndShow(gameExitReminderWindow);
    return;
  }

  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const winWidth = 500, winHeight = 560;

  const reminderWin = new BrowserWindow(getStandardOptions(winWidth, winHeight, {
    center: true, resizable: false, skipTaskbar: false, alwaysOnTop: true,
    transparent: false, backgroundColor: '#0f121e',
    x: Math.round((screenWidth - winWidth) / 2),
    y: Math.round((screenHeight - winHeight) / 2),
  }));
  gameExitReminderWindow=reminderWin;
  reminderWin.once('closed',()=>{if(gameExitReminderWindow===reminderWin)gameExitReminderWindow=null;});

  reminderWin.loadFile(path.join(__dirname, '..', 'game-exit-reminder.html'));
  reminderWin.once('ready-to-show', () => updateAndShow(reminderWin));
}

/** 활동 프리셋은 관리 창을 재사용하며 편집기·브라우저·계산기 창과 측정 세션에는 손대지 않는다.
 * 열린 창의 실제 크기는 복원이 읽는 전용 필드와 공통 맵에 함께 기록한다.
 * 작업 영역 제한으로 설정과 bounds가 달라도 캡처 당시 크기를 복원한다.
 * 닫힌 창의 저장 크기는 유지한다. 회귀: check-companion-features의 실제 창 캡처·저장·복원 검사.
 */
export function captureActivityLayout(): Pick<import('../shared/types').ActivityPreset, 'settings' | 'openWindows'> {
  const cfg = config.load();
  const settings = captureActivitySettings(cfg);
  settings.managedWindowSizes ||= {};
  for (const key of ACTIVITY_WINDOWS) {
    const win = windowRegistry[key].ref;
    if (win && !win.isDestroyed()) {
      const { width, height } = contentsWindowCollapse.captureBounds(win);
      settings.managedWindowSizes[key] = { width, height };
      Object.assign(settings, createManagedWindowSizePatch(key, width, height, settings.managedWindowSizes));
    }
  }
  settings.positions = Object.fromEntries(ACTIVITY_WINDOWS.map(key => [key, cfg.positions?.[key] || copyDefaultWindowPosition(key)]));
  settings.windowedFullscreenPositions = Object.fromEntries(ACTIVITY_WINDOWS.map(key => [key, cfg.windowedFullscreenPositions?.[key] || settings.positions![key]]));
  const flags: Partial<Record<WindowPositionKey, boolean | undefined>> = {
    chatOverlay: cfg.chatOverlayEnabled, chatOverlaySub: cfg.chatOverlayEnabled && cfg.chatOverlaySubEnabled,
    chatOverlaySub2: cfg.chatOverlayEnabled && cfg.chatOverlaySub2Enabled, contentsChecker: cfg.contentsCheckerEnabled,
  };
  const openWindows = ACTIVITY_WINDOWS.filter(key => key in flags ? flags[key] : windowRegistry[key].ref && !windowRegistry[key].ref!.isDestroyed());
  return { settings, openWindows: [...openWindows] };
}

/** 열린 창도 새 창과 동일하게 현재 작업 영역의 최소 크기·크기 제한을 따른다.
 * bounds보다 먼저 네이티브 minimum을 갱신하고, 기존 손잡이에도 전달해 다음 드래그에서
 * 이전 화면의 minimum으로 되돌아가지 않게 한다. 모든 모니터에서 완전히 벗어난 위치는
 * 현재 작업 영역 중앙으로 복구하되 부분 이탈·유효한 다른 모니터 배치와 프리셋 원본은 보존한다.
 * 게임 부재 때도 적용한다. 새 창/아직 로딩 중인 창은 기본 초기 배치 뒤, 표시 전에 복원한다.
 * 회귀: checkActivityWindowSizes, check-preset-position.
 */
export function restoreActivityLayout(openWindows: WindowPositionKey[]): void {
  const cfg = config.load();
  applyRuntimeModePositions(getModePositions(cfg, getActiveMode()));
  for (const key of ACTIVITY_WINDOWS) {
    const entry = windowRegistry[key];
    const isOpen = !!entry.ref && !entry.ref.isDestroyed();
    const wanted = openWindows.includes(key);
    if (isOpen && !wanted) entry.ref!.close();
    else if (!isOpen && wanted) {
      if (key === 'trade') toggleTradeWindow();
      else if (key === 'contentsChecker') createToggleableWindow(key, { onReady: win => {
        import('./contentsChecker').then(mod => { mod.init(); if (!win.isDestroyed()) win.webContents.send('config-data', config.load()); });
      } }, 'settings-apply');
      else createToggleableWindow(key, undefined, 'settings-apply');
    }
    if (!wanted || !entry.ref || entry.ref.isDestroyed()) continue;
    const win = entry.ref;
    const restoreBounds = () => {
      if (win.isDestroyed() || entry.ref !== win) return;
      // 로딩 중 다른 창에서 저장한 배치도 반영한다. 오래된 프리셋 시점의 설정을 재적용하지 않는다.
      const latestConfig = config.load();
      if (key === 'contentsChecker') contentsWindowCollapse.set(win, false);
      const bounds = win.getBounds();
      const anchor = getStablePlacementAnchorRect();
      const display = anchor ? screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y }) : screen.getDisplayMatching(bounds);
      const size = resolveManagedWindowSizing(key, entry.width, entry.height, latestConfig, display.workAreaSize);
      let position = anchor ? resolveManagedWindowPosition(key, anchor, entry) : latestConfig.fixedWindowPositions?.[key] || bounds;
      if (!isWindowVisibleOnDisplays({ x: position.x, y: position.y, width: size.width, height: size.height }, screen.getAllDisplays())) {
        position = centerWindowInWorkArea(size.width, size.height, display.workArea);
      }
      setProgrammaticMove(key, position.x, position.y);
      if (size.isResizable) {
        win.setMinimumSize(size.minWidth ?? 0, size.minHeight ?? 0);
        updateManagedWindowResizeHandle(win, key, size.minWidth, size.minHeight);
      }
      win.setBounds({ x: position.x, y: position.y, width: size.width, height: size.height });
    };
    if (pendingManagedWindowLayouts.has(win)) pendingManagedWindowLayouts.set(win, restoreBounds);
    else restoreBounds();
  }
  sendActiveWindowsStatus();
}

/** 공유 배치는 이미 열린 대상만 바꾼다. 숨김/접힘/대화 renderer는 보존하고 현재 화면에 맞춘다.
 * 로딩 중인 창은 기본 초기 배치 뒤, 첫 표시 전에 최신 저장값을 적용한다. 대기 중 공유·프리셋을
 * 다시 적용하면 마지막 요청을 사용하며, 닫힌 창은 다시 만들지 않는다.
 * 회귀: check-shared-layout의 실제 파일/UI/IPC/설정 저장/10개 native 창 검사.
 */
export function applySharedWindowLayout(patch: Partial<AppConfig>): void {
  for (const key of ACTIVITY_WINDOWS) {
    const entry = windowRegistry[key], win = entry.ref;
    if (!win || win.isDestroyed()) continue;
    const sizeKeys = Object.keys(createManagedWindowSizePatch(key, 400, 300, {}) || {}).filter(field => field !== 'managedWindowSizes');
    if (!patch.positions?.[key] && !patch.windowedFullscreenPositions?.[key] && !patch.fixedWindowPositions?.[key]
      && !patch.managedWindowSizes?.[key] && !sizeKeys.some(field => field in patch)) continue;
    const restoreBounds = () => {
      if (win.isDestroyed() || entry.ref !== win) return;
      // 로딩을 기다리는 동안 다른 창에서 저장한 배치·크기도 이전 값으로 덮지 않는다.
      const cfg = config.load();
      const bounds = win.getBounds(), anchor = getStablePlacementAnchorRect();
      const display = anchor ? screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y }) : screen.getDisplayMatching(bounds);
      const size = resolveManagedWindowSizing(key, entry.width, entry.height, cfg, display.workAreaSize);
      const desired = anchor ? resolveManagedWindowPosition(key, anchor, entry) : cfg.fixedWindowPositions?.[key] || bounds;
      const height = contentsWindowCollapse.isCollapsed(win) ? 56 : size.height;
      const area = display.workArea;
      const x = Math.max(area.x, Math.min(desired.x, area.x + area.width - size.width));
      const y = Math.max(area.y, Math.min(desired.y, area.y + area.height - height));
      setProgrammaticMove(key, x, y);
      if (!contentsWindowCollapse.updateExpandedSize(win, size.width, size.height, size.minWidth ?? 0, size.minHeight ?? 0) && size.isResizable) {
        win.setMinimumSize(size.minWidth ?? 0, size.minHeight ?? 0);
        updateManagedWindowResizeHandle(win, key, size.minWidth, size.minHeight);
      }
      win.setBounds({ x, y, width: size.width, height });
    };
    if (pendingManagedWindowLayouts.has(win)) pendingManagedWindowLayouts.set(win, restoreBounds);
    else restoreBounds();
  }
}

export function sendActiveWindowsStatus(): void {
  const activeKeys: string[] = [];
  Object.keys(windowRegistry).forEach(key => {
    if (key === 'dock') return;
    const winCfg = windowRegistry[key];
    if (winCfg.ref && !winCfg.ref.isDestroyed() && winCfg.ref.isVisible()) {
      activeKeys.push(key);
    }
  });
  const dockCfg = windowRegistry['dock'];
  if (dockCfg && dockCfg.ref && !dockCfg.ref.isDestroyed()) {
    dockCfg.ref.webContents.send('active-windows', activeKeys);
  }
}

export function setChatOverlaySize(mode: 'main' | 'sub1' | 'sub2', width: number, height: number): void {
  const key = mode === 'main' ? 'chatOverlay' : (mode === 'sub1' ? 'chatOverlaySub' : 'chatOverlaySub2');
  const winCfg = windowRegistry[key];
  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    const b = winCfg.ref.getBounds();
    winCfg.ref.setBounds({ x: b.x, y: b.y, width, height });
  }
}

export function setFocusedChatSize(width: number, height: number): void {
  const win = windowRegistry.focusedChat.ref;
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  win.setBounds({
    x: bounds.x,
    y: bounds.y,
    width: Math.max(360, Math.round(width)),
    height: Math.max(360, Math.round(height))
  });
}

export function sendPlaySound(data: {
  label: string;
  soundFile: string;
  volume?: number;
  spawnTime?: string;
  offset?: number;
  isCustom?: boolean;
  isAlreadyRecorded?: boolean;
  isPreview?: boolean;
  logMessage?: string;
}): void {
  const cfg = config.load();
  const sidebarPos = cfg.sidebarPosition || 'right';
  const isDock = sidebarPos === 'dock' || sidebarPos === 'dock-top';
  const showOnOverlay = !!cfg.showSidebarToastOnOverlay;

  // 1. 알람 로그 데이터베이스에 기록 (테스트/미리보기가 아닐 때만)
  if (!data.isPreview) {
    let type: 'boss' | 'custom' | 'word' | 'wave' | 'buff' | 'etc' = 'etc';
    let title = '알림';
    let message = data.logMessage || data.label;

    if (data.logMessage) {
      if (data.logMessage.startsWith('[지정 단어]') || data.logMessage.startsWith('[단어]')) {
        type = 'word';
        title = '지정 단어 알림';
      } else if (data.logMessage.startsWith('[웨이브]') || data.logMessage.startsWith('[몬스터 웨이브]')) {
        type = 'wave';
        title = '몬스터 웨이브 알림';
      } else if (data.logMessage.startsWith('[버프]')) {
        type = 'buff';
        title = '버프 타이머 알림';
      }
    }

    if (type === 'etc') {
      const isBoss = (data.spawnTime && data.spawnTime !== 'undefined' && data.spawnTime !== 'null') && !data.isCustom;
      if (isBoss) {
        type = 'boss';
        title = '필드보스 출현 알림';
        const offsetMin = data.offset ?? 0;
        message = offsetMin === 0 
          ? `[${data.spawnTime}] [${data.label}] 출현!` 
          : `[${data.spawnTime}] [${data.label}] ${offsetMin}분 전`;
      } else if (data.isCustom) {
        if (data.label === '지정 단어 알림') {
          type = 'word';
          title = '지정 단어 알림';
        } else if (data.label === '몬스터 웨이브 종료 대기 알림') {
          type = 'wave';
          title = '몬스터 웨이브 알림';
        } else {
          type = 'custom';
          title = '커스텀 알림';
        }
      }
    }

    diaryDb.addAlarmLog(type, title, message);
  }

  // 2. 토스트 노출 규칙 설정 (미리보기와 실제 알람 동일 적용)
  const shouldShowToastOnIndex = !areAllWindowsHidden() && !isDock && !showOnOverlay;
  const shouldShowToastOnOverlay = !areAllWindowsHidden() && (isDock || showOnOverlay);

  // 3. index.html (메인 창) 처리: 사운드는 여기서만 재생, 토스트는 조건 만족 시 노출
  const isMuted = !data.isPreview && !!cfg.masterMute;
  const effectiveSoundFile = isMuted ? '' : data.soundFile;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('play-sound', {
      ...data,
      soundFile: effectiveSoundFile,
      showToast: shouldShowToastOnIndex
    });
  }

  // 4. gameOverlayWindow (오버레이 창) 처리: 사운드 파일은 제거(비움), 토스트는 조건 만족 시 노출
  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed()) {
    gameOverlayWindow.webContents.send('play-sound', {
      ...data,
      soundFile: '', // 중복 재생 방지를 위해 사운드 정보 제거
      showToast: shouldShowToastOnOverlay
    });
  }
}

export function toggleMasterMute(): boolean {
  const current = config.load();
  const next = !current.masterMute;
  config.save({ masterMute: next });
  broadcastConfig();
  log(`[SOUND] Master mute toggled: ${next}`);
  return next;
}

export function openAndHighlightWindow(key: string): void {
  if (areAllWindowsHidden()) restoreUserHiddenWindows();
  const winCfg = windowRegistry[key];
  if (!winCfg) return;

  const sendHighlight = (win: BrowserWindow) => {
    setTimeout(() => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('highlight-alarm-settings');
      }
    }, 350);
  };

  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    showWindowUnlessHidden(winCfg.ref, true);
    if (userWindowVisibility.canShow(winCfg.ref)) winCfg.ref.focus();
    sendHighlight(winCfg.ref);
  } else {
    let success = false;
    switch (key) {
      case 'bossSettings':
        success = toggleBossSettingsWindow();
        break;
      case 'wordAlarm':
        success = toggleWordAlarmWindow();
        break;
      case 'buffTimer':
        success = toggleBuffTimerWindow();
        break;
      case 'xpHud':
        success = toggleXpHudWindow();
        break;
    }

    if (success && winCfg.ref) {
      winCfg.ref.webContents.once('did-finish-load', () => {
        sendHighlight(winCfg.ref!);
      });
    }
  }
}


