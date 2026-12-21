/** TWeak 전환(3.4.3): 화면 저장 값 내보내기, 설치 감지, Google 동기화 중지, 안내 창을 격리 폴더와 가짜 Drive로 검사한다. */
import assert = require('node:assert/strict');
import crypto = require('node:crypto');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import { app, BrowserWindow, shell } from 'electron';

const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-tweak-transition-'));
app.setPath('userData', fixture);
app.on('window-all-closed', () => {});
delete process.env.TW_OVERLAY_TWEAK_EXE;
const built = (name: string) => require(path.join(root, 'dist', name));
const pause = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt++) { if (await check()) return; await pause(); }
  throw new Error(`시간 초과: ${message}`);
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

async function checkExport(): Promise<void> {
  const { exportRendererStorageForTweak } = built('modules/tweakMigrationExport');
  const storage = path.join(fixture, 'migration', 'renderer-storage.json');
  const manifest = path.join(fixture, 'migration', 'manifest.json');
  const page = new BrowserWindow({ show: false });
  await page.loadFile(path.join(root, 'dist/storage-bridge.html'));
  const setItem = (key: string, value: string) =>
    page.webContents.executeJavaScript(`localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(value)})`);
  try {
    assert.equal(await exportRendererStorageForTweak(), true);
    assert.deepEqual(readJson(storage), { schemaVersion: 1, values: {} }, '저장 값이 없어도 형식을 갖춘 파일을 남긴다');
    await setItem('tc_discount', '10');
    await setItem('evo_price_한글 "재료"', '1,000');
    await setItem('not-owned-by-app', 'secret');
    const before = Date.now();
    assert.equal(await exportRendererStorageForTweak(), true);
    assert.deepEqual(readJson(storage), { schemaVersion: 1, values: { tc_discount: '10', 'evo_price_한글 "재료"': '1,000' } },
      '앱 소유 키만 내보낸다');
    const saved = readJson(manifest);
    assert.ok(saved.exportedAt >= before && saved.exportedAt <= Date.now());
    assert.deepEqual({ ...saved, exportedAt: 0 },
      { version: 1, exportedAt: 0, appVersion: app.getVersion(), files: ['renderer-storage.json'] });
    assert.equal(await page.webContents.executeJavaScript("localStorage.getItem('tc_discount')"), '10', '원본은 그대로 둔다');

    // 쓰기 실패는 이전 내보내기를 남기고, 다음 내보내기는 다시 성공한다.
    await setItem('tc_discount', '20');
    const rename = fs.renameSync;
    fs.renameSync = () => { throw Object.assign(new Error('fixture'), { code: 'ENOSPC' }); };
    try { assert.equal(await exportRendererStorageForTweak(), false); } finally { fs.renameSync = rename; }
    assert.equal(readJson(storage).values.tc_discount, '10');
    // 시작·종료 내보내기가 겹쳐도 둘 다 끝나고 온전한 파일이 남는다.
    assert.deepEqual(await Promise.all([exportRendererStorageForTweak(), exportRendererStorageForTweak()]), [true, true]);
    assert.equal(readJson(storage).values.tc_discount, '20');
    assert.deepEqual(fs.readdirSync(path.dirname(storage)).sort(), ['manifest.json', 'renderer-storage.json']);
  } finally { page.destroy(); }
}

function checkDetection(): void {
  const { tweakExecutableCandidates, isTweakInstalled, TWEAK_PACKAGE_FAMILY } = built('modules/tweakDetector');
  const { isPackageFamilyInstalled, readCurrentUserRegistryString } = built('modules/win32');
  assert.deepEqual(tweakExecutableCandidates('C:\\Users\\a\\AppData\\Local', 'D:\\앱\\TWeak'),
    ['C:\\Users\\a\\AppData\\Local\\Programs\\TWeak\\TWeak.exe', 'D:\\앱\\TWeak\\TWeak.exe']);
  assert.deepEqual(tweakExecutableCandidates(undefined, null), []);
  assert.deepEqual(tweakExecutableCandidates(undefined, 'relative'), [], '상대 경로는 확인하지 않는다');
  assert.equal(readCurrentUserRegistryString('Volatile Environment', 'USERNAME'), process.env.USERNAME, '실제 HKCU 문자열을 읽는다');
  assert.equal(readCurrentUserRegistryString('Software\\tw-overlay-fixture-missing', 'x'), null);
  assert.equal(isPackageFamilyInstalled('Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy'), true, 'Windows에 늘 있는 패키지를 찾는다');
  assert.equal(isPackageFamilyInstalled('FilbertLab.Missing_f5qg8d8cz1kn2'), false);
  assert.equal(isPackageFamilyInstalled('잘못된 이름'), false);
  // Store 패키지 계열 이름의 뒷부분은 게시자 이름의 SHA-256 앞 8바이트를 Crockford base32로 적은 것이다.
  const { publisher } = readJson(path.join(root, 'package.json')).build.appx;
  const bits = [...crypto.createHash('sha256').update(publisher, 'utf16le').digest().subarray(0, 8)]
    .map(byte => byte.toString(2).padStart(8, '0')).join('') + '0';
  const publisherId = bits.match(/.{5}/g)!.map(part => '0123456789abcdefghjkmnpqrstvwxyz'[parseInt(part, 2)]).join('');
  assert.equal(TWEAK_PACKAGE_FAMILY, `FilbertLab.TWeak_${publisherId}`);
  const exe = path.join(fixture, 'TWeak.exe');
  process.env.TW_OVERLAY_TWEAK_EXE = exe;
  const start = Date.now() + 60_000;
  assert.equal(isTweakInstalled(start), false, '경로만 있고 실행 파일이 없으면 설치가 아니다');
  fs.writeFileSync(exe, '');
  assert.equal(isTweakInstalled(start + 1_000), false, '짧은 시간에는 이전 결과를 쓴다');
  assert.equal(isTweakInstalled(start + 5_000), true);
  fs.rmSync(exe);
  assert.equal(isTweakInstalled(start + 10_000), false, '지우면 설치로 보지 않는다');
  delete process.env.TW_OVERLAY_TWEAK_EXE;

  const { tweakDownloadUrl, TWEAK_RELEASE_URL, TWEAK_GUIDE_URL } = built('shared/tweakTransition');
  assert.equal(tweakDownloadUrl(false), TWEAK_RELEASE_URL);
  assert.equal(tweakDownloadUrl(true), 'ms-windows-store://pdp/?productid=9NMJLL75HPLQ');
  assert.equal(tweakDownloadUrl(true, ''), TWEAK_GUIDE_URL, 'Store 등록 전에는 안내 사이트를 연다');
  assert.equal(tweakDownloadUrl(true, '9ABC'), 'ms-windows-store://pdp/?productid=9ABC');
}

async function checkSyncAndWindow(): Promise<void> {
  const detector = built('modules/tweakDetector');
  let installed = false;
  detector.isTweakInstalled = () => installed;
  const config = built('modules/config'), defaults = built('modules/constants').DEFAULT_CONFIG;
  assert.equal(config.saveConfirmed({ ...structuredClone(defaults), userServer: 7, analyticsEnabled: false, autoLaunch: false,
    characterPresets: [{ id: 'A', name: '사냥용' }], selectedCharacterId: 'A', googleSyncEnabled: true, googleSyncAutoSync: true,
    hasSeenWelcomeGuide: true, setupCompleted: true, contentsCheckerEnabled: false }), true);
  const auth = built('modules/googleAuth');
  const account = { email: 'fixture@example.invalid' };
  let logins = 0;
  auth.isLoggedIn = () => true; auth.loadStoredProfile = () => account;
  auth.startLogin = async () => { logins++; return { success: true, profile: account }; };
  const clock = new (built('modules/profileClock').ProfileClock)(async () => { throw new Error('offline fixture'); });
  const { service, replay } = (await built('modules/profileApplication').startProfileApplication(() => {}, clock)).runtime;
  service.beginSession('tweak-transition');
  assert.equal((await service.select(service.store.list()[0].id, replay)).success, true);
  built('modules/ipcHandlers').register();
  const cloudSync = built('modules/cloudSyncManager');
  const cloud = built('modules/profileCloudSync').getProfileCloudSync(), sync = cloud.coordinator;
  let requests = 0, cancels = 0, held: Promise<void> | undefined;
  sync.transport = {
    cancel() { cancels++; }, async allocate() { requests++; return 'own'; }, async download() { requests++; throw new Error('unused'); },
    async upload() { requests++; }, async scan() { requests++; await held; return { files: [], removed: [], cursor: '1', full: true }; },
  };

  // 설치 전에는 기존처럼 동작한다.
  assert.equal(cloud.status().pausedReason, undefined);
  assert.equal((await cloud.sync()).success, true);
  assert.ok(requests > 0);
  assert.equal((await cloud.choose('merge')).success, true);
  await cloud.sync();

  // 전송하는 중에 TWeak이 설치되면 취소하고 뒤이은 쓰기를 하지 않는다.
  const transition = built('modules/tweakTransition'), wm = built('modules/windowManager');
  let opened = 0;
  transition.startTweakTransition(() => { opened++; });
  sync.lastSuccess = 0;
  assert.equal(config.saveConfirmed({ pinnedNoteText: '전송 대기' }), true);
  let release!: () => void;
  held = new Promise(resolve => { release = resolve; });
  const pendingRequests = requests;
  const running = cloud.sync();
  await until(() => requests > pendingRequests, '전송 시작');
  installed = true;
  const beforeCancel = cancels, duringRequests = requests;
  transition.checkTweakInstallation(() => { opened++; });
  transition.checkTweakInstallation(() => { opened++; });
  assert.equal(opened, 1, '설치가 확인된 때 한 번만 안내한다');
  assert.equal(cancels, beforeCancel + 1);
  release(); held = undefined;
  await running;
  assert.equal(requests, duringRequests, '취소한 뒤 업로드하지 않는다');

  // 자동·수동·종료 전송, 로그인, 재개, 선택, 충돌 해결을 모두 막는다.
  const pausedRequests = requests, pendingBefore = sync.model.pending();
  cloudSync.requestImmediatePull('fixture'); cloudSync.onNetworkReconnected(); cloudSync.refreshBackgroundSchedule();
  await sync.runDueWork(); await cloudSync.flushPendingSync();
  for (const result of [await cloudSync.loginAndInit(), await cloudSync.syncToCloud(true), await cloudSync.syncFromCloud(true),
    await cloud.resume(), await cloud.choose('merge'), await cloud.resolve('["profile","x","name"]', 'local')]) {
    assert.equal(result.success, false); assert.match(result.error, /TWeak이 설치되어 있어/);
  }
  assert.equal(requests, pausedRequests, '멈춘 동안 Google 요청이 없다');
  assert.equal(logins, 0);
  assert.equal(sync.model.pending(), pendingBefore, '전송 대기는 지우지 않는다');
  assert.equal(config.load().googleSyncEnabled, true, '연결 설정은 바꾸지 않는다');
  assert.equal(config.saveConfirmed({ pinnedNoteText: '이 PC 저장' }), true);

  // 환경설정 카드는 이유를 보여 주고 다시 켜기·로그인 버튼을 내지 않는다.
  const settings = new BrowserWindow({ show: false, width: 1100, height: 850, webPreferences: { preload: path.join(root, 'dist/preload.js'), sandbox: true, contextIsolation: true, offscreen: true } });
  const settingsJs = (code: string) => settings.webContents.executeJavaScript(code);
  await settings.loadFile(path.join(root, 'dist/settings.html'));
  settings.webContents.send('config-data', config.load());
  await until(() => settingsJs("/TWeak이 설치되어/.test(document.getElementById('profile-sync-state')?.textContent || '')"), '설정 카드의 중지 안내');
  assert.deepEqual(await settingsJs("Array.from(document.querySelectorAll('#profile-sync-actions button'),b=>b.textContent)"), ['연결 해제']);
  assert.equal(await settingsJs("document.getElementById('profile-sync-steps').hidden"), true);

  // 안내 창: 설치 상태 → 삭제 안내, 지우면 다시 받기 안내와 동기화 재개.
  const urls: string[] = [];
  shell.openExternal = async url => { urls.push(url); };
  wm.createSplashWindow();
  wm.closeSplashWindow();
  const win: BrowserWindow = wm.getTweakTransitionWindow();
  assert.ok(win, '시작할 때 전환 안내를 연다');
  assert.equal(wm.getUpdateNoticeWindow(), null, '업데이트 공지와 겹쳐 열지 않는다');
  wm.createTweakTransitionWindow();
  assert.equal(wm.getTweakTransitionWindow(), win, '이미 열려 있으면 다시 만들지 않는다');
  const js = (code: string) => win.webContents.executeJavaScript(code);
  const text = (id: string) => js(`document.getElementById('${id}')?.textContent || ''`);
  await until(async () => await text('action-btn') === '기존 앱 삭제하기', '설치 상태 표시');
  assert.match(await text('summary'), /Google 동기화를 멈췄습니다/);
  const capture = async (name: string) => {
    await pause(400);
    const file = path.join(fixture, name); fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG()); return file;
  };
  const installedCapture = await capture('installed.png');
  await js("document.getElementById('action-btn').click()");
  await until(async () => /twOverlay/.test(await text('feedback')), '제거 안내');
  assert.deepEqual(urls, ['ms-settings:appsfeatures']);

  installed = false;
  const resumedFrom = requests;
  sync.lastSuccess = 0;
  cloudSync.startBackgroundSync();
  transition.checkTweakInstallation(() => { opened++; });
  assert.equal(opened, 1, '지웠을 때는 창을 새로 열지 않는다');
  await until(async () => await text('action-btn') === 'TWeak 받기', '미설치 상태 표시');
  assert.equal(await text('feedback'), '', '상태가 바뀌면 이전 안내 문구를 지운다');
  await until(() => requests > resumedFrom, 'TWeak을 지운 뒤 동기화 재개');
  cloudSync.stopBackgroundSync();
  assert.equal(await js("document.getElementById('download-end').hidden"), true, '정하지 않은 유지 기간은 표시하지 않는다');
  const fits = () => js("(() => {const m=document.querySelector('main');return m.scrollHeight<=m.clientHeight;})()");
  assert.equal(await fits(), true, '안내가 잘리지 않는다');
  win.webContents.send('tweak-transition-changed', { tweakInstalled: true, downloadEndDate: '2027-03-31' });
  await until(async () => /2027-03-31/.test(await text('download-end')), '유지 기간 표시');
  assert.equal(await fits(), true, '유지 기간을 넣어도 잘리지 않는다');
  win.webContents.send('tweak-transition-changed', { tweakInstalled: false, downloadEndDate: '' });
  assert.match(await text('summary'), /마지막 업데이트/);
  const downloadCapture = await capture('download.png');
  await js("document.getElementById('action-btn').click()");
  await until(() => urls.length === 2, '다운로드 열기');
  assert.equal(urls[1], 'https://github.com/twliker/tweak/releases/latest');

  // 다른 창은 외부 화면을 열 수 없다.
  await settingsJs('Promise.all([window.electronAPI.openTweakDownload(),window.electronAPI.openAppUninstall()])');
  assert.equal(urls.length, 2);
  await js("document.getElementById('later-btn').click()").catch(() => undefined);
  await until(() => wm.getTweakTransitionWindow() === null, '다음에 알림으로 닫기');
  await until(() => !!wm.getUpdateNoticeWindow(), '닫은 뒤 새 버전 공지');
  wm.closeUpdateNoticeWindow();

  // 앱을 종료하며 닫힐 때는 공지를 새로 열지 않는다.
  let closedCallbacks = 0;
  wm.createTweakTransitionWindow(() => { closedCallbacks++; });
  built('modules/constants').appState.isQuitting = true;
  wm.closeTweakTransitionWindow();
  await until(() => wm.getTweakTransitionWindow() === null, '종료 중 닫기');
  assert.equal(closedCallbacks, 0);
  transition.stopTweakTransition();
  settings.destroy();
  console.log(`PASS TWeak transition: export, detection, sync pause/resume, settings card, notice window; captures ${downloadCapture} ${installedCapture}`);
}

app.whenReady().then(async () => {
  await checkExport();
  checkDetection();
  await checkSyncAndWindow();
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
