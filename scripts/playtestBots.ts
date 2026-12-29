import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  PACING_EXPERIMENT_MODES,
  resolvePacingExperimentMode,
  type PacingExperimentMode,
} from '../src/content/types.ts';
import { parseStrictCliArgs } from './importSpriteStrip.ts';
import type {
  ChapterPersonaSummaryRow,
  PersonaAggregateStats,
  PersonaId,
  PlaytestDiagnosticFlag,
  PlaytestSuiteReport,
} from './lib/playtestPersonas.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type PlaytestCliMode = 'campaign' | 'endless' | 'both';

const VALID_MODES: readonly PlaytestCliMode[] = ['campaign', 'endless', 'both'];
const VALID_PERSONAS: readonly PersonaId[] = ['novice', 'average', 'expert', 'greedy'];
const VALID_PERSONA_SET = new Set<string>(VALID_PERSONAS);

export interface PlaytestCliArgs {
  readonly help: boolean;
  readonly mode: PlaytestCliMode;
  readonly allLevels: boolean;
  readonly levels: readonly number[];
  readonly seeds: number;
  readonly allPersonas: boolean;
  readonly personas: readonly PersonaId[];
  readonly endlessKm: number;
  readonly pacing: PacingExperimentMode;
  readonly jsonPath?: string;
}

const PLAYTEST_CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  mode: { type: 'string' },
  levels: { type: 'string' },
  seeds: { type: 'string' },
  personas: { type: 'string' },
  'endless-km': { type: 'string' },
  pacing: { type: 'string' },
  json: { type: 'string' },
} as const;

const PLAYTEST_VALUE_FLAGS = new Set(
  Object.entries(PLAYTEST_CLI_OPTIONS)
    .filter(([, cfg]) => cfg.type === 'string')
    .map(([name]) => `--${name}`),
);

const PLAYTEST_NEG_NUMERIC_FLAGS = new Set(['--seeds', '--endless-km', '--levels']);

export const PLAYTEST_USAGE_TEXT = `Usage: node scripts/playtestBots.ts [options]

4-persona skill-tiered headless Jolt playtesting harness (novice, average, expert, greedy).

Options:
  --mode <campaign|endless|both>   Simulation mode to evaluate (default: campaign)
  --levels <csv|all>               Campaign chapters to run, e.g. 1,4,7,12 or all (default: all)
  --seeds <n>                      Deterministic seeds per (chapter, persona) (default: 3)
  --personas <csv|all>             Personas to run: novice,average,expert,greedy or all (default: all)
  --endless-km <n>                 Target distance in km for endless mode (default: 3)
  --pacing <mode>                  Pacing experiment mode: ${PACING_EXPERIMENT_MODES.join('|')} (default: ${DEFAULT_PACING_EXPERIMENT_MODE})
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

function parseStrictPositiveNumber(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`Missing value for ${flag}`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${flag} value '${raw}': expected a finite number > 0`);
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
  const tokens = trimmed.split(',');
  const out: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!.trim();
    if (token.length === 0) {
      throw new Error(`Invalid --levels value '${raw}': empty item in list`);
    }
    if (token.toLowerCase() === 'all') {
      return { allLevels: true, levels: [] };
    }
    const lvl = parseStrictPositiveInt(token, '--levels');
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

function parsePersonasArg(raw: string | undefined): {
  readonly allPersonas: boolean;
  readonly personas: readonly PersonaId[];
} {
  if (raw === undefined) {
    return { allPersonas: true, personas: [...VALID_PERSONAS] };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('Missing value for --personas');
  }
  if (trimmed.toLowerCase() === 'all') {
    return { allPersonas: true, personas: [...VALID_PERSONAS] };
  }
  const tokens = trimmed.split(',');
  const out: PersonaId[] = [];
  const seen = new Set<PersonaId>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!.trim().toLowerCase();
    if (token.length === 0) {
      throw new Error(`Invalid --personas value '${raw}': empty item in list`);
    }
    if (token === 'all') {
      return { allPersonas: true, personas: [...VALID_PERSONAS] };
    }
    if (!VALID_PERSONA_SET.has(token)) {
      throw new Error(
        `Unknown persona '${token}' in --personas (expected ${VALID_PERSONAS.join(', ')}, or all)`,
      );
    }
    const id = token as PersonaId;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  if (out.length === 0) {
    throw new Error(`Invalid --personas value '${raw}': expected persona list or 'all'`);
  }
  return { allPersonas: false, personas: out };
}

export function parsePlaytestCliArgs(argv: readonly string[]): PlaytestCliArgs {
  const values = parseStrictCliArgs(argv, PLAYTEST_CLI_OPTIONS, {
    valueFlags: PLAYTEST_VALUE_FLAGS,
    allowNegativeNumericFlags: PLAYTEST_NEG_NUMERIC_FLAGS,
    formatUnknown: (detail) => `Unknown CLI option '${detail}'`,
  });

  const help = Boolean(values.help);

  let mode: PlaytestCliMode = 'campaign';
  if (values.mode !== undefined) {
    const rawMode = values.mode.trim().toLowerCase();
    if (!(VALID_MODES as readonly string[]).includes(rawMode)) {
      throw new Error(
        `Invalid --mode '${values.mode}', expected ${VALID_MODES.join('|')}`,
      );
    }
    mode = rawMode as PlaytestCliMode;
  }

  const { allLevels, levels } = parseLevelsArg(values.levels);
  const seeds =
    values.seeds !== undefined ? parseStrictPositiveInt(values.seeds, '--seeds') : 3;
  const { allPersonas, personas } = parsePersonasArg(values.personas);
  const endlessKm =
    values['endless-km'] !== undefined
      ? parseStrictPositiveNumber(values['endless-km'], '--endless-km')
      : 3;

  let pacing: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE;
  if (values.pacing !== undefined) {
    const resolved = resolvePacingExperimentMode(values.pacing);
    if (resolved === null) {
      throw new Error(
        `Invalid --pacing '${values.pacing}', expected ${PACING_EXPERIMENT_MODES.join('|')}`,
      );
    }
    pacing = resolved;
  }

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
    allPersonas,
    personas,
    endlessKm,
    pacing,
    jsonPath,
  };
}

// ---------------------------------------------------------------------------
// Table & Report Formatting
// ---------------------------------------------------------------------------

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

  const lines: string[] = [];
  lines.push(formatRow(columns.map((c) => c.header)));
  lines.push(widths.map((w) => '-'.repeat(w)).join('  '));
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    lines.push(formatRow(columns.map((c) => c.value(row))));
  }
  return lines.join('\n');
}

function formatPct(frac: number): string {
  return `${(frac * 100).toFixed(0)}%`;
}

function formatChapterTable(rows: readonly ChapterPersonaSummaryRow[]): string {
  const columns: readonly TableColumn<ChapterPersonaSummaryRow>[] = [
    { header: 'Chapter', align: 'left', value: (r) => `L${r.levelNumber} ${r.levelName}` },
    { header: 'Persona', align: 'left', value: (r) => r.personaId },
    { header: 'Comp', align: 'right', value: (r) => formatPct(r.completionRate) },
    { header: 'Time(s)', align: 'right', value: (r) => r.meanElapsedSec.toFixed(1) },
    { header: 'Wipe/km', align: 'right', value: (r) => r.meanWipeoutsPerKm.toFixed(2) },
    { header: 'Score', align: 'right', value: (r) => Math.round(r.meanScore).toString() },
    { header: 'Ratio', align: 'right', value: (r) => formatPct(r.meanScoreRatio) },
    { header: 'Deliv', align: 'right', value: (r) => r.meanDeliveredTotal.toFixed(1) },
    { header: 'AvgSpd', align: 'right', value: (r) => r.meanAvgSpeedMps.toFixed(1) },
    { header: 'P95Spd', align: 'right', value: (r) => r.meanP95SpeedMps.toFixed(1) },
    { header: 'Air', align: 'right', value: (r) => formatPct(r.meanAirtimeFrac) },
    { header: 'Clock(s)', align: 'right', value: (r) => r.meanClockMarginSec.toFixed(1) },
    { header: 'Stall(s)', align: 'right', value: (r) => r.maxStallSec.toFixed(2) },
    { header: 'Jerk', align: 'right', value: (r) => r.maxCamPitchJerkRadS2.toFixed(1) },
    { header: 'Occl', align: 'right', value: (r) => String(r.maxCamOccludedTicks) },
  ];
  return renderAsciiTable(columns, rows);
}

function formatEndlessTable(rows: readonly PersonaAggregateStats[]): string {
  const columns: readonly TableColumn<PersonaAggregateStats>[] = [
    { header: 'Persona', align: 'left', value: (r) => r.personaId },
    { header: 'Comp', align: 'right', value: (r) => formatPct(r.completionRate) },
    { header: 'Dist(km)', align: 'right', value: (r) => (r.meanDistanceM / 1000).toFixed(2) },
    { header: 'Wipe/km', align: 'right', value: (r) => r.meanWipeoutsPerKm.toFixed(2) },
    { header: 'Score', align: 'right', value: (r) => Math.round(r.meanScore).toString() },
    { header: 'Deliv', align: 'right', value: (r) => r.meanDeliveredTotal.toFixed(1) },
    { header: 'AvgSpd', align: 'right', value: (r) => r.meanAvgSpeedMps.toFixed(1) },
    { header: 'P95Spd', align: 'right', value: (r) => r.meanP95SpeedMps.toFixed(1) },
    { header: 'Air', align: 'right', value: (r) => formatPct(r.meanAirtimeFrac) },
    { header: 'Stall(s)', align: 'right', value: (r) => r.maxStallSec.toFixed(2) },
    { header: 'Jerk', align: 'right', value: (r) => r.maxCamPitchJerkRadS2.toFixed(1) },
    { header: 'Occl', align: 'right', value: (r) => String(r.maxCamOccludedTicks) },
  ];
  return renderAsciiTable(columns, rows);
}

function formatRiskEvTable(
  rows: PlaytestSuiteReport['riskVsSafeEv']['personaComparison'],
): string {
  const columns: readonly TableColumn<(typeof rows)[number]>[] = [
    { header: 'Persona', align: 'left', value: (r) => r.personaId },
    { header: 'Comp', align: 'right', value: (r) => formatPct(r.completionRate) },
    { header: 'Score', align: 'right', value: (r) => Math.round(r.meanScore).toString() },
    { header: 'HiTier', align: 'right', value: (r) => r.meanHighTierGifts.toFixed(1) },
    { header: 'Spurs', align: 'right', value: (r) => r.meanSpursEntered.toFixed(2) },
    { header: 'IntFork', align: 'right', value: (r) => formatPct(r.intenseForkShare) },
    { header: 'Wipe/km', align: 'right', value: (r) => r.meanWipeoutsPerKm.toFixed(2) },
    { header: 'Drops', align: 'right', value: (r) => r.meanPresentsDropped.toFixed(1) },
  ];
  return renderAsciiTable(columns, rows);
}

function formatFlagLine(flag: PlaytestDiagnosticFlag): string {
  const tag = flag.severity === 'error' ? '[ERROR]' : '[WARN] ';
  return `  ${tag} (${flag.kind}) ${flag.message}`;
}

export function formatPlaytestReport(report: PlaytestSuiteReport): string {
  const out: string[] = [];
  const cfg = report.config;
  const levelsDesc =
    cfg.mode === 'endless'
      ? 'n/a'
      : cfg.levels.length > 0
        ? cfg.levels.map((l) => `L${l}`).join(',')
        : 'none';
  const joltMemStr =
    report.joltMemoryDeltaBytes !== null
      ? `${report.joltMemoryDeltaBytes} B delta (active slots=${report.joltActiveWorldSlotsAfter ?? 0})`
      : 'n/a';

  out.push('=== SkiGame Tier 2 Playtest Bots Report ===');
  out.push(
    `Mode: ${cfg.mode} | Pacing: ${cfg.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE} | Levels: ${levelsDesc} | Seeds: ${cfg.seeds.length} (${cfg.seeds.join(',')}) | Personas: ${cfg.personas.join(',')} | Endless: ${cfg.endlessKm} km`,
  );
  out.push(
    `Runs: ${report.runs.length} | Wall: ${(report.wallTimeMs / 1000).toFixed(2)}s | Jolt WASM: ${joltMemStr}`,
  );

  if (report.chapterSummary.length > 0) {
    out.push('');
    out.push('--- Campaign Chapter x Persona ---');
    out.push(formatChapterTable(report.chapterSummary));
  }

  if (report.endlessSummary.length > 0) {
    out.push('');
    out.push(`--- Endless Slopes (${cfg.endlessKm} km) x Persona ---`);
    out.push(formatEndlessTable(report.endlessSummary));
  }

  const ev = report.riskVsSafeEv;
  out.push('');
  out.push('--- Risk-vs-Safe Fork & Spur EV ---');
  out.push(
    `  Risky segments (intense/spurs): ${ev.riskySegments.pointsPer100m.toFixed(1)} pts/100m | ${ev.riskySegments.wipeoutsPerKm.toFixed(2)} wipe/km | ${ev.riskySegments.distanceKm.toFixed(2)} km (${ev.riskySegments.segmentsVisited} visits)`,
  );
  out.push(
    `  Safe segments (breather main):  ${ev.safeSegments.pointsPer100m.toFixed(1)} pts/100m | ${ev.safeSegments.wipeoutsPerKm.toFixed(2)} wipe/km | ${ev.safeSegments.distanceKm.toFixed(2)} km (${ev.safeSegments.segmentsVisited} visits)`,
  );
  out.push(
    `  Risk-Safe Delta:                ${ev.pointsPer100mDelta >= 0 ? '+' : ''}${ev.pointsPer100mDelta.toFixed(1)} pts/100m | ${ev.wipeoutsPerKmDelta >= 0 ? '+' : ''}${ev.wipeoutsPerKmDelta.toFixed(2)} wipe/km`,
  );
  if (ev.greedyVsAverageScoreDelta !== null || ev.greedyVsExpertScoreDelta !== null) {
    const parts: string[] = [];
    if (ev.greedyVsAverageScoreDelta !== null) {
      parts.push(
        `greedy vs average score: ${ev.greedyVsAverageScoreDelta >= 0 ? '+' : ''}${ev.greedyVsAverageScoreDelta.toFixed(0)}`,
      );
    }
    if (ev.greedyVsExpertScoreDelta !== null) {
      parts.push(
        `greedy vs expert score: ${ev.greedyVsExpertScoreDelta >= 0 ? '+' : ''}${ev.greedyVsExpertScoreDelta.toFixed(0)}`,
      );
    }
    if (ev.greedyVsAverageWipeoutsPerKmDelta !== null) {
      parts.push(
        `greedy vs average wipe/km: ${ev.greedyVsAverageWipeoutsPerKmDelta >= 0 ? '+' : ''}${ev.greedyVsAverageWipeoutsPerKmDelta.toFixed(2)}`,
      );
    }
    out.push(`  Persona Risk EV:                ${parts.join(' | ')}`);
  }
  if (ev.personaComparison.length > 0) {
    out.push(formatRiskEvTable(ev.personaComparison));
  }

  const sep = report.skillSeparation;
  out.push('');
  out.push(
    `--- Skill Separation: ${sep.passed ? 'PASS' : 'ANOMALY'} (overall=${sep.anomalies.length}, per-level=${sep.levelAnomalies.length}) ---`,
  );
  const compParts: string[] = [];
  const wipeParts: string[] = [];
  for (const id of VALID_PERSONAS) {
    const st = sep.personaStats[id];
    if (!st) continue;
    compParts.push(`${id}=${formatPct(st.completionRate)}`);
    wipeParts.push(`${id}=${st.meanWipeoutsPerKm.toFixed(2)}`);
  }
  if (compParts.length > 0) {
    out.push(`  Completion: ${compParts.join(' | ')}`);
    out.push(`  Wipe/km:    ${wipeParts.join(' | ')}`);
  }
  for (const a of sep.anomalies) {
    out.push(`  [ANOMALY] ${a.message}`);
  }
  for (const la of sep.levelAnomalies) {
    out.push(`  [LEVEL]   ${la.message}`);
  }

  out.push('');
  out.push(`--- Diagnostic Flags (${report.flags.length}) ---`);
  if (report.flags.length === 0) {
    out.push('  None — all checks within thresholds.');
  } else {
    for (const flag of report.flags) {
      out.push(formatFlagLine(flag));
    }
  }

  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Node v24 Vite SSR Bootstrap + Jolt WASM Runtime Lifecycle
// ---------------------------------------------------------------------------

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

type PlaytestPersonasModule = typeof import('./lib/playtestPersonas.ts');

export async function runPlaytestViaViteSsr(
  args: PlaytestCliArgs,
): Promise<PlaytestSuiteReport> {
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

    const personasMod = (await server.ssrLoadModule(
      '/scripts/lib/playtestPersonas.ts',
    )) as unknown as PlaytestPersonasModule;

    const availableLevels = personasMod.getAvailableCampaignLevelNumbers();
    const resolvedLevels =
      args.mode === 'endless'
        ? []
        : args.allLevels
          ? availableLevels
          : args.levels;

    const availableSet = new Set<number>(availableLevels);
    for (const lvl of resolvedLevels) {
      if (!availableSet.has(lvl)) {
        throw new Error(
          `Unknown campaign level ${lvl} (available levels: ${availableLevels.join(',')})`,
        );
      }
    }

    return personasMod.runPlaytestSuite({
      mode: args.mode,
      levels: resolvedLevels,
      seeds: args.seeds,
      personas: args.personas,
      endlessKm: args.endlessKm,
      pacing: args.pacing,
    });
  } finally {
    if (ownsRuntime && runtime) {
      joltRuntimeMod?.setDefaultPhysicsRuntime(null);
      runtime.dispose();
    }
    await server.close();
  }
}

export async function runPlaytestCli(
  argv: readonly string[],
  io: {
    readonly log?: (msg: string) => void;
    readonly execute?: (args: PlaytestCliArgs) => Promise<PlaytestSuiteReport>;
  } = {},
): Promise<PlaytestSuiteReport | null> {
  const log = io.log ?? ((msg: string) => console.log(msg));
  const parsed = parsePlaytestCliArgs(argv);
  if (parsed.help) {
    log(PLAYTEST_USAGE_TEXT);
    return null;
  }

  const report = await (io.execute ?? runPlaytestViaViteSsr)(parsed);
  if (parsed.jsonPath) {
    const absPath = path.resolve(parsed.jsonPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  log(formatPlaytestReport(report));
  return report;
}

const isCliMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliMain) {
  void runPlaytestCli(process.argv.slice(2)).catch((err) => {
    console.error(`[playtest:bots] Error: ${(err as Error).message}`);
    process.exit(1);
  });
}
