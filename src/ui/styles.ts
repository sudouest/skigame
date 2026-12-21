/**
 * Warm Parchment & Carved-Wood Storybook Folk-Tale HUD Stylesheet.
 * Features double-rimmed carved wood (#7D5436) frames over warm parchment (#F7EEDB),
 * subtle corner folk-leaf flourishes, floating world-space pickup callouts,
 * wavy parchment delivery scrolls, and accessible low-time cues.
 */
export const HUD_STYLES = `
:root {
  --sg-font-display: 'Fraunces', Georgia, 'Times New Roman', serif;
  --sg-font-ui: 'Outfit', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  --sg-font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace;

  --sg-paper: #F7EEDB;
  --sg-paper-bright: #FDF8EC;
  --sg-paper-warm: #EDE0C4;
  --sg-wood: #7D5436;
  --sg-wood-dark: #543620;
  --sg-wood-light: #B88B5E;
  --sg-ink: #3B2313;
  --sg-ink-soft: #63432D;
  --sg-ink-muted: #84654E;

  --sg-vermilion: #C94534;
  --sg-coral: #E56F4A;
  --sg-marigold: #F2AD26;
  --sg-gold-bright: #FFE066;
  --sg-pine: #3F735B;
  --sg-pine-bright: #518E72;
  --sg-cobalt: #2E649E;

  --sg-parchment: #F7EEDB;
  --sg-card-ivory: #FBF6EB;
  --sg-card-border: #CBB99D;
  --sg-card-selected-fill: #F8E5B5;
  --sg-card-selected-crimson: #B83A2D;
  --sg-card-selected-gold: #D69A38;
  --sg-title-navy: #1E313E;
  --sg-section-brown: #6E472B;
  --sg-body-charcoal: #1F2428;
  --sg-steer-track: #DFCDAE;
  --sg-steer-pine: #356347;
  --sg-help-wood: #D8B78E;
  --sg-cta-crimson: #C23B2B;
  --sg-folk-crimson: #C43E32;
  --sg-folk-green: #3A6B4C;
  --sg-folk-ochre: #D98A3C;

  --sg-border: 2.5px solid var(--sg-wood);
  --sg-border-heavy: 3px solid var(--sg-wood-dark);
  --sg-shadow-pill: 0 3px 0 rgba(84, 54, 32, 0.92), inset 0 0 0 2px var(--sg-wood-light);
  --sg-shadow-chip: 2px 3px 0 rgba(84, 54, 32, 0.9);
  --sg-shadow-modal: 0 7px 0 rgba(84, 54, 32, 0.95), inset 0 0 0 2px var(--sg-wood-light);
}

.sg-root {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  font-family: var(--sg-font-ui);
  color: var(--sg-ink);
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
  box-sizing: border-box;
}

.sg-hidden {
  display: none !important;
}

/* Warm Sunset Peripheral Vignette Reminder (continuously faded by sunset warmth/pulse) */
.sg-sunset-vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(
    ellipse at center,
    rgba(242, 173, 38, 0) 56%,
    rgba(229, 111, 74, 0.28) 84%,
    rgba(201, 69, 52, 0.56) 100%
  );
  will-change: opacity;
  z-index: 1;
}

/* Top HUD Row: Single Unified Carved-Wood Parchment Plaque (Score | Sunset Bar | Pause) */
.sg-topbar {
  position: absolute;
  top: max(10px, calc(env(safe-area-inset-top) + 4px));
  left: max(10px, calc(env(safe-area-inset-left) + 4px));
  right: max(10px, calc(env(safe-area-inset-right) + 4px));
  display: flex;
  justify-content: center;
  pointer-events: none;
  z-index: 4;
}

.sg-hud-bar {
  position: relative;
  width: min(100%, 540px);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 26px;
  background: linear-gradient(180deg, #FBF4E4 0%, #F7EEDB 56%, #EEDDC0 100%);
  border: 3px solid var(--sg-wood);
  border-radius: 15px;
  box-shadow:
    0 3px 0 rgba(84, 54, 32, 0.92),
    0 6px 14px rgba(59, 35, 19, 0.22),
    inset 0 0 0 2px #C8A16E,
    inset 0 0 0 3.5px rgba(125, 84, 54, 0.42);
  color: var(--sg-ink);
  box-sizing: border-box;
  transition: box-shadow 0.22s ease;
}

.sg-hud-bar.sg-golden-active {
  box-shadow:
    0 3px 0 rgba(84, 54, 32, 0.92),
    0 6px 14px rgba(59, 35, 19, 0.22),
    inset 0 0 0 2px #C8A16E,
    inset 0 0 0 3.5px rgba(125, 84, 54, 0.42),
    0 0 18px rgba(255, 214, 72, 0.58);
}

.sg-bar-flourish {
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  opacity: 0.95;
}

.sg-bar-flourish-left {
  left: 4px;
}

.sg-bar-flourish-right {
  right: 4px;
}

.sg-bar-flourish svg {
  width: 100%;
  height: 100%;
  max-height: 40px;
  display: block;
}

.sg-score-seg {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 132px;
  width: 132px;
  min-width: 132px;
  box-sizing: border-box;
}

.sg-gift-icon {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-gift-icon svg {
  width: 26px;
  height: 26px;
  display: block;
}

.sg-score-value {
  font-family: var(--sg-font-display);
  font-size: 24px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  white-space: nowrap;
  color: #24333E;
  transition: transform 0.14s ease;
}

.sg-distance-seg {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  min-width: 132px;
  box-sizing: border-box;
}

.sg-distance-icon {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-distance-icon svg {
  width: 26px;
  height: 26px;
  display: block;
}

.sg-distance-value {
  font-family: var(--sg-font-display);
  font-size: 24px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  white-space: nowrap;
  color: #24333E;
}

.sg-bar-divider {
  width: 14px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-bar-divider svg {
  width: 14px;
  height: 34px;
  display: block;
}

/* Stylized Sunset Progress Bar (Morning Sky -> Starry Night Mountain Ridge) */
.sg-sunset-track-wrap {
  position: relative;
  flex: 1;
  min-width: 108px;
  height: 30px;
  display: flex;
  align-items: center;
  overflow: visible;
}

.sg-sunset-track-wrap.sg-sunset-scrubbable {
  pointer-events: auto;
  cursor: grab;
  touch-action: none;
}

.sg-sunset-track-wrap.sg-sunset-scrubbable.sg-sunset-scrubbing {
  cursor: grabbing;
}

.sg-sunset-track-wrap.sg-sunset-scrubbable .sg-sunset-sun-marker {
  pointer-events: auto;
}

.sg-sunset-track {
  position: relative;
  width: 100%;
  height: 26px;
  border-radius: 999px;
  border: 2px solid #9B4A30;
  overflow: hidden;
  background: linear-gradient(
    90deg,
    #99D0EE 0%,
    #BCE3F8 18%,
    #8DC0E9 35%,
    #5D81C8 48%,
    #34448E 61%,
    #1D245E 75%,
    #14194A 89%,
    #0E123C 100%
  );
  box-shadow:
    inset 0 1.5px 3px rgba(59, 35, 19, 0.34),
    0 1px 0 rgba(255, 250, 238, 0.75);
  box-sizing: border-box;
}

.sg-sunset-sky-warmth {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    rgba(245, 166, 68, 0.1) 0%,
    rgba(236, 114, 52, 0.16) 55%,
    rgba(196, 56, 40, 0.18) 100%
  );
  will-change: opacity;
}

.sg-sunset-morning-art {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 90px;
  pointer-events: none;
}

.sg-sunset-ridge-art {
  position: absolute;
  right: -1px;
  top: 0;
  bottom: 0;
  width: 132px;
  pointer-events: none;
}

.sg-sunset-morning-art svg,
.sg-sunset-ridge-art svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-sunset-sun-lane {
  position: absolute;
  left: 16px;
  right: 20px;
  top: 50%;
  height: 0;
  pointer-events: none;
}

.sg-sunset-sun-marker {
  position: absolute;
  top: 0;
  left: 0%;
  width: 38px;
  height: 38px;
  transform: translate(-50%, -50%);
  pointer-events: none;
  will-change: left;
  z-index: 2;
}

.sg-sunset-sun-halo {
  position: absolute;
  inset: -13px;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    rgba(255, 224, 104, 0.7) 0%,
    rgba(255, 174, 56, 0.36) 54%,
    rgba(255, 110, 40, 0) 80%
  );
  opacity: 0;
  will-change: transform, opacity;
}

.sg-sunset-sun-rays {
  position: absolute;
  inset: -11px;
  opacity: 0;
  color: #FF9436;
  will-change: transform, opacity;
}

.sg-sunset-sun-rays svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-sunset-sun-emblem {
  position: relative;
  width: 38px;
  height: 38px;
  display: block;
  filter: drop-shadow(0 1.5px 2px rgba(84, 44, 16, 0.38));
  will-change: transform;
}

.sg-sun-rays-outer {
  fill: #F9C63F;
  stroke: #8D4F18;
}

.sg-sun-rays-inner {
  fill: #F4A623;
  stroke: #8D4F18;
}

.sg-sun-face {
  fill: #FFE169;
  stroke: #8D4F18;
}

.sg-sun-cheek {
  fill: #F59D42;
}

.sg-sun-detail {
  stroke: #8D4F18;
}

.sg-icon-btn {
  pointer-events: auto;
  cursor: pointer;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 32px;
  padding: 0;
  border-radius: 9px;
  border: 2.5px solid var(--sg-wood);
  background: linear-gradient(180deg, #F5E6C8 0%, #E4C998 100%);
  box-shadow: inset 0 0 0 1.5px #BA8E5E, 0 2px 0 rgba(84, 54, 32, 0.8);
  color: var(--sg-ink);
  opacity: 0.94;
  transition: opacity 0.16s ease, transform 0.1s ease, background-color 0.14s ease;
  flex-shrink: 0;
}

.sg-icon-btn:hover {
  opacity: 1;
  background: var(--sg-paper-bright);
}

.sg-icon-btn:active {
  transform: translateY(2px);
  box-shadow: 0 1px 0 var(--sg-wood-dark);
}

.sg-icon-btn svg {
  width: 13px;
  height: 13px;
  display: block;
}

.sg-icon-play {
  display: none;
}

.sg-btn-pause[data-paused='true'] .sg-icon-pause {
  display: none;
}

.sg-btn-pause[data-paused='true'] .sg-icon-play {
  display: inline-flex;
}

/* World-Space Pop-up Layer (pooled delivery value callouts positioned in 2D via 3D camera projection) */
.sg-world-popups {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 3;
}

/* Lightweight Floating Value Callout Above Children on Delivery */
.sg-world-delivery {
  position: absolute;
  top: 0;
  left: 0;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 1px;
  padding: 16px 14px 4px;
  pointer-events: none;
  will-change: transform, opacity;
}

.sg-world-delivery-glow {
  position: absolute;
  inset: -14px -18px -10px;
  pointer-events: none;
  background: radial-gradient(
    circle at 50% 58%,
    rgba(255, 245, 202, 0.72) 0%,
    rgba(255, 224, 138, 0.34) 44%,
    rgba(255, 210, 110, 0) 74%
  );
}

.sg-world-delivery-sparkles {
  position: absolute;
  left: 50%;
  top: -22px;
  width: 64px;
  height: 42px;
  transform: translateX(-50%);
  pointer-events: none;
  opacity: 0.9;
}

.sg-world-delivery-sparkles svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-world-delivery-points {
  position: relative;
  font-family: var(--sg-font-display);
  font-size: 23px;
  font-weight: 800;
  line-height: 1.04;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: #9F5F18;
  text-shadow:
    0 1px 0 rgba(255, 252, 242, 0.96),
    0 0 9px rgba(255, 244, 198, 0.92),
    0 1.5px 4px rgba(112, 68, 22, 0.24);
}

.sg-world-delivery-time-row {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin-top: 1px;
}

.sg-world-delivery-sun {
  width: 19px;
  height: 19px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  filter: drop-shadow(0 0 4px rgba(255, 232, 132, 0.85));
}

.sg-world-delivery-sun svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-world-delivery-time {
  font-family: var(--sg-font-display);
  font-size: 19px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: #9F5F18;
  text-shadow:
    0 1px 0 rgba(255, 252, 242, 0.96),
    0 0 8px rgba(255, 244, 198, 0.9),
    0 1.5px 4px rgba(112, 68, 22, 0.22);
}

/* Minimal Rare Toast Pill (e.g. Tilt permission warning; hidden during normal play) */
.sg-toast-pill {
  position: absolute;
  top: max(76px, calc(env(safe-area-inset-top) + 64px));
  left: 50%;
  transform: translateX(-50%);
  max-width: min(360px, calc(100% - 28px));
  padding: 6px 14px;
  border-radius: 999px;
  background: var(--sg-marigold);
  border: 2.5px solid var(--sg-wood-dark);
  box-shadow: var(--sg-shadow-chip);
  color: var(--sg-ink);
  font-size: 12px;
  font-weight: 800;
  line-height: 1.3;
  text-align: center;
  white-space: normal;
  pointer-events: none;
  z-index: 25;
}

.sg-toast-pill[data-overlay='true'] {
  top: max(14px, calc(env(safe-area-inset-top) + 10px));
}

/* Alternating Micro-Pop Animation */
.sg-bump-a {
  animation: sg-bump-kf-a 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.sg-bump-b {
  animation: sg-bump-kf-b 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes sg-bump-kf-a {
  0% { transform: scale(1); }
  45% { transform: scale(1.09); }
  100% { transform: scale(1); }
}

@keyframes sg-bump-kf-b {
  0% { transform: scale(1); }
  45% { transform: scale(1.09); }
  100% { transform: scale(1); }
}

/* Wipeout / Helicopter Airlift Storybook Banner */
.sg-wipeout-banner {
  position: absolute;
  top: max(84px, calc(env(safe-area-inset-top) + 72px));
  left: 50%;
  transform: translateX(-50%);
  width: min(380px, calc(100% - 44px));
  background: linear-gradient(180deg, #FBF4E4 0%, #F7EEDB 100%);
  border: 2.5px solid var(--sg-wood);
  border-radius: 16px;
  box-shadow:
    0 5px 14px rgba(59, 35, 19, 0.24),
    0 2px 0 rgba(84, 54, 32, 0.85),
    inset 0 0 0 3px #FBF4E4,
    inset 0 0 0 4.5px rgba(125, 84, 54, 0.36);
  padding: 18px 24px 20px;
  text-align: center;
  box-sizing: border-box;
  z-index: 4;
}

.sg-wipeout-title {
  font-family: var(--sg-font-ui);
  font-size: 24px;
  font-weight: 800;
  line-height: 1.15;
  letter-spacing: -0.01em;
  color: var(--sg-vermilion);
}

.sg-wipeout-sub {
  font-family: var(--sg-font-ui);
  font-size: 13px;
  font-weight: 600;
  color: var(--sg-ink);
  margin: 4px 0 18px;
}

.sg-wipeout-bar-wrap {
  position: relative;
  width: 92%;
  margin: 0 auto;
}

.sg-wipeout-bar {
  position: relative;
  height: 14px;
  background: #E5D4B7;
  border-radius: 999px;
  box-shadow: inset 0 1px 2px rgba(84, 54, 32, 0.16);
  overflow: hidden;
}

.sg-wipeout-fill {
  height: 100%;
  width: 0%;
  background: linear-gradient(90deg, #E56F4A 0%, #C94534 100%);
  border: 1.5px solid #8C2D20;
  box-sizing: border-box;
  border-radius: 999px;
  box-shadow: inset 0 2px 2px rgba(255, 255, 255, 0.35);
}

.sg-wipeout-banner[data-mode='airlift'] .sg-wipeout-fill {
  background: linear-gradient(90deg, #EC9025 0%, #F4AF32 55%, #FBD458 100%);
  border: 1.5px solid #B5691A;
  box-shadow: inset 0 2px 2px rgba(255, 252, 224, 0.55);
}

.sg-wipeout-heli {
  position: absolute;
  top: 50%;
  left: 0%;
  width: 46px;
  height: 36px;
  transform: translate(-45%, -62%);
  pointer-events: none;
  z-index: 2;
  display: none;
}

.sg-wipeout-banner[data-mode='airlift'] .sg-wipeout-heli {
  display: block;
}

.sg-wipeout-heli svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 1px 2px rgba(84, 54, 32, 0.3));
}

/* Bottom Lazy Onboarding Hint */
.sg-hint-pill {
  position: absolute;
  bottom: max(18px, calc(env(safe-area-inset-bottom) + 12px));
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  background: var(--sg-paper);
  color: var(--sg-ink);
  border: var(--sg-border);
  border-radius: 999px;
  padding: 7px 15px;
  font-size: 11.5px;
  font-weight: 700;
  text-align: center;
  box-shadow: var(--sg-shadow-pill);
  z-index: 3;
}

/* Telemetry Panel (Opt-in [P]) */
.sg-telemetry {
  position: absolute;
  top: max(68px, calc(env(safe-area-inset-top) + 58px));
  right: max(12px, env(safe-area-inset-right));
  width: min(290px, calc(100% - 24px));
  background: var(--sg-paper);
  color: var(--sg-ink);
  border: var(--sg-border);
  border-radius: 14px;
  padding: 10px 13px;
  font-family: var(--sg-font-mono);
  font-size: 11px;
  line-height: 1.48;
  box-shadow: var(--sg-shadow-modal);
  font-variant-numeric: tabular-nums;
  box-sizing: border-box;
  z-index: 5;
}

.sg-tele-title {
  font-family: var(--sg-font-ui);
  font-weight: 800;
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-cobalt);
  margin-bottom: 6px;
  border-bottom: 1.5px solid rgba(125, 84, 54, 0.25);
  padding-bottom: 4px;
}

.sg-tele-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.sg-tele-key {
  color: var(--sg-ink-soft);
}

.sg-tele-val {
  color: var(--sg-ink);
  font-weight: 700;
  text-align: right;
}

.sg-tele-val.sg-leak-ok {
  color: var(--sg-pine);
}

.sg-tele-val.sg-leak-bad {
  color: var(--sg-vermilion);
}

/* Warm Parchment & Carved-Wood Modal Overlay (Start / Pause / Sundown) */
.sg-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  overflow-y: auto;
  padding: max(16px, env(safe-area-inset-top)) max(14px, env(safe-area-inset-right))
    max(18px, env(safe-area-inset-bottom)) max(14px, env(safe-area-inset-left));
  background: rgba(30, 22, 16, 0.44);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  pointer-events: auto;
  touch-action: pan-y;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  box-sizing: border-box;
  z-index: 10;
}

.sg-modal-stage {
  position: relative;
  width: min(444px, 100%);
  margin: auto 0;
  padding-top: 58px;
  box-sizing: border-box;
}

.sg-modal {
  position: relative;
  overflow: visible;
  padding: 9px;
  border-radius: 22px;
  background:
    repeating-linear-gradient(
      90deg,
      rgba(255, 232, 198, 0.04) 0px,
      rgba(255, 232, 198, 0.04) 3px,
      rgba(44, 24, 12, 0.05) 3px,
      rgba(44, 24, 12, 0.05) 9px
    ),
    linear-gradient(180deg, #8B6141 0%, #7D5436 52%, #684329 100%);
  border: 2.5px solid #4A2E1A;
  box-shadow:
    0 12px 28px rgba(28, 17, 10, 0.42),
    0 4px 0 #4A2E1A,
    inset 0 1.5px 0 rgba(235, 200, 152, 0.42),
    inset 0 -2px 0 rgba(54, 32, 16, 0.55);
  color: var(--sg-body-charcoal);
  box-sizing: border-box;
}

.sg-modal-parchment {
  position: relative;
  background: radial-gradient(circle at 50% 24%, #FCF6E7 0%, #F7EEDB 68%, #EFE2C6 100%);
  border-radius: 14px;
  border: 1.5px solid #B79367;
  box-shadow:
    inset 0 0 0 1.5px rgba(255, 250, 238, 0.72),
    inset 0 2px 6px rgba(84, 54, 32, 0.14);
  padding: 48px 24px 22px;
  overflow: hidden;
  box-sizing: border-box;
}

.sg-corner-flourish {
  position: absolute;
  width: 46px;
  height: 46px;
  pointer-events: none;
  z-index: 1;
}

.sg-corner-flourish svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-corner-tl {
  top: 6px;
  left: 6px;
}

.sg-corner-tr {
  top: 6px;
  right: 6px;
  transform: scaleX(-1);
}

.sg-corner-bl {
  bottom: 6px;
  left: 6px;
  transform: scaleY(-1);
}

.sg-corner-br {
  bottom: 6px;
  right: 6px;
  transform: scale(-1, -1);
}

.sg-side-ornament {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 12px;
  height: 44px;
  pointer-events: none;
  z-index: 1;
  opacity: 0.85;
}

.sg-side-ornament svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-side-left {
  left: 4px;
}

.sg-side-right {
  right: 4px;
}

.sg-modal-body {
  position: relative;
  z-index: 2;
}

/* Decorative Overlapping Folk-Art Scroll Banner */
.sg-modal-banner {
  position: absolute;
  top: -62px;
  left: 50%;
  transform: translateX(-50%);
  width: min(326px, 88%);
  z-index: 5;
  pointer-events: auto;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  text-align: center;
}

.sg-banner-art-wrap {
  position: relative;
  width: 100%;
}

.sg-banner-backdrop {
  width: 100%;
}

.sg-banner-backdrop svg {
  width: 100%;
  height: auto;
  display: block;
  filter: drop-shadow(0 3px 5px rgba(59, 35, 19, 0.28));
}

.sg-modal-title {
  position: absolute;
  left: 10%;
  right: 10%;
  top: 64.5%;
  transform: translateY(-50%);
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: clamp(23px, 6.2vw, 31px);
  font-weight: 900;
  line-height: 1;
  letter-spacing: -0.01em;
  color: var(--sg-title-navy);
  text-shadow: 0 1px 0 rgba(255, 252, 245, 0.72);
  white-space: nowrap;
}

.sg-modal-sub {
  margin: 2px auto 12px;
  max-width: 340px;
  text-align: center;
  font-family: var(--sg-font-ui);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.42;
  color: var(--sg-body-charcoal);
}

.sg-summary-strip {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 7px;
  margin-bottom: 12px;
}

.sg-summary-stat {
  background: var(--sg-card-ivory);
  border: 1.5px solid var(--sg-card-border);
  border-radius: 11px;
  box-shadow:
    0 2px 0 rgba(125, 84, 54, 0.16),
    inset 0 1px 0 rgba(255, 253, 248, 0.85);
  padding: 6px 5px;
  text-align: center;
}

.sg-summary-stat-label {
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--sg-section-brown);
  text-transform: uppercase;
  margin-bottom: 2px;
}

.sg-summary-stat-val {
  font-family: var(--sg-font-display);
  font-size: 17px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--sg-title-navy);
}

.sg-section-header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin: 4px 0 9px;
}

.sg-section-rule {
  flex: 1;
  height: 1.5px;
  background: linear-gradient(90deg, rgba(110, 71, 43, 0.08) 0%, rgba(110, 71, 43, 0.45) 100%);
}

.sg-section-header .sg-section-rule:last-child {
  background: linear-gradient(90deg, rgba(110, 71, 43, 0.45) 0%, rgba(110, 71, 43, 0.08) 100%);
}

.sg-section-label {
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--sg-section-brown);
  white-space: nowrap;
}

.sg-skier-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.sg-skier-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 6px;
  cursor: pointer;
  appearance: none;
  text-align: left;
  font-family: var(--sg-font-ui);
  background: #FBF6EB;
  border: 1.5px solid #CBB99D;
  border-radius: 13px;
  box-shadow:
    0 2px 5px rgba(84, 54, 32, 0.12),
    inset 0 0 0 3px #FBF6EB,
    inset 0 0 0 4px rgba(203, 185, 157, 0.55);
  padding: 9px 10px 8px;
  color: var(--sg-body-charcoal);
  transition:
    transform 0.08s ease,
    background-color 0.14s ease,
    border-color 0.14s ease,
    box-shadow 0.14s ease;
}

.sg-skier-card:hover {
  background: #FDF8EC;
  border-color: #B49B78;
}

.sg-skier-card:active {
  transform: translateY(1px);
}

.sg-skier-card[data-selected='true'] {
  background: #F8E5B5;
  border: 2px solid #B83A2D;
  box-shadow:
    0 3px 8px rgba(184, 58, 45, 0.18),
    inset 0 0 0 2px #F8E5B5,
    inset 0 0 0 3.5px #D69A38;
}

.sg-skier-card[data-selected='true']::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 11px;
  pointer-events: none;
  background-image:
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M2 12C2 6 6 2 12 2' fill='none' stroke='%23B83A2D' stroke-width='1.5' stroke-linecap='round'/%3E%3Ccircle cx='3.5' cy='3.5' r='1.7' fill='%23D69A38'/%3E%3C/svg%3E"),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M14 12C14 6 10 2 4 2' fill='none' stroke='%23B83A2D' stroke-width='1.5' stroke-linecap='round'/%3E%3Ccircle cx='12.5' cy='3.5' r='1.7' fill='%23D69A38'/%3E%3C/svg%3E"),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M2 4C2 10 6 14 12 14' fill='none' stroke='%23B83A2D' stroke-width='1.5' stroke-linecap='round'/%3E%3Ccircle cx='3.5' cy='12.5' r='1.7' fill='%23D69A38'/%3E%3C/svg%3E"),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M14 4C14 10 10 14 4 14' fill='none' stroke='%23B83A2D' stroke-width='1.5' stroke-linecap='round'/%3E%3Ccircle cx='12.5' cy='12.5' r='1.7' fill='%23D69A38'/%3E%3C/svg%3E");
  background-position:
    top 3px left 3px,
    top 3px right 3px,
    bottom 3px left 3px,
    bottom 3px right 3px;
  background-size: 16px 16px;
  background-repeat: no-repeat;
}

.sg-skier-top {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.sg-skier-portrait {
  width: 48px;
  height: 48px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.sg-skier-portrait svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-skier-heading {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.sg-skier-name {
  font-family: var(--sg-font-ui);
  font-size: 14px;
  font-weight: 800;
  line-height: 1.1;
  color: var(--sg-body-charcoal);
  white-space: nowrap;
  text-align: left;
}

.sg-skier-tier {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 8px;
  border-radius: 999px;
  color: #FFFDF7;
  font-family: var(--sg-font-ui);
  font-size: 10px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.03em;
  white-space: nowrap;
  max-width: 100%;
  box-sizing: border-box;
}

.sg-skier-tagline {
  font-family: var(--sg-font-ui);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--sg-ink-soft);
  text-align: left;
}

.sg-steer-section {
  margin-bottom: 13px;
  text-align: center;
}

.sg-steer-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.sg-steer-segment {
  display: inline-grid;
  grid-template-columns: 1fr 1fr;
  align-items: center;
  min-width: 224px;
  padding: 3px;
  border-radius: 999px;
  background: #DFCDAE;
  border: 1.5px solid #96734E;
  box-shadow:
    inset 0 1.5px 3px rgba(84, 54, 32, 0.22),
    0 1px 0 rgba(255, 251, 240, 0.7);
}

.sg-steer-btn {
  position: relative;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 12.5px;
  font-weight: 700;
  padding: 6px 20px;
  border-radius: 999px;
  border: 1.5px solid transparent;
  background: transparent;
  color: var(--sg-ink);
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.sg-steer-btn[data-active='true'] {
  color: #FFFFFF;
  border-color: #244731;
  background: linear-gradient(180deg, #437657 0%, #356347 100%);
  box-shadow:
    0 1.5px 0 rgba(36, 71, 49, 0.65),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
  padding: 6px 22px;
}

.sg-steer-btn[data-active='true']::before,
.sg-steer-btn[data-active='true']::after {
  content: '';
  position: absolute;
  top: 50%;
  width: 8px;
  height: 8px;
  transform: translateY(-50%);
  pointer-events: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'%3E%3Cpath d='M5 1L9 5L5 9L1 5Z' fill='%238BC39F' opacity='0.85'/%3E%3C/svg%3E");
  background-size: contain;
  background-repeat: no-repeat;
}

.sg-steer-btn[data-active='true']::before {
  left: 8px;
}

.sg-steer-btn[data-active='true']::after {
  right: 8px;
}

.sg-steer-btn[data-disabled='true'] {
  opacity: 0.45;
}

.sg-help-btn {
  position: relative;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 2px solid #7D5436;
  background: radial-gradient(circle at 35% 30%, #E8CBA5 0%, #D8B78E 72%, #C49E71 100%);
  box-shadow:
    0 2px 0 rgba(84, 54, 32, 0.65),
    inset 0 1px 0 rgba(255, 248, 232, 0.6);
  color: var(--sg-ink);
  font-family: var(--sg-font-display);
  font-size: 16px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  appearance: none;
  padding: 0;
  flex-shrink: 0;
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}

.sg-help-btn[data-alert='true']::after {
  content: '';
  position: absolute;
  top: -2px;
  right: -2px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--sg-folk-crimson);
  border: 1.5px solid var(--sg-parchment);
  box-sizing: border-box;
  pointer-events: none;
}

.sg-help-btn:active {
  transform: translateY(1px);
  box-shadow: 0 1px 0 rgba(84, 54, 32, 0.65);
}

.sg-kbd {
  display: inline-block;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--sg-paper-warm);
  border: 1.5px solid var(--sg-wood);
  font-family: var(--sg-font-mono);
  font-size: 10px;
  font-weight: 700;
  color: var(--sg-ink);
}

.sg-modal-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
}

.sg-cta-btn {
  cursor: pointer;
  appearance: none;
  box-sizing: border-box;
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}

.sg-cta-btn:active {
  transform: translateY(2px);
}

.sg-cta-primary {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-width: 236px;
  max-width: 100%;
  padding: 11px 22px;
  border-radius: 12px;
  border: 2.5px solid #7D5436;
  background:
    repeating-linear-gradient(
      90deg,
      rgba(255, 255, 255, 0.03) 0px,
      rgba(255, 255, 255, 0.03) 3px,
      rgba(0, 0, 0, 0.05) 3px,
      rgba(0, 0, 0, 0.05) 8px
    ),
    linear-gradient(180deg, #CF4737 0%, #C23B2B 55%, #A72F21 100%);
  box-shadow:
    0 4px 0 #5E341F,
    0 6px 12px rgba(59, 35, 19, 0.24),
    inset 0 0 0 2px rgba(242, 189, 110, 0.42);
  color: #FFFFFF;
  font-family: var(--sg-font-display);
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0.01em;
  text-shadow: 0 1px 1px rgba(64, 18, 12, 0.45);
}

.sg-cta-primary:active {
  box-shadow:
    0 2px 0 #5E341F,
    inset 0 0 0 2px rgba(242, 189, 110, 0.42);
}

.sg-cta-primary::before,
.sg-cta-primary::after {
  content: '';
  position: absolute;
  top: 50%;
  width: 6px;
  height: 16px;
  transform: translateY(-50%);
  background: #8B5E3C;
  border: 1.5px solid #4A2E1A;
  border-radius: 3px;
  pointer-events: none;
}

.sg-cta-primary::before {
  left: -5px;
}

.sg-cta-primary::after {
  right: -5px;
}

.sg-cta-flourish {
  width: 24px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-cta-flourish svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-secondary-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
}

.sg-cta-secondary {
  padding: 7px 16px;
  border-radius: 10px;
  border: 2px solid #7D5436;
  background: var(--sg-card-ivory);
  box-shadow: 0 2px 0 #543620;
  color: var(--sg-ink);
  font-family: var(--sg-font-ui);
  font-size: 13px;
  font-weight: 700;
}

/* Controls Help Modal Popover */
.sg-help-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(28, 18, 10, 0.56);
  z-index: 20;
  box-sizing: border-box;
}

.sg-help-modal {
  width: min(360px, 100%);
  background: var(--sg-parchment);
  border: 3px solid #7D5436;
  border-radius: 18px;
  box-shadow:
    0 8px 0 #543620,
    0 14px 30px rgba(20, 12, 6, 0.4),
    inset 0 0 0 2px #C8A16E;
  padding: 16px 18px;
  color: var(--sg-body-charcoal);
  box-sizing: border-box;
}

.sg-help-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  border-bottom: 1.5px solid rgba(125, 84, 54, 0.25);
  padding-bottom: 8px;
}

.sg-help-title {
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: 20px;
  font-weight: 800;
  color: var(--sg-title-navy);
}

.sg-help-close {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2px solid #7D5436;
  background: #DFCDAE;
  color: var(--sg-ink);
  font-size: 17px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  appearance: none;
  padding: 0;
}

.sg-help-status {
  margin-bottom: 10px;
  padding: 7px 10px;
  border-radius: 9px;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.35;
  border: 1.5px solid var(--sg-card-border);
  background: var(--sg-card-ivory);
  color: var(--sg-section-brown);
}

.sg-help-status[data-tone='warn'] {
  background: #FCE7E2;
  border-color: #D98C82;
  color: #A82D20;
}

.sg-help-status[data-tone='info'] {
  background: #F3E7CE;
  border-color: #CBB99D;
  color: var(--sg-section-brown);
}

.sg-help-group {
  margin-bottom: 10px;
}

.sg-help-heading {
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-section-brown);
  margin-bottom: 3px;
}

.sg-help-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sg-help-line {
  font-size: 12.5px;
  line-height: 1.48;
  color: var(--sg-body-charcoal);
}

.sg-help-tip {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--sg-card-ivory);
  border: 1.5px solid var(--sg-card-border);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--sg-section-brown);
  text-align: center;
}

.sg-help-footer {
  margin-top: 10px;
  display: flex;
  justify-content: center;
}

.sg-help-fs-btn {
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 11.5px;
  font-weight: 700;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1.5px solid #7D5436;
  background: var(--sg-card-ivory);
  color: var(--sg-ink);
  box-shadow: 0 2px 0 rgba(84, 54, 32, 0.45);
}

.sg-help-fs-btn[data-active='true'] {
  background: var(--sg-steer-pine);
  border-color: #244731;
  color: #FFFFFF;
}

/* Dev-Only QA Walkthrough Drawer */
.sg-dev-dock {
  position: absolute;
  bottom: max(12px, calc(env(safe-area-inset-bottom) + 8px));
  right: max(12px, calc(env(safe-area-inset-right) + 8px));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  pointer-events: auto;
  font-family: var(--sg-font-ui);
  color: var(--sg-ink);
  z-index: 12;
}

.sg-dev-toggle {
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 6px 12px;
  border-radius: 999px;
  border: 2px solid var(--sg-wood);
  background: var(--sg-paper);
  color: var(--sg-ink);
  box-shadow: var(--sg-shadow-chip);
  touch-action: manipulation;
  opacity: 0.92;
}

.sg-dev-toggle:hover {
  opacity: 1;
  background: var(--sg-paper-bright);
}

.sg-dev-card {
  width: min(272px, calc(100vw - 24px));
  max-height: calc(100dvh - 88px);
  overflow-y: auto;
  background: radial-gradient(circle at 50% 0%, #FCF6E7 0%, #F7EEDB 70%, #EFE2C6 100%);
  border: 2.5px solid var(--sg-wood);
  border-radius: 14px;
  padding: 10px 11px;
  box-shadow: var(--sg-shadow-modal);
  box-sizing: border-box;
  touch-action: pan-y;
}

.sg-dev-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  padding-bottom: 5px;
  border-bottom: 1.5px solid rgba(125, 84, 54, 0.25);
}

.sg-dev-title {
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-section-brown);
}

.sg-dev-close {
  cursor: pointer;
  appearance: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 999px;
  border: 1.5px solid var(--sg-wood);
  background: var(--sg-card-ivory);
  color: var(--sg-ink);
  font-size: 15px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  touch-action: manipulation;
}

.sg-dev-meta {
  font-family: var(--sg-font-mono);
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--sg-ink-soft);
  background: rgba(125, 84, 54, 0.09);
  border: 1px solid rgba(125, 84, 54, 0.2);
  border-radius: 7px;
  padding: 5px 7px;
  margin-bottom: 8px;
  word-break: break-word;
}

.sg-dev-row {
  margin-bottom: 8px;
}

.sg-dev-row:last-child {
  margin-bottom: 0;
}

.sg-dev-label {
  display: block;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--sg-section-brown);
  margin-bottom: 4px;
}

.sg-dev-select {
  width: 100%;
  box-sizing: border-box;
  font-family: var(--sg-font-ui);
  font-size: 12px;
  font-weight: 700;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1.5px solid var(--sg-wood);
  background: var(--sg-card-ivory);
  color: var(--sg-ink);
  cursor: pointer;
}

.sg-dev-seg {
  display: flex;
  gap: 4px;
}

.sg-dev-speed-row {
  display: flex;
  gap: 4px;
  align-items: stretch;
}

.sg-dev-speed-row .sg-dev-seg {
  flex: 1;
}

.sg-dev-btn {
  flex: 1;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 700;
  padding: 5px 6px;
  border-radius: 7px;
  border: 1.5px solid var(--sg-card-border);
  background: var(--sg-card-ivory);
  color: var(--sg-ink);
  touch-action: manipulation;
  white-space: nowrap;
}

@media (hover: hover) {
  .sg-dev-btn:not([data-active='true']):not(:disabled):hover {
    background: var(--sg-paper-bright);
    border-color: var(--sg-wood);
  }
}

.sg-dev-btn[data-active='true'] {
  background: var(--sg-steer-pine);
  border-color: #244731;
  color: #FFFFFF;
}

.sg-dev-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.sg-dev-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sg-dev-toggle-row .sg-dev-label {
  margin-bottom: 0;
}

.sg-dev-switch {
  position: relative;
  width: 42px;
  height: 24px;
  padding: 0;
  border-radius: 999px;
  border: 1.5px solid var(--sg-wood);
  background: var(--sg-steer-track);
  cursor: pointer;
  appearance: none;
  touch-action: manipulation;
  flex-shrink: 0;
  transition: background-color 0.16s ease, border-color 0.16s ease;
}

.sg-dev-switch[data-checked='true'] {
  background: var(--sg-steer-pine);
  border-color: #244731;
}

.sg-dev-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--sg-paper-bright);
  border: 1px solid rgba(84, 54, 32, 0.45);
  box-shadow: 0 1px 2px rgba(59, 35, 19, 0.3);
  transition: transform 0.16s ease;
  pointer-events: none;
}

.sg-dev-switch[data-checked='true'] .sg-dev-switch-thumb {
  transform: translateX(18px);
}

.sg-dev-step-btn {
  flex: 0 0 auto;
  padding: 5px 8px;
  border-color: var(--sg-wood);
  background: var(--sg-paper-warm);
  font-weight: 800;
}

.sg-dev-hint {
  margin-top: 4px;
  font-size: 10.5px;
  line-height: 1.3;
  color: var(--sg-ink-muted);
}

.sg-dev-footer {
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid rgba(125, 84, 54, 0.22);
  display: flex;
  justify-content: flex-end;
}

.sg-dev-disable-btn {
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(125, 84, 54, 0.35);
  background: transparent;
  color: var(--sg-ink-muted);
  touch-action: manipulation;
}

@media (hover: hover) {
  .sg-dev-disable-btn:hover {
    background: rgba(125, 84, 54, 0.08);
    color: var(--sg-ink);
  }
}

.sg-icon-btn:focus-visible,
.sg-steer-btn:focus-visible,
.sg-help-btn:focus-visible,
.sg-help-close:focus-visible,
.sg-help-fs-btn:focus-visible,
.sg-skier-card:focus-visible,
.sg-cta-btn:focus-visible,
.sg-dev-toggle:focus-visible,
.sg-dev-close:focus-visible,
.sg-dev-select:focus-visible,
.sg-dev-btn:focus-visible,
.sg-dev-switch:focus-visible,
.sg-dev-disable-btn:focus-visible {
  outline: 2.5px solid var(--sg-cobalt);
  outline-offset: 2px;
}

.sg-hud-bar[data-clock-hidden='true'] {
  width: auto;
  padding-right: 26px;
}

.sg-cta-endless {
  min-width: 224px;
}

.sg-bottom-stack {
  position: fixed;
  left: 50%;
  bottom: max(18px, calc(env(safe-area-inset-bottom) + 12px));
  transform: translateX(-50%);
  width: min(520px, calc(100vw - 32px - env(safe-area-inset-left) - env(safe-area-inset-right)));
  max-width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  pointer-events: none;
  z-index: 9;
}

@keyframes sg-pushoff-reveal {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.sg-pushoff-prompt {
  max-width: 100%;
  box-sizing: border-box;
  padding: 8px 18px;
  border-radius: 999px;
  border: 2px solid #6b3819;
  background: linear-gradient(180deg, rgba(251, 241, 218, 0.96), rgba(238, 221, 186, 0.96));
  box-shadow:
    0 6px 16px rgba(24, 12, 5, 0.28),
    inset 0 1px 0 rgba(255, 252, 242, 0.85);
  color: #3b2010;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.02em;
  text-align: center;
  pointer-events: none;
  animation: sg-pushoff-reveal 0.22s ease-out both;
}

.sg-goal-panel {
  width: 100%;
  box-sizing: border-box;
  padding: 14px 18px 14px;
  border-radius: 16px;
  border: 2.5px solid #6b3819;
  background: linear-gradient(180deg, rgba(251, 241, 218, 0.96), rgba(238, 221, 186, 0.96));
  box-shadow:
    0 12px 28px rgba(24, 12, 5, 0.34),
    inset 0 1px 0 rgba(255, 252, 242, 0.85);
  color: #3b2010;
  text-align: center;
  pointer-events: none;
}

.sg-goal-panel[data-finale='true'] {
  border-color: #d97706;
  box-shadow:
    0 14px 32px rgba(24, 12, 5, 0.38),
    0 0 20px rgba(251, 191, 36, 0.42),
    inset 0 1px 0 rgba(255, 252, 242, 0.95);
}

.sg-goal-heading {
  font-size: 16px;
  font-weight: 900;
  color: #3b2010;
  margin-bottom: 3px;
}

.sg-goal-sub {
  font-size: 12px;
  font-weight: 600;
  color: #6b4426;
  margin-bottom: 10px;
}

.sg-goal-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.sg-goal-stat-box {
  padding: 6px 6px 5px;
  border-radius: 10px;
  border: 1.5px solid rgba(124, 63, 29, 0.25);
  background: rgba(255, 250, 238, 0.72);
}

.sg-goal-stat-label {
  display: block;
  font-size: 9.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #7c4d2b;
}

.sg-goal-stat-val {
  display: block;
  font-size: 14px;
  font-weight: 900;
  color: #2f190b;
}

.sg-dev-campaign-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sg-dev-campaign-row .sg-dev-select {
  flex: 1;
}

.sg-transition-veil {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 8;
  will-change: opacity, background-color;
  background-color: rgba(18, 40, 72, 0.28);
  background-image:
    radial-gradient(
      ellipse 78% 58% at 50% 18%,
      rgba(220, 238, 255, 0.14) 0%,
      rgba(180, 212, 240, 0.06) 58%,
      rgba(140, 180, 220, 0.02) 100%
    );
}

.sg-transition-veil[data-theme='whiteout_angels'][data-lighting='night'] {
  background-color: rgba(18, 40, 72, 0.28);
}

.sg-transition-veil[data-theme='whiteout_angels'][data-lighting='day'] {
  background-color: rgba(234, 245, 253, 0.22);
}

.sg-transition-card {
  width: min(440px, 100%);
  max-width: 100%;
  box-sizing: border-box;
  overflow-wrap: break-word;
  padding: 14px 20px 13px;
  border-radius: 16px;
  border: 2.5px solid #6b3819;
  background: linear-gradient(180deg, rgba(251, 241, 218, 0.97), rgba(238, 221, 186, 0.97));
  box-shadow:
    0 14px 32px rgba(18, 12, 6, 0.3),
    inset 0 1px 0 rgba(255, 252, 242, 0.9);
  color: #3b2010;
  text-align: center;
  pointer-events: none;
  will-change: opacity, transform;
}

.sg-transition-card[data-kind='endless'] {
  border-color: #2f5b78;
  background: linear-gradient(180deg, rgba(239, 248, 255, 0.98), rgba(215, 234, 248, 0.98));
  color: #163248;
}

.sg-transition-card[data-stage='banner'] {
  width: min(380px, 100%);
  padding: 10px 20px;
  border-radius: 16px;
  border: 1.5px solid rgba(107, 56, 25, 0.55);
  background: linear-gradient(180deg, rgba(251, 241, 218, 0.88), rgba(238, 221, 186, 0.84));
  box-shadow: 0 10px 26px rgba(18, 12, 6, 0.2);
  color: #3b2010;
}

.sg-transition-card[data-stage='banner'][data-kind='endless'] {
  border-color: rgba(47, 91, 120, 0.6);
  background: linear-gradient(180deg, rgba(239, 248, 255, 0.9), rgba(215, 234, 248, 0.86));
  color: #163248;
}

.sg-transition-kicker {
  font-size: 10.5px;
  font-weight: 900;
  line-height: 1.18;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  opacity: 0.78;
  margin-bottom: 3px;
  transform-origin: center center;
  will-change: transform, opacity;
}

.sg-transition-details {
  overflow: hidden;
  will-change: opacity, max-height;
}

.sg-transition-title {
  font-size: 20px;
  font-weight: 900;
  line-height: 1.15;
  letter-spacing: 0.01em;
}

.sg-transition-sub {
  margin-top: 4px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.32;
  opacity: 0.88;
}

@media (prefers-reduced-motion: reduce) {
  .sg-pushoff-prompt {
    animation: none;
  }

  .sg-transition-veil {
    transition: none;
  }
}

@media (max-width: 640px) {
  .sg-hud-bar {
    padding: 5px 20px;
    gap: 7px;
    border-radius: 13px;
  }

  .sg-bar-flourish {
    width: 17px;
  }

  .sg-score-seg {
    flex: 0 0 104px;
    width: 104px;
    min-width: 104px;
    gap: 5px;
  }

  .sg-gift-icon {
    width: 22px;
    height: 22px;
  }

  .sg-gift-icon svg {
    width: 22px;
    height: 22px;
  }

  .sg-score-value {
    font-size: 19px;
  }

  .sg-distance-seg {
    min-width: 104px;
    gap: 5px;
  }

  .sg-distance-icon,
  .sg-distance-icon svg {
    width: 22px;
    height: 22px;
  }

  .sg-distance-value {
    font-size: 19px;
  }

  .sg-sunset-track-wrap {
    min-width: 84px;
    height: 26px;
  }

  .sg-sunset-track {
    height: 22px;
  }

  .sg-sunset-morning-art {
    width: 74px;
  }

  .sg-sunset-ridge-art {
    width: 104px;
  }

  .sg-sunset-sun-lane {
    left: 14px;
    right: 17px;
  }

  .sg-sunset-sun-marker,
  .sg-sunset-sun-emblem {
    width: 32px;
    height: 32px;
  }

  .sg-icon-btn {
    width: 30px;
    height: 28px;
    border-radius: 8px;
  }

  .sg-world-delivery-points {
    font-size: 20px;
  }

  .sg-world-delivery-sun {
    width: 16px;
    height: 16px;
  }

  .sg-world-delivery-time {
    font-size: 17px;
  }

  .sg-modal-stage {
    padding-top: 52px;
  }

  .sg-modal {
    padding: 8px;
  }

  .sg-modal-parchment {
    padding: 46px 15px 16px;
  }

  .sg-modal-banner {
    top: -54px;
    width: min(304px, 90%);
  }

  .sg-modal-sub {
    margin: 2px auto 9px;
    font-size: 12.5px;
  }

  .sg-skier-grid {
    gap: 8px;
    margin-bottom: 10px;
  }

  .sg-skier-card {
    padding: 8px 8px 7px;
  }

  .sg-steer-section {
    margin-bottom: 10px;
  }

  .sg-summary-strip {
    grid-template-columns: repeat(2, 1fr);
  }

  .sg-transition-card {
    width: min(360px, 100%);
    padding: 11px 14px 10px;
  }

  .sg-transition-kicker {
    font-size: 10px;
    letter-spacing: 0.11em;
  }

  .sg-transition-title {
    font-size: 17px;
  }

  .sg-transition-sub {
    font-size: 12px;
  }
}

@media (max-width: 480px) {
  .sg-bottom-stack {
    width: calc(100vw - 28px - env(safe-area-inset-left) - env(safe-area-inset-right));
  }

  .sg-transition-card {
    width: min(340px, 100%);
    padding: 10px 14px;
    border-radius: 14px;
  }

  .sg-transition-card[data-stage='banner'] {
    width: min(320px, 100%);
    padding: 9px 14px;
  }

  .sg-transition-kicker {
    font-size: 9.5px;
    letter-spacing: 0.1em;
  }

  .sg-transition-title {
    font-size: 16.5px;
  }

  .sg-transition-sub {
    font-size: 11.5px;
  }

  .sg-modal-stage {
    padding-top: 44px;
  }

  .sg-modal-parchment {
    padding: 46px 12px 14px;
  }

  .sg-corner-flourish {
    width: 36px;
    height: 36px;
  }

  .sg-side-ornament {
    width: 9px;
    height: 34px;
  }

  .sg-modal-banner {
    top: -48px;
    width: min(286px, 92%);
  }

  .sg-skier-grid {
    gap: 7px;
  }

  .sg-skier-top {
    gap: 6px;
  }

  .sg-skier-portrait {
    width: 42px;
    height: 42px;
  }

  .sg-skier-name {
    font-size: 13px;
  }

  .sg-skier-tier {
    padding: 1.5px 6px;
    font-size: 9px;
  }

  .sg-skier-tagline {
    font-size: 10.5px;
  }

  .sg-steer-segment {
    min-width: 200px;
  }

  .sg-steer-btn {
    padding: 6px 15px;
    font-size: 12px;
  }

  .sg-steer-btn[data-active='true'] {
    padding: 6px 18px;
  }

  .sg-cta-primary {
    min-width: 212px;
    font-size: 17px;
    padding: 10px 18px;
  }
}
`;
