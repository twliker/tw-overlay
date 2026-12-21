import { registerStopwatchIpc } from './stopwatchSession';
import {registerProfileToolsIpc} from './profileToolsIpc';
import {validateSettingsProfileWrite} from './profileSettingsAccess';
import {registerProfileChecklistIpc} from './profileChecklistIpc';
import {canControlProfileXp,checkpointManualProgress,getProfileRuntime} from './profileRuntime';
import { beginGameOverlayEdit, requestGameOverlayEditExit, finishGameOverlayEdit, cancelGameOverlayEdit, isGameOverlayEditRequest } from './gameOverlayEditSession';
import { beginNotificationEdit, requestNotificationEditExit, finishNotificationEdit, cancelNotificationEdit, canSaveNotificationEdit } from './notificationEditSession';
import { importChatFont, listChatFonts, readChatFont } from './customChatFonts';
import { registerCompanionFiles } from './companionFiles';
import { registerProfileIpc } from './profileIpc';
import {registerProfileSyncIpc,assertProfileSyncSettingsSender} from './profileSyncIpc';
import {getProfileCloudSync} from './profileCloudSync';
import {getDiaryProfileState,resolveDiaryProfileFilter,withManualDiaryProfile,getDiaryWeeklyTotals} from './diaryProfileAccess';
import {registerDiaryArchiveIpc} from './diaryArchiveIpc';
/**
 * IPC 이벤트 핸들러 모듈
 */
import { ipcMain, shell, app, BrowserWindow, dialog, screen, Menu } from 'electron';
import type { WebContents } from 'electron';
import * as path from 'path';
import * as config from './config';
import { log } from './logger';
import { AppConfig, QuickSlotItem, DEFAULT_CONFIG, IS_DEV } from './constants';
import { DEFAULT_HUD_POSITIONS } from '../shared/windowPositions';
import * as fs from 'fs';
import { resolveSafeChildFile } from './safePath';
import { chatLogManager } from './chatLogManager';
import { findRunningGamePath } from './chatLogPathFinder';
import { pathToFileURL } from 'url';
import {randomUUID} from 'node:crypto';
import * as wm from './windowManager';
import * as gallery from './galleryMonitor';
import * as trade from './tradeMonitor';
import * as optimizer from './optimizer';
import { fetchEtaRanking } from './etaRanking';
import { ALARM_LOG_TYPES, MAIN_CHAR_ID, type AlarmLogType } from '../shared/types';
import type { EtaRankingParams, EvolutionCalculatorSelection, SetupWizardInput, SetupWizardResult } from '../shared/types';
import { isProfileServer } from '../shared/playProfiles';
import { applyRuntimeSettings } from './runtimeSettings';
import { setWindowMouseMode } from './rendererHealthGuard';
import * as sm from './shortcutManager';
import { analytics } from './analytics';
import * as tracker from './tracker';
import { FOCUS_RESTORE_DELAY_MS } from './constants';
import * as diaryDb from './diaryDb';
import * as contentsChecker from './contentsChecker';
import * as backup from './backupManager';
import * as cloudSync from './cloudSyncManager';
import { buffTimerManager } from './buffTimerManager';
import * as scam from './scamMonitor';
import * as noticeManager from './noticeManager';
import * as tweakTransition from './tweakTransition';
import { discordNotifier } from './discordNotifier';
import { chatParser } from './chatParser';
import { abandonedTracker } from './abandonedTracker';
import { CHAT_OVERLAY_MIN_HEIGHT, CHAT_OVERLAY_MIN_WIDTH } from './managedWindowSizing';
import { buildTodaySummary, getLocalDateKey } from './todaySummary';
import {
  broadcastToAllWindows,
} from './windowMessaging';
import {
  syncWeeklyChatLogs,
  getRecentMonday,
  getDiaryRetentionStartDate,
  getSyncTargetLogFiles
} from './chatLogSyncManager';

let _registered = false;

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isFiniteInRange = (value: unknown, min: number, max: number): value is number => (
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
);
const isLimitedString = (value: unknown, maxLength: number, allowEmpty = true): value is string => (
  typeof value === 'string' && value.length <= maxLength && (allowEmpty || value.trim().length > 0)
);
const getDiaryLootKeywords = (): string[] => {
  const { lootKeywords } = config.loadFields(['lootKeywords'] as const);
  return Array.isArray(lootKeywords) ? lootKeywords : [];
};
const isSafeId = (value: unknown): value is string => (
  isLimitedString(value, 128, false) && /^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(value)
);

/** 게임과 외부 창은 건드리지 않고 현재 가시 TW-Overlay 창만 게임 위로 복원한다. */
function reconcileGameAttachedWindows(): void {
  const gameHwnd = tracker.getGameHwnd();
  if (!gameHwnd) return;
  tracker.reconcileGameZOrder(gameHwnd, wm.getAllWindowHwnds());
}
const isStringArray = (value: unknown, maxItems = 1_000, maxLength = 500): value is string[] => (
  Array.isArray(value)
  && value.length <= maxItems
  && value.every(item => isLimitedString(item, maxLength))
);
const isValidResetRule = (value: unknown): value is { type: 'daily' | 'weekly'; dayOfWeek?: number; hour?: number } => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rule = value as Record<string, unknown>;
  if (rule.type !== 'daily' && rule.type !== 'weekly') return false;
  if (rule.hour !== undefined && (!Number.isInteger(rule.hour) || !isFiniteInRange(rule.hour, 0, 23))) return false;
  if (rule.type === 'weekly' && (!Number.isInteger(rule.dayOfWeek) || !isFiniteInRange(rule.dayOfWeek, 0, 6))) return false;
  return true;
};
const isValidDateKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
};
const isValidYearMonthKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return false;
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
};
const isHttpUrl = (value: unknown, maxLength = 4_096): value is string => {
  if (!isLimitedString(value, maxLength, false)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

function isValidQuickSlot(value: unknown): value is QuickSlotItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const slot = value as unknown as Record<string, unknown>;
  return isLimitedString(slot.label, 100, false)
    && isLimitedString(slot.icon, 200)
    && isHttpUrl(slot.url, 4_096)
    && (slot.external === undefined || isBoolean(slot.external))
    && (slot.iconType === undefined || slot.iconType === 'icon' || slot.iconType === 'text')
    && (slot.textChar === undefined || isLimitedString(slot.textChar, 10));
}

const isPositiveInteger = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number => (
  Number.isInteger(value) && isFiniteInRange(value, 1, max)
);

function isValidEtaRankingParams(value: unknown): value is EtaRankingParams {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const params = value as Record<string, unknown>;
  return (params.sc === undefined || isFiniteInRange(params.sc, 0, 100_000))
    && (params.cc === undefined || isFiniteInRange(params.cc, 0, 100_000))
    && (params.page === undefined || isPositiveInteger(params.page, 10_000))
    && (params.search === undefined || isLimitedString(params.search, 200));
}

function isValidEquipmentItem(value: unknown): value is Record<string, unknown> & { name: string } {
  if (!isPlainObjectForIpc(value) || !isLimitedString(value.name, 300, false) || !isSafeExternalJsonValueForIpc(value)) return false;
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') <= 1_000_000;
  } catch {
    return false;
  }
}

/** 장비 사전 → 진화 계산기 전용 IPC 계약을 엄격히 검증한다. */
function isValidEvolutionCalculatorSelection(value: unknown): value is EvolutionCalculatorSelection {
  if (!isPlainObjectForIpc(value)) return false;
  const allowedParts: EvolutionCalculatorSelection['part'][] = [
    '', 'helm', 'armor', 'gloves', 'boots', 'wings', 'amulet', 'shield',
  ];
  const hasValidCategoryAndPart = value.category === 'weapon'
    ? value.part === ''
    : value.category === 'equipment' && allowedParts.includes(value.part as EvolutionCalculatorSelection['part']) && value.part !== '';
  return Object.keys(value).length === 3
    && hasValidCategoryAndPart
    && isLimitedString(value.itemName, 300, false);
}

function isPlainObjectForIpc(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function isSafeExternalJsonValueForIpc(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 20_000;
  if (Array.isArray(value)) return value.length <= 2_000 && value.every(child => isSafeExternalJsonValueForIpc(child, depth + 1));
  return isPlainObjectForIpc(value) && Object.keys(value).length <= 1_000
    && Object.entries(value).every(([key, child]) => key.length <= 200
      && !['__proto__', 'prototype', 'constructor'].includes(key)
      && isSafeExternalJsonValueForIpc(child, depth + 1));
}

/** 전체 화면 효과를 표시할 게임 오버레이를 준비하고 렌더러 이벤트를 전달합니다. */
function triggerGameOverlayEffect(
  channel: 'trigger-jellyppy-rain' | 'trigger-firework',
  logLifecycle = false,
): boolean {
  if (wm.areAllWindowsHidden()) return false;
  let overlayWin = wm.getGameOverlayWindow();
  let isNew = false;

  if (!overlayWin || overlayWin.isDestroyed()) {
    if (logLifecycle) log('[IPC] gameOverlayWindow not active. Creating window...');
    wm.createGameOverlayWindow();
    overlayWin = wm.getGameOverlayWindow();
    isNew = true;
  }
  if (!overlayWin || overlayWin.isDestroyed()) return false;

  const bounds = overlayWin.getBounds();
  if (bounds.width === 0 || bounds.height === 0 || !overlayWin.isVisible()) {
    if (logLifecycle) log('[IPC] gameOverlayWindow size is 0 or hidden. Restoring safe display bounds...');
    const trackedGameRect = wm.getGameRect();
    const safeBounds = trackedGameRect || screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
    overlayWin.setBounds({
      x: safeBounds.x,
      y: safeBounds.y,
      width: safeBounds.width,
      height: safeBounds.height,
    });
    wm.showWindowUnlessHidden(overlayWin);
  }

  overlayWin.setAlwaysOnTop(false);
  reconcileGameAttachedWindows();

  const sendEffect = () => {
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents.send(channel);
    }
  };
  if (logLifecycle) log('[IPC] Forwarding trigger-firework to gameOverlayWindow webContents.');
  if (isNew) overlayWin.webContents.once('did-finish-load', sendEffect);
  else sendEffect();

  return true;
}

export function register(): void {
  if (_registered) return;
  _registered = true;
  registerProfileIpc({close:wm.closeProfilesWindow});
  registerProfileSyncIpc();

  ipcMain.handle('contents-collapse', (event, collapsed: boolean) => {
    if (!isBoolean(collapsed)) return false;
    return wm.setContentsCheckerCollapsed(event.sender, collapsed);
  });

  ipcMain.on('get-default-config-sync', event => {
    event.returnValue = DEFAULT_CONFIG;
  });

  ipcMain.on('set-ignore-mouse-events', (event, ignore: boolean, options: { forward?: boolean }) => {
    if (!isBoolean(ignore) || (options !== undefined && (typeof options !== 'object' || options === null || (options.forward !== undefined && !isBoolean(options.forward))))) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      setWindowMouseMode(win,ignore,options || {});
      wm.setDockInteractive(win, !ignore);
    }
  });

  ipcMain.on('set-always-on-top', (event, flag: boolean) => {
    if (!isBoolean(flag)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      // 사냥 동선 오버레이 모드도 외부 앱 위로 올라가지 않는다.
      // IPC 계약은 유지하되 실제 순서는 중앙 관리자에 위임한다.
      win.setAlwaysOnTop(false);
      reconcileGameAttachedWindows();
      // 오버레이 해제(flag === false) 시, 게임창 뒤로 창이 숨겨지지 않도록 포커스를 다시 줌
      if (!flag) {
        if (wm.showWindowUnlessHidden(win, true)) win.focus();
      }
    }
  });

  ipcMain.on('set-window-size', (event, width: number, height: number) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && isFiniteInRange(width, 100, 16_384) && isFiniteInRange(height, 100, 16_384)) {
      const isResizable = win.isResizable();
      win.setResizable(true);
      win.setSize(Math.round(width), Math.round(height));
      win.setResizable(isResizable);
    }
  });

  ipcMain.on('set-window-position', (event, x: number, y: number) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && isFiniteInRange(x, -100_000, 100_000) && isFiniteInRange(y, -100_000, 100_000)) {
      win.setPosition(Math.round(x), Math.round(y));
    }
  });

  ipcMain.on('welcome-guide-close', () => {
    config.save({ hasSeenWelcomeGuide: true, setupCompleted: true });
    const guideWin = wm.getWelcomeGuideWindow();
    if (guideWin && !guideWin.isDestroyed()) {
      guideWin.close();
    }
  });

  ipcMain.on('welcome-guide-open', () => {
    analytics.trackEvent('toggle_welcome_guide');
    wm.createWelcomeGuideWindow();
  });

  // ── 과거 채팅 로그 동기화 & 온보딩 마법사 IPC ──
  ipcMain.handle('start-chat-log-sync', async (_event, includeCompletedLogs: unknown = false,profileId?:unknown) => {
    try {
      if (!isBoolean(includeCompletedLogs)) {
        throw new Error('완료된 로그 재분석 옵션이 올바르지 않습니다.');
      }
      if (profileId!==undefined && !isSafeId(profileId)) throw new Error('복원할 프로필을 확인해 주세요.');
      return await syncWeeklyChatLogs({ reanalyzeCompletedLogs: includeCompletedLogs,profileId:profileId as string | undefined });
    } catch (e) {
      log(`[IPC] start-chat-log-sync error: ${e}`);
      return {
        success: false,
        startDate: '',
        endDate: '',
        totalFiles: 0,
        totalLines: 0,
        lootsAdded: 0,
        shoutsAdded: 0,
        homeworkUpdated: 0,
        seedsAdded: 0,
        elsoPointsAdded: 0,
        error: String(e)
      };
    }
  });

  ipcMain.handle('get-recent-monday-date', () => {
    const monday = getRecentMonday();
    const yyyy = monday.getFullYear();
    const mm = String(monday.getMonth() + 1).padStart(2, '0');
    const dd = String(monday.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });

  ipcMain.handle('get-sync-target-files', async () => {
    const cfg = config.load();
    if (!cfg.chatLogPath) return [];
    return await getSyncTargetLogFiles(
      cfg.chatLogPath,
      getDiaryRetentionStartDate(cfg.diaryKeepDays ?? 180),
    );
  });

  // 시작 안내는 열었을 때 읽은 프로필만 대상으로 삼는다. 저장을 확정한 뒤 창을 닫는다.
  ipcMain.handle('complete-setup-wizard', (event, wizardConfig: SetupWizardInput): SetupWizardResult => {
    const guideWin = wm.getWelcomeGuideWindow();
    if (event.sender !== guideWin?.webContents || event.senderFrame !== event.sender.mainFrame
      || !wizardConfig || typeof wizardConfig !== 'object' || Array.isArray(wizardConfig)) {
      return { success: false, error: '시작 안내에서 다시 시도해 주세요.' };
    }
    const runtime = getProfileRuntime();
    if (runtime?.service.isStorageMaintenanceActive() || runtime?.service.status().busy) {
      return { success: false, error: '프로필 작업을 마친 뒤 다시 시도해 주세요.' };
    }
    const previous = config.load();
    if (wizardConfig.profileId !== previous.activePlayProfileId) {
      return { success: false, error: '프로필이 바뀌었습니다. 시작 안내를 다시 열어 주세요.' };
    }
    const updates: Partial<AppConfig> = {
      setupCompleted: true,
      hasSeenWelcomeGuide: true
    };
    if (wizardConfig?.chatLogPath && isLimitedString(wizardConfig.chatLogPath, 32_767)) {
      updates.chatLogPath = wizardConfig.chatLogPath;
    }
    if (isProfileServer(wizardConfig.userServer)
      && (wizardConfig.userServerEdited === true || !isProfileServer(previous.userServer))) {
      updates.userServer = wizardConfig.userServer;
    }
    if (wizardConfig?.chatLogAutoDeleteDays !== undefined && Number.isInteger(wizardConfig.chatLogAutoDeleteDays) && isFiniteInRange(wizardConfig.chatLogAutoDeleteDays, 0, 3_650)) {
      updates.chatLogAutoDeleteDays = wizardConfig.chatLogAutoDeleteDays;
    }
    if (wizardConfig?.diaryKeepDays !== undefined && Number.isInteger(wizardConfig.diaryKeepDays) && isFiniteInRange(wizardConfig.diaryKeepDays, 0, 3_650)) {
      updates.diaryKeepDays = wizardConfig.diaryKeepDays;
    }
    if (!previous.setupCompleted && !previous.lootKeywords?.length && isStringArray(wizardConfig.lootKeywords)) {
      updates.lootKeywords = wizardConfig.lootKeywords;
      updates.lootKeywordsMigratedV2 = true;
    }
    if (!config.saveConfirmed(updates)) {
      return { success: false, error: '설정을 저장하지 못했습니다. 다시 시도해 주세요.' };
    }
    log('[SETUP_WIZARD] 초기 설정 마법사 완료 처리');

    // UI 갱신 실패가 이미 확정된 저장의 결과를 바꾸지 않게 한다.
    try {
      const applied=config.load();
      broadcastToAllWindows('config-data',applied);
      if (applied.chatLogPath !== previous.chatLogPath) {
        chatLogManager.applyConfiguredPath();
        broadcastChatLogStatus();
      }
      if (runtime) broadcastToAllWindows('play-profiles-changed',runtime.service.status());
      if (applied.overlayVisible !== false) wm.setOverlayVisible(true);
    } catch (error) {log('[SETUP_WIZARD] 저장 후 창 갱신 실패: '+String(error));}
    return { success: true };
  });

  ipcMain.handle('get-update-notice-data', () => {
    return noticeManager.getNoticeData();
  });

  ipcMain.handle('update-notice-close', event => {
    if (wm.getUpdateNoticeWindow()?.webContents !== event.sender) return;
    noticeManager.markNoticeAsRead();
    wm.closeUpdateNoticeWindow();
  });

  ipcMain.handle('tweak-transition-get', () => tweakTransition.getTweakTransitionState());
  // 설치·종료·외부 화면 요청은 전환 안내 창에서만 받는다. 받을 파일과 주소는 main이 정한다.
  const fromTweakTransition = (event: Electron.IpcMainInvokeEvent) =>
    wm.getTweakTransitionWindow()?.webContents === event.sender;
  ipcMain.handle('tweak-transition-install', async event => {
    if (!fromTweakTransition(event)) return;
    analytics.trackEvent('tweak_transition_install');
    await tweakTransition.installTweak();
  });
  ipcMain.handle('tweak-transition-move', event => {
    if (!fromTweakTransition(event)) return;
    analytics.trackEvent('tweak_transition_move');
    tweakTransition.moveToTweak();
  });
  ipcMain.handle('tweak-transition-page', async event => {
    if (fromTweakTransition(event)) await tweakTransition.openTweakDownloadPage();
  });
  ipcMain.handle('tweak-transition-uninstall', async event => {
    if (fromTweakTransition(event)) await tweakTransition.openAppUninstallSettings();
  });
  ipcMain.handle('tweak-transition-close', event => {
    if (fromTweakTransition(event)) wm.closeTweakTransitionWindow();
  });

  ipcMain.on('update-notice-open', () => {
    analytics.trackEvent('toggle_update_notice');
    wm.createUpdateNoticeWindow();
  });

  ipcMain.handle('set-game-overlay-edit-mode', async (_e, enabled: boolean, saveOnExit: boolean = true) => {
    if (!isBoolean(enabled) || !isBoolean(saveOnExit)) return false;
    if (!enabled) return requestGameOverlayEditExit(saveOnExit);
    if (wm.areAllWindowsHidden()) return false;
    // 게임 실행 여부와 foreground 전환 성공 여부를 혼용하지 않는다.
    if (!tracker.isGameRunning()) return false;
    tracker.focusGameWindow();
    let overlayWin = wm.getGameOverlayWindow();
    if (!overlayWin || overlayWin.isDestroyed()) {
      wm.createGameOverlayWindow();
      overlayWin = wm.getGameOverlayWindow();
    }
    if (!overlayWin || overlayWin.isDestroyed()) return false;
    if (overlayWin.webContents.isLoadingMainFrame()) {
      const loadingContents = overlayWin.webContents;
      const ready = await new Promise<boolean>(resolve => {
        const loaded = () => { cleanup(); resolve(true); };
        const closed = () => { cleanup(); resolve(false); };
        const cleanup = () => { loadingContents.removeListener('did-finish-load', loaded); overlayWin!.removeListener('closed', closed); };
        loadingContents.once('did-finish-load', loaded);
        overlayWin!.once('closed', closed);
      });
      if (!ready || overlayWin.isDestroyed() || _e.sender.isDestroyed()) return false;
    }
    if (wm.areAllWindowsHidden()) return false;
    cancelNotificationEdit();
    beginGameOverlayEdit(overlayWin);
    reconcileGameAttachedWindows();
    return true;
  });
  ipcMain.handle('finish-game-overlay-edit-mode', (event, requestId: unknown, success: unknown) => {
    const accepted = finishGameOverlayEdit(event.sender, requestId, success);
    if (accepted && success) reconcileGameAttachedWindows();
    return accepted;
  });

  ipcMain.on('reset-game-overlay-positions', () => {
    cancelGameOverlayEdit();
    const defaultHudPositions = {
      xpWidgetPos: { ...DEFAULT_HUD_POSITIONS.xp },
      buffTimerHudPos: { ...DEFAULT_HUD_POSITIONS.buffTimer },
      abandonedWidgetPos: { ...DEFAULT_HUD_POSITIONS.abandoned },
      digsiteWidgetPos: { ...DEFAULT_HUD_POSITIONS.digsite },
      forgeQuestHudPos: { ...DEFAULT_HUD_POSITIONS.quest },
      todaySummaryHudPos: { ...DEFAULT_HUD_POSITIONS.todaySummary },
      pinnedNotePos: { ...DEFAULT_HUD_POSITIONS.pinnedNote },
      supplyHudPos: { ...DEFAULT_HUD_POSITIONS.supply },
    };
    config.save(defaultHudPositions);
    const overlayWin = wm.getGameOverlayWindow();
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents.send('config-updated', config.load());
      overlayWin.webContents.send('game-overlay-reset-positions');
    }
  });

  ipcMain.on('trigger-jellyppy-rain-global', () => {
    analytics.trackEvent('trigger_jellyppy_rain_global');
    triggerGameOverlayEffect('trigger-jellyppy-rain');
  });

  ipcMain.on('trigger-firework-global', () => {
    log('[IPC] trigger-firework-global event received from renderer in Main Process.');
    analytics.trackEvent('trigger_firework_global');
    if (!triggerGameOverlayEffect('trigger-firework', true)) {
      console.warn('[IPC] Failed to forward event: gameOverlayWindow is null or destroyed.');
    }
  });

  ipcMain.on('set-opacity', (_e, opacity: number) => {
    if (!isFiniteInRange(opacity, 0.2, 1)) return;
    const win = wm.getOverlayWindow();
    if (win) win.setOpacity(opacity);
    config.save({ opacity });
  });

  ipcMain.on('set-chat-overlay-size', (_e, mode: 'main' | 'sub1' | 'sub2', width: number, height: number) => {
    if (!['main', 'sub1', 'sub2'].includes(mode)
      || !isFiniteInRange(width, CHAT_OVERLAY_MIN_WIDTH, 8_192)
      || !isFiniteInRange(height, CHAT_OVERLAY_MIN_HEIGHT, 8_192)) return;
    wm.setChatOverlaySize(mode, width, height);
  });

  ipcMain.on('set-focused-chat-size', (_e, width: number, height: number) => {
    if (!isFiniteInRange(width, 200, 8_192) || !isFiniteInRange(height, 120, 8_192)) return;
    wm.setFocusedChatSize(width, height);
  });

  ipcMain.on('navigate', (_e, url: string) => {
    if (!isLimitedString(url, 4_096, false)) return;
    let t = url.trim();
    if (!t.startsWith('http://') && !t.startsWith('https://')) t = 'https://' + t;
    try {
      const parsedUrl = new URL(t);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        wm.setOverlayVisible(true, parsedUrl.href);
      }
    } catch (e) {
      console.warn('[IPC] Invalid URL in navigate:', url);
    }
  });

  ipcMain.on('go-home', () => {
    analytics.trackEvent('go_home');
    const cfg = config.load();
    wm.setOverlayVisible(true, cfg.homeUrl);
  });

  type ApplySettingsResult = { success: true } | { success: false; error: 'invalid-settings' | 'save-failed' | 'profile-changed' };
  const applyExternalSettings = (value: unknown, sourceWebContents?: WebContents): ApplySettingsResult => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: 'invalid-settings' };
    }
    const newSettings = value as Partial<AppConfig> & { isSidebarResize?: boolean };
    const isSidebarResize = newSettings.isSidebarResize;
    if (isSidebarResize !== undefined && !isBoolean(isSidebarResize)) {
      return { success: false, error: 'invalid-settings' };
    }
    const { isSidebarResize: _ignoredResizeFlag, ...configPatch } = newSettings;
    // 사이드바 50/400px 전환은 브라우저 크기 설정이 아닌 일시적인 입력 영역 변경이다.
    // 일반 창의 최소 너비(100px) 검사를 적용하거나 설정 파일에 저장하지 않는다.
    if (isSidebarResize === true) {
      if (!sourceWebContents || sourceWebContents !== wm.getMainWindow()?.webContents
        || Object.keys(configPatch).length !== 1
        || (configPatch.width !== 50 && configPatch.width !== 400)) {
        return { success: false, error: 'invalid-settings' };
      }
      return wm.applySettings({ isSidebarResize: true, width: configPatch.width })
        ? { success: true } : { success: false, error: 'save-failed' };
    }
    const sanitizedPatch = config.sanitizeExternalConfigPatch(configPatch);
    if (!sanitizedPatch) {
      log('[IPC] 유효하지 않은 apply-settings payload 차단');
      return { success: false, error: 'invalid-settings' };
    }
    const sanitizedSettings = { ...sanitizedPatch, ...(isSidebarResize !== undefined ? { isSidebarResize } : {}) };
    const settingsWindow = wm.getSettingsWindow();
    const excludedSettingsWebContents = settingsWindow && !settingsWindow.isDestroyed()
      && settingsWindow.webContents === sourceWebContents
      ? sourceWebContents
      : undefined;
    const previousConfig = config.load();
    // HUD 편집 저장은 같은 사용자가 명시적으로 확정한 좌표다. 일반 외부 수신과 달리
    // 해당 좌표의 이전 입력 초안만 교체한다. 발신 창은 메인에서 확인한다.
    const savedHudPositionKeys = sourceWebContents && sourceWebContents === wm.getGameOverlayWindow()?.webContents
      ? (['todaySummaryHudPos', 'forgeQuestHudPos'] as const).filter(key => sanitizedPatch[key] !== undefined)
      : [];
    const saveSucceeded = wm.applySettings(sanitizedSettings, excludedSettingsWebContents,
      savedHudPositionKeys.length ? { savedHudPositionKeys } : undefined);
    if (saveSucceeded) applyRuntimeSettings(previousConfig, config.load(), sanitizedPatch);
    
    // 챗로그 상태 변경 여부를 모든 창에 브로드캐스트
    broadcastChatLogStatus();

    if (!saveSucceeded) {
      log(`[IPC] apply-settings 저장 실패: ${config.getLastSaveError() || 'unknown error'}`);
      return { success: false, error: 'save-failed' };
    }
    return { success: true };
  };

  ipcMain.on('apply-settings', (event, newSettings: unknown, expectedProfileId?:unknown) => {
    if (!validateSettingsProfileWrite(event.sender,expectedProfileId)) applyExternalSettings(newSettings, event.sender);
  });
  ipcMain.handle('apply-settings-confirmed', (event, newSettings: unknown, expectedProfileId?:unknown) => {
    const error=validateSettingsProfileWrite(event.sender,expectedProfileId);
    return error ? {success:false,error} : applyExternalSettings(newSettings, event.sender);
  });
  const monitorUrls = new Map(['trade','gallery'].map(kind =>
    [pathToFileURL(path.resolve(__dirname,'..',`${kind}.html`)).href,kind]));
  ipcMain.handle('save-monitor-preferences',(event,added:unknown,removed:unknown,serverChange:unknown) => {
    const kind=monitorUrls.get(event.senderFrame?.url.split(/[?#]/)[0] || '');
    if (!kind || event.senderFrame!==event.sender.mainFrame || !isStringArray(added,2000) || !isStringArray(removed,2000)) {
      return {success:false,error:'invalid-settings'};
    }
    const cfg=config.load(),key=kind==='trade' ? 'tradeKeywords' : 'galleryKeywords';
    const removals=new Set(removed),patch:Partial<AppConfig>={};
    if (added.length || removed.length) patch[key]=[...new Set([...(cfg[key] || []).filter(value=>!removals.has(value)),...added])];
    if (serverChange!==undefined) {
      if (kind!=='trade' || !Array.isArray(serverChange) || serverChange.length!==2
        || serverChange.some(server=>server!=='RyXp' && server!=='Siwv')) return {success:false,error:'invalid-settings'};
      const current=cfg.tradeServer ?? 'RyXp';
      if (current!==serverChange[0] && current!==serverChange[1]) return {success:false,error:'server-changed'};
      patch.tradeServer=serverChange[1];
    }
    return applyExternalSettings(patch,event.sender);
  });
  ipcMain.handle('save-game-overlay-positions', (event, requestId: unknown, positions: unknown) => {
    if (!isGameOverlayEditRequest(event.sender, requestId)) return { success: false };
    const keys = ['xpWidgetPos', 'buffTimerHudPos', 'abandonedWidgetPos', 'digsiteWidgetPos', 'forgeQuestHudPos', 'todaySummaryHudPos', 'pinnedNotePos'];
    const valid = positions && typeof positions === 'object' && !Array.isArray(positions) && Object.keys(positions).every(key => keys.includes(key));
    const result = valid ? applyExternalSettings(positions, event.sender) : { success: false };
    // 요청의 유효성 확인과 저장을 한 IPC에서 처리한다.
    // 설정 창 닫기 뒤 도착한 이전 저장 요청은 새 편집이나 저장 좌표를 덮지 않는다.
    // 편집 DOM 정리가 끝난 renderer의 finish 응답까지 네이티브 입력과 설정 UI를 유지한다.
    return result;
  });

  ipcMain.handle('nickname-info-get', async (_event, server: unknown, nickname: unknown) => {
    const { describeNicknameInfo } = await import('../shared/nicknameInfo');
    if ((server !== 7 && server !== 16) || typeof nickname !== 'string' || !nickname.trim() || nickname.length > 40) return describeNicknameInfo(undefined, undefined, false);
    const { etaCacheManager, isEtaCollectDateFresh } = await import('./etaCacheManager');
    const { rank, collectDate } = etaCacheManager.getRankSnapshot(server, nickname.normalize('NFC').trim());
    return describeNicknameInfo(rank, collectDate, isEtaCollectDateFresh(collectDate));
  });

  ipcMain.handle('nickname-note-save', (_event, server: unknown, nickname: unknown, note: unknown) => {
    const { updateNicknameNote } = require('../shared/nicknameNotes') as typeof import('../shared/nicknameNotes');
    const notes = config.loadFields(['nicknameNotes'] as const).nicknameNotes || [];
    const next = updateNicknameNote(notes, server, nickname, note);
    if (!next) return { success: false, error: '서버·닉네임·메모를 확인하세요. 메모는 최대 1,000개까지 저장할 수 있습니다.' };
    return wm.applySettings({ nicknameNotes: next }) ? { success: true } : { success: false, error: '메모를 저장하지 못했습니다.' };
  });

  ipcMain.handle('notification-positions-preview', (_event, positions: unknown) => {
    const valid = config.sanitizeExternalConfigPatch({ notificationPositions: positions });
    if (!valid) return { success: false, error: '알림 위치를 확인해 주세요.' };
    const overlay = wm.getGameOverlayWindow();
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return { success: false, error: '게임 화면이 보이는 상태에서 미리보기해 주세요.' };
    overlay.webContents.send('notification-positions-preview', valid.notificationPositions);
    return { success: true };
  });
  ipcMain.handle('set-notification-edit-mode', async (_e, enabled: boolean, saveOnExit: boolean = true) => {
    if (!isBoolean(enabled) || !isBoolean(saveOnExit)) return false;
    if (!enabled) return requestNotificationEditExit(saveOnExit);
    if (wm.areAllWindowsHidden()) return false;
    if (!tracker.isGameRunning()) return false;
    tracker.focusGameWindow();
    let overlayWin = wm.getGameOverlayWindow();
    if (!overlayWin || overlayWin.isDestroyed()) {
      wm.createGameOverlayWindow();
      overlayWin = wm.getGameOverlayWindow();
    }
    if (!overlayWin || overlayWin.isDestroyed()) return false;
    if (overlayWin.webContents.isLoadingMainFrame()) {
      const loadingContents = overlayWin.webContents;
      const ready = await new Promise<boolean>(resolve => {
        const loaded = () => { cleanup(); resolve(true); };
        const closed = () => { cleanup(); resolve(false); };
        const cleanup = () => { loadingContents.removeListener('did-finish-load', loaded); overlayWin!.removeListener('closed', closed); };
        loadingContents.once('did-finish-load', loaded);
        overlayWin!.once('closed', closed);
      });
      if (!ready || overlayWin.isDestroyed() || _e.sender.isDestroyed()) return false;
    }
    if (wm.areAllWindowsHidden()) return false;
    cancelGameOverlayEdit();
    beginNotificationEdit(overlayWin);
    reconcileGameAttachedWindows();
    return true;
  });
  ipcMain.handle('save-notification-positions', (event, positions: unknown, requestId: unknown) => {
    if (!canSaveNotificationEdit(event.sender, requestId)) return { success: false, error: '알림 위치 편집을 다시 시작해 주세요.' };
    const valid = config.sanitizeExternalConfigPatch({ notificationPositions: positions });
    if (!valid || !valid.notificationPositions) return { success: false, error: '알림 위치를 확인해 주세요.' };
    if (!config.saveConfirmed({ notificationPositions: valid.notificationPositions })) {
      return { success: false, error: '알림 위치를 저장하지 못했습니다.' };
    }
    broadcastToAllWindows('config-data', config.load());
    return { success: true };
  });
  ipcMain.handle('finish-notification-edit-mode', (event, requestId: unknown, success: unknown) => {
    const accepted = finishNotificationEdit(event.sender, requestId, success);
    if (accepted && success) reconcileGameAttachedWindows();
    return accepted;
  });
  ipcMain.handle('reset-notification-positions', () => {
    const defaults = { center: 'default', buff: 'default', hunting: 'default', toast: 'default' } as const;
    if (!config.saveConfirmed({ notificationPositions: defaults })) {
      return { success: false, error: '알림 위치를 초기화하지 못했습니다. 다시 시도해 주세요.' };
    }
    broadcastToAllWindows('config-data', config.load());
    const overlayWin = wm.getGameOverlayWindow();
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents.send('notification-reset-positions');
    }
    return { success: true };
  });
  function broadcastChatLogStatus(): void {
    const cfg = config.load();
    const chatLogPath = cfg.chatLogPath;
    let isValid = false;
    try {
      if (chatLogPath && fs.existsSync(chatLogPath)) {
        const files = fs.readdirSync(chatLogPath);
        isValid = files.some(file => file.startsWith('TWChatLog_') && file.endsWith('.html'));
      }
    } catch {}

    broadcastToAllWindows('chat-log-status-changed', isValid);
  }

  // 파일 교환도 기존 저장 성공 확인·런타임 적용 경로를 사용한다.
  registerCompanionFiles({ settingsWindow: wm.getSettingsWindow, isDragging: wm.isAnyUserDragging,
    apply: patch => {
      const result = applyExternalSettings(patch);
      if (result.success) wm.applySharedWindowLayout(patch);
      return result;
    } });

  // 창 토글 핸들러 일괄 등록
  const toggleHandlers: Record<string, () => void> = {
    'toggle-scam-detector': wm.toggleScamDetectorWindow,
    'toggle-gallery': wm.toggleGalleryWindow,
    'toggle-abbreviation': wm.toggleAbbreviationWindow,
    'toggle-equipment-dic': wm.toggleEquipmentDicWindow,
    'toggle-buffs': wm.toggleBuffsWindow,
    'toggle-boss-settings': wm.toggleBossSettingsWindow,
    'toggle-eta-ranking': wm.toggleEtaRankingWindow,
    'toggle-sidebar': wm.toggleSidebar,
    'toggle-dock': wm.toggleDockWindow,
    'toggle-overlay': wm.toggleOverlay,
    'toggle-click-through': wm.toggleClickThrough,
    'toggle-trade': wm.toggleTradeWindow,
    'toggle-coefficient-calculator': wm.toggleCoefficientCalculatorWindow,
    'toggle-contents-checker': wm.toggleContentsCheckerWindow,
    'toggle-evolution-calculator': wm.toggleEvolutionCalculatorWindow,
    'toggle-thesis-core-calculator': wm.toggleThesisCoreCalculatorWindow,
    'toggle-magic-stone-calculator': wm.toggleMagicStoneCalculatorWindow,
    'toggle-hunting-exp-calculator': wm.toggleHuntingExpCalculatorWindow,
    'toggle-relic-calculator': wm.toggleRelicCalculatorWindow,
    'toggle-equipment-simulator': wm.toggleEquipmentSimulatorWindow,
    'toggle-custom-alert': wm.toggleCustomAlertWindow,
    'toggle-uniform-color': wm.toggleUniformColorWindow,
    'toggle-sword-enhance': wm.toggleSwordEnhanceWindow,
    'toggle-qte-challenge': wm.toggleQteChallengeWindow,
    'toggle-diary': wm.toggleDiaryWindow,
    'toggle-profiles': wm.toggleProfilesWindow,
    'toggle-buff-timer': wm.toggleBuffTimerWindow,
    'toggle-xp-hud': wm.toggleXpHudWindow,
    'toggle-siena-aura': wm.toggleSienaAuraWindow,
    'toggle-word-alarm': wm.toggleWordAlarmWindow,
    'toggle-discord-alarm': wm.toggleDiscordAlarmWindow,
    'toggle-chat-overlay': wm.toggleChatOverlayWindow,
    'toggle-focused-chat': wm.toggleFocusedChatWindow,
    'toggle-hunting-path-simulator': wm.toggleHuntingPathSimulatorWindow,
    'toggle-lumina-corridor': wm.toggleLuminaCorridorWindow,
    'toggle-welcome-guide': wm.toggleWelcomeGuideWindow,
    'toggle-update-notice': wm.toggleUpdateNoticeWindow,
    'toggle-shout-history': wm.toggleShoutHistoryWindow,
    'toggle-stopwatch': wm.toggleStopwatchWindow,
    'toggle-pinned-note': wm.togglePinnedNoteWindow,
    'toggle-alarm-history': wm.toggleAlarmHistoryWindow,
    'toggle-master-mute': wm.toggleMasterMute,
  };

  Object.entries(toggleHandlers).forEach(([event, handler]) => {
    ipcMain.on(event, () => {
      analytics.trackEvent(event.replace(/-/g, '_'));
      handler();
    });
  });
  ipcMain.on('open-profiles', () => wm.openProfilesWindow());

  ipcMain.on('open-and-highlight', (_e, key: string) => {
    if (!isLimitedString(key, 128, false)) return;
    const analyticsEvents: Record<string, string> = {
      bossSettings: 'toggle_boss_settings',
      wordAlarm: 'toggle_word_alarm',
      buffTimer: 'toggle_buff_timer',
      xpHud: 'toggle_xp_hud',
    };
    const eventName = analyticsEvents[key];
    if (eventName) analytics.trackEvent(eventName);
    wm.openAndHighlightWindow(key);
  });

  // 컨텐츠 체크 리스트 조작 핸들러
  registerProfileChecklistIpc();
  ipcMain.on('contents-toggle-item', (_e, id: string, characterId?: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || (characterId !== undefined && !isSafeId(characterId))) return;
    import('./contentsChecker').then(mod => mod.toggleItem(id, characterId));
  });
  ipcMain.on('contents-apply-pending', (_e, characterId: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(characterId)) return;
    import('./contentsChecker').then(mod => mod.applyPendingHomeworks(characterId));
  });
  ipcMain.on('contents-clear-pending', () => {
    if (getProfileRuntime()) return;
    import('./contentsChecker').then(mod => mod.clearPendingHomeworks());
  });
  ipcMain.on('contents-update-count', (_e, id: string, characterId: string, count: number) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isSafeId(characterId) || !Number.isInteger(count) || !isFiniteInRange(count, 0, 10_000)) return;
    import('./contentsChecker').then(mod => mod.updateItemCount(id, characterId, count));
  });
  ipcMain.on('contents-toggle-exclude', (_e, id: string, characterId: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isSafeId(characterId)) return;
    import('./contentsChecker').then(mod => mod.toggleExcludeItem(id, characterId));
  });
  ipcMain.on('contents-toggle-visibility', (_e, id: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id)) return;
    import('./contentsChecker').then(mod => mod.toggleVisibility(id));
  });
  ipcMain.on('contents-update-category', (_e, id: string, category: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isLimitedString(category, 100, false)) return;
    import('./contentsChecker').then(mod => mod.updateCategory(id, category));
  });
  ipcMain.on('contents-update-name', (_e, id: string, name: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isLimitedString(name, 200, false)) return;
    import('./contentsChecker').then(mod => mod.updateName(id, name));
  });
  ipcMain.on('contents-update-item', (_e, id: string, name: string, category: string, rule: any, maxCount?: number) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isLimitedString(name, 200, false) || !isLimitedString(category, 100, false) || !isValidResetRule(rule)) return;
    if (maxCount !== undefined && (!Number.isInteger(maxCount) || !isFiniteInRange(maxCount, 1, 10_000))) return;
    import('./contentsChecker').then(mod => mod.updateItem(id, name, category, rule, maxCount));
  });
  ipcMain.on('contents-add-custom', (_e, name: string, category: string, rule: any, maxCount?: number) => {
    if (getProfileRuntime()) return;
    if (!isLimitedString(name, 200, false) || !isLimitedString(category, 100, false) || !isValidResetRule(rule)) return;
    if (maxCount !== undefined && (!Number.isInteger(maxCount) || !isFiniteInRange(maxCount, 1, 10_000))) return;
    import('./contentsChecker').then(mod => mod.addCustomItem(name, category, rule, maxCount));
  });
  ipcMain.on('contents-remove-item', (_e, id: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id)) return;
    import('./contentsChecker').then(mod => mod.removeItem(id));
  });
  ipcMain.on('contents-move-item', (_e, id: string, direction: 'up' | 'down') => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || (direction !== 'up' && direction !== 'down')) return;
    import('./contentsChecker').then(mod => mod.moveItem(id, direction));
  });
  ipcMain.on('contents-move-category', (_e, resetType: 'daily' | 'weekly', category: string, direction: 'up' | 'down') => {
    if (getProfileRuntime()) return;
    if ((resetType !== 'daily' && resetType !== 'weekly') || !isLimitedString(category, 100, false) || (direction !== 'up' && direction !== 'down')) return;
    import('./contentsChecker').then(mod => mod.moveCategory(resetType, category, direction));
  });
  ipcMain.on('contents-reorder-item', (_e, sourceId: string, targetId: string, position: 'before' | 'after') => {
    if (getProfileRuntime()) return;
    if (!isSafeId(sourceId) || !isSafeId(targetId) || (position !== 'before' && position !== 'after')) return;
    import('./contentsChecker').then(mod => mod.reorderItem(sourceId, targetId, position));
  });
  ipcMain.on('contents-reorder-category', (_e, resetType: 'daily' | 'weekly', sourceCategory: string, targetCategory: string, position: 'before' | 'after') => {
    if (getProfileRuntime()) return;
    if ((resetType !== 'daily' && resetType !== 'weekly') || !isLimitedString(sourceCategory, 100, false) || !isLimitedString(targetCategory, 100, false) || (position !== 'before' && position !== 'after')) return;
    import('./contentsChecker').then(mod => mod.reorderCategory(resetType, sourceCategory, targetCategory, position));
  });
  ipcMain.on('contents-manual-reset', () => {
    if (getProfileRuntime()) return;
    import('./contentsChecker').then(mod => mod.checkReset());
  });
  ipcMain.on('contents-add-character', (_e, name: string) => {
    if (getProfileRuntime()) return;
    if (!isLimitedString(name, 100, false)) return;
    import('./contentsChecker').then(mod => mod.addCharacter(name));
  });
  ipcMain.on('contents-remove-character', (_e, id: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id)) return;
    import('./contentsChecker').then(mod => mod.removeCharacter(id));
  });
  ipcMain.on('contents-rename-character', (_e, id: string, name: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id) || !isLimitedString(name, 100, false)) return;
    import('./contentsChecker').then(mod => mod.renameCharacter(id, name));
  });
  ipcMain.on('contents-select-character', (_e, id: string) => {
    if (getProfileRuntime()) return;
    if (!isSafeId(id)) return;
    import('./contentsChecker').then(mod => mod.selectCharacter(id));
  });
  ipcMain.on('contents-set-auto-assign-single-candidate', (_e, enabled: boolean) => {
    if (getProfileRuntime()) return;
    if (typeof enabled !== 'boolean') return;
    import('./contentsChecker').then(mod => mod.setAutoAssignSingleCandidate(enabled));
  });

  // 특별 인수가 필요한 토글 핸들러 개별 등록
  ipcMain.on('toggle-settings', (_event, tabId?: string) => {
    if (tabId !== undefined && !isLimitedString(tabId, 128, false)) return;
    const eventName = tabId ? `toggle_settings_${tabId}` : 'toggle_settings';
    analytics.trackEvent(eventName, { tabId });
    wm.toggleSettingsWindow(tabId);
  });

  ipcMain.on('open-coefficient-calculator', () => {
    analytics.trackEvent('toggle_coefficient_calculator');
    wm.openCoefficientCalculatorWindow();
  });

  ipcMain.on('send-to-coefficient', (_event, item) => {
    if (!isValidEquipmentItem(item)) return;
    wm.sendEquipmentToCoefficient(item);
  });

  ipcMain.on('send-to-evolution', (_event, item) => {
    if (!isValidEvolutionCalculatorSelection(item)) return;
    wm.sendEquipmentToEvolution(item);
  });

  ipcMain.on('renderer-ready', (_event, windowKey) => {
    if (!isSafeId(windowKey)) return;
    wm.handleRendererReady(windowKey, _event.sender);
  });

  // 네트워크 최적화 (Fast Ping) 핸들러
  ipcMain.handle('get-optimization-status', async () => {
    return await optimizer.getOptimizationStatus();
  });
  ipcMain.handle('set-optimization', async (_e, enable: boolean) => {
    if (!isBoolean(enable)) return false;
    const eventName = `set_optimization_${enable ? 'on' : 'off'}`;
    analytics.trackEvent(eventName, { enable });
    return await optimizer.setOptimization(enable);
  });
  ipcMain.on('check-for-updates', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    import('./updater').then(mod => mod.manualCheckForUpdate(win));
  });
  ipcMain.on('start-update-download', () => {
    import('./updater').then(mod => mod.startDownload());
  });
  ipcMain.on('open-store-updates-page', () => {
    import('./updater').then(mod => mod.openMicrosoftStoreUpdatesPage());
  });
  ipcMain.on('quit-and-install', () => {
    import('./updater').then(mod => mod.quitAndInstall());
  });
  ipcMain.handle('get-app-version', () => app.getVersion());

  ipcMain.on('open-external', (_e, url: string) => {
    if (!isHttpUrl(url)) return;
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        shell.openExternal(parsedUrl.href);
      }
    } catch (e) {
      console.warn('[IPC] Invalid URL in open-external:', url);
    }
  });

  ipcMain.handle('get-game-status', async () => {
    const { getGameStatus } = await import('./pollingLoop');
    return getGameStatus();
  });

  ipcMain.on('preview-boss-sound', (_e, soundFile: string, volume: number | null, bossName: string = '미리보기') => {
    if (!isLimitedString(soundFile, 500, false)
      || (volume !== null && !isFiniteInRange(volume, 0, 100))
      || !isLimitedString(bossName, 200)) return;
    wm.sendPlaySound({ label: bossName, soundFile, volume: volume !== null ? volume : undefined, isPreview: true });
  });

  ipcMain.on('preview-ethos-alert', (_e, payload?: unknown) => {
    let validPassword = '번개';
    let extra: Record<string, unknown> = {};
    if (typeof payload === 'string' && payload.trim()) {
      validPassword = payload.trim();
    } else if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (typeof obj.password === 'string' && obj.password.trim()) {
        validPassword = obj.password.trim();
      }
      extra = obj;
    }
    const overlay = wm.getGameOverlayWindow();
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send('ethos-alert', {
        password: validPassword,
        message: `암호는 ${validPassword}`,
        ...extra,
      });
    }
  });

  ipcMain.on('save-quick-slots', (_e, slots: QuickSlotItem[]) => {
    if (!Array.isArray(slots) || slots.length > 100 || !slots.every(isValidQuickSlot)) return;
    config.saveImmediate({ quickSlots: slots });
    // 독 renderer를 hide/show로 재사용하므로 사이드바뿐 아니라 숨겨진 독에도
    // 최신 퀵링크 설정을 즉시 전달해 다음 표시와 현재 UI를 모두 갱신합니다.
    wm.broadcastConfig();
  });

  // 갤러리 모니터 핸들러
  ipcMain.handle('gallery-add-watch', async (_e, postNo: number) => {
    if (!isPositiveInteger(postNo, 1_000_000_000)) return false;
    return await gallery.addWatch(postNo);
  });
  ipcMain.on('gallery-remove-watch', (_e, postNo: number) => {
    if (isPositiveInteger(postNo, 1_000_000_000)) gallery.removeWatch(postNo);
  });
  ipcMain.handle('gallery-get-watched', async () => { return gallery.getWatchedPosts(); });
  ipcMain.handle('gallery-force-check', async () => { await gallery.forceCheck(); return gallery.getWatchedPosts(); });
  ipcMain.handle('gallery-get-notify', () => { return gallery.getNotifyEnabled(); });
  ipcMain.on('gallery-set-notify', (_e, enabled: boolean) => {
    if (isBoolean(enabled)) gallery.setNotifyEnabled(enabled);
  });
  ipcMain.on('gallery-open-post', (_e, postNo: number | string) => {
    const safePostNo = String(postNo).replace(/[^0-9]/g, '');
    if (safePostNo && safePostNo.length <= 10) {
      shell.openExternal(`https://gall.dcinside.com/mini/board/view/?id=talesweaver&no=${safePostNo}`);
    }
  });

  // 에타 랭킹 모듈 핸들러
  ipcMain.handle('get-eta-ranking', async (_e, params: EtaRankingParams) => {
    if (!isValidEtaRankingParams(params)) return null;
    return await fetchEtaRanking(params);
  });

  // 거래 게시판 모니터 핸들러
  ipcMain.handle('trade-force-check', async () => { return await trade.forceCheck(); });
  ipcMain.handle('trade-get-notify', () => { return trade.getNotifyEnabled(); });
  ipcMain.on('trade-set-notify', (_e, enabled: boolean) => {
    if (isBoolean(enabled)) trade.setNotifyEnabled(enabled);
  });
  ipcMain.on('trade-open-post', (_e, url: string) => {
    if (!isHttpUrl(url)) return;
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        shell.openExternal(parsedUrl.href);
      }
    } catch (e) {
      console.warn('[IPC] Invalid URL in trade-open-post:', url);
    }
  });
  ipcMain.on('trade-set-server', (_e, serverId: string) => {
    if (isLimitedString(serverId, 100, false)) trade.setServer(serverId);
  });
  ipcMain.handle('trade-get-server', () => { return trade.getServer(); });
  ipcMain.handle('trade-get-servers', () => { return trade.getServers(); });

  // --- Diary (Adventure Log) System ---
  const validActivityTypes = ['boss', 'calc', 'memo', 'loot', 'homework'] as const;

  ipcMain.handle('diary-profiles-get',() => getDiaryProfileState());
  registerDiaryArchiveIpc();
  ipcMain.handle('diary-get-by-date', (_e,date:string,rawFilter:unknown) => {
    if (!isValidDateKey(date)) return { diary: null, homeworkLogs: [], activityLogs: [] };
    return diaryDb.getDiaryByDate(date,getDiaryLootKeywords(),resolveDiaryProfileFilter(rawFilter));
  });
  ipcMain.handle('diary-get-by-month', (_e,yearMonth:string,rawFilter:unknown) => {
    if (!isValidYearMonthKey(yearMonth)) return [];
    const filter=resolveDiaryProfileFilter(rawFilter);
    return diaryDb.getDiariesByMonth(yearMonth,getDiaryWeeklyTotals(filter),filter);
  });
  ipcMain.handle('diary-get-monthly-summary', (_e,yearMonth:string,rawFilter:unknown) => {
    if (!isValidYearMonthKey(yearMonth)) return { totalLoots: 0, totalSeed: 0, lootList: [], seedList: [] };
    return diaryDb.getMonthlySummary(yearMonth,getDiaryLootKeywords(),resolveDiaryProfileFilter(rawFilter));
  });
  ipcMain.handle('diary-get-statistics', (_e,yearMonth:string,rawFilter:unknown) => {
    if (!isValidYearMonthKey(yearMonth)) return null;
    return diaryDb.getMonthlyStatistics(yearMonth,getDiaryLootKeywords(),resolveDiaryProfileFilter(rawFilter));
  });
  ipcMain.handle('diary-get-loot-history', (_e,startDate:string,endDate:string,rawFilter:unknown) => {
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || startDate > endDate) return [];
    const start = new Date(`${startDate}T00:00:00`);
    const end = new Date(`${endDate}T00:00:00`);
    const rangeDays = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    if (!Number.isFinite(rangeDays) || rangeDays > 366) return [];
    return diaryDb.getLootHistory(startDate,endDate,getDiaryLootKeywords(),resolveDiaryProfileFilter(rawFilter));
  });
  ipcMain.handle('diary-get-monthly-revenue', (_e,yearMonth:string,rawFilter:unknown) => {
    if (!isValidYearMonthKey(yearMonth)) return [];
    return diaryDb.getMonthlyRevenueData(yearMonth,resolveDiaryProfileFilter(rawFilter));
  });
  ipcMain.handle('diary-get-shout-history', (_e, hours: number, searchQuery: string) => {
    if (!isPositiveInteger(hours, 24 * 365) || !isLimitedString(searchQuery, 1_000)) return [];
    return diaryDb.getShoutHistory(hours, searchQuery);
  });
  ipcMain.handle('word-alarm-get-history', (_e, hours: number) => {
    if (!isPositiveInteger(hours, 24 * 365)) return [];
    return diaryDb.getWordAlarmHistory(hours);
  });
  ipcMain.handle('word-alarm-get-context', (_e, alarmId: number) => {
    if (!isPositiveInteger(alarmId)) return [];
    return diaryDb.getWordAlarmContext(alarmId);
  });
  ipcMain.on('word-alarm-delete-item', (_e, id: number) => {
    if (isPositiveInteger(id)) diaryDb.deleteWordAlarmHistoryItem(id);
  });
  ipcMain.on('word-alarm-clear-history', () => {
    diaryDb.clearWordAlarmHistory();
  });
  ipcMain.on('play-sound', (_e, payload: unknown) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const { file, volume } = payload as Record<string, unknown>;
    if (!isLimitedString(file, 500, false) || !isFiniteInRange(volume, 0, 100)) return;
    wm.sendPlaySound({ label: '미리보기', soundFile: file, volume, isPreview: true });
  });
  ipcMain.handle('diary-add-activity', (_e,date:string,time:string,type:'boss' | 'calc' | 'memo' | 'loot' | 'homework',content:string,amount:number=0,profileId:unknown) => {
    if (!isValidDateKey(date) || !isLimitedString(time, 16, false)
      || !validActivityTypes.includes(type) || !isLimitedString(content, 20_000)
      || !isFiniteInRange(amount, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) return null;
    try {return withManualDiaryProfile(profileId,() => diaryDb.addManualActivityLog(date,time,type,content,amount));}
    catch {return null;}
  });
  ipcMain.handle('diary-remove-activity', (_e, id: number) => {
    if (!isPositiveInteger(id)) return false;
    return diaryDb.removeManualActivityLogById(id);
  });
  ipcMain.on('diary-update-monster', (_e, date: string, monsterId: string) => {
    if (!isValidDateKey(date) || !isLimitedString(monsterId, 128, false)) return;
    diaryDb.updateDiaryMonster(date, monsterId);
  });

  // --- Hunting Path Simulator System ---
  ipcMain.handle('get-hunting-grounds', () => {
    return diaryDb.getHuntingGrounds();
  });
  ipcMain.handle('get-hunting-path', (_e, groundId: string) => {
    if (!isSafeId(groundId)) return [];
    return diaryDb.getHuntingPath(groundId);
  });
  ipcMain.on('save-hunting-path', (_e, groundId: string, points: Array<[number, number, string?]>) => {
    if (!isSafeId(groundId) || !Array.isArray(points) || points.length > 100_000
      || !points.every(point => Array.isArray(point)
        && (point.length === 2 || point.length === 3)
        && isFiniteInRange(point[0], -1_000_000, 1_000_000)
        && isFiniteInRange(point[1], -1_000_000, 1_000_000)
        && (point[2] === undefined || isLimitedString(point[2], 200)))) return;
    diaryDb.saveHuntingPath(groundId, points);
  });

  // --- Shortcut Control ---
  ipcMain.on('shortcuts-unregister', () => sm.unregisterAll());
  ipcMain.on('shortcuts-register', () => sm.registerAll());

  // --- Backup & Restore ---
  ipcMain.handle('backup-export', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? await backup.exportBackup(win) : false;
  });
  ipcMain.handle('backup-import', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? await backup.importBackup(win) : false;
  });

  // --- Google Drive Sync ---
  ipcMain.handle('google-sync-login', async event => {if(getProfileCloudSync())assertProfileSyncSettingsSender(event);return cloudSync.loginAndInit();});
  ipcMain.handle('google-sync-cancel-login', async event => {if(getProfileCloudSync())assertProfileSyncSettingsSender(event);return cloudSync.cancelLogin();});
  ipcMain.handle('google-sync-is-logging-in', async () => cloudSync.isLoggingIn());
  ipcMain.handle('google-sync-logout', async event => {if(getProfileCloudSync())assertProfileSyncSettingsSender(event);return cloudSync.logout();});
  ipcMain.handle('google-sync-get-status', async () => cloudSync.getSyncStatus());
  ipcMain.handle('google-sync-backup', async event => {if(getProfileCloudSync())assertProfileSyncSettingsSender(event);return cloudSync.syncToCloud(true);});
  ipcMain.handle('google-sync-restore', async (_event, selectedKinds: unknown) => {
    if(getProfileCloudSync())assertProfileSyncSettingsSender(_event);
    const normalizedKinds = Array.isArray(selectedKinds)
      ? (['settings', 'checklist'] as const).filter(kind => selectedKinds.includes(kind))
      : ['settings', 'checklist'] as const;
    return cloudSync.syncFromCloud(true, [...normalizedKinds]);
  });
  ipcMain.handle('google-sync-rollback', async event => {if(getProfileCloudSync())assertProfileSyncSettingsSender(event);return cloudSync.rollbackLastRestore();});
  ipcMain.handle('google-sync-preview', async (_event, kind: unknown) => {
    if(getProfileCloudSync())assertProfileSyncSettingsSender(_event);
    const normalizedKind = kind === 'settings' || kind === 'checklist' ? kind : undefined;
    return cloudSync.getCloudDataPreview(normalizedKind);
  });
  ipcMain.handle('google-sync-toggle-auto', async (_event, enabled: boolean) => {
    if(getProfileCloudSync())assertProfileSyncSettingsSender(_event);
    if (cloudSync.getSyncStatus().pausedReason) return cloudSync.getSyncStatus();
    if (!isBoolean(enabled)) return cloudSync.getSyncStatus();
    if(!config.saveConfirmed({ googleSyncAutoSync: enabled })) return {...cloudSync.getSyncStatus(),error:'자동 동기화 설정을 저장하지 못했습니다. 다시 시도해 주세요.'};
    cloudSync.refreshBackgroundSchedule();
    if (enabled) cloudSync.requestImmediatePull('auto-sync-enabled');
    const status = cloudSync.getSyncStatus();
    broadcastToAllWindows('google-sync-status-changed', status);
    return status;
  });

  // 채팅 로그 폴더 선택 다이얼로그
  ipcMain.handle('chatlog:find-running-game', event => {
    const settingsUrl = pathToFileURL(path.resolve(__dirname, '..', 'settings.html')).href;
    if (event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url.split(/[?#]/)[0] !== settingsUrl) {
      throw new Error('환경설정에서 게임 경로 찾기를 실행해 주세요.');
    }
    return findRunningGamePath();
  });

  ipcMain.handle('dialog:openChatLogFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;

    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: '테일즈위버 ChatLog 폴더 선택'
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  // 어벤던로드 상태 요청
  ipcMain.handle('abandoned-get-state', async () => {
    const { chatLogProcessor } = await import('./chatLogProcessor');
    return chatLogProcessor.getAbandonedState();
  });

  // 발굴지 현황판 상태 요청 — renderer 재로드 시에도 진행 중인 한 판을 복원합니다.
  ipcMain.handle('digsite-get-state', async () => {
    const { chatLogProcessor } = await import('./chatLogProcessor');
    return chatLogProcessor.getDigsiteState();
  });

  // 어벤던로드 오버레이 강제 표시/숨김
  ipcMain.on('abandoned-force-visible', async (_e, visible: boolean) => {
    if (!isBoolean(visible)) return;
    const { chatLogProcessor } = await import('./chatLogProcessor');
    chatLogProcessor.forceAbandonedVisible(visible);
  });

  // 어벤던로드 추적기능 활성/비활성
  ipcMain.on('abandoned-set-enabled', async (_e, enabled: boolean) => {
    if (!isBoolean(enabled)) return;
    const { abandonedTracker } = await import('./abandonedTracker');
    abandonedTracker.setEnabled(enabled);
  });

  // 어벤던로드 수동 숨김: 현재 게임 세션 동안 자동 활동으로 다시 표시하지 않는다.
  ipcMain.on('abandoned-hide-now', () => {
    abandonedTracker.forceVisible(false);
    broadcastToAllWindows('abandoned-hide-now');
  });

  // 어벤던로드 자동 숨김 시간 설정
  ipcMain.on('set-abandoned-autohide', (_e, minutes: number) => {
    if (!isFiniteInRange(minutes, 0, 24 * 60)) return;
    config.save({ abandonedAutoHideMinutes: minutes });
  });

  ipcMain.on('close-app', () => { app.quit(); });

  // --- 사기꾼 탐지 ---
  ipcMain.on('scam-set-enabled', (_e, enabled: boolean) => {
    if (!isBoolean(enabled)) return;
    config.save({ scamDetectorEnabled: enabled });
    if (enabled) scam.start();
    else scam.stop();
  });
  ipcMain.handle('scam-get-model-status', () => scam.getModelStatus());
  ipcMain.handle('scam-get-constants', () => scam.getConstants());
  ipcMain.handle('scam-get-msger-log-path', () => scam.getCurrentMsgerLogPath());
  ipcMain.handle('dialog:openMsgerLogFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: '테일즈위버 MsgerLog 폴더 선택'
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle('scam-detect-gpu', () => scam.detectGpu());
  ipcMain.handle('scam-get-server-status', () => scam.getServerStatus());
  ipcMain.handle('scam-get-session-states', () => scam.getSessionStates());
  ipcMain.handle('scam-get-queue-length', () => scam.getQueueLength());
  ipcMain.on('scam-close-session', (_e, filePath: string) => {
    if (isLimitedString(filePath, 4_096, false)) scam.closeSession(filePath);
  });
  ipcMain.on('scam-trigger-analyze', (_e, filePath: string) => {
    if (isLimitedString(filePath, 4_096, false)) scam.triggerAnalyze(filePath);
  });
  ipcMain.on('scam-stop-server', () => scam.stopServer());
  if (IS_DEV) {
    ipcMain.handle('scam-inject-test', (_e, scenario?: string) => {
      if (scenario !== undefined && !isLimitedString(scenario, 100)) return null;
      return scam.injectTestSession(scenario);
    });
  }
  ipcMain.handle('scam-download-binary-variant', async (event, gpuChoice: string) => {
    if (!['nvidia', 'amd', 'intel', 'none'].includes(gpuChoice)) {
      return { success: false, error: '지원하지 않는 GPU 선택입니다.' };
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      scam.stopServer();
      const gpuResult = await scam.buildGpuResultForUserChoice(gpuChoice);
      await scam.downloadServerBinary(gpuResult, (pct) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('scam-progress', pct);
        }
      });
      return { success: true, binaryVariant: gpuResult.binaryVariant };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  });
  ipcMain.handle('scam-download-model', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    try {
      await scam.downloadModel((pct) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('scam-progress', pct);
        }
      });
      return { success: true };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  });

  // 버프 타이머 미리보기 — 설정 창에서 배포 빌드도 동일하게 확인할 수 있어야 합니다.
  ipcMain.on('buff-timer-test', (_event, seconds?: number) => {
   if (seconds !== undefined && !isFiniteInRange(seconds, 1, 24 * 60 * 60)) return;
   const TEST_BUFFS = [
     'exp_heart', 'rare_heart', 'stat_exorcist', 'stat_sami_sunryeong',
     'rare_loto', 'util_ampoule', 'dmg_izabel', 'util_illumination',
     'insight_elixir_large', 'insight_elixir_special',
     'exp_eos_supreme', 'exp_sweetpotato_legend', 'exp_earlybird'
   ];
   const durationMs = (seconds && seconds > 0) ? seconds * 1000 : undefined;
   TEST_BUFFS.forEach(buffId => buffTimerManager.activateBuff(buffId, 'test', durationMs));
  });
  // 버프 타이머 테스트 종료 — 테스트 버프 제거
  ipcMain.on('buff-timer-clear-test', () => {
    buffTimerManager.clearTestBuffs();
  });
  // 버프 타이머 모든 버프 삭제
  ipcMain.on('buff-timer-clear-all', () => {
    buffTimerManager.clearAllBuffs();
    checkpointManualProgress();
  });
  // 버프 타이머 강제 비활성화
  ipcMain.on('buff-timer-deactivate', (_e, buffId: string) => {
    if (!isSafeId(buffId)) return;
    buffTimerManager.deactivateBuff(buffId);
    checkpointManualProgress();
  });
  // XP 세션 제어
  ipcMain.handle('boss-entry-get-windows', async () => {
    const mod = await import('./bossNotifier');
    return mod.getBossEntryWindows();
  });
  ipcMain.handle('supply-run-get', async () => (await import('./supplyTracker')).getSupplyRun());
  ipcMain.on('xp-reset-efficiency-baseline', (_event,profileId:unknown) => {
    import('./xpTracker').then(mod => {
      if (canControlProfileXp(profileId,true)) mod.xpTracker.resetEfficiencyBaseline();
    });
  });
  ipcMain.handle('xp-get-stats', async () => {
    const mod = await import('./chatLogProcessor');
    return mod.chatLogProcessor.getStats();
  });
  ipcMain.on('xp-reset', (_event,profileId:unknown) => {
    import('./chatLogProcessor').then(mod => {
      if (canControlProfileXp(profileId,true)) {mod.chatLogProcessor.resetXp();checkpointManualProgress();}
    });
  });
  ipcMain.on('xp-start-session', (_event,profileId:unknown) => {
    import('./xpTracker').then(mod => {
      if (canControlProfileXp(profileId,true)) {mod.xpTracker.startSession();checkpointManualProgress();}
    });
  });
  ipcMain.on('xp-stop-session', (_event,profileId:unknown) => {
    import('./xpTracker').then(mod => {
      if (canControlProfileXp(profileId,true)) {mod.xpTracker.stopSession();checkpointManualProgress();}
    });
  });

  // 어벤던로드 세션 제어
  ipcMain.on('abandoned-reset', () => {
    import('./chatLogProcessor').then(mod => {mod.chatLogProcessor.resetAbandoned();checkpointManualProgress();});
  });

  // 챗로그 감시 재기동
  ipcMain.on('start-chat-log-watch', () => {
    chatLogManager.applyConfiguredPath();
    broadcastChatLogStatus();
  });

  // 챗로그 경로 유효성 검사 (단순 호환)
  ipcMain.handle('check-chat-log-status', () => {
    const cfg = config.load();
    const chatLogPath = cfg.chatLogPath;
    if (!chatLogPath) return false;
    
    try {
      if (!fs.existsSync(chatLogPath)) return false;
      const stat = fs.statSync(chatLogPath);
      if (!stat.isDirectory()) return false;
      
      const files = fs.readdirSync(chatLogPath);
      const hasChatLog = files.some(file => file.startsWith('TWChatLog_') && file.endsWith('.html'));
      return hasChatLog;
    } catch (e) {
      return false;
    }
  });

  // 챗로그 경로 정밀 유효성 및 파일 검사
  ipcMain.handle('validate-chat-log-path', (_e, customPath?: string) => {
    if (customPath !== undefined && !isLimitedString(customPath, 4_096)) {
      return { valid: false, exists: false, isDirectory: false, fileCount: 0, message: '경로가 너무 깁니다.' };
    }
    const cfg = config.load();
    const targetPath = (customPath && typeof customPath === 'string') ? customPath.trim() : (cfg.chatLogPath || '');
    if (!targetPath) {
      return {
        valid: false,
        exists: false,
        isDirectory: false,
        fileCount: 0,
        message: '로그 폴더 경로가 지정되지 않았습니다.'
      };
    }

    try {
      if (!fs.existsSync(targetPath)) {
        return {
          valid: false,
          exists: false,
          isDirectory: false,
          fileCount: 0,
          message: '지정된 폴더를 찾을 수 없습니다.'
        };
      }

      const stat = fs.statSync(targetPath);
      if (!stat.isDirectory()) {
        return {
          valid: false,
          exists: true,
          isDirectory: false,
          fileCount: 0,
          message: '선택한 경로가 폴더(디렉토리)가 아닙니다.'
        };
      }

      const allFiles = fs.readdirSync(targetPath);
      const logFiles = allFiles.filter(f => f.startsWith('TWChatLog_') && f.endsWith('.html')).sort();

      if (logFiles.length > 0) {
        const latest = logFiles[logFiles.length - 1];
        return {
          valid: true,
          exists: true,
          isDirectory: true,
          fileCount: logFiles.length,
          latestFile: latest,
          message: `테일즈위버 로그 파일이 정상 연동되었습니다. (로그 ${logFiles.length}개 발견)`
        };
      }

      // 사용자가 TalesWeaver 게임 루트 폴더를 선택했을 경우 ChatLog 하위 폴더 자동 감지 및 추천
      const subChatLog = path.join(targetPath, 'ChatLog');
      if (fs.existsSync(subChatLog) && fs.statSync(subChatLog).isDirectory()) {
        const subFiles = fs.readdirSync(subChatLog).filter(f => f.startsWith('TWChatLog_') && f.endsWith('.html'));
        if (subFiles.length > 0) {
          return {
            valid: false,
            exists: true,
            isDirectory: true,
            fileCount: 0,
            suggestedPath: subChatLog,
            message: `하위의 ChatLog 폴더(${subChatLog})를 선택해주세요.`
          };
        }
      }

      return {
        valid: false,
        exists: true,
        isDirectory: true,
        fileCount: 0,
        message: '선택한 폴더에 TWChatLog_*.html 파일이 없습니다.'
      };
    } catch (err) {
      return {
        valid: false,
        exists: false,
        isDirectory: false,
        fileCount: 0,
        message: `폴더 확인 중 오류 발생: ${err}`
      };
    }
  });

  ipcMain.on('request-game-focus', () => {
    setTimeout(() => {
      tracker.focusGameWindow();
    }, FOCUS_RESTORE_DELAY_MS);
  });

  ipcMain.handle('test-discord-webhook', async (_e, webhookUrl: string) => {
    if (!isHttpUrl(webhookUrl, 2_048) || !webhookUrl.startsWith('https://discord.com/api/webhooks/')) return false;
    try {
      await discordNotifier.sendTest(webhookUrl);
      return true;
    } catch (e) {
      console.error('[DISCORD TEST ERROR]', e);
      return false;
    }
  });

  // --- Chat Overlay IPC ---
  const chatHistoryReaders = new WeakSet<WebContents>();
  function getChatHistoryReader(sender: WebContents): number {
    if (!chatHistoryReaders.has(sender)) {
      chatHistoryReaders.add(sender);
      sender.once('destroyed', () => chatLogManager.releaseHistoryReader(sender.id));
    }
    return sender.id;
  }
  ipcMain.handle('chat-get-history', async (_e, category: string) => {
    if (!isLimitedString(category, 100, false)) return [];
    const { chatLogProcessor } = await import('./chatLogProcessor');
    const { chatLogManager } = await import('./chatLogManager');
    if (_e.sender.isDestroyed()) return [];
    chatLogManager.resetLastReadIndex(category, getChatHistoryReader(_e.sender));
    return chatLogProcessor.getChatHistory(category);
  });
  ipcMain.handle('today-summary-get', () => {
    const date = getLocalDateKey();
    const cfg = config.load();
    const runtime=getProfileRuntime(),profileId=runtime?.service.selectedProfileId;
    if (runtime && !profileId) return null;
    const filter=profileId ? {kind:'profile' as const,profileId} : undefined;
    return buildTodaySummary(cfg, diaryDb.getDiaryByDate(date, cfg.lootKeywords || [],filter), date,
      contentsChecker.getLatestDetectedHomework(cfg));
  });

  ipcMain.handle('focused-chat-get-history', async () => {
    const { chatLogProcessor } = await import('./chatLogProcessor');
    return chatLogProcessor.getChatHistory('Basic');
  });

  ipcMain.handle('focused-chat-get-state', async () => {
    const { chatLogProcessor } = await import('./chatLogProcessor');
    chatLogProcessor.startFocusedChatSession();
    return chatLogProcessor.getFocusedChatState();
  });

  ipcMain.on('focused-chat-set-self', async (_event, nickname: string) => {
    if (!isLimitedString(nickname, 100)) return;
    const { chatLogProcessor } = await import('./chatLogProcessor');
    chatLogProcessor.setFocusedChatSelfNickname(nickname);
  });

  ipcMain.on('focused-chat-set-targets', async (_event, nicknames: string[]) => {
    if (!isStringArray(nicknames, 100, 100)) return;
    const { chatLogProcessor } = await import('./chatLogProcessor');
    chatLogProcessor.setFocusedChatTargets(nicknames);
  });

  ipcMain.handle('chat-get-more-history', async (_e, category: string) => {
    if (!isLimitedString(category, 100, false)) return [];
    const { chatLogManager } = await import('./chatLogManager');
    if (_e.sender.isDestroyed()) return [];
    return await chatLogManager.getMoreHistory(category, getChatHistoryReader(_e.sender));
  });

  ipcMain.handle(
    'chat-search-logs',
    async (_e, query: string, options?: { category?: string; limit?: number }) => {
      if (!isLimitedString(query, 1_000, false)) return [];
      if (options !== undefined && (!options || typeof options !== 'object'
        || (options.category !== undefined && !isLimitedString(options.category, 100, false))
        || (options.limit !== undefined && !isPositiveInteger(options.limit, 10_000)))) return [];
      const { chatLogManager } = await import('./chatLogManager');
      return await chatLogManager.searchChatLogs(query, options);
    }
  );

  ipcMain.on('chat-open-today-log', async () => {
    const { chatLogManager } = await import('./chatLogManager');
    const fs = await import('fs');
    const filePath = chatLogManager.getTodayFilePath();
    if (filePath && fs.existsSync(filePath)) {
      shell.openPath(filePath);
    }
  });

  ipcMain.on('toggle-chat-overlay-sub', (_e, subNum: number) => {
    if (subNum !== 1 && subNum !== 2) return;
    analytics.trackEvent('toggle_chat_overlay_sub', { subNum });
    wm.toggleSubWindow(subNum as 1 | 2);
  });
  ipcMain.handle('chat-fetch-eta-rankings', async () => {
    const { etaCacheManager } = await import('./etaCacheManager');
    return await etaCacheManager.fetchRemoteData(true);
  });
  ipcMain.handle('chat-get-eta-cache-status', async () => {
    const { etaCacheManager } = await import('./etaCacheManager');
    return etaCacheManager.getCacheStatus();
  });

  if (IS_DEV) {
    ipcMain.on('inject-test-chat', (_e, rawLine: string) => {
      if (typeof rawLine !== 'string' || rawLine.length === 0 || rawLine.length > 20_000) return;
      chatParser.parseLine(rawLine);
    });
  }

  // --- Alarm Logs IPC ---
  ipcMain.handle('alarm-get-logs', (_e, limit?: number, type?: AlarmLogType) => {
    if (limit !== undefined && !isPositiveInteger(limit, 10_000)) return [];
    if (type !== undefined && !ALARM_LOG_TYPES.includes(type)) return [];
    return diaryDb.getAlarmLogs(limit, undefined, type);
  });
  ipcMain.on('alarm-clear-logs', () => {
    diaryDb.clearAlarmLogs();
  });
  ipcMain.handle('alarm-clear-logs-confirmed', event => {
    const historyUrl = pathToFileURL(path.resolve(__dirname, '..', 'alarm-history.html')).href;
    if (event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== historyUrl) return false;
    return diaryDb.clearAlarmLogs();
  });

  registerStopwatchIpc();
  registerProfileToolsIpc();

  // --- Custom Sound IPC ---
  ipcMain.handle('get-config', () => {
    return config.load();
  });

  ipcMain.handle('chat-font-list', () => listChatFonts());
  ipcMain.handle('chat-font-read', (_event, id: unknown) => readChatFont(id));
  ipcMain.handle('chat-font-import', async event => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent !== wm.getSettingsWindow()) return { error: '설정 창에서 글꼴을 추가해 주세요.' };
    try {
      const result = await dialog.showOpenDialog(parent, { title: '채팅 글꼴 추가', properties: ['openFile'], filters: [{ name: '글꼴', extensions: ['ttf', 'otf', 'woff', 'woff2'] }] });
      if (result.canceled || !result.filePaths[0]) return {};
      return { font: await importChatFont(result.filePaths[0]) };
    } catch (error) { return { error: error instanceof Error ? error.message : '글꼴을 추가하지 못했습니다.' }; }
  });
  ipcMain.handle('select-custom-sound', async (event,expectedProfileId?:unknown) => {
    const validate=()=>validateSettingsProfileWrite(event.sender,expectedProfileId);
    const blocked=validate();if (blocked) return {error:blocked};
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;

    const result = await dialog.showOpenDialog(win, {
      title: '알림 사운드 파일 추가',
      filters: [
        { name: '오디오 파일', extensions: ['mp3', 'wav', 'ogg', 'webm', 'm4a'] }
      ],
      properties: ['openFile']
    });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const srcPath = result.filePaths[0];
    const originalExt = path.extname(srcPath).toLowerCase();
    const allowedExtensions = new Set(['.mp3', '.wav', '.ogg', '.webm', '.m4a']);
    if (!allowedExtensions.has(originalExt)) return null;
    const sourceStat = fs.statSync(srcPath);
    if (!sourceStat.isFile() || sourceStat.size <= 0 || sourceStat.size > 50 * 1024 * 1024) return null;
    const originalName = path.basename(srcPath, originalExt);
    
    // 파일명 인코딩 안전화 (영어, 숫자, 한글, 언더바, 하이픈만 허용)
    const sanitizedName = originalName.replace(/[^a-zA-Z0-9ㄱ-ㅎㅏ-ㅣ가-힣-_]/g, '');
    const filename = `custom_${randomUUID()}_${(sanitizedName || 'sound').slice(0,100)}${originalExt}`;
    
    if (win.isDestroyed()) return null;
    const error=validate();if (error) return {error};
    const customSoundsDir = path.join(app.getPath('userData'), 'custom_sounds');
    const destPath = path.join(customSoundsDir, filename),sound={name:originalName.slice(0,200),file:filename};
    try {
      fs.mkdirSync(customSoundsDir,{recursive:true});
      fs.copyFileSync(srcPath,destPath,fs.constants.COPYFILE_EXCL);
      const saved=applyExternalSettings({customSounds:[...(config.load().customSounds || []),sound]},event.sender);
      if (saved.success) return {...sound,sounds:config.load().customSounds};
      fs.rmSync(destPath,{force:true});
      return {error:saved.error};
    } catch (failure) {
      // UI 갱신만 예외가 났다면 이미 저장된 파일은 계속 사용한다.
      const sounds=config.load().customSounds;
      if (sounds?.some(entry=>entry.file===filename)) return {...sound,sounds};
      try {fs.rmSync(destPath,{force:true});} catch (cleanup) {log('[IPC] 커스텀 알림음 정리 실패: '+String(cleanup));}
      log('[IPC] 커스텀 알림음 등록 실패: '+String(failure));
      return {error:'save-failed'};
    }
  });

  ipcMain.on('sidebar-ready', (event) => {
    import('./updater').then(mod => {
      const info = mod.getCurrentStatus();
      if (info && !event.sender.isDestroyed()) {
        event.sender.send('update-status', info);
      }
    });
  });

  ipcMain.handle('delete-custom-sound', (event, filename: string,expectedProfileId?:unknown) => {
    if (validateSettingsProfileWrite(event.sender,expectedProfileId)) return false;
    if (!isLimitedString(filename, 500, false)) return false;
    try {
      const customSoundsDir = path.join(app.getPath('userData'), 'custom_sounds');
      const filePath = resolveSafeChildFile(customSoundsDir, filename);
      if (!filePath) {
        console.warn(`[IPC] Unsafe custom sound filename rejected: ${filename}`);
        return false;
      }
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        // config.customSounds 목록에서도 파일 제거
        const currentCfg = config.load();
        if (Array.isArray(currentCfg.customSounds)) {
          const updatedSounds = currentCfg.customSounds.filter(s => s.file !== filename);
          config.save({ customSounds: updatedSounds });
        }
        return true;
      }
      return false;
    } catch (err) {
      console.error(`[IPC] Failed to delete custom sound: ${err}`);
      return false;
    }
  });
}
