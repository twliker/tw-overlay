/**
 * 창 관리 모듈 - WebContentsView + 동적 Z-Order 스택 버전
 */
import { BrowserWindow, WebContentsView, screen } from 'electron';
import type { WebContents } from 'electron';
import * as path from 'path';
import { MIN_W, MIN_H, IS_DEV, WindowPosition, SIDEBAR_HEIGHT, SIDEBAR_WIDTH, OVERLAY_TOOLBAR_HEIGHT, GameRect, POSITION_THRESHOLD, AppConfig, appState, FOCUS_RESTORE_DELAY_MS } from './constants';
import * as config from './config';
import * as bossNotifier from './bossNotifier';
import * as gallery from './galleryMonitor';
import * as trade from './tradeMonitor';
import * as tracker from './tracker';
import { log } from './logger';
import { buffTimerManager } from './buffTimerManager';
import * as diaryDb from './diaryDb';
import type { EquipmentDictionaryItem, WindowPositionKey } from '../shared/types';
import { copyDefaultWindowPosition } from '../shared/windowPositions';
import { collectIncompleteContents } from './contentsSummary';
import { getStandardOptions, isValidCoordinate } from './windowOptions';


// --- 상태 관리 ---
let activeWindowsStack: BrowserWindow[] = [];
let pendingCoefficientItem: EquipmentDictionaryItem | null = null;
let pendingEvolutionItem: EquipmentDictionaryItem | null = null;
let pendingSettingsTab: string | null = null;

function pushToStack(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return;
  activeWindowsStack = activeWindowsStack.filter(w => w !== win && !w.isDestroyed());
  activeWindowsStack.push(win);
}

function removeFromStack(win: BrowserWindow | null): void {
  activeWindowsStack = activeWindowsStack.filter(w => w !== win);
}

let focusDebounceTimer: NodeJS.Timeout | null = null;
let focusRestoreTimer: NodeJS.Timeout | null = null;
let suppressFocusRestore = false;

function attachStackListeners(win: BrowserWindow): void {
  win.on('focus', () => {
    pushToStack(win);
    if (focusDebounceTimer) clearTimeout(focusDebounceTimer);
    focusDebounceTimer = setTimeout(() => {
      bringGameAndOverlaysToTop();
    }, 50);
  });
  win.on('show', () => pushToStack(win));
  win.on('closed', () => removeFromStack(win));

  // 프로덕션 빌드에서는 단축키 등으로 개발자 도구가 열리는 것을 즉각 감지하여 강제 종료
  if (!IS_DEV) {
    win.webContents.on('devtools-opened', () => {
      try {
        win.webContents.closeDevTools();
      } catch {
        // 무시
      }
    });
  }

  pushToStack(win);
}

/** TW-Overlay 포커스 시: 게임 창을 우리 창 바로 아래에 배치하여 브라우저 위로 올림 */
function bringGameAndOverlaysToTop(): void {
  if (!gameRect) return;
  const gameHwndStr = tracker.getGameHwnd();
  if (!gameHwndStr) return;
  const focusedWin = BrowserWindow.getFocusedWindow();
  if (!focusedWin || focusedWin.isDestroyed()) return;
  // 포커스된 우리 창의 HWND를 기준점으로 게임을 바로 아래에 배치 (포커스 유지)
  const focusedHwnd = focusedWin.getNativeWindowHandle().readBigUInt64LE().toString();
  tracker.placeGameBelowWindow(focusedHwnd);
  // 나머지 오버레이도 게임 위로 재배치
  // force=true: placeGameBelowWindow로 게임이 이동한 후 game-overlay가 게임 뒤로 밀리는 것을 방지
  const hwnds = getAllWindowHwnds();
  if (hwnds.length > 0) {
    tracker.promoteWindows(gameHwndStr, hwnds, true);
  }
}

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let uniformColorView: WebContentsView | null = null;
let swordEnhanceView: WebContentsView | null = null;
let gameOverlayWindow: BrowserWindow | null = null;
let welcomeGuideWindow: BrowserWindow | null = null;

export function createGameOverlayWindow(): void {
  if (gameOverlayWindow) return;
  gameOverlayWindow = new BrowserWindow(getStandardOptions(0, 0, {
    skipTaskbar: true,
    alwaysOnTop: false,
    focusable: false,
    hasShadow: false
  }));
  gameOverlayWindow.setIgnoreMouseEvents(true);
  gameOverlayWindow.loadFile(path.join(__dirname, '..', 'game-overlay.html'));
  attachStackListeners(gameOverlayWindow);

  // 개발 환경에서만 테스트 편의를 위해 개발자 도구 자동 활성화
  if (IS_DEV) {
    gameOverlayWindow.webContents.openDevTools({ mode: 'detach' });
  }

  gameOverlayWindow.once('ready-to-show', () => {
    gameOverlayWindow?.showInactive();
    // 생성 직후 최신 설정 전송 (경험치 HUD 위치 등 반영용)
    gameOverlayWindow?.webContents.send('config-data', config.load());
  });

  // HTML 파싱 및 스크립트 로드 완료 후 확실하게 한 번 더 전송 (Race Condition 방지)
  gameOverlayWindow.webContents.on('did-finish-load', () => {
    gameOverlayWindow?.webContents.send('config-data', config.load());
  });

  gameOverlayWindow.on('closed', () => {
    gameOverlayWindow = null;
  });
}

// --- 창 레지스트리 정의 ---
interface ManagedWindow {
  ref: BrowserWindow | null;
  pos: WindowPosition;
  key: WindowPositionKey;
  html: string;
  width: number;
  height: number;
  skipTaskbar?: boolean;
  onOpen?: (win: BrowserWindow) => void;
  onClose?: () => void;
  calcPosition?: (gr: GameRect, pos: WindowPosition) => { x: number, y: number };
}

function applyChatOverlayClickThrough(win: BrowserWindow): void {
  const cfg = config.load();
  if (cfg.chatOverlayClickThrough) {
    win.setIgnoreMouseEvents(true, { forward: true });
  }
}

const windowRegistry: Record<string, ManagedWindow> = {
  settings: {
    ref: null, pos: copyDefaultWindowPosition('settings'), key: 'settings', html: 'settings.html', width: 1100, height: 720
  },
  gallery: { ref: null, pos: copyDefaultWindowPosition('gallery'), key: 'gallery', html: 'gallery.html', width: 450, height: 600 },
  abbreviation: { ref: null, pos: copyDefaultWindowPosition('abbreviation'), key: 'abbreviation', html: 'abbreviation.html', width: 540, height: 720 },
  equipmentDic: { ref: null, pos: copyDefaultWindowPosition('equipmentDic'), key: 'equipmentDic', html: 'equipment-dic.html', width: 1120, height: 800 },
  buffs: { ref: null, pos: copyDefaultWindowPosition('buffs'), key: 'buffs', html: 'buffs.html', width: 1080, height: 740 },
  bossSettings: { ref: null, pos: copyDefaultWindowPosition('bossSettings'), key: 'bossSettings', html: 'boss-settings.html', width: 460, height: 780 },
  etaRanking: { ref: null, pos: copyDefaultWindowPosition('etaRanking'), key: 'etaRanking', html: 'eta-ranking.html', width: 400, height: 600 },
  trade: { ref: null, pos: copyDefaultWindowPosition('trade'), key: 'trade', html: 'trade.html', width: 450, height: 600 },
  coefficientCalculator: { ref: null, pos: copyDefaultWindowPosition('coefficientCalculator'), key: 'coefficientCalculator', html: 'coefficient-calculator.html', width: 1420, height: 860 },
  contentsChecker: {
    ref: null, pos: copyDefaultWindowPosition('contentsChecker'), key: 'contentsChecker', html: 'contents-checker.html', width: 400, height: 1200,
    onClose: () => {
      broadcastConfig();
    }
  },
  focusedChat: {
    ref: null, pos: copyDefaultWindowPosition('focusedChat'), key: 'focusedChat', html: 'focused-chat.html', width: 460, height: 720,
    onClose: () => { void import('./chatLogProcessor').then(mod => mod.chatLogProcessor.clearFocusedChatSession()); }
  },
  evolutionCalculator: { ref: null, pos: copyDefaultWindowPosition('evolutionCalculator'), key: 'evolutionCalculator', html: 'evolution-calculator.html', width: 600, height: 720 },
  thesisCoreCalculator: { ref: null, pos: copyDefaultWindowPosition('thesisCoreCalculator'), key: 'thesisCoreCalculator', html: 'thesis-core-calculator.html', width: 850, height: 880 },
  magicStoneCalculator: { ref: null, pos: copyDefaultWindowPosition('magicStoneCalculator'), key: 'magicStoneCalculator', html: 'magic-stone-calculator.html', width: 400, height: 800 },
  customAlert: { ref: null, pos: copyDefaultWindowPosition('customAlert'), key: 'customAlert', html: 'custom-alert.html', width: 580, height: 640 },
  diary: { ref: null, pos: copyDefaultWindowPosition('diary'), key: 'diary', html: 'diary.html', width: 1400, height: 920 },
  uniformColor: { ref: null, pos: copyDefaultWindowPosition('uniformColor'), key: 'uniformColor', html: 'uniform-color.html', width: 360, height: 800 },
  swordEnhance: { ref: null, pos: copyDefaultWindowPosition('swordEnhance'), key: 'swordEnhance', html: 'sword-enhance.html', width: 1300, height: 850 },
  shoutHistory: { ref: null, pos: copyDefaultWindowPosition('shoutHistory'), key: 'shoutHistory', html: 'shout-history.html', width: 450, height: 600 },
  gameOverlay: { ref: null, pos: copyDefaultWindowPosition('gameOverlay'), key: 'gameOverlay', html: 'game-overlay.html', width: 0, height: 0 },
  buffTimer: { ref: null, pos: copyDefaultWindowPosition('buffTimer'), key: 'buffTimer', html: 'buff-timer.html', width: 900, height: 850 },
  xpHud: { ref: null, pos: copyDefaultWindowPosition('xpHud'), key: 'xpHud', html: 'xp-hud.html', width: 420, height: 1050 },
  scamDetector: { ref: null, pos: copyDefaultWindowPosition('scamDetector'), key: 'scamDetector', html: 'scam-detector.html', width: 480, height: 780 },
  sienaAura: { ref: null, pos: copyDefaultWindowPosition('sienaAura'), key: 'sienaAura', html: 'siena-aura.html', width: 1230, height: 930 },
  wordAlarm: { ref: null, pos: copyDefaultWindowPosition('wordAlarm'), key: 'wordAlarm', html: 'word-alarm.html', width: 450, height: 950 },
  discordAlarm: { ref: null, pos: copyDefaultWindowPosition('discordAlarm'), key: 'discordAlarm', html: 'discord-alarm.html', width: 450, height: 950 },
  huntingPathSimulator: { ref: null, pos: copyDefaultWindowPosition('huntingPathSimulator'), key: 'huntingPathSimulator', html: 'hunting-path-simulator.html', width: 860, height: 800 },
  stopwatch: { ref: null, pos: copyDefaultWindowPosition('stopwatch'), key: 'stopwatch', html: 'stopwatch.html', width: 870, height: 750 },
  chatOverlay: {
    ref: null,
    pos: copyDefaultWindowPosition('chatOverlay'),
    key: 'chatOverlay',
    html: 'chat-overlay.html',
    width: 450,
    height: 400,
    skipTaskbar: true,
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
    }
  },
  chatOverlaySub: {
    ref: null,
    pos: copyDefaultWindowPosition('chatOverlaySub'), // Main 창과 겹치지 않게 기본 Y축 오프셋을 240으로 배치
    key: 'chatOverlaySub',
    html: 'chat-overlay.html',
    width: 450,
    height: 400,
    skipTaskbar: true,
    onOpen: (win) => {
      applyChatOverlayClickThrough(win);
      win.webContents.send('chat-overlay-mode', 'sub1');
    },
    onClose: () => {
      // 게임 창 최소화 등으로 인해 닫히는 동작에서는 설정 저장을 무시하기 위해,
      // config 저장 및 isChatOverlaySubVisible 변수 갱신은 toggleSubWindow()에서만 수행합니다.
      broadcastConfig();
    }
  },
  chatOverlaySub2: {
    ref: null,
    pos: copyDefaultWindowPosition('chatOverlaySub2'), // Main 창과 겹치지 않게 기본 Y축 오프셋을 40으로 배치
    key: 'chatOverlaySub2',
    html: 'chat-overlay.html',
    width: 450,
    height: 400,
    skipTaskbar: true,
    onOpen: (win) => {
      applyChatOverlayClickThrough(win);
      win.webContents.send('chat-overlay-mode', 'sub2');
    },
    onClose: () => {
      // 게임 창 최소화 등으로 인해 닫히는 동작에서는 설정 저장을 무시하기 위해,
      // config 저장 및 isChatOverlaySub2Visible 변수 갱신은 toggleSubWindow()에서만 수행합니다.
      broadcastConfig();
    }
  },
  dock: {
    ref: null,
    pos: copyDefaultWindowPosition('dock'),
    key: 'dock',
    html: 'dock.html',
    width: 800,
    height: 380,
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
    }
  }
};

let gameRect: GameRect | null = null;
let physicalGameRect: GameRect | null = null; // syncOverlay 재호출용 물리(Win32) 좌표 — DIP 이중 변환 방지
let isGameFullscreen = false;
let lastForegroundSize: { width: number; height: number } | null = null;
let overlayPos: WindowPosition = copyDefaultWindowPosition('overlay');
let isTracking = false;
interface ProgrammaticMove {
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  /**
   * setPosition/setBounds 직후 Windows가 중간 move 이벤트를 보내는 짧은 구간만
   * 좌표 불일치를 허용합니다. 최종 목표 좌표 일치는 시간과 무관하게 소비합니다.
   */
  ignoreMismatchUntil: number;
}

const programmaticMoves: Record<string, ProgrammaticMove> = {};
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

function setProgrammaticMove(key: string, x?: number, y?: number): void {
  if (x === undefined || y === undefined) return;
  const win = key === 'main'
    ? mainWindow
    : key === 'overlay'
      ? overlayWindow
      : windowRegistry[key as WindowPositionKey]?.ref;
  const bounds = win && !win.isDestroyed() ? win.getBounds() : { x, y };
  programmaticMoves[key] = {
    x,
    y,
    fromX: bounds.x,
    fromY: bounds.y,
    ignoreMismatchUntil: Date.now() + 1000,
  };
}

function consumeProgrammaticMove(key: string, win?: BrowserWindow | null): boolean {
  const pending = programmaticMoves[key];
  if (!pending) return false;

  if (win && !win.isDestroyed()) {
    const bounds = win.getBounds();
    const reachedTarget = Math.abs(bounds.x - pending.x) <= POSITION_THRESHOLD
      && Math.abs(bounds.y - pending.y) <= POSITION_THRESHOLD;
    if (reachedTarget) {
      delete programmaticMoves[key];
      return true;
    }

    // Windows가 X/Y를 나누어 적용하며 보내는 중간 이벤트만 무시합니다.
    // 명령 전 좌표와 목표 좌표가 만드는 범위를 벗어나면 즉시 사용자 드래그로 간주합니다.
    const isWithinMovePath = (
      value: number,
      from: number,
      to: number,
    ) => value >= Math.min(from, to) - POSITION_THRESHOLD
      && value <= Math.max(from, to) + POSITION_THRESHOLD;
    const isNativeIntermediateMove = isWithinMovePath(bounds.x, pending.fromX, pending.x)
      && isWithinMovePath(bounds.y, pending.fromY, pending.y);
    if (Date.now() <= pending.ignoreMismatchUntil && isNativeIntermediateMove) return true;
  }

  delete programmaticMoves[key];
  return false;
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

function savePosition(winType: WindowPositionKey, pos: WindowPosition, immediate = false) {
  const currentCfg = config.load();
  const positions = { ...(currentCfg.positions || {}), [winType]: { ...pos } };
  config.markStoredPosition(winType);
  if (immediate) config.saveImmediate({ positions });
  else config.save({ positions });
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

export function createSplashWindow(): BrowserWindow {
  splashWindow = new BrowserWindow(getStandardOptions(400, 500, {
    center: true, skipTaskbar: true, resizable: false, movable: false, focusable: false,
    webPreferences: { preload: path.join(__dirname, '..', 'splashPreload.js'), contextIsolation: true, nodeIntegration: false }
  }));
  splashWindow.setIgnoreMouseEvents(true);
  splashWindow.loadFile(path.join(__dirname, '..', 'splash.html'));
  splashWindow.once('ready-to-show', () => { splashWindow?.show(); });
  return splashWindow;
}

export const getWelcomeGuideWindow = () => welcomeGuideWindow;

export function createWelcomeGuideWindow(): void {
  if (welcomeGuideWindow && !welcomeGuideWindow.isDestroyed()) {
    welcomeGuideWindow.focus();
    return;
  }
  welcomeGuideWindow = new BrowserWindow(getStandardOptions(870, 720, {
    center: true,
    resizable: false,
    alwaysOnTop: true,
    focusable: true
  }));
  welcomeGuideWindow.loadFile(path.join(__dirname, '..', 'welcome-guide.html'));
  attachStackListeners(welcomeGuideWindow);
  welcomeGuideWindow.once('ready-to-show', () => {
    welcomeGuideWindow?.show();
  });
  welcomeGuideWindow.on('closed', () => {
    welcomeGuideWindow = null;
  });
}

export function toggleWelcomeGuideWindow(): boolean {
  if (welcomeGuideWindow && !welcomeGuideWindow.isDestroyed()) {
    welcomeGuideWindow.close();
    welcomeGuideWindow = null;
    return false;
  }
  createWelcomeGuideWindow();
  return true;
}

export function closeSplashWindow(): void {
  if (mandatoryUpdateLock) return; // 필수 업데이트 진행 중에는 스플래시 유지
  if (splashWindow) {
    splashWindow.close();
    splashWindow = null;

    // 스플래시가 닫힌 후, 최초 실행이면 웰컴 가이드를 띄움
    const cfg = config.load();
    if (cfg.hasSeenWelcomeGuide === undefined || !cfg.hasSeenWelcomeGuide) {
      createWelcomeGuideWindow();
    }
  }
}

/** 필수 업데이트 잠금 설정 — 잠금 중에는 스플래시만 표시 */
export function setMandatoryUpdateLock(lock: boolean): void {
  mandatoryUpdateLock = lock;
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.setIgnoreMouseEvents(false);
    splashWindow.setAlwaysOnTop(lock);
    if (lock) splashWindow.focus();
  }
  if (lock) {
    // 사이드바, 오버레이, 모든 독립 창 숨기기
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
    Object.values(windowRegistry).forEach(winCfg => {
      if (winCfg.ref && !winCfg.ref.isDestroyed()) winCfg.ref.hide();
    });
  }
}

export function createMainWindow(): BrowserWindow {
  const cfg = config.load();
  isOverlayVisible = cfg.overlayVisible !== false;
  isClickThrough = !!cfg.chatOverlayClickThrough;
  // focusable: true로 변경하여 클릭 신호 수신 안정화
  mainWindow = new BrowserWindow(getStandardOptions(SIDEBAR_WIDTH, SIDEBAR_HEIGHT, { skipTaskbar: true, resizable: false, thickFrame: false, focusable: true, acceptFirstMouse: true }));
  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));
  mainWindow.on('ready-to-show', () => {
    if (IS_DEV) mainWindow?.webContents.openDevTools({ mode: 'detach' });
    mainWindow?.webContents.send('config-data', config.load());
    mainWindow?.webContents.send('click-through-status', isClickThrough);
  });
  mainWindow.on('move', () => { consumeProgrammaticMove('main', mainWindow); });
  attachStackListeners(mainWindow);
  return mainWindow;
}

function createOverlayWindow(targetUrl?: string): void {
  if (overlayWindow) return;
  const cfg = config.load();
  let isClosing = false;
  overlayWindow = new BrowserWindow(getStandardOptions(cfg.width, cfg.height, { minWidth: MIN_W, minHeight: MIN_H, skipTaskbar: true }));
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
  overlayWindow.on('move', () => {
    // 전체화면(isGameFullscreen) 상태일 때는 사용자 이동 오프셋을 덮어쓰거나 저장하지 않음 (창모드 복귀 시 위치 유지를 위해)
    if (isClosing || consumeProgrammaticMove('overlay', overlayWindow) || isApplyingSize || !overlayWindow || isGameFullscreen) return;
    const b = overlayWindow.getBounds();
    if (isTracking && gameRect) {
      overlayPos.offsetX = b.x - gameRect.x;
      overlayPos.offsetY = b.y - gameRect.y;
      savePosition('overlay', overlayPos);
    }
  });

  // 헤더 자동 숨김: 이벤트 기반 (mouseenter/mouseleave IPC)
  let mouseInToolbar = false;
  let mouseInWcv = false;
  let toolbarHideTimeout: NodeJS.Timeout | null = null;
  isToolbarShown = false;

  const showToolbar = () => {
    if (toolbarHideTimeout) { clearTimeout(toolbarHideTimeout); toolbarHideTimeout = null; }
    if (!isToolbarShown && !isClickThrough) { isToolbarShown = true; updateViewBounds(); }
  };
  const scheduleHide = () => {
    if (toolbarHideTimeout) clearTimeout(toolbarHideTimeout);
    toolbarHideTimeout = setTimeout(() => {
      if (!overlayWindow || overlayWindow.isDestroyed() || mouseInToolbar || mouseInWcv) return;
      // bounds 변경으로 인한 허위 leave 이벤트 방어: 실제 커서 위치 1회 검증
      const cursor = screen.getCursorScreenPoint();
      const b = overlayWindow.getBounds();
      if (cursor.x >= b.x && cursor.x < b.x + b.width && cursor.y >= b.y && cursor.y < b.y + b.height) return;
      isToolbarShown = false; updateViewBounds();
    }, 300);
  };

  // WCV 영역 마우스 이벤트 (overlay-view-preload에서 전송)
  view.webContents.ipc.on('overlay-wcv-mouse-enter', () => { mouseInWcv = true; showToolbar(); });
  view.webContents.ipc.on('overlay-wcv-mouse-leave', () => { mouseInWcv = false; if (!mouseInToolbar) scheduleHide(); });

  // 툴바 영역 마우스 이벤트 (overlay.html에서 전송)
  overlayWindow.webContents.ipc.on('toolbar-mouse-enter', () => { mouseInToolbar = true; showToolbar(); });
  overlayWindow.webContents.ipc.on('toolbar-mouse-leave', () => { mouseInToolbar = false; if (!mouseInWcv) scheduleHide(); });

  overlayWindow.once('ready-to-show', () => {
    updateViewBounds();
    if (isOverlayVisible) {
      overlayWindow?.show();
      sendActiveWindowsStatus();
      if (physicalGameRect) { isTracking = false; syncOverlay(physicalGameRect); }
    }
    overlayWindow?.webContents.send('config-data', config.load());
    if (IS_DEV) { overlayWindow?.webContents.openDevTools({ mode: 'detach' }); view?.webContents.openDevTools({ mode: 'detach' }); }
    if (onOverlayReady) onOverlayReady();
  });
  overlayWindow.on('closed', () => {
    if (toolbarHideTimeout) { clearTimeout(toolbarHideTimeout); toolbarHideTimeout = null; }
    if (view) { try { view.webContents.close(); } catch (e) { } view = null; }
    overlayWindow = null; isTracking = false; isClickThrough = false;
    sendActiveWindowsStatus();
  });
  attachStackListeners(overlayWindow);
}

function getOverlapArea(
  rect1: { x: number; y: number; w: number; h: number },
  rect2: { x: number; y: number; w: number; h: number }
): number {
  const xLeft = Math.max(rect1.x, rect2.x);
  const yTop = Math.max(rect1.y, rect2.y);
  const xRight = Math.min(rect1.x + rect1.w, rect2.x + rect2.w);
  const yBottom = Math.min(rect1.y + rect1.h, rect2.y + rect2.h);

  if (xRight > xLeft && yBottom > yTop) {
    return (xRight - xLeft) * (yBottom - yTop);
  }
  return 0;
}

function isVisibleOnScreens(x: number, y: number, width: number, height: number): boolean {
  return screen.getAllDisplays().some(display => {
    const overlapArea = getOverlapArea(
      { x, y, w: width, h: height },
      { x: display.bounds.x, y: display.bounds.y, w: display.bounds.width, h: display.bounds.height }
    );
    // 단 1픽셀이라도 어느 모니터와 겹치면 사용자가 의도한 위치로 간주합니다.
    // 모든 모니터와의 교차 면적이 0일 때만 완전한 화면 이탈입니다.
    return overlapArea > 0;
  });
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
  if (key === 'dock' || isVisibleOnScreens(x, y, width, height)) return { x, y, recovered: false };

  const targetDisplay = screen.getDisplayNearestPoint({ x: anchorRect.x, y: anchorRect.y });
  const workArea = targetDisplay.workArea;
  const recoveredX = Math.round(workArea.x + (workArea.width - width) / 2);
  const recoveredY = Math.round(workArea.y + (workArea.height - height) / 2);

  log(`[WINDOW_POS] Window ${key} is completely outside all displays (x=${x}, y=${y}). Centering window.`);
  const winCfg = windowRegistry[key];
  winCfg.pos = {
    offsetX: recoveredX - (anchorRect.x + anchorRect.width),
    offsetY: recoveredY - anchorRect.y,
  };
  savePosition(key, winCfg.pos);
  return { x: recoveredX, y: recoveredY, recovered: true };
}

function recoverCompletelyOffscreenBrowserOverlay(
  anchorRect: GameRect,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; recovered: boolean } {
  if (isVisibleOnScreens(x, y, width, height)) return { x, y, recovered: false };

  const targetDisplay = screen.getDisplayNearestPoint({ x: anchorRect.x, y: anchorRect.y });
  const workArea = targetDisplay.workArea;
  const recoveredX = Math.round(workArea.x + (workArea.width - width) / 2);
  const recoveredY = Math.round(workArea.y + (workArea.height - height) / 2);

  log(`[WINDOW_POS] Browser overlay is completely outside all displays (x=${x}, y=${y}). Centering window.`);
  // 브라우저 오버레이는 다른 보조 창과 달리 게임 우측 끝이 아니라 좌측 상단을 기준으로 저장합니다.
  overlayPos = {
    offsetX: recoveredX - anchorRect.x,
    offsetY: recoveredY - anchorRect.y,
  };
  savePosition('overlay', overlayPos);
  return { x: recoveredX, y: recoveredY, recovered: true };
}

function createToggleableWindow(key: WindowPositionKey, callbacks?: {
  onReady?: (win: BrowserWindow) => void,
  calcPosition?: (gr: GameRect, pos: WindowPosition) => { x: number, y: number }
}): boolean {
  const winCfg = windowRegistry[key];
  if (!winCfg || winCfg.ref) {
    if (winCfg?.ref) {
      winCfg.ref.close();
    }
    return false; // 닫힘
  }

  // 새 창이 열리므로 예약된 포커스 복구 취소 (레이스 컨디션 방지)
  if (focusRestoreTimer) {
    clearTimeout(focusRestoreTimer);
    focusRestoreTimer = null;
  }

  // 현재 게임 창이 있는 모니터(없으면 주 모니터)의 작업 영역 높이 확인
  const display = gameRect
    ? screen.getDisplayNearestPoint({ x: gameRect.x, y: gameRect.y })
    : screen.getPrimaryDisplay();
  const maxH = display.workAreaSize.height;

  // 설정된 높이가 모니터 높이보다 크면 클램핑
  let finalW = winCfg.width;
  let finalH = winCfg.height;
  if (key === 'chatOverlay') {
    const cfg = config.load();
    if (cfg.chatOverlayWidth) finalW = cfg.chatOverlayWidth;
    if (cfg.chatOverlayHeight) finalH = cfg.chatOverlayHeight;
  } else if (key === 'chatOverlaySub') {
    const cfg = config.load();
    if (cfg.chatOverlaySubWidth) finalW = cfg.chatOverlaySubWidth;
    if (cfg.chatOverlaySubHeight) finalH = cfg.chatOverlaySubHeight;
  } else if (key === 'chatOverlaySub2') {
    const cfg = config.load();
    if (cfg.chatOverlaySub2Width) finalW = cfg.chatOverlaySub2Width;
    if (cfg.chatOverlaySub2Height) finalH = cfg.chatOverlaySub2Height;
  } else if (key === 'focusedChat') {
    const cfg = config.load();
    if (cfg.focusedChatWidth) finalW = cfg.focusedChatWidth;
    if (cfg.focusedChatHeight) finalH = cfg.focusedChatHeight;
  } else if (key === 'contentsChecker') {
    const cfg = config.load();
    if (cfg.contentsCheckerWidth) finalW = cfg.contentsCheckerWidth;
    if (cfg.contentsCheckerHeight) finalH = cfg.contentsCheckerHeight;
  }
  finalH = Math.min(finalH, maxH - 40); // 상단 여백 등 고려하여 약간의 여유(40px) 둠

  const isResizable = ['chatOverlay', 'chatOverlaySub', 'chatOverlaySub2', 'focusedChat', 'contentsChecker'].includes(key);
  // Electron frameless + transparent 창은 Windows에서 네이티브 테두리 리사이즈 핸들이 작동하지 않음
  // contentsChecker는 불투명 창이므로 transparent: false로 두어 네이티브 리사이즈 활성화
  // chatOverlay 계열은 HTML 내 자체 드래그 핸들러를 사용하므로 투명도(transparent: true)를 강제 유지
  const needsTransparent = key !== 'contentsChecker';

  let isClosing = false;
  const win = new BrowserWindow(getStandardOptions(finalW, finalH, {
    skipTaskbar: !!winCfg.skipTaskbar,
    resizable: isResizable,
    thickFrame: isResizable,
    minWidth: key === 'focusedChat' ? 360 : (isResizable ? 200 : undefined),
    minHeight: key === 'focusedChat' ? 360 : (isResizable ? 200 : undefined),
    transparent: needsTransparent,
    backgroundColor: needsTransparent ? undefined : '#0f0e1a'
  }));
  if (isResizable) {
    win.setResizable(true);
  }
  winCfg.ref = win;
  // 창 생성 시 Windows가 기본 위치에 배치하면서 move 이벤트가 발생하므로,
  // ready-to-show에서 올바른 위치를 설정하기 전까지 위치 저장을 차단합니다.
  // 로딩 시간이 200ms를 넘을 수 있으므로 시간 기반 가드로 처리하면 안 됩니다.
  let isInitialPositionApplied = false;
  attachStackListeners(win);
  win.loadFile(path.join(__dirname, '..', winCfg.html));
  win.on('close', () => {
    isClosing = true;
  });

  win.on('resize', () => {
    if (isClosing) return;
    const b = win.getBounds();
    const cfg = config.load();
    if (key === 'chatOverlay') {
      cfg.chatOverlayWidth = b.width;
      cfg.chatOverlayHeight = b.height;
    } else if (key === 'chatOverlaySub') {
      cfg.chatOverlaySubWidth = b.width;
      cfg.chatOverlaySubHeight = b.height;
    } else if (key === 'chatOverlaySub2') {
      cfg.chatOverlaySub2Width = b.width;
      cfg.chatOverlaySub2Height = b.height;
    } else if (key === 'focusedChat') {
      cfg.focusedChatWidth = b.width;
      cfg.focusedChatHeight = b.height;
    } else if (key === 'contentsChecker') {
      cfg.contentsCheckerWidth = b.width;
      cfg.contentsCheckerHeight = b.height;
    }
    config.save(cfg);
  });

  win.on('ready-to-show', () => {
    if (gameRect) {
      let { x, y } = (callbacks?.calcPosition || winCfg.calcPosition)
        ? (callbacks?.calcPosition || winCfg.calcPosition)!(gameRect, winCfg.pos)
        : { x: Math.round(gameRect.x + gameRect.width + winCfg.pos.offsetX), y: Math.round(gameRect.y + winCfg.pos.offsetY) };

      // 채팅 오버레이 창(Main/Sub1/Sub2)의 경우
      if (key === 'chatOverlay' || key === 'chatOverlaySub' || key === 'chatOverlaySub2') {
        const cfg = config.load();
        const hasSavedPos = config.hasStoredPosition(key as WindowPositionKey);

        // 사용자가 수동 드래그하여 저장한 위치가 없을 때(최초 오픈)만 게임창 내부 범위로 강제 클램핑 처리
        if (!hasSavedPos) {
          const minY = gameRect.y;
          const maxY = Math.max(minY, gameRect.y + gameRect.height - finalH);
          y = Math.max(minY, Math.min(y, maxY));

          const minX = gameRect.x;
          const maxX = Math.max(minX, gameRect.x + gameRect.width - finalW);
          x = Math.max(minX, Math.min(x, maxX));
        }
      }

      // 숙제 체크리스트를 포함한 모든 보조 창에 동일한 완전 이탈 복구 규칙을 적용합니다.
      // 일부만 화면에 걸친 상태라면 isVisibleOnScreens가 true이므로 사용자 위치를 유지합니다.
      ({ x, y } = recoverCompletelyOffscreenWindow(key, gameRect, x, y, finalW, finalH));

      setProgrammaticMove(key, x, y);
      win.setPosition(x, y);
    } else {
      if (key === 'chatOverlay' || key === 'chatOverlaySub' || key === 'chatOverlaySub2') {
        log(`[CHAT_OVERLAY_POS] ready-to-show key=${key} gameRect=null => win.center()`);
      }
      win.center();
      const centeredBounds = win.getBounds();
      setProgrammaticMove(key, centeredBounds.x, centeredBounds.y);
    }
    isInitialPositionApplied = true;
    win.webContents.send('config-data', config.load());
    if (callbacks?.onReady || winCfg.onOpen) (callbacks?.onReady || winCfg.onOpen)!(win);
    win.show();
    sendActiveWindowsStatus();
    if (IS_DEV) win.webContents.openDevTools({ mode: 'detach' });
  });
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('config-data', config.load());
    if (key === 'chatOverlay') {
      win.webContents.send('chat-overlay-mode', 'main');
    } else if (key === 'chatOverlaySub') {
      win.webContents.send('chat-overlay-mode', 'sub1');
    } else if (key === 'chatOverlaySub2') {
      win.webContents.send('chat-overlay-mode', 'sub2');
    }

  });
  win.on('move', () => {
    // 전체화면(isGameFullscreen) 상태일 때는 사용자 이동 오프셋을 덮어쓰거나 저장하지 않음 (창모드 복귀 시 위치 유지를 위해)
    if (isClosing || !isInitialPositionApplied || consumeProgrammaticMove(key, winCfg.ref) || !winCfg.ref || !gameRect || isGameFullscreen) return;
    const b = winCfg.ref.getBounds();
    winCfg.pos = { offsetX: b.x - (gameRect.x + gameRect.width), offsetY: b.y - gameRect.y };
    savePosition(key, winCfg.pos);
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
    if (key === 'settings') pendingSettingsTab = null;

    // 창이 닫힐 때(사용자가 X를 누르거나, ESC로 닫거나 등) 게임으로 포커스 복구
    // 3단계 방어: isQuitting(앱 종료) → suppressFocusRestore(hideAll) → gameRect(게임 미추적)
    if (!appState.isQuitting && !suppressFocusRestore) {
      if (focusRestoreTimer) clearTimeout(focusRestoreTimer);
      focusRestoreTimer = setTimeout(() => {
        focusRestoreTimer = null;
        if (gameRect) {
          tracker.focusGameWindow();
        }
      }, FOCUS_RESTORE_DELAY_MS);
    }
  });
  return true; // 열림
}

export function toggleSettingsWindow(tabId?: string): void {
  const winCfg = windowRegistry['settings'];
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.show();
    winCfg.ref.focus();
    if (tabId) {
      if (winCfg.ref.webContents.isLoadingMainFrame()) {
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
export function toggleGalleryWindow(): boolean {
  return createToggleableWindow('gallery', {
    onReady: (win) => { gallery.updateWindows(null, win, null); if (onOverlayReady) onOverlayReady(); }
  });
}
export function toggleHuntingPathSimulatorWindow(): boolean { return createToggleableWindow('huntingPathSimulator'); }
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

/** 이미 열린 관리 창을 전면에 표시합니다. 열려 있지 않으면 false를 반환합니다. */
function showExistingManagedWindow(key: string): boolean {
  const win = windowRegistry[key]?.ref;
  if (!win || win.isDestroyed()) return false;
  win.show();
  win.focus();
  return true;
}

/** 이미 열린 관리 창으로 데이터를 전달하고 전면에 표시합니다. */
function sendToExistingManagedWindow(key: string, channel: string, payload: unknown): boolean {
  const win = windowRegistry[key]?.ref;
  if (!win || win.isDestroyed()) return false;
  win.webContents.send(channel, payload);
  win.show();
  win.focus();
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
export function sendEquipmentToEvolution(item: EquipmentDictionaryItem): void {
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
  } else if (windowKey === 'settings' && pendingSettingsTab) {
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
export function toggleCustomAlertWindow(): boolean { return createToggleableWindow('customAlert'); }
export function toggleUniformColorWindow(): void {
  const winCfg = windowRegistry['uniformColor'];
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.close();
    return;
  }

  // 1. 독립 창 생성 및 로드
  const win = new BrowserWindow(getStandardOptions(winCfg.width, winCfg.height));
  winCfg.ref = win;
  attachStackListeners(win);
  win.loadFile(path.join(__dirname, '..', winCfg.html));

  // 2. 외부 페이지용 WebContentsView 생성 및 부착
  uniformColorView = new WebContentsView({
    webPreferences: {
      backgroundThrottling: false,
      preload: path.join(__dirname, '..', 'overlay-view-preload.js')
    }
  });
  win.contentView.addChildView(uniformColorView);

  // 3. 뷰 영역 배치 (헤더 56px, 푸터 28px 제외)
  const b = win.getContentBounds();
  uniformColorView.setBounds({ x: 0, y: 56, width: b.width, height: b.height - 56 - 28 });

  // 4. URL 로드 및 CSS 교정 (여백 제거 및 배경색 통일)
  uniformColorView.webContents.loadURL('https://twsnowflower.github.io/uniform_color/spin.html');
  uniformColorView.webContents.on('did-finish-load', () => {
    if (uniformColorView) {
      uniformColorView.webContents.insertCSS('body { overflow: hidden !important; margin-top: -79px !important; margin-left: 0px !important; background: #0f121e !important; }', { cssOrigin: 'user' });
    }
  });

  let isInitialPositionApplied = false;
  win.once('ready-to-show', () => {
    if (gameRect) {
      let { x, y } = winCfg.calcPosition
        ? winCfg.calcPosition(gameRect, winCfg.pos)
        : { x: Math.round(gameRect.x + gameRect.width + winCfg.pos.offsetX), y: Math.round(gameRect.y + winCfg.pos.offsetY) };
      ({ x, y } = recoverCompletelyOffscreenWindow('uniformColor', gameRect, x, y, winCfg.width, winCfg.height));
      setProgrammaticMove('uniformColor', x, y);
      win.setPosition(x, y);
    } else {
      const initialBounds = win.getBounds();
      setProgrammaticMove('uniformColor', initialBounds.x, initialBounds.y);
    }
    isInitialPositionApplied = true;
    if (IS_DEV) {
      win.webContents.openDevTools({ mode: 'detach' });
      uniformColorView?.webContents.openDevTools({ mode: 'detach' });
    }
    win.show();
  });

  win.on('move', () => {
    // 전체화면(isGameFullscreen) 상태일 때는 사용자 이동 오프셋을 덮어쓰거나 저장하지 않음 (창모드 복귀 시 위치 유지를 위해)
    if (!isInitialPositionApplied || consumeProgrammaticMove('uniformColor', winCfg.ref) || !winCfg.ref || !gameRect || isGameFullscreen) return;
    const b = winCfg.ref.getBounds();
    winCfg.pos = { offsetX: b.x - (gameRect.x + gameRect.width), offsetY: b.y - gameRect.y };
    savePosition('uniformColor', winCfg.pos);
  });

  win.on('closed', () => {
    if (uniformColorView) {
      try { uniformColorView.webContents.close(); } catch (e) { }
      uniformColorView = null;
    }
    winCfg.ref = null;

    // 창이 닫힐 때 게임으로 포커스 복구 (createToggleableWindow과 동일한 패턴)
    if (!appState.isQuitting && !suppressFocusRestore) {
      if (focusRestoreTimer) clearTimeout(focusRestoreTimer);
      focusRestoreTimer = setTimeout(() => {
        focusRestoreTimer = null;
        if (gameRect) {
          tracker.focusGameWindow();
        }
      }, FOCUS_RESTORE_DELAY_MS);
    }
  });
}

export function toggleSwordEnhanceWindow(): void {
  const winCfg = windowRegistry.swordEnhance;
  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.close();
    return;
  }

  const win = new BrowserWindow(getStandardOptions(winCfg.width, winCfg.height));
  winCfg.ref = win;
  attachStackListeners(win);
  win.loadFile(path.join(__dirname, '..', winCfg.html));

  swordEnhanceView = new WebContentsView({
    webPreferences: {
      backgroundThrottling: false,
      preload: path.join(__dirname, '..', 'overlay-view-preload.js')
    }
  });
  win.contentView.addChildView(swordEnhanceView);

  const setViewBounds = () => {
    if (!swordEnhanceView) return;
    const bounds = win.getContentBounds();
    swordEnhanceView.setBounds({ x: 0, y: 56, width: bounds.width, height: bounds.height - 56 - 28 });
  };
  setViewBounds();
  win.on('resize', setViewBounds);
  swordEnhanceView.webContents.loadURL('https://twliker.github.io/tw-sword-enhance/');

  let isInitialPositionApplied = false;
  win.once('ready-to-show', () => {
    if (gameRect) {
      let { x, y } = { x: Math.round(gameRect.x + gameRect.width + winCfg.pos.offsetX), y: Math.round(gameRect.y + winCfg.pos.offsetY) };
      ({ x, y } = recoverCompletelyOffscreenWindow('swordEnhance', gameRect, x, y, winCfg.width, winCfg.height));
      setProgrammaticMove('swordEnhance', x, y);
      win.setPosition(x, y);
    } else {
      const initialBounds = win.getBounds();
      setProgrammaticMove('swordEnhance', initialBounds.x, initialBounds.y);
    }
    isInitialPositionApplied = true;
    if (IS_DEV) {
      win.webContents.openDevTools({ mode: 'detach' });
      swordEnhanceView?.webContents.openDevTools({ mode: 'detach' });
    }
    win.show();
  });

  win.on('move', () => {
    if (!isInitialPositionApplied || consumeProgrammaticMove('swordEnhance', winCfg.ref) || !winCfg.ref || !gameRect || isGameFullscreen) return;
    const bounds = winCfg.ref.getBounds();
    winCfg.pos = { offsetX: bounds.x - (gameRect.x + gameRect.width), offsetY: bounds.y - gameRect.y };
    savePosition('swordEnhance', winCfg.pos);
  });

  win.on('closed', () => {
    if (swordEnhanceView) {
      try { swordEnhanceView.webContents.close(); } catch { }
      swordEnhanceView = null;
    }
    winCfg.ref = null;

    if (!appState.isQuitting && !suppressFocusRestore) {
      if (focusRestoreTimer) clearTimeout(focusRestoreTimer);
      focusRestoreTimer = setTimeout(() => {
        focusRestoreTimer = null;
        if (gameRect) tracker.focusGameWindow();
      }, FOCUS_RESTORE_DELAY_MS);
    }
  });
}

export function toggleShoutHistoryWindow(): boolean { return createToggleableWindow('shoutHistory'); }
export function toggleDiaryWindow(): boolean { return createToggleableWindow('diary'); }
export function openScamDetectorWindow(): boolean {
  const winCfg = windowRegistry['scamDetector'];
  if (winCfg && winCfg.ref && !winCfg.ref.isDestroyed()) {
    winCfg.ref.show();
    winCfg.ref.focus();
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

  const winCfg = windowRegistry['dock'];
  if (winCfg.ref && !winCfg.ref.isDestroyed()) {
    if (winCfg.ref.isVisible()) {
      isDockVisible = false;
      winCfg.ref.close();
    } else {
      isDockVisible = true;
      winCfg.ref.show();
      if (gameRect) {
        const { x, y } = winCfg.calcPosition!(gameRect, winCfg.pos);
        winCfg.ref.setPosition(x, y);
      }
    }
  } else {
    isDockVisible = true;
    createToggleableWindow('dock');
  }
}
export function toggleContentsCheckerWindow(): boolean {
  isContentsCheckerVisible = !isContentsCheckerVisible;
  config.save({ contentsCheckerEnabled: isContentsCheckerVisible });

  const contentsWinCfg = windowRegistry['contentsChecker'];
  if (isContentsCheckerVisible) {
    if (!contentsWinCfg.ref || contentsWinCfg.ref.isDestroyed()) {
      createToggleableWindow('contentsChecker', {
        onReady: (win) => {
          import('./contentsChecker').then(mod => {
            mod.init();
            win.webContents.send('config-data', config.load());
          });
        }
      });
    }
  } else {
    if (contentsWinCfg.ref && !contentsWinCfg.ref.isDestroyed()) {
      contentsWinCfg.ref.close();
    }
  }
  broadcastConfig();
  return isContentsCheckerVisible;
}

export function toggleStopwatchWindow(): boolean {
  return createToggleableWindow('stopwatch');
}


export function getAllWindowHwnds(): string[] {
  const dockWin = windowRegistry.dock?.ref;
  
  // 1. 일반 서브 창들 추출 (사이드바, 독바, 게임 오버레이 제외)
  const subWindows = activeWindowsStack.filter(win => 
    win && !win.isDestroyed() && win.isVisible() && 
    win !== mainWindow && win !== dockWin && win !== gameOverlayWindow
  );

  // 가장 최근에 포커스된 창(스택의 맨 뒤 원소)이 가장 위에 오도록(배열의 맨 앞) 순서를 뒤집습니다.
  subWindows.reverse();

  // 2. 최종 순서 배열 조립: [일반 서브 창들, 메인 사이드바/독바, 게임 오버레이]
  // 정방향 루프로 Z-Order를 깔기 때문에, 앞쪽에 배치된 서브 창들이 가장 위로 올라오게 됩니다.
  const orderedWindows: BrowserWindow[] = [...subWindows];

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    orderedWindows.push(mainWindow);
  }
  if (dockWin && !dockWin.isDestroyed() && dockWin.isVisible()) {
    orderedWindows.push(dockWin);
  }
  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed() && gameOverlayWindow.isVisible()) {
    orderedWindows.push(gameOverlayWindow);
  }

  const results: string[] = [];
  for (const win of orderedWindows) {
    if (win && !win.isDestroyed()) {
      try {
        const handle = win.getNativeWindowHandle();
        if (handle && handle.length >= 8) {
          results.push(handle.readBigUint64LE().toString());
        } else if (handle && handle.length >= 4) {
          results.push(handle.readUInt32LE(0).toString());
        }
      } catch (e) {
        // 무시
      }
    }
  }
  return results;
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
export function toggleOverlay(): boolean { return setOverlayVisible(!isOverlayVisible); }

export function syncOverlay(currentRect: GameRect): void {
  if (!mainWindow || isApplyingSize) return;
  if (mandatoryUpdateLock) return; // 필수 업데이트 중에는 창 동기화 중지
  if (currentRect && currentRect.x > -10000) {
    const cfg = config.load();
    const sidebarPos = cfg.sidebarPosition || 'right';

    if (sidebarPos === 'dock' || sidebarPos === 'dock-top') {
      if (mainWindow.isVisible()) mainWindow.hide();
      const dockCfg = windowRegistry['dock'];
      if (!isDockVisible) {
        if (dockCfg.ref && !dockCfg.ref.isDestroyed()) {
          dockCfg.ref.close();
        }
      }
    } else {
      if (!mainWindow.isVisible()) mainWindow.show();
      const dockCfg = windowRegistry['dock'];
      if (dockCfg.ref && !dockCfg.ref.isDestroyed()) {
        dockCfg.ref.close();
      }
    }

    if (overlayWindow && isOverlayVisible && !overlayWindow.isVisible()) overlayWindow.show();

    // 포커스 상태에 따른 게임 해상도 크기 보정 (비활성화 시 해상도 축소 방어)
    if (currentRect.isForeground) {
      lastForegroundSize = { width: currentRect.width, height: currentRect.height };
    }
    const finalWidth = lastForegroundSize ? lastForegroundSize.width : currentRect.width;
    const finalHeight = lastForegroundSize ? lastForegroundSize.height : currentRect.height;

    // 물리 좌표를 보존 — applySettings에서 syncOverlay 재호출 시 이중 DIP 변환 방지
    physicalGameRect = { x: currentRect.x, y: currentRect.y, width: finalWidth, height: finalHeight, isForeground: currentRect.isForeground };
    // Win32 물리 좌표를 Electron 논리 좌표(DIP)로 변환
    // null을 전달하면 rect에 가장 가까운 모니터(= 게임 창이 있는 모니터)의 DPI를 자동 적용함.
    // mainWindow(사이드바)를 전달하면 사이드바가 다른 모니터에 있을 때 잘못된 DPI가 적용되므로 부적합.
    const dipRect = screen.screenToDipRect(null, {
      x: currentRect.x,
      y: currentRect.y,
      width: finalWidth,
      height: finalHeight
    });
    const gX = dipRect.x, gY = dipRect.y, gW = dipRect.width, gH = dipRect.height;
    const scaledGameRect = { x: gX, y: gY, width: gW, height: gH, isForeground: currentRect.isForeground };

    // 최소화 중 hideAll()이 gameRect를 비운 뒤 복원되는 첫 동기화에서도
    // 자동 복원 창이 저장 오프셋을 기준으로 배치되도록 최신 좌표를 먼저 게시한다.
    gameRect = scaledGameRect;

    // 게임 창이 올라가 있는 디스플레이 전체을 차지하는지 확인 (전체 화면 / Alt + Enter 대응)
    const display = screen.getDisplayMatching(dipRect);
    const isFullscreen = (
      gX === display.bounds.x &&
      gY === display.bounds.y &&
      gW === display.bounds.width &&
      gH === display.bounds.height
    );
    // 전체화면 진입/유지 중에는 사용자 오프셋 창을 움직이지 않습니다.
    // 전체화면에서 나온 첫 정상 rect는 즉시 반영해야 합니다. 이전 상태까지 조건에 넣으면
    // 폴링의 변경 감지가 한 번뿐인 경우 해당 위치가 영구히 복원되지 않습니다.
    const skipPositionSync = isFullscreen || (cfg.followGameWindow === false);
    isGameFullscreen = isFullscreen; // 전역 전체화면 플래그 동기화

    if (overlayWindow && isOverlayVisible) {
      const b = overlayWindow.getBounds();
      let newW = b.width, newH = b.height;
      if (!isTracking) isTracking = true;
      let finalX = Math.round(gX + overlayPos.offsetX), finalY = Math.round(gY + overlayPos.offsetY);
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
      if ((!skipPositionSync || recoveredOverlay.recovered) && (Math.abs(b.x - finalX) > POSITION_THRESHOLD || Math.abs(b.y - finalY) > POSITION_THRESHOLD || Math.abs(b.width - newW) > POSITION_THRESHOLD || Math.abs(b.height - newH) > POSITION_THRESHOLD)) {
        if (isValidCoordinate(finalX) && isValidCoordinate(finalY) && isValidCoordinate(newW) && isValidCoordinate(newH)) {
          setProgrammaticMove('overlay', finalX, finalY); overlayWindow.setBounds({ x: finalX, y: finalY, width: newW, height: newH });
        }
      }
    } else if (isOverlayVisible && !overlayWindow) createOverlayWindow();

    // --- 게임 전용 오버레이 동기화 ---
    // 게임 전용 오버레이는 게임 화면을 그대로 덮어야 하므로 전체화면 여부와 무관하게 항상 해상도를 맞춰야 합니다.
    if (!gameOverlayWindow) createGameOverlayWindow();
    if (gameOverlayWindow) {
      const b = gameOverlayWindow.getBounds();
      if (Math.abs(b.x - gX) > POSITION_THRESHOLD || Math.abs(b.y - gY) > POSITION_THRESHOLD || Math.abs(b.width - gW) > POSITION_THRESHOLD || Math.abs(b.height - gH) > POSITION_THRESHOLD) {
        if (isValidCoordinate(gX) && isValidCoordinate(gY) && isValidCoordinate(gW) && isValidCoordinate(gH)) {
          gameOverlayWindow.setBounds({ x: gX, y: gY, width: gW, height: gH });
        }
      }
      // 게임 복귀 시 숨겨진 상태면 다시 표시 (isDestroyed 재확인 후 처리)
      if (!gameOverlayWindow.isDestroyed() && !gameOverlayWindow.isVisible()) gameOverlayWindow.showInactive();
    }

    // --- 채팅 오버레이 자동 동기화 및 띄우기 ---
    if (isChatOverlayVisible) {
      const chatWinCfg = windowRegistry['chatOverlay'];
      if (!chatWinCfg.ref || chatWinCfg.ref.isDestroyed()) {
        createToggleableWindow('chatOverlay');
      } else {
        if (!chatWinCfg.ref.isVisible()) {
          chatWinCfg.ref.showInactive();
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
        createToggleableWindow('chatOverlaySub');
      } else {
        if (!subWinCfg.ref.isVisible()) {
          subWinCfg.ref.showInactive();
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
        createToggleableWindow('chatOverlaySub2');
      } else {
        if (!sub2WinCfg.ref.isVisible()) {
          sub2WinCfg.ref.showInactive();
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
        });
      } else {
        if (!contentsWinCfg.ref.isVisible()) {
          contentsWinCfg.ref.showInactive();
        }
      }
    }

    if (sidebarPos === 'dock' || sidebarPos === 'dock-top') {
      const dockCfg = windowRegistry['dock'];
      if (isDockVisible) {
        const { x, y } = dockCfg.calcPosition!(scaledGameRect, dockCfg.pos);
        if (!dockCfg.ref || dockCfg.ref.isDestroyed()) {
          createToggleableWindow('dock');
        } else {
          if (!dockCfg.ref.isVisible()) dockCfg.ref.showInactive();
          const b = dockCfg.ref.getBounds();
          // 독바는 전체화면 모드일 때도 게임 창 가장자리에 항상 도킹되어 보여야 함
          if (Math.abs(b.x - x) > POSITION_THRESHOLD || Math.abs(b.y - y) > POSITION_THRESHOLD) {
            if (isValidCoordinate(x) && isValidCoordinate(y)) {
              setProgrammaticMove('dock', x, y);
              dockCfg.ref.setPosition(x, y);
            }
          }
        }
      }
    } else {
      const currentSidebarB = mainWindow.getBounds();
      const edgePhysX = sidebarPos === 'left'
        ? currentRect.x
        : currentRect.x + currentRect.width;
      const edgeDipX = screen.screenToDipRect(null, { x: edgePhysX, y: currentRect.y, width: 1, height: 1 }).x;
      const newSidebarX = sidebarPos === 'left' ? edgeDipX - currentSidebarB.width : edgeDipX;
      const newSidebarY = gY + 30; // 상단 제목 표시줄 만큼 아래로 오프셋
      const newSidebarH = gH - 30; // 제목 표시줄 두께만큼 높이 축소

      // 사이드바는 전체화면 모드일 때도 게임 창 가장자리에 항상 도킹되어 보여야 함
      if (Math.abs(currentSidebarB.x - newSidebarX) > POSITION_THRESHOLD ||
        Math.abs(currentSidebarB.y - newSidebarY) > POSITION_THRESHOLD ||
        Math.abs(currentSidebarB.height - newSidebarH) > POSITION_THRESHOLD) {
        if (isValidCoordinate(newSidebarX) && isValidCoordinate(newSidebarY) && isValidCoordinate(currentSidebarB.width) && isValidCoordinate(newSidebarH)) {
          setProgrammaticMove('main', newSidebarX, newSidebarY);
          mainWindow.setBounds({ x: newSidebarX, y: newSidebarY, width: currentSidebarB.width, height: newSidebarH });
        }
      }
    }

    Object.keys(windowRegistry).forEach(key => {
      if (key === 'dock') return;
      const winCfg = windowRegistry[key];
      if (winCfg.ref && !winCfg.ref.isDestroyed() && winCfg.ref.isVisible()) {
        // 스케일링된 좌표(gX, y 등)를 기반으로 위치 계산
        let { x, y } = (winCfg.calcPosition)
          ? winCfg.calcPosition(scaledGameRect, winCfg.pos)
          : { x: Math.round(gX + gW + winCfg.pos.offsetX), y: Math.round(gY + winCfg.pos.offsetY) };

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

        if ((!skipPositionSync || recovery.recovered) && (Math.abs(b.x - x) > POSITION_THRESHOLD || Math.abs(b.y - y) > POSITION_THRESHOLD)) {
          if (isValidCoordinate(x) && isValidCoordinate(y)) {
            setProgrammaticMove(key, x, y);
            winCfg.ref.setPosition(x, y);
          }
        }
      }
    });
    closeSplashWindow();
    sendActiveWindowsStatus();
  } else {
    // 게임 창을 찾을 수 없는 경우: 사이드바/오버레이 숨김 및 추적 해제
    hideOverlayWindows();
    gameRect = null;
    physicalGameRect = null;
  }
}

export function applySettings(newSettings: Partial<AppConfig> & { isSidebarResize?: boolean }): void {
  if (newSettings.isSidebarResize && mainWindow) {
    const b = mainWindow.getBounds();
    const cfg = config.load();
    const sidebarPos = cfg.sidebarPosition || 'right';
    let newX = b.x;
    if (sidebarPos === 'left') {
      // 사이드바 우측 끝을 게임 좌측에 고정하면서 너비만 변경
      newX = b.x + b.width - newSettings.width!;
    }
    // X(right 방향)와 Y/H는 syncOverlay가 관리 — stale gameRect 사용 금지
    setProgrammaticMove('main', Math.round(newX), b.y);
    if (mainWindow.isVisible()) {
      if (isValidCoordinate(newX) && isValidCoordinate(b.y) && isValidCoordinate(newSettings.width) && isValidCoordinate(b.height)) {
        mainWindow.setBounds({ x: Math.round(newX), y: b.y, width: newSettings.width, height: b.height });
      }
    }

    // 열려있는 자식 창들도 재배치 (사이드바 X 변경에 따른 오프셋 보정)
    // 전체화면(isGameFullscreen) 상태일 때는 개별 오버레이 창들의 위치 조정을 건너뜁니다.
    if (gameRect && !isGameFullscreen) {
      Object.keys(windowRegistry).forEach(key => {
        const winCfg = windowRegistry[key];
        if (winCfg.ref && !winCfg.ref.isDestroyed() && winCfg.ref.isVisible()) {
          const { x, y } = winCfg.calcPosition
            ? winCfg.calcPosition(gameRect!, winCfg.pos)
            : { x: Math.round(gameRect!.x + gameRect!.width + winCfg.pos.offsetX), y: Math.round(gameRect!.y + winCfg.pos.offsetY) };

          const b = winCfg.ref.getBounds();
          if (Math.abs(b.x - x) > POSITION_THRESHOLD || Math.abs(b.y - y) > POSITION_THRESHOLD) {
            if (isValidCoordinate(x) && isValidCoordinate(y)) {
              setProgrammaticMove(key, x, y);
              winCfg.ref.setPosition(x, y);
            }
          }
        }
      });
    }
    return;
  }
  const sanitizedSettings = { ...newSettings };
  const current = config.load(), updated = { ...current, ...sanitizedSettings };
  const { isSidebarResize, ...saveSettings } = sanitizedSettings;
  config.save(saveSettings);
  if (overlayWindow) {
    isApplyingSize = true;
    const b = overlayWindow.getBounds();
    overlayWindow.setBounds({ x: b.x, y: b.y, width: Math.max(MIN_W, updated.width), height: Math.max(MIN_H, updated.height) });
    overlayWindow.setOpacity(updated.opacity);
    updateViewBounds();
    setTimeout(() => { isApplyingSize = false; }, 300);
  }
  [mainWindow, overlayWindow, gameOverlayWindow].forEach(win => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('config-data', updated);
    }
  });
  Object.values(windowRegistry).forEach(winCfg => {
    if (winCfg.ref && !winCfg.ref.isDestroyed()) {
      winCfg.ref.webContents.send('config-data', updated);
    }
  });

  if (newSettings.chatOverlayClickThrough !== undefined) {
    const chatWin = windowRegistry.chatOverlay.ref;
    if (chatWin && !chatWin.isDestroyed()) {
      chatWin.setIgnoreMouseEvents(newSettings.chatOverlayClickThrough, { forward: true });
    }
    const subWin = windowRegistry.chatOverlaySub.ref;
    if (subWin && !subWin.isDestroyed()) {
      subWin.setIgnoreMouseEvents(newSettings.chatOverlayClickThrough, { forward: true });
    }
    const sub2Win = windowRegistry.chatOverlaySub2.ref;
    if (sub2Win && !sub2Win.isDestroyed()) {
      sub2Win.setIgnoreMouseEvents(newSettings.chatOverlayClickThrough, { forward: true });
    }
  }

  if (newSettings.chatOverlayEnabled !== undefined) {
    isChatOverlayVisible = newSettings.chatOverlayEnabled;
    const chatWinCfg = windowRegistry['chatOverlay'];
    if (isChatOverlayVisible) {
      if (gameRect && (!chatWinCfg.ref || chatWinCfg.ref.isDestroyed())) {
        createToggleableWindow('chatOverlay');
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
      const w = newSettings.chatOverlayWidth ?? b.width;
      const h = newSettings.chatOverlayHeight ?? b.height;
      chatWinCfg.ref.setBounds({ x: b.x, y: b.y, width: w, height: h });
    }
  }

  if (newSettings.chatOverlaySubWidth !== undefined || newSettings.chatOverlaySubHeight !== undefined) {
    const subWinCfg = windowRegistry['chatOverlaySub'];
    if (subWinCfg.ref && !subWinCfg.ref.isDestroyed()) {
      const b = subWinCfg.ref.getBounds();
      const w = newSettings.chatOverlaySubWidth ?? b.width;
      const h = newSettings.chatOverlaySubHeight ?? b.height;
      subWinCfg.ref.setBounds({ x: b.x, y: b.y, width: w, height: h });
    }
  }

  if (newSettings.chatOverlaySub2Width !== undefined || newSettings.chatOverlaySub2Height !== undefined) {
    const sub2WinCfg = windowRegistry['chatOverlaySub2'];
    if (sub2WinCfg.ref && !sub2WinCfg.ref.isDestroyed()) {
      const b = sub2WinCfg.ref.getBounds();
      const w = newSettings.chatOverlaySub2Width ?? b.width;
      const h = newSettings.chatOverlaySub2Height ?? b.height;
      sub2WinCfg.ref.setBounds({ x: b.x, y: b.y, width: w, height: h });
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
}

export function toggleClickThrough(): boolean {
  const chatWin = windowRegistry.chatOverlay.ref;
  const subWin = windowRegistry.chatOverlaySub.ref;
  const sub2Win = windowRegistry.chatOverlaySub2.ref;
  // 오버레이 창들이 모두 닫혀 있다면 작동 무시
  if (!overlayWindow && (!chatWin || chatWin.isDestroyed()) && (!subWin || subWin.isDestroyed()) && (!sub2Win || sub2Win.isDestroyed())) {
    return false;
  }

  isClickThrough = !isClickThrough;

  // 1. 웹 브라우저 오버레이 투과 제어
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setIgnoreMouseEvents(isClickThrough);
    if (isClickThrough && isToolbarShown) { isToolbarShown = false; updateViewBounds(); }
    overlayWindow.webContents.send('click-through-status', isClickThrough);
  }

  // 2. 채팅 오버레이 투과 제어 및 설정 실시간 동기화/저장
  if (chatWin && !chatWin.isDestroyed()) {
    chatWin.setIgnoreMouseEvents(isClickThrough, { forward: true });
  }
  if (subWin && !subWin.isDestroyed()) {
    subWin.setIgnoreMouseEvents(isClickThrough, { forward: true });
  }
  if (sub2Win && !sub2Win.isDestroyed()) {
    sub2Win.setIgnoreMouseEvents(isClickThrough, { forward: true });
  }

  // Z-Order 재정렬 강제 적용 (비동기 스타일 갱신 딜레이 150ms 감안하여 지연 정렬 수행)
  setTimeout(() => {
    const gameHwndStr = tracker.getGameHwnd();
    if (gameHwndStr) {
      const hwnds = getAllWindowHwnds();
      if (hwnds.length > 0) {
        tracker.promoteWindows(gameHwndStr, hwnds, true);
      }
    }
  }, 150);

  config.save({ chatOverlayClickThrough: isClickThrough });
  const updatedCfg = config.load();
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send('config-data', updatedCfg);
  if (subWin && !subWin.isDestroyed()) subWin.webContents.send('config-data', updatedCfg);
  if (sub2Win && !sub2Win.isDestroyed()) sub2Win.webContents.send('config-data', updatedCfg);

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('click-through-status', isClickThrough);
    mainWindow.webContents.send('config-data', config.load());
  }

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

export function hideAll(): void {
  // 게임 종료/최소화 시 포커스 복구 억제 (closed 이벤트가 동기 발생하는 경우 방어)
  suppressFocusRestore = true;

  // 오버레이 창 종료 (Close)
  if (overlayWindow) {
    savePosition('overlay', overlayPos, true);
    if (view) { try { overlayWindow.contentView.removeChildView(view); view.webContents.close(); } catch (e) { } view = null; }
    overlayWindow.close();
    overlayWindow = null;
  }

  // 사이드바는 숨김 (Hide) - 앱 실행 유지를 위함
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.hide();
  }

  // 게임 전용 오버레이 숨김
  if (gameOverlayWindow && !gameOverlayWindow.isDestroyed() && gameOverlayWindow.isVisible()) {
    gameOverlayWindow.hide();
  }

  // 모든 유틸리티 창 종료 (Close)
  Object.values(windowRegistry).forEach(winCfg => {
    if (winCfg.ref && !winCfg.ref.isDestroyed()) {
      winCfg.ref.close(); // closed 이벤트에 의해 winCfg.ref = null 처리됨
    }
  });

  suppressFocusRestore = false;

  // closed 이벤트가 비동기 발생하는 경우를 대비하여 gameRect를 먼저 null 처리
  // → 타이머 콜백의 gameRect 체크가 최종 방어선 역할
  isTracking = false;
  gameRect = null; // 게임 상태 초기화
  physicalGameRect = null;
  // 최소화 전 전체화면 상태가 복원 후 첫 위치 동기화를 막지 않도록 전환 상태를 끊습니다.
  isGameFullscreen = false;
  Object.keys(programmaticMoves).forEach(key => delete programmaticMoves[key]);

  // 동기 closed에서 설정된 타이머도 정리
  if (focusRestoreTimer) {
    clearTimeout(focusRestoreTimer);
    focusRestoreTimer = null;
  }

  closeSplashWindow();
}

export function getMainWindow(): BrowserWindow | null {
  return (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : null;
}

export function hideOverlayWindows(): void {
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
  Object.keys(programmaticMoves).forEach(key => delete programmaticMoves[key]);
  closeSplashWindow();
}

/** 게임 프로세스가 끝났을 때만 세션에 종속된 해상도 캐시를 폐기합니다. */
export function resetGameSessionState(): void {
  lastForegroundSize = null;
  isGameFullscreen = false;
}
export function showGameExitReminder(): void {
  const cfg = config.load();
  if (!cfg.gameExitReminderEnabled || !cfg.gameExitReminderMessage?.trim()) return;

  const incompleteItems = collectIncompleteContents(cfg);

  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const winWidth = 500, winHeight = 560;

  const reminderWin = new BrowserWindow(getStandardOptions(winWidth, winHeight, {
    center: true, resizable: false, skipTaskbar: false, alwaysOnTop: true,
    transparent: false, backgroundColor: '#0f121e',
    x: Math.round((screenWidth - winWidth) / 2),
    y: Math.round((screenHeight - winHeight) / 2),
  }));

  reminderWin.loadFile(path.join(__dirname, '..', 'game-exit-reminder.html'));
  reminderWin.once('ready-to-show', () => {
    reminderWin.webContents.send('reminder-message', cfg.gameExitReminderMessage);
    reminderWin.webContents.send('incomplete-contents', incompleteItems);
    reminderWin.show();
    reminderWin.focus();
  });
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
  const shouldShowToastOnIndex = !isDock && !showOnOverlay;
  const shouldShowToastOnOverlay = isDock || showOnOverlay;

  // 3. index.html (메인 창) 처리: 사운드는 여기서만 무조건 재생, 토스트는 조건 만족 시 노출
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('play-sound', {
      ...data,
      soundFile: data.soundFile, // 사운드는 무조건 재생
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

export function openAndHighlightWindow(key: string): void {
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
    winCfg.ref.show();
    winCfg.ref.focus();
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


