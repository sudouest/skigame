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

.sg-hud-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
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
  width: 14px;
  height: 14px;
  display: block;
}

.sg-icon-play,
.sg-icon-sound-off {
  display: none;
}

.sg-btn-pause[data-paused='true'] .sg-icon-pause {
  display: none;
}

.sg-btn-pause[data-paused='true'] .sg-icon-play {
  display: inline-flex;
}

.sg-btn-mute[data-muted='true'] .sg-icon-sound-on {
  display: none;
}

.sg-btn-mute[data-muted='true'] .sg-icon-sound-off {
  display: inline-flex;
}

.sg-btn-mute[data-muted='true'] {
  color: var(--sg-ink-muted);
  background: linear-gradient(180deg, #EBDEC5 0%, #D9C096 100%);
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
  z-index: 40;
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
  max-width: 100%;
  box-sizing: border-box;
  background: var(--sg-paper);
  color: var(--sg-ink);
  border: var(--sg-border);
  border-radius: 999px;
  padding: 7px 15px;
  font-size: 11.5px;
  font-weight: 700;
  text-align: center;
  box-shadow: var(--sg-shadow-pill);
  pointer-events: none;
  will-change: opacity, transform;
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

/* Storybook Overlay Root: opaque on cover/start/help; transparent on paused/gameover so live slope shines through */
.sg-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 0;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  pointer-events: auto;
  touch-action: manipulation;
  overscroll-behavior: contain;
  box-sizing: border-box;
  z-index: 10;
}

.sg-overlay[data-mode='cover'],
.sg-overlay[data-mode='start'],
.sg-overlay[data-mode='help'] {
  background: #3B281B;
  background-image:
    repeating-linear-gradient(
      90deg,
      rgba(255, 224, 184, 0.025) 0px,
      rgba(255, 224, 184, 0.025) 2px,
      rgba(16, 8, 4, 0.05) 2px,
      rgba(16, 8, 4, 0.05) 11px
    ),
    radial-gradient(circle at 50% 45%, #563B28 0%, #3A2517 65%, #23160D 100%);
}

.sg-overlay[data-mode='paused'] {
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.sg-overlay[data-mode='gameover'] {
  background: rgba(236, 243, 250, 0.26);
  backdrop-filter: blur(4px) saturate(0.86);
  -webkit-backdrop-filter: blur(4px) saturate(0.86);
}

/* Frosted blur / wash-out scrim for Pause state (lives on .sg-root so exit fade runs independently) */
.sg-pause-scrim {
  position: fixed;
  inset: 0;
  z-index: 9;
  pointer-events: none;
  background: rgba(236, 243, 250, 0.34);
  backdrop-filter: blur(5px) saturate(0.82);
  -webkit-backdrop-filter: blur(5px) saturate(0.82);
  opacity: 0;
  transition: opacity 0.24s ease;
}

.sg-pause-scrim.sg-pause-scrim-visible {
  opacity: 1;
}

/* =====================================================================
 * 1. HARDCOVER LAUNCH COVER (01_cover.jpg)
 * ===================================================================== */
.sg-cover-stage {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(4px, env(safe-area-inset-top)) max(6px, env(safe-area-inset-right))
    max(4px, env(safe-area-inset-bottom)) max(6px, env(safe-area-inset-left));
  box-sizing: border-box;
  perspective: 1800px;
  touch-action: pan-y;
}

.sg-cover-stage.sg-cover-opening {
  pointer-events: none;
}

.sg-cover-book {
  position: relative;
  width: min(100%, 468px);
  height: min(100%, 860px);
  max-height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  justify-items: center;
  row-gap: 8px;
  padding: 20px 20px 20px 28px;
  border-radius: 8px 18px 18px 8px;
  background:
    radial-gradient(circle at 52% 28%, #254A69 0%, #1B3752 54%, #12263B 100%);
  border: 2.5px solid #0E1C2B;
  box-shadow:
    inset 16px 0 22px -12px rgba(4, 10, 18, 0.72),
    inset 22px 0 0 -20px rgba(232, 198, 122, 0.45),
    inset 0 0 0 3px rgba(217, 180, 103, 0.25),
    0 22px 48px rgba(18, 14, 10, 0.44),
    8px 10px 0 rgba(21, 34, 49, 0.22);
  color: #F4DFA8;
  cursor: pointer;
  overflow: visible;
  box-sizing: border-box;
  transform-origin: left center;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  will-change: transform, opacity;
}

.sg-cover-book::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 18px;
  background: linear-gradient(
    90deg,
    #0E1D2D 0%,
    #24425E 32%,
    #13263A 70%,
    rgba(6, 12, 20, 0.6) 100%
  );
  border-right: 1px solid rgba(217, 180, 103, 0.35);
  pointer-events: none;
  z-index: 2;
}

.sg-cover-book::after {
  content: '';
  position: absolute;
  inset: 10px 10px 10px 24px;
  border: 1.5px solid rgba(217, 180, 103, 0.62);
  border-radius: 4px 11px 11px 4px;
  box-shadow: inset 0 0 0 3px rgba(217, 180, 103, 0.22);
  pointer-events: none;
  z-index: 2;
}

@keyframes sg-cover-open-out {
  0% {
    transform: rotateY(0deg);
    opacity: 1;
  }
  100% {
    transform: rotateY(-96deg);
    opacity: 0;
  }
}

.sg-cover-stage.sg-cover-opening .sg-cover-book {
  animation: sg-cover-open-out 0.44s cubic-bezier(0.32, 0.08, 0.24, 1) forwards;
  pointer-events: none;
}

@keyframes sg-cover-close-in {
  0% {
    transform: rotateY(-96deg);
    opacity: 0;
  }
  100% {
    transform: rotateY(0deg);
    opacity: 1;
  }
}

.sg-cover-stage.sg-cover-closing .sg-cover-book {
  animation: sg-cover-close-in 0.44s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.sg-cover-corner {
  position: absolute;
  width: 58px;
  height: 58px;
  pointer-events: none;
  z-index: 3;
}

.sg-cover-corner svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-cover-corner-tl {
  top: 8px;
  left: 20px;
}

.sg-cover-corner-tr {
  top: 8px;
  right: 8px;
  transform: scaleX(-1);
}

.sg-cover-corner-bl {
  bottom: 8px;
  left: 20px;
  transform: scaleY(-1);
}

.sg-cover-corner-br {
  bottom: 8px;
  right: 8px;
  transform: scale(-1, -1);
}

.sg-cover-clasp-keyhole {
  display: none;
  position: absolute;
  top: 50%;
  right: -20px;
  width: 56px;
  height: 70px;
  transform: translateY(-50%);
  pointer-events: none;
  z-index: 6;
  filter: drop-shadow(0 4px 6px rgba(6, 12, 20, 0.55));
}

.sg-cover-clasp-keyhole svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-cover-header {
  position: relative;
  z-index: 4;
  grid-row: 1;
  grid-column: 1;
  align-self: center;
  text-align: center;
  width: 100%;
  padding-top: 2px;
}

.sg-cover-eyebrow {
  font-family: var(--sg-font-display);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: #EED18B;
  text-shadow: 0 2px 4px rgba(8, 16, 28, 0.72);
  margin-bottom: 2px;
}

.sg-cover-title {
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: clamp(30px, 7.6vw, 48px);
  font-weight: 900;
  line-height: 0.98;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: #F3CE79;
  text-shadow:
    0 2px 0 #7E591E,
    0 4px 10px rgba(8, 14, 24, 0.75);
}

.sg-cover-ribbon-wrap {
  position: relative;
  width: min(94%, 360px);
  margin: 4px auto 0;
  flex-shrink: 0;
}

.sg-cover-ribbon-wrap svg {
  width: 100%;
  height: auto;
  display: block;
  filter: drop-shadow(0 3px 4px rgba(6, 12, 20, 0.48));
}

.sg-cover-subtitle {
  position: absolute;
  left: 11%;
  right: 11%;
  top: 48%;
  transform: translateY(-50%);
  font-family: var(--sg-font-ui);
  font-size: clamp(9.5px, 2.5vw, 12px);
  font-weight: 800;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: #462D18;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sg-cover-art-frame {
  position: relative;
  z-index: 3;
  grid-row: 2;
  grid-column: 1;
  align-self: center;
  aspect-ratio: 4 / 3.2;
  max-height: 44dvh;
  min-height: 120px;
  width: 100%;
  margin: 0;
  border-radius: 18px 18px 10px 10px;
  overflow: hidden;
  border: 2.5px solid #D6B061;
  background: #DFECF4;
  box-shadow:
    inset 0 0 0 2px rgba(255, 248, 226, 0.65),
    0 8px 18px rgba(6, 12, 20, 0.5);
  box-sizing: border-box;
}

.sg-cover-art-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 38% 48%;
}

.sg-cover-strap-seam {
  position: relative;
  grid-row: 2;
  grid-column: 1;
  align-self: end;
  width: calc(100% + 48px);
  margin: 0 -20px -14px -28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  pointer-events: none;
  z-index: 5;
}

.sg-cover-strap {
  position: relative;
  width: 96px;
  height: 28px;
  pointer-events: none;
  filter: drop-shadow(0 3px 5px rgba(8, 12, 18, 0.55));
}

.sg-cover-strap svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-cover-strap-right {
  transform: scaleX(-1);
}

.sg-cover-footer {
  position: relative;
  z-index: 4;
  grid-row: 3;
  grid-column: 1;
  align-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.sg-cover-tagline {
  font-family: var(--sg-font-display);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: #ECD8A8;
  text-shadow: 0 1px 3px rgba(8, 14, 24, 0.6);
}

.sg-cover-open-btn {
  position: relative;
  cursor: pointer;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-width: min(260px, 88%);
  min-height: 44px;
  padding: 11px 22px;
  border-radius: 10px;
  border: 2.5px solid #C89B4D;
  background: linear-gradient(180deg, #FBF2DA 0%, #EFE0BE 62%, #E1CCA1 100%);
  box-shadow:
    0 4px 0 #5C4018,
    0 8px 18px rgba(8, 14, 24, 0.52),
    inset 0 0 0 1.5px rgba(255, 250, 236, 0.85);
  color: #2B2014;
  font-family: var(--sg-font-display);
  font-size: clamp(14px, 3.6vw, 17px);
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  transition: transform 0.1s ease, box-shadow 0.1s ease, filter 0.14s ease;
}

.sg-cover-open-btn:hover {
  filter: brightness(1.04);
}

.sg-cover-open-btn:active {
  transform: translateY(2px);
  box-shadow: 0 2px 0 #5C4018, inset 0 0 0 1.5px rgba(255, 250, 236, 0.85);
}

/* =====================================================================
 * 2. OPAQUE OPEN BOOK SHELL (Main Menu & Controls/Help Pages)
 * ===================================================================== */
.sg-book-stage {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(4px, env(safe-area-inset-top)) max(6px, env(safe-area-inset-right))
    max(4px, env(safe-area-inset-bottom)) max(6px, env(safe-area-inset-left));
  box-sizing: border-box;
  perspective: 1800px;
  touch-action: pan-y;
}

@keyframes sg-book-close-out {
  0% {
    opacity: 1;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(0.96);
  }
}

.sg-book-stage.sg-book-closing {
  animation: sg-book-close-out 0.44s cubic-bezier(0.32, 0.08, 0.24, 1) forwards;
  pointer-events: none;
}

.sg-book-frame {
  position: relative;
  width: min(100%, 468px);
  height: min(100%, 860px);
  max-height: 100%;
  padding: 4px 8px 8px 10px;
  border-radius: 7px 14px 14px 7px;
  background: linear-gradient(180deg, #3C4D5C 0%, #243545 52%, #1B2936 100%);
  border: 2.5px solid #16222E;
  box-shadow:
    0 18px 40px rgba(10, 6, 3, 0.56),
    inset 0 1px 0 rgba(235, 200, 148, 0.25);
  box-sizing: border-box;
}

.sg-book-spread {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 4px 10px 10px 4px;
  background:
    radial-gradient(circle at 50% 30%, #FCF6E7 0%, #F7EEDB 65%, #EADBC0 100%);
  border: 1.5px solid #A88760;
  box-shadow:
    inset 18px 0 24px -18px rgba(72, 48, 28, 0.42),
    4px 0 0 #E5D4B5,
    6px 0 0 #CBB38A,
    8px 0 0 #EFE2C8,
    0 3px 0 #C9B28B,
    0 6px 0 #E9D9BB;
  /* Keep overflow visible so 3D perspective page turns can flare past the top/bottom edges */
  overflow: visible;
  perspective: 1800px;
  box-sizing: border-box;
}

/* Central gutter crease sits BEHIND title ribbons & pages so it never cuts across text */
.sg-book-gutter {
  display: none;
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 48px;
  transform: translateX(-50%);
  background: linear-gradient(
    90deg,
    rgba(66, 42, 22, 0) 0%,
    rgba(66, 42, 22, 0.08) 28%,
    rgba(46, 28, 12, 0.24) 50%,
    rgba(66, 42, 22, 0.08) 72%,
    rgba(66, 42, 22, 0) 100%
  );
  pointer-events: none;
  z-index: 1;
}

.sg-book-bough {
  position: absolute;
  width: 68px;
  height: 54px;
  pointer-events: none;
  z-index: 1;
  opacity: 0.9;
}

.sg-book-bough svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-book-bough-tl {
  top: 2px;
  left: 2px;
}

.sg-book-bough-tr {
  top: 2px;
  right: 2px;
  transform: scaleX(-1);
}

.sg-book-bough-bl {
  bottom: 2px;
  left: 2px;
  transform: scaleY(-1);
}

.sg-book-bough-br {
  bottom: 2px;
  right: 2px;
  transform: scale(-1, -1);
}

.sg-book-page-curl {
  position: absolute;
  bottom: 0;
  right: 0;
  width: 28px;
  height: 28px;
  pointer-events: none;
  z-index: 3;
  background: linear-gradient(
    135deg,
    rgba(247, 238, 219, 0) 0%,
    rgba(247, 238, 219, 0) 46%,
    #C5A67B 49%,
    #F3E6CA 56%,
    #E0CAA4 100%
  );
  border-top-left-radius: 6px;
  border-bottom-right-radius: 8px;
  box-shadow: -2px -2px 4px rgba(72, 48, 28, 0.14);
}

/* Spine-hinged page-turn keyframes matching the cover open/close animation:
 * - .sg-page-flip-fwd: outgoing front page turns away (0deg -> -96deg, fading out)
 *   revealing the stationary page underneath.
 * - .sg-page-flip-back: incoming page turns back in (-96deg -> 0deg, fading in)
 *   covering the stationary page underneath. */
@keyframes sg-page-flip-in-fwd {
  0% {
    opacity: 1;
    transform: rotateY(0deg);
  }
  100% {
    opacity: 0;
    transform: rotateY(-96deg);
  }
}

@keyframes sg-page-flip-in-back {
  0% {
    opacity: 0;
    transform: rotateY(-96deg);
  }
  100% {
    opacity: 1;
    transform: rotateY(0deg);
  }
}

.sg-page-flip-fwd {
  position: absolute;
  inset: 0;
  z-index: 4;
  background: radial-gradient(circle at 50% 30%, #FCF6E7 0%, #F7EEDB 65%, #EADBC0 100%);
  border: 1.5px solid #A88760;
  box-shadow:
    16px 8px 34px rgba(24, 14, 6, 0.34),
    inset 18px 0 24px -18px rgba(72, 48, 28, 0.36);
  transform-origin: left center;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  will-change: transform, opacity;
  animation: sg-page-flip-in-fwd 0.44s cubic-bezier(0.32, 0.08, 0.24, 1) forwards;
  pointer-events: none;
}

.sg-page-flip-back {
  position: absolute;
  inset: 0;
  z-index: 4;
  background: radial-gradient(circle at 50% 30%, #FCF6E7 0%, #F7EEDB 65%, #EADBC0 100%);
  border: 1.5px solid #A88760;
  box-shadow:
    16px 8px 34px rgba(24, 14, 6, 0.34),
    inset 18px 0 24px -18px rgba(72, 48, 28, 0.36);
  transform-origin: left center;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  will-change: transform, opacity;
  animation: sg-page-flip-in-back 0.44s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.sg-book-spread > .sg-page-flip-fwd,
.sg-book-spread > .sg-page-flip-back {
  z-index: 4;
}

/* Non-blocking exit page turn reveal when launching into live 3D game */
@keyframes sg-book-exit-turn {
  0% {
    opacity: 1;
    transform: perspective(1800px) rotateY(0deg);
  }
  100% {
    opacity: 0;
    transform: perspective(1800px) rotateY(-88deg);
  }
}

.sg-book-exit-veil {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 14;
  transform-origin: left center;
  background: radial-gradient(circle at 48% 35%, #FCF6E7 0%, #EFE2C5 68%, #DFCCA5 100%);
  box-shadow: 18px 0 42px rgba(42, 26, 14, 0.36);
  animation: sg-book-exit-turn 0.42s cubic-bezier(0.32, 0.08, 0.24, 1) forwards;
}

/* Shared Ribbon Banner Title (preserves .sg-modal-banner 5-tap QA unlock!) */
.sg-modal-banner {
  position: relative;
  width: clamp(176px, 56vw, 276px);
  margin: auto auto clamp(4px, 0.9dvh, 10px);
  z-index: 6;
  pointer-events: auto;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  text-align: center;
  flex-shrink: 0;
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
  filter: drop-shadow(0 2px 3px rgba(59, 35, 19, 0.22));
}

.sg-modal-title {
  position: absolute;
  left: 12%;
  right: 12%;
  top: 47%;
  transform: translateY(-50%);
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: clamp(15px, 4vw, 23px);
  font-weight: 900;
  line-height: 1;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: #3D2412;
  text-shadow: 0 1px 0 rgba(255, 252, 245, 0.8);
  white-space: nowrap;
}

/* =====================================================================
 * 3. MAIN MENU PAGE (02_main_menu.jpg)
 * ===================================================================== */
.sg-menu-page {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  padding: clamp(6px, 1.2dvh, 12px) 12px clamp(6px, 1.2dvh, 12px) 16px;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y;
  box-sizing: border-box;
}

.sg-menu-columns {
  display: flex;
  flex-direction: column;
  gap: clamp(6px, 1.3dvh, 12px);
  flex: 0 1 auto;
  margin-bottom: auto;
  min-height: 0;
}

.sg-menu-col-left,
.sg-menu-col-right {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.sg-menu-col-left {
  flex: 0 0 auto;
}

.sg-menu-col-right {
  flex: 0 1 auto;
  min-height: 0;
  align-items: center;
  justify-content: center;
  gap: clamp(6px, 1.2dvh, 11px);
  padding-bottom: 2px;
}

.sg-section-header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin: clamp(2px, 0.5dvh, 5px) 0 clamp(3px, 0.6dvh, 5px);
  flex-shrink: 0;
}

.sg-section-rule {
  flex: 1;
  height: 1.5px;
  background: linear-gradient(90deg, rgba(110, 71, 43, 0.08) 0%, rgba(110, 71, 43, 0.48) 100%);
}

.sg-section-header .sg-section-rule:last-child {
  background: linear-gradient(90deg, rgba(110, 71, 43, 0.48) 0%, rgba(110, 71, 43, 0.08) 100%);
}

.sg-section-label {
  font-family: var(--sg-font-display);
  font-size: clamp(10.5px, 1.7dvh, 12px);
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #4A2D18;
  white-space: nowrap;
}

/* 12-Chapter Perforated Postage-Stamp Grid (6x2 compact in portrait, 4x3 in landscape) */
.sg-chapter-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: clamp(2px, 0.5dvh, 4px);
}

.sg-chapter-stamp {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 2px 2px 2px;
  border-radius: 3px;
  border: 1.5px dashed #B5956B;
  background: #FBF4E3;
  box-shadow:
    inset 0 0 0 2px #FBF4E3,
    0 2px 4px rgba(72, 48, 28, 0.14);
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  color: #3D2412;
  transition: transform 0.1s ease, border-color 0.14s ease, box-shadow 0.14s ease, background-color 0.14s ease;
  box-sizing: border-box;
  min-width: 0;
}

.sg-chapter-stamp:hover {
  background: #FFF9EE;
  border-color: #8C6338;
}

.sg-chapter-stamp:active {
  transform: translateY(1px);
}

.sg-chapter-stamp[data-selected='true'] {
  background: #F8E5B5;
  border: 2px solid #B83A2D;
  box-shadow:
    0 3px 8px rgba(184, 58, 45, 0.24),
    inset 0 0 0 2px #FBF2D9,
    inset 0 0 0 3.5px #D69A38;
}

.sg-chapter-stamp[data-locked='true'] {
  background: #EADBBE;
  border-color: #BA9E77;
  opacity: 0.88;
}

.sg-chapter-thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 2px;
  border: 1px solid #9F8159;
  overflow: hidden;
  background: #DFCCB0;
}

.sg-chapter-thumb-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.sg-chapter-stamp[data-locked='true'] .sg-chapter-thumb-img {
  display: none;
}

.sg-chapter-lock {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 50% 42%, #EFE2C5 0%, #DFCCA6 100%);
}

.sg-chapter-lock svg {
  width: 22px;
  height: 24px;
  display: block;
}

.sg-chapter-stamp[data-locked='false'] .sg-chapter-lock {
  display: none;
}

.sg-chapter-num {
  position: absolute;
  top: 2px;
  right: 3px;
  min-width: 15px;
  padding: 0 3px;
  border-radius: 3px;
  background: rgba(251, 244, 227, 0.9);
  border: 1px solid rgba(107, 71, 40, 0.45);
  color: #3D2412;
  font-family: var(--sg-font-display);
  font-size: 9px;
  font-weight: 900;
  line-height: 1.2;
  text-align: center;
  box-sizing: border-box;
}

.sg-chapter-name {
  font-size: 7.5px;
  font-weight: 700;
  line-height: 1.1;
  color: #462D18;
  text-align: center;
  width: 100%;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 17px;
}

.sg-chapter-stamp[data-locked='true'] .sg-chapter-name {
  display: none;
}

@media (max-height: 720px) and (orientation: portrait) {
  .sg-chapter-name {
    display: none;
  }
}

@keyframes sg-stamp-shake-a {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-3px); }
  55% { transform: translateX(3px); }
  80% { transform: translateX(-2px); }
}

@keyframes sg-stamp-shake-b {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(3px); }
  55% { transform: translateX(-3px); }
  80% { transform: translateX(2px); }
}

.sg-chapter-stamp.sg-stamp-locked-shake-a {
  animation: sg-stamp-shake-a 0.28s ease;
}

.sg-chapter-stamp.sg-stamp-locked-shake-b {
  animation: sg-stamp-shake-b 0.28s ease;
}

/* 4-Courier Portrait Postage Stamps */
.sg-skier-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 2px;
}

.sg-skier-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  cursor: pointer;
  appearance: none;
  text-align: center;
  font-family: var(--sg-font-ui);
  background: #FBF4E3;
  border: 1.5px dashed #B5956B;
  border-radius: 4px;
  box-shadow:
    inset 0 0 0 2px #FBF4E3,
    0 2px 5px rgba(84, 54, 32, 0.14);
  padding: 4px 2px 4px;
  color: var(--sg-body-charcoal);
  transition: transform 0.08s ease, background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
  min-width: 0;
  box-sizing: border-box;
}

.sg-skier-card:hover {
  background: #FFF9EE;
  border-color: #8C6338;
}

.sg-skier-card:active {
  transform: translateY(1px);
}

.sg-skier-card[data-selected='true'] {
  background: #F8E5B5;
  border: 2px solid #B83A2D;
  box-shadow:
    0 3px 8px rgba(184, 58, 45, 0.22),
    inset 0 0 0 2px #F8E5B5,
    inset 0 0 0 3px #D69A38;
}

.sg-skier-card[data-selected='true']::after {
  content: '✓';
  position: absolute;
  top: 2px;
  right: 2px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #356347;
  border: 1.5px solid #FBF6EB;
  color: #FFFFFF;
  font-size: 9px;
  font-weight: 900;
  line-height: 12px;
  text-align: center;
  pointer-events: none;
}

.sg-skier-top {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 100%;
}

.sg-skier-portrait {
  width: clamp(30px, 5.2dvh, 44px);
  height: clamp(30px, 5.2dvh, 44px);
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
  align-items: center;
  gap: 2px;
  width: 100%;
  min-width: 0;
}

.sg-skier-name {
  font-family: var(--sg-font-display);
  font-size: 10px;
  font-weight: 800;
  line-height: 1.1;
  color: #2E1D11;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.sg-skier-tier {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 3.5px;
  border-radius: 999px;
  color: #FFFDF7;
  font-family: var(--sg-font-ui);
  font-size: 7.5px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.01em;
  white-space: nowrap;
  max-width: 100%;
  box-sizing: border-box;
}

.sg-skier-tagline {
  display: none;
  font-family: var(--sg-font-ui);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--sg-ink-soft);
  text-align: center;
}

/* Right Page Alpine Vista Spot Illustration (elastic in portrait; hides on very short Safari phones) */
.sg-menu-vista-wrap {
  position: relative;
  width: min(100%, 330px);
  flex: 0 1 auto;
  height: clamp(68px, 14dvh, 132px);
  min-height: 0;
  aspect-ratio: auto;
  overflow: hidden;
  border-radius: 12px;
}

@media (max-height: 610px) and (orientation: portrait) {
  .sg-menu-vista-wrap {
    display: none;
  }
}

.sg-menu-vista-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% 50%;
  mask-image: radial-gradient(ellipse 92% 86% at 50% 50%, #000 58%, transparent 100%);
  -webkit-mask-image: radial-gradient(ellipse 92% 86% at 50% 50%, #000 58%, transparent 100%);
}

.sg-modal-sub {
  margin: 0 auto;
  max-width: 340px;
  text-align: center;
  font-family: var(--sg-font-ui);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.32;
  color: #4E331F;
}

.sg-modal-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: clamp(4px, 0.9dvh, 7px);
  width: 100%;
  flex-shrink: 0;
}

.sg-cta-btn {
  cursor: pointer;
  appearance: none;
  box-sizing: border-box;
  transition: transform 0.08s ease, box-shadow 0.08s ease, filter 0.14s ease;
}

.sg-cta-btn:hover {
  filter: brightness(1.04);
}

.sg-cta-btn:active {
  transform: translateY(2px);
}

.sg-cta-primary {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: min(244px, 90%);
  min-height: clamp(38px, 6dvh, 46px);
  padding: clamp(7px, 1.1dvh, 10px) 20px;
  border-radius: 10px;
  border: 2.5px solid #6B4220;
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
    inset 0 0 0 2px rgba(242, 189, 110, 0.45);
  color: #FFFFFF;
  font-family: var(--sg-font-display);
  font-size: clamp(14.5px, 2.3dvh, 17px);
  font-weight: 900;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  text-shadow: 0 1px 1px rgba(64, 18, 12, 0.45);
}

.sg-cta-primary:active {
  box-shadow: 0 2px 0 #5E341F, inset 0 0 0 2px rgba(242, 189, 110, 0.45);
}

.sg-cta-flourish {
  width: 22px;
  height: 18px;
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

.sg-cta-secondary {
  min-height: clamp(34px, 5.2dvh, 40px);
  padding: clamp(5px, 0.9dvh, 8px) 16px;
  border-radius: 9px;
  border: 2px solid #7D5436;
  background: linear-gradient(180deg, #FDF8EA 0%, #EFE0BE 100%);
  box-shadow: 0 2.5px 0 #5A3A20, inset 0 1px 0 rgba(255, 255, 255, 0.72);
  color: #3D2412;
  font-family: var(--sg-font-display);
  font-size: clamp(11.5px, 1.8dvh, 13px);
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.sg-cta-endless {
  min-width: 196px;
}

/* Bottom Utility Medallions (? Wax Seal + Gear Settings) */
.sg-menu-utilities {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 18px;
  margin-top: 2px;
  padding: 4px 18px;
  flex-shrink: 0;
}

.sg-menu-utilities::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(190px, 78%);
  height: 18px;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(219, 198, 160, 0) 0%, #DFC8A0 18%, #EEDBB6 50%, #DFC8A0 82%, rgba(219, 198, 160, 0) 100%);
  border-top: 1px solid rgba(110, 71, 43, 0.35);
  border-bottom: 1px solid rgba(110, 71, 43, 0.35);
  pointer-events: none;
}

.sg-utility-medallion {
  position: relative;
  z-index: 1;
  width: clamp(36px, 5.6dvh, 42px);
  height: clamp(36px, 5.6dvh, 42px);
  border-radius: 50%;
  border: 2.5px solid #6E472B;
  background: radial-gradient(circle at 35% 30%, #F5E5C5 0%, #DEC090 70%, #C29B66 100%);
  box-shadow:
    0 3px 0 #5A3A20,
    inset 0 1px 0 rgba(255, 250, 236, 0.72);
  color: #3D2412;
  font-family: var(--sg-font-display);
  font-size: 20px;
  font-weight: 900;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  appearance: none;
  padding: 0;
  flex-shrink: 0;
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}

.sg-utility-medallion:active {
  transform: translateY(1.5px);
  box-shadow: 0 1.5px 0 #5A3A20;
}

.sg-utility-medallion svg {
  width: 24px;
  height: 24px;
  display: block;
}

.sg-help-btn {
  border-color: #7B2019;
  background: radial-gradient(circle at 34% 28%, #DC5A4A 0%, #BC3728 62%, #8F251A 100%);
  box-shadow:
    0 3px 0 #5E1A13,
    inset 0 0 0 2.5px rgba(242, 198, 130, 0.35),
    inset 0 2px 3px rgba(255, 224, 212, 0.35);
  color: #FAF0D8;
  text-shadow: 0 1px 2px rgba(64, 14, 10, 0.65);
}

.sg-help-btn[data-alert='true']::after,
.sg-btn-settings[data-alert='true']::after {
  content: '';
  position: absolute;
  top: -2px;
  right: -2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #F2AD26;
  border: 2px solid #543620;
  box-sizing: border-box;
  pointer-events: none;
}

/* =====================================================================
 * 4. CONTROLS & HELP BOOK PAGE (03_controls_help.jpg)
 * ===================================================================== */
.sg-help-page {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  display: flex;
  flex-direction: column;
  padding: 24px 14px 16px 20px;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-y;
  box-sizing: border-box;
  gap: 10px;
}

.sg-cover-back-tab {
  position: absolute;
  top: 2px;
  left: 2px;
  z-index: 8;
  width: 68px;
  height: 54px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  box-shadow: none;
  color: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  appearance: none;
  touch-action: manipulation;
  transition: transform 0.14s ease, filter 0.14s ease;
}

.sg-cover-back-tab:hover {
  filter: brightness(1.06) drop-shadow(0 2px 4px rgba(78, 52, 31, 0.25));
  transform: translateX(-1px);
}

.sg-cover-back-tab:active {
  transform: translate(-2px, 1px) scale(0.96);
}

.sg-cover-back-icon {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-cover-back-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-help-banner-wrap {
  text-align: center;
  margin-top: auto;
  flex-shrink: 0;
}

.sg-help-page-title {
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: clamp(19px, 5vw, 26px);
  font-weight: 900;
  line-height: 1.1;
  text-transform: uppercase;
  color: #3D2412;
}

.sg-help-page-sub {
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #7D5436;
  margin-top: 2px;
}

.sg-help-status {
  padding: 6px 10px;
  border-radius: 9px;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.3;
  border: 1.5px solid var(--sg-card-border);
  background: var(--sg-card-ivory);
  color: var(--sg-section-brown);
  text-align: center;
  flex-shrink: 0;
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

.sg-help-panels {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 8px;
  flex: 0 0 auto;
}

.sg-help-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1.5px solid #B7986E;
  background: rgba(252, 246, 232, 0.88);
  box-shadow:
    inset 0 0 0 2px rgba(255, 252, 244, 0.7),
    0 2px 6px rgba(72, 48, 28, 0.12);
  box-sizing: border-box;
  min-width: 0;
}

.sg-help-panel-ribbon {
  align-self: center;
  margin-top: -16px;
  padding: 3px 14px;
  border-radius: 4px;
  border: 1.5px solid #7A5432;
  background: linear-gradient(180deg, #FAF0D8 0%, #E7D2A9 100%);
  color: #3D2412;
  font-family: var(--sg-font-display);
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  box-shadow: 0 2px 0 rgba(90, 58, 30, 0.25);
}

.sg-help-panel-content {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
}

.sg-help-panel-controls .sg-help-panel-content {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.sg-help-group {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 8px;
  background: rgba(242, 229, 202, 0.45);
  border: 1px solid rgba(155, 118, 76, 0.28);
}

.sg-help-diagram {
  width: 82px;
  flex: 0 0 82px;
}

.sg-help-diagram svg {
  width: 100%;
  height: auto;
  display: block;
}

.sg-help-group-text {
  min-width: 0;
  flex: 1;
}

.sg-help-heading {
  font-family: var(--sg-font-display);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #5C3920;
  margin-bottom: 2px;
}

.sg-help-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sg-help-line {
  font-size: 11.5px;
  line-height: 1.38;
  color: #2A2018;
}

.sg-help-art-wrap {
  width: 96px;
  flex: 0 0 96px;
  aspect-ratio: 4 / 3;
  border-radius: 10px;
  overflow: hidden;
  background: transparent;
}

.sg-help-art-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scale(1.12);
  mask-image: radial-gradient(ellipse 92% 88% at 50% 50%, #000 60%, transparent 100%);
  -webkit-mask-image: radial-gradient(ellipse 92% 88% at 50% 50%, #000 60%, transparent 100%);
}

.sg-help-panel-copy {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: #2B2016;
}

.sg-help-panel-copy strong {
  color: #4A2C16;
}

.sg-help-panel-copy p {
  margin: 0 0 5px;
}

.sg-help-panel-copy p:last-child {
  margin-bottom: 0;
}

.sg-help-challenge-ribbon {
  align-self: center;
  width: min(100%, 560px);
  margin: 4px 0 auto;
  padding: 6px 16px;
  border-radius: 8px;
  border: 1.5px solid #7A5432;
  background: linear-gradient(180deg, #FBF1DA 0%, #E7D0A4 100%);
  box-shadow: 0 2px 0 rgba(90, 58, 30, 0.3);
  text-align: center;
  font-size: 11.5px;
  font-weight: 700;
  color: #3D2412;
  flex-shrink: 0;
}

.sg-kbd {
  display: inline-block;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--sg-paper-warm);
  border: 1.5px solid var(--sg-wood);
  font-family: var(--sg-font-mono);
  font-size: 9.5px;
  font-weight: 700;
  color: var(--sg-ink);
}

/* =====================================================================
 * 5. SETTINGS POPOVER (Steering Mode & Fullscreen)
 * ===================================================================== */
.sg-settings-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(24, 15, 8, 0.56);
  pointer-events: auto;
  z-index: 35;
  box-sizing: border-box;
}

.sg-settings-modal {
  width: min(340px, 100%);
  background: radial-gradient(circle at 50% 0%, #FCF6E7 0%, #F7EEDB 70%, #ECE0C4 100%);
  border: 3px solid #7D5436;
  border-radius: 18px;
  box-shadow:
    0 8px 0 #543620,
    0 16px 32px rgba(20, 12, 6, 0.44),
    inset 0 0 0 2px #C8A16E;
  padding: 16px 18px;
  color: var(--sg-body-charcoal);
  box-sizing: border-box;
}

.sg-settings-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1.5px solid rgba(125, 84, 54, 0.25);
}

.sg-settings-title {
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: 20px;
  font-weight: 800;
  color: #3D2412;
}

.sg-settings-close {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 2px solid #7D5436;
  background: #DFCDAE;
  color: var(--sg-ink);
  font-size: 20px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  appearance: none;
  padding: 0;
}

.sg-settings-row {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  margin-bottom: 12px;
}

.sg-settings-row:last-child {
  margin-bottom: 0;
}

.sg-settings-label {
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-section-brown);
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
  min-height: 40px;
  padding: 8px 20px;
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
  padding: 8px 22px;
}

.sg-steer-btn[data-disabled='true'] {
  opacity: 0.45;
}

.sg-settings-tilt-status {
  padding: 6px 10px;
  border-radius: 9px;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.35;
  text-align: center;
  border: 1.5px solid var(--sg-card-border);
  background: var(--sg-card-ivory);
  color: var(--sg-section-brown);
  width: 100%;
  box-sizing: border-box;
}

.sg-settings-tilt-status[data-tone='warn'] {
  background: #FCE7E2;
  border-color: #D98C82;
  color: #A82D20;
}

.sg-settings-tilt-status[data-tone='info'] {
  background: #F3E7CE;
  border-color: #CBB99D;
  color: var(--sg-section-brown);
}

.sg-help-fs-btn {
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 12.5px;
  font-weight: 700;
  min-height: 40px;
  min-width: 112px;
  padding: 8px 20px;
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

/* =====================================================================
 * 6. TRANSLUCENT HANGING PAUSE BOOKMARK (04_pause_bookmark.jpg)
 * ===================================================================== */
@keyframes sg-bookmark-drop {
  0% {
    opacity: 0;
    transform: translateY(-34px);
  }
  100% {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes sg-bookmark-exit {
  0% {
    opacity: 1;
    transform: translateY(0);
  }
  100% {
    opacity: 0;
    transform: translateY(-30px);
  }
}

.sg-bookmark-wrap {
  position: fixed;
  inset: 0;
  z-index: 11;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 100%;
  padding: 0 12px max(18px, env(safe-area-inset-bottom));
  pointer-events: none;
  box-sizing: border-box;
  overflow-y: auto;
}

.sg-bookmark-wrap.sg-bookmark-entering {
  animation: sg-bookmark-drop 0.26s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.sg-bookmark-wrap.sg-bookmark-exiting {
  animation: sg-bookmark-exit 0.22s cubic-bezier(0.4, 0, 1, 1) forwards;
  pointer-events: none !important;
}

.sg-bookmark-wrap.sg-bookmark-exiting .sg-bookmark {
  pointer-events: none !important;
}

.sg-bookmark-cord {
  width: 72px;
  height: 68px;
  margin-bottom: -18px;
  position: relative;
  z-index: 3;
  flex-shrink: 0;
  pointer-events: none;
}

.sg-bookmark-cord svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 2px 3px rgba(24, 14, 6, 0.32));
}

.sg-bookmark {
  position: relative;
  pointer-events: auto;
  width: min(296px, 80vw);
  padding: 30px 18px 20px;
  border-radius: 10px 10px 12px 12px;
  background: rgba(250, 241, 222, 0.90);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  border: 2.5px solid #B08E63;
  box-shadow:
    inset 0 0 0 3px rgba(255, 251, 240, 0.55),
    inset 0 0 0 4.5px rgba(154, 118, 72, 0.35),
    0 14px 32px rgba(22, 16, 10, 0.34);
  color: #3D2412;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
}

.sg-bookmark-corner {
  position: absolute;
  width: 28px;
  height: 28px;
  pointer-events: none;
}

.sg-bookmark-corner svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-bookmark-corner-tl {
  top: 5px;
  left: 5px;
}

.sg-bookmark-corner-tr {
  top: 5px;
  right: 5px;
  transform: scaleX(-1);
}

.sg-bookmark-corner-bl {
  bottom: 5px;
  left: 5px;
  transform: scaleY(-1);
}

.sg-bookmark-corner-br {
  bottom: 5px;
  right: 5px;
  transform: scale(-1, -1);
}

.sg-bookmark-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  justify-content: center;
}

.sg-bookmark-stamp {
  width: 72px;
  flex: 0 0 72px;
  aspect-ratio: 4 / 3;
  padding: 3px;
  background: #FBF4E3;
  border: 1.5px dashed #B5956B;
  border-radius: 3px;
  box-shadow: 0 2px 5px rgba(64, 42, 22, 0.18);
  overflow: hidden;
  box-sizing: border-box;
}

.sg-bookmark-stamp-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 1px;
}

.sg-bookmark-stamp-endless {
  display: block;
  width: 100%;
  height: 100%;
}

.sg-bookmark-stamp-endless svg {
  width: 100%;
  height: 100%;
  display: block;
  border-radius: 1px;
}

.sg-bookmark-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  text-align: left;
}

.sg-bookmark-chapter {
  font-family: var(--sg-font-display);
  font-size: 13.5px;
  font-weight: 900;
  line-height: 1.15;
  color: #3D2412;
}

.sg-bookmark-chapter-name {
  font-family: var(--sg-font-ui);
  font-size: 12px;
  font-weight: 700;
  color: #6B4426;
  margin-bottom: 2px;
}

.sg-bookmark-stat {
  font-family: var(--sg-font-ui);
  font-size: 11.5px;
  font-weight: 700;
  color: #4A2D18;
  font-variant-numeric: tabular-nums;
}

.sg-bookmark-ribbon {
  position: relative;
  width: calc(100% + 68px);
  margin: 2px -34px;
  text-align: center;
  flex-shrink: 0;
}

.sg-bookmark-ribbon svg {
  width: 100%;
  height: auto;
  display: block;
  filter: drop-shadow(0 3px 5px rgba(54, 34, 18, 0.24));
}

.sg-bookmark-title {
  position: absolute;
  left: 14%;
  right: 14%;
  top: 47%;
  transform: translateY(-50%);
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: clamp(14px, 4vw, 17px);
  font-weight: 900;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #3D2412;
  white-space: nowrap;
}

.sg-bookmark-actions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  width: 100%;
}

.sg-bookmark-resume {
  position: relative;
  width: calc(100% + 52px);
  margin: 0 -26px;
  min-height: 44px;
  padding: 11px 22px;
  border-radius: 6px;
  border: 2px solid #8A5216;
  background: linear-gradient(180deg, #F6CE66 0%, #E0A235 58%, #C4801E 100%);
  box-shadow:
    0 3px 0 #704111,
    0 6px 12px rgba(48, 28, 12, 0.24),
    inset 0 1px 0 rgba(255, 248, 212, 0.72);
  color: #381F0B;
  font-family: var(--sg-font-display);
  font-size: 16.5px;
  font-weight: 900;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
  appearance: none;
  text-align: center;
}

.sg-bookmark-resume:active {
  transform: translateY(2px);
  box-shadow: 0 1px 0 #704111;
}

.sg-bookmark-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  min-height: 40px;
  padding: 9px 12px;
  border-radius: 7px;
  border: 2px solid #825A34;
  background: linear-gradient(180deg, rgba(251, 244, 227, 0.96) 0%, rgba(235, 216, 180, 0.96) 100%);
  box-shadow: 0 2.5px 0 #5E3F22, inset 0 1px 0 rgba(255, 255, 255, 0.65);
  color: #3D2412;
  font-family: var(--sg-font-display);
  font-size: 12.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
  appearance: none;
  box-sizing: border-box;
}

.sg-bookmark-btn-wood {
  border-color: #5D3B1E;
  background: linear-gradient(180deg, #E2C697 0%, #C69F68 100%);
}

.sg-bookmark-btn:active {
  transform: translateY(1.5px);
  box-shadow: 0 1px 0 #5E3F22;
}

.sg-bookmark-btn-icon {
  width: 18px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-bookmark-btn-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-bookmark-q-badge {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid #5E3F22;
  background: #FAF1DC;
  font-family: var(--sg-font-display);
  font-size: 11px;
  font-weight: 900;
  line-height: 15px;
  text-align: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sg-bookmark-tassel {
  width: 50px;
  height: 54px;
  margin-top: -6px;
  position: relative;
  z-index: 2;
  flex-shrink: 0;
  pointer-events: none;
}

.sg-bookmark-tassel svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 3px 4px rgba(24, 14, 6, 0.28));
}

/* GameOver Bookmark Summary Strip */
.sg-gameover-sub {
  margin: 0;
  text-align: center;
  font-family: var(--sg-font-ui);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  color: #543520;
}

.sg-summary-strip {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  width: 100%;
}

.sg-summary-stat {
  background: rgba(255, 250, 238, 0.85);
  border: 1.5px solid var(--sg-card-border);
  border-radius: 9px;
  padding: 5px 6px;
  text-align: center;
}

.sg-summary-stat-label {
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--sg-section-brown);
  text-transform: uppercase;
  margin-bottom: 1px;
}

.sg-summary-stat-val {
  font-family: var(--sg-font-display);
  font-size: 15.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--sg-title-navy);
}

@media (orientation: landscape) {
  .sg-cover-strap-seam {
    display: none;
  }
}

@media (min-height: 640px) {
  .sg-bookmark-wrap {
    justify-content: center;
  }
}

/* =====================================================================
 * 7. LANDSCAPE TWO-PAGE SPREAD (min-aspect-ratio: 11/10 & min-width: 700px)
 * ===================================================================== */
@media (min-aspect-ratio: 11/10) and (min-width: 700px) {
  .sg-cover-book {
    width: min(94vw, 1060px);
    height: min(90dvh, 668px);
    padding: 16px 28px 16px 38px;
    border-radius: 8px 16px 16px 8px;
    box-shadow:
      inset 18px 0 26px -12px rgba(4, 10, 18, 0.72),
      inset 26px 0 0 -24px rgba(232, 198, 122, 0.48),
      0 26px 60px rgba(0, 0, 0, 0.56);
  }

  .sg-cover-clasp-keyhole {
    display: block;
  }

  .sg-cover-title {
    font-size: clamp(32px, 4.6vw, 46px);
  }

  .sg-cover-art-frame {
    width: min(90%, 660px);
    aspect-ratio: 16 / 9;
    max-height: 360px;
    margin: 0 auto;
    border-radius: 26px 26px 14px 14px;
  }

  .sg-cover-art-img {
    object-position: 50% 44%;
  }

  /* Two-page open book spread */
  .sg-book-frame {
    width: min(94vw, 1060px);
    height: min(90dvh, 668px);
    padding: 7px 10px 10px 10px;
    border-radius: 10px;
  }

  .sg-book-spread {
    border-radius: 6px;
    box-shadow:
      inset 0 0 24px rgba(72, 48, 28, 0.14),
      -5px 0 0 #E5D4B5,
      -8px 0 0 #CBB38A,
      5px 0 0 #E5D4B5,
      8px 0 0 #CBB38A,
      0 4px 0 #C9B28B;
  }

  /* Keep pages as a full-width single sheet matching the cover (no central fold shadow) */
  .sg-book-gutter {
    display: none;
  }

  .sg-book-bough {
    width: 90px;
    height: 70px;
  }

  .sg-menu-page {
    padding: 12px 26px 20px;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .sg-modal-banner {
    width: min(390px, 44%);
    margin: auto auto 10px;
  }

  .sg-modal-title {
    font-size: clamp(21px, 2.4vw, 27px);
  }

  .sg-menu-columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 54px;
    align-items: center;
  }

  .sg-menu-col-left {
    flex: 1 1 auto;
    justify-content: center;
    gap: 10px;
    padding: 2px 2px 16px;
    overflow-y: auto;
  }

  .sg-menu-col-right {
    justify-content: center;
    gap: 10px;
    padding: 4px 6px 14px;
  }

  .sg-chapter-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
  }

  .sg-chapter-stamp {
    padding: 4px 4px 3px;
  }

  .sg-chapter-thumb {
    aspect-ratio: 16 / 10;
  }

  .sg-chapter-name {
    font-size: 9.5px;
    min-height: 19px;
  }

  .sg-chapter-stamp[data-locked='true'] .sg-chapter-name {
    display: -webkit-box;
  }

  .sg-skier-grid {
    gap: 6px;
  }

  .sg-skier-card {
    padding: 5px 4px;
  }

  .sg-skier-portrait {
    width: 54px;
    height: 54px;
  }

  .sg-skier-name {
    font-size: 11.5px;
  }

  .sg-skier-tier {
    font-size: 8.5px;
    padding: 1px 5px;
  }

  .sg-skier-tagline {
    display: block;
  }

  .sg-menu-vista-wrap {
    flex: 0 0 auto;
    width: 100%;
    height: auto;
    max-width: 440px;
    max-height: 235px;
    aspect-ratio: 16 / 9;
  }

  .sg-cta-primary {
    min-width: 268px;
    min-height: 48px;
    padding: 12px 26px;
    font-size: 19px;
  }

  .sg-cta-secondary {
    min-height: 40px;
    padding: 8px 18px;
    font-size: 13px;
  }

  .sg-utility-medallion {
    width: 42px;
    height: 42px;
  }

  /* Help 3-column spread in landscape */
  .sg-help-page {
    padding: 14px 28px 18px;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .sg-cover-back-tab {
    top: 2px;
    left: 2px;
    width: 90px;
    height: 70px;
    padding: 0;
  }

  .sg-help-panels {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 18px;
    align-items: stretch;
    padding-top: 8px;
  }

  .sg-help-panel-content {
    flex-direction: column;
    align-items: center;
    text-align: center;
    justify-content: center;
    gap: 12px;
  }

  .sg-help-group {
    flex-direction: column;
    text-align: center;
    padding: 10px;
  }

  .sg-help-diagram {
    width: 148px;
    flex: 0 0 auto;
  }

  .sg-help-art-wrap {
    width: 100%;
    flex: 0 0 auto;
    max-height: 220px;
  }

  .sg-help-panel-copy {
    font-size: 13px;
    line-height: 1.46;
  }

  .sg-bookmark {
    width: 304px;
  }
}

/* Desktop/tall landscape only: let the 3-column Help spread fill the open book vertically */
@media (min-aspect-ratio: 11/10) and (min-width: 700px) and (min-height: 501px) {
  .sg-help-panels {
    flex: 1 1 auto;
    min-height: 0;
    max-height: 440px;
  }
}

/* Short landscape phones (e.g. 844x390 & 667x375): 2-col cover + single outer scroll container on menu */
@media (max-height: 500px) and (orientation: landscape) {
  .sg-cover-book {
    width: min(94vw, 860px);
    height: min(94dvh, 420px);
    padding: 12px 24px 12px 30px;
    display: grid;
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
    grid-template-rows: auto auto;
    grid-template-areas:
      'art header'
      'art footer';
    column-gap: 18px;
    align-content: center;
    align-items: center;
  }

  .sg-cover-header {
    grid-area: header;
    align-self: end;
  }

  .sg-cover-art-frame {
    grid-area: art;
    width: 100%;
    height: 100%;
    max-height: 330px;
    min-height: 0;
    margin: 0;
    border-radius: 14px;
  }

  .sg-cover-art-img {
    object-position: 42% 48%;
  }

  .sg-cover-footer {
    grid-area: footer;
    align-self: start;
  }

  .sg-cover-title {
    font-size: 26px;
  }

  .sg-cover-open-btn {
    min-height: 40px;
    padding: 8px 18px;
    font-size: 13.5px;
  }

  .sg-book-frame {
    width: min(94vw, 860px);
    height: min(94dvh, 420px);
  }

  .sg-menu-page,
  .sg-help-page {
    padding: 8px 18px 12px;
    overflow-y: auto;
  }

  .sg-help-page {
    padding-top: 16px;
  }

  .sg-modal-banner {
    width: 240px;
    margin-bottom: 4px;
  }

  .sg-modal-title {
    font-size: 18px;
  }

  .sg-menu-col-left {
    overflow-y: visible;
    padding-bottom: 4px;
  }

  .sg-menu-vista-wrap {
    max-height: 92px;
  }

  .sg-skier-portrait {
    width: 38px;
    height: 38px;
  }

  .sg-skier-tagline {
    display: none;
  }

  .sg-cta-primary {
    min-width: 204px;
    padding: 8px 18px;
    font-size: 15px;
  }

  .sg-bookmark-wrap {
    justify-content: flex-start;
  }

  .sg-bookmark-cord {
    height: 32px;
    width: 34px;
    margin-bottom: -10px;
  }

  .sg-bookmark {
    padding: 20px 16px 14px;
    gap: 7px;
  }

  .sg-bookmark-tassel {
    height: 34px;
  }
}

/* Ultra-narrow portrait phones (< 350px) fallback to 2-column courier cards */
@media (max-width: 350px) {
  .sg-skier-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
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
  z-index: 30;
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
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.sg-dev-reset-btn {
  margin-right: auto;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(201, 69, 52, 0.45);
  background: transparent;
  color: var(--sg-vermilion);
  touch-action: manipulation;
}

@media (hover: hover) {
  .sg-dev-reset-btn:hover {
    background: rgba(201, 69, 52, 0.1);
  }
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
.sg-cover-open-btn:focus-visible,
.sg-chapter-stamp:focus-visible,
.sg-utility-medallion:focus-visible,
.sg-steer-btn:focus-visible,
.sg-help-btn:focus-visible,
.sg-cover-back-tab:focus-visible,
.sg-settings-close:focus-visible,
.sg-help-fs-btn:focus-visible,
.sg-skier-card:focus-visible,
.sg-cta-btn:focus-visible,
.sg-bookmark-resume:focus-visible,
.sg-bookmark-btn:focus-visible,
.sg-dev-toggle:focus-visible,
.sg-dev-close:focus-visible,
.sg-dev-select:focus-visible,
.sg-dev-btn:focus-visible,
.sg-dev-switch:focus-visible,
.sg-dev-reset-btn:focus-visible,
.sg-dev-disable-btn:focus-visible {
  outline: 2.5px solid var(--sg-cobalt);
  outline-offset: 2px;
}

.sg-hud-bar[data-clock-hidden='true'] {
  width: auto;
  padding-right: 26px;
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
  will-change: opacity, transform;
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
  will-change: opacity, transform;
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
  max-width: 88%;
  margin-left: auto;
  margin-right: auto;
  transform-origin: center center;
  will-change: transform, opacity;
}

.sg-goal-details {
  overflow: hidden;
  will-change: opacity, max-height;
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
  .sg-page-flip-fwd,
  .sg-page-flip-back,
  .sg-cover-stage.sg-cover-opening .sg-cover-book,
  .sg-cover-stage.sg-cover-closing .sg-cover-book,
  .sg-book-stage.sg-book-closing,
  .sg-bookmark-wrap.sg-bookmark-entering,
  .sg-bookmark-wrap.sg-bookmark-exiting,
  .sg-bump-a,
  .sg-bump-b,
  .sg-chapter-stamp.sg-stamp-locked-shake-a,
  .sg-chapter-stamp.sg-stamp-locked-shake-b {
    animation: none;
  }

  .sg-pause-scrim {
    transition: none;
  }

  .sg-book-exit-veil {
    animation: none;
    display: none;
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

  .sg-hud-actions {
    gap: 5px;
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
  .sg-hud-bar {
    padding: 5px 16px;
    gap: 5px;
  }

  .sg-bar-flourish {
    width: 14px;
  }

  .sg-score-seg {
    flex: 0 0 90px;
    width: 90px;
    min-width: 90px;
    gap: 4px;
  }

  .sg-gift-icon,
  .sg-gift-icon svg,
  .sg-distance-icon,
  .sg-distance-icon svg {
    width: 20px;
    height: 20px;
  }

  .sg-score-value,
  .sg-distance-value {
    font-size: 17.5px;
  }

  .sg-distance-seg {
    min-width: 90px;
    gap: 4px;
  }

  .sg-bar-divider,
  .sg-bar-divider svg {
    width: 10px;
  }

  .sg-sunset-track-wrap {
    min-width: 76px;
  }

  .sg-hud-actions {
    gap: 4px;
  }

  .sg-icon-btn {
    width: 28px;
    height: 26px;
    border-radius: 7px;
  }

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
}
`;
