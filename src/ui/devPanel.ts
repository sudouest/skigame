import { getAllCampaignLevels } from '../content/campaignLevels';
import { getAllStages, getStageDef } from '../content/stages';
import {
  INPUT_IGNORE_ATTR,
  isEditableKeyboardTarget,
  type InputEventTarget,
  type KeyboardInputEvent,
} from '../core/input';
import type { ReadonlySimState, TrailForkMode } from '../sim/contracts';
import { CAMPAIGN_PROGRESS_STORAGE_KEY } from './campaignProgress';
import { TILT_PREF_STORAGE_KEY } from './steeringPref';
import type { OverlayMode } from './types';

export const DEV_TIME_SCALES = [0, 0.25, 0.5, 1] as const;
export const DEV_MODE_STORAGE_KEY = 'skigame:devMode';
export const SAVED_STATE_STORAGE_KEYS = [
  CAMPAIGN_PROGRESS_STORAGE_KEY,
  TILT_PREF_STORAGE_KEY,
  DEV_MODE_STORAGE_KEY,
] as const;

/**
 * Removes all persisted `skigame:*` keys from storage (ignoring restricted-storage exceptions).
 */
export function clearAllSavedState(
  storage: (Pick<Storage, 'removeItem'> & Partial<Pick<Storage, 'length' | 'key'>>) | null =
    typeof localStorage !== 'undefined' ? localStorage : null,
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
        if (k && k.startsWith('skigame:')) {
          extraKeys.push(k);
        }
      }
      for (let i = 0; i < extraKeys.length; i++) {
        storage.removeItem(extraKeys[i]!);
      }
    }
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

export type DevPickupSoundPreset = 'paper_pop' | 'sleigh_shake' | 'sack_plop';

const PICKUP_SOUND_OPTIONS: ReadonlyArray<{
  readonly preset: DevPickupSoundPreset;
  readonly label: string;
}> = [
  { preset: 'paper_pop', label: 'Paper' },
  { preset: 'sleigh_shake', label: 'Sleigh' },
  { preset: 'sack_plop', label: 'Sack' },
];

const STAGE_FLOW_OPTIONS: ReadonlyArray<{ readonly flow: TrailForkMode; readonly label: string }> = [
  { flow: 'normal', label: 'Normal' },
  { flow: 'lock', label: 'Lock' },
  { flow: 'tour', label: 'Tour' },
];

/**
 * Reads persisted QA mode preference (`true` / `false`) or `null` when unset / unavailable.
 */
export function readSavedDevModePref(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean | null {
  try {
    if (!storage) return null;
    const raw = storage.getItem(DEV_MODE_STORAGE_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists QA mode preference cleanly (ignoring restricted-storage exceptions).
 */
export function writeSavedDevModePref(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  try {
    storage?.setItem(DEV_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

/**
 * Enables the QA walkthrough drawer via explicit `?dev=` override first, then persisted
 * preference, falling back to `isDevBuild` by default.
 */
export function resolveDevModeEnabled(
  isDevBuild: boolean,
  search?: string,
  savedPref?: boolean | null,
): boolean {
  if (search) {
    const query = search.startsWith('?') ? search.slice(1) : search;
    const raw = new URLSearchParams(query).get('dev');
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  }
  if (typeof savedPref === 'boolean') {
    return savedPref;
  }
  return isDevBuild;
}

export interface DevPanelCallbacks {
  onSelectStage(stageId: string): void;
  onSelectStageFlow(flow: TrailForkMode): void;
  onSetAutoTimerEnabled(enabled: boolean): void;
  onSetTimeScale(scale: number): void;
  onStepSingleTick(): void;
  onDisableDevMode?(): void;
  onResetSavedState?(): void;
  onSelectCampaignLevel?(levelNumber: number): void;
  onJumpToGoal?(): void;
  onSelectPickupSound?(preset: DevPickupSoundPreset): void;
  onPreviewPickupSound?(isGlowing: boolean): void;
  onPreviewDeliverySound?(countDelivered: number, childCount?: number): void;
}

export interface DevPanelUpdateData {
  readonly simState: ReadonlySimState;
  readonly overlayMode: OverlayMode;
  readonly selectedStageId: string;
  readonly stageFlow: TrailForkMode;
  readonly autoTimerEnabled: boolean;
  readonly timeScale: number;
  readonly campaignLevel?: number;
  readonly pickupSoundPreset?: DevPickupSoundPreset;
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
  private readonly flowButtons: Array<{
    readonly flow: TrailForkMode;
    readonly btn: HTMLButtonElement;
    readonly handler: () => void;
  }> = [];
  private readonly timerSwitchBtn: HTMLButtonElement;
  private readonly speedButtons: Array<{
    readonly scale: number;
    readonly btn: HTMLButtonElement;
    readonly handler: () => void;
  }> = [];
  private readonly pickupButtons: Array<{
    readonly preset: DevPickupSoundPreset;
    readonly btn: HTMLButtonElement;
    readonly handler: () => void;
  }> = [];
  private readonly deliveryButtons: Array<{
    readonly count: number;
    readonly btn: HTMLButtonElement;
    readonly handler: () => void;
  }> = [];
  private readonly previewPickupBtn: HTMLButtonElement | null = null;
  private readonly previewGlowBtn: HTMLButtonElement | null = null;
  private readonly stepBtn: HTMLButtonElement;
  private readonly resetSavedBtn: HTMLButtonElement | null = null;
  private readonly disableBtn: HTMLButtonElement | null = null;
  private readonly campaignSelect: HTMLSelectElement | null = null;
  private readonly jumpGoalBtn: HTMLButtonElement | null = null;

  private open = false;
  private disposed = false;
  private lastSelectedStageId = '';
  private lastCampaignLevel = -1;
  private lastJumpGoalDisabled: boolean | null = null;
  private lastStageFlow: TrailForkMode | '' = '';
  private autoTimerChecked = true;
  private lastAutoTimerEnabled: boolean | null = null;
  private lastTimeScale = 1;
  private lastAppliedTimeScale: number | null = null;
  private lastNonZeroTimeScale = 1;
  private lastPickupSoundPreset: DevPickupSoundPreset | '' = '';
  private lastOverlayMode: OverlayMode = 'start';
  private lastStepDisabled: boolean | null = null;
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

  private readonly onJumpGoalClick = (): void => {
    this.jumpGoalBtn?.blur?.();
    this.callbacks.onJumpToGoal?.();
  };

  private readonly onTimerSwitchClick = (): void => {
    this.timerSwitchBtn.blur?.();
    this.callbacks.onSetAutoTimerEnabled(!this.autoTimerChecked);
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

  private readonly onPreviewPickupClick = (): void => {
    this.previewPickupBtn?.blur?.();
    this.callbacks.onPreviewPickupSound?.(false);
  };

  private readonly onPreviewGlowClick = (): void => {
    this.previewGlowBtn?.blur?.();
    this.callbacks.onPreviewPickupSound?.(true);
  };

  private readonly stopDockPropagation = (ev: unknown): void => {
    const e = ev as { stopPropagation?: () => void } | undefined;
    e?.stopPropagation?.();
  };

  private readonly onKeyDown = (ev: unknown): void => {
    const e = ev as KeyboardInputEvent | undefined;
    if (!e) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableKeyboardTarget(e.target)) return;

    const code = e.code;
    const key = e.key;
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
        const nextScale = this.lastTimeScale === 0 ? this.lastNonZeroTimeScale : 0;
        this.callbacks.onSetTimeScale(nextScale);
      }
      return;
    }

    if (code === 'Period' || key === '.') {
      if (this.lastTimeScale === 0 && this.lastOverlayMode === 'playing') {
        e.preventDefault?.();
        this.callbacks.onStepSingleTick();
      }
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

    this.dockEl = doc.createElement('div');
    this.dockEl.className = 'sg-dev-dock';
    this.dockEl.dataset.inputIgnore = 'true';
    this.setAttr(this.dockEl, INPUT_IGNORE_ATTR, 'true');
    this.dockEl.addEventListener('pointerdown', this.stopDockPropagation as EventListener);
    this.dockEl.addEventListener('pointermove', this.stopDockPropagation as EventListener);
    this.dockEl.addEventListener('touchstart', this.stopDockPropagation as EventListener, {
      passive: true,
    });
    this.dockEl.addEventListener('touchmove', this.stopDockPropagation as EventListener, {
      passive: true,
    });

    this.toggleBtn = doc.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'sg-dev-toggle';
    this.toggleBtn.textContent = 'QA';
    this.setAttr(this.toggleBtn, 'title', 'Toggle QA Walkthrough [`]');
    this.setAttr(this.toggleBtn, 'aria-expanded', 'false');
    this.toggleBtn.addEventListener('click', this.onToggleClick);

    this.cardEl = doc.createElement('div');
    this.cardEl.className = 'sg-dev-card sg-hidden';
    this.setAttr(this.cardEl, 'role', 'region');
    this.setAttr(this.cardEl, 'aria-label', 'QA Walkthrough');

    const headerEl = doc.createElement('div');
    headerEl.className = 'sg-dev-header';
    const titleEl = doc.createElement('span');
    titleEl.className = 'sg-dev-title';
    titleEl.textContent = 'QA Walkthrough';
    this.closeBtn = doc.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'sg-dev-close';
    this.closeBtn.textContent = '×';
    this.setAttr(this.closeBtn, 'aria-label', 'Collapse QA panel');
    this.setAttr(this.closeBtn, 'title', 'Collapse QA panel [`]');
    this.closeBtn.addEventListener('click', this.onCloseClick);
    headerEl.append(titleEl, this.closeBtn);

    this.metaEl = doc.createElement('div');
    this.metaEl.className = 'sg-dev-meta';
    this.metaEl.textContent = '—';

    let campaignRow: HTMLDivElement | null = null;
    if (
      typeof callbacks.onSelectCampaignLevel === 'function' ||
      typeof callbacks.onJumpToGoal === 'function'
    ) {
      campaignRow = doc.createElement('div');
      campaignRow.className = 'sg-dev-row';
      const campLabel = doc.createElement('span');
      campLabel.className = 'sg-dev-label';
      campLabel.textContent = 'Campaign';
      const campControls = doc.createElement('div');
      campControls.className = 'sg-dev-campaign-row';
      if (typeof callbacks.onSelectCampaignLevel === 'function') {
        const selectEl = doc.createElement('select');
        selectEl.className = 'sg-dev-select';
        this.setAttr(selectEl, 'aria-label', 'Campaign Level');
        const levels = getAllCampaignLevels();
        for (let i = 0; i < levels.length; i++) {
          const lvl = levels[i]!;
          const opt = doc.createElement('option');
          opt.value = String(lvl.levelNumber);
          opt.textContent = `Lv ${lvl.levelNumber}: ${lvl.name}`;
          selectEl.appendChild(opt);
        }
        selectEl.addEventListener('change', this.onCampaignChange);
        campControls.appendChild(selectEl);
        this.campaignSelect = selectEl;
      }
      if (typeof callbacks.onJumpToGoal === 'function') {
        const goalBtn = doc.createElement('button');
        goalBtn.type = 'button';
        goalBtn.className = 'sg-dev-btn';
        goalBtn.textContent = 'Goal';
        this.setAttr(goalBtn, 'title', 'Jump to Goal Stage');
        goalBtn.addEventListener('click', this.onJumpGoalClick);
        campControls.appendChild(goalBtn);
        this.jumpGoalBtn = goalBtn;
      }
      campaignRow.append(campLabel, campControls);
    }

    // 1. Stage selector
    const stageRow = doc.createElement('div');
    stageRow.className = 'sg-dev-row';
    const stageLabel = doc.createElement('label');
    stageLabel.className = 'sg-dev-label';
    stageLabel.textContent = 'Stage';
    this.stageSelect = doc.createElement('select');
    this.stageSelect.className = 'sg-dev-select';
    this.setAttr(this.stageSelect, 'aria-label', 'Stage');
    const stages = getAllStages();
    for (let i = 0; i < stages.length; i++) {
      const s = stages[i]!;
      const opt = doc.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      this.stageSelect.appendChild(opt);
    }
    this.stageSelect.addEventListener('change', this.onStageChange);
    stageRow.append(stageLabel, this.stageSelect);

    // 2. Stage flow (Normal | Lock | Tour)
    const flowRow = doc.createElement('div');
    flowRow.className = 'sg-dev-row';
    const flowLabel = doc.createElement('span');
    flowLabel.className = 'sg-dev-label';
    flowLabel.textContent = 'Stage Flow';
    const flowSeg = doc.createElement('div');
    flowSeg.className = 'sg-dev-seg';
    for (let i = 0; i < STAGE_FLOW_OPTIONS.length; i++) {
      const opt = STAGE_FLOW_OPTIONS[i]!;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-dev-btn';
      btn.dataset.flow = opt.flow;
      btn.dataset.active = String(opt.flow === 'normal');
      this.setAttr(btn, 'aria-pressed', String(opt.flow === 'normal'));
      btn.textContent = opt.label;
      const handler = (): void => {
        btn.blur?.();
        this.callbacks.onSelectStageFlow(opt.flow);
      };
      btn.addEventListener('click', handler);
      this.flowButtons.push({ flow: opt.flow, btn, handler });
      flowSeg.appendChild(btn);
    }
    flowRow.append(flowLabel, flowSeg);

    // 3. Auto Timer (Toggle switch)
    const timerRow = doc.createElement('div');
    timerRow.className = 'sg-dev-row';
    const timerToggleLine = doc.createElement('div');
    timerToggleLine.className = 'sg-dev-toggle-row';
    const timerLabel = doc.createElement('span');
    timerLabel.className = 'sg-dev-label';
    timerLabel.textContent = 'Auto Timer';
    this.timerSwitchBtn = doc.createElement('button');
    this.timerSwitchBtn.type = 'button';
    this.timerSwitchBtn.className = 'sg-dev-switch';
    this.timerSwitchBtn.dataset.checked = 'true';
    this.setAttr(this.timerSwitchBtn, 'role', 'switch');
    this.setAttr(this.timerSwitchBtn, 'aria-label', 'Auto Timer');
    this.setAttr(this.timerSwitchBtn, 'aria-checked', 'true');
    const timerThumb = doc.createElement('span');
    timerThumb.className = 'sg-dev-switch-thumb';
    this.setAttr(timerThumb, 'aria-hidden', 'true');
    this.timerSwitchBtn.appendChild(timerThumb);
    this.timerSwitchBtn.addEventListener('click', this.onTimerSwitchClick);
    timerToggleLine.append(timerLabel, this.timerSwitchBtn);
    const timerHint = doc.createElement('div');
    timerHint.className = 'sg-dev-hint';
    timerHint.textContent = 'Drag sun on top bar to set time';
    timerRow.append(timerToggleLine, timerHint);

    // 4. Sim Speed (0x | 0.25x | 0.5x | 1x) + +1 Step
    const speedRow = doc.createElement('div');
    speedRow.className = 'sg-dev-row';
    const speedLabel = doc.createElement('span');
    speedLabel.className = 'sg-dev-label';
    speedLabel.textContent = 'Sim Speed';
    const speedControls = doc.createElement('div');
    speedControls.className = 'sg-dev-speed-row';
    const speedSeg = doc.createElement('div');
    speedSeg.className = 'sg-dev-seg';
    for (let i = 0; i < DEV_TIME_SCALES.length; i++) {
      const scale = DEV_TIME_SCALES[i]!;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-dev-btn';
      btn.dataset.scale = String(scale);
      btn.dataset.active = String(scale === 1);
      this.setAttr(btn, 'aria-pressed', String(scale === 1));
      btn.textContent = `${scale}×`;
      const handler = (): void => {
        btn.blur?.();
        this.callbacks.onSetTimeScale(scale);
      };
      btn.addEventListener('click', handler);
      this.speedButtons.push({ scale, btn, handler });
      speedSeg.appendChild(btn);
    }
    this.stepBtn = doc.createElement('button');
    this.stepBtn.type = 'button';
    this.stepBtn.className = 'sg-dev-btn sg-dev-step-btn';
    this.stepBtn.textContent = '+1 Step';
    this.stepBtn.disabled = true;
    this.setAttr(this.stepBtn, 'title', 'Step 1 tick [.]');
    this.stepBtn.addEventListener('click', this.onStepClick);

    speedControls.append(speedSeg, this.stepBtn);
    speedRow.append(speedLabel, speedControls);

    this.cardEl.append(headerEl, this.metaEl);
    if (campaignRow) {
      this.cardEl.appendChild(campaignRow);
    }
    this.cardEl.append(stageRow, flowRow, timerRow, speedRow);

    if (
      typeof callbacks.onSelectPickupSound === 'function' ||
      typeof callbacks.onPreviewPickupSound === 'function'
    ) {
      const pickupRow = doc.createElement('div');
      pickupRow.className = 'sg-dev-row';
      const pickupLabel = doc.createElement('span');
      pickupLabel.className = 'sg-dev-label';
      pickupLabel.textContent = 'Pickup SFX';
      const pickupControls = doc.createElement('div');
      pickupControls.className = 'sg-dev-speed-row';
      if (typeof callbacks.onSelectPickupSound === 'function') {
        const pickupSeg = doc.createElement('div');
        pickupSeg.className = 'sg-dev-seg';
        for (let i = 0; i < PICKUP_SOUND_OPTIONS.length; i++) {
          const opt = PICKUP_SOUND_OPTIONS[i]!;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'sg-dev-btn';
          btn.dataset.pickupPreset = opt.preset;
          btn.dataset.active = String(opt.preset === 'sack_plop');
          this.setAttr(btn, 'aria-pressed', String(opt.preset === 'sack_plop'));
          btn.textContent = opt.label;
          const handler = (): void => {
            btn.blur?.();
            this.callbacks.onSelectPickupSound?.(opt.preset);
          };
          btn.addEventListener('click', handler);
          this.pickupButtons.push({ preset: opt.preset, btn, handler });
          pickupSeg.appendChild(btn);
        }
        pickupControls.appendChild(pickupSeg);
      }
      if (typeof callbacks.onPreviewPickupSound === 'function') {
        const testSeg = doc.createElement('div');
        testSeg.className = 'sg-dev-seg';
        const testBtn = doc.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'sg-dev-btn';
        testBtn.textContent = 'Test';
        this.setAttr(testBtn, 'title', 'Preview selected pickup sound');
        testBtn.addEventListener('click', this.onPreviewPickupClick);
        const glowBtn = doc.createElement('button');
        glowBtn.type = 'button';
        glowBtn.className = 'sg-dev-btn';
        glowBtn.textContent = 'Glow';
        this.setAttr(glowBtn, 'title', 'Preview selected pickup sound (Golden Glow)');
        glowBtn.addEventListener('click', this.onPreviewGlowClick);
        testSeg.append(testBtn, glowBtn);
        pickupControls.appendChild(testSeg);
        this.previewPickupBtn = testBtn;
        this.previewGlowBtn = glowBtn;
      }
      pickupRow.append(pickupLabel, pickupControls);
      this.cardEl.appendChild(pickupRow);
    }

    if (typeof callbacks.onPreviewDeliverySound === 'function') {
      const deliverRow = doc.createElement('div');
      deliverRow.className = 'sg-dev-row';
      const deliverLabel = doc.createElement('span');
      deliverLabel.className = 'sg-dev-label';
      deliverLabel.textContent = 'Deliver SFX';
      const deliverSeg = doc.createElement('div');
      deliverSeg.className = 'sg-dev-seg';
      const previewSpecs = [
        { key: 'solo1', label: 'Solo 1×', count: 1, childCount: 1, title: 'Preview solo child cheer (1 parcel)' },
        { key: 'solo4', label: 'Solo 4×', count: 4, childCount: 1, title: 'Preview solo child cheer + longer wrapping paper (4 parcels)' },
        { key: 'grp4', label: 'Grp 4×', count: 4, childCount: 3, title: 'Preview multi-child group cheer + wrapping paper (4 parcels)' },
        { key: 'grp10', label: 'Grp 10×', count: 10, childCount: 3, title: 'Preview multi-child group cheer + long wrapping paper (10 parcels)' },
      ] as const;
      for (let i = 0; i < previewSpecs.length; i++) {
        const spec = previewSpecs[i]!;
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'sg-dev-btn';
        btn.dataset.deliverCount = spec.key;
        btn.textContent = spec.label;
        this.setAttr(btn, 'title', spec.title);
        const handler = (): void => {
          btn.blur?.();
          this.callbacks.onPreviewDeliverySound?.(spec.count, spec.childCount);
        };
        btn.addEventListener('click', handler);
        this.deliveryButtons.push({ count: spec.count, btn, handler });
        deliverSeg.appendChild(btn);
      }
      deliverRow.append(deliverLabel, deliverSeg);
      this.cardEl.appendChild(deliverRow);
    }

    if (
      typeof callbacks.onResetSavedState === 'function' ||
      typeof callbacks.onDisableDevMode === 'function'
    ) {
      const footerEl = doc.createElement('div');
      footerEl.className = 'sg-dev-footer';
      if (typeof callbacks.onResetSavedState === 'function') {
        const resetBtn = doc.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'sg-dev-reset-btn';
        resetBtn.textContent = 'Reset Saved State';
        this.setAttr(resetBtn, 'title', 'Clear all saved progress and preferences');
        resetBtn.addEventListener('click', this.onResetSavedClick);
        footerEl.appendChild(resetBtn);
        this.resetSavedBtn = resetBtn;
      }
      if (typeof callbacks.onDisableDevMode === 'function') {
        const disableBtn = doc.createElement('button');
        disableBtn.type = 'button';
        disableBtn.className = 'sg-dev-disable-btn';
        disableBtn.textContent = 'Disable QA Mode';
        disableBtn.addEventListener('click', this.onDisableClick);
        footerEl.appendChild(disableBtn);
        this.disableBtn = disableBtn;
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
    this.setAttr(this.toggleBtn, 'aria-expanded', String(open));
  }

  update(data: DevPanelUpdateData): void {
    if (this.disposed) return;

    const { simState, overlayMode, selectedStageId, stageFlow, autoTimerEnabled, timeScale } = data;
    this.lastOverlayMode = overlayMode;
    this.lastTimeScale = timeScale;
    if (timeScale > 0) {
      this.lastNonZeroTimeScale = timeScale;
    }

    if (selectedStageId !== this.lastSelectedStageId) {
      this.lastSelectedStageId = selectedStageId;
      this.stageSelect.value = selectedStageId;
    }

    const activeLvl =
      data.campaignLevel ?? (simState.campaign.active ? simState.campaign.levelNumber : 0);
    if (this.campaignSelect && activeLvl > 0 && activeLvl !== this.lastCampaignLevel) {
      this.lastCampaignLevel = activeLvl;
      this.campaignSelect.value = String(activeLvl);
    }
    if (this.jumpGoalBtn) {
      const jumpDisabled = overlayMode === 'gameover';
      if (jumpDisabled !== this.lastJumpGoalDisabled) {
        this.lastJumpGoalDisabled = jumpDisabled;
        this.jumpGoalBtn.disabled = jumpDisabled;
      }
    }

    if (stageFlow !== this.lastStageFlow) {
      this.lastStageFlow = stageFlow;
      for (let i = 0; i < this.flowButtons.length; i++) {
        const entry = this.flowButtons[i]!;
        const activeStr = String(entry.flow === stageFlow);
        entry.btn.dataset.active = activeStr;
        this.setAttr(entry.btn, 'aria-pressed', activeStr);
      }
    }

    this.autoTimerChecked = autoTimerEnabled;
    if (autoTimerEnabled !== this.lastAutoTimerEnabled) {
      this.lastAutoTimerEnabled = autoTimerEnabled;
      const checkedStr = String(autoTimerEnabled);
      this.timerSwitchBtn.dataset.checked = checkedStr;
      this.setAttr(this.timerSwitchBtn, 'aria-checked', checkedStr);
    }

    if (timeScale !== this.lastAppliedTimeScale) {
      this.lastAppliedTimeScale = timeScale;
      for (let i = 0; i < this.speedButtons.length; i++) {
        const entry = this.speedButtons[i]!;
        const activeStr = String(Math.abs(entry.scale - timeScale) < 1e-4);
        entry.btn.dataset.active = activeStr;
        this.setAttr(entry.btn, 'aria-pressed', activeStr);
      }
    }

    if (data.pickupSoundPreset && data.pickupSoundPreset !== this.lastPickupSoundPreset) {
      this.lastPickupSoundPreset = data.pickupSoundPreset;
      for (let i = 0; i < this.pickupButtons.length; i++) {
        const entry = this.pickupButtons[i]!;
        const activeStr = String(entry.preset === data.pickupSoundPreset);
        entry.btn.dataset.active = activeStr;
        this.setAttr(entry.btn, 'aria-pressed', activeStr);
      }
    }

    const stepDisabled = !(timeScale === 0 && overlayMode === 'playing');
    if (stepDisabled !== this.lastStepDisabled) {
      this.lastStepDisabled = stepDisabled;
      this.stepBtn.disabled = stepDisabled;
    }

    const activeName = getStageDef(simState.activeStageId)?.name ?? simState.activeStageId;
    const curr = simState.trailWindow.curr;
    let statusText: string;
    if (curr.fork.hasFork) {
      const leftId = curr.fork.leftStageId ?? simState.activeStageId;
      const rightId = curr.fork.rightStageId ?? simState.activeStageId;
      const leftName = getStageDef(leftId)?.name ?? leftId;
      const rightName = getStageDef(rightId)?.name ?? rightId;
      statusText = `${activeName} · Next: L ${leftName} · R ${rightName}`;
    } else {
      const nextId = simState.trailWindow.nextLeft?.stageId ?? simState.activeStageId;
      const nextName = getStageDef(nextId)?.name ?? nextId;
      statusText = `${activeName} · Next: ${nextName}`;
    }
    if (statusText !== this.lastStatusText) {
      this.lastStatusText = statusText;
      this.metaEl.textContent = statusText;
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
    this.campaignSelect?.removeEventListener('change', this.onCampaignChange);
    this.jumpGoalBtn?.removeEventListener('click', this.onJumpGoalClick);
    this.timerSwitchBtn.removeEventListener('click', this.onTimerSwitchClick);
    this.stepBtn.removeEventListener('click', this.onStepClick);
    this.previewPickupBtn?.removeEventListener('click', this.onPreviewPickupClick);
    this.previewGlowBtn?.removeEventListener('click', this.onPreviewGlowClick);
    this.resetSavedBtn?.removeEventListener('click', this.onResetSavedClick);
    this.disableBtn?.removeEventListener('click', this.onDisableClick);

    for (let i = 0; i < this.pickupButtons.length; i++) {
      const entry = this.pickupButtons[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.pickupButtons.length = 0;

    for (let i = 0; i < this.deliveryButtons.length; i++) {
      const entry = this.deliveryButtons[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.deliveryButtons.length = 0;

    for (let i = 0; i < this.flowButtons.length; i++) {
      const entry = this.flowButtons[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.flowButtons.length = 0;

    for (let i = 0; i < this.speedButtons.length; i++) {
      const entry = this.speedButtons[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.speedButtons.length = 0;

    if (this.dockEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.dockEl);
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

  private setAttr(el: HTMLElement, name: string, value: string): void {
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(name, value);
    }
  }
}
