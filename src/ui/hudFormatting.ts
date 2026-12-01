import { getCreatureDef } from '../content/creatures';
import { getPresentDef, resolvePresentTier } from '../content/presents';
import { getStageDef } from '../content/stages';
import type { PresentTier, SkierDef, StageBadge } from '../content/types';
import type { TiltControlStatus } from '../core/input';
import { clamp } from '../core/math';
import type { SimEventMap } from '../sim/contracts';
import type { LeakCheckStatus } from './types';

export interface StageDisplayInfo {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly badgeShape: StageBadge['shape'];
  readonly badgeSymbol: string;
  readonly badgeColor: string;
  readonly multiplier: number;
  readonly multiplierLabel: string;
}

export interface SkierCardDisplayInfo {
  readonly id: string;
  readonly name: string;
  readonly variant: string;
  readonly maxSpeedLabel: string;
  readonly capacityLabel: string;
  readonly perkLabel: string;
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly portraitSvg: string;
}

const SKIER_PORTRAIT_SVGS: Readonly<Record<string, string>> = {
  fox:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7 39C8.5 32 13 29 20 29C27 29 31.5 32 33 39Z" fill="#2b6b84" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M11 28.5C14 31.5 26 31.5 29 28.5L28 33.5C24 35.5 16 35.5 12 33.5Z" fill="#d9a63d" stroke="#1c312b" stroke-width="1.7" stroke-linejoin="round"/>' +
    '<path d="M9.5 18L7.5 6.5L16.5 12.5Z" fill="#cc5c2c" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M8.6 11.4L7.5 6.5L12 9.5Z" fill="#1c312b"/>' +
    '<path d="M30.5 18L32.5 6.5L23.5 12.5Z" fill="#cc5c2c" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M31.4 11.4L32.5 6.5L28 9.5Z" fill="#1c312b"/>' +
    '<path d="M9.5 19C9.5 13.5 14 10.5 20 10.5C26 10.5 30.5 13.5 30.5 19C30.5 24.5 24.5 29.5 20 30C15.5 29.5 9.5 24.5 9.5 19Z" fill="#cc5c2c" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M10.2 21.2C13 21.8 15.5 24.5 20 29.5C24.5 24.5 27 21.8 29.8 21.2C28.5 25.8 23.8 29.6 20 30C16.2 29.6 11.5 25.8 10.2 21.2Z" fill="#f7ead3" stroke="#1c312b" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<rect x="9" y="14.5" width="22" height="7" rx="3.2" fill="#323b44" stroke="#1c312b" stroke-width="1.7"/>' +
    '<rect x="11" y="16" width="7.4" height="4" rx="1.6" fill="#7fc3e0"/>' +
    '<rect x="21.6" y="16" width="7.4" height="4" rx="1.6" fill="#7fc3e0"/>' +
    '<circle cx="20" cy="26.2" r="1.7" fill="#1c312b"/>' +
    '</svg>',
  badger:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7 39C8.5 32 13 29 20 29C27 29 31.5 32 33 39Z" fill="#ece0cb" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M12.5 31.5C15.5 33.5 24.5 33.5 27.5 31.5" fill="none" stroke="#a83834" stroke-width="2.2" stroke-linecap="round"/>' +
    '<circle cx="10.5" cy="14" r="3" fill="#6a5f4d" stroke="#1c312b" stroke-width="1.7"/>' +
    '<circle cx="29.5" cy="14" r="3" fill="#6a5f4d" stroke="#1c312b" stroke-width="1.7"/>' +
    '<ellipse cx="20" cy="22" rx="10.5" ry="9" fill="#f4ebd9" stroke="#1c312b" stroke-width="1.8"/>' +
    '<path d="M13 15.5C12.2 19 13 23 15.2 25.5L17.4 24.2C16.2 21.8 16 18.8 16.8 15.5Z" fill="#2c2724"/>' +
    '<path d="M27 15.5C27.8 19 27 23 24.8 25.5L22.6 24.2C23.8 21.8 24 18.8 23.2 15.5Z" fill="#2c2724"/>' +
    '<circle cx="15" cy="20.2" r="1.2" fill="#fffaf0"/>' +
    '<circle cx="25" cy="20.2" r="1.2" fill="#fffaf0"/>' +
    '<ellipse cx="20" cy="26.2" rx="2.3" ry="1.6" fill="#1c312b"/>' +
    '<path d="M9.5 16.5C10.5 9.5 14.5 6.8 20 6.8C25.5 6.8 29.5 9.5 30.5 16.5Z" fill="#a83834" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M10.8 13.8H29.2" stroke="#ece0cb" stroke-width="2.3"/>' +
    '<rect x="9" y="14.5" width="22" height="3.6" rx="1.6" fill="#ece0cb" stroke="#1c312b" stroke-width="1.6"/>' +
    '<circle cx="20" cy="5.2" r="2.8" fill="#ece0cb" stroke="#1c312b" stroke-width="1.7"/>' +
    '</svg>',
  jackalope:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M8 39C9.5 32.5 14 29.5 20 29.5C26 29.5 30.5 32.5 32 39Z" fill="#725941" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M25 28.5L36 27L34.5 31.8L25.5 31.5Z" fill="#b63842" stroke="#1c312b" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M14 16L9.5 4.8C9 3.6 11.2 3.2 12.2 4.4L17 14Z" fill="#8f7356" stroke="#1c312b" stroke-width="1.7" stroke-linejoin="round"/>' +
    '<path d="M26 16L30.5 4.8C31 3.6 28.8 3.2 27.8 4.4L23 14Z" fill="#8f7356" stroke="#1c312b" stroke-width="1.7" stroke-linejoin="round"/>' +
    '<path d="M17.5 14.5L15 7.5M16 10.5L13 9M16.6 11.8L18.5 9.2" fill="none" stroke="#5b402a" stroke-width="2.1" stroke-linecap="round"/>' +
    '<path d="M22.5 14.5L25 7.5M24 10.5L27 9M23.4 11.8L21.5 9.2" fill="none" stroke="#5b402a" stroke-width="2.1" stroke-linecap="round"/>' +
    '<ellipse cx="20" cy="22.5" rx="8.6" ry="8" fill="#8f7356" stroke="#1c312b" stroke-width="1.8"/>' +
    '<ellipse cx="20" cy="25.5" rx="5.2" ry="3.6" fill="#d8c5ad"/>' +
    '<rect x="12.2" y="15.2" width="15.6" height="4.8" rx="2.2" fill="#46505b" stroke="#1c312b" stroke-width="1.5"/>' +
    '<circle cx="16.2" cy="17.6" r="1.7" fill="#cfd8e3"/>' +
    '<circle cx="23.8" cy="17.6" r="1.7" fill="#cfd8e3"/>' +
    '<circle cx="16.2" cy="22.4" r="1.3" fill="#1c312b"/>' +
    '<circle cx="23.8" cy="22.4" r="1.3" fill="#1c312b"/>' +
    '<ellipse cx="20" cy="25.2" rx="1.6" ry="1.1" fill="#5e3937"/>' +
    '<path d="M12 28.5C15 31 25 31 28 28.5L27 33C23.5 34.8 16.5 34.8 13 33Z" fill="#b63842" stroke="#1c312b" stroke-width="1.7" stroke-linejoin="round"/>' +
    '</svg>',
  gnome:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7.5 39C9 32 13.5 29.5 20 29.5C26.5 29.5 31 32 32.5 39Z" fill="#3b6987" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M10.5 20.5C10.5 29 14.5 35.5 20 36C25.5 35.5 29.5 29 29.5 20.5Z" fill="#f7f3ea" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<rect x="13" y="17.5" width="14" height="5" rx="2.5" fill="#f0c1a8"/>' +
    '<circle cx="20" cy="21" r="2.7" fill="#df8c78" stroke="#1c312b" stroke-width="1.5"/>' +
    '<path d="M13.5 23.8C15.5 22 18.2 22.8 20 24.4C21.8 22.8 24.5 22 26.5 23.8C24.5 26 21.8 26.2 20 25C18.2 26.2 15.5 26 13.5 23.8Z" fill="#fffaf0" stroke="#1c312b" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<path d="M9.5 18.5L20 3.2L30.5 18.5Z" fill="#9b2c2a" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M13 13.5L16.5 11.5L20 13.8L23.5 11.5L27 13.5" fill="none" stroke="#f4ead5" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<rect x="9" y="16.5" width="22" height="3" rx="1.4" fill="#f4ead5" stroke="#1c312b" stroke-width="1.5"/>' +
    '</svg>',
  nutcracker:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7.5 39C9 32 13.5 29.5 20 29.5C26.5 29.5 31 32 32.5 39Z" fill="#246a5a" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M13 31.5H27" stroke="#e3b64c" stroke-width="2.4" stroke-linecap="round"/>' +
    '<rect x="8.8" y="16" width="4.4" height="10" rx="2" fill="#d5dce3" stroke="#1c312b" stroke-width="1.5"/>' +
    '<rect x="26.8" y="16" width="4.4" height="10" rx="2" fill="#d5dce3" stroke="#1c312b" stroke-width="1.5"/>' +
    '<rect x="12.2" y="15" width="15.6" height="14.5" rx="3.2" fill="#f4d7b7" stroke="#1c312b" stroke-width="1.8"/>' +
    '<circle cx="15.5" cy="21.8" r="1.7" fill="#df7a6f"/>' +
    '<circle cx="24.5" cy="21.8" r="1.7" fill="#df7a6f"/>' +
    '<circle cx="16.4" cy="19" r="1.2" fill="#1c312b"/>' +
    '<circle cx="23.6" cy="19" r="1.2" fill="#1c312b"/>' +
    '<rect x="17.2" y="24.2" width="5.6" height="6.2" rx="1" fill="#f7f3ea" stroke="#1c312b" stroke-width="1.5"/>' +
    '<line x1="17.5" y1="26.4" x2="22.5" y2="26.4" stroke="#1c312b" stroke-width="1.1"/>' +
    '<path d="M13.2 22.8C15.5 21.8 18 22.4 20 23.6C22 22.4 24.5 21.8 26.8 22.8C25.2 24.6 22.4 24.8 20 23.8C17.6 24.8 14.8 24.6 13.2 22.8Z" fill="#1c312b"/>' +
    '<path d="M11.8 15.2L10.8 4.2H29.2L28.2 15.2Z" fill="#232830" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<rect x="11.4" y="12.8" width="17.2" height="2.4" fill="#e3b64c" stroke="#1c312b" stroke-width="1.2"/>' +
    '<circle cx="20" cy="8.6" r="2" fill="#e3b64c"/>' +
    '</svg>',
  clockwork:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7.5 39C9 32 13.5 29.5 20 29.5C26.5 29.5 31 32 32.5 39Z" fill="#b78e59" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M13.5 33.5H26.5" stroke="#8f6530" stroke-width="2" stroke-linecap="round"/>' +
    '<rect x="8.2" y="19" width="3.2" height="5.2" rx="1" fill="#8f6530" stroke="#1c312b" stroke-width="1.5"/>' +
    '<rect x="28.6" y="19" width="3.2" height="5.2" rx="1" fill="#8f6530" stroke="#1c312b" stroke-width="1.5"/>' +
    '<circle cx="20" cy="21.5" r="9.4" fill="#c99c52" stroke="#1c312b" stroke-width="1.8"/>' +
    '<circle cx="20" cy="22" r="6.8" fill="#f4efe2" stroke="#1c312b" stroke-width="1.6"/>' +
    '<line x1="20" y1="16.5" x2="20" y2="17.8" stroke="#1c312b" stroke-width="1.4" stroke-linecap="round"/>' +
    '<line x1="20" y1="26.2" x2="20" y2="27.5" stroke="#1c312b" stroke-width="1.4" stroke-linecap="round"/>' +
    '<line x1="14.5" y1="22" x2="15.8" y2="22" stroke="#1c312b" stroke-width="1.4" stroke-linecap="round"/>' +
    '<line x1="24.2" y1="22" x2="25.5" y2="22" stroke="#1c312b" stroke-width="1.4" stroke-linecap="round"/>' +
    '<path d="M17.2 19.4L20 22L23.5 19.8" fill="none" stroke="#1c312b" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="20" cy="22" r="1.2" fill="#8f6530"/>' +
    '<path d="M10.5 16.5C11.2 9.8 14.8 6.8 20 6.8C25.2 6.8 28.8 9.8 29.5 16.5Z" fill="#c99c52" stroke="#1c312b" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M9.5 15.8C13 14.2 27 14.2 30.5 15.8L29.5 17.6C25.5 16.2 14.5 16.2 10.5 17.6Z" fill="#8f6530" stroke="#1c312b" stroke-width="1.5" stroke-linejoin="round"/>' +
    '</svg>',
};

export type PopupTone = 'gift' | 'rare' | 'gold' | 'delivery' | 'fork' | 'warning' | 'stumble';

export interface PopupDescriptor {
  readonly title: string;
  readonly subtitle: string;
  readonly tone: PopupTone;
  readonly durationSec: number;
}

export type PickupBurstTone = 'gift' | 'rare' | 'gold';

export interface PickupBurstDisplay {
  readonly pointsText: string;
  readonly countText: string;
  readonly highestTier: PresentTier;
  readonly hasHighlight: boolean;
  readonly tone: PickupBurstTone;
}

export interface DeliveryRibbonDisplay {
  readonly pointsText: string;
  readonly detailText: string;
  readonly comboText: string;
  readonly durationSec: number;
}

export interface CreatureBeaconDisplay {
  readonly side: 'left' | 'right' | 'center';
  readonly distanceText: string;
  readonly creatureName: string;
  readonly durationSec: number;
}

export interface StumbleChipDisplay {
  readonly text: string;
  readonly durationSec: number;
}

export type ClockUrgency = 'normal' | 'warn' | 'critical';

export function formatSunsetClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (safe < 10) {
    return `${safe.toFixed(1)}s`;
  }
  const totalSec = Math.ceil(safe);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function formatTimeBonusTag(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0.05) {
    return '';
  }
  const rounded = Math.round(seconds * 10) / 10;
  return Number.isInteger(rounded) ? `+${rounded}s` : `+${rounded.toFixed(1)}s`;
}

export function getClockUrgency(seconds: number, clockEnabled: boolean): ClockUrgency {
  if (!clockEnabled || !Number.isFinite(seconds)) {
    return 'normal';
  }
  if (seconds <= 5.0) {
    return 'critical';
  }
  if (seconds <= 15.0) {
    return 'warn';
  }
  return 'normal';
}

export function formatScore(score: number): string {
  const safe = Number.isFinite(score) ? Math.max(0, Math.round(score)) : 0;
  return safe.toLocaleString('en-US');
}

export function formatDistanceM(distanceM: number): string {
  const safe = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(2)} km`;
  }
  return `${Math.floor(safe)} m`;
}

export function formatMultiplier(multiplier: number): string {
  const safe = Number.isFinite(multiplier) ? Math.max(1, multiplier) : 1;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `x${rounded}` : `x${rounded.toFixed(1)}`;
}

export function computeRatio01(current: number, duration: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  return clamp(current / duration, 0, 1);
}

export function formatTrianglesCount(triangles: number): string {
  const safe = Number.isFinite(triangles) ? Math.max(0, Math.round(triangles)) : 0;
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}k`;
  }
  return `${safe}`;
}

export function formatLeakCheckSummary(status: LeakCheckStatus): string {
  if (!status.hasRun) {
    return 'pending (20s)';
  }
  if (status.totalLeaks === 0) {
    return '0 leaks';
  }
  return `${status.totalLeaks} leaks (det:${status.detachedObjects}, res:${status.uncollectedResources}, scn:${status.untrackedSceneObjects})`;
}

export function getBadgeSymbol(shape: StageBadge['shape']): string {
  switch (shape) {
    case 'diamond':
      return '◆';
    case 'circle':
      return '●';
    case 'square':
    default:
      return '■';
  }
}

export function formatStageDisplay(stageId: string | null): StageDisplayInfo {
  const def = stageId ? getStageDef(stageId) : undefined;
  if (!def) {
    return {
      id: stageId ?? 'unknown',
      name: stageId ?? 'Mountain Run',
      shortLabel: 'TRAIL',
      badgeShape: 'square',
      badgeSymbol: '■',
      badgeColor: '#2563eb',
      multiplier: 1,
      multiplierLabel: '1x',
    };
  }
  return {
    id: def.id,
    name: def.name,
    shortLabel: def.badge.label,
    badgeShape: def.badge.shape,
    badgeSymbol: getBadgeSymbol(def.badge.shape),
    badgeColor: def.badge.color,
    multiplier: def.scoreMultiplier,
    multiplierLabel: `${def.scoreMultiplier}x`,
  };
}

export function formatSkierCardInfo(skier: SkierDef): SkierCardDisplayInfo {
  let perkLabel = 'Balanced All-Rounder';
  const perk = skier.perk;
  if (perk) {
    switch (perk.type) {
      case 'pickupMagnet':
        perkLabel = `+${Math.round((perk.value - 1) * 100)}% Gift Magnet`;
        break;
      case 'stumbleGuard':
        perkLabel = 'Stumble Guard';
        break;
      case 'airBoost':
        perkLabel = `+${Math.round((perk.value - 1) * 100)}% Jump Boost`;
        break;
      case 'powderFloat':
        perkLabel = `-${Math.round((1 - 1 / Math.max(1, perk.value)) * 100)}% Powder Drag`;
        break;
      case 'iceGrip':
        perkLabel = `+${Math.round((perk.value - 1) * 100)}% Ice Grip`;
        break;
      case 'daylightClock':
        perkLabel = `+${Math.round((perk.value - 1) * 100)}% Delivery Time`;
        break;
      case 'yetiRepellent':
        perkLabel = 'Yeti Deterrent';
        break;
    }
  }

  const palette = skier.visual.kind === 'procedural' ? skier.visual.palette : [];
  const variant =
    skier.visual.kind === 'procedural' && skier.visual.variant ? skier.visual.variant : 'fox';
  return {
    id: skier.id,
    name: skier.name,
    variant,
    maxSpeedLabel: `${skier.stats.maxSpeed} m/s`,
    capacityLabel: `${skier.stats.presentCapacity} Gifts`,
    perkLabel,
    primaryColor: palette[0] ?? '#e63946',
    accentColor: palette[2] ?? '#ffd166',
    portraitSvg: SKIER_PORTRAIT_SVGS[variant] ?? SKIER_PORTRAIT_SVGS.fox!,
  };
}

export function formatPickupPopup(ev: SimEventMap['PRESENT_PICKED_UP']): PopupDescriptor {
  const def = getPresentDef(ev.presentDefId);
  const tier = def?.tier ?? resolvePresentTier(ev.presentDefId);
  const full = ev.carriedCount >= ev.maxCapacity;
  const tone: PopupTone =
    tier === 'deluxe' ? 'gold' : tier === 'rare' ? 'rare' : 'gift';
  const label =
    tier === 'deluxe'
      ? '★ DELUXE GIFT'
      : tier === 'rare'
        ? '◆ RARE GIFT'
        : (def?.name ?? 'GIFT').toUpperCase();
  return {
    title: `+${ev.pickupPoints} ${label}`,
    subtitle: full
      ? `Pack Full (${ev.carriedCount}/${ev.maxCapacity}) — Find Children!`
      : `Pack ${ev.carriedCount}/${ev.maxCapacity}`,
    tone,
    durationSec: 1.5,
  };
}

export function formatDeliveryPopup(ev: SimEventMap['PRESENT_DELIVERED']): PopupDescriptor {
  const multNote = ev.comboMultiplier > 1 ? ` · ${formatMultiplier(ev.comboMultiplier)} COMBO` : '';
  return {
    title: `+${formatScore(ev.pointsAwarded)} DELIVERED!`,
    subtitle: `${ev.countDelivered} ${ev.countDelivered === 1 ? 'Gift' : 'Gifts'}${multNote}`,
    tone: 'delivery',
    durationSec: 2.1,
  };
}

export function formatForkEnteredPopup(ev: SimEventMap['FORK_ENTERED']): PopupDescriptor {
  const stage = formatStageDisplay(ev.newStageId);
  const sideLabel = ev.chosenSide === 'left' ? 'Left Fork' : 'Right Fork';
  const multText = stage.multiplier > 1 ? ` · ${stage.multiplierLabel} Score` : '';
  return {
    title: `${stage.badgeSymbol} ${stage.name.toUpperCase()}`,
    subtitle: `${sideLabel}${multText}`,
    tone: 'fork',
    durationSec: 2.2,
  };
}

export function formatCreatureTelegraphPopup(
  ev: SimEventMap['CREATURE_TELEGRAPH'],
): PopupDescriptor {
  const creature = getCreatureDef(ev.creatureDefId);
  const creatureName = (creature?.name ?? 'CREATURE').toUpperCase();
  const distText = `${Math.max(1, Math.round(ev.distanceToPlayerM))} m`;
  const title =
    ev.edgeSide === 'left'
      ? `◀ ${creatureName} LEFT!`
      : ev.edgeSide === 'right'
        ? `${creatureName} RIGHT! ▶`
        : `⚠ ${creatureName} AHEAD!`;
  return {
    title,
    subtitle: `${distText} away — Carve clear!`,
    tone: 'warning',
    durationSec: 1.85,
  };
}

export function formatWipeoutEventPopup(ev: SimEventMap['PLAYER_WIPEOUT']): PopupDescriptor | null {
  if (ev.effect !== 'stumble') {
    return null;
  }
  const dropped =
    ev.presentsDropped > 0
      ? `Dropped ${ev.presentsDropped} ${ev.presentsDropped === 1 ? 'gift' : 'gifts'}`
      : 'Keep carving!';
  return {
    title: 'STUMBLE!',
    subtitle: dropped,
    tone: 'stumble',
    durationSec: 1.4,
  };
}

export function formatPickupBurstChip(
  totalPoints: number,
  count: number,
  highestTier: PresentTier = 'common',
): PickupBurstDisplay {
  const safePoints = Number.isFinite(totalPoints) ? Math.max(0, Math.round(totalPoints)) : 0;
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  const tone: PickupBurstTone =
    highestTier === 'deluxe' ? 'gold' : highestTier === 'rare' ? 'rare' : 'gift';
  return {
    pointsText: `+${formatScore(safePoints)}`,
    countText: safeCount > 1 ? `×${safeCount}` : '',
    highestTier,
    hasHighlight: tone !== 'gift',
    tone,
  };
}

export function formatDeliveryRibbon(
  ev: SimEventMap['PRESENT_DELIVERED'],
): DeliveryRibbonDisplay {
  const safeCount = Number.isFinite(ev.countDelivered)
    ? Math.max(0, Math.round(ev.countDelivered))
    : 0;
  const comboText =
    ev.comboMultiplier > 1 ? formatMultiplier(ev.comboMultiplier).replace(/^x/, '×') : '';
  return {
    pointsText: `+${formatScore(ev.pointsAwarded)}`,
    detailText: `${safeCount} DELIVERED`,
    comboText,
    durationSec: 2.1,
  };
}

export function formatCreatureEdgeBeacon(
  ev: SimEventMap['CREATURE_TELEGRAPH'],
): CreatureBeaconDisplay {
  const creature = getCreatureDef(ev.creatureDefId);
  const creatureName = (creature?.name ?? 'CREATURE').toUpperCase();
  const safeDist = Number.isFinite(ev.distanceToPlayerM)
    ? Math.max(1, Math.round(ev.distanceToPlayerM))
    : 1;
  return {
    side: ev.edgeSide,
    distanceText: `${safeDist}m`,
    creatureName,
    durationSec: 1.85,
  };
}

export function formatStumbleChip(ev: SimEventMap['PLAYER_WIPEOUT']): StumbleChipDisplay | null {
  if (ev.effect !== 'stumble') {
    return null;
  }
  const safeDropped = Number.isFinite(ev.presentsDropped)
    ? Math.max(0, Math.round(ev.presentsDropped))
    : 0;
  return {
    text: safeDropped > 0 ? `STUMBLE · -${safeDropped}` : 'STUMBLE',
    durationSec: 1.35,
  };
}

export function formatTiltStatusText(enabled: boolean, status: TiltControlStatus): string {
  switch (status) {
    case 'insecure':
      return 'Tilt steering requires HTTPS';
    case 'denied':
      return 'Motion access denied — allow in browser settings';
    case 'requesting':
      return 'Waiting for motion sensor permission…';
    case 'waiting':
      return enabled ? 'Waiting for motion sensors…' : '';
    case 'active':
      return 'Tilt device to carve · Tilt upright to brake · Tap to jump';
    case 'no-sensor':
      return 'No accelerometer detected — using touch drag';
    case 'unsupported':
      return 'Motion sensors unavailable in this browser';
    case 'inactive':
    default:
      return '';
  }
}

export function formatControlsHint(tiltActive: boolean): string {
  if (tiltActive) {
    return 'Carve: Tilt Device (or A/D) · Brake: Tilt Upright (or S) · Jump: Tap or Space';
  }
  return 'Carve: A/D, Arrows, or Drag · Jump: Space or Tap · Brake: S or 2-Finger Hold';
}
