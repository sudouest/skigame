import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_MODE_NAME,
  LEVEL_TRANSITION_TUNING,
  type CampaignBand,
  type CampaignLevelDef,
  type ChapterStarCount,
} from '../content/campaignLevels';
import type { SkierDef, SkierSkillTier } from '../content/types';
import {
  clamp,
  clampFinite,
  nonNegativeFiniteOr,
  positiveFiniteOr,
  smootherstep,
} from '../core/math';
import type {
  CampaignState,
  LevelTransitionState,
  ReadonlySimState,
  SimEventMap,
} from '../sim/contracts';
import {
  createBottomMessageMotionOut,
  evaluateBottomMessageMotion,
  evaluatePhasedTransitionMotion,
  getBottomMessageConfig,
  getTransitionMessageId,
  type BottomMessageId,
  type BottomMessageMotionConfig,
} from './bottomMessageMotion';
import { getSkierPortraitSvg } from './portraitSvgs';
import type { LeakCheckStatus } from './types';

export * from './sunsetPalette';
export * from './controlsCopy';

export interface SkierCardDisplayInfo {
  readonly id: string;
  readonly name: string;
  readonly variant: string;
  readonly skillTier: SkierSkillTier;
  readonly tierColor: string;
  readonly tagline: string;
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly portraitSvg: string;
}

export interface DeliveryScrollDisplay {
  readonly text: string;
  readonly pointsText: string;
  readonly timeText: string;
  readonly durationSec: number;
}

export function formatTimeBonusTag(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0.05) return '';
  const rounded = Math.round(seconds * 10) / 10;
  return Number.isInteger(rounded) ? `+${rounded}s` : `+${rounded.toFixed(1)}s`;
}

export function formatScore(score: number): string {
  return Math.round(nonNegativeFiniteOr(score, 0)).toLocaleString('en-US');
}

export function formatDistanceM(distanceM: number): string {
  const safe = nonNegativeFiniteOr(distanceM, 0);
  return safe >= 1000 ? `${(safe / 1000).toFixed(2)} km` : `${Math.floor(safe)} m`;
}

export function computeRatio01(current: number, duration: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(duration) || duration <= 0) return 0;
  return clamp(current / duration, 0, 1);
}

export function formatTrianglesCount(triangles: number): string {
  const safe = Math.round(nonNegativeFiniteOr(triangles, 0));
  return safe >= 1000 ? `${(safe / 1000).toFixed(1)}k` : `${safe}`;
}

export function formatLeakCheckSummary(status: LeakCheckStatus): string {
  if (!status.hasRun) return 'pending (20s)';
  if (status.totalLeaks === 0) return '0 leaks';
  return `${status.totalLeaks} leaks (det:${status.detachedObjects}, res:${status.uncollectedResources}, scn:${status.untrackedSceneObjects})`;
}

const SKIER_TIER_COLORS: Readonly<Record<SkierSkillTier, string>> = {
  Novice: '#3F735B',
  Intermediate: '#3E6E8C',
  Expert: '#B55820',
  Master: '#B83A2D',
};

export function formatSkierCardInfo(skier: SkierDef): SkierCardDisplayInfo {
  const palette = skier.visual.kind === 'procedural' ? skier.visual.palette : [];
  const variant =
    skier.visual.kind === 'procedural' && skier.visual.variant ? skier.visual.variant : 'fox';
  return {
    id: skier.id,
    name: skier.name,
    variant,
    skillTier: skier.skillTier,
    tierColor: SKIER_TIER_COLORS[skier.skillTier],
    tagline: skier.tagline,
    primaryColor: palette[0] ?? '#e63946',
    accentColor: palette[2] ?? '#ffd166',
    portraitSvg: getSkierPortraitSvg(variant),
  };
}

export function formatDeliveryScrollCallout(
  ev: Pick<SimEventMap['PRESENT_DELIVERED'], 'pointsAwarded' | 'timeBonusSec'>,
): DeliveryScrollDisplay {
  const pointsText = `+${formatScore(ev.pointsAwarded)}`;
  const timeText = formatTimeBonusTag(ev.timeBonusSec);
  return {
    text: timeText.length > 0 ? `${pointsText} · ${timeText}` : pointsText,
    pointsText,
    timeText,
    durationSec: 1.35,
  };
}

export interface CampaignGoalDisplayInfo {
  readonly goalHeading: string;
  readonly goalSubtext: string;
}

export function formatCampaignGoalDisplay(campaign: CampaignState): CampaignGoalDisplayInfo {
  if (!campaign.active) return { goalHeading: '', goalSubtext: '' };
  const totalLevels = Math.max(
    1,
    Math.floor(positiveFiniteOr(campaign.totalLevels, CAMPAIGN_LEVEL_COUNT)),
  );
  const levelNum = Math.max(1, Math.floor(positiveFiniteOr(campaign.levelNumber, 1)));
  if (levelNum >= totalLevels) {
    return {
      goalHeading: 'Story Complete! · Every Gift Delivered',
      goalSubtext: `All ${totalLevels} chapters complete — push off and carve center for Endless Slopes!`,
    };
  }
  return {
    goalHeading: `Chapter ${levelNum} Complete · ${campaign.levelName}`,
    goalSubtext: 'Push off when ready, then glide through one of the three gates ahead.',
  };
}

export interface TransitionVisualsOut {
  veilOpacity: number;
  cardOpacity: number;
  cardLift: number;
  kickerHero: number;
  detailsExpand: number;
  detailsOpacity: number;
}

export function createTransitionVisualsOut(): TransitionVisualsOut {
  return {
    veilOpacity: 0,
    cardOpacity: 0,
    cardLift: 0,
    kickerHero: 0,
    detailsExpand: 1,
    detailsOpacity: 1,
  };
}

const transitionMotionScratch = createBottomMessageMotionOut();

export function evaluateTransitionVisuals(
  tr: LevelTransitionState,
  out: TransitionVisualsOut,
  prefersReducedMotion = false,
  presentations?: Partial<Record<BottomMessageId, BottomMessageMotionConfig>>,
): TransitionVisualsOut {
  const p = clampFinite(tr.phaseProgress, 0, 1);
  const config = getBottomMessageConfig(getTransitionMessageId(tr), presentations);

  if (tr.theme === 'dawn_banner') {
    out.veilOpacity = 0;
    if (!tr.active) {
      out.cardOpacity = 0;
      out.cardLift = 0;
      out.kickerHero = 0;
      out.detailsExpand = 1;
      out.detailsOpacity = 1;
      return out;
    }
    if (tr.kind === 'continue') {
      if (tr.phase === 'opening') {
        const elapsedSec = p * LEVEL_TRANSITION_TUNING.continueBannerEnterSec;
        evaluateBottomMessageMotion(
          elapsedSec,
          config,
          transitionMotionScratch,
          prefersReducedMotion,
          1,
        );
      } else if (tr.phase === 'awaiting_push_off') {
        out.cardOpacity = 1;
        out.cardLift = 0;
        out.kickerHero = 0;
        out.detailsExpand = 1;
        out.detailsOpacity = 1;
        return out;
      } else if (tr.phase === 'dismissing') {
        out.cardOpacity = 1 - smootherstep(0, 1, p);
        out.cardLift = 0;
        out.kickerHero = 0;
        out.detailsExpand = 1;
        out.detailsOpacity = 1;
        return out;
      } else {
        out.cardOpacity = 0;
        out.cardLift = 0;
        out.kickerHero = 0;
        out.detailsExpand = 1;
        out.detailsOpacity = 1;
        return out;
      }
    } else {
      if (tr.phase !== 'opening') {
        out.cardOpacity = 0;
        out.cardLift = 0;
        out.kickerHero = 0;
        out.detailsExpand = 1;
        out.detailsOpacity = 1;
        return out;
      }
      const elapsedSec = p * LEVEL_TRANSITION_TUNING.arrivalBannerDurationSec;
      evaluateBottomMessageMotion(
        elapsedSec,
        config,
        transitionMotionScratch,
        prefersReducedMotion,
        1 - smootherstep(0.8, 1.0, p),
      );
    }
  } else {
    out.veilOpacity = clampFinite(tr.whiteoutIntensity, 0, 1);
    evaluatePhasedTransitionMotion(
      tr.active ? tr.phase : 'none',
      p,
      config,
      transitionMotionScratch,
      prefersReducedMotion,
    );
  }

  out.cardOpacity = transitionMotionScratch.cardOpacity;
  out.cardLift = transitionMotionScratch.cardLift;
  out.kickerHero = transitionMotionScratch.heroWeight;
  out.detailsExpand = transitionMotionScratch.detailsExpand;
  out.detailsOpacity = transitionMotionScratch.detailsOpacity;
  return out;
}

export function formatCampaignBandLabel(band: CampaignBand): string {
  switch (band) {
    case 'badger':
      return 'Novice Trail';
    case 'gnome':
      return 'Intermediate Trail';
    case 'fox':
      return 'Expert Trail';
    case 'jackalope':
      return 'Master Trail';
  }
}

export interface TransitionCopyDisplay {
  readonly kicker: string;
  readonly title: string;
  readonly subtitle: string;
}

export function formatLevelTransitionCopy(tr: LevelTransitionState): TransitionCopyDisplay {
  const levelNum = Math.max(1, Math.floor(positiveFiniteOr(tr.levelNumber, 1)));
  const attempt = Math.max(1, Math.floor(positiveFiniteOr(tr.attemptNumber, 1)));
  switch (tr.kind) {
    case 'timeout':
      return {
        kicker: 'NIGHT HAS FALLEN',
        title: tr.levelName ? `Chapter ${levelNum} · ${tr.levelName}` : `Chapter ${levelNum}`,
        subtitle: `Back to first light · Try ${attempt} · Score ${formatScore(tr.snapshotScore)}`,
      };
    case 'crevasse':
      return {
        kicker: 'INTO THE CREVASSE',
        title: tr.levelName ? `Chapter ${levelNum} · ${tr.levelName}` : `Chapter ${levelNum}`,
        subtitle: `Replaying chapter · Try ${attempt} · Score ${formatScore(tr.snapshotScore)}`,
      };
    case 'continue':
      if (tr.levelNumber > 0) {
        return {
          kicker: `CONTINUING CHAPTER ${levelNum}`,
          title: tr.levelName || `Chapter ${levelNum}`,
          subtitle: tr.stageName
            ? `${tr.stageName} · ${formatCampaignBandLabel(tr.band)}`
            : formatCampaignBandLabel(tr.band),
        };
      }
      return {
        kicker: 'CONTINUING ENDLESS',
        title: ENDLESS_MODE_NAME,
        subtitle: tr.stageName ? `${tr.stageName} · Free Ski` : 'Free Ski · No Timer',
      };
    case 'endless':
      return {
        kicker: 'STORY COMPLETE',
        title: ENDLESS_MODE_NAME,
        subtitle: 'Free Ski · No Timer',
      };
    case 'next':
      return {
        kicker: `CHAPTER ${levelNum} OF ${CAMPAIGN_LEVEL_COUNT}`,
        title: tr.levelName,
        subtitle: formatCampaignBandLabel(tr.band),
      };
    case 'replay':
      return {
        kicker: `REPLAYING CHAPTER ${levelNum}`,
        title: tr.levelName,
        subtitle: `Try ${attempt} · Score ${formatScore(tr.snapshotScore)}`,
      };
    case 'restart':
      return {
        kicker: 'A FRESH START · CHAPTER 1',
        title: tr.levelName,
        subtitle: 'Starting from Chapter 1',
      };
    case 'none':
    default:
      return { kicker: '', title: '', subtitle: '' };
  }
}

export interface ChapterStampLabelInfo {
  readonly numberText: string;
  readonly name: string;
  readonly bandLabel: string;
}

export function formatChapterStampLabel(level: CampaignLevelDef): ChapterStampLabelInfo {
  return {
    numberText: `${level.levelNumber}`,
    name: level.name,
    bandLabel: formatCampaignBandLabel(level.band),
  };
}

export function formatChapterBestScoreLabel(bestScore: number): string {
  return `Best ${formatScore(bestScore)}`;
}

export function formatPlayChapterLabel(levelNumber: number, hasPlayed = false): string {
  const clamped = clampFinite(Math.floor(levelNumber), 1, CAMPAIGN_LEVEL_COUNT, 1);
  return `${hasPlayed ? 'Replay' : 'Play'} Chapter ${clamped}`;
}

export function formatChapterStarsAriaLabel(
  stars: ChapterStarCount,
  bestScore?: number,
): string {
  if (stars <= 0) return '';
  const base = `${stars} of 3 stars`;
  return bestScore !== undefined ? `${base}, best score ${formatScore(bestScore)}` : base;
}

export interface PauseBookmarkSummary {
  readonly isCampaign: boolean;
  readonly chapterHeading: string;
  readonly chapterName: string;
  readonly primaryStatLabel: string;
  readonly primaryStatValue: string;
  readonly secondaryStatLabel: string;
  readonly secondaryStatValue: string;
}

export function formatPauseBookmarkSummary(simState: ReadonlySimState): PauseBookmarkSummary {
  if (simState.campaign.active) {
    const levelNum = Math.max(1, Math.floor(positiveFiniteOr(simState.campaign.levelNumber, 1)));
    const delivered = Math.round(nonNegativeFiniteOr(simState.deliveredTotal, 0));
    return {
      isCampaign: true,
      chapterHeading: `Chapter ${levelNum}`,
      chapterName: simState.campaign.levelName,
      primaryStatLabel: 'Score',
      primaryStatValue: formatScore(simState.score),
      secondaryStatLabel: 'Delivered',
      secondaryStatValue: `${delivered}`,
    };
  }
  return {
    isCampaign: false,
    chapterHeading: ENDLESS_MODE_NAME,
    chapterName: 'Free Ski · No Timer',
    primaryStatLabel: 'Distance',
    primaryStatValue: formatDistanceM(simState.distanceM),
    secondaryStatLabel: 'Score',
    secondaryStatValue: formatScore(simState.score),
  };
}
