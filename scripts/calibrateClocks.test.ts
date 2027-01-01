import { describe, expect, it } from 'vitest';
import { resolveDefaultPhysicsRuntime } from '../src/sim/physics/joltRuntime';
import { parseCalibrateClocksCliArgs } from './calibrateClocks';
import {
  CALIBRATION_PROFILES,
  evaluateChapterAudit,
  getChapterBandRole,
  getProfilesForRole,
  recommendChapterClockLimitSec,
  simulateClockTrajectory,
  solveMinClockLimitSec,
  type CalibrationProfileId,
  type CalibrationProfileSummary,
  type TimeBonusTuple,
} from './lib/clockCalibration';
import { runPlaytestEpisode } from './lib/playtestPersonas';

const TUPLE_12469: TimeBonusTuple = [1, 2, 4, 6, 9];

function makeSummary(
  profileId: CalibrationProfileId,
  overrides: Partial<CalibrationProfileSummary>,
): CalibrationProfileSummary {
  return {
    profileId,
    label: CALIBRATION_PROFILES[profileId].label,
    runCount: 8,
    completedCount: 8,
    timeoutCount: 0,
    crevasseFailCount: 0,
    completionRate: 1,
    timeoutRate: 0,
    meanElapsedSec: 230,
    meanAvgSpeedMps: 22,
    skierMaxSpeedMps: 25.5,
    meanWipeouts: 1,
    meanWipeoutsPerKm: 0.2,
    hardForkShare: 0.75,
    meanScoreRatio: 0.42,
    meanStarsEarned: 2.5,
    meanCompletedStars: 2.5,
    meanDeliveredTotal: 60,
    medianClockMarginSec: 20,
    meanClockRemainingFrac: 0.2,
    meanRawBonusSec: 120,
    minClockLimitsSec: [110, 112, 114, 115, 116, 118, 120, 122],
    p50MinClockSec: 115.5,
    p90MinClockSec: 120.6,
    maxMinClockSec: 122,
    ...overrides,
  };
}

describe('clockCalibration pure helpers', () => {
  it('simulates 1.0x drain, maxTimeSec bonus clamping, sorting, and timeouts', () => {
    const survived = simulateClockTrajectory(
      100,
      [
        { elapsedSec: 50, presentDefIds: ['gift_deluxe'] }, // +9s at t=50
        { elapsedSec: 2, presentDefIds: ['gift_deluxe', 'gift_rare'] }, // +15s at t=2 (clipped by 13s)
      ],
      TUPLE_12469,
      95,
    );
    expect(survived.survived).toBe(true);
    expect(survived.totalRawBonusSec).toBe(24);
    expect(survived.clippedBonusSec).toBeCloseTo(13, 6);
    // t=0..2: 95->93, +15 clipped to 95; t=2..50: 95->47, +9->56; t=50..100: 56->6
    expect(survived.finishMarginSec).toBeCloseTo(6, 6);
    expect(survived.minTimeRemainingSec).toBeCloseTo(6, 6);
    expect(survived.peakSunsetProgress).toBeCloseTo(1 - 6 / 95, 6);

    const midTimeout = simulateClockTrajectory(
      100,
      [{ elapsedSec: 60, presentDefIds: ['gift_deluxe'] }],
      TUPLE_12469,
      50,
    );
    expect(midTimeout.survived).toBe(false);
    expect(midTimeout.finishMarginSec).toBe(0);
    expect(midTimeout.peakSunsetProgress).toBe(1);

    const finalLegTimeout = simulateClockTrajectory(
      100,
      [{ elapsedSec: 40, presentDefIds: ['gift_common'] }],
      TUPLE_12469,
      99,
    );
    expect(finalLegTimeout.survived).toBe(false);
    expect(finalLegTimeout.minTimeRemainingSec).toBe(0);
  });

  it('binary-searches minimum surviving clockLimitSec and returns Infinity past maxSearchSec', () => {
    const deliveries = [
      { elapsedSec: 30, presentDefIds: ['gift_classic', 'gift_rare'] }, // +10s
      { elapsedSec: 60, presentDefIds: ['gift_deluxe'] }, // +9s
    ];
    const minClock = solveMinClockLimitSec(100, deliveries, TUPLE_12469);
    // Needs > 81s (since bonuses at t=30, 60 are never clipped for clock >= 81)
    expect(Math.abs(minClock - 81)).toBeLessThan(0.05);
    expect(
      simulateClockTrajectory(100, deliveries, TUPLE_12469, minClock + 0.01).survived,
    ).toBe(true);
    expect(
      simulateClockTrajectory(100, deliveries, TUPLE_12469, minClock - 0.05).survived,
    ).toBe(false);

    expect(solveMinClockLimitSec(100, [], TUPLE_12469, 80)).toBe(Infinity);
  });

  it('maps chapters 1..12 to opener/mid/capstone roles and role profile lists', () => {
    const expected = [
      'opener', 'mid', 'capstone',
      'opener', 'mid', 'capstone',
      'opener', 'mid', 'capstone',
      'opener', 'mid', 'capstone',
    ] as const;
    for (let lvl = 1; lvl <= 12; lvl++) {
      expect(getChapterBandRole(lvl)).toBe(expected[lvl - 1]);
    }
    expect(getProfilesForRole('opener')).toContain('casual');
    expect(getProfilesForRole('mid')).toContain('band_mid');
    expect(getProfilesForRole('capstone')).toContain('capstone_easy_forks');
    expect(getProfilesForRole('capstone')).toContain('capstone_low_delivery');
  });

  it('recommends clocks across opener/mid/capstone roles and audits capstone rules', () => {
    const openerMap = new Map<CalibrationProfileId, CalibrationProfileSummary>([
      ['casual', makeSummary('casual', { p50MinClockSec: 150, p90MinClockSec: 160 })],
      ['skilled_2star', makeSummary('skilled_2star', { maxMinClockSec: 130 })],
      ['master_3star', makeSummary('master_3star', { maxMinClockSec: 120 })],
    ]);
    expect(recommendChapterClockLimitSec('opener', openerMap).recommendedClockLimitSec).toBe(166);

    const midMap = new Map<CalibrationProfileId, CalibrationProfileSummary>([
      ['casual', makeSummary('casual', { p50MinClockSec: 160 })],
      ['band_mid', makeSummary('band_mid', { p50MinClockSec: 140, p90MinClockSec: 148 })],
      ['skilled_2star', makeSummary('skilled_2star', { maxMinClockSec: 135 })],
      ['master_3star', makeSummary('master_3star', { maxMinClockSec: 125 })],
    ]);
    expect(recommendChapterClockLimitSec('mid', midMap).recommendedClockLimitSec).toBe(153);

    const capPass = new Map<CalibrationProfileId, CalibrationProfileSummary>([
      ['skilled_2star', makeSummary('skilled_2star', { completionRate: 0.875, medianClockMarginSec: 22, meanCompletedStars: 2.6, p50MinClockSec: 112, p90MinClockSec: 124 })],
      ['master_3star', makeSummary('master_3star', { completionRate: 0.875, medianClockMarginSec: 24, meanClockRemainingFrac: 0.22, maxMinClockSec: 126 })],
      ['capstone_easy_forks', makeSummary('capstone_easy_forks', { completionRate: 0.375, timeoutRate: 0.625, minClockLimitsSec: [120, 125, 130, Infinity, Infinity, Infinity, Infinity, Infinity] })],
      ['capstone_slow', makeSummary('capstone_slow', { completionRate: 0, timeoutRate: 1, minClockLimitsSec: Array(8).fill(Infinity) })],
      ['capstone_low_delivery', makeSummary('capstone_low_delivery', { completionRate: 0, timeoutRate: 1, minClockLimitsSec: Array(8).fill(Infinity) })],
      // capstone_wipeout_prone is allowed to fail via crevasse instead of timeout
      ['capstone_wipeout_prone', makeSummary('capstone_wipeout_prone', { completionRate: 0, timeoutRate: 0.25, crevasseFailCount: 6, minClockLimitsSec: Array(8).fill(Infinity) })],
    ]);
    expect(evaluateChapterAudit(3, 'capstone', capPass).passed).toBe(true);
    expect(recommendChapterClockLimitSec('capstone', capPass).recommendedClockLimitSec).toBe(132);

    const capFail = new Map<CalibrationProfileId, CalibrationProfileSummary>(capPass);
    capFail.set(
      'capstone_easy_forks',
      makeSummary('capstone_easy_forks', { completionRate: 0.75, timeoutRate: 0.25 }),
    );
    const failAudit = evaluateChapterAudit(3, 'capstone', capFail);
    expect(failAudit.passed).toBe(false);
    expect(failAudit.failures.some((msg) => msg.includes('cf_easy_forks comp'))).toBe(true);
    expect(failAudit.failures.some((msg) => msg.includes('cf_easy_forks timeout'))).toBe(true);
    expect(failAudit.failures.some((msg) => msg.includes('cf_easy_forks comp gap'))).toBe(true);
  });

  it('parses valid CLI args and rejects invalid flags/modes/time-bonus tuples', () => {
    const defaults = parseCalibrateClocksCliArgs([]);
    expect(defaults.mode).toBe('audit');
    expect(defaults.allLevels).toBe(true);
    expect(defaults.seeds).toBe(5);
    expect(defaults.strict).toBe(false);

    const parsed = parseCalibrateClocksCliArgs([
      '--mode', 'suggest',
      '--levels', '1,3,6',
      '--seeds', '4',
      '--time-bonus', '1,2,4,6,9',
      '--strict',
      '--json', '/tmp/cal.json',
    ]);
    expect(parsed.mode).toBe('suggest');
    expect(parsed.allLevels).toBe(false);
    expect(parsed.levels).toEqual([1, 3, 6]);
    expect(parsed.seeds).toBe(4);
    expect(parsed.timeBonus).toEqual([1, 2, 4, 6, 9]);
    expect(parsed.strict).toBe(true);
    expect(parsed.jsonPath).toBe('/tmp/cal.json');

    expect(() => parseCalibrateClocksCliArgs(['--mode', 'bogus'])).toThrow(/Invalid --mode/);
    expect(() => parseCalibrateClocksCliArgs(['--time-bonus', '1,2,2,4,5'])).toThrow(/strictly increasing/);
    expect(() => parseCalibrateClocksCliArgs(['--time-bonus', '1,2,3,4'])).toThrow(/5 comma-separated/);
    expect(() => parseCalibrateClocksCliArgs(['--nope'])).toThrow(/Unknown CLI option/);
  });
});

describe('clockCalibration Jolt smoke gate', () => {
  it('allows casual Badger to complete Band 1 opener L1 on seed 1001', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const l1Casual = runPlaytestEpisode({
      personaId: CALIBRATION_PROFILES.casual.basePersona,
      profileOverride: CALIBRATION_PROFILES.casual.override,
      mode: 'campaign',
      seed: 1001,
      levelNumber: 1,
      skierId: 'skier_badger',
      physicsRuntime: runtime!,
    });
    expect(l1Casual.completed).toBe(true);
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
  }, 20_000);

  it('allows skilled_2star Badger to clear Band 1 capstone L3 with >= 2 stars and tense clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const l3Skilled = runPlaytestEpisode({
      personaId: CALIBRATION_PROFILES.skilled_2star.basePersona,
      profileOverride: CALIBRATION_PROFILES.skilled_2star.override,
      mode: 'campaign',
      seed: 1001,
      levelNumber: 3,
      skierId: 'skier_badger',
      physicsRuntime: runtime!,
    });
    expect(l3Skilled.completed).toBe(true);
    expect(l3Skilled.starsEarned).toBeGreaterThanOrEqual(2);
    expect(l3Skilled.clockRemainingFrac).toBeLessThan(0.65);
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
  }, 20_000);

  it('times out low-delivery Badger counterfactual on Band 1 capstone L3', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const l3LowDeliv = runPlaytestEpisode({
      personaId: CALIBRATION_PROFILES.capstone_low_delivery.basePersona,
      profileOverride: CALIBRATION_PROFILES.capstone_low_delivery.override,
      mode: 'campaign',
      seed: 1001,
      levelNumber: 3,
      skierId: 'skier_badger',
      physicsRuntime: runtime!,
    });
    expect(l3LowDeliv.completed).toBe(false);
    expect(l3LowDeliv.failureReason).toBe('timeout');
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
  }, 20_000);
});
