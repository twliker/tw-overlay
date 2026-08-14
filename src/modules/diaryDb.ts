import * as path from 'path';
import { app } from 'electron';
import Database = require('better-sqlite3');
import { log } from './logger';
import { DiaryEntry, HomeworkLog, ActivityLog, DiaryData, AlarmLog, TimerRecord } from '../shared/types';
import { broadcastToAllWindows } from './windowMessaging';
import { formatLootDiaryContent, parseItemAcquisition } from './itemAcquisition';

let db: Database.Database | null = null;

// 포인트 산정 규칙
const POINTS = {
  DAILY_HOMEWORK: 10,
  WEEKLY_HOMEWORK: 0, // 주간 숙제는 포인트 제외
  BOSS_KILL: 10,
  CALC_RECORD: 10
};

/** 일지 창에 갱신 신호를 보냅니다. */
function notifyUpdate(): void {
  broadcastToAllWindows('diary-updated');
}

export function initDb(): void {
  if (db) return; // 이미 초기화된 경우 스킵
  try {
    let userDataPath = '';
    try {
      userDataPath = app ? app.getPath('userData') : '.';
    } catch (e) {
      userDataPath = '.';
    }
    const dbPath = path.join(userDataPath, 'diary.db');
    db = new Database(dbPath);

    // 외래 키 제약 조건 활성화
    db.pragma('foreign_keys = ON');

    // 테이블 생성
    db.exec(`
      CREATE TABLE IF NOT EXISTS diaries (
        date TEXT PRIMARY KEY,
        total_score INTEGER DEFAULT 0,
        monster_id TEXT DEFAULT '',
        daily_done INTEGER DEFAULT 0,
        daily_total INTEGER DEFAULT 0,
        weekly_done INTEGER DEFAULT 0,
        weekly_total INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS homework_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        content_id TEXT NOT NULL,
        content_name TEXT NOT NULL,
        category TEXT NOT NULL,
        type TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        FOREIGN KEY (date) REFERENCES diaries(date)
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        time TEXT NOT NULL,
        amount INTEGER DEFAULT 0,
        FOREIGN KEY (date) REFERENCES diaries(date)
      );

      CREATE TABLE IF NOT EXISTS shout_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL, -- Unix Timestamp
        sender TEXT NOT NULL,
        message TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS word_alarm_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        alarm_timestamp INTEGER NOT NULL, -- Unix Timestamp
        keyword TEXT NOT NULL,
        sender TEXT NOT NULL,
        message TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS word_alarm_chat_context (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        alarm_id INTEGER NOT NULL,
        timestamp INTEGER NOT NULL, -- Unix Timestamp
        sender TEXT NOT NULL,
        message TEXT NOT NULL,
        color TEXT NOT NULL,
        FOREIGN KEY (alarm_id) REFERENCES word_alarm_history(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS hunting_grounds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        image_path TEXT NOT NULL,
        zoom REAL NOT NULL,
        s REAL NOT NULL,
        ox REAL NOT NULL,
        oy REAL NOT NULL,
        fx REAL NOT NULL,
        fy REAL NOT NULL,
        is_swap INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hunting_paths (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hunting_ground_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        color TEXT,
        FOREIGN KEY (hunting_ground_id) REFERENCES hunting_grounds(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS alarm_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS timer_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        duration INTEGER NOT NULL,
        title TEXT DEFAULT '',
        series TEXT NOT NULL,
        core_master TEXT NOT NULL,
        coefficient REAL NOT NULL,
        char_main INTEGER NOT NULL DEFAULT 0,
        char_sub INTEGER NOT NULL DEFAULT 0,
        base_main INTEGER NOT NULL,
        enchant_main INTEGER NOT NULL,
        base_sub INTEGER NOT NULL,
        enchant_sub INTEGER NOT NULL,
        accuracy INTEGER NOT NULL,
        raw_profile_data TEXT NOT NULL
      );
    `);

    // char_main 및 char_sub 컬럼 하위 호환 마이그레이션
    try {
      db.prepare("ALTER TABLE timer_records ADD COLUMN char_main INTEGER NOT NULL DEFAULT 0").run();
    } catch (e) {}
    try {
      db.prepare("ALTER TABLE timer_records ADD COLUMN char_sub INTEGER NOT NULL DEFAULT 0").run();
    } catch (e) {}

    // 사냥터 기본 맵 정보 초기 삽입
    db.prepare(`
      INSERT OR IGNORE INTO hunting_grounds (id, name, image_path, zoom, s, ox, oy, fx, fy, is_swap)
      VALUES ('forge', '시오칸하임 대장간', 'assets/img/field-map/대장간.png', 2.0, 1.0, -340.0, 300.0, -1.0, 1.0, 1)
    `).run();
    db.prepare(`
      INSERT OR IGNORE INTO hunting_grounds (id, name, image_path, zoom, s, ox, oy, fx, fy, is_swap)
      VALUES ('golgotha', '골고다의 협곡', 'assets/img/field-map/골고다의협곡.png', 2.0, 1.0, -340.0, 300.0, -1.0, 1.0, 1)
    `).run();
    db.prepare(`
      INSERT OR IGNORE INTO hunting_grounds (id, name, image_path, zoom, s, ox, oy, fx, fy, is_swap)
      VALUES ('void', '공허의 영역', 'assets/img/field-map/공허의영역.png', 2.0, 1.0, -340.0, 300.0, -1.0, 1.0, 1)
    `).run();

    // 마이그레이션: amount 컬럼이 없는 경우 추가 (이미 테이블이 생성된 경우 대비)
    try {
      const columns = db.prepare("PRAGMA table_info(activity_logs)").all() as any[];
      const hasAmount = columns.some(c => c.name === 'amount');
      if (!hasAmount) {
        db.exec("ALTER TABLE activity_logs ADD COLUMN amount INTEGER DEFAULT 0");
        log('[DiaryDB] activity_logs table updated with amount column.');
        migrateExistingData();
      }
    } catch (e) {
      log(`[DiaryDB] Migration check failed: ${e}`);
    }

    normalizeExistingLootContent();

    // 마이그레이션: 기존 대장간 이미지 경로를 최신 경로(대장간.png)로 업데이트 및 탭 이름 변경
    try {
      db.prepare(`
        UPDATE hunting_grounds 
        SET image_path = 'assets/img/field-map/대장간.png',
            name = '시오칸하임 대장간'
        WHERE id = 'forge'
      `).run();
      db.prepare(`
        UPDATE hunting_grounds 
        SET name = '골고다의 협곡'
        WHERE id = 'golgotha'
      `).run();
      db.prepare(`
        UPDATE hunting_grounds 
        SET name = '공허의 영역'
        WHERE id = 'void'
      `).run();
      log('[DiaryDB] Hunting grounds names and paths migrated successfully.');
    } catch (e) {
      log(`[DiaryDB] Hunting grounds migration failed: ${e}`);
    }

    // 마이그레이션: hunting_paths 테이블에 color 컬럼이 없는 경우 추가
    try {
      const columns = db.prepare("PRAGMA table_info(hunting_paths)").all() as any[];
      const hasColor = columns.some(c => c.name === 'color');
      if (!hasColor) {
        db.exec("ALTER TABLE hunting_paths ADD COLUMN color TEXT");
        log('[DiaryDB] hunting_paths table updated with color column.');
      }
    } catch (e) {
      log(`[DiaryDB] hunting_paths migration check failed: ${e}`);
    }

    // 마이그레이션: 이클립스 셀피나 -> 로카고스 데이터 인계
    try {
      db.prepare(`
        UPDATE homework_logs 
        SET content_id = replace(content_id, 'weekly-eclipse-boss-selfina', 'weekly-eclipse-boss-lokagos'),
            content_name = replace(content_name, '이클립스 (셀피나)', '이클립스 (로카고스)')
        WHERE content_id LIKE 'weekly-eclipse-boss-selfina%'
      `).run();
      db.prepare(`
        UPDATE activity_logs 
        SET content = replace(content, '셀피나', '로카고스')
        WHERE content LIKE '%셀피나%'
      `).run();
      log('[DiaryDB] SQLite data migrated successfully from selfina to lokagos.');
    } catch (e) {
      log(`[DiaryDB] SQLite selfina to lokagos migration failed: ${e}`);
    }

    // 마이그레이션: 고대 렐릭의 성소 (신조/키시니크) 데이터 합산/인계
    try {
      db.prepare(`
        UPDATE homework_logs 
        SET content_id = replace(replace(content_id, 'weekly-ancient-relic-shinjo', 'weekly-ancient-relic'), 'weekly-ancient-relic-kishinik', 'weekly-ancient-relic'),
            content_name = '고대 렐릭의 성소 (신조/키시니크)'
        WHERE content_id LIKE 'weekly-ancient-relic-shinjo%' OR content_id LIKE 'weekly-ancient-relic-kishinik%'
      `).run();
      
      // 중복 일지 레코드 단일화 처리
      db.prepare(`
        DELETE FROM homework_logs 
        WHERE id NOT IN (
          SELECT MIN(id) 
          FROM homework_logs 
          GROUP BY date, content_id
        )
      `).run();

      db.prepare(`
        UPDATE activity_logs 
        SET content = replace(replace(content, '고대 렐릭의 성소 (신조)', '고대 렐릭의 성소 (신조/키시니크)'), '고대 렐릭의 성소 (키시니크)', '고대 렐릭의 성소 (신조/키시니크)')
        WHERE content LIKE '%고대 렐릭의 성소 (신조)%' OR content LIKE '%고대 렐릭의 성소 (키시니크)%'
      `).run();
      log('[DiaryDB] SQLite data migrated successfully for ancient relic sanctuary.');
    } catch (e) {
      log(`[DiaryDB] SQLite ancient relic migration failed: ${e}`);
    }

    log('[DiaryDB] Database initialized successfully.');
  } catch (error) {
    log(`[DiaryDB] Failed to initialize database: ${error}`);
    console.error('[DiaryDB] Error:', error);
  }
}

/** 과거에 원문 전체나 수량까지 content에 저장된 득템 기록을 표준 형식으로 정리합니다. */
function normalizeExistingLootContent(): void {
  if (!db) return;
  try {
    const rows = db.prepare("SELECT id, content, amount FROM activity_logs WHERE type = 'loot'").all() as Array<{
      id: number;
      content: string;
      amount: number;
    }>;
    const update = db.prepare('UPDATE activity_logs SET content = ?, amount = ? WHERE id = ?');
    let changed = 0;
    const transaction = db.transaction(() => {
      for (const row of rows) {
        const message = row.content.replace(/^\[득템\]\s*/u, '').trim();
        const condensed = message
          .normalize('NFC')
          .replace(/[\u200B-\u200D\u2060\uFEFF\s\u00A0]+/gu, '');
        if (!condensed.includes('경험의정수')) continue;

        const acquisition = parseItemAcquisition(message, { isSelfChat: true });
        const simpleCount = message.match(/^.+?\s+\[?([\d,]+)\]?개$/u);
        const content = formatLootDiaryContent('경험의 정수');
        const parsedSimpleCount = simpleCount?.[1]
          ? Number(simpleCount[1].replace(/,/g, ''))
          : 0;
        const amount = row.amount > 0 ? row.amount : (acquisition?.count || parsedSimpleCount || 1);
        if (content === row.content && amount === row.amount) continue;
        update.run(content, amount, row.id);
        changed++;
      }
    });
    transaction();
    if (changed > 0) log(`[DiaryDB] Normalized ${changed} loot activity records.`);
  } catch (error) {
    log(`[DiaryDB] Loot activity normalization failed: ${error}`);
  }
}

/** 기존 문자열 데이터를 amount 컬럼으로 마이그레이션 */
function migrateExistingData(): void {
  if (!db) return;
  log('[DiaryDB] Migrating existing activity data to amount column...');
  
  const rows = db.prepare("SELECT id, type, content FROM activity_logs WHERE amount = 0").all() as any[];
  const updateStmt = db.prepare("UPDATE activity_logs SET amount = ? WHERE id = ?");

  const transaction = db.transaction((rows) => {
    for (const row of rows) {
      let amount = 0;
      if (row.type === 'calc') {
        const match = row.content.match(/\(([^)]+)\)/);
        if (match) amount = parseMigrationNumber(match[1]);
      } else if (row.type === 'loot') {
        const match = row.content.match(/(\d+)개$/);
        amount = match ? parseInt(match[1], 10) : 1;
      }
      if (amount > 0) {
        updateStmt.run(amount, row.id);
      }
    }
  });

  transaction(rows);
  log(`[DiaryDB] Migration completed for ${rows.length} rows.`);
}

/** 마이그레이션용 숫자 파싱 (chatParser의 로직과 유사) */
function parseMigrationNumber(s: string): number {
  let val = 0;
  const joMatch = s.match(/(\d+)조/);
  const eokMatch = s.match(/(\d+)억/);
  const manMatch = s.match(/(\d+)만/);
  const rawMatch = s.match(/([\d,]+)/);

  if (joMatch) val += parseInt(joMatch[1], 10) * 1000000000000;
  if (eokMatch) val += parseInt(eokMatch[1], 10) * 100000000;
  if (manMatch) val += parseInt(manMatch[1], 10) * 10000;
  if (!eokMatch && !manMatch && rawMatch) {
    val = parseInt(rawMatch[1].replace(/,/g, ''), 10);
  }
  return val;
}

/** 데이터베이스 연결을 명시적으로 닫습니다 (백업 복구용). */
export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
    log('[DiaryDB] Database connection closed.');
  }
}

/** 특정 날짜의 일지가 없으면 생성합니다. */
function ensureDiaryExists(date: string): void {
  if (!db) initDb();
  if (!db) return;
  const stmt = db.prepare('INSERT OR IGNORE INTO diaries (date) VALUES (?)');
  stmt.run(date);
}

/** 날짜별 일지 데이터를 모두 가져옵니다. */
export function getDiaryByDate(date: string): DiaryData {
  if (!db) initDb();
  if (!db) return { diary: null, homeworkLogs: [], activityLogs: [] };

  ensureDiaryExists(date);
  const diary = db.prepare('SELECT * FROM diaries WHERE date = ?').get(date) as DiaryEntry;
  const homeworkLogs = db.prepare('SELECT * FROM homework_logs WHERE date = ? ORDER BY completed_at ASC').all(date) as HomeworkLog[];
  const activityLogs = db.prepare('SELECT * FROM activity_logs WHERE date = ? ORDER BY time ASC').all(date) as ActivityLog[];

  return { diary, homeworkLogs, activityLogs };
}

/** 특정 월의 달력 렌더링을 위해 요약 데이터 목록을 가져옵니다. (주변 날짜 포함) */
export function getDiariesByMonth(yearMonth: string): DiaryEntry[] {
  if (!db) initDb();
  if (!db) return [];

  // 현재 월의 시작일과 다음 달의 시작일 기준 범위를 넓게 가져옴 (주간 합계 계산용)
  const stmt = db.prepare(`
    SELECT * FROM diaries 
    WHERE date >= date(?, '-7 days') 
      AND date <= date(?, '+1 month', '+7 days') 
    ORDER BY date ASC
  `);
  return stmt.all(`${yearMonth}-01`, `${yearMonth}-01`) as DiaryEntry[];
}

/** 점수를 업데이트하고 몬스터 단계를 결정합니다. (자동 호출됨) */
function addScore(date: string, points: number): void {
  if (!db) return;
  const stmt = db.prepare('UPDATE diaries SET total_score = total_score + ? WHERE date = ?');
  stmt.run(points, date);
}

function subtractScore(date: string, points: number): void {
  if (!db) return;
  const stmt = db.prepare('UPDATE diaries SET total_score = MAX(0, total_score - ?) WHERE date = ?');
  stmt.run(points, date);
}

/** 특정 활동이 이미 기록되어 있는지 확인합니다. */
export function isActivityLogged(date: string, content: string): boolean {
  if (!db) initDb();
  if (!db) return false;
  const existing = db.prepare('SELECT id FROM activity_logs WHERE date = ? AND content = ?').get(date, content);
  return !!existing;
}

/** 타임라인에 활동 기록을 추가합니다. (보스 처치, 계산기 등) */
export function addActivityLog(date: string, time: string, type: 'boss' | 'calc' | 'memo' | 'loot' | 'homework', content: string, amount: number = 0): boolean {
  if (!db) initDb();
  if (!db) return false;

  let result = false;
  const transaction = db.transaction(() => {
    ensureDiaryExists(date);



    // 보스 처치 기록인 경우 중복 체크 (동일 날짜, 동일 내용)
    if (type === 'boss') {
      const existing = db!.prepare('SELECT id FROM activity_logs WHERE date = ? AND content = ?').get(date, content);
      if (existing) {
        log(`[DIARY_DB] 이미 존재하는 보스 기록입니다. 스킵: ${content}`);
        result = false;
        return;
      }
    }

    const stmt = db!.prepare('INSERT INTO activity_logs (date, type, content, time, amount) VALUES (?, ?, ?, ?, ?)');
    stmt.run(date, type, content, time, amount);

    // 포인트 부여
    if (type === 'boss') addScore(date, POINTS.BOSS_KILL);
    if (type === 'calc') addScore(date, POINTS.CALC_RECORD);
    result = true;
  });
  transaction();
  if (result) notifyUpdate();
  return result;
}

/** 활동 기록을 삭제합니다 (토글 해제용). */
export function removeActivityLog(date: string, type: string, content: string): void {
  if (!db) initDb();
  if (!db) return;

  let changed = false;
  const transaction = db.transaction(() => {
    const stmt = db!.prepare('DELETE FROM activity_logs WHERE date = ? AND type = ? AND content = ?');
    const info = stmt.run(date, type, content);

    // 삭제된 행이 있을 때만 포인트 차감
    if (info.changes > 0) {
      if (type === 'boss') subtractScore(date, POINTS.BOSS_KILL);
      if (type === 'calc') subtractScore(date, POINTS.CALC_RECORD);
      changed = true;
    }
  });
  transaction();
  if (changed) notifyUpdate();
}

/** 숙제 완료 기록을 추가합니다. */
export function addHomeworkLog(date: string, contentId: string, contentName: string, category: string, type: 'daily' | 'weekly', completedAt: number): void {
  if (!db) initDb();
  if (!db) return;

  let added = false;
  const transaction = db.transaction(() => {
    ensureDiaryExists(date);

    // 이미 해당 숙제가 오늘/이번주 기록되어 있는지 확인
    const existing = db!.prepare('SELECT id FROM homework_logs WHERE date = ? AND content_id = ?').get(date, contentId);
    if (existing) return;

    const stmt = db!.prepare('INSERT INTO homework_logs (date, content_id, content_name, category, type, completed_at) VALUES (?, ?, ?, ?, ?, ?)');
    stmt.run(date, contentId, contentName, category, type, completedAt);

    // 포인트 부여
    if (type === 'daily') addScore(date, POINTS.DAILY_HOMEWORK);
    if (type === 'weekly') addScore(date, POINTS.WEEKLY_HOMEWORK);
    added = true;
  });
  transaction();
  if (added) notifyUpdate();
}

/** 숙제 체크 해제 시 기록을 삭제합니다. */
export function removeHomeworkLog(date: string, contentId: string): void {
  if (!db) initDb();
  if (!db) return;

  let removed = false;
  const transaction = db.transaction(() => {
    const existing = db!.prepare('SELECT type FROM homework_logs WHERE date = ? AND content_id = ?').get(date, contentId) as { type: string } | undefined;
    if (!existing) return;

    const stmt = db!.prepare('DELETE FROM homework_logs WHERE date = ? AND content_id = ?');
    stmt.run(date, contentId);

    // 포인트 차감
    if (existing.type === 'daily') subtractScore(date, POINTS.DAILY_HOMEWORK);
    if (existing.type === 'weekly') subtractScore(date, POINTS.WEEKLY_HOMEWORK);
    removed = true;
  });
  transaction();
  if (removed) notifyUpdate();
}

/** 그 날의 전체 숙제 통계(완료/전체)를 갱신합니다. */
export function updateHomeworkStats(date: string, dailyDone: number, dailyTotal: number, weeklyDone: number, weeklyTotal: number): void {
  if (!db) initDb();
  if (!db) return;

  ensureDiaryExists(date);
  const stmt = db.prepare(`
    UPDATE diaries 
    SET daily_done = ?, daily_total = ?, weekly_done = ?, weekly_total = ? 
    WHERE date = ?
  `);
  stmt.run(dailyDone, dailyTotal, weeklyDone, weeklyTotal, date);
  notifyUpdate();
}

/** 몬스터 스티커 설정을 업데이트합니다. */
export function updateDiaryMonster(date: string, monsterId: string): void {
  if (!db) initDb();
  if (!db) return;

  ensureDiaryExists(date);
  const stmt = db.prepare('UPDATE diaries SET monster_id = ? WHERE date = ?');
  stmt.run(monsterId, date);
  notifyUpdate();
}

/** 특정 월의 요약 정보 (득템 수, 누적 시드, 상세 목록)를 가져옵니다. */
export function getMonthlySummary(yearMonth: string): { totalLoots: number, totalSeed: number, lootList: any[], seedList: any[] } {
  if (!db) initDb();
  if (!db) return { totalLoots: 0, totalSeed: 0, lootList: [], seedList: [] };

  const logs = db.prepare("SELECT date, type, content, amount FROM activity_logs WHERE date LIKE ? AND type IN ('loot', 'calc') ORDER BY date DESC, time DESC").all(`${yearMonth}-%`) as { date: string, type: string, content: string, amount: number }[];

  let totalLoots = 0;
  let totalSeed = 0;
  const lootList: { date: string, content: string, amount: number }[] = [];
  const seedList: { date: string, content: string }[] = [];

  logs.forEach(log => {
    if (log.type === 'loot') {
      lootList.push({ date: log.date, content: log.content, amount: log.amount || 1 });
      if (!log.content.includes('경험의 정수')) {
        totalLoots += log.amount || 1;
      }
    } else if (log.type === 'calc') {
      seedList.push({ date: log.date, content: log.content });
      totalSeed += log.amount || 0;
    }
  });

  return { totalLoots, totalSeed, lootList, seedList };
}

/** 월간 통계 데이터를 추출합니다 (인포그래픽용). */
export function getMonthlyStatistics(yearMonth: string): any {
  if (!db) initDb();
  if (!db) return null;

  const year = parseInt(yearMonth.split('-')[0], 10);
  const month = parseInt(yearMonth.split('-')[1], 10);
  const totalDays = new Date(year, month, 0).getDate();

  // 1. 기본 로그 가져오기
  const logs = db.prepare("SELECT date, time, type, content, amount FROM activity_logs WHERE date LIKE ?").all(`${yearMonth}-%`) as { date: string, time: string, type: string, content: string, amount: number }[];

  // 2. 출석일수 (활동 로그가 있는 고유 날짜 수)
  const attendanceDays = new Set(logs.map(l => l.date)).size;

  // 3. 보람찬 활동들 (보스, 득템, 수익)
  let totalBosses = 0;
  let totalLoots = 0;
  let totalEssences = 0;
  let totalSeed = 0;
  let totalElso = 0;
  const bossCounts: Record<string, number> = {};
  const weeklyActivity = [0, 0, 0, 0, 0, 0, 0]; // 월~일 (0~6)
  const hourlyActivity = [0, 0, 0, 0]; // 아침/오전(06-12), 오후(12-18), 저녁/밤(18-24), 새벽/심야(00-06)
  const heatmap: Record<string, number> = {};
  const weeklySeedList = [0, 0, 0, 0, 0, 0]; // 최대 6주
  const firstDay = (new Date(year, month - 1, 1).getDay() + 6) % 7; // 1일의 요일 (0: 월요일)

  logs.forEach(log => {
    // 요일별 활동량 계산
    const day = new Date(log.date).getDay();
    const dayIdx = day === 0 ? 6 : day - 1; // 월요일(0) ~ 일요일(6)로 변환
    weeklyActivity[dayIdx]++;

    // 시간대별 활동량 계산
    if (log.time) {
      const hour = parseInt(log.time.split(':')[0], 10);
      if (!isNaN(hour)) {
        if (hour >= 6 && hour < 12) {
          hourlyActivity[0]++;
        } else if (hour >= 12 && hour < 18) {
          hourlyActivity[1]++;
        } else if (hour >= 18 && hour < 24) {
          hourlyActivity[2]++;
        } else {
          hourlyActivity[3]++;
        }
      }
    }

    // 히트맵용 일별 활동량
    heatmap[log.date] = (heatmap[log.date] || 0) + 1;

    if (log.type === 'boss') {
      totalBosses++;
      // 보스 이름 추출 (예: "[보스 처치] 어비스" -> "어비스")
      const bossName = log.content.replace('[보스 처치] ', '').trim();
      bossCounts[bossName] = (bossCounts[bossName] || 0) + 1;
    } else if (log.type === 'loot') {
      if (log.content.includes('경험의 정수')) {
        totalEssences += log.amount || 1;
      } else {
        totalLoots += log.amount || 1;
      }
    } else if (log.type === 'calc') {
      totalSeed += log.amount || 0;
      const dateNum = parseInt(log.date.split('-')[2], 10);
      const weekIdx = Math.floor((dateNum + firstDay - 1) / 7);
      if (weekIdx >= 0 && weekIdx < 6) {
        weeklySeedList[weekIdx] += log.amount || 0;
      }
    } else if (log.type === 'elso') {
      totalElso += log.amount || 0;
    }
  });

  // 4. 최애 보스 Top 3
  const topBosses = Object.entries(bossCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => ({ name, count }));

  // 5. 히트맵 배열 변환
  const heatmapList = Object.entries(heatmap).map(([date, count]) => ({ date, count }));

  // 6. 등급 산출 로직 (출석일수 기준)
  let grade: 'S' | 'A' | 'B' | 'C' | 'D' = 'D';
  if (attendanceDays >= 25) grade = 'S';
  else if (attendanceDays >= 20) grade = 'A';
  else if (attendanceDays >= 12) grade = 'B';
  else if (attendanceDays >= 5) grade = 'C';

  return {
    attendanceDays,
    totalDays,
    totalBosses,
    totalLoots,
    totalEssences,
    totalSeed,
    totalElso,
    topBosses,
    weeklyActivity,
    weeklySeedList,
    heatmap: heatmapList,
    grade,
    hourlyActivity
  };
}

/**
 * 특정 월의 일별 수익 데이터를 가져옵니다 (차트용).
 */
export function getMonthlyRevenueData(yearMonth: string): { date: string, amount: number }[] {
  if (!db) initDb();
  if (!db) return [];

  // 1. DB에서 해당 월의 일별 합계 가져오기
  const rows = db.prepare(`
    SELECT date, SUM(amount) as daily_sum 
    FROM activity_logs 
    WHERE date LIKE ? AND type = 'calc'
    GROUP BY date
    ORDER BY date ASC
  `).all(`${yearMonth}-%`) as { date: string, daily_sum: number }[];

  const dailyMap = new Map(rows.map(r => [r.date, r.daily_sum]));

  // 2. 해당 월의 모든 날짜를 생성 (데이터가 없는 날은 0으로 채움)
  const [year, month] = yearMonth.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  const result = [];

  for (let d = 1; d <= lastDay; d++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    result.push({
      date: dateStr,
      amount: dailyMap.get(dateStr) || 0
    });
  }

  return result;
}

/** 
 * 외치기 기록을 추가합니다. 
 * 추가 시 24시간이 지난 기록은 자동으로 삭제하여 데이터베이스 크기를 유지합니다.
 */
export function addShoutLog(sender: string, message: string): void {
  if (!db) initDb();
  if (!db) return;

  const now = Math.floor(Date.now() / 1000); // Unix Timestamp (seconds)
  const oneDayAgo = now - (24 * 60 * 60);

  const transaction = db.transaction(() => {
    // 1. 오래된 기록 삭제 (24시간 경과)
    db!.prepare('DELETE FROM shout_history WHERE timestamp < ?').run(oneDayAgo);

    // 2. 새 기록 추가
    const stmt = db!.prepare('INSERT INTO shout_history (timestamp, sender, message) VALUES (?, ?, ?)');
    stmt.run(now, sender, message);
  });
  transaction();
}

/** 
 * 최근 N시간 동안의 외치기 기록을 가져옵니다. (검색어 지원)
 */
export function getShoutHistory(hours: number = 24, searchQuery: string = ''): any[] {
  if (!db) initDb();
  if (!db) return [];

  const since = Math.floor(Date.now() / 1000) - (hours * 60 * 60);

  if (searchQuery.trim()) {
    const stmt = db.prepare(`
      SELECT * FROM shout_history 
      WHERE timestamp > ? 
      AND (message LIKE ? OR sender LIKE ?)
      ORDER BY timestamp DESC
    `);
    const s = `%${searchQuery.trim()}%`;
    return stmt.all(since, s, s);
  } else {
    const stmt = db.prepare('SELECT * FROM shout_history WHERE timestamp > ? ORDER BY timestamp DESC');
    return stmt.all(since);
  }
}

/**
 * 지정 단어 알림 이력과 당시 5분간의 대화 맥락을 하나의 트랜잭션으로 저장합니다.
 * 또한 24시간이 지난 오래된 알림 이력은 자동으로 삭제합니다.
 */
export function addWordAlarmHistory(
  keyword: string, 
  sender: string, 
  message: string, 
  contextList: Array<{ timestamp: number; sender: string; message: string; color: string }>
): number {
  if (!db) initDb();
  if (!db) return -1;

  const now = Math.floor(Date.now() / 1000);
  const oneDayAgo = now - (24 * 60 * 60);
  let alarmId = -1;

  const transaction = db.transaction(() => {
    // 1. 24시간 지난 오래된 알림 삭제 (ON DELETE CASCADE에 의해 대화 맥락도 자동 삭제됨)
    db!.prepare('DELETE FROM word_alarm_history WHERE alarm_timestamp < ?').run(oneDayAgo);

    // 2. 새 알림 이력 추가
    const insertHistoryStmt = db!.prepare(
      'INSERT INTO word_alarm_history (alarm_timestamp, keyword, sender, message) VALUES (?, ?, ?, ?)'
    );
    const result = insertHistoryStmt.run(now, keyword, sender, message);
    alarmId = Number(result.lastInsertRowid);

    // 3. 연관된 5분 대화 맥락 추가
    const insertContextStmt = db!.prepare(
      'INSERT INTO word_alarm_chat_context (alarm_id, timestamp, sender, message, color) VALUES (?, ?, ?, ?, ?)'
    );
    for (const ctx of contextList) {
      const ctxTimestamp = Math.floor(ctx.timestamp / 1000);
      insertContextStmt.run(alarmId, ctxTimestamp, ctx.sender, ctx.message, ctx.color);
    }
  });

  transaction();
  notifyUpdate();
  return alarmId;
}

/**
 * 감지 후 5분 동안 발생하는 개별 대화 한 줄을 특정 알림 ID에 매핑하여 추가합니다.
 */
export function addWordAlarmContextLine(
  alarmId: number,
  timestamp: number,
  sender: string,
  message: string,
  color: string
): void {
  if (!db) initDb();
  if (!db) return;

  try {
    // alarmId가 실제로 존재하지 않으면 insert를 스킵하여 FOREIGN KEY constraint crash 방지
    const exists = db.prepare('SELECT id FROM word_alarm_history WHERE id = ?').get(alarmId);
    if (!exists) {
      log(`[DiaryDB] word_alarm_history에서 alarmId ${alarmId}를 찾을 수 없습니다. context line 추가를 생략합니다.`);
      return;
    }

    const stmt = db.prepare(
      'INSERT INTO word_alarm_chat_context (alarm_id, timestamp, sender, message, color) VALUES (?, ?, ?, ?, ?)'
    );
    stmt.run(alarmId, Math.floor(timestamp / 1000), sender, message, color);
    notifyUpdate();
  } catch (error) {
    log(`[DiaryDB] addWordAlarmContextLine 실패 (alarmId: ${alarmId}): ${error}`);
  }
}

/**
 * 최근 N시간 동안 발생한 지정 단어 알림 이력을 가져옵니다.
 */
export function getWordAlarmHistory(hours: number = 24): any[] {
  if (!db) initDb();
  if (!db) return [];

  const since = Math.floor(Date.now() / 1000) - (hours * 60 * 60);
  const stmt = db.prepare('SELECT * FROM word_alarm_history WHERE alarm_timestamp > ? ORDER BY alarm_timestamp DESC');
  return stmt.all(since);
}

/**
 * 특정 알림에 연동된 5분 대화 맥락을 가져옵니다.
 */
export function getWordAlarmContext(alarmId: number): any[] {
  if (!db) initDb();
  if (!db) return [];

  const stmt = db.prepare('SELECT * FROM word_alarm_chat_context WHERE alarm_id = ? ORDER BY timestamp ASC');
  return stmt.all(alarmId);
}

/**
 * 특정 지정 단어 알림 히스토리 아이템을 개별 삭제합니다. (Cascades to context)
 */
export function deleteWordAlarmHistoryItem(id: number): void {
  if (!db) initDb();
  if (!db) return;

  db.prepare('DELETE FROM word_alarm_history WHERE id = ?').run(id);
  notifyUpdate();
}

/**
 * 모든 지정 단어 알림 히스토리와 관련된 맥락 데이터를 전체 삭제합니다.
 */
export function clearWordAlarmHistory(): void {
  if (!db) initDb();
  if (!db) return;

  db.prepare('DELETE FROM word_alarm_history').run();
  notifyUpdate();
}

export function getHuntingGrounds(): any[] {
  if (!db) initDb();
  if (!db) return [];
  try {
    return db.prepare('SELECT * FROM hunting_grounds').all();
  } catch (e) {
    log(`[DiaryDB] getHuntingGrounds failed: ${e}`);
    return [];
  }
}

export function getHuntingPath(groundId: string): Array<[number, number, string?]> {
  if (!db) initDb();
  if (!db) return [];
  try {
    const rows = db.prepare('SELECT x, y, color FROM hunting_paths WHERE hunting_ground_id = ? ORDER BY seq ASC').all(groundId) as any[];
    return rows.map(r => [r.x, r.y, r.color || undefined]);
  } catch (e) {
    log(`[DiaryDB] getHuntingPath failed (groundId: ${groundId}): ${e}`);
    return [];
  }
}

export function saveHuntingPath(groundId: string, points: Array<[number, number, string?]>): void {
  if (!db) initDb();
  if (!db) return;
  try {
    const transaction = db.transaction(() => {
      db!.prepare('DELETE FROM hunting_paths WHERE hunting_ground_id = ?').run(groundId);
      const stmt = db!.prepare('INSERT INTO hunting_paths (hunting_ground_id, seq, x, y, color) VALUES (?, ?, ?, ?, ?)');
      points.forEach((p, idx) => {
        stmt.run(groundId, idx, p[0], p[1], p[2] || null);
      });
    });
    transaction();
  } catch (e) {
    log(`[DiaryDB] saveHuntingPath failed (groundId: ${groundId}): ${e}`);
  }
}

export function cleanOldDiaryData(keepDays: number): void {
  if (!db) initDb();
  if (!db) return;

  if (keepDays <= 0) return;

  try {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - keepDays);
    const cutoffStr = cutoff.toISOString().split('T')[0];

    const transaction = db.transaction(() => {
      const delHw = db!.prepare('DELETE FROM homework_logs WHERE date < ?');
      const delAct = db!.prepare('DELETE FROM activity_logs WHERE date < ?');
      const delDiary = db!.prepare('DELETE FROM diaries WHERE date < ?');

      const infoHw = delHw.run(cutoffStr);
      const infoAct = delAct.run(cutoffStr);
      const infoDiary = delDiary.run(cutoffStr);

      log(`[DiaryDB] Cleanup completed. Removed: ${infoDiary.changes} diaries, ${infoHw.changes} homework logs, ${infoAct.changes} activity logs (Older than ${cutoffStr})`);
    });

    transaction();
    notifyUpdate();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log(`[DiaryDB] Failed to clean old data: ${errMsg}`);
  }
}

export function addElsoPoints(date: string, time: string, points: number): void {
  if (!db) initDb();
  if (!db) return;

  if (points <= 0) return;

  try {
    const transaction = db.transaction(() => {
      ensureDiaryExists(date);

      const existing = db!.prepare("SELECT id, amount FROM activity_logs WHERE date = ? AND type = 'elso'").get(date) as { id: number, amount: number } | undefined;

      if (existing) {
        const newAmount = existing.amount + points;
        db!.prepare("UPDATE activity_logs SET amount = ? WHERE id = ?").run(newAmount, existing.id);
        log(`[DiaryDB] Elso points updated for date ${date}: ${existing.amount} + ${points} = ${newAmount}`);
      } else {
        db!.prepare("INSERT INTO activity_logs (date, type, content, time, amount) VALUES (?, 'elso', '엘소 포인트 획득', ?, ?)")
           .run(date, time, points);
        log(`[DiaryDB] Elso points created for date ${date}: ${points}`);
      }
    });

    transaction();
    notifyUpdate();
  } catch (error) {
    log(`[DiaryDB] addElsoPoints failed (date: ${date}, points: ${points}): ${error}`);
  }
}

/**
 * 알람 로그 추가
 */
export function addAlarmLog(
  type: 'boss' | 'custom' | 'word' | 'wave' | 'buff' | 'etc',
  title: string,
  message: string
): void {
  if (!db) initDb();
  if (!db) return;
  try {
    const timestamp = Date.now();
    db.prepare('INSERT INTO alarm_logs (timestamp, type, title, message) VALUES (?, ?, ?, ?)').run(
      timestamp,
      type,
      title,
      message
    );
    log(`[DiaryDB] 알람 로그 추가: [${type}] ${title} - ${message}`);

    // 용량 관리를 위해 24시간 이전의 로그 자동 삭제 (24시간 = 24 * 60 * 60 * 1000 ms)
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    db.prepare('DELETE FROM alarm_logs WHERE timestamp < ?').run(oneDayAgo);

    notifyAlarmLogUpdate();
  } catch (e) {
    log(`[DiaryDB] addAlarmLog 실패: ${e}`);
  }
}

/**
 * 알람 로그 조회
 */
export function getAlarmLogs(limit: number = 100): AlarmLog[] {
  if (!db) initDb();
  if (!db) return [];
  try {
    return db.prepare('SELECT * FROM alarm_logs ORDER BY timestamp DESC LIMIT ?').all(limit) as AlarmLog[];
  } catch (e) {
    log(`[DiaryDB] getAlarmLogs 실패: ${e}`);
    return [];
  }
}

/**
 * 알람 로그 전체 삭제
 */
export function clearAlarmLogs(): void {
  if (!db) initDb();
  if (!db) return;
  try {
    db.prepare('DELETE FROM alarm_logs').run();
    log('[DiaryDB] 모든 알람 로그 삭제 완료');
    notifyAlarmLogUpdate();
  } catch (e) {
    log(`[DiaryDB] clearAlarmLogs 실패: ${e}`);
  }
}

/**
 * 알람 로그 업데이트 알림
 */
function notifyAlarmLogUpdate(): void {
  broadcastToAllWindows('alarm-logs-updated');
}

/**
 * 시간 측정 기록 추가
 */
export function addTimerRecord(record: Omit<TimerRecord, 'id'>): void {
  if (!db) initDb();
  if (!db) return;
  try {
    db.prepare(`
      INSERT INTO timer_records (date, duration, title, series, core_master, coefficient, char_main, char_sub, base_main, enchant_main, base_sub, enchant_sub, accuracy, raw_profile_data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.date,
      record.duration,
      record.title,
      record.series,
      record.core_master,
      record.coefficient,
      record.char_main,
      record.char_sub,
      record.base_main,
      record.enchant_main,
      record.base_sub,
      record.enchant_sub,
      record.accuracy,
      record.raw_profile_data
    );
    log(`[DiaryDB] Timer record added: ${record.date} - ${record.duration}ms`);
    notifyTimerUpdate();
  } catch (e) {
    log(`[DiaryDB] addTimerRecord failed: ${e}`);
  }
}

/**
 * 시간 측정 기록 목록 조회
 */
export function getTimerRecords(): TimerRecord[] {
  if (!db) initDb();
  if (!db) return [];
  try {
    return db.prepare('SELECT * FROM timer_records ORDER BY date DESC').all() as TimerRecord[];
  } catch (e) {
    log(`[DiaryDB] getTimerRecords failed: ${e}`);
    return [];
  }
}

/**
 * 시간 측정 기록 제목 수정
 */
export function updateTimerRecordTitle(id: number, title: string): void {
  if (!db) initDb();
  if (!db) return;
  try {
    db.prepare('UPDATE timer_records SET title = ? WHERE id = ?').run(title, id);
    log(`[DiaryDB] Timer record title updated (id: ${id}) -> ${title}`);
    notifyTimerUpdate();
  } catch (e) {
    log(`[DiaryDB] updateTimerRecordTitle failed: ${e}`);
  }
}

/**
 * 시간 측정 기록 계열, 코어 마스터, 계산된 계수 수정
 */
export function updateTimerRecordSeriesAndCore(
  id: number,
  series: string,
  core_master: string,
  coefficient: number,
  char_main: number,
  char_sub: number,
  base_main: number,
  enchant_main: number,
  base_sub: number,
  enchant_sub: number,
  accuracy: number
): void {
  if (!db) initDb();
  if (!db) return;
  try {
    db.prepare(`
      UPDATE timer_records 
      SET series = ?, core_master = ?, coefficient = ?, 
          char_main = ?, char_sub = ?, base_main = ?, enchant_main = ?, 
          base_sub = ?, enchant_sub = ?, accuracy = ? 
      WHERE id = ?
    `).run(
      series,
      core_master,
      coefficient,
      char_main,
      char_sub,
      base_main,
      enchant_main,
      base_sub,
      enchant_sub,
      accuracy,
      id
    );
    log(`[DiaryDB] Timer record updated (id: ${id}) -> series: ${series}, core: ${core_master}, coeff: ${coefficient}`);
    notifyTimerUpdate();
  } catch (e) {
    log(`[DiaryDB] updateTimerRecordSeriesAndCore failed: ${e}`);
  }
}

/**
 * 시간 측정 기록 삭제
 */
export function deleteTimerRecord(id: number): void {
  if (!db) initDb();
  if (!db) return;
  try {
    db.prepare('DELETE FROM timer_records WHERE id = ?').run(id);
    log(`[DiaryDB] Timer record deleted (id: ${id})`);
    notifyTimerUpdate();
  } catch (e) {
    log(`[DiaryDB] deleteTimerRecord failed: ${e}`);
  }
}

/**
 * 시간 측정 기록 업데이트 알림
 */
function notifyTimerUpdate(): void {
  broadcastToAllWindows('timer-updated');
}





