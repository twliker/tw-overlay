import type {ChatParserEventMap} from './types';

/** 숙제 감지 이벤트 하나가 숙제 목록에 무엇을 반영하는지. count는 increment면 더할 횟수, 아니면 로그에 나온 누적(절대) 횟수다. */
export interface HomeworkEventEffect {id:string;count:number;isIncrement:boolean}

const FIXED_HOMEWORK:Readonly<Record<string,string>>={
  ETERNAL_FLOOR_CLEAR:'weekly-eternal-floor',TESIS_CORE_CLEAR:'weekly-tesis-core',
  PRAVA_DEFENSE_CLEAR:'weekly-prava-defense',ORLY_DEFENSE_CLEAR:'weekly-orly-defense',CATACOMB_CLEAR:'weekly-catacomb-hell',
  VESTIGE_CLEAR:'weekly-vestige',THURSDAY_CLEAN_CLEAR:'weekly-thursday-clean',ETA_DAILY_BOX_GAIN:'daily-eta-quest',
  ETA_WILL_UPGRADE_GAIN:'daily-eta-will-upgrade',CLUB_POINT_500_GAIN:'daily-club-boss',CONFUSED_LAND_CLEAR:'daily-confused-land',
  COLORLESS_LAND_CLEAR:'daily-colorless-land',ARCHITECT_MINE_CLEAR:'daily-architect-mine',GOLGOTHA_DEFENSE_CLEAR:'daily-golgotha-defense',
  FINAL_BATTLE_CLEAR:'weekly-final-battle',JOY_CLEAR:'daily-joy',SORROW_CLEAR:'daily-sorrow',
};
const COUNT_HOMEWORK:Readonly<Record<string,string>>={
  RELIC_SANCTUARY_CLEAR:'weekly-ancient-relic',POWER_ROOT_CLEAR:'weekly-power-root',ABYSS_TREASURE_ENTRY:'weekly-abyss-treasure',
  ECLIPSE_SUPPLIES_CLEAR:'weekly-eclipse-recapture-supplies',ECLIPSE_SPECIAL_FORCE_CLEAR:'weekly-eclipse-special-force-suppression',
  FORTRESS_GHOST_CLEAR:'weekly-fortress-ghost',CONTENT_SHINJO_NEST_CLEAR:'weekly-shinjo-nest',
  ABYSS_BOSS_EX_CLEAR:'weekly-abyss-boss-ex',SIOKAN_BOSS_CLEAR:'weekly-siokan-boss',SIOKAN_ODIN_CLEAR:'weekly-siokan-odin',
  ECLIPSE_BOSS_SUBJUGATION_CLEAR:'weekly-eclipse-boss',MOON_QUEEN_TRAINING_CLEAR:'weekly-moon-queen',APETHIRIA_RAID_CLEAR:'weekly-apethiria-raid',
};
const ECLIPSE_BOSS:Readonly<Record<string,string>>={
  '에토스':'weekly-eclipse-boss-ethos','마티아':'weekly-eclipse-boss-matias','티로로스':'weekly-eclipse-boss-tyrorost',
  '라이코스':'weekly-eclipse-boss-lycos','체리아':'weekly-eclipse-boss-cheria','로카고스':'weekly-eclipse-boss-lokagos',
};
const MERCURIAL_BOSS:Readonly<Record<string,string>>={
  '실반':'weekly-mur-sylvan','샐리온':'weekly-mur-salion','실라이론':'weekly-mur-silyron','샐레아나':'weekly-mur-saleana',
  '루미너스':'weekly-mur-luminous','루미너스 (EX)':'weekly-mur-luminous-ex','루미너스(EX)':'weekly-mur-luminous-ex',
};
const CORE_MASTER:Readonly<Record<string,string>>={
  '심층Ⅰ':'weekly-abyss-core-master-1','심층Ⅱ':'weekly-abyss-core-master-2',
  '심층ⅠⅠ':'weekly-abyss-core-master-2', // 복수 표기 대응 가능성 등
  '심층Ⅲ':'weekly-abyss-core-master-3','실반':'weekly-mur-core-master-sylvan','샐리온':'weekly-mur-core-master-salion',
  '실라이론':'weekly-mur-core-master-silyron','샐레아나':'weekly-mur-core-master-saleana','루미너스':'weekly-mur-core-master-luminous',
  '로카고스':'weekly-eclipse-core-master-lokagos','에토스':'weekly-eclipse-core-master-ethos','체리아':'weekly-eclipse-core-master-cheria',
  '마티아':'weekly-eclipse-core-master-matias','라이코스':'weekly-eclipse-core-master-lycos','티로로스':'weekly-eclipse-core-master-tyrorost',
};
const ABYSS_DUNGEON:Readonly<Record<string,string>>={'심층Ⅰ':'weekly-abyss-dungeon-1','심층Ⅱ':'weekly-abyss-dungeon-2','심층Ⅲ':'weekly-abyss-dungeon-3'};
const ABANDONED_REGION:Readonly<Record<string,string>>={'필멸의 땅':'weekly-abandon-road-mortal','카디프':'weekly-abandon-road-cardiff','오를란느':'weekly-abandon-road-orlanne'};

/** 숙제로 기록하는 파서 이벤트 이름(chatLogProcessor가 이 목록으로 구독한다). */
export const HOMEWORK_EVENTS:readonly (keyof ChatParserEventMap)[]=[
  ...Object.keys(FIXED_HOMEWORK),...Object.keys(COUNT_HOMEWORK),
  'ECLIPSE_BOSS_CLEAR','MERCURIAL_BOSS_CLEAR','CORE_MASTER_CLEAR','DIGSITE_ENTRY','ABYSS_DUNGEON_CLEAR','ABANDONED_ENTRY','PITTA_ENTRY',
] as (keyof ChatParserEventMap)[];

/**
 * 기능 계약 — 숙제 감지 이벤트를 숙제 목록 항목·횟수로 바꾸는 유일한 표.
 * 실제 기록(chatLogProcessor → contentsChecker.queuePendingHomework)과 미배정 카드의 "배정하면 기록되는 내용"
 * 요약(profilePendingPreview)이 함께 쓴다. 완료 로그만 있는 숙제는 1회 더하기, 로그에 횟수가 있는 숙제는 그 누적 횟수,
 * 발굴지는 횟수가 있으면 누적·없으면 1회 더하기, 코어 마스터는 isIncrement를 따른다. 팔색조 언덕은 남은 에너지로
 * 회차(20-에너지+1)를 계산하고 1~5회만 반영한다. 표에 없는 보스·지역·심층 이름이면 undefined(기록하지 않음).
 * 회귀: check-profiles-ui.ts(요약), check-refactor-regressions.ts(숙제 기록).
 */
export function resolveHomeworkEvent(event:string,value:unknown):HomeworkEventEffect | undefined {
  const data=(value && typeof value==='object' ? value : {}) as Record<string,unknown>;
  const count=typeof data.count==='number' ? data.count : undefined;
  if (Object.hasOwn(FIXED_HOMEWORK,event)) return {id:FIXED_HOMEWORK[event],count:1,isIncrement:true};
  if (Object.hasOwn(COUNT_HOMEWORK,event)) return count===undefined ? undefined : {id:COUNT_HOMEWORK[event],count,isIncrement:false};
  const mapped=(table:Readonly<Record<string,string>>,key:unknown)=>typeof key==='string' && Object.hasOwn(table,key) ? table[key] : undefined;
  let id:string | undefined;
  switch (event) {
    case 'ECLIPSE_BOSS_CLEAR':id=mapped(ECLIPSE_BOSS,data.bossName);return id ? {id,count:count as number,isIncrement:false} : undefined;
    case 'MERCURIAL_BOSS_CLEAR':id=mapped(MERCURIAL_BOSS,data.bossName);return id ? {id,count:count as number,isIncrement:false} : undefined;
    case 'CORE_MASTER_CLEAR':id=mapped(CORE_MASTER,data.contentName);return id ? {id,count:count as number,isIncrement:data.isIncrement!==false} : undefined;
    case 'ABYSS_DUNGEON_CLEAR':id=mapped(ABYSS_DUNGEON,data.depth);return id ? {id,count:count as number,isIncrement:false} : undefined;
    case 'ABANDONED_ENTRY':id=mapped(ABANDONED_REGION,data.region);return id ? {id,count:count as number,isIncrement:false} : undefined;
    case 'DIGSITE_ENTRY':return {id:'weekly-digsite',count:count ?? 1,isIncrement:count===undefined};
    case 'PITTA_ENTRY': {
      const energy=typeof data.energy==='number' && !isNaN(data.energy) ? data.energy : 0;
      const computed=(20-energy)+1;
      return computed>=1 && computed<=5 ? {id:'daily-pitta',count:computed,isIncrement:false} : undefined;
    }
  }
  return undefined;
}
