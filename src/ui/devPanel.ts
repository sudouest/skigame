import './styles/dev-panel.css';

import { getAllCampaignLevels, getCampaignLevelDef } from '../content/campaignLevels';
import { getAllStages, getStageDef, GOAL_STAGE_ID } from '../content/stages';
import {
  isEditableKeyboardTarget,
  type InputEventTarget,
  type KeyboardInputEvent,
} from '../core/input';
import type {
  PacingExperimentMode,
  ReadonlySimState,
  TrailForkMode,
} from '../sim/contracts';
import { CAMPAIGN_PROGRESS_STORAGE_KEY } from './campaignProgress';
import {
  createBtn,
  createEl,
  createSegmentedButtonGroup,
  disposeSegmentedButtons,
  setAttr,
  setInputIgnore,
  type SegmentedButtonHandle,
} from './domUtils';
import {
  QA_FEATURE_PRESETS,
  QA_PACING_OPTIONS,
  type QaFeaturePresetId,
} from './qaPresets';
import { RUN_CHECKPOINT_STORAGE_KEY } from './runCheckpointStorage';
import { LAST_SKIER_STORAGE_KEY } from './skierPref';
import { TILT_PREF_STORAGE_KEY } from './steeringPref';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';
import type { OverlayMode } from './types';

export const DEV_TIME_SCALES = [0, 0.25, 0.5, 1] as const;
export const DEV_MODE_STORAGE_KEY = 'skigame:devMode';
export const QA_LEVEL_ENTRY_STAGE_VALUE = '__level_entry__';
const SAVED_STATE_STORAGE_KEYS = [
  CAMPAIGN_PROGRESS_STORAGE_KEY,
  RUN_CHECKPOINT_STORAGE_KEY,
  LAST_SKIER_STORAGE_KEY,
  TILT_PREF_STORAGE_KEY,
  DEV_MODE_STORAGE_KEY,
] as const;

/**
 * Removes all persisted `skigame:*` keys from storage (ignoring restricted-storage exceptions).
 */
export function clearAllSavedState(
  storage: (StorageRemover & Partial<Pick<Storage, 'length' | 'key'>>) | null = getDefaultStorage(),
): void {
  try {
    if (!storage) return;
    for (let i = 0; i < SAVED_STATE_STORAGE_KEYS.length; i++) {
      storage.removeItem(SAVED_STATE_STORAGE_KEYS[i]!);
    }
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      const extraKeys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith('skigame:')) extraKeys.push(k);
      }
      for (let i = 0; i < extraKeys.length; i++) {
        storage.removeItem(extraKeys[i]!);
      }
    }
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

const STAGE_FLOW_OPTIONS: ReadonlyArray<{ readonly flow: TrailForkMode; readonly label: string }> = [
  { flow: 'normal', label: 'Normal' },
  { flow: 'lock', label: 'Lock' },
  { flow: 'tour', label: 'Tour' },
];

export function readSavedDevModePref(
  storage: StorageReader | null = getDefaultStorage(),
): boolean | null {
  const raw = safeGetStorageItem(DEV_MODE_STORAGE_KEY, storage)?.trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return null;
}

export function writeSavedDevModePref(
  enabled: boolean,
  storage: StorageWriter | null = getDefaultStorage(),
): void {
  safeSetStorageItem(DEV_MODE_STORAGE_KEY, enabled ? 'true' : 'false', storage);
}

export function resolveDevModeEnabled(
  isDevBuild: boolean,
  search?: string,
  savedPref?: boolean | null,
): boolean {
  if (search) {
    const query = search.startsWith('?') ? search.slice(1) : search;
    const raw = new URLSearchParams(query).get('dev')?.trim().toLowerCase();
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  }
  return typeof savedPref === 'boolean' ? savedPref : isDevBuild;
}

export interface DevPanelCallbacks {
  onSelectStage(stageId: string): void;
  onSelectStageFlow(flow: TrailForkMode): void;
  onSetAutoTimerEnabled(enabled: boolean): void;
  onSetFpsDisplayEnabled?(enabled: boolean): void;
  onSetTelemetryEnabled?(enabled: boolean): void;
  onSetTimeScale(scale: number): void;
  onStepSingleTick(): void;
  onSelectFeature?(featureId: QaFeaturePresetId): void;
  onResetFeature?(): void;
  onSelectPacingMode?(mode: PacingExperimentMode): void;
  onToggleInspectMode?(): void;
  onResetInspectCamera?(): void;
  onDisableDevMode?(): void;
  onResetSavedState?(): void;
  onSelectCampaignLevel?(levelNumber: number): void;
}

export interface DevPanelUpdateData {
  readonly simState: ReadonlySimState;
  readonly overlayMode: OverlayMode;
  readonly selectedStageId: string;
  readonly stageFlow: TrailForkMode;
  readonly autoTimerEnabled: boolean;
  readonly fpsDisplayEnabled?: boolean;
  readonly telemetryEnabled?: boolean;
  readonly timeScale: number;
  readonly campaignLevel?: number;
  readonly selectedFeatureId?: QaFeaturePresetId;
  readonly pacingMode?: PacingExperimentMode;
  readonly inspectModeActive?: boolean;
}

/**
 * Collapsible dev-only QA walkthrough drawer for deterministic stage navigation,
 * auto-timer toggling, and slow-motion / single-step simulation inspection.
 */
export class DevPanel {
  private readonly mountEl: HTMLElement;
  private readonly callbacks: DevPanelCallbacks;
  private readonly keyboardTarget: InputEventTarget | null;

  private readonly dockEl: HTMLDivElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly cardEl: HTMLDivElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly metaEl: HTMLDivElement;
  private readonly stageSelect: HTMLSelectElement;
  private readonly flowButtons: SegmentedButtonHandle<TrailForkMode>[];
  private readonly timerSwitchBtn: HTMLButtonElement;
  private readonly fpsSwitchBtn: HTMLButtonElement | null = null;
  private readonly telemetrySwitchBtn: HTMLButtonElement | null = null;
  private readonly speedButtons: SegmentedButtonHandle<number>[];
  private readonly stepBtn: HTMLButtonElement;
  private readonly resetSavedBtn: HTMLButtonElement | null = null;
  private readonly disableBtn: HTMLButtonElement | null = null;
  private readonly campaignSelect: HTMLSelectElement | null = null;
  private readonly featureSelect: HTMLSelectElement | null = null;
  private readonly resetFeatureBtn: HTMLButtonElement | null = null;
  private readonly pacingSelect: HTMLSelectElement | null = null;
  private readonly inspectToggleBtn: HTMLButtonElement | null = null;
  private readonly inspectResetBtn: HTMLButtonElement | null = null;

  private open = false;
  private disposed = false;
  private lastSelectedStageId = '';
  private lastCampaignLevel = -1;
  private lastStageListLevel = -1;
  private goalOptionEl: HTMLOptionElement | null = null;
  private lastGoalOptionDisabled: boolean | null = null;
  private lastFeatureId: QaFeaturePresetId = 'none';
  private lastAppliedFeatureId: QaFeaturePresetId | '' = '';
  private lastResetFeatureDisabled: boolean | null = null;
  private lastPacingMode: PacingExperimentMode | '' = '';
  private lastInspectActive: boolean | null = null;
  private lastStageFlow: TrailForkMode | '' = '';
  private autoTimerChecked = true;
  private lastAutoTimerEnabled: boolean | null = null;
  private fpsDisplayChecked = false;
  private lastFpsDisplayEnabled: boolean | null = null;
  private telemetryChecked = false;
  private lastTelemetryEnabled: boolean | null = null;
  private lastTimeScale = 1;
  private lastAppliedTimeScale: number | null = null;
  private lastNonZeroTimeScale = 1;
  private lastOverlayMode: OverlayMode = 'start';
  private lastStepDisabled: boolean | null = null;
  private lastMetaActiveStageId = '';
  private lastMetaIsLevelEntry: boolean | null = null;
  private lastMetaHasFork: boolean | null = null;
  private lastMetaNextA = '';
  private lastMetaNextB = '';
  private lastStatusText = '';

  private readonly onToggleClick = (): void => {
    this.toggleBtn.blur?.();
    this.setOpen(!this.open);
  };

  private readonly onCloseClick = (): void => {
    this.closeBtn.blur?.();
    this.setOpen(false);
  };

  private readonly onStageChange = (): void => {
    const nextStageId = this.stageSelect.value;
    this.stageSelect.blur?.();
    this.callbacks.onSelectStage(nextStageId);
  };

  private readonly onCampaignChange = (): void => {
    if (!this.campaignSelect) return;
    const lvl = Number.parseInt(this.campaignSelect.value, 10);
    this.campaignSelect.blur?.();
    if (Number.isFinite(lvl) && lvl >= 1) {
      this.callbacks.onSelectCampaignLevel?.(lvl);
    }
  };

  private readonly onFeatureChange = (): void => {
    if (!this.featureSelect) return;
    const nextFeatureId = this.featureSelect.value as QaFeaturePresetId;
    this.featureSelect.blur?.();
    this.callbacks.onSelectFeature?.(nextFeatureId);
  };

  private readonly onResetFeatureClick = (): void => {
    this.resetFeatureBtn?.blur?.();
    this.callbacks.onResetFeature?.();
  };

  private readonly onPacingChange = (): void => {
    if (!this.pacingSelect) return;
    const nextMode = this.pacingSelect.value as PacingExperimentMode;
    this.pacingSelect.blur?.();
    this.callbacks.onSelectPacingMode?.(nextMode);
  };

  private readonly onInspectToggleClick = (): void => {
    this.inspectToggleBtn?.blur?.();
    this.callbacks.onToggleInspectMode?.();
  };

  private readonly onInspectResetClick = (): void => {
    this.inspectResetBtn?.blur?.();
    this.callbacks.onResetInspectCamera?.();
  };

  private readonly onTimerSwitchClick = (): void => {
    this.timerSwitchBtn.blur?.();
    this.callbacks.onSetAutoTimerEnabled(!this.autoTimerChecked);
  };

  private readonly onFpsSwitchClick = (): void => {
    this.fpsSwitchBtn?.blur?.();
    this.callbacks.onSetFpsDisplayEnabled?.(!this.fpsDisplayChecked);
  };

  private readonly onTelemetrySwitchClick = (): void => {
    this.telemetrySwitchBtn?.blur?.();
    this.callbacks.onSetTelemetryEnabled?.(!this.telemetryChecked);
  };

  private readonly onStepClick = (): void => {
    this.stepBtn.blur?.();
    this.callbacks.onStepSingleTick();
  };

  private readonly onResetSavedClick = (): void => {
    this.resetSavedBtn?.blur?.();
    this.callbacks.onResetSavedState?.();
  };

  private readonly onDisableClick = (): void => {
    this.disableBtn?.blur?.();
    this.callbacks.onDisableDevMode?.();
  };

  private readonly stopDockPropagation = (ev: unknown): void => {
    (ev as { stopPropagation?: () => void } | undefined)?.stopPropagation?.();
  };

  private readonly onKeyDown = (ev: unknown): void => {
    const e = ev as KeyboardInputEvent | undefined;
    if (!e || e.ctrlKey || e.metaKey || e.altKey || isEditableKeyboardTarget(e.target)) return;

    const { code, key } = e;
    if (code === 'Backquote' || key === '`') {
      if (!e.repeat) {
        e.preventDefault?.();
        this.setOpen(!this.open);
      }
      return;
    }
    if (code === 'BracketLeft' || key === '[') {
      if (!e.repeat) {
        e.preventDefault?.();
        this.stepTimeScale(-1);
      }
      return;
    }
    if (code === 'BracketRight' || key === ']') {
      if (!e.repeat) {
        e.preventDefault?.();
        this.stepTimeScale(1);
      }
      return;
    }
    if (code === 'Backslash' || key === '\\') {
      if (!e.repeat) {
        e.preventDefault?.();
        this.callbacks.onSetTimeScale(this.lastTimeScale === 0 ? this.lastNonZeroTimeScale : 0);
      }
      return;
    }
    if ((code === 'Period' || key === '.') && this.lastTimeScale === 0 && this.lastOverlayMode === 'playing') {
      e.preventDefault?.();
      this.callbacks.onStepSingleTick();
      return;
    }
    if ((code === 'KeyI' || key === 'i' || key === 'I') && !e.repeat && this.callbacks.onToggleInspectMode) {
      e.preventDefault?.();
      this.callbacks.onToggleInspectMode();
      return;
    }
    if (
      (code === 'KeyR' || key === 'r' || key === 'R') &&
      !e.repeat &&
      this.callbacks.onResetFeature &&
      this.lastFeatureId !== 'none'
    ) {
      e.preventDefault?.();
      this.callbacks.onResetFeature();
    }
  };

  constructor(
    mountEl: HTMLElement,
    callbacks: DevPanelCallbacks,
    keyboardTarget: InputEventTarget | null = typeof window !== 'undefined' ? window : null,
  ) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;
    this.keyboardTarget = keyboardTarget;
    const doc = mountEl.ownerDocument;

    this.dockEl = createEl(doc, 'div', 'sg-dev-dock');
    setInputIgnore(this.dockEl);
    this.dockEl.addEventListener('pointerdown', this.stopDockPropagation as EventListener);
    this.dockEl.addEventListener('pointermove', this.stopDockPropagation as EventListener);
    this.dockEl.addEventListener('touchstart', this.stopDockPropagation as EventListener, { passive: true });
    this.dockEl.addEventListener('touchmove', this.stopDockPropagation as EventListener, { passive: true });

    this.toggleBtn = createBtn(doc, 'sg-dev-toggle', 'QA', this.onToggleClick);
    setAttr(this.toggleBtn, 'title', 'Toggle QA Walkthrough [`]');
    setAttr(this.toggleBtn, 'aria-expanded', 'false');

    this.cardEl = createEl(doc, 'div', 'sg-dev-card sg-hidden');
    setAttr(this.cardEl, 'role', 'region');
    setAttr(this.cardEl, 'aria-label', 'QA Walkthrough');

    const headerEl = createEl(doc, 'div', 'sg-dev-header');
    this.closeBtn = createBtn(doc, 'sg-dev-close', '×', this.onCloseClick);
    setAttr(this.closeBtn, 'aria-label', 'Collapse QA panel');
    setAttr(this.closeBtn, 'title', 'Collapse QA panel [`]');
    headerEl.append(createEl(doc, 'span', 'sg-dev-title', 'QA Walkthrough'), this.closeBtn);

    this.metaEl = createEl(doc, 'div', 'sg-dev-meta', '—');

    let campaignRow: HTMLDivElement | null = null;
    if (typeof callbacks.onSelectCampaignLevel === 'function') {
      campaignRow = createEl(doc, 'div', 'sg-dev-row');
      const campLabel = createEl(doc, 'label', 'sg-dev-label', 'Campaign');
      const selectEl = createEl(doc, 'select', 'sg-dev-select');
      selectEl.id = 'sg-dev-campaign-select';
      setAttr(campLabel, 'for', selectEl.id);
      setAttr(selectEl, 'aria-label', 'Campaign Level');
      for (const lvl of getAllCampaignLevels()) {
        const opt = createEl(doc, 'option', undefined, `Lv ${lvl.levelNumber}: ${lvl.name}`);
        opt.value = String(lvl.levelNumber);
        selectEl.appendChild(opt);
      }
      selectEl.addEventListener('change', this.onCampaignChange);
      this.campaignSelect = selectEl;
      campaignRow.append(campLabel, selectEl);
    }

    const stageRow = createEl(doc, 'div', 'sg-dev-row');
    const stageLabel = createEl(doc, 'label', 'sg-dev-label', 'Stage');
    this.stageSelect = createEl(doc, 'select', 'sg-dev-select');
    this.stageSelect.id = 'sg-dev-stage-select';
    setAttr(stageLabel, 'for', this.stageSelect.id);
    setAttr(this.stageSelect, 'aria-label', 'Stage');
    this.populateStageOptions(this.campaignSelect ? 1 : 0);
    this.stageSelect.addEventListener('change', this.onStageChange);
    stageRow.append(stageLabel, this.stageSelect);

    let featureRow: HTMLDivElement | null = null;
    if (typeof callbacks.onSelectFeature === 'function' || typeof callbacks.onResetFeature === 'function') {
      featureRow = createEl(doc, 'div', 'sg-dev-row');
      const hasFeatureSelect = typeof callbacks.onSelectFeature === 'function';
      const featLabel = createEl(doc, hasFeatureSelect ? 'label' : 'span', 'sg-dev-label', 'Feature');
      const featControls = createEl(doc, 'div', 'sg-dev-feature-row');
      if (hasFeatureSelect) {
        const selectEl = createEl(doc, 'select', 'sg-dev-select');
        selectEl.id = 'sg-dev-feature-select';
        setAttr(featLabel, 'for', selectEl.id);
        setAttr(selectEl, 'aria-label', 'Terrain Feature');
        for (const preset of QA_FEATURE_PRESETS) {
          const opt = createEl(doc, 'option', undefined, preset.label);
          opt.value = preset.id;
          selectEl.appendChild(opt);
        }
        selectEl.addEventListener('change', this.onFeatureChange);
        featControls.appendChild(selectEl);
        this.featureSelect = selectEl;
      }
      if (typeof callbacks.onResetFeature === 'function') {
        const resetBtn = createBtn(doc, 'sg-dev-btn sg-dev-reset-feature-btn', 'Reset', this.onResetFeatureClick);
        resetBtn.disabled = true;
        setAttr(resetBtn, 'title', 'Re-approach feature [R]');
        featControls.appendChild(resetBtn);
        this.resetFeatureBtn = resetBtn;
      }
      featureRow.append(featLabel, featControls);
    }

    let pacingRow: HTMLDivElement | null = null;
    if (typeof callbacks.onSelectPacingMode === 'function') {
      pacingRow = createEl(doc, 'div', 'sg-dev-row');
      const pacingLabel = createEl(doc, 'label', 'sg-dev-label', 'Pacing Experiment');
      const selectEl = createEl(doc, 'select', 'sg-dev-select');
      selectEl.id = 'sg-dev-pacing-select';
      setAttr(pacingLabel, 'for', selectEl.id);
      setAttr(selectEl, 'aria-label', 'Pacing Experiment');
      for (const optDef of QA_PACING_OPTIONS) {
        const opt = createEl(doc, 'option', undefined, optDef.label);
        opt.value = optDef.mode;
        selectEl.appendChild(opt);
      }
      selectEl.addEventListener('change', this.onPacingChange);
      pacingRow.append(pacingLabel, selectEl);
      this.pacingSelect = selectEl;
    }

    let camRow: HTMLDivElement | null = null;
    if (typeof callbacks.onToggleInspectMode === 'function') {
      camRow = createEl(doc, 'div', 'sg-dev-row');
      const inspectControls = createEl(doc, 'div', 'sg-dev-inspect-row');
      const inspectBtn = createBtn(
        doc,
        'sg-dev-btn sg-dev-inspect-btn',
        'Enter Inspect',
        this.onInspectToggleClick,
      );
      inspectBtn.dataset.active = 'false';
      setAttr(inspectBtn, 'aria-pressed', 'false');
      setAttr(inspectBtn, 'title', 'Freeze gameplay & move camera freely [I]');
      inspectControls.appendChild(inspectBtn);
      this.inspectToggleBtn = inspectBtn;

      if (typeof callbacks.onResetInspectCamera === 'function') {
        const resetCamBtn = createBtn(
          doc,
          'sg-dev-btn sg-dev-inspect-reset-btn',
          'Reset View',
          this.onInspectResetClick,
        );
        resetCamBtn.disabled = true;
        setAttr(resetCamBtn, 'title', 'Reset camera to current gameplay view');
        inspectControls.appendChild(resetCamBtn);
        this.inspectResetBtn = resetCamBtn;
      }

      camRow.append(
        createEl(doc, 'span', 'sg-dev-label', 'Inspect Mode'),
        inspectControls,
        createEl(
          doc,
          'div',
          'sg-dev-hint',
          'Drag: orbit · Right/Shift/2-finger: pan · Wheel/pinch: zoom · WASD/QE: fly · [I]',
        ),
      );
    }

    const flowRow = createEl(doc, 'div', 'sg-dev-row');
    const flowSeg = createEl(doc, 'div', 'sg-dev-seg');
    this.flowButtons = createSegmentedButtonGroup(
      doc,
      flowSeg,
      'sg-dev-btn',
      STAGE_FLOW_OPTIONS.map((opt) => ({
        value: opt.flow,
        label: opt.label,
        dataKey: 'flow',
        dataValue: opt.flow,
        active: opt.flow === 'normal',
      })),
      (flow) => this.callbacks.onSelectStageFlow(flow),
    );
    flowRow.append(createEl(doc, 'span', 'sg-dev-label', 'Stage Flow'), flowSeg);

    const timerRow = createEl(doc, 'div', 'sg-dev-row');
    const timerToggleLine = createEl(doc, 'div', 'sg-dev-toggle-row');
    this.timerSwitchBtn = createBtn(doc, 'sg-dev-switch', undefined, this.onTimerSwitchClick);
    this.timerSwitchBtn.dataset.checked = 'true';
    setAttr(this.timerSwitchBtn, 'role', 'switch');
    setAttr(this.timerSwitchBtn, 'aria-label', 'Auto Timer');
    setAttr(this.timerSwitchBtn, 'aria-checked', 'true');
    const timerThumb = createEl(doc, 'span', 'sg-dev-switch-thumb');
    setAttr(timerThumb, 'aria-hidden', 'true');
    this.timerSwitchBtn.appendChild(timerThumb);
    timerToggleLine.append(createEl(doc, 'span', 'sg-dev-label', 'Auto Timer'), this.timerSwitchBtn);
    timerRow.append(timerToggleLine, createEl(doc, 'div', 'sg-dev-hint', 'Drag sun on top bar to set time'));

    let fpsRow: HTMLDivElement | null = null;
    if (typeof callbacks.onSetFpsDisplayEnabled === 'function') {
      fpsRow = createEl(doc, 'div', 'sg-dev-row');
      const fpsToggleLine = createEl(doc, 'div', 'sg-dev-toggle-row');
      const fpsBtn = createBtn(doc, 'sg-dev-switch sg-dev-fps-switch', undefined, this.onFpsSwitchClick);
      fpsBtn.dataset.checked = 'false';
      setAttr(fpsBtn, 'role', 'switch');
      setAttr(fpsBtn, 'aria-label', 'FPS Display');
      setAttr(fpsBtn, 'aria-checked', 'false');
      const fpsThumb = createEl(doc, 'span', 'sg-dev-switch-thumb');
      setAttr(fpsThumb, 'aria-hidden', 'true');
      fpsBtn.appendChild(fpsThumb);
      fpsToggleLine.append(createEl(doc, 'span', 'sg-dev-label', 'FPS Display'), fpsBtn);
      fpsRow.appendChild(fpsToggleLine);
      this.fpsSwitchBtn = fpsBtn;
    }

    let telemetryRow: HTMLDivElement | null = null;
    if (typeof callbacks.onSetTelemetryEnabled === 'function') {
      telemetryRow = createEl(doc, 'div', 'sg-dev-row');
      const telemetryToggleLine = createEl(doc, 'div', 'sg-dev-toggle-row');
      const telemetryBtn = createBtn(
        doc,
        'sg-dev-switch sg-dev-telemetry-switch',
        undefined,
        this.onTelemetrySwitchClick,
      );
      telemetryBtn.dataset.checked = 'false';
      setAttr(telemetryBtn, 'role', 'switch');
      setAttr(telemetryBtn, 'aria-label', 'Telemetry Panel');
      setAttr(telemetryBtn, 'aria-checked', 'false');
      const telemetryThumb = createEl(doc, 'span', 'sg-dev-switch-thumb');
      setAttr(telemetryThumb, 'aria-hidden', 'true');
      telemetryBtn.appendChild(telemetryThumb);
      telemetryToggleLine.append(
        createEl(doc, 'span', 'sg-dev-label', 'Telemetry'),
        telemetryBtn,
      );
      telemetryRow.appendChild(telemetryToggleLine);
      this.telemetrySwitchBtn = telemetryBtn;
    }

    const speedRow = createEl(doc, 'div', 'sg-dev-row');
    const speedControls = createEl(doc, 'div', 'sg-dev-speed-row');
    const speedSeg = createEl(doc, 'div', 'sg-dev-seg');
    this.speedButtons = createSegmentedButtonGroup(
      doc,
      speedSeg,
      'sg-dev-btn',
      DEV_TIME_SCALES.map((scale) => ({
        value: scale,
        label: `${scale}×`,
        dataKey: 'scale',
        dataValue: String(scale),
        active: scale === 1,
      })),
      (scale) => this.callbacks.onSetTimeScale(scale),
    );
    this.stepBtn = createBtn(doc, 'sg-dev-btn sg-dev-step-btn', '+1 Step', this.onStepClick);
    this.stepBtn.disabled = true;
    setAttr(this.stepBtn, 'title', 'Step 1 tick [.]');
    speedControls.append(speedSeg, this.stepBtn);
    speedRow.append(createEl(doc, 'span', 'sg-dev-label', 'Sim Speed'), speedControls);

    this.cardEl.append(headerEl, this.metaEl);
    if (campaignRow) this.cardEl.appendChild(campaignRow);
    this.cardEl.appendChild(stageRow);
    if (featureRow) this.cardEl.appendChild(featureRow);
    if (pacingRow) this.cardEl.appendChild(pacingRow);
    if (camRow) this.cardEl.appendChild(camRow);
    this.cardEl.append(flowRow, timerRow);
    if (fpsRow) this.cardEl.appendChild(fpsRow);
    if (telemetryRow) this.cardEl.appendChild(telemetryRow);
    this.cardEl.appendChild(speedRow);

    if (typeof callbacks.onResetSavedState === 'function' || typeof callbacks.onDisableDevMode === 'function') {
      const footerEl = createEl(doc, 'div', 'sg-dev-footer');
      if (typeof callbacks.onResetSavedState === 'function') {
        this.resetSavedBtn = createBtn(doc, 'sg-dev-reset-btn', 'Reset Saved State', this.onResetSavedClick);
        setAttr(this.resetSavedBtn, 'title', 'Clear all saved progress and preferences');
        footerEl.appendChild(this.resetSavedBtn);
      }
      if (typeof callbacks.onDisableDevMode === 'function') {
        this.disableBtn = createBtn(doc, 'sg-dev-disable-btn', 'Disable QA Mode', this.onDisableClick);
        footerEl.appendChild(this.disableBtn);
      }
      this.cardEl.appendChild(footerEl);
    }

    this.dockEl.append(this.cardEl, this.toggleBtn);
    this.mountEl.appendChild(this.dockEl);

    if (this.keyboardTarget && typeof this.keyboardTarget.addEventListener === 'function') {
      this.keyboardTarget.addEventListener('keydown', this.onKeyDown);
    }
  }

  get isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    if (this.disposed || this.open === open) return;
    this.open = open;
    this.cardEl.classList.toggle('sg-hidden', !open);
    this.toggleBtn.classList.toggle('sg-hidden', open);
    setAttr(this.toggleBtn, 'aria-expanded', String(open));
  }

  update(data: DevPanelUpdateData): void {
    if (this.disposed) return;

    const { simState, overlayMode, selectedStageId, stageFlow, autoTimerEnabled, timeScale } = data;
    this.lastOverlayMode = overlayMode;
    this.lastTimeScale = timeScale;
    if (timeScale > 0) this.lastNonZeroTimeScale = timeScale;

    const activeLvl =
      data.campaignLevel ?? (simState.campaign.active ? simState.campaign.levelNumber : 0);
    if (this.campaignSelect && activeLvl > 0 && activeLvl !== this.lastCampaignLevel) {
      this.lastCampaignLevel = activeLvl;
      this.campaignSelect.value = String(activeLvl);
    }

    const stageListLevel = this.campaignSelect ? (activeLvl > 0 ? activeLvl : 0) : 0;
    if (stageListLevel !== this.lastStageListLevel) {
      this.populateStageOptions(stageListLevel);
    }
    if (this.goalOptionEl) {
      const goalDisabled = overlayMode === 'gameover';
      if (goalDisabled !== this.lastGoalOptionDisabled) {
        this.lastGoalOptionDisabled = goalDisabled;
        this.goalOptionEl.disabled = goalDisabled;
      }
    }

    if (selectedStageId !== this.lastSelectedStageId) {
      this.lastSelectedStageId = selectedStageId;
      this.stageSelect.value = selectedStageId;
    }

    const featureId = data.selectedFeatureId ?? 'none';
    this.lastFeatureId = featureId;
    if (this.featureSelect && featureId !== this.lastAppliedFeatureId) {
      this.lastAppliedFeatureId = featureId;
      this.featureSelect.value = featureId;
    }
    if (this.resetFeatureBtn) {
      const resetDisabled = featureId === 'none';
      if (resetDisabled !== this.lastResetFeatureDisabled) {
        this.lastResetFeatureDisabled = resetDisabled;
        this.resetFeatureBtn.disabled = resetDisabled;
      }
    }

    const pacingMode = data.pacingMode ?? simState.pacingMode;
    if (this.pacingSelect && pacingMode !== this.lastPacingMode) {
      this.lastPacingMode = pacingMode;
      this.pacingSelect.value = pacingMode;
    }

    const inspectActive = Boolean(data.inspectModeActive);
    if (inspectActive !== this.lastInspectActive) {
      this.lastInspectActive = inspectActive;
      const activeStr = String(inspectActive);
      if (this.inspectToggleBtn) {
        this.inspectToggleBtn.textContent = inspectActive ? 'Exit Inspect' : 'Enter Inspect';
        this.inspectToggleBtn.dataset.active = activeStr;
        setAttr(this.inspectToggleBtn, 'aria-pressed', activeStr);
      }
      if (this.inspectResetBtn) {
        this.inspectResetBtn.disabled = !inspectActive;
      }
      this.toggleBtn.textContent = inspectActive ? 'QA · Inspect' : 'QA';
      this.toggleBtn.dataset.inspect = activeStr;
    }

    if (stageFlow !== this.lastStageFlow) {
      this.lastStageFlow = stageFlow;
      for (let i = 0; i < this.flowButtons.length; i++) {
        const entry = this.flowButtons[i]!;
        const activeStr = String(entry.value === stageFlow);
        entry.btn.dataset.active = activeStr;
        setAttr(entry.btn, 'aria-pressed', activeStr);
      }
    }

    this.autoTimerChecked = autoTimerEnabled;
    if (autoTimerEnabled !== this.lastAutoTimerEnabled) {
      this.lastAutoTimerEnabled = autoTimerEnabled;
      const checkedStr = String(autoTimerEnabled);
      this.timerSwitchBtn.dataset.checked = checkedStr;
      setAttr(this.timerSwitchBtn, 'aria-checked', checkedStr);
    }

    if (this.fpsSwitchBtn) {
      const fpsEnabled = Boolean(data.fpsDisplayEnabled);
      this.fpsDisplayChecked = fpsEnabled;
      if (fpsEnabled !== this.lastFpsDisplayEnabled) {
        this.lastFpsDisplayEnabled = fpsEnabled;
        const checkedStr = String(fpsEnabled);
        this.fpsSwitchBtn.dataset.checked = checkedStr;
        setAttr(this.fpsSwitchBtn, 'aria-checked', checkedStr);
      }
    }

    if (this.telemetrySwitchBtn) {
      const telemetryEnabled = Boolean(data.telemetryEnabled);
      this.telemetryChecked = telemetryEnabled;
      if (telemetryEnabled !== this.lastTelemetryEnabled) {
        this.lastTelemetryEnabled = telemetryEnabled;
        const checkedStr = String(telemetryEnabled);
        this.telemetrySwitchBtn.dataset.checked = checkedStr;
        setAttr(this.telemetrySwitchBtn, 'aria-checked', checkedStr);
      }
    }

    if (timeScale !== this.lastAppliedTimeScale) {
      this.lastAppliedTimeScale = timeScale;
      for (let i = 0; i < this.speedButtons.length; i++) {
        const entry = this.speedButtons[i]!;
        const activeStr = String(Math.abs(entry.value - timeScale) < 1e-4);
        entry.btn.dataset.active = activeStr;
        setAttr(entry.btn, 'aria-pressed', activeStr);
      }
    }

    const stepDisabled = !(timeScale === 0 && overlayMode === 'playing');
    if (stepDisabled !== this.lastStepDisabled) {
      this.lastStepDisabled = stepDisabled;
      this.stepBtn.disabled = stepDisabled;
    }

    const activeStageId = simState.activeStageId;
    const curr = simState.trailWindow.curr;
    const isLevelEntry = Boolean(curr.isLevelEntry);
    const hasFork = curr.fork.hasFork;
    const nextA = hasFork
      ? (curr.fork.leftStageId ?? activeStageId)
      : (simState.trailWindow.nextLeft?.stageId ?? activeStageId);
    const nextB = hasFork ? (curr.fork.rightStageId ?? activeStageId) : '';
    if (
      activeStageId !== this.lastMetaActiveStageId ||
      isLevelEntry !== this.lastMetaIsLevelEntry ||
      hasFork !== this.lastMetaHasFork ||
      nextA !== this.lastMetaNextA ||
      nextB !== this.lastMetaNextB
    ) {
      this.lastMetaActiveStageId = activeStageId;
      this.lastMetaIsLevelEntry = isLevelEntry;
      this.lastMetaHasFork = hasFork;
      this.lastMetaNextA = nextA;
      this.lastMetaNextB = nextB;
      const activeName = isLevelEntry
        ? 'Level Entry'
        : (getStageDef(activeStageId)?.name ?? activeStageId);
      const statusText = hasFork
        ? `${activeName} · Next: L ${getStageDef(nextA)?.name ?? nextA} · R ${getStageDef(nextB)?.name ?? nextB}`
        : `${activeName} · Next: ${getStageDef(nextA)?.name ?? nextA}`;
      if (statusText !== this.lastStatusText) {
        this.lastStatusText = statusText;
        this.metaEl.textContent = statusText;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.keyboardTarget && typeof this.keyboardTarget.removeEventListener === 'function') {
      this.keyboardTarget.removeEventListener('keydown', this.onKeyDown);
    }

    this.dockEl.removeEventListener('pointerdown', this.stopDockPropagation as EventListener);
    this.dockEl.removeEventListener('pointermove', this.stopDockPropagation as EventListener);
    this.dockEl.removeEventListener('touchstart', this.stopDockPropagation as EventListener);
    this.dockEl.removeEventListener('touchmove', this.stopDockPropagation as EventListener);

    this.toggleBtn.removeEventListener('click', this.onToggleClick);
    this.closeBtn.removeEventListener('click', this.onCloseClick);
    this.stageSelect.removeEventListener('change', this.onStageChange);
    this.featureSelect?.removeEventListener('change', this.onFeatureChange);
    this.resetFeatureBtn?.removeEventListener('click', this.onResetFeatureClick);
    this.pacingSelect?.removeEventListener('change', this.onPacingChange);
    this.inspectToggleBtn?.removeEventListener('click', this.onInspectToggleClick);
    this.inspectResetBtn?.removeEventListener('click', this.onInspectResetClick);
    this.campaignSelect?.removeEventListener('change', this.onCampaignChange);
    this.timerSwitchBtn.removeEventListener('click', this.onTimerSwitchClick);
    this.fpsSwitchBtn?.removeEventListener('click', this.onFpsSwitchClick);
    this.telemetrySwitchBtn?.removeEventListener('click', this.onTelemetrySwitchClick);
    this.stepBtn.removeEventListener('click', this.onStepClick);
    this.resetSavedBtn?.removeEventListener('click', this.onResetSavedClick);
    this.disableBtn?.removeEventListener('click', this.onDisableClick);

    disposeSegmentedButtons(this.flowButtons);
    disposeSegmentedButtons(this.speedButtons);

    if (this.dockEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.dockEl);
    }
  }

  private populateStageOptions(stageListLevel: number): void {
    while (this.stageSelect.children.length > 0) {
      this.stageSelect.removeChild(this.stageSelect.children[this.stageSelect.children.length - 1]!);
    }
    this.lastStageListLevel = stageListLevel;
    this.goalOptionEl = null;
    this.lastGoalOptionDisabled = null;
    this.lastSelectedStageId = '';

    const doc = this.mountEl.ownerDocument;
    if (stageListLevel > 0) {
      const levelDef = getCampaignLevelDef(stageListLevel);
      if (levelDef) {
        const entryOpt = createEl(doc, 'option', undefined, 'Level Entry (Start)');
        entryOpt.value = QA_LEVEL_ENTRY_STAGE_VALUE;
        this.stageSelect.appendChild(entryOpt);

        const seen = new Set<string>();
        for (const stageId of levelDef.allowedStageIds) {
          if (seen.has(stageId)) continue;
          seen.add(stageId);
          const opt = createEl(doc, 'option', undefined, getStageDef(stageId)?.name ?? stageId);
          opt.value = stageId;
          this.stageSelect.appendChild(opt);
        }
        if (!seen.has(levelDef.startStageId)) {
          const opt = createEl(
            doc,
            'option',
            undefined,
            getStageDef(levelDef.startStageId)?.name ?? levelDef.startStageId,
          );
          opt.value = levelDef.startStageId;
          this.stageSelect.appendChild(opt);
        }

        const goalLabel = `${getStageDef(GOAL_STAGE_ID)?.name ?? 'Finish Basin'} (Goal)`;
        const goalOpt = createEl(doc, 'option', undefined, goalLabel);
        goalOpt.value = GOAL_STAGE_ID;
        this.stageSelect.appendChild(goalOpt);
        this.goalOptionEl = goalOpt;
        return;
      }
    }

    for (const s of getAllStages()) {
      const opt = createEl(doc, 'option', undefined, s.name);
      opt.value = s.id;
      this.stageSelect.appendChild(opt);
    }
  }

  private stepTimeScale(dir: -1 | 1): void {
    if (dir < 0) {
      for (let i = DEV_TIME_SCALES.length - 1; i >= 0; i--) {
        if (DEV_TIME_SCALES[i]! < this.lastTimeScale - 1e-4) {
          this.callbacks.onSetTimeScale(DEV_TIME_SCALES[i]!);
          return;
        }
      }
      this.callbacks.onSetTimeScale(DEV_TIME_SCALES[0]!);
      return;
    }
    for (let i = 0; i < DEV_TIME_SCALES.length; i++) {
      if (DEV_TIME_SCALES[i]! > this.lastTimeScale + 1e-4) {
        this.callbacks.onSetTimeScale(DEV_TIME_SCALES[i]!);
        return;
      }
    }
    this.callbacks.onSetTimeScale(DEV_TIME_SCALES[DEV_TIME_SCALES.length - 1]!);
  }
}
