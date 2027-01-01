import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { parseStrictCliArgs } from './importSpriteStrip.ts';
import type {
  CalibrationProfileSummary,
  ChapterCalibrationReport,
  ClockCalibrationSuiteReport,
  TimeBonusTuple,
  TupleComparisonRow,
} from './lib/clockCalibration.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type CalibrateClocksMode = 'audit' | 'suggest';

export interface CalibrateClocksCliArgs {
  readonly help: boolean;
  readonly mode: CalibrateClocksMode;
  readonly allLevels: boolean;
  readonly levels: readonly number[];
  readonly seeds: number;
  readonly timeBonus?: TimeBonusTuple;
  readonly strict: boolean;
  readonly jsonPath?: string;
}

const CALIBRATE_CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  mode: { type: 'string' },
  levels: { type: 'string' },
  seeds: { type: 'string' },
  'time-bonus': { type: 'string' },
  strict: { type: 'boolean' },
  json: { type: 'string' },
} as const;

const CALIBRATE_VALUE_FLAGS = new Set(
  Object.entries(CALIBRATE_CLI_OPTIONS)
    .filter(([, cfg]) => cfg.type === 'string')
    .map(([name]) => `--${name}`),
);

const CALIBRATE_NEG_NUMERIC_FLAGS = new Set(['--seeds', '--levels', '--time-bonus']);

export const CALIBRATE_CLOCKS_USAGE = `Usage: node scripts/calibrateClocks.ts [options]

Calibrates and audits campaign daylight budgets (clockLimitSec) and present time bonuses.

Options:
  --mode <audit|suggest>           audit = closed-loop PASS/FAIL; suggest = unconstrained solve (default: audit)
  --levels <csv|all>               Campaign chapters to run, e.g. 1,2,3 or all (default: all)
  --seeds <n>                      Deterministic seeds per (chapter, profile) (default: 5)
  --time-bonus <c,u,cl,r,d>        Candidate 5-tier timeBonusSec tuple (integers >= 1)
  --strict                         Exit non-zero if any chapter fails its acceptance envelope
  --json <path>                    Write full structured JSON report to <path>
  -h, --help                       Show this help message
`;

function parseStrictPositiveInt(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flag} value '${raw}': expected a positive integer`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${flag} value '${raw}': expected an integer >= 1`);
  }
  return value;
}

function parseLevelsArg(raw: string | undefined): {
  readonly allLevels: boolean;
  readonly levels: readonly number[];
} {
  if (raw === undefined) {
    return { allLevels: true, levels: [] };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('Missing value for --levels');
  }
  if (trimmed.toLowerCase() === 'all') {
    return { allLevels: true, levels: [] };
  }
  const out: number[] = [];
  const seen = new Set<number>();
  for (const token of trimmed.split(',')) {
    const clean = token.trim();
    if (clean.length === 0) {
      throw new Error(`Invalid --levels value '${raw}': empty item in list`);
    }
    if (clean.toLowerCase() === 'all') {
      return { allLevels: true, levels: [] };
    }
    const lvl = parseStrictPositiveInt(clean, '--levels');
    if (!seen.has(lvl)) {
      seen.add(lvl);
      out.push(lvl);
    }
  }
  if (out.length === 0) {
    throw new Error(`Invalid --levels value '${raw}': expected level numbers or 'all'`);
  }
  return { allLevels: false, levels: out };
}

function parseTimeBonusArg(raw: string | undefined): TimeBonusTuple | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('Missing value for --time-bonus');
  }
  const parts = trimmed.split(',').map((s) => s.trim());
  if (parts.length !== 5) {
    throw new Error(
      `Invalid --time-bonus value '${raw}': expected 5 comma-separated positive integers`,
    );
  }
  const nums = parts.map((p) => parseStrictPositiveInt(p, '--time-bonus'));
  for (let i = 1; i < nums.length; i++) {
    if (nums[i]! <= nums[i - 1]!) {
      throw new Error(
        `Invalid --time-bonus value '${raw}': values must be strictly increasing`,
      );
    }
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!];
}

export function parseCalibrateClocksCliArgs(
  argv: readonly string[],
): CalibrateClocksCliArgs {
  const values = parseStrictCliArgs(argv, CALIBRATE_CLI_OPTIONS, {
    valueFlags: CALIBRATE_VALUE_FLAGS,
    allowNegativeNumericFlags: CALIBRATE_NEG_NUMERIC_FLAGS,
    formatUnknown: (detail) => `Unknown CLI option '${detail}'`,
  });

  const help = Boolean(values.help);
  let mode: CalibrateClocksMode = 'audit';
  if (values.mode !== undefined) {
    const m = values.mode.trim().toLowerCase();
    if (m !== 'audit' && m !== 'suggest') {
      throw new Error(`Invalid --mode '${values.mode}', expected audit|suggest`);
    }
    mode = m;
  }

  const { allLevels, levels } = parseLevelsArg(values.levels);
  const seeds =
    values.seeds !== undefined ? parseStrictPositiveInt(values.seeds, '--seeds') : 5;
  const timeBonus = parseTimeBonusArg(values['time-bonus']);
  const strict = Boolean(values.strict);

  let jsonPath: string | undefined;
  if (values.json !== undefined) {
    const trimmed = values.json.trim();
    if (trimmed.length === 0) {
      throw new Error('Missing value for --json');
    }
    jsonPath = trimmed;
  }

  return {
    help,
    mode,
    allLevels,
    levels,
    seeds,
    timeBonus,
    strict,
    jsonPath,
  };
}

function padLeft(text: string, width: number): string {
  return text.length >= width ? text : `${' '.repeat(width - text.length)}${text}`;
}

function padRight(text: string, width: number): string {
  return text.length >= width ? text : `${text}${' '.repeat(width - text.length)}`;
}

interface TableColumn<T> {
  readonly header: string;
  readonly align: 'left' | 'right';
  readonly value: (row: T) => string;
}

function renderAsciiTable<T>(
  columns: readonly TableColumn<T>[],
  rows: readonly T[],
): string {
  const widths = columns.map((col) => {
    let w = col.header.length;
    for (let i = 0; i < rows.length; i++) {
      const len = col.value(rows[i]!).length;
      if (len > w) w = len;
    }
    return w;
  });
  const formatRow = (cells: readonly string[]): string =>
    cells
      .map((cell, idx) =>
        columns[idx]!.align === 'right'
          ? padLeft(cell, widths[idx]!)
          : padRight(cell, widths[idx]!),
      )
      .join('  ');

  const lines: string[] = [
    formatRow(columns.map((c) => c.header)),
    widths.map((w) => '-'.repeat(w)).join('  '),
  ];
  for (let i = 0; i < rows.length; i++) {
    lines.push(formatRow(columns.map((c) => c.value(rows[i]!))));
  }
  return lines.join('\n');
}

function fmtPct(frac: number): string {
  return `${(frac * 100).toFixed(0)}%`;
}

function fmtSec(val: number): string {
  return Number.isFinite(val) ? val.toFixed(1) : 'INF';
}

function formatChapterSection(
  ch: ChapterCalibrationReport,
  mode: CalibrateClocksMode,
): string {
  const out: string[] = [];
  const status =
    mode === 'audit' ? (ch.audit.passed ? 'PASS' : 'FAIL') : 'SUGGEST';
  out.push(
    `\n--- L${ch.levelNumber} ${ch.levelName} [${ch.band}/${ch.role}] skier=${ch.skierId} (${ch.skierMaxSpeedMps.toFixed(1)} m/s) clk=${ch.currentClockLimitSec}s [${status}] ---`,
  );
  const cols: TableColumn<CalibrationProfileSummary>[] = [
    { header: 'Profile', align: 'left', value: (r) => r.label },
    { header: 'Comp', align: 'right', value: (r) => fmtPct(r.completionRate) },
    { header: 'TO%', align: 'right', value: (r) => fmtPct(r.timeoutRate) },
    { header: 'Crv', align: 'right', value: (r) => String(r.crevasseFailCount) },
    { header: 'Time(s)', align: 'right', value: (r) => r.meanElapsedSec.toFixed(1) },
    {
      header: 'Spd/Max',
      align: 'right',
      value: (r) =>
        `${r.meanAvgSpeedMps.toFixed(1)} (${Math.round((r.meanAvgSpeedMps / Math.max(1, r.skierMaxSpeedMps)) * 100)}%)`,
    },
    { header: 'Wip', align: 'right', value: (r) => r.meanWipeouts.toFixed(1) },
    { header: 'HardF', align: 'right', value: (r) => fmtPct(r.hardForkShare) },
    { header: 'Ratio', align: 'right', value: (r) => fmtPct(r.meanScoreRatio) },
    { header: 'Stars', align: 'right', value: (r) => r.meanCompletedStars.toFixed(2) },
    { header: 'Deliv', align: 'right', value: (r) => r.meanDeliveredTotal.toFixed(1) },
    { header: 'Bonus(s)', align: 'right', value: (r) => r.meanRawBonusSec.toFixed(0) },
  ];
  if (mode === 'suggest') {
    cols.push(
      { header: 'MinP50', align: 'right', value: (r) => fmtSec(r.p50MinClockSec) },
      { header: 'MinP90', align: 'right', value: (r) => fmtSec(r.p90MinClockSec) },
      { header: 'MinMax', align: 'right', value: (r) => fmtSec(r.maxMinClockSec) },
    );
  } else {
    cols.push(
      { header: 'MedMrg', align: 'right', value: (r) => r.medianClockMarginSec.toFixed(1) },
      { header: 'Clk%', align: 'right', value: (r) => fmtPct(r.meanClockRemainingFrac) },
    );
  }
  out.push(renderAsciiTable(cols, ch.profiles));
  if (ch.tupleComparisons && ch.tupleComparisons.length > 0) {
    const fmtOpt = (v: number | null): string => (v === null ? '-' : fmtSec(v));
    const tCols: TableColumn<TupleComparisonRow>[] = [
      { header: 'Tuple', align: 'left', value: (r) => `[${r.tuple.join(',')}]` },
      { header: 'Rec', align: 'right', value: (r) => `${r.recommendation.recommendedClockLimitSec}s` },
      { header: 'Gap', align: 'right', value: (r) => fmtOpt(r.recommendation.separationGapSec) },
      { header: 'Casual', align: 'right', value: (r) => fmtOpt(r.casualP50) },
      { header: 'Mid', align: 'right', value: (r) => fmtOpt(r.bandMidP50) },
      { header: 'Skl50/90', align: 'right', value: (r) => `${fmtOpt(r.skilledP50)}/${fmtOpt(r.skilledP90)}` },
      { header: 'Mst50', align: 'right', value: (r) => fmtOpt(r.masterP50) },
      { header: 'cfEasy', align: 'right', value: (r) => fmtOpt(r.cfEasyP50) },
      { header: 'cfSlow', align: 'right', value: (r) => fmtOpt(r.cfSlowP50) },
      { header: 'cfLow', align: 'right', value: (r) => fmtOpt(r.cfLowP50) },
      { header: 'cfWip', align: 'right', value: (r) => fmtOpt(r.cfWipP50) },
    ];
    out.push('  Multi-tuple MinP50 comparison:');
    out.push(renderAsciiTable(tCols, ch.tupleComparisons));
  } else if (ch.recommendation) {
    const rec = ch.recommendation;
    const cfStr =
      rec.counterfactualCeilSec !== null
        ? ` | cfCeil=${fmtSec(rec.counterfactualCeilSec)}s | gap=${rec.separationGapSec !== null ? rec.separationGapSec.toFixed(1) : 'n/a'}s`
        : '';
    out.push(
      `  -> Recommended clockLimitSec: ${rec.recommendedClockLimitSec}s (passAnchor=${fmtSec(rec.passAnchorSec)}s${cfStr})`,
    );
  }
  if (!ch.audit.passed) {
    for (const f of ch.audit.failures) {
      out.push(`  [FAIL] ${f}`);
    }
  }
  return out.join('\n');
}

export function formatClockCalibrationReport(report: ClockCalibrationSuiteReport): string {
  const out: string[] = [];
  out.push('=== SkiGame Campaign Clock Calibration Report ===');
  out.push(
    `Mode: ${report.mode} | timeBonusSec: [${report.timeBonusTuple.join(',')}] | Levels: ${report.levels.map((l) => `L${l}`).join(',')} | Seeds: ${report.seeds.length} (${report.seeds.join(',')})`,
  );
  const joltStr =
    report.joltMemoryDeltaBytes !== null
      ? `${report.joltMemoryDeltaBytes} B delta (active slots=${report.joltActiveWorldSlotsAfter ?? 0})`
      : 'n/a';
  out.push(`Wall: ${(report.wallTimeMs / 1000).toFixed(2)}s | Jolt WASM: ${joltStr}`);

  for (const ch of report.chapters) {
    out.push(formatChapterSection(ch, report.mode));
  }

  if (report.mode === 'audit') {
    const passedCount = report.chapters.filter((c) => c.audit.passed).length;
    out.push(
      `\nOverall Audit: ${report.allPassed ? 'PASS' : 'FAIL'} (${passedCount}/${report.chapters.length} chapters passed)`,
    );
  }
  return out.join('\n');
}

interface LoadedJoltRuntime {
  getFreeMemory(): number;
  getActiveWorldSlotCount(): number;
  dispose(): void;
}

interface JoltRuntimeModule {
  readonly JoltRuntime: new (jolt: unknown) => LoadedJoltRuntime;
  resolveDefaultPhysicsRuntime(): LoadedJoltRuntime | null;
  setDefaultPhysicsRuntime(runtime: LoadedJoltRuntime | null): void;
}

type ClockCalibrationModule = typeof import('./lib/clockCalibration.ts');

export async function runClockCalibrationViaViteSsr(
  args: CalibrateClocksCliArgs,
): Promise<ClockCalibrationSuiteReport> {
  const server = await createServer({
    configFile: false,
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
    optimizeDeps: {
      exclude: ['jolt-physics'],
    },
  });

  let runtime: LoadedJoltRuntime | null = null;
  let ownsRuntime = false;
  let joltRuntimeMod: JoltRuntimeModule | null = null;

  try {
    joltRuntimeMod = (await server.ssrLoadModule(
      '/src/sim/physics/joltRuntime.ts',
    )) as unknown as JoltRuntimeModule;

    runtime = joltRuntimeMod.resolveDefaultPhysicsRuntime();
    if (!runtime) {
      const joltInitMod = (await import('jolt-physics/wasm')) as {
        default: () => Promise<unknown>;
      };
      const jolt = await joltInitMod.default();
      runtime = new joltRuntimeMod.JoltRuntime(jolt);
      joltRuntimeMod.setDefaultPhysicsRuntime(runtime);
      ownsRuntime = true;
    }

    const calMod = (await server.ssrLoadModule(
      '/scripts/lib/clockCalibration.ts',
    )) as unknown as ClockCalibrationModule;

    const availableLevels = calMod.getAvailableCampaignLevelNumbers();
    const resolvedLevels = args.allLevels ? availableLevels : args.levels;
    const availableSet = new Set<number>(availableLevels);
    for (const lvl of resolvedLevels) {
      if (!availableSet.has(lvl)) {
        throw new Error(
          `Unknown campaign level ${lvl} (available: ${availableLevels.join(',')})`,
        );
      }
    }

    return calMod.runClockCalibrationSuite({
      mode: args.mode,
      levels: resolvedLevels,
      seeds: args.seeds,
      timeBonusTuple: args.timeBonus,
    });
  } finally {
    if (ownsRuntime && runtime) {
      joltRuntimeMod?.setDefaultPhysicsRuntime(null);
      runtime.dispose();
    }
    await server.close();
  }
}

export async function runCalibrateClocksCli(
  argv: readonly string[],
  io: {
    readonly log?: (msg: string) => void;
    readonly execute?: (args: CalibrateClocksCliArgs) => Promise<ClockCalibrationSuiteReport>;
  } = {},
): Promise<ClockCalibrationSuiteReport | null> {
  const log = io.log ?? ((msg: string) => console.log(msg));
  const parsed = parseCalibrateClocksCliArgs(argv);
  if (parsed.help) {
    log(CALIBRATE_CLOCKS_USAGE);
    return null;
  }

  const report = await (io.execute ?? runClockCalibrationViaViteSsr)(parsed);
  if (parsed.jsonPath) {
    const absPath = path.resolve(parsed.jsonPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  log(formatClockCalibrationReport(report));
  if (parsed.strict && parsed.mode === 'audit' && !report.allPassed) {
    process.exitCode = 1;
  }
  return report;
}

const isCliMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliMain) {
  void runCalibrateClocksCli(process.argv.slice(2)).catch((err) => {
    console.error(`[calibrate:clocks] Error: ${(err as Error).message}`);
    process.exit(1);
  });
}
