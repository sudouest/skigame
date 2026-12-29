/**
 * CLI for Tier 1 Pure-Node Expressive Range Analysis (ERA), AASHTO Blind-Crest Sightline
 * Validation, Swept-Corridor Pinch-Wall Detection, and Danesh Parameter Smoothness Analysis.
 *
 * Execute directly via Node v24:
 *   node scripts/eraReport.ts --seeds 50 --campaign --smoothness
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  PACING_EXPERIMENT_MODES,
  resolvePacingExperimentMode,
  type PacingExperimentMode,
} from '../src/content/types.ts';
import { parseStrictCliArgs } from './importSpriteStrip.ts';
import type {
  CampaignLevelEraSummary,
  EraReport,
  EraReportOptions,
  StageEraSummary,
  StageSmoothnessSummary,
} from './lib/eraMetrics.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SEEDS = 50;

export interface EraCliArgs {
  readonly help: boolean;
  readonly seeds: number;
  readonly stages: readonly string[];
  readonly allStages: boolean;
  readonly campaign: boolean;
  readonly smoothness: boolean;
  readonly pacing: PacingExperimentMode;
  readonly jsonPath?: string;
  readonly strict: boolean;
}

export interface EraMetricsModule {
  readonly getAvailableStageIds: () => readonly string[];
  readonly getAvailableCampaignLevels?: () => readonly { readonly levelNumber: number }[];
  readonly runEraReport: (options: EraReportOptions) => EraReport;
  readonly runStageEra?: (
    stageId: string,
    options: {
      readonly seeds: number;
      readonly baseSeed?: number;
      readonly pacing?: PacingExperimentMode;
    },
  ) => StageEraSummary;
  readonly runCampaignLevelEra?: (
    levelDef: { readonly levelNumber: number },
    options: {
      readonly seeds: number;
      readonly baseSeed?: number;
      readonly pacing?: PacingExperimentMode;
    },
  ) => CampaignLevelEraSummary;
  readonly runDaneshSmoothness?: (
    stageId: string,
    options: {
      readonly seeds: number;
      readonly baseSeed?: number;
      readonly pacing?: PacingExperimentMode;
    },
  ) => StageSmoothnessSummary;
}

export interface StrictViolation {
  readonly scope: string;
  readonly metric: string;
  readonly count: number;
  readonly detail: string;
}

export interface EraCliDeps {
  readonly loadModule: () => Promise<{
    readonly module: EraMetricsModule;
    readonly bundleDataUrl?: string;
    readonly close: () => Promise<void>;
  }>;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

const ERA_CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  seeds: { type: 'string' },
  stages: { type: 'string' },
  campaign: { type: 'boolean' },
  smoothness: { type: 'boolean' },
  pacing: { type: 'string' },
  json: { type: 'string' },
  strict: { type: 'boolean' },
} as const;

const ERA_VALUE_FLAGS = new Set(['--seeds', '--stages', '--pacing', '--json']);

const ERA_USAGE_TEXT = `Usage: node scripts/eraReport.ts [options]

Pure-Node PCG Expressive Range Analysis (ERA), AASHTO Blind-Crest Sightline Validator,
Swept-Corridor Pinch-Wall Detector, and Danesh Parameter Smoothness CLI.

Options:
  --seeds <n>            Number of deterministic seeds per stage (default: ${DEFAULT_SEEDS})
  --stages <csv|all>     Comma-separated stage IDs or 'all' (default: all)
  --campaign             Include Alpine Journey campaign chapter progression analysis
  --smoothness           Include Danesh +/-10% parameter smoothness sensitivity analysis
  --pacing <mode>        Pacing experiment mode: ${PACING_EXPERIMENT_MODES.join('|')} (default: ${DEFAULT_PACING_EXPERIMENT_MODE})
  --json <path>          Write full machine-readable JSON report to <path>
  --strict               Exit non-zero if hard sightline, pinch-wall, or reachability violations occur
  -h, --help             Show this help message
`;

/**
 * Parses and validates CLI flags for `scripts/eraReport.ts` using shared `parseStrictCliArgs`.
 */
export function parseEraCliArgs(
  argv: readonly string[],
  validStageIds?: readonly string[],
): EraCliArgs {
  const values = parseStrictCliArgs(argv, ERA_CLI_OPTIONS, {
    valueFlags: ERA_VALUE_FLAGS,
    allowNegativeNumericFlags: new Set(['--seeds']),
    formatUnknown: (detail) => `Unknown CLI option '${detail}'. Run with --help for usage.`,
  });

  const help = Boolean(values.help);

  let seeds = DEFAULT_SEEDS;
  if (values.seeds !== undefined) {
    const raw = values.seeds.trim();
    if (!/^-?\d+$/.test(raw)) {
      throw new Error(`Invalid --seeds value '${values.seeds}': expected positive integer`);
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`--seeds must be a positive integer (got ${values.seeds})`);
    }
    seeds = parsed;
  }

  let allStages = true;
  const stages: string[] = [];
  if (values.stages !== undefined) {
    const tokens = values.stages
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (tokens.length === 0) {
      throw new Error('Empty --stages value: provide comma-separated stage IDs or "all"');
    }
    if (tokens.some((t) => t.toLowerCase() === 'all')) {
      allStages = true;
    } else {
      allStages = false;
      const seen = new Set<string>();
      for (const token of tokens) {
        if (!seen.has(token)) {
          seen.add(token);
          stages.push(token);
        }
      }
    }
  }

  if (!allStages && validStageIds !== undefined) {
    validateStageIds(stages, validStageIds);
  }

  let pacing: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE;
  if (values.pacing !== undefined) {
    const resolved = resolvePacingExperimentMode(values.pacing);
    if (resolved === null) {
      throw new Error(
        `Invalid --pacing value '${values.pacing}': expected ${PACING_EXPERIMENT_MODES.join('|')}`,
      );
    }
    pacing = resolved;
  }

  let jsonPath: string | undefined;
  if (values.json !== undefined) {
    const trimmed = values.json.trim();
    if (trimmed.length === 0) {
      throw new Error('Empty --json path');
    }
    jsonPath = trimmed;
  }

  return {
    help,
    seeds,
    stages,
    allStages,
    campaign: Boolean(values.campaign),
    smoothness: Boolean(values.smoothness),
    pacing,
    jsonPath,
    strict: Boolean(values.strict),
  };
}

export function validateStageIds(
  requested: readonly string[],
  validStageIds: readonly string[],
): void {
  const validSet = new Set(validStageIds);
  for (const id of requested) {
    if (!validSet.has(id)) {
      throw new Error(`Unknown stage '${id}'. Available stages: ${validStageIds.join(', ')}`);
    }
  }
}

/**
 * Evaluates hard invariant violations for `--strict` CI gating.
 */
export function evaluateStrictViolations(report: EraReport): StrictViolation[] {
  const issues: StrictViolation[] = [];

  for (const st of report.stages) {
    if (st.sightlines.violationCount > 0) {
      issues.push({
        scope: `stage:${st.stageId}`,
        metric: 'blind_crest_sightline',
        count: st.sightlines.violationCount,
        detail: `${st.sightlines.violationCount} target(s) had t_vis < 0.85s (min=${fmtNum(st.sightlines.minVisibleLeadSec, 2)}s)`,
      });
    }
    if (st.pinchWalls.impassableWalls > 0) {
      issues.push({
        scope: `stage:${st.stageId}`,
        metric: 'impassable_wall',
        count: st.pinchWalls.impassableWalls,
        detail: `${st.pinchWalls.impassableWalls} impassable wall cross-section(s) (<3.2m max open gap)`,
      });
    }
    if (st.pinchWalls.safeXPinchWalls > 0) {
      issues.push({
        scope: `stage:${st.stageId}`,
        metric: 'safeX_pinch_wall',
        count: st.pinchWalls.safeXPinchWalls,
        detail: `${st.pinchWalls.safeXPinchWalls} pairwise lethal pinch(es) straddling safeX (<3.2m gap)`,
      });
    }
    if (st.pinchWalls.safeXEnvelopeViolations > 0) {
      issues.push({
        scope: `stage:${st.stageId}`,
        metric: 'safeX_envelope',
        count: st.pinchWalls.safeXEnvelopeViolations,
        detail: `${st.pinchWalls.safeXEnvelopeViolations} lethal blocker(s) intruding into 3.2m safeX envelope`,
      });
    }
    if (st.pinchWalls.unreachablePresents > 0) {
      issues.push({
        scope: `stage:${st.stageId}`,
        metric: 'unreachable_present',
        count: st.pinchWalls.unreachablePresents,
        detail: `${st.pinchWalls.unreachablePresents} unreachable present(s)`,
      });
    }
  }

  for (const lvl of report.campaign) {
    const scope = `campaign:L${lvl.levelNumber}`;
    if (lvl.sightlineViolations > 0) {
      issues.push({
        scope,
        metric: 'blind_crest_sightline',
        count: lvl.sightlineViolations,
        detail: `${lvl.sightlineViolations} target(s) had t_vis < 0.85s (min=${fmtNum(lvl.sightlineMinLeadSec, 2)}s)`,
      });
    }
    if (lvl.impassableWalls > 0) {
      issues.push({
        scope,
        metric: 'impassable_wall',
        count: lvl.impassableWalls,
        detail: `${lvl.impassableWalls} impassable wall cross-section(s)`,
      });
    }
    if (lvl.safeXPinchWalls > 0) {
      issues.push({
        scope,
        metric: 'safeX_pinch_wall',
        count: lvl.safeXPinchWalls,
        detail: `${lvl.safeXPinchWalls} safeX pinch wall(s)`,
      });
    }
    if (lvl.safeXEnvelopeViolations > 0) {
      issues.push({
        scope,
        metric: 'safeX_envelope',
        count: lvl.safeXEnvelopeViolations,
        detail: `${lvl.safeXEnvelopeViolations} safeX envelope violation(s)`,
      });
    }
    if (lvl.unreachablePresents > 0) {
      issues.push({
        scope,
        metric: 'unreachable_present',
        count: lvl.unreachablePresents,
        detail: `${lvl.unreachablePresents} unreachable present(s)`,
      });
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// ASCII Table Formatter
// ---------------------------------------------------------------------------

function fmtNum(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return value.toFixed(digits);
}

function fmtPct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return `${(value * 100).toFixed(digits)}%`;
}

function renderAsciiTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  rightAlignCols?: ReadonlySet<number>,
): string {
  const widths = headers.map((h) => h.length);
  for (const row of rows) {
    for (let c = 0; c < headers.length; c++) {
      const cell = row[c] ?? '';
      if (cell.length > widths[c]!) widths[c] = cell.length;
    }
  }

  const formatRow = (cols: readonly string[]): string =>
    cols
      .map((cell, c) => {
        const w = widths[c]!;
        return rightAlignCols?.has(c) ? cell.padStart(w) : cell.padEnd(w);
      })
      .join('  ');

  const divider = widths.map((w) => '-'.repeat(w)).join('  ');
  const lines = [formatRow(headers), divider, ...rows.map(formatRow)];
  return lines.join('\n');
}

function formatStageOverviewTable(stages: readonly StageEraSummary[]): string {
  const headers = [
    'Stage',
    'Segs',
    'Pitch',
    'HalfW',
    'SafeMin',
    'SafeP5',
    'NavW%',
    'Curv/km',
    'Rev/km',
    'Haz/km',
    'Pres/km',
    'Deliv/km',
  ];
  const rows = stages.map((s) => [
    s.stageId,
    String(s.segmentsEvaluated),
    `${fmtNum(s.meanPitchDeg, 1)}°`,
    `${fmtNum(s.meanHalfWidthM, 1)}m`,
    `${fmtNum(s.leniency.safeXClearanceMinM, 2)}m`,
    `${fmtNum(s.leniency.safeXClearanceP5M, 2)}m`,
    fmtPct(s.leniency.navigableCorridorWidthFrac, 1),
    fmtNum(s.linearity.curvatureIntegralPerKm, 2),
    fmtNum(s.linearity.yawReversalsPerKm, 1),
    fmtNum(s.spacing.hazards.countPerKm, 1),
    fmtNum(s.spacing.presents.countPerKm, 1),
    fmtNum(s.spacing.deliveryZones.countPerKm, 1),
  ]);
  return renderAsciiTable(headers, rows, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
}

function formatSpacingGiniTable(stages: readonly StageEraSummary[]): string {
  const headers = [
    'Stage',
    'Haz Gap/Gini',
    'Pres Gap/Gini',
    'Ramp/km (Gini)',
    'Slalom/km (Gini)',
    'Deliv Gap/Gini',
    'Bear/km',
  ];
  const rows = stages.map((s) => [
    s.stageId,
    `${fmtNum(s.spacing.hazards.meanGapM, 1)}m / ${fmtNum(s.spacing.hazards.gini, 2)}`,
    `${fmtNum(s.spacing.presents.meanGapM, 1)}m / ${fmtNum(s.spacing.presents.gini, 2)}`,
    `${fmtNum(s.spacing.ramps.countPerKm, 1)} (${fmtNum(s.spacing.ramps.gini, 2)})`,
    `${fmtNum(s.spacing.slalomGates.countPerKm, 1)} (${fmtNum(s.spacing.slalomGates.gini, 2)})`,
    `${fmtNum(s.spacing.deliveryZones.meanGapM, 0)}m / ${fmtNum(s.spacing.deliveryZones.gini, 2)}`,
    fmtNum(s.creaturesPerKm, 1),
  ]);
  return renderAsciiTable(headers, rows, new Set([1, 2, 3, 4, 5, 6]));
}

function formatFeaturesTable(stages: readonly StageEraSummary[]): string {
  // Dynamically discover all observed Tier-1 macro keys across stages (zero hardcoded feature names)
  const keySet = new Set<string>();
  for (const s of stages) {
    for (const k of Object.keys(s.features.tier1Frequencies)) {
      keySet.add(k);
    }
  }
  const featureKeys = [...keySet].sort((a, b) => {
    if (a === 'none') return -1;
    if (b === 'none') return 1;
    return a.localeCompare(b);
  });

  const headers = [
    'Stage',
    ...featureKeys,
    'Berm%',
    'T1Rep%',
    'NonNoneRep%',
    'MaxStrk',
  ];
  const rightCols = new Set<number>();
  for (let c = 1; c < headers.length; c++) rightCols.add(c);

  const rows = stages.map((s) => [
    s.stageId,
    ...featureKeys.map((k) => fmtPct(s.features.tier1Frequencies[k] ?? 0, 0)),
    fmtPct(s.features.tier3BankedBermRate, 0),
    fmtPct(s.features.tier1RepeatRate, 0),
    fmtPct(s.features.tier1NonNoneRepeatRate, 0),
    String(s.features.tier1MaxNonNoneStreak),
  ]);
  return renderAsciiTable(headers, rows, rightCols);
}

function formatForkContrastTable(stages: readonly StageEraSummary[]): string {
  const headers = [
    'Stage',
    'Forks',
    'Distinct%',
    'Brth/Int%',
    'ΔHaz/km',
    'ΔPres/km',
    'ΔPts/km',
    'ΔPitch°',
  ];
  const rows = stages.map((s) => [
    s.stageId,
    String(s.forkContrast.forkCount),
    fmtPct(s.forkContrast.distinctStageRate, 0),
    fmtPct(s.forkContrast.breatherVsIntenseRate, 0),
    fmtNum(s.forkContrast.meanDeltaHazardPerKm, 1),
    fmtNum(s.forkContrast.meanDeltaPresentPerKm, 1),
    fmtNum(s.forkContrast.meanDeltaRewardPointsPerKm, 0),
    `${fmtNum(s.forkContrast.meanDeltaPitchDeg, 1)}°`,
  ]);
  return renderAsciiTable(headers, rows, new Set([1, 2, 3, 4, 5, 6, 7]));
}

function formatValidatorsTable(stages: readonly StageEraSummary[]): string {
  const headers = [
    'Stage',
    'Targets',
    'tVisMin',
    'tVisP5',
    'tVisMed',
    '<0.85s',
    'SafeEnv',
    'PinchW',
    'ImpWall',
    'UnreachP',
  ];
  const rows = stages.map((s) => [
    s.stageId,
    String(s.sightlines.targetsChecked),
    `${fmtNum(s.sightlines.minVisibleLeadSec, 2)}s`,
    `${fmtNum(s.sightlines.p5VisibleLeadSec, 2)}s`,
    `${fmtNum(s.sightlines.medianVisibleLeadSec, 2)}s`,
    String(s.sightlines.violationCount),
    String(s.pinchWalls.safeXEnvelopeViolations),
    String(s.pinchWalls.safeXPinchWalls),
    String(s.pinchWalls.impassableWalls),
    String(s.pinchWalls.unreachablePresents),
  ]);
  return renderAsciiTable(headers, rows, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]));
}

function formatCampaignTable(levels: readonly CampaignLevelEraSummary[]): string {
  const headers = [
    'Lvl',
    'Band',
    'Depth',
    'Course',
    'Cruise/Clk',
    'Pitch',
    'HalfW',
    'Haz/km',
    'tVisMin/P5',
    '<0.85s',
    'Pinch/Wall/Unr',
  ];
  const rows = levels.map((l) => [
    `L${l.levelNumber}`,
    l.band,
    String(l.treeDepth),
    `${fmtNum(l.meanCourseLengthM, 0)}m`,
    `${fmtNum(l.meanEstimatedCruiseTimeSec, 1)}/${l.clockLimitSec}s`,
    `${fmtNum(l.meanPitchDeg, 1)}°`,
    `${fmtNum(l.meanHalfWidthM, 1)}m`,
    fmtNum(l.hazardsPerKm, 1),
    `${fmtNum(l.sightlineMinLeadSec, 2)}/${fmtNum(l.sightlineP5LeadSec, 2)}s`,
    String(l.sightlineViolations),
    `${l.safeXPinchWalls}/${l.impassableWalls}/${l.unreachablePresents}`,
  ]);
  return renderAsciiTable(headers, rows, new Set([2, 3, 4, 5, 6, 7, 8, 9, 10]));
}

function formatSmoothnessTable(smoothness: readonly StageSmoothnessSummary[]): string {
  const headers = [
    'Stage',
    'Knob (±10%)',
    'Max|S|',
    'Pitch',
    'HalfW',
    'Haz/km',
    'Ramp/km',
    'Slal/km',
    'NavW%',
    'tVisP5',
  ];
  const rows: string[][] = [];
  for (const st of smoothness) {
    for (const k of st.knobs) {
      const byMetric = new Map(k.metrics.map((m) => [m.metric, m.normalizedSensitivity]));
      const fS = (name: string): string => {
        const v = byMetric.get(name);
        if (v === undefined || !Number.isFinite(v)) return 'n/a';
        const sign = v >= 0 ? '+' : '';
        return `${sign}${v.toFixed(2)}`;
      };
      rows.push([
        st.stageId,
        k.knob,
        fmtNum(k.maxAbsSensitivity, 2),
        fS('meanPitchDeg'),
        fS('meanHalfWidthM'),
        fS('hazardsPerKm'),
        fS('rampsPerKm'),
        fS('slalomGatesPerKm'),
        fS('navigableWidthFrac'),
        fS('p5VisibleLeadSec'),
      ]);
    }
  }
  return renderAsciiTable(headers, rows, new Set([2, 3, 4, 5, 6, 7, 8, 9]));
}

/**
 * Formats an `EraReport` into crisp aligned CLI summary tables.
 */
export function formatEraReport(
  report: EraReport,
  strictViolations?: readonly StrictViolation[],
): string {
  const sections: string[] = [];

  sections.push(
    `=== SkiGame PCG ERA Report (seeds=${report.config.seeds}, stages=${report.stages.length}, pacing=${report.config.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE}, elapsed=${(report.elapsedMs / 1000).toFixed(2)}s) ===`,
  );

  sections.push('\n[1] Expressive Range — Leniency & Linearity\n' + formatStageOverviewTable(report.stages));
  sections.push('\n[2] Entity Spacing & Gini Clustering (0=uniform, 1=clustered)\n' + formatSpacingGiniTable(report.stages));
  sections.push('\n[3] Realized Tier-1 & Tier-3 Features & Back-to-Back Repeat Rate\n' + formatFeaturesTable(report.stages));
  sections.push('\n[4] Fork Contrast (nextLeft vs nextRight)\n' + formatForkContrastTable(report.stages));
  sections.push('\n[5] AASHTO Blind-Crest Sightlines & Swept-Corridor Pinch-Wall Detector\n' + formatValidatorsTable(report.stages));

  if (report.campaign.length > 0) {
    sections.push(
      `\n[6] Campaign Progression (seeds=${report.config.campaignSeeds}, levels=${report.campaign.length})\n` +
        formatCampaignTable(report.campaign),
    );
  }

  if (report.smoothness.length > 0) {
    sections.push(
      `\n[7] Danesh Parameter Smoothness — Normalized Elasticity Δmetric/Δparam (seeds=${report.config.smoothnessSeeds})\n` +
        formatSmoothnessTable(report.smoothness),
    );
  }

  if (strictViolations !== undefined) {
    if (strictViolations.length === 0) {
      sections.push('\n[STRICT] PASS — 0 hard sightline, pinch-wall, or unreachable-present violations.');
    } else {
      const lines = strictViolations.map(
        (v) => `  - [${v.scope}] ${v.metric}: ${v.detail}`,
      );
      sections.push(
        `\n[STRICT] FAIL — ${strictViolations.length} invariant category violation(s):\n${lines.join('\n')}`,
      );
    }
  }

  return sections.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Node v24 Native Vite In-Memory Bundle + Worker-Thread Parallel Execution
// ---------------------------------------------------------------------------

interface ParallelTask {
  readonly kind: 'stage' | 'campaign' | 'smoothness';
  readonly index: number;
  readonly stageId?: string;
  readonly levelNumber?: number;
  readonly seeds: number;
  readonly baseSeed: number;
  readonly pacing: PacingExperimentMode;
}

interface WorkerResponse {
  readonly kind: ParallelTask['kind'];
  readonly index: number;
  readonly result?: StageEraSummary | CampaignLevelEraSummary | StageSmoothnessSummary;
  readonly error?: string;
}

const WORKER_BOOTSTRAP_CODE = `
import { parentPort, workerData } from 'node:worker_threads';
const mod = await import(workerData.bundleDataUrl);
const levelsByNum = new Map(
  mod.getAvailableCampaignLevels().map((lvl) => [lvl.levelNumber, lvl]),
);
parentPort.on('message', (task) => {
  try {
    let result;
    if (task.kind === 'stage') {
      result = mod.runStageEra(task.stageId, { seeds: task.seeds, baseSeed: task.baseSeed, pacing: task.pacing });
    } else if (task.kind === 'campaign') {
      const levelDef = levelsByNum.get(task.levelNumber);
      if (!levelDef) throw new Error('Unknown campaign level ' + task.levelNumber);
      result = mod.runCampaignLevelEra(levelDef, { seeds: task.seeds, baseSeed: task.baseSeed, pacing: task.pacing });
    } else if (task.kind === 'smoothness') {
      result = mod.runDaneshSmoothness(task.stageId, { seeds: task.seeds, baseSeed: task.baseSeed, pacing: task.pacing });
    } else {
      throw new Error('Unknown worker task kind: ' + task.kind);
    }
    parentPort.postMessage({ kind: task.kind, index: task.index, result });
  } catch (err) {
    parentPort.postMessage({
      kind: task.kind,
      index: task.index,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
`;

async function runTasksInWorkerPool(
  bundleDataUrl: string,
  tasks: readonly ParallelTask[],
  maxWorkers: number,
): Promise<readonly WorkerResponse[]> {
  const workerCount = Math.max(1, Math.min(maxWorkers, tasks.length));
  const responses: WorkerResponse[] = new Array(tasks.length);
  let nextTaskIdx = 0;
  let completed = 0;
  let settled = false;

  return new Promise<readonly WorkerResponse[]>((resolve, reject) => {
    const workers: Worker[] = [];

    const cleanup = (): void => {
      for (const w of workers) {
        void w.terminate();
      }
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const dispatchNext = (worker: Worker, taskPosMap: Map<Worker, number>): void => {
      if (settled || nextTaskIdx >= tasks.length) return;
      const pos = nextTaskIdx++;
      taskPosMap.set(worker, pos);
      worker.postMessage(tasks[pos]!);
    };

    const taskPosMap = new Map<Worker, number>();

    for (let i = 0; i < workerCount; i++) {
      const worker = new Worker(WORKER_BOOTSTRAP_CODE, {
        eval: true,
        workerData: { bundleDataUrl },
      });
      workers.push(worker);

      worker.on('message', (msg: WorkerResponse) => {
        if (settled) return;
        if (msg.error !== undefined) {
          fail(new Error(msg.error));
          return;
        }
        const pos = taskPosMap.get(worker);
        if (pos !== undefined) {
          responses[pos] = msg;
        }
        completed++;
        if (completed >= tasks.length) {
          settled = true;
          cleanup();
          resolve(responses);
          return;
        }
        dispatchNext(worker, taskPosMap);
      });

      worker.on('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });

      worker.on('exit', (code) => {
        if (!settled && code !== 0) {
          fail(new Error(`ERA worker exited prematurely with code ${code}`));
        }
      });

      dispatchNext(worker, taskPosMap);
    }
  });
}

/**
 * Compiles `scripts/lib/eraMetrics.ts` + its extensionless `src/` imports into an in-memory
 * zero-proxy native ESM module via Vite's `build({ write: false })`, enabling both fast
 * single-threaded loading and deterministic `worker_threads` parallelization across stages.
 */
export async function loadEraMetricsViaVite(): Promise<{
  readonly module: EraMetricsModule;
  readonly bundleDataUrl: string;
  readonly close: () => Promise<void>;
}> {
  const { build } = await import('vite');
  const buildOutput = await build({
    root: REPO_ROOT,
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      ssr: 'scripts/lib/eraMetrics.ts',
      rollupOptions: {
        output: {
          format: 'es',
          inlineDynamicImports: true,
        },
      },
    },
  });

  const firstOutput = Array.isArray(buildOutput) ? buildOutput[0] : buildOutput;
  if (!firstOutput || !('output' in firstOutput)) {
    throw new Error('Failed to bundle scripts/lib/eraMetrics.ts via Vite');
  }
  const chunk = firstOutput.output.find((item) => item.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') {
    throw new Error('Vite build produced no ESM chunk for scripts/lib/eraMetrics.ts');
  }

  const bundleDataUrl =
    'data:text/javascript;base64,' + Buffer.from(chunk.code, 'utf8').toString('base64');
  const mod = (await import(bundleDataUrl)) as EraMetricsModule;
  return {
    module: mod,
    bundleDataUrl,
    close: async () => {},
  };
}

async function runEraReportParallel(
  mod: EraMetricsModule,
  bundleDataUrl: string,
  options: EraReportOptions,
): Promise<EraReport> {
  const startMs = performance.now();
  const seeds = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? 2026;
  const stageIds =
    options.stages && options.stages.length > 0 ? options.stages : mod.getAvailableStageIds();
  const includeCampaign = Boolean(options.includeCampaign);
  const includeSmoothness = Boolean(options.includeSmoothness);
  const pacing: PacingExperimentMode = options.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;
  const smoothnessSeeds = Math.max(1, Math.trunc(options.smoothnessSeeds ?? Math.min(seeds, 20)));
  const campaignSeeds = Math.max(1, Math.trunc(options.campaignSeeds ?? Math.min(seeds, 20)));

  const tasks: ParallelTask[] = [];
  for (let i = 0; i < stageIds.length; i++) {
    tasks.push({ kind: 'stage', index: i, stageId: stageIds[i]!, seeds, baseSeed, pacing });
  }
  const campaignLevels = includeCampaign ? (mod.getAvailableCampaignLevels?.() ?? []) : [];
  for (let i = 0; i < campaignLevels.length; i++) {
    tasks.push({
      kind: 'campaign',
      index: i,
      levelNumber: campaignLevels[i]!.levelNumber,
      seeds: campaignSeeds,
      baseSeed,
      pacing,
    });
  }
  if (includeSmoothness) {
    for (let i = 0; i < stageIds.length; i++) {
      tasks.push({
        kind: 'smoothness',
        index: i,
        stageId: stageIds[i]!,
        seeds: smoothnessSeeds,
        baseSeed,
        pacing,
      });
    }
  }

  const maxWorkers = Math.min(os.availableParallelism(), 6);
  if (tasks.length <= 1 || maxWorkers <= 1) {
    return mod.runEraReport(options);
  }

  const responses = await runTasksInWorkerPool(bundleDataUrl, tasks, maxWorkers);
  const stages: StageEraSummary[] = new Array(stageIds.length);
  const campaign: CampaignLevelEraSummary[] = new Array(campaignLevels.length);
  const smoothness: StageSmoothnessSummary[] = new Array(includeSmoothness ? stageIds.length : 0);

  for (let i = 0; i < responses.length; i++) {
    const res = responses[i]!;
    if (res.kind === 'stage') {
      stages[res.index] = res.result as StageEraSummary;
    } else if (res.kind === 'campaign') {
      campaign[res.index] = res.result as CampaignLevelEraSummary;
    } else if (res.kind === 'smoothness') {
      smoothness[res.index] = res.result as StageSmoothnessSummary;
    }
  }

  return {
    generatedAtIso: new Date().toISOString(),
    elapsedMs: performance.now() - startMs,
    config: {
      seeds,
      baseSeed,
      stages: [...stageIds],
      includeCampaign,
      includeSmoothness,
      smoothnessSeeds,
      campaignSeeds,
      pacing,
    },
    stages,
    campaign,
    smoothness,
  };
}

export async function runEraCli(
  argv: readonly string[],
  deps?: Partial<EraCliDeps>,
): Promise<number> {
  const writeStdout = deps?.writeStdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr = deps?.writeStderr ?? ((s: string) => process.stderr.write(s));
  const customLoadModule = deps?.loadModule;

  let args: EraCliArgs;
  try {
    args = parseEraCliArgs(argv);
  } catch (err) {
    writeStderr(`[eraReport] Error: ${(err as Error).message}\n`);
    return 1;
  }

  if (args.help) {
    writeStdout(ERA_USAGE_TEXT);
    return 0;
  }

  let loaded:
    | {
        readonly module: EraMetricsModule;
        readonly bundleDataUrl?: string;
        readonly close: () => Promise<void>;
      }
    | undefined;
  try {
    loaded = customLoadModule ? await customLoadModule() : await loadEraMetricsViaVite();
    const validStageIds = loaded.module.getAvailableStageIds();
    if (!args.allStages) {
      validateStageIds(args.stages, validStageIds);
    }

    const reportOptions: EraReportOptions = {
      seeds: args.seeds,
      stages: args.allStages ? validStageIds : args.stages,
      includeCampaign: args.campaign,
      includeSmoothness: args.smoothness,
      pacing: args.pacing,
    };

    const report =
      !customLoadModule && loaded.bundleDataUrl !== undefined
        ? await runEraReportParallel(loaded.module, loaded.bundleDataUrl, reportOptions)
        : loaded.module.runEraReport(reportOptions);

    const strictViolations = args.strict ? evaluateStrictViolations(report) : undefined;
    writeStdout(formatEraReport(report, strictViolations));

    if (args.jsonPath !== undefined) {
      const resolved = path.resolve(args.jsonPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
      writeStdout(`Wrote JSON report -> ${args.jsonPath}\n`);
    }

    if (args.strict && strictViolations && strictViolations.length > 0) {
      return 1;
    }
    return 0;
  } catch (err) {
    writeStderr(`[eraReport] Error: ${(err as Error).message}\n`);
    return 1;
  } finally {
    await loaded?.close();
  }
}

const isCliMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliMain) {
  void runEraCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) {
      process.exit(code);
    }
  });
}
