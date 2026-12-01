import type {ApplicationData} from './applicationData';
import type {PlayProfileStatus,ProfilePendingBadge,ProfilePendingRecordSummary,ProfilePendingSessionDetails} from '../shared/playProfiles';
import type {ResetRule} from '../shared/types';
import {resolveHomeworkEvent} from '../shared/homeworkEvents';
import {getHomeworkCycleStart} from '../shared/homeworkResetCycle';
import {recordsProfileEventNow,withProfileEventScan} from './profileLogSource';
import {readLegacyPendingHomework} from '../shared/legacyHomework';
import {getGoldPouchSeedAmount,parseElsoMessage} from './itemAcquisition';
import {getEssenceExchangeCount} from '../shared/experienceEssence';

const record=(value:unknown):Record<string,unknown>=>value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
const excerpt=(value:string)=>value.length>180 ? `${value.slice(0,179)}…` : value;
function category(kind:unknown,event:unknown):string {
  if(kind==='legacy-homework')return '이전 버전 숙제';
  if(kind!=='parsed-profile-event' || typeof event!=='string')return '기타 기록';
  const labels:Record<string,string>={ABANDONED_FEE:'어벤던로드 입장료',SEED_GAINED:'SEED 수익',XP_CHANGED:'경험치 변동',
    ITEM_LOOTED:'아이템 획득',MAGIC_STONE_GAIN:'마정석 획득',MAGIC_STONE_LOSS:'마정석 사용',BUFF_USED:'버프 사용',
    ABANDONED_NU_ACQUISITION:'어벤던로드 누 발견',NORMAL_CHAT:'도전과제 시작',SUPPLY_RECAPTURE:'보급품 탈환'};
  if(Object.hasOwn(labels,event))return labels[event];
  if(/_(?:CLEAR|COMPLETE|GAIN)$/.test(event))return '숙제·콘텐츠 기록';
  if(/_ENTRY$/.test(event))return '콘텐츠 입장';
  return '게임 진행 알림';
}
/** 배정하면 일지·숙제에 무엇으로 남는지(chatLogProcessor의 기록 경로와 같은 분류). 엘소·금화 주머니는 획득 줄이지만
 * 일지에서는 엘소·수익으로 따로 집계된다. 다른 사람의 획득·HUD 전용 이벤트·경험치 변동은 기타다. 회귀: check-profiles-ui.ts. */
function badge(kind:unknown,event:unknown,data:Record<string,unknown>):ProfilePendingBadge {
  if(kind==='legacy-homework')return 'homework';
  if(kind!=='parsed-profile-event' || typeof event!=='string')return 'other';
  if(event==='ITEM_LOOTED') {
    const message=typeof data.message==='string' ? data.message : '';
    try {if(parseElsoMessage(message)>0)return 'elso';} catch {/* 엘소 문구가 아니면 아래로 */}
    if(getGoldPouchSeedAmount({itemName:String(data.itemName ?? ''),count:Number(data.count),source:'direct',isOwn:data.isOwn!==false})>0)return 'income';
    return data.isOwn===false ? 'other' : 'loot';
  }
  if(event==='MAGIC_STONE_GAIN')return 'loot';
  if(event==='XP_CHANGED')return getEssenceExchangeCount(Number(data.amount))>0 ? 'loot' : 'other';
  if(event==='SEED_GAINED')return 'income';
  if(event==='ABANDONED_FEE')return 'expense';
  if(/_(?:CLEAR|COMPLETE|ENTRY)$/.test(event) || /_GAIN$/.test(event))return 'homework';
  return 'other';
}
function sample(payload:string,itemNames:ReadonlyMap<string,string>):{text:string;badge:ProfilePendingBadge} {
  let kind:unknown,event:unknown,data:Record<string,unknown>={};
  try {const value=record(JSON.parse(payload));kind=value.kind;event=value.event;data=record(value.data);} catch {/* 아래에서 안내 */}
  return {text:sampleText(payload,itemNames),badge:badge(kind,event,data)};
}
function sampleText(payload:string,itemNames:ReadonlyMap<string,string>):string {
  try {
    const value=record(JSON.parse(payload)),data=record(value.data);
    // 파서가 감지한 원문을 짧게 보여준다. 임의 이벤트를 재생하거나 최종 일지 건수로 해석하지 않는다.
    if(typeof data.message==='string' && data.message.trim())return excerpt(data.message.trim());
    if(value.kind==='legacy-homework') {
      const homework=readLegacyPendingHomework(value.value);
      if(!homework) {
        const count=record(value.value).count;
        return `숙제 정보가 누락된 이전 기록${typeof count==='number' && Number.isFinite(count) ? ` (저장 수량: ${count.toLocaleString('ko-KR')})` : ''}`;
      }
      const name=itemNames.get(homework.id) || '현재 목록에서 찾을 수 없는 숙제';
      return excerpt(`${name} · ${homework.isIncrement ? '누적 보류 수량 +' : '완료 횟수 설정 '}${homework.count.toLocaleString('ko-KR')}회`);
    }
    const label=category(value.kind,value.event);
    if(typeof data.amount==='number' && Number.isFinite(data.amount)) {
      const amount=value.event==='ABANDONED_FEE' ? -Math.abs(data.amount) : data.amount;
      return excerpt(`${label} · ${amount>0 ? '+' : ''}${amount.toLocaleString('ko-KR')}${value.event==='ABANDONED_FEE' || value.event==='SEED_GAINED' ? ' SEED' : ''}`);
    }
    return label;
  } catch {return '내용을 확인할 수 없는 이전 기록';}
}

/** 게임 로그의 날짜·시각(예: 2026-11-30, "12시 28분 55초")을 로컬 시각으로. profileParserEvents.profileEventTimestamp와 같은 형식. */
function loggedAt(data:Record<string,unknown>):number | undefined {
  if(typeof data.date!=='string' || typeof data.timestamp!=='string')return undefined;
  const time=data.timestamp.match(/^(\d{1,2})[:시]\s*(\d{1,2})[:분]\s*(\d{1,2})(?:초)?$/);
  const value=time ? new Date(`${data.date}T${time.slice(1).map(part=>part.padStart(2,'0')).join(':')}`).getTime() : NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** 기능 계약 — 미배정 카드의 "배정하면 기록되는 내용". 세션의 남은 원문 전체를 지금 배정하면 일지·숙제에 남는 기준
 * (recordsProfileEventNow, chatLogProcessor의 기록 경로, shared/homeworkEvents 표)으로 합산한다. 엘소 포인트, 수익(SEED·금화
 * 주머니), 지출(어벤던로드 입장료), 득템(등록 아이템·마정석·경험의 정수), 숙제를 보여 준다.
 * 숙제는 항목·초기화 주기(resetRules, 원문의 게임 로그 시각)별로 원문 순서대로 합친다: 더하기는 더하고, 누적 횟수는 그 값으로
 * 바꾼다(contentsChecker.resolvePendingHomeworkCount와 같은 규칙, 누적끼리는 최댓값). 한 장이 일일 초기화 시각을 넘으면 주기별로
 * 따로 보여 준다(cycleStart). 시각이나 규칙을 모르는 원문은 그 항목의 주기 미상 칸에 합친다.
 * 숙제 이름은 숙제 목록(contentsCheckerItems)에서 찾고 없으면 ID를 쓴다. 실제 반영 결과(이미 지난 숙제 주기 등으로
 * 건너뛰는 기록)와 다를 수 있는 예상치이며 DB를 바꾸지 않는다. 회귀: check-profiles-ui.ts. */
function recordSummary(rows:Iterable<{payload:string}>,itemNames:ReadonlyMap<string,string>,resetRules:ReadonlyMap<string,ResetRule>):ProfilePendingRecordSummary {
  const summary:ProfilePendingRecordSummary={elso:0,income:0,expense:0,loot:[],homework:[]};
  const loot=new Map<string,number>(),homework=new Map<string,{id:string;cycleStart?:number;count:number;isIncrement:boolean}>();
  const addHomework=(id:string,count:number,isIncrement:boolean,at:number | undefined)=>{
    const rule=resetRules.get(id);
    const cycleStart=rule && at!==undefined ? getHomeworkCycleStart(rule,at) : undefined;
    const key=`${id}\n${cycleStart ?? ''}`,current=homework.get(key);
    if(!current)homework.set(key,{id,...(cycleStart!==undefined && {cycleStart}),count,isIncrement});
    else if(isIncrement)current.count+=count;
    else {current.count=current.isIncrement ? count : Math.max(current.count,count);current.isIncrement=false;}
  };
  for(const row of rows) {
    let value:Record<string,unknown>;
    try {value=record(JSON.parse(row.payload));} catch {continue;}
    if(value.kind==='legacy-homework') {
      const item=readLegacyPendingHomework(value.value);
      if(item)addHomework(item.id,item.count,item.isIncrement,item.timestamp);
      continue;
    }
    if(value.kind!=='parsed-profile-event' || typeof value.event!=='string' || !recordsProfileEventNow(value))continue;
    const data=record(value.data),event=value.event,at=loggedAt(data);
    if(at!==undefined) {
      summary.firstLoggedAt=Math.min(summary.firstLoggedAt ?? at,at);summary.lastLoggedAt=Math.max(summary.lastLoggedAt ?? at,at);
    }
    const count=Number(data.count),amount=Number(data.amount);
    if(event==='ITEM_LOOTED') {
      let elso=0;
      try {elso=parseElsoMessage(typeof data.message==='string' ? data.message : '');} catch {/* 엘소 문구가 아니다 */}
      if(elso>0) {summary.elso+=elso;continue;}
      const pouch=getGoldPouchSeedAmount({itemName:String(data.itemName ?? ''),count,source:'direct',isOwn:data.isOwn!==false});
      if(pouch>0) {summary.income+=pouch;continue;}
      if(data.isOwn!==false && typeof data.itemName==='string')loot.set(data.itemName,(loot.get(data.itemName) || 0)+(Number.isFinite(count) && count>0 ? count : 1));
    } else if(event==='MAGIC_STONE_GAIN' && typeof data.grade==='string') {
      loot.set(`${data.grade} 마정석`,(loot.get(`${data.grade} 마정석`) || 0)+(Number.isFinite(count) && count>0 ? count : 1));
    } else if(event==='XP_CHANGED') {
      const essence=getEssenceExchangeCount(amount);
      if(essence>0)loot.set('경험의 정수',(loot.get('경험의 정수') || 0)+essence);
    } else if(event==='SEED_GAINED' && Number.isFinite(amount)) summary.income+=amount;
    else if(event==='ABANDONED_FEE' && Number.isFinite(amount)) summary.expense+=Math.abs(amount);
    else {
      const effect=resolveHomeworkEvent(event,data);
      if(effect && Number.isFinite(effect.count))addHomework(effect.id,effect.count,effect.isIncrement,at);
    }
  }
  summary.loot=[...loot].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name,'ko'));
  summary.homework=[...homework.values()].map(({id,...item})=>({name:itemNames.get(id) || id,...item}))
    .sort((a,b)=>a.name.localeCompare(b.name,'ko') || (a.cycleStart ?? 0)-(b.cycleStart ?? 0));
  return summary;
}

/** 미배정 기록은 감지 이벤트 수/종류와 최근 대표 원문 3개를 보여준다. 한 이벤트의 여러 소비 결과를
 * 별도 건수로 세지 않으며 지난 HUD/알림은 실제 배정에서도 재생하지 않는다. 읽기는 배정/ACK/원본을
 * 변경하지 않는다. 요청한 페이지의 세션만 집계하고 원문은 세션당 최근 3개를 요약한다.
 * 확인 토큰은 배정·무시 확인을 열 때 해당 세션의 최신 요약과 함께 별도 IPC에서 계산한다.
 * 구형 숙제는 합쳐 저장한 묶음 수와 보류 수량을 구분한다. ID/적용 방식이 없는 원본은 완료 횟수로
 * 해석하지 않고 배정 불가로 안내한다. 알 수 없는/손상된 payload도 보존한다. 회귀: check-profiles-ui.ts. */
export function readProfilePendingDetails(store:ApplicationData,sessions:PlayProfileStatus['pendingSessions'],itemNames:ReadonlyMap<string,string>,
  resetRules:ReadonlyMap<string,ResetRule>=new Map()):Record<string,ProfilePendingSessionDetails> {
  const result:Record<string,ProfilePendingSessionDetails>=Object.create(null);
  if(!sessions.length)return result;
  const ids=sessions.map(session=>session.sessionId);
  const placeholders=ids.map(()=>'?').join(',');
  for(const session of sessions)result[session.sessionId]={count:session.count,firstOccurredAt:session.firstOccurredAt,lastOccurredAt:session.lastOccurredAt,categories:[],samples:[]};
  const rows=store.database.prepare(`SELECT session_id,json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.kind') AS kind,
    json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.event') AS event,COUNT(*) AS count
    FROM pending_profile_events WHERE resolved_at IS NULL AND session_id IN (${placeholders}) GROUP BY session_id,kind,event`).all(...ids) as Array<{session_id:string;kind:unknown;event:unknown;count:number}>;
  for(const row of rows) {
    const target=result[row.session_id];if(!target)continue;
    const label=category(row.kind,row.event),existing=target.categories.find(item=>item.label===label);
    if(existing)existing.count+=row.count;else target.categories.push({label,count:row.count,...(row.kind==='legacy-homework' ? {unit:'묶음' as const} : {})});
  }
  const legacy=store.database.prepare(`SELECT session_id,payload FROM pending_profile_events WHERE resolved_at IS NULL
    AND session_id IN (${placeholders}) AND json_valid(payload) AND json_extract(payload,'$.kind')='legacy-homework'`).iterate(...ids) as Iterable<{session_id:string;payload:string}>;
  for(const row of legacy)if(result[row.session_id] && !readLegacyPendingHomework(record(JSON.parse(row.payload)).value)) {
    result[row.session_id].unassignableCount=(result[row.session_id].unassignableCount || 0)+1;
  }
  const orphaned=store.database.prepare(`SELECT e.session_id,COUNT(*) AS count FROM pending_profile_events e
    JOIN play_profiles p ON p.id=e.assigned_profile_id WHERE e.resolved_at IS NULL
    AND e.session_id IN (${placeholders}) AND p.deleted_at IS NOT NULL GROUP BY e.session_id`).all(...ids) as {session_id:string;count:number}[];
  for (const row of orphaned) if (result[row.session_id]) result[row.session_id].orphanedCount=row.count;
  const recent=store.database.prepare('SELECT payload,occurred_at FROM pending_profile_events WHERE resolved_at IS NULL AND session_id=? ORDER BY occurred_at DESC,rowid DESC LIMIT 3');
  const all=store.database.prepare('SELECT payload FROM pending_profile_events WHERE resolved_at IS NULL AND session_id=? ORDER BY rowid');
  for(const [id,target] of Object.entries(result)) {
    // 한 장에 수백 줄이 있을 수 있어 등록 아이템 조회는 요약 한 번에 한 번만 한다(withProfileEventScan).
    target.recordSummary=withProfileEventScan(()=>recordSummary(all.iterate(id) as Iterable<{payload:string}>,itemNames,resetRules));
    target.categories.sort((a,b)=>b.count-a.count || a.label.localeCompare(b.label,'ko'));
    target.samples=(recent.all(id) as Array<{payload:string;occurred_at:number}>).reverse().map(row=>({occurredAt:row.occurred_at,...sample(row.payload,itemNames)}));
  }
  return result;
}
