/** TWeak 전환(3.4.3): 화면 저장 값 내보내기, 설치 감지, 출시 파일, 설치 파일 받기, Google 동기화 중지, 안내 창과 옮기기를
 * 격리 폴더와 가짜 Drive·가짜 릴리즈로 검사한다. 인터넷과 실제 TWeak은 쓰지 않는다. */
import assert = require('node:assert/strict');
import crypto = require('node:crypto');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import http = require('node:http');
import childProcess = require('node:child_process');
import { app, BrowserWindow, net, shell } from 'electron';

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

  const { tweakLaunchTarget, forgetTweakDetection } = built('modules/tweakDetector');
  assert.equal(tweakLaunchTarget(), null);
  process.env.TW_OVERLAY_TWEAK_EXE = exe;
  fs.writeFileSync(exe, '');
  assert.deepEqual(tweakLaunchTarget(), { kind: 'exe', path: exe });
  forgetTweakDetection();
  assert.equal(isTweakInstalled(start + 10_001), true, '방금 설치한 결과를 바로 안다');
  fs.rmSync(exe);
  delete process.env.TW_OVERLAY_TWEAK_EXE;
  forgetTweakDetection();
}

function checkMarker(): void {
  const { parseTweakRelease } = built('shared/tweakTransition');
  const hidden = { available: false, viaStore: false, downloadEndDate: '' };
  const marker = { version: 1, github: true, store: false, downloadEndDate: '2027-04-30' };
  assert.deepEqual(parseTweakRelease(marker, false), { available: true, viaStore: false, downloadEndDate: '2027-04-30' });
  assert.deepEqual(parseTweakRelease(marker, true), hidden, 'Store 설치본은 Store가 열릴 때까지 기다린다');
  for (const isStore of [false, true]) {
    assert.deepEqual(parseTweakRelease({ ...marker, github: false, store: true }, isStore),
      { available: true, viaStore: true, downloadEndDate: '2027-04-30' }, 'Store만 열려 있으면 GitHub 설치본도 Store로 안내한다');
  }
  assert.equal(parseTweakRelease({ ...marker, store: true }, false).viaStore, false, '설치 파일이 있으면 GitHub 설치본은 직접 설치한다');
  assert.equal(parseTweakRelease({ ...marker, store: true }, true).viaStore, true);
  assert.deepEqual(parseTweakRelease({ ...marker, downloadEndDate: '<b>' }, false), { available: true, viaStore: false, downloadEndDate: '' });
  for (const bad of [null, 'x', [], {}, { ...marker, version: 2 }, { ...marker, github: 'true' }, { ...marker, github: false }]) {
    assert.deepEqual(parseTweakRelease(bad, false), hidden);
  }
}

async function checkInstaller(): Promise<void> {
  const installer = built('modules/tweakInstaller');
  const body = crypto.randomBytes(300_000), sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const url = 'https://github.com/twliker/tweak/releases/download/v1.0.0/TWeak-Setup-1.0.0.exe';
  const asset = { name: 'TWeak-Setup-1.0.0.exe', browser_download_url: url, size: body.length, digest: `sha256:${sha256}` };
  const good = { name: asset.name, url, size: body.length, sha256 };
  assert.deepEqual(installer.pickTweakSetup({ assets: [{ name: 'notes.txt' }, null, asset] }), good);
  for (const bad of [
    { ...asset, name: 'TWeak-Setup-1.0.0.exe.bat' }, { ...asset, name: '..\\TWeak-Setup-1.0.0.exe' }, { ...asset, digest: null },
    { ...asset, digest: 'sha256:abc' }, { ...asset, size: 0 }, { ...asset, size: 10 ** 10 },
    { ...asset, browser_download_url: 'https://github.com/other/tweak/releases/download/v1.0.0/TWeak-Setup-1.0.0.exe' },
  ]) assert.equal(installer.pickTweakSetup({ assets: [bad] }), null, JSON.stringify(bad));
  assert.equal(installer.pickTweakSetup({ message: 'Not Found' }), null);

  app.setPath('temp', fixture);
  const leftovers = () => fs.readdirSync(fixture).filter(name => name.startsWith('tw-overlay-tweak-'));
  let hold = false;
  const server = http.createServer((request, response) => {
    if (request.url === '/missing') { response.writeHead(404).end(); return; }
    response.writeHead(200);
    if (hold) response.write(body.subarray(0, 1000)); else response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const never = new AbortController().signal, seen: number[] = [];
    const file: string = await installer.downloadTweakSetup({ ...good, url: `${base}/ok` }, (value: number) => seen.push(value), never);
    assert.ok(fs.readFileSync(file).equals(body));
    assert.equal(seen.at(-1), 100);
    installer.discardTweakSetup(file);
    await assert.rejects(installer.downloadTweakSetup({ ...good, url: `${base}/ok`, sha256: '0'.repeat(64) }, () => {}, never), /릴리즈 정보와/);
    await assert.rejects(installer.downloadTweakSetup({ ...good, url: `${base}/ok`, size: 1000 }, () => {}, never), /크기/);
    await assert.rejects(installer.downloadTweakSetup({ ...good, url: `${base}/ok`, size: body.length + 1 }, () => {}, never), /릴리즈 정보와/);
    await assert.rejects(installer.downloadTweakSetup({ ...good, url: `${base}/missing` }, () => {}, never), /404/);
    hold = true;
    const cancel = new AbortController();
    const running = installer.downloadTweakSetup({ ...good, url: `${base}/ok` }, () => cancel.abort(), cancel.signal);
    await assert.rejects(running);
    assert.deepEqual(leftovers(), [], '실패하거나 취소한 파일을 남기지 않는다');
  } finally { server.closeAllConnections(); server.close(); }

  // 설치 프로그램 대신 Windows에 있는 실행 파일로 종료 코드 처리를 확인한다.
  const system = path.join(process.env.SystemRoot!, 'System32');
  await installer.runTweakSetup(path.join(system, 'cmd.exe'));
  await assert.rejects(installer.runTweakSetup(path.join(system, 'where.exe')), /종료 코드/);
  await assert.rejects(installer.runTweakSetup(path.join(fixture, 'missing', 'x.exe')));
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
  let marker: unknown = null, markerRequests = 0;
  net.fetch = (async (input: string) => {
    assert.equal(input, built('shared/tweakTransition').TWEAK_MARKER_URL);
    markerRequests++;
    if (marker === 'offline') throw new Error('net::ERR_INTERNET_DISCONNECTED');
    return marker ? new Response(JSON.stringify(marker)) : new Response('', { status: 404 });
  }) as unknown as typeof net.fetch;
  let opened = 0;
  let openWindow = false;
  const openedActive: boolean[] = [];
  transition.startTweakTransition({
    open: (active: boolean) => { opened++; openedActive.push(active); if (openWindow) wm.createTweakTransitionWindow(undefined, active); },
    close: () => wm.closeTweakTransitionWindow(), isOpen: () => wm.getTweakTransitionWindow() !== null,
  });
  assert.equal(await transition.shouldOpenTweakTransition(), false, '출시 파일이 없으면 안내하지 않는다');
  sync.lastSuccess = 0;
  assert.equal(config.saveConfirmed({ pinnedNoteText: '전송 대기' }), true);
  let release!: () => void;
  held = new Promise(resolve => { release = resolve; });
  const pendingRequests = requests;
  const running = cloud.sync();
  await until(() => requests > pendingRequests, '전송 시작');
  installed = true;
  const beforeCancel = cancels, duringRequests = requests;
  transition.checkTweakInstallation();
  transition.checkTweakInstallation();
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
  await until(() => !!wm.getTweakTransitionWindow(), '설치되어 있으면 시작할 때 안내');
  const win: BrowserWindow = wm.getTweakTransitionWindow();
  assert.ok(win, '시작할 때 전환 안내를 연다');
  assert.equal(wm.getUpdateNoticeWindow(), null, '업데이트 공지와 겹쳐 열지 않는다');
  wm.createTweakTransitionWindow();
  assert.equal(wm.getTweakTransitionWindow(), win, '이미 열려 있으면 다시 만들지 않는다');
  const js = (code: string) => win.webContents.executeJavaScript(code);
  const text = (id: string) => js(`document.getElementById('${id}')?.textContent || ''`);
  await until(async () => await text('action-btn') === 'TWeak으로 옮기기', '설치 상태 표시');
  assert.match(await text('summary'), /Google 동기화를 멈췄습니다/);
  const capture = async (name: string) => {
    await pause(400);
    const file = path.join(fixture, name); fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG()); return file;
  };
  const installedCapture = await capture('installed.png');
  await js("document.getElementById('second-btn').click()");
  await until(async () => /twOverlay/.test(await text('feedback')), '제거 안내');
  assert.deepEqual(urls, ['ms-settings:appsfeatures']);

  // TWeak을 지우면 동기화를 다시 시작한다. 아직 출시 전이므로 안내 창은 닫는다.
  installed = false;
  const resumedFrom = requests;
  sync.lastSuccess = 0;
  cloudSync.startBackgroundSync();
  transition.checkTweakInstallation();
  assert.equal(opened, 1, '지웠을 때는 창을 새로 열지 않는다');
  await until(() => requests > resumedFrom, 'TWeak을 지운 뒤 동기화 재개');
  cloudSync.stopBackgroundSync();
  await until(() => wm.getTweakTransitionWindow() === null, '출시 전이면 닫는다');
  await until(() => !!wm.getUpdateNoticeWindow(), '닫은 뒤 새 버전 공지');
  const notice: BrowserWindow = wm.getUpdateNoticeWindow();
  const noticeClosed = new Promise(resolve => notice.once('closed', () => resolve(undefined)));
  wm.closeUpdateNoticeWindow();
  await noticeClosed;

  // 출시 전 시작: 안내 없이 새 버전 공지만 연다.
  wm.createSplashWindow();
  wm.closeSplashWindow();
  await until(() => !!wm.getUpdateNoticeWindow(), '출시 전 시작의 공지');
  assert.equal(wm.getTweakTransitionWindow(), null);
  wm.closeUpdateNoticeWindow();

  // 켜 둔 동안 출시되면 포커스를 빼앗지 않고 한 번 연다.
  openWindow = true;
  marker = { version: 1, github: true, store: false };
  await transition.refreshTweakRelease(true);
  await transition.refreshTweakRelease(true);
  assert.deepEqual([opened, openedActive.at(-1)], [2, false]);
  const second: BrowserWindow = wm.getTweakTransitionWindow();
  const run = (code: string) => second.webContents.executeJavaScript(code);
  const label = (id: string) => run(`document.getElementById('${id}')?.textContent || ''`);
  await until(async () => await label('action-btn') === 'TWeak 설치하고 옮기기', '출시 안내');
  assert.equal(await run("document.getElementById('download-end').hidden"), true, '정하지 않은 유지 기간은 표시하지 않는다');
  assert.equal(await run("document.getElementById('second-btn').hidden"), true);
  const overflow = () => run("(() => {const m=document.querySelector('main');return Math.max(0,m.scrollHeight-m.clientHeight);})()");
  const shot = async (name: string) => {
    await pause(400);
    const file = path.join(fixture, name); fs.writeFileSync(file, (await second.webContents.capturePage()).toPNG()); return file;
  };
  assert.equal(await overflow(), 0, '안내가 잘리지 않는다');
  marker = { version: 1, github: true, store: false, downloadEndDate: '2027-03-31' };
  await transition.refreshTweakRelease(true);
  await until(async () => /2027-03-31/.test(await label('download-end')), '유지 기간 표시');
  assert.equal(await overflow(), 0, '유지 기간을 넣어도 잘리지 않는다');
  marker = 'offline';
  await transition.refreshTweakRelease(true);
  assert.equal(await transition.shouldOpenTweakTransition(), true, '인터넷이 끊겨도 아는 상태를 둔다');
  const downloadCapture = await shot('download.png');

  // 다른 창은 설치·옮기기·외부 화면을 요청할 수 없다.
  const setupModule = built('modules/tweakInstaller');
  let finds = 0, quits = 0;
  app.quit = () => { quits++; };
  const setup = { name: 'TWeak-Setup-1.0.0.exe', url: '', size: 1, sha256: '' };
  setupModule.findTweakSetup = async () => { finds++; return setup; };
  await settingsJs('Promise.all([electronAPI.installTweak(),electronAPI.moveToTweak(),electronAPI.openTweakDownloadPage(),electronAPI.openAppUninstall()])');
  assert.deepEqual([finds, quits, urls.length], [0, 0, 1]);

  // 실패하면 이유와 직접 받는 길을 보여 주고 이 앱은 계속 쓴다.
  setupModule.downloadTweakSetup = async () => { throw new Error('fixture'); };
  await run("document.getElementById('action-btn').click()");
  await until(async () => await label('action-btn') === '다시 시도', '설치 실패 안내');
  assert.match(await label('feedback'), /설치하지 못했습니다/);
  assert.equal(await overflow(), 0, '오류가 있어도 잘리지 않는다');
  const errorCapture = await shot('error.png');
  await run("document.getElementById('second-btn').click()");
  await until(() => urls.length === 2, '다운로드 페이지');
  assert.equal(urls[1], 'https://github.com/twliker/tweak/releases/latest');

  // 내려받는 중 창을 닫으면 취소하고, 설치하지 않는다.
  let signal!: AbortSignal, ran = 0;
  setupModule.downloadTweakSetup = (_: unknown, progress: (value: number) => void, received: AbortSignal) => new Promise((_resolve, reject) => {
    signal = received; progress(42); received.addEventListener('abort', () => reject(new Error('aborted')));
  });
  setupModule.runTweakSetup = async () => { ran++; };
  await run("document.getElementById('action-btn').click()");
  await until(async () => /42%/.test(await label('feedback')), '진행률');
  assert.equal(await label('later-btn'), '취소');
  const progressCapture = await shot('progress.png');
  await transition.installTweak();
  assert.equal(finds, 2, '받는 중에는 다시 시작하지 않는다');
  await run("document.getElementById('later-btn').click()").catch(() => undefined);
  await until(() => signal.aborted && transition.getTweakTransitionState().step === 'idle', '취소');
  assert.deepEqual([ran, quits], [0, 0]);

  // 설치를 마치면 정상 종료를 거쳐 TWeak을 켠다. 종료를 취소하면 켜지 않는다.
  const folder = fs.mkdtempSync(path.join(fixture, 'setup-')), exe = path.join(fixture, 'TWeak.exe');
  setupModule.downloadTweakSetup = async () => { const file = path.join(folder, setup.name); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(file, ''); return file; };
  setupModule.runTweakSetup = async () => { ran++; fs.writeFileSync(exe, ''); installed = true; };
  process.env.TW_OVERLAY_TWEAK_EXE = exe;
  const spawned: unknown[][] = [];
  const realSpawn = childProcess.spawn;
  childProcess.spawn = ((...args: unknown[]) => { spawned.push(args); return { on() {}, unref() {} }; }) as unknown as typeof childProcess.spawn;
  try {
    wm.createTweakTransitionWindow();
    await transition.installTweak();
    assert.deepEqual([ran, quits, fs.existsSync(folder)], [1, 1, false]);
    assert.equal(transition.getTweakTransitionState().step, 'launching');
    transition.cancelMoveToTweak();
    transition.launchTweakOnExit();
    assert.equal(spawned.length, 0, '종료를 취소했으면 켜지 않는다');
    transition.moveToTweak();
    transition.launchTweakOnExit();
    assert.equal(quits, 2);
    assert.deepEqual(spawned.map(args => [args[0], args[1]]), [[exe, ['--import']]]);
    const options = spawned[0][2] as { detached: boolean; env: Record<string, string> };
    assert.equal(options.detached, true);
    assert.equal(Object.keys(options.env).some(key => /^ELECTRON_/i.test(key)), false);
    transition.cancelMoveToTweak();

    // 설치하는 사이 창을 닫았으면 이 앱을 끄지 않는다.
    wm.closeTweakTransitionWindow();
    await until(() => wm.getTweakTransitionWindow() === null, '닫기');
    await pause();
    openWindow = false;
    await transition.installTweak();
    assert.deepEqual([ran, quits], [2, 2]);
  } finally { childProcess.spawn = realSpawn; delete process.env.TW_OVERLAY_TWEAK_EXE; }

  // Store만 열려 있으면 GitHub 설치본도 직접 받지 않고 Store 페이지를 열며, 설치가 확인되면 옮기기 버튼으로 바꾼다.
  installed = false;
  transition.checkTweakInstallation();
  wm.createTweakTransitionWindow();
  marker = { version: 1, github: false, store: true, downloadEndDate: '2027-03-31' };
  await transition.refreshTweakRelease(true);
  const storeWindow: BrowserWindow = wm.getTweakTransitionWindow();
  const inStore = (code: string) => storeWindow.webContents.executeJavaScript(code);
  const storeLabel = (id: string) => inStore(`document.getElementById('${id}')?.textContent || ''`);
  await until(async () => await storeLabel('action-btn') === 'Store에서 받기', 'Store 안내');
  assert.match(await storeLabel('install-text'), /Microsoft Store에서 TWeak을 설치하면/);
  assert.equal(await inStore("(() => {const m=document.querySelector('main');return Math.max(0,m.scrollHeight-m.clientHeight);})()"), 0, 'Store 안내가 잘리지 않는다');
  await pause(400);
  const storeCapture = path.join(fixture, 'store.png');
  fs.writeFileSync(storeCapture, (await storeWindow.webContents.capturePage()).toPNG());
  const findsBefore = finds;
  await inStore("document.getElementById('action-btn').click()");
  await until(() => urls.length === 3, 'Store 페이지');
  assert.equal(urls[2], 'ms-windows-store://pdp/?productid=9NMJLL75HPLQ');
  assert.deepEqual([finds, transition.getTweakTransitionState().step], [findsBefore, 'idle'], '설치 파일을 찾지 않는다');
  installed = true;
  transition.checkTweakInstallation();
  await until(async () => await storeLabel('action-btn') === 'TWeak으로 옮기기', 'Store 설치 확인');

  // 안내를 끄면 열린 창도 닫는다.
  installed = false;
  transition.checkTweakInstallation();
  marker = null;
  await transition.refreshTweakRelease(true);
  await until(() => wm.getTweakTransitionWindow() === null, '안내 끄기');
  assert.equal(await transition.shouldOpenTweakTransition(), false);
  assert.ok(markerRequests > 0);

  // 앱을 종료하며 닫힐 때는 공지를 새로 열지 않는다.
  let closedCallbacks = 0;
  wm.createTweakTransitionWindow(() => { closedCallbacks++; });
  built('modules/constants').appState.isQuitting = true;
  wm.closeTweakTransitionWindow();
  await until(() => wm.getTweakTransitionWindow() === null, '종료 중 닫기');
  assert.equal(closedCallbacks, 0);
  transition.stopTweakTransition();
  settings.destroy();
  console.log(`PASS TWeak transition: export, detection, release marker, installer, sync pause/resume, settings card, notice window; captures ${[storeCapture, downloadCapture, progressCapture, errorCapture, installedCapture].join(' ')}`);
}

app.whenReady().then(async () => {
  await checkExport();
  checkDetection();
  checkMarker();
  await checkInstaller();
  await checkSyncAndWindow();
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
