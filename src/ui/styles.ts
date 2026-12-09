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
  padding: 5px 14px;
  border-radius: 999px;
  background: var(--sg-marigold);
  border: 2.5px solid var(--sg-wood-dark);
  box-shadow: var(--sg-shadow-chip);
  color: var(--sg-ink);
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
  pointer-events: none;
  z-index: 4;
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
  align-items: center;
  justify-content: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
    max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: rgba(34, 22, 13, 0.44);
  pointer-events: auto;
  touch-action: pan-y;
  box-sizing: border-box;
  z-index: 10;
}

.sg-modal {
  position: relative;
  width: min(600px, 100%);
  max-height: 92vh;
  max-height: 92dvh;
  overflow-y: auto;
  touch-action: pan-y;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  background: var(--sg-paper);
  border: var(--sg-border-heavy);
  border-radius: 20px;
  box-shadow: var(--sg-shadow-modal);
  padding: 16px 20px;
  box-sizing: border-box;
  color: var(--sg-ink);
}

.sg-modal-header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.sg-modal-crest {
  width: 66px;
  height: 46px;
  flex-shrink: 0;
}

.sg-modal-crest svg {
  width: 66px;
  height: 46px;
  display: block;
}

.sg-modal-kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1.5px solid var(--sg-wood-dark);
  background: var(--sg-marigold);
  color: var(--sg-ink);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  margin-bottom: 6px;
}

.sg-modal-title {
  margin: 0;
  font-family: var(--sg-font-display);
  font-size: 31px;
  font-weight: 900;
  line-height: 1.04;
  color: var(--sg-ink);
}

.sg-modal-sub {
  margin: 6px 0 14px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--sg-ink-soft);
}

.sg-summary-strip {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-bottom: 14px;
}

.sg-summary-stat {
  background: var(--sg-paper-bright);
  border: 2px solid var(--sg-wood);
  border-radius: 12px;
  box-shadow: 2px 2px 0 var(--sg-wood-dark);
  padding: 7px 6px;
  text-align: center;
}

.sg-summary-stat-label {
  font-size: 9.5px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--sg-ink-soft);
  text-transform: uppercase;
  margin-bottom: 2px;
}

.sg-summary-stat-val {
  font-family: var(--sg-font-display);
  font-size: 19px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--sg-ink);
}

.sg-section-label {
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-ink-soft);
  margin-bottom: 6px;
}

.sg-skier-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}

.sg-skier-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  cursor: pointer;
  appearance: none;
  text-align: left;
  font-family: var(--sg-font-ui);
  background: var(--sg-paper-bright);
  border: 2px solid var(--sg-wood);
  border-radius: 13px;
  box-shadow: 2px 2px 0 var(--sg-wood-dark);
  padding: 8px 9px;
  color: var(--sg-ink);
  transition: transform 0.08s ease, background-color 0.14s ease, box-shadow 0.14s ease;
}

.sg-skier-card:hover {
  background: #FFF3D6;
}

.sg-skier-card:active {
  transform: translate(1px, 1px);
  box-shadow: 1px 1px 0 var(--sg-wood-dark);
}

.sg-skier-card[data-selected='true'] {
  background: #FFF0C2;
  border: var(--sg-border-heavy);
  box-shadow: 3px 3px 0 var(--sg-vermilion);
}

.sg-skier-top {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  margin-bottom: 4px;
}

.sg-skier-portrait {
  width: 34px;
  height: 34px;
  border: 2px solid var(--sg-wood-dark);
  border-radius: 9px;
  background: radial-gradient(circle at 35% 30%, #fffaf0 0%, #f5e2b8 100%);
  box-shadow: 1.5px 1.5px 0 var(--sg-wood-dark);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex: 0 0 auto;
}

.sg-skier-portrait svg {
  width: 100%;
  height: 100%;
  display: block;
}

.sg-skier-name {
  font-size: 12.5px;
  font-weight: 800;
  line-height: 1.15;
  color: var(--sg-ink);
}

.sg-skier-meta {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--sg-ink-soft);
}

.sg-skier-perk {
  margin-top: 5px;
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--sg-paper-warm);
  border: 1.5px solid var(--sg-wood);
  color: var(--sg-ink);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.25;
}

.sg-steer-section {
  margin-bottom: 12px;
}

.sg-steer-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sg-steer-segment {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
  padding: 4px;
  border-radius: 12px;
  background: var(--sg-paper-warm);
  border: 2px solid var(--sg-wood);
}

.sg-steer-btn {
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 11.5px;
  font-weight: 700;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1.5px solid transparent;
  background: transparent;
  color: var(--sg-ink-soft);
  transition: background-color 0.14s ease, color 0.14s ease;
}

.sg-steer-btn[data-active='true'] {
  color: var(--sg-paper-bright);
  border-color: var(--sg-wood-dark);
  background: var(--sg-pine);
}

.sg-steer-btn[data-disabled='true'] {
  opacity: 0.45;
}

.sg-steer-status {
  margin-top: 5px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--sg-ink-soft);
}

.sg-steer-status[data-tone='ok'] {
  color: var(--sg-pine);
}

.sg-steer-status[data-tone='warn'] {
  color: var(--sg-vermilion);
}

.sg-modal-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-bottom: 12px;
}

.sg-modal-toggle-btn {
  flex: 1;
  min-width: 82px;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-ui);
  font-size: 11px;
  font-weight: 700;
  padding: 6px 9px;
  border-radius: 10px;
  border: 2px solid var(--sg-wood);
  background: var(--sg-paper-bright);
  color: var(--sg-ink);
  box-shadow: 2px 2px 0 var(--sg-wood-dark);
}

.sg-modal-toggle-btn[data-active='true'] {
  color: var(--sg-paper-bright);
  background: var(--sg-cobalt);
}

.sg-controls-box {
  background: var(--sg-paper-bright);
  border: 2px solid var(--sg-wood);
  border-radius: 12px;
  padding: 9px 12px;
  margin-bottom: 15px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--sg-ink-soft);
}

.sg-controls-line {
  margin-bottom: 3px;
}

.sg-controls-line:last-child {
  margin-bottom: 0;
}

.sg-controls-line strong {
  color: var(--sg-ink);
  font-weight: 800;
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
  flex-wrap: wrap;
  gap: 10px;
}

.sg-cta-btn {
  flex: 1 1 auto;
  min-width: 112px;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-display);
  font-size: 18px;
  font-weight: 800;
  padding: 11px 16px;
  border-radius: 12px;
  border: var(--sg-border-heavy);
  box-shadow: 0 4px 0 var(--sg-wood-dark);
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}

.sg-cta-btn:active {
  transform: translateY(2px);
  box-shadow: 0 2px 0 var(--sg-wood-dark);
}

.sg-cta-primary {
  background: var(--sg-vermilion);
  color: var(--sg-paper-bright);
}

.sg-cta-secondary {
  background: var(--sg-paper-bright);
  color: var(--sg-ink);
}

.sg-icon-btn:focus-visible,
.sg-steer-btn:focus-visible,
.sg-skier-card:focus-visible,
.sg-modal-toggle-btn:focus-visible,
.sg-cta-btn:focus-visible {
  outline: 2.5px solid var(--sg-cobalt);
  outline-offset: 2px;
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

  .sg-modal {
    padding: 14px 14px;
  }

  .sg-modal-title {
    font-size: 26px;
  }

  .sg-modal-sub {
    margin: 4px 0 10px;
    font-size: 12px;
  }

  .sg-skier-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 10px;
  }

  .sg-skier-card {
    padding: 7px 8px;
  }

  .sg-skier-portrait {
    width: 30px;
    height: 30px;
    border-radius: 8px;
  }

  .sg-controls-box {
    margin-bottom: 11px;
    padding: 7px 10px;
  }

  .sg-summary-strip {
    grid-template-columns: repeat(2, 1fr);
  }
}
`;
