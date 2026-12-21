import assert = require('node:assert/strict');
import crypto = require('node:crypto');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import AdmZip = require('adm-zip');

const asar = require('@electron/asar') as {
  extractFile(archivePath: string, fileName: string): Buffer;
};

interface PackageMetadata {
  version: string;
  main: string;
  build: {
    productName: string;
    directories?: { output?: string };
    appx: {
      applicationId: string;
      identityName: string;
      publisher: string;
      publisherDisplayName: string;
      displayName: string;
      minVersion: string;
      maxVersionTested?: string;
    };
  };
}

const projectRoot = path.resolve(__dirname, '..');
const packageMetadata = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as PackageMetadata;

const expectedAssets = new Map<string, string>([
  ['StoreLogo.png', '74e22227a1aa69d90dad76fa25624dff450891c0572957344cc9baaa78f44f43'],
  ['Square44x44Logo.png', '0b4ead6e1c757fcb5d24e56de2dde5a936a0f8f01d15e5af843fc48cf80b3649'],
  ['Square150x150Logo.png', '0db92596324033e4b1d788380e80b98360d7d2551e62fbe735cbd0cfc7ef457b'],
  ['Wide310x150Logo.png', '97131c22282b57a887e21ec989e91e08a3a4ad5a720f9492efe5a8dbf4f02f67'],
]);

function sha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function normalizeEntryName(entryName: string): string {
  return entryName.replace(/\\/g, '/').toLowerCase();
}

function resolveArtifactPath(): string {
  if (process.argv[2]) return path.resolve(process.cwd(), process.argv[2]);
  const outputDirectory = packageMetadata.build.directories?.output || 'dist_electron';
  return path.join(
    projectRoot,
    outputDirectory,
    `${packageMetadata.build.productName}-${packageMetadata.version}.appx`
  );
}

function requireEntry(entries: Map<string, AdmZip.IZipEntry>, entryName: string): AdmZip.IZipEntry {
  const entry = entries.get(normalizeEntryName(entryName));
  assert.ok(entry, `AppX 내부 파일이 누락되었습니다: ${entryName}`);
  return entry;
}

function assertManifestValue(manifest: string, pattern: RegExp, message: string): void {
  assert.match(manifest, pattern, message);
}

function extractAsarFile(archivePath: string, fileName: string): Buffer {
  try {
    return asar.extractFile(archivePath, fileName);
  } catch (error) {
    if (!fileName.includes('/')) throw error;
    return asar.extractFile(archivePath, fileName.replace(/\//g, '\\'));
  }
}

function verifyManifest(manifest: string): void {
  const appx = packageMetadata.build.appx;
  const windowsVersion = `${packageMetadata.version.split('-')[0]}.0`;

  assertManifestValue(manifest, new RegExp(`<Identity\\s[^>]*Name=["']${appx.identityName.replace('.', '\\.')}["']`, 'i'),
    'AppX Identity Name이 package.json과 다릅니다.');
  assertManifestValue(manifest, new RegExp(`Publisher=["']${appx.publisher.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}["']`, 'i'),
    'AppX Publisher가 package.json과 다릅니다.');
  assertManifestValue(manifest, new RegExp(`Version=["']${windowsVersion.replace(/\\./g, '\\.')}["']`, 'i'),
    'AppX 버전이 package.json 버전과 다릅니다.');
  assertManifestValue(manifest, new RegExp(`<Application\\s[^>]*Id=["']${appx.applicationId}["'][^>]*Executable=["']app\\\\${packageMetadata.build.productName}\\.exe["']`, 'i'),
    'AppX 실행 진입점이 올바르지 않습니다.');
  assertManifestValue(manifest, /<rescap:Capability\s+Name=["']runFullTrust["']\s*\/>/i,
    'AppX runFullTrust capability가 누락되었습니다.');
  assertManifestValue(manifest, /<rescap:Capability\s+Name=["']allowElevation["']\s*\/>/i,
    '관리자 권한 실행에 필요한 AppX allowElevation capability가 누락되었습니다.');
  assertManifestValue(manifest,
    /<desktop:Extension\s+Category="windows.startupTask"\s+Executable="app\\resources\\app\.asar\.unpacked\\dist\\store-update-helper\\TWOverlay\.StoreUpdateHelper\.exe"\s+EntryPoint="Windows.FullTrustApplication">\s*<desktop:StartupTask TaskId="TWOverlayStartup" Enabled="false" DisplayName="TW-Overlay"\s*\/>\s*<\/desktop:Extension>/,
    'Store 자동 실행은 기본 해제된 StartupTask와 일반 권한 도우미를 사용해야 합니다.');
  assertManifestValue(manifest,
    /<PackageDependency\s[^>]*Name=["']Microsoft\.VCLibs\.140\.00\.UWPDesktop["'][^>]*MinVersion=["']14\.0\.24217\.0["'][^>]*Publisher=["']CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US["'][^>]*\/>/i,
    'Koffi 실행에 필요한 Microsoft.VCLibs.140.00.UWPDesktop 의존성이 누락되었습니다.');
  assertManifestValue(manifest, new RegExp(`MinVersion=["']${appx.minVersion.replace(/\\./g, '\\.')}["']`, 'i'),
    'AppX 최소 Windows 버전이 package.json과 다릅니다.');
  if (appx.maxVersionTested) {
    assertManifestValue(manifest, new RegExp(`MaxVersionTested=["']${appx.maxVersionTested.replace(/\\./g, '\\.')}["']`, 'i'),
      'AppX MaxVersionTested가 package.json과 다릅니다.');
  }

  for (const fileName of expectedAssets.keys()) {
    assert.ok(manifest.toLowerCase().includes(`assets\\${fileName}`.toLowerCase()),
      `AppX manifest가 ${fileName}을 참조하지 않습니다.`);
  }
}

function verifyPackagedApplication(entries: Map<string, AdmZip.IZipEntry>): void {
  requireEntry(entries, `app/${packageMetadata.build.productName}.exe`);
  const asarEntry = requireEntry(entries, 'app/resources/app.asar');
  const entryNames = [...entries.keys()];
  const koffiEntryName = entryNames.find(name => /app\/resources\/app\.asar\.unpacked\/node_modules\/(?:%40|@)koromix\/koffi-win32-x64\/win32_x64\/koffi\.node$/i.test(name));
  assert.ok(koffiEntryName,
    'AppX에 Windows x64 Koffi 네이티브 모듈이 없습니다.');
  assert.ok(entryNames.some(name => /app\/resources\/app\.asar\.unpacked\/node_modules\/better-sqlite3\/prebuilds\/win32-x64\.node$/i.test(name)),
    'AppX에 Windows x64 better-sqlite3 네이티브 모듈이 없습니다.');
  const storeHelperEntryName = entryNames.find(name =>
    /app\/resources\/app\.asar\.unpacked\/dist\/store-update-helper\/twoverlay\.storeupdatehelper\.exe$/i.test(name));
  assert.ok(storeHelperEntryName, 'AppX에 Microsoft Store 업데이트 도우미가 없습니다.');
  const storeHelperBinary = entries.get(storeHelperEntryName)!.getData();
  assert.ok(storeHelperBinary.length > 1_000_000, 'Store 업데이트 도우미가 비정상적으로 작습니다.');
  assert.equal(storeHelperBinary.subarray(0, 2).toString('ascii'), 'MZ', 'Store 업데이트 도우미가 Windows 실행 파일이 아닙니다.');
  const peOffset = storeHelperBinary.readUInt32LE(0x3c);
  assert.equal(storeHelperBinary.readUInt16LE(peOffset + 24 + 68), 2,
    '로그인 시 콘솔 창이 뜨지 않도록 Store 도우미는 Windows GUI 실행 파일이어야 합니다.');
  assert.ok(storeHelperBinary.includes(Buffer.from('level="asInvoker"')),
    'StartupTask 도우미는 UAC 없이 시작할 수 있어야 합니다.');

  const koffiBinary = entries.get(koffiEntryName)!.getData();
  for (const runtimeDll of ['MSVCP140.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll']) {
    assert.ok(koffiBinary.includes(Buffer.from(runtimeDll, 'ascii')),
      `Koffi 네이티브 모듈의 예상 Visual C++ 의존성을 확인할 수 없습니다: ${runtimeDll}`);
  }

  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-overlay-appx-verify-'));
  const asarPath = path.join(temporaryDirectory, 'app.asar');
  try {
    fs.writeFileSync(asarPath, asarEntry.getData());
    const embeddedPackage = JSON.parse(extractAsarFile(asarPath, 'package.json').toString('utf8')) as {
      version?: string;
      main?: string;
    };
    assert.equal(embeddedPackage.version, packageMetadata.version, 'AppX 내부 앱 버전이 package.json과 다릅니다.');
    assert.equal(embeddedPackage.main, packageMetadata.main, 'AppX 내부 main 진입점이 package.json과 다릅니다.');
    assert.ok(extractAsarFile(asarPath, packageMetadata.main).length > 0, 'AppX 내부 main 스크립트가 비어 있습니다.');

    const updaterSource = extractAsarFile(asarPath, 'dist/modules/updater.js').toString('utf8');
    assert.match(updaterSource, /process\.windowsStore/,
      'AppX 실행 시 Store 업데이트로 분기하는 조건이 누락되었습니다.');
    assert.match(updaterSource, /checkStoreUpdatePolicy/,
      'AppX 실행 시 Microsoft Store 업데이트 정책을 확인하는 경로가 누락되었습니다.');
    const storeUpdaterSource = extractAsarFile(asarPath, 'dist/modules/storeUpdater.js').toString('utf8');
    const autoStartSource = extractAsarFile(asarPath, 'dist/modules/autoStart.js').toString('utf8');
    assert.match(autoStartSource, /process\.windowsStore[\s\S]*configureStoreAutoStart/,
      'Store 자동 실행 전용 분기가 패키지에 없습니다.');
    assert.match(autoStartSource, /removeLegacyStoreAutoStart/,
      '구버전 Store 자동 실행 등록을 정리하는 마이그레이션이 없습니다.');
    assert.match(storeUpdaterSource, /app\.asar\.unpacked/,
      'Store 업데이트 도우미를 ASAR 밖에서 실행하는 경로가 누락되었습니다.');
    assert.match(storeUpdaterSource, /installStoreUpdates/,
      'Store 업데이트 설치 프로토콜이 누락되었습니다.');
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

/** 기능 계약: 이 PC에서 만든 패키지에 Windows 사용자 폴더 경로가 남지 않는다. 네이티브 모듈의 빌드 파일이 섞이면 사용자 이름이 공개된다. */
function verifyNoUserPath(entries: Map<string, AdmZip.IZipEntry>): void {
  const home = os.homedir();
  const forms = [home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')].map(value => value.toLowerCase());
  const leaked = [...entries].filter(([, entry]) => {
    const data = entry.getData();
    return ['latin1', 'utf16le'].some(encoding => {
      const text = data.toString(encoding as BufferEncoding).toLowerCase();
      return forms.some(form => text.includes(form));
    });
  }).map(([name]) => name);
  assert.deepEqual(leaked, [], 'AppX에 Windows 사용자 폴더 경로가 남아 있습니다.');
}

function main(): void {
  const artifactPath = resolveArtifactPath();
  assert.ok(fs.existsSync(artifactPath), `검증할 AppX 파일이 없습니다: ${artifactPath}`);
  const zip = new AdmZip(artifactPath);
  const entries = new Map(zip.getEntries().map(entry => [normalizeEntryName(entry.entryName), entry]));
  const manifest = requireEntry(entries, 'AppxManifest.xml').getData().toString('utf8');
  verifyManifest(manifest);

  for (const [fileName, expectedHash] of expectedAssets) {
    const sourcePath = path.join(projectRoot, 'build', 'appx', fileName);
    assert.ok(fs.existsSync(sourcePath), `Store 원본 이미지가 누락되었습니다: ${fileName}`);
    const sourceHash = sha256(fs.readFileSync(sourcePath));
    assert.equal(sourceHash, expectedHash, `${fileName}이 승인된 TW-Overlay Store 이미지와 다릅니다.`);
    const packagedHash = sha256(requireEntry(entries, `assets/${fileName}`).getData());
    assert.equal(packagedHash, sourceHash, `AppX의 ${fileName}이 저장소 원본과 다릅니다.`);
  }

  verifyPackagedApplication(entries);
  verifyNoUserPath(entries);
  process.stdout.write(`${JSON.stringify({
    passed: true,
    artifact: artifactPath,
    sha256: sha256(fs.readFileSync(artifactPath)),
    identity: packageMetadata.build.appx.identityName,
    version: packageMetadata.version,
    capabilities: ['runFullTrust', 'allowElevation'],
    frameworkDependencies: ['Microsoft.VCLibs.140.00.UWPDesktop >= 14.0.24217.0'],
    verifiedAssets: [...expectedAssets.keys()],
    verifiedNativeModules: ['koffi-win32-x64', 'better-sqlite3-win32-x64', 'store-update-helper-win-x64'],
  }, null, 2)}\n`);
}

main();
