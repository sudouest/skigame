import './soundMixer.css';

import {
  AudioEngine,
  CHAPTER_FANFARE_VARIANT_OPTIONS,
  DEFAULT_DELIVERY_PAPER_SAMPLES,
  DEFAULT_FANFARE_SAMPLES,
  DEFAULT_HANDBELL_SAMPLES,
  DEFAULT_PICKUP_SAMPLES,
  DEFAULT_SAMPLE_MANIFEST,
  DEFAULT_SOLO_CHEER_SAMPLES,
  GOLDEN_GLOW_PRESET_OPTIONS,
  GROUP_CHEER_CLIP_OPTIONS,
  MAX_SOUND_VOLUME,
  MIN_SOUND_VOLUME,
  PICKUP_SOUND_PRESET_OPTIONS,
  SOLO_CHEER_CLIP_OPTIONS,
  TIMEOUT_SOUND_PRESET_OPTIONS,
  clampSoundVolume,
  type GoldenGlowPreset,
  type PickupSoundPreset,
  type SoundVolumeKey,
  type TimeoutSoundPreset,
} from '../audio';
import { AUDITION_GOLDEN_GLOW_SAMPLES } from '../audio/goldenGlowAuditionAssets';
import { AUDITION_TIMEOUT_SAMPLES } from '../audio/timeoutAuditionAssets';
import { EventBus } from '../core/eventBus';
import { clamp, lerp } from '../core/math';
import type { AirliftPhase, ReadonlySimState, SimEventMap, SurfaceType } from '../sim/contracts';
import {
  createDefaultMixerState,
  formatSoundMixerSnippet,
  formatVolumeDb,
  formatVolumePercent,
  readSavedMixerState,
  writeSavedMixerState,
  type SoundMixerState,
} from './soundMixerFormat';

type SkiIntensityPreset = 'cruise' | 'fast' | 'carve' | 'brake';

const SURFACE_OPTIONS: readonly { readonly id: SurfaceType; readonly label: string }[] = [
  { id: 'packed', label: 'Packed Snow' },
  { id: 'powder', label: 'Powder' },
  { id: 'ice', label: 'Ice' },
  { id: 'rock', label: 'Rock' },
];

const SKI_INTENSITY_OPTIONS: readonly { readonly id: SkiIntensityPreset; readonly label: string }[] = [
  { id: 'cruise', label: 'Cruise (14 m/s)' },
  { id: 'fast', label: 'Fast (26 m/s)' },
  { id: 'carve', label: 'Carve (18 m/s)' },
  { id: 'brake', label: 'Brake (14 m/s)' },
];

const HELI_PHASE_OPTIONS: readonly { readonly id: AirliftPhase; readonly label: string }[] = [
  { id: 'approach', label: 'Approach' },
  { id: 'hoist', label: 'Hoist' },
  { id: 'transit', label: 'Transit' },
  { id: 'dropoff', label: 'Dropoff' },
  { id: 'depart', label: 'Depart' },
];

const PARCEL_COUNTS: readonly number[] = [1, 2, 4, 8, 12];

interface CardVolumeBindings {
  readonly card: HTMLElement;
  readonly slider: HTMLInputElement;
  readonly readout: HTMLSpanElement;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(label: string, className = 'mx-btn mx-btn-sm', onClick?: () => void): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function makeSelect<T extends string>(
  labelText: string,
  options: readonly { readonly id: T; readonly label: string }[],
  initialValue: T,
  onChange: (value: T) => void,
): { wrap: HTMLLabelElement; select: HTMLSelectElement } {
  const wrap = el('label', 'mx-select-label', labelText);
  const select = el('select', 'mx-select');
  for (const opt of options) {
    const o = el('option', undefined, opt.label);
    o.value = opt.id;
    select.appendChild(o);
  }
  select.value = initialValue;
  select.addEventListener('change', () => onChange(select.value as T));
  wrap.appendChild(select);
  return { wrap, select };
}

function createMixerSimState(): {
  worldGeneration: number;
  paused: boolean;
  gameOver: boolean;
  elapsedSec: number;
  timeRemainingSec: number;
  clockEnabled: boolean;
  clockDrainRate: number;
  skierState: 'skiing' | 'airlift';
  pushOff: { ready: boolean };
  campaign: { inGoalStage: boolean; transition: { active: boolean; theme: string } };
  surfaceSample: { surfaceType: SurfaceType };
  currSkier: {
    speed: number;
    grounded: boolean;
    contactWeight: number;
    walking: boolean;
    carveAngleRad: number;
    brakeAmount: number;
  };
  currCamera: { posX: number; posY: number; posZ: number };
  airlift: {
    active: boolean;
    phase: AirliftPhase;
    phaseProgress: number;
    heliX: number;
    heliY: number;
    heliZ: number;
  };
} {
  return {
    worldGeneration: 1,
    paused: false,
    gameOver: false,
    elapsedSec: 0,
    timeRemainingSec: 60,
    clockEnabled: false,
    clockDrainRate: 0,
    skierState: 'skiing',
    pushOff: { ready: false },
    campaign: { inGoalStage: false, transition: { active: false, theme: '' } },
    surfaceSample: { surfaceType: 'packed' },
    currSkier: {
      speed: 14,
      grounded: true,
      contactWeight: 1,
      walking: false,
      carveAngleRad: 0,
      brakeAmount: 0,
    },
    currCamera: { posX: 0, posY: 0, posZ: 0 },
    airlift: {
      active: false,
      phase: 'none',
      phaseProgress: 0.5,
      heliX: 0,
      heliY: 14,
      heliZ: 0,
    },
  };
}

function mountSoundMixer(rootEl: HTMLElement): void {
  const eventBus = new EventBus<SimEventMap>();
  const state: SoundMixerState = readSavedMixerState();

  const audio = new AudioEngine(eventBus, {
    initialMuted: false,
    initialPickupSoundPreset: state.pickupPreset,
    initialGoldenGlowPreset: state.goldenGlowPreset,
    initialTimeoutSoundPreset: state.timeoutPreset,
    masterVolume: state.masterVolume,
    soundVolumes: state.volumes,
    enabledFanfareIndices: state.enabledFanfareIndices,
    sampleManifest: DEFAULT_SAMPLE_MANIFEST,
    handbellSamples: DEFAULT_HANDBELL_SAMPLES,
    pickupSamples: DEFAULT_PICKUP_SAMPLES,
    deliveryPaperSamples: DEFAULT_DELIVERY_PAPER_SAMPLES,
    soloCheerSamples: DEFAULT_SOLO_CHEER_SAMPLES,
    fanfareSamples: DEFAULT_FANFARE_SAMPLES,
    goldenGlowSamples: AUDITION_GOLDEN_GLOW_SAMPLES,
    timeoutWhiteoutSamples: AUDITION_TIMEOUT_SAMPLES,
  });

  // Live mixer audition states (separate from persisted volumes)
  let glidePlaying = false;
  let carvePlaying = false;
  let heliPlaying = false;
  let skiSurface: SurfaceType = 'packed';
  let skiIntensity: SkiIntensityPreset = 'cruise';
  let heliPhase: AirliftPhase = 'transit';
  let heliDistM = 16;
  let heliPhaseProgress = 0.5;

  let pickupGlowing = false;
  let deliveryParcelCount = 4;
  let soloWithPaper = false;
  let groupWithPaper = false;
  let soloCycleCursor = 0;
  let groupCycleCursor = 0;
  let landSurface: SurfaceType = 'packed';
  let landSpeed = 18;

  let clockLoopRunning = false;
  let clockTimeRemSec = 15.0;
  let clockAccumSec = 0;
  let clockParity = false;

  const simState = createMixerSimState();
  const volumeBindings = new Map<SoundVolumeKey, CardVolumeBindings>();
  let snippetPre!: HTMLPreElement;
  let statusPill!: HTMLSpanElement;
  let masterSlider!: HTMLInputElement;
  let masterValEl!: HTMLSpanElement;
  let notesArea!: HTMLTextAreaElement;
  let toastEl!: HTMLDivElement;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let clockReadoutEl!: HTMLSpanElement;
  let skiIntensitySelect!: HTMLSelectElement;

  const loopToggleButtons: Array<{ getActive: () => boolean; el: HTMLButtonElement; playLabel: string; stopLabel: string }> = [];

  const refreshLoopToggleButtons = (): void => {
    for (const item of loopToggleButtons) {
      const active = item.getActive();
      item.el.textContent = active ? item.stopLabel : item.playLabel;
      item.el.classList.toggle('mx-btn-active', active);
      item.el.setAttribute('aria-pressed', String(active));
    }
  };

  const applyEngineLoopVolumes = (): void => {
    audio.setSoundVolume('ski_glide', glidePlaying ? state.volumes.ski_glide : 0);
    audio.setSoundVolume('ski_carve', carvePlaying ? state.volumes.ski_carve : 0);
    audio.setSoundVolume('heli_rotor', heliPlaying ? state.volumes.heli_rotor : 0);
  };

  const syncSnippetAndPersist = (): void => {
    snippetPre.textContent = formatSoundMixerSnippet(state);
    writeSavedMixerState(state);
  };

  const showToast = (msg: string): void => {
    toastEl.textContent = msg;
    toastEl.dataset.visible = 'true';
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      toastEl.dataset.visible = 'false';
    }, 2000);
  };

  const copySnippet = async (): Promise<void> => {
    const text = formatSoundMixerSnippet(state);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('Clipboard API unavailable');
      }
      showToast('Copied settings snippet to clipboard!');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(ok ? 'Copied settings snippet to clipboard!' : 'Select and copy the snippet below');
    }
  };

  const markSamplesReady = (): void => {
    statusPill.textContent = 'Samples ready (27 clips)';
    statusPill.dataset.ready = 'true';
  };

  let samplesWatched = false;
  const ensureUnlocked = (): void => {
    audio.unlock();
    if (!samplesWatched) {
      samplesWatched = true;
      statusPill.textContent = 'Loading samples…';
      void audio.whenSamplesReady().then(markSamplesReady);
    }
  };

  const updateVolumeUI = (key: SoundVolumeKey): void => {
    const b = volumeBindings.get(key);
    if (!b) return;
    const v = state.volumes[key];
    b.slider.value = String(Math.round(v * 100));
    b.readout.textContent = `${formatVolumePercent(v)} (${formatVolumeDb(v)})`;
    b.card.dataset.modified = String(Math.abs(v - 1.0) > 0.001);
  };

  const setVolume = (key: SoundVolumeKey, nextMul: number): void => {
    const clamped = clampSoundVolume(nextMul);
    state.volumes[key] = clamped;
    if (key === 'ski_glide' || key === 'ski_carve' || key === 'heli_rotor') {
      applyEngineLoopVolumes();
    } else {
      audio.setSoundVolume(key, clamped);
    }
    updateVolumeUI(key);
    syncSnippetAndPersist();
  };

  const stopAll = (): void => {
    glidePlaying = false;
    carvePlaying = false;
    heliPlaying = false;
    clockLoopRunning = false;
    clockReadoutEl.textContent = '';
    applyEngineLoopVolumes();
    audio.stopAllPreviews();
    refreshLoopToggleButtons();
  };

  const resetAll = (): void => {
    const defaults = createDefaultMixerState();
    state.masterVolume = defaults.masterVolume;
    state.pickupPreset = defaults.pickupPreset;
    state.goldenGlowPreset = defaults.goldenGlowPreset;
    state.timeoutPreset = defaults.timeoutPreset;
    state.enabledFanfareIndices = [...defaults.enabledFanfareIndices];
    state.enabledSoloCheerClips = [...defaults.enabledSoloCheerClips];
    state.enabledGroupCheerClips = [...defaults.enabledGroupCheerClips];
    state.notes = '';
    audio.setMasterVolume(1.0);
    audio.setPickupSoundPreset('sack_plop');
    audio.setGoldenGlowPreset('harp_pluck');
    audio.setTimeoutSoundPreset('alpine_horn');
    audio.setEnabledFanfareIndices(state.enabledFanfareIndices);
    masterSlider.value = '100';
    masterValEl.textContent = '100%';
    notesArea.value = '';
    for (const key of Object.keys(defaults.volumes) as SoundVolumeKey[]) {
      state.volumes[key] = defaults.volumes[key];
      updateVolumeUI(key);
    }
    applyEngineLoopVolumes();
    for (const cb of pickupPresetButtons.entries()) {
      cb[1].classList.toggle('mx-btn-active', cb[0] === state.pickupPreset);
    }
    for (const cb of goldenGlowPresetButtons.entries()) {
      cb[1].classList.toggle('mx-btn-active', cb[0] === state.goldenGlowPreset);
    }
    for (const cb of timeoutPresetButtons.entries()) {
      cb[1].classList.toggle('mx-btn-active', cb[0] === state.timeoutPreset);
    }
    for (const item of fanfareCheckboxes) item.checked = true;
    for (const item of soloCheckboxes) item.checked = true;
    for (const item of groupCheckboxes) item.checked = true;
    syncSnippetAndPersist();
    showToast('Reset all settings to defaults');
  };

  // Build Page Layout
  const page = el('div', 'mx-page');

  // Sticky Header
  const topbar = el('header', 'mx-topbar');
  const topbarInner = el('div', 'mx-topbar-inner');

  const titleBlock = el('div', 'mx-title-block');
  titleBlock.appendChild(el('h1', undefined, 'Before Sunset — Sound Mixer'));
  const subtitle = el('div', 'mx-subtitle');
  subtitle.appendChild(el('span', undefined, 'Audition cues, pick variants & tune relative volumes'));
  statusPill = el('span', 'mx-status-pill', 'Click any Play button to load audio');
  statusPill.dataset.ready = 'false';
  subtitle.appendChild(statusPill);
  titleBlock.appendChild(subtitle);

  const topControls = el('div', 'mx-top-controls');
  const masterBox = el('label', 'mx-master-box', 'Monitor');
  masterSlider = el('input');
  masterSlider.type = 'range';
  masterSlider.min = String(MIN_SOUND_VOLUME * 100);
  masterSlider.max = String(MAX_SOUND_VOLUME * 100);
  masterSlider.step = '5';
  masterSlider.value = String(Math.round(state.masterVolume * 100));
  masterValEl = el('span', 'mx-master-val', formatVolumePercent(state.masterVolume));
  masterSlider.addEventListener('input', () => {
    const val = clampSoundVolume(Number(masterSlider.value) / 100);
    state.masterVolume = val;
    masterValEl.textContent = formatVolumePercent(val);
    audio.setMasterVolume(val);
    syncSnippetAndPersist();
  });
  masterBox.append(masterSlider, masterValEl);

  const copyBtnTop = btn('Copy Settings Snippet', 'mx-btn mx-btn-primary', () => {
    void copySnippet();
  });
  const stopAllBtn = btn('Stop All', 'mx-btn mx-btn-danger', stopAll);
  const resetAllBtn = btn('Reset All', 'mx-btn', resetAll);
  topControls.append(masterBox, stopAllBtn, resetAllBtn, copyBtnTop);

  topbarInner.append(titleBlock, topControls);
  topbar.appendChild(topbarInner);
  page.appendChild(topbar);

  // Intro note
  const intro = el('div', 'mx-intro');
  intro.innerHTML =
    '<strong>Tip:</strong> Leave <strong>Ski Glide</strong> playing in the background while clicking one-shots to judge how loud they feel while skiing. ' +
    'Every slider starts at <strong>100%</strong> (current in-game volume). When finished, press <strong>Copy Settings Snippet</strong> and paste it back into chat.';
  page.appendChild(intro);

  // Card Factory
  const createCard = (
    key: SoundVolumeKey,
    title: string,
    description: string,
  ): { card: HTMLElement; controls: HTMLDivElement; headRight: HTMLDivElement } => {
    const card = el('section', 'mx-card');
    card.dataset.soundKey = key;
    const initialV = state.volumes[key];
    card.dataset.modified = String(Math.abs(initialV - 1.0) > 0.001);

    const head = el('div', 'mx-card-head');
    const headLeft = el('div');
    const heading = el('h3', 'mx-card-title');
    heading.append(
      el('span', undefined, title),
      el('span', 'mx-key-code', key),
      el('span', 'mx-mod-badge', 'Modified'),
    );
    headLeft.append(heading, el('p', 'mx-card-desc', description));
    const headRight = el('div', 'mx-controls');
    head.append(headLeft, headRight);

    const volRow = el('div', 'mx-vol-row');
    volRow.appendChild(el('span', 'mx-vol-label', 'Vol'));
    const slider = el('input');
    slider.type = 'range';
    slider.min = String(MIN_SOUND_VOLUME * 100);
    slider.max = String(MAX_SOUND_VOLUME * 100);
    slider.step = '5';
    slider.value = String(Math.round(initialV * 100));
    slider.setAttribute('aria-label', `${title} volume`);
    const readout = el(
      'span',
      'mx-vol-readout',
      `${formatVolumePercent(initialV)} (${formatVolumeDb(initialV)})`,
    );
    slider.addEventListener('input', () => {
      setVolume(key, Number(slider.value) / 100);
    });
    const resetOne = btn('100%', 'mx-btn mx-btn-sm', () => setVolume(key, 1.0));
    volRow.append(slider, readout, resetOne);

    const controls = el('div', 'mx-controls');
    card.append(head, volRow, controls);
    volumeBindings.set(key, { card, slider, readout });
    return { card, controls, headRight };
  };

  const addSection = (title: string): HTMLDivElement => {
    const sec = el('section', 'mx-section');
    sec.appendChild(el('h2', 'mx-section-title', title));
    const grid = el('div', 'mx-grid');
    sec.appendChild(grid);
    page.appendChild(sec);
    return grid;
  };

  // --- Section 1: Continuous Loops ---
  const loopGrid = addSection('Continuous Loops (can run in background)');

  {
    const { card, controls, headRight } = createCard(
      'ski_glide',
      'Ski Glide',
      'Quieter snow-scrape base loop while grounded and moving > 1 m/s.',
    );
    const toggle = btn('Play Loop', 'mx-btn mx-btn-sm', () => {
      ensureUnlocked();
      glidePlaying = !glidePlaying;
      if (glidePlaying) heliPlaying = false;
      applyEngineLoopVolumes();
      refreshLoopToggleButtons();
    });
    loopToggleButtons.push({
      getActive: () => glidePlaying,
      el: toggle,
      playLabel: 'Play Loop',
      stopLabel: 'Stop Loop',
    });
    headRight.appendChild(toggle);
    controls.append(
      makeSelect('Surface ', SURFACE_OPTIONS, skiSurface, (v) => {
        skiSurface = v;
      }).wrap,
    );
    const intensityCtrl = makeSelect('Motion ', SKI_INTENSITY_OPTIONS, skiIntensity, (v) => {
      skiIntensity = v;
    });
    skiIntensitySelect = intensityCtrl.select;
    controls.appendChild(intensityCtrl.wrap);
    loopGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'ski_carve',
      'Ski Carve / Brake',
      'Louder edge-bite spray layered over glide during turns or braking.',
    );
    const toggle = btn('Play Loop', 'mx-btn mx-btn-sm', () => {
      ensureUnlocked();
      carvePlaying = !carvePlaying;
      if (carvePlaying) {
        heliPlaying = false;
        if (skiIntensity === 'cruise' || skiIntensity === 'fast') {
          skiIntensity = 'carve';
          skiIntensitySelect.value = 'carve';
        }
      }
      applyEngineLoopVolumes();
      refreshLoopToggleButtons();
    });
    loopToggleButtons.push({
      getActive: () => carvePlaying,
      el: toggle,
      playLabel: 'Play Loop',
      stopLabel: 'Stop Loop',
    });
    headRight.appendChild(toggle);
    controls.appendChild(
      el('span', 'mx-card-desc', 'Uses the Surface & Motion selectors from Ski Glide above.'),
    );
    loopGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'heli_rotor',
      'Rescue Helicopter Rotor',
      'Blade-slap chop + turbine hum attenuated by camera distance (18–75 m).',
    );
    const toggle = btn('Play Loop', 'mx-btn mx-btn-sm', () => {
      ensureUnlocked();
      heliPlaying = !heliPlaying;
      if (heliPlaying) {
        glidePlaying = false;
        carvePlaying = false;
        heliPhaseProgress = heliPhase === 'approach' || heliPhase === 'depart' ? 0 : 0.5;
      }
      applyEngineLoopVolumes();
      refreshLoopToggleButtons();
    });
    loopToggleButtons.push({
      getActive: () => heliPlaying,
      el: toggle,
      playLabel: 'Play Loop',
      stopLabel: 'Stop Loop',
    });
    headRight.appendChild(toggle);
    controls.append(
      makeSelect('Phase ', HELI_PHASE_OPTIONS, heliPhase, (v) => {
        heliPhase = v;
        heliPhaseProgress = v === 'approach' || v === 'depart' ? 0 : 0.5;
      }).wrap,
    );
    const distLabel = el('label', 'mx-select-label', 'Dist ');
    const distSlider = el('input');
    distSlider.type = 'range';
    distSlider.min = '10';
    distSlider.max = '75';
    distSlider.step = '1';
    distSlider.value = String(heliDistM);
    const distVal = el('span', 'mx-key-code', `${heliDistM} m`);
    distSlider.addEventListener('input', () => {
      heliDistM = Number(distSlider.value);
      distVal.textContent = `${heliDistM} m`;
    });
    distLabel.append(distSlider, distVal);
    controls.appendChild(distLabel);
    loopGrid.appendChild(card);
  }

  // --- Section 2: Movement & Hazards ---
  const moveGrid = addSection('Movement & Hazards');

  {
    const { card, headRight } = createCard(
      'push_off',
      'Push-Off',
      'Pole-plant click + snow launch burst leaving the start gate.',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewPushOff();
      }),
    );
    moveGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'ski_land',
      'Ski Landing',
      'Snow/ice/rock touchdown thud after being airborne >= 0.14 s.',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewSkiLand(landSpeed, landSurface);
      }),
    );
    controls.append(
      makeSelect('Surface ', SURFACE_OPTIONS, landSurface, (v) => {
        landSurface = v;
      }).wrap,
      makeSelect(
        'Speed ',
        [
          { id: '12', label: 'Slow (12 m/s)' },
          { id: '18', label: 'Normal (18 m/s)' },
          { id: '22', label: 'Fast (22 m/s)' },
        ],
        String(landSpeed),
        (v) => {
          landSpeed = Number(v);
        },
      ).wrap,
    );
    moveGrid.appendChild(card);
  }

  {
    const { card, headRight } = createCard(
      'impact_stumble',
      'Stumble Impact',
      'Glancing collision bump & snow puff (non-fatal obstacle hit).',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewImpactStumble();
      }),
    );
    moveGrid.appendChild(card);
  }

  {
    const { card, headRight } = createCard(
      'impact_wipeout',
      'Wipeout Impact',
      'Heavy crash thud & tumble whoosh (also ducks the ski bus).',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewImpactWipeout();
      }),
    );
    moveGrid.appendChild(card);
  }

  // --- Section 3: Presents, Deliveries & Gates ---
  const deliveryGrid = addSection('Presents, Deliveries & Gates');
  const pickupPresetButtons = new Map<PickupSoundPreset, HTMLButtonElement>();
  const goldenGlowPresetButtons = new Map<GoldenGlowPreset, HTMLButtonElement>();
  const soloCheckboxes: HTMLInputElement[] = [];
  const groupCheckboxes: HTMLInputElement[] = [];

  {
    const { card, controls, headRight } = createCard(
      'present_pickup',
      'Present Pickup',
      'Select & audition the pickup foley preset (default: Cloth Sack Plop).',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewPresentPickup(pickupGlowing);
      }),
    );
    for (const opt of PICKUP_SOUND_PRESET_OPTIONS) {
      const b = btn(
        opt.label,
        `mx-btn mx-btn-sm${state.pickupPreset === opt.id ? ' mx-btn-active' : ''}`,
        () => {
          ensureUnlocked();
          state.pickupPreset = opt.id;
          audio.setPickupSoundPreset(opt.id);
          for (const [id, button] of pickupPresetButtons.entries()) {
            button.classList.toggle('mx-btn-active', id === opt.id);
          }
          syncSnippetAndPersist();
          audio.previewPresentPickup(pickupGlowing);
        },
      );
      pickupPresetButtons.set(opt.id, b);
      controls.appendChild(b);
    }
    const glowWrap = el('label', 'mx-chip-check');
    const glowCb = el('input');
    glowCb.type = 'checkbox';
    glowCb.checked = pickupGlowing;
    glowCb.addEventListener('change', () => {
      pickupGlowing = glowCb.checked;
    });
    glowWrap.append(glowCb, el('span', undefined, 'Golden Glow'));
    controls.appendChild(glowWrap);
    deliveryGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'golden_glow',
      'Golden Glow Chime',
      'Select & audition the slalom-gate golden glow chime (default: Solo Harp Pluck).',
    );
    headRight.appendChild(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewGoldenGlow();
      }),
    );
    for (const opt of GOLDEN_GLOW_PRESET_OPTIONS) {
      const b = btn(
        opt.label,
        `mx-btn mx-btn-sm${state.goldenGlowPreset === opt.id ? ' mx-btn-active' : ''}`,
        () => {
          ensureUnlocked();
          state.goldenGlowPreset = opt.id;
          audio.setGoldenGlowPreset(opt.id);
          for (const [id, button] of goldenGlowPresetButtons.entries()) {
            button.classList.toggle('mx-btn-active', id === opt.id);
          }
          syncSnippetAndPersist();
          audio.previewGoldenGlow(opt.id);
        },
      );
      goldenGlowPresetButtons.set(opt.id, b);
      controls.appendChild(b);
    }
    deliveryGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'deliver_paper',
      'Delivery Wrapping Paper',
      'Proportional crinkle duration (0.55–2.75 s) layered underneath cheering.',
    );
    headRight.appendChild(
      btn('Paper Only', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewPresentDelivery(deliveryParcelCount, 1, 'paper');
      }),
    );
    controls.append(
      makeSelect(
        'Parcels ',
        PARCEL_COUNTS.map((n) => ({ id: String(n), label: `${n}` })),
        String(deliveryParcelCount),
        (v) => {
          deliveryParcelCount = Number(v);
        },
      ).wrap,
      btn('w/ Solo Cheer', 'mx-btn mx-btn-sm', () => {
        ensureUnlocked();
        audio.previewPresentDelivery(deliveryParcelCount, 1, 'both');
      }),
      btn('w/ Group Cheer', 'mx-btn mx-btn-sm', () => {
        ensureUnlocked();
        audio.previewPresentDelivery(deliveryParcelCount, 2, 'both');
      }),
    );
    deliveryGrid.appendChild(card);
  }

  const bindKeepOneCheckbox = (
    list: number[],
    index: number,
    checkbox: HTMLInputElement,
  ): void => {
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        if (!list.includes(index)) {
          list.push(index);
          list.sort((a, b) => a - b);
        }
      } else if (list.length <= 1) {
        checkbox.checked = true;
        showToast('Keep at least one option selected');
        return;
      } else {
        const pos = list.indexOf(index);
        if (pos >= 0) list.splice(pos, 1);
      }
      if (list === state.enabledFanfareIndices) {
        audio.setEnabledFanfareIndices(state.enabledFanfareIndices);
      }
      syncSnippetAndPersist();
    });
  };

  {
    const { card, controls, headRight } = createCard(
      'child_cheer_solo',
      'Solo Child Cheer',
      'Single-child delivery zones (childVisuals.length === 1).',
    );
    headRight.appendChild(
      btn('Cycle Enabled', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        const pool = state.enabledSoloCheerClips;
        const idx = pool[soloCycleCursor % pool.length] ?? 0;
        soloCycleCursor++;
        audio.previewPresentDelivery(deliveryParcelCount, 1, soloWithPaper ? 'both' : 'cheer', idx);
      }),
    );
    for (const opt of SOLO_CHEER_CLIP_OPTIONS) {
      const pair = el('div', 'mx-pair');
      pair.appendChild(
        btn(opt.label, 'mx-btn mx-btn-sm', () => {
          ensureUnlocked();
          audio.previewPresentDelivery(
            deliveryParcelCount,
            1,
            soloWithPaper ? 'both' : 'cheer',
            opt.index,
          );
        }),
      );
      const wrap = el('label', 'mx-chip-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.enabledSoloCheerClips.includes(opt.index);
      bindKeepOneCheckbox(state.enabledSoloCheerClips, opt.index, cb);
      soloCheckboxes.push(cb);
      wrap.append(cb, el('span', undefined, `Keep #${opt.index + 1}`));
      pair.appendChild(wrap);
      controls.appendChild(pair);
    }
    const paperWrap = el('label', 'mx-chip-check');
    const paperCb = el('input');
    paperCb.type = 'checkbox';
    paperCb.checked = soloWithPaper;
    paperCb.addEventListener('change', () => {
      soloWithPaper = paperCb.checked;
    });
    paperWrap.append(paperCb, el('span', undefined, 'With Paper'));
    controls.appendChild(paperWrap);
    deliveryGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'children_cheer_group',
      'Group Children Cheer',
      'Multi-child delivery zones (sled duo & village plaza).',
    );
    headRight.appendChild(
      btn('Cycle Enabled', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        const pool = state.enabledGroupCheerClips;
        const idx = pool[groupCycleCursor % pool.length] ?? 0;
        groupCycleCursor++;
        audio.previewPresentDelivery(
          deliveryParcelCount,
          2,
          groupWithPaper ? 'both' : 'cheer',
          idx,
        );
      }),
    );
    for (const opt of GROUP_CHEER_CLIP_OPTIONS) {
      const pair = el('div', 'mx-pair');
      pair.appendChild(
        btn(opt.label, 'mx-btn mx-btn-sm', () => {
          ensureUnlocked();
          audio.previewPresentDelivery(
            deliveryParcelCount,
            2,
            groupWithPaper ? 'both' : 'cheer',
            opt.index,
          );
        }),
      );
      const wrap = el('label', 'mx-chip-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.enabledGroupCheerClips.includes(opt.index);
      bindKeepOneCheckbox(state.enabledGroupCheerClips, opt.index, cb);
      groupCheckboxes.push(cb);
      wrap.append(cb, el('span', undefined, `Keep #${opt.index + 1}`));
      pair.appendChild(wrap);
      controls.appendChild(pair);
    }
    const paperWrap = el('label', 'mx-chip-check');
    const paperCb = el('input');
    paperCb.type = 'checkbox';
    paperCb.checked = groupWithPaper;
    paperCb.addEventListener('change', () => {
      groupWithPaper = paperCb.checked;
    });
    paperWrap.append(paperCb, el('span', undefined, 'With Paper'));
    controls.appendChild(paperWrap);
    deliveryGrid.appendChild(card);
  }

  // --- Section 4: Clock, Chapter End & Timeout ---
  const endGrid = addSection('Clock, Chapter End & Timeout');
  const fanfareCheckboxes: HTMLInputElement[] = [];
  const timeoutPresetButtons = new Map<TimeoutSoundPreset, HTMLButtonElement>();

  {
    const { card, controls, headRight } = createCard(
      'clock_tick',
      'Low-Time Clock Tick',
      '1 s interval from 15 s → 5 s, accelerating down to 0.25 s at 1.5 s remaining.',
    );
    headRight.appendChild(
      btn('Tick', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        clockParity = !clockParity;
        audio.previewClockTick(0.65, clockParity);
      }),
    );
    const loopBtn = btn('Play 15s → 0s Ramp', 'mx-btn mx-btn-sm', () => {
      ensureUnlocked();
      clockLoopRunning = !clockLoopRunning;
      if (clockLoopRunning) {
        clockTimeRemSec = 15.0;
        clockAccumSec = 1.0; // fire immediately on start
        clockParity = false;
      } else {
        clockReadoutEl.textContent = '';
      }
      refreshLoopToggleButtons();
    });
    loopToggleButtons.push({
      getActive: () => clockLoopRunning,
      el: loopBtn,
      playLabel: 'Play 15s → 0s Ramp',
      stopLabel: 'Stop Ramp',
    });
    clockReadoutEl = el('span', 'mx-clock-readout', '');
    controls.append(loopBtn, clockReadoutEl);
    endGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'chapter_fanfare',
      'Chapter Complete Sting',
      'Randomly picks from the checked variants on completing a chapter.',
    );
    headRight.appendChild(
      btn('Play Random', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewChapterFanfare(undefined);
      }),
    );
    for (const opt of CHAPTER_FANFARE_VARIANT_OPTIONS) {
      const pair = el('div', 'mx-pair');
      pair.appendChild(
        btn(opt.label, 'mx-btn mx-btn-sm', () => {
          ensureUnlocked();
          audio.previewChapterFanfare(opt.index);
        }),
      );
      const wrap = el('label', 'mx-chip-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.enabledFanfareIndices.includes(opt.index);
      bindKeepOneCheckbox(state.enabledFanfareIndices, opt.index, cb);
      fanfareCheckboxes.push(cb);
      wrap.append(cb, el('span', undefined, `Keep ${opt.id}`));
      pair.appendChild(wrap);
      controls.appendChild(pair);
    }
    endGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'timeout_whiteout',
      'Timeout / Sundown',
      'Sundown call when the clock runs out (default: Alpine Horn). Followed 1.45 s later by Whiteout & Angels.',
    );
    headRight.append(
      btn('Play', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewTimeoutWhiteout();
      }),
      btn('Play Full Sequence (6.2 s)', 'mx-btn mx-btn-sm', () => {
        ensureUnlocked();
        audio.previewTimeoutSequence();
      }),
    );
    for (const opt of TIMEOUT_SOUND_PRESET_OPTIONS) {
      const b = btn(
        opt.label,
        `mx-btn mx-btn-sm${state.timeoutPreset === opt.id ? ' mx-btn-active' : ''}`,
        () => {
          ensureUnlocked();
          state.timeoutPreset = opt.id;
          audio.setTimeoutSoundPreset(opt.id);
          for (const [id, button] of timeoutPresetButtons.entries()) {
            button.classList.toggle('mx-btn-active', id === opt.id);
          }
          syncSnippetAndPersist();
          audio.previewTimeoutWhiteout(opt.id);
        },
      );
      timeoutPresetButtons.set(opt.id, b);
      controls.appendChild(b);
    }
    endGrid.appendChild(card);
  }

  {
    const { card, controls, headRight } = createCard(
      'whiteout_angels',
      'Whiteout & Angels',
      'Whiteout veil & descending angels (4.75 s), timed to end as the angels disappear from screen.',
    );
    headRight.appendChild(
      btn('Play (4.75 s)', 'mx-btn mx-btn-sm mx-btn-amber', () => {
        ensureUnlocked();
        audio.previewWhiteoutAngels();
      }),
    );
    controls.appendChild(
      btn('Play Full Sequence (6.2 s)', 'mx-btn mx-btn-sm', () => {
        ensureUnlocked();
        audio.previewTimeoutSequence();
      }),
    );
    endGrid.appendChild(card);
  }

  // --- Export Card ---
  const exportCard = el('section', 'mx-export-card');
  const exportHead = el('div', 'mx-export-head');
  exportHead.append(
    el('h2', undefined, 'Export Settings Snippet'),
    btn('Copy Settings Snippet', 'mx-btn mx-btn-primary', () => {
      void copySnippet();
    }),
  );

  const notesWrap = el('div');
  const notesLabel = el('label', 'mx-field-label', 'Optional Notes (included in copied snippet)');
  notesLabel.htmlFor = 'mx-notes';
  notesArea = el('textarea', 'mx-textarea');
  notesArea.id = 'mx-notes';
  notesArea.rows = 2;
  notesArea.placeholder = 'e.g. "Drop the ski landing a bit more, keep harp + sleigh only..."';
  notesArea.value = state.notes;
  notesArea.addEventListener('input', () => {
    state.notes = notesArea.value;
    syncSnippetAndPersist();
  });
  notesWrap.append(notesLabel, notesArea);

  snippetPre = el('pre', 'mx-snippet-pre');
  snippetPre.textContent = formatSoundMixerSnippet(state);
  exportCard.append(exportHead, notesWrap, snippetPre);
  page.appendChild(exportCard);

  toastEl = el('div', 'mx-toast');
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.dataset.visible = 'false';

  rootEl.append(page, toastEl);
  refreshLoopToggleButtons();

  // Continuous loop driver (drives SkiSurfaceSynth, HeliRotorSynth, and optional 15s clock ramp)
  let lastFrameMs = performance.now();
  let rafId = 0;

  const tickFrame = (nowMs: number): void => {
    const dt = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;

    if (glidePlaying || carvePlaying || heliPlaying) {
      if (heliPlaying) {
        if (heliPhase === 'approach' || heliPhase === 'depart') {
          heliPhaseProgress = (heliPhaseProgress + dt * 0.32) % 1.0;
        } else {
          heliPhaseProgress = 0.5;
        }
        simState.skierState = 'airlift';
        simState.airlift.active = true;
        simState.airlift.phase = heliPhase;
        simState.airlift.phaseProgress = heliPhaseProgress;
        simState.airlift.heliY = heliDistM;
        simState.currSkier.speed = 0;
        simState.currSkier.grounded = false;
        simState.currSkier.contactWeight = 0;
      } else {
        simState.skierState = 'skiing';
        simState.airlift.active = false;
        simState.airlift.phase = 'none';
        simState.surfaceSample.surfaceType = skiSurface;
        simState.currSkier.grounded = true;
        simState.currSkier.contactWeight = 1;
        simState.currSkier.walking = false;
        if (skiIntensity === 'cruise') {
          simState.currSkier.speed = 14;
          simState.currSkier.carveAngleRad = carvePlaying && !glidePlaying ? 0.55 : 0;
          simState.currSkier.brakeAmount = 0;
        } else if (skiIntensity === 'fast') {
          simState.currSkier.speed = 26;
          simState.currSkier.carveAngleRad = carvePlaying && !glidePlaying ? 0.55 : 0;
          simState.currSkier.brakeAmount = 0;
        } else if (skiIntensity === 'carve') {
          simState.currSkier.speed = 18;
          simState.currSkier.carveAngleRad = 0.65;
          simState.currSkier.brakeAmount = 0;
        } else {
          simState.currSkier.speed = 14;
          simState.currSkier.carveAngleRad = 0;
          simState.currSkier.brakeAmount = 0.9;
        }
      }
      audio.sync(simState as unknown as ReadonlySimState, 'playing', dt);
    } else {
      audio.sync(simState as unknown as ReadonlySimState, 'start', dt);
    }

    if (clockLoopRunning) {
      clockTimeRemSec -= dt;
      if (clockTimeRemSec <= 0) {
        clockLoopRunning = false;
        clockReadoutEl.textContent = '0.0 s (done)';
        refreshLoopToggleButtons();
      } else {
        clockReadoutEl.textContent = `${clockTimeRemSec.toFixed(1)} s remaining`;
        let intervalSec = 1.0;
        if (clockTimeRemSec <= 5.0) {
          const critT = clamp((5.0 - clockTimeRemSec) / (5.0 - 1.5), 0, 1);
          intervalSec = lerp(0.5, 0.25, critT);
        }
        clockAccumSec += dt;
        if (clockAccumSec >= intervalSec) {
          clockAccumSec -= intervalSec;
          const urgency01 = clamp((15.0 - clockTimeRemSec) / 15.0, 0, 1);
          audio.previewClockTick(urgency01, clockParity);
          clockParity = !clockParity;
        }
      }
    }

    rafId = requestAnimationFrame(tickFrame);
  };

  rafId = requestAnimationFrame(tickFrame);

  window.addEventListener(
    'pagehide',
    () => {
      cancelAnimationFrame(rafId);
      if (toastTimer !== null) clearTimeout(toastTimer);
      audio.dispose();
    },
    { once: true },
  );
}

const root = document.getElementById('mixer-root');
if (root) {
  mountSoundMixer(root);
}
