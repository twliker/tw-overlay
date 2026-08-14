export type ItemAcquisitionSource = 'direct' | 'pet' | 'other';

export interface ItemAcquisition {
  itemName: string;
  count: number;
  source: ItemAcquisitionSource;
  isOwn: boolean;
}

export interface ItemAcquisitionContext {
  isSelfChat?: boolean;
}

/** 모험일지에는 획득 문구나 수량을 섞지 않고 정규화된 아이템명만 저장합니다. */
export function formatLootDiaryContent(itemName: string): string {
  const normalizedName = itemName
    .normalize('NFC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/gu, '')
    .replace(/[\s\u00A0]+/gu, ' ')
    .trim();
  return `[득템] ${normalizedName}`;
}

const ACQUISITION_VERB = '(?:획득\\s*(?:하였|했)습니다|습득\\s*(?:하였|했)습니다|입수\\s*(?:하였|했)습니다)';
const PET_PICKUP_RE = new RegExp(`^펫이\\s*\\[(.+?)\\](?:을\\(를\\)|을|를)?\\s*주웠습니다\\.?$`);
const BRACKET_ITEM_RE = new RegExp(
  `\\[([^\\]]+)\\]\\s*(?:을\\(를\\)|을|를)?\\s*(?:아이템을\\s*)?(?:\\[?([\\d,]+)\\]?개(?:를|을)?\\s*)?${ACQUISITION_VERB}`,
);
const PLAIN_ITEM_RE = new RegExp(
  `^(누군가\\s+)?(.{1,60}?)\\s+([\\d,]+)개(?:를|을)?\\s+${ACQUISITION_VERB}`,
);
const SELF_CHAT_ITEM_RE = new RegExp(`^[^:]{1,40}:\\s*(.{1,60}?)(?:을\\(를\\)|을|를)\\s+${ACQUISITION_VERB}`);
const OTHER_BROADCAST_RE = new RegExp(`^누군가\\s+.+?에게서\\s+(.{1,60}?)(?:을\\(를\\)|을|를)\\s+대량으로\\s+${ACQUISITION_VERB}`);
const OTHER_ROUTE_COUNT_RE = new RegExp(`^누군가\\s+.+?\\s+통해\\s+(.{1,60}?)\\s+([\\d,]+)개(?:를|을)?\\s+${ACQUISITION_VERB}`);
const OTHER_PLAIN_RE = new RegExp(`^누군가\\s+(.{1,60}?)(?:을\\(를\\)|을|를)\\s+${ACQUISITION_VERB}`);
const NESTED_BRACKET_ITEM_RE = new RegExp(`(?:^|등급\\s*보상으로\\s*)(\\[\\[[^\\]]+\\]\\s*[^\\]]+\\])\\s*(?:을\\(를\\)|을|를)?\\s*(?:아이템을\\s*)?(?:\\[?([\\d,]+)\\]?개(?:를|을)?\\s*)?${ACQUISITION_VERB}`);
const EXPLICIT_ITEM_RE = new RegExp(`(?:^|보상으로\\s+)(.{1,80}?)\\s+아이템(?:을\\(를\\)|을|를)\\s+${ACQUISITION_VERB}`);
const ITEM_COUNT_AFTER_PARTICLE_RE = new RegExp(`(?:^|보상으로\\s+)(.{1,60}?)(?:을\\(를\\)|을|를)\\s+([\\d,]+)개\\s+더\\s+${ACQUISITION_VERB}`);
const MIXED_REWARD_RE = new RegExp(`보상으로\\s+(.{1,60}?)\\s+([\\d,]+)개와\\s+.+?Seed를\\s+${ACQUISITION_VERB}`, 'i');
const PASS_RE = new RegExp(`^테일즈\\s*패스\\s*보상을\\s+${ACQUISITION_VERB}\\s*:\\s*(?:\\[테일즈\\s*패스\\]\\s*)?(.+)$`);
const BONUS_ITEM_RE = new RegExp(`^앞서\\s+획득한\\s+(.+?)(?:\\s+아이템)?은\\s+\\[1\\+1\\]\\s+이벤트를\\s+통해\\s+${ACQUISITION_VERB}`);
const ELSO_PICKUP_RE = /^\[([\d,]+)\]\s*ELSO를\s*습득했습니다\.?$/i;
const ELSO_BONUS_RE = /ELSO\s*포인트를\s*추가로\s*획득\s*(?:하였|했)습니다/i;
const ELSO_ITEM_RE = new RegExp(`^\\[엘소\\s*([\\d,]+)포인트\\](?:을\\(를\\)|을|를)\\s*\\[?([\\d,]+)\\]?개\\s*${ACQUISITION_VERB}`);
const ELSO_DAILY_RE = new RegExp(`^일일\\s+보상으로\\s+([\\d,]+)\\s*Elso\\s*포인트(?:을\\(를\\)|을|를)\\s*${ACQUISITION_VERB}`, 'i');

function countValue(rawCount: string | undefined): number {
  if (!rawCount) return 1;
  const parsed = Number(rawCount.replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function itemNameValue(rawName: string): string {
  return rawName
    .replace(/^.+?\s+보상으로\s+/u, '')
    .trim();
}

/** 서로 다른 게임 문구를 장부에서 사용할 수 있는 하나의 아이템 획득 정보로 정규화합니다. */
export function parseItemAcquisition(
  message: string,
  context: ItemAcquisitionContext = {},
): ItemAcquisition | null {
  const normalized = message.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const petMatch = normalized.match(PET_PICKUP_RE);
  if (petMatch) {
    return { itemName: petMatch[1].trim(), count: 1, source: 'pet', isOwn: true };
  }

  const elsoPickupMatch = normalized.match(ELSO_PICKUP_RE);
  if (elsoPickupMatch) {
    return { itemName: 'ELSO', count: countValue(elsoPickupMatch[1]), source: 'direct', isOwn: true };
  }

  const elsoItemMatch = normalized.match(ELSO_ITEM_RE);
  if (elsoItemMatch) {
    return {
      itemName: 'ELSO',
      count: countValue(elsoItemMatch[1]) * countValue(elsoItemMatch[2]),
      source: 'direct',
      isOwn: true,
    };
  }

  const elsoDailyMatch = normalized.match(ELSO_DAILY_RE);
  if (elsoDailyMatch) {
    return { itemName: 'ELSO', count: countValue(elsoDailyMatch[1]), source: 'direct', isOwn: true };
  }

  if (ELSO_BONUS_RE.test(normalized)) {
    const amountMatch = normalized.match(/\[([\d,]+)\]\s*ELSO\s*포인트/i);
    return { itemName: 'ELSO', count: countValue(amountMatch?.[1]), source: 'direct', isOwn: true };
  }

  const passMatch = normalized.match(PASS_RE);
  if (passMatch) {
    return { itemName: passMatch[1].trim(), count: 1, source: 'direct', isOwn: true };
  }

  const bonusMatch = normalized.match(BONUS_ITEM_RE);
  if (bonusMatch) {
    return { itemName: bonusMatch[1].trim(), count: 1, source: 'direct', isOwn: true };
  }

  const nestedBracketMatch = normalized.match(NESTED_BRACKET_ITEM_RE);
  if (nestedBracketMatch) {
    return {
      itemName: nestedBracketMatch[1].slice(1, -1).trim(),
      count: countValue(nestedBracketMatch[2]),
      source: 'direct',
      isOwn: true,
    };
  }

  const routeCountMatch = normalized.match(OTHER_ROUTE_COUNT_RE);
  if (routeCountMatch) {
    return {
      itemName: routeCountMatch[1].trim(),
      count: countValue(routeCountMatch[2]),
      source: 'other',
      isOwn: false,
    };
  }

  const bracketMatch = normalized.match(BRACKET_ITEM_RE);
  if (bracketMatch) {
    const isOwn = !normalized.startsWith('누군가');
    return {
      itemName: bracketMatch[1].trim(),
      count: countValue(bracketMatch[2]),
      source: isOwn ? 'direct' : 'other',
      isOwn,
    };
  }

  const plainMatch = normalized.match(PLAIN_ITEM_RE);
  if (plainMatch) {
    const isOwn = !plainMatch[1];
    return {
      itemName: itemNameValue(plainMatch[2]),
      count: countValue(plainMatch[3]),
      source: isOwn ? 'direct' : 'other',
      isOwn,
    };
  }

  const countAfterParticleMatch = normalized.match(ITEM_COUNT_AFTER_PARTICLE_RE);
  if (countAfterParticleMatch) {
    return {
      itemName: countAfterParticleMatch[1].trim(),
      count: countValue(countAfterParticleMatch[2]),
      source: 'direct',
      isOwn: true,
    };
  }

  const mixedRewardMatch = normalized.match(MIXED_REWARD_RE);
  if (mixedRewardMatch) {
    return {
      itemName: mixedRewardMatch[1].trim(),
      count: countValue(mixedRewardMatch[2]),
      source: 'direct',
      isOwn: true,
    };
  }

  const explicitItemMatch = normalized.match(EXPLICIT_ITEM_RE);
  if (explicitItemMatch) {
    return { itemName: explicitItemMatch[1].trim(), count: 1, source: 'direct', isOwn: true };
  }

  const otherBroadcastMatch = normalized.match(OTHER_BROADCAST_RE);
  if (otherBroadcastMatch) {
    return { itemName: otherBroadcastMatch[1].trim(), count: 1, source: 'other', isOwn: false };
  }

  const otherPlainMatch = normalized.match(OTHER_PLAIN_RE);
  if (otherPlainMatch) {
    return { itemName: otherPlainMatch[1].trim(), count: 1, source: 'other', isOwn: false };
  }

  if (context.isSelfChat) {
    const selfChatMatch = normalized.match(SELF_CHAT_ITEM_RE);
    if (selfChatMatch) {
      return { itemName: selfChatMatch[1].trim(), count: 1, source: 'direct', isOwn: true };
    }
  }
  return null;
}
