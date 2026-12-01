/**
 * Vibrant Storybook Flat Folk-Tale HUD & overlay stylesheet.
 * Crisp pine-ink borders, warm parchment fills, hard woodblock drop shadows,
 * zero glassmorphism/blur, compositor-only fades, and WCAG-safe low-time urgency cues.
 */
export const HUD_STYLES = `
:root {
  --sg-font-display: 'Fraunces', Georgia, 'Times New Roman', serif;
  --sg-font-ui: 'Outfit', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  --sg-font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace;

  --sg-paper: #fbf3e0;
  --sg-paper-bright: #fffaf0;
  --sg-paper-warm: #f4e4c1;
  --sg-ink: #1c312b;
  --sg-ink-soft: #435c54;
  --sg-ink-muted: #6c7f77;

  --sg-vermilion: #d9483b;
  --sg-coral: #ef6f4b;
  --sg-marigold: #f2a922;
  --sg-gold-bright: #ffd15c;
  --sg-pine: #2d7a53;
  --sg-pine-bright: #3c9b6b;
  --sg-cobalt: #2c63b5;

  --sg-border: 2px solid var(--sg-ink);
  --sg-border-heavy: 2.5px solid var(--sg-ink);
  --sg-shadow-pill: 0 3px 0 var(--sg-ink);
  --sg-shadow-chip: 3px 3px 0 var(--sg-ink);
  --sg-shadow-modal: 6px 6px 0 var(--sg-ink);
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

/* Warm Sunset Peripheral Vignette Reminder (low-time / tumble flash) */
.sg-sunset-vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(
    ellipse at center,
    rgba(242, 169, 34, 0) 56%,
    rgba(239, 111, 75, 0.28) 84%,
    rgba(217, 72, 59, 0.56) 100%
  );
  transition: opacity 0.45s ease;
  z-index: 1;
}

.sg-sunset-vignette[data-urgency='warn'] {
  opacity: 0.58;
}

.sg-sunset-vignette[data-urgency='critical'] {
  opacity: 0.92;
}

.sg-sunset-vignette[data-urgency='critical'] {
  @media (prefers-reduced-motion: no-preference) {
    animation: sg-sunset-breathe 1.05s ease-in-out infinite;
  }
}

@keyframes sg-sunset-breathe {
  0%, 100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}

/* Top HUD Row: Auto-fading Points (left), Sunset Clock Dial (center), Minimal Pause + Stage Toast (right) */
.sg-topbar {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: max(12px, env(safe-area-inset-left));
  right: max(12px, env(safe-area-inset-right));
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: start;
  gap: 10px;
  pointer-events: none;
  z-index: 4;
}

/* Auto-Fading Points & Gift Pack Cluster (hidden until points change) */
.sg-points-hud {
  grid-column: 1;
  justify-self: start;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  pointer-events: none;
  transition:
    opacity 0.36s ease,
    transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.sg-points-hud.sg-points-faded {
  opacity: 0;
  transform: translateY(-6px) scale(0.96);
}

.sg-points-hud.sg-points-visible {
  opacity: 1;
  transform: translateY(0) scale(1);
}

.sg-hud-card {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  background: var(--sg-paper);
  border: var(--sg-border);
  border-radius: 14px;
  box-shadow: var(--sg-shadow-pill);
  padding: 5px 11px;
  box-sizing: border-box;
}

.sg-score-block {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sg-score-main {
  display: flex;
  align-items: baseline;
  gap: 7px;
}

.sg-score-value {
  font-family: var(--sg-font-display);
  font-size: 22px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--sg-ink);
}

.sg-combo-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 7px;
  background: var(--sg-marigold);
  border: 1.5px solid var(--sg-ink);
  font-family: var(--sg-font-display);
  font-size: 12px;
  font-weight: 800;
  color: var(--sg-ink);
  font-variant-numeric: tabular-nums;
}

.sg-combo-badge.sg-combo-idle {
  background: var(--sg-paper-warm);
  color: var(--sg-ink-soft);
}

.sg-bar-track {
  width: 100%;
  min-width: 68px;
  height: 4px;
  background: var(--sg-paper-warm);
  border-radius: 999px;
  overflow: hidden;
  border: 1px solid rgba(28, 49, 43, 0.35);
}

.sg-bar-fill {
  height: 100%;
  width: 0%;
  background: var(--sg-pine);
  border-radius: 999px;
}

.sg-capsule-divider {
  width: 1.5px;
  height: 22px;
  background: rgba(28, 49, 43, 0.25);
  border-radius: 999px;
}

.sg-bag-card {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sg-bag-icon-wrap {
  width: 19px;
  height: 19px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sg-bag-icon {
  width: 18px;
  height: 18px;
  display: block;
}

.sg-bag-numbers {
  display: flex;
  flex-direction: column;
  line-height: 1.05;
}

.sg-bag-count-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sg-bag-count {
  font-family: var(--sg-font-display);
  font-size: 16px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--sg-ink);
}

.sg-bag-full-tag {
  padding: 1px 4px;
  border-radius: 5px;
  background: var(--sg-vermilion);
  border: 1.5px solid var(--sg-ink);
  color: var(--sg-paper-bright);
  font-size: 8.5px;
  font-weight: 800;
  letter-spacing: 0.05em;
}

.sg-bag-card.sg-bag-full .sg-bag-count {
  color: var(--sg-vermilion);
}

.sg-delivered-sub {
  font-size: 9.5px;
  font-weight: 700;
  color: var(--sg-ink-soft);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

/* Pickup Burst / Stumble Chip */
.sg-pickup-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  background: var(--sg-paper-bright);
  border: var(--sg-border);
  box-shadow: var(--sg-shadow-chip);
  opacity: 0;
  transform: translateY(-4px) scale(0.92);
  transition: opacity 0.16s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  box-sizing: border-box;
}

.sg-pickup-chip.sg-chip-visible {
  opacity: 1;
  transform: translateY(0) scale(1);
}

.sg-pickup-chip[data-tone='gift'] {
  background: #fdf6e3;
}

.sg-pickup-chip[data-tone='rare'] {
  background: #e1effe;
}

.sg-pickup-chip[data-tone='gold'] {
  background: var(--sg-gold-bright);
}

.sg-pickup-chip[data-tone='stumble'] {
  background: var(--sg-vermilion);
  color: var(--sg-paper-bright);
}

.sg-pickup-points {
  font-family: var(--sg-font-display);
  font-size: 14px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.sg-pickup-star {
  display: inline-flex;
  width: 12px;
  height: 12px;
  color: var(--sg-vermilion);
}

.sg-pickup-chip[data-tone='gold'] .sg-pickup-star {
  color: var(--sg-ink);
}

.sg-pickup-star svg {
  width: 12px;
  height: 12px;
  display: block;
}

.sg-pickup-count {
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(28, 49, 43, 0.14);
  font-size: 10.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

/* Top-Center Sunset Delivery Clock Dial (Core Storybook HUD Anchor) */
.sg-clock-wrap {
  grid-column: 2;
  justify-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  pointer-events: none;
}

.sg-clock-pill {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 112px;
  padding: 5px 13px 6px;
  border-radius: 16px;
  background: var(--sg-paper);
  border: var(--sg-border-heavy);
  box-shadow: var(--sg-shadow-pill);
  color: var(--sg-ink);
  transition: background-color 0.24s ease, color 0.24s ease, transform 0.2s ease;
  box-sizing: border-box;
}

.sg-clock-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
}

.sg-clock-icon {
  width: 24px;
  height: 18px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sg-clock-icon svg {
  width: 24px;
  height: 18px;
  display: block;
}

.sg-clock-time {
  font-family: var(--sg-font-display);
  font-size: 22px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}

.sg-clock-bonus {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--sg-pine);
  border: 1.5px solid var(--sg-ink);
  color: var(--sg-paper-bright);
  font-family: var(--sg-font-display);
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.sg-clock-track {
  margin-top: 4px;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--sg-paper-warm);
  border: 1px solid rgba(28, 49, 43, 0.35);
  overflow: hidden;
}

.sg-clock-fill {
  height: 100%;
  width: 100%;
  background: var(--sg-marigold);
  border-radius: 999px;
  transition: background-color 0.24s ease;
}

.sg-clock-pill[data-urgency='warn'] {
  background: #fde2a8;
  border-color: var(--sg-ink);
}

.sg-clock-pill[data-urgency='warn'] .sg-clock-fill {
  background: var(--sg-coral);
}

.sg-clock-pill[data-urgency='warn'] {
  @media (prefers-reduced-motion: no-preference) {
    animation: sg-clock-warn-pulse 1.25s ease-in-out infinite;
  }
}

.sg-clock-pill[data-urgency='critical'] {
  background: var(--sg-vermilion);
  color: var(--sg-paper-bright);
}

.sg-clock-pill[data-urgency='critical'] .sg-clock-track {
  background: rgba(255, 250, 240, 0.28);
  border-color: rgba(255, 250, 240, 0.55);
}

.sg-clock-pill[data-urgency='critical'] .sg-clock-fill {
  background: var(--sg-gold-bright);
}

.sg-clock-pill[data-urgency='critical'] {
  @media (prefers-reduced-motion: no-preference) {
    animation: sg-clock-critical-pulse 0.95s ease-in-out infinite;
  }
}

@keyframes sg-clock-warn-pulse {
  0%, 100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.04);
  }
}

@keyframes sg-clock-critical-pulse {
  0%, 100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.075);
  }
}

.sg-clock-countdown {
  padding: 2px 10px;
  border-radius: 999px;
  background: var(--sg-paper-bright);
  border: var(--sg-border);
  box-shadow: var(--sg-shadow-chip);
  font-family: var(--sg-font-display);
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--sg-vermilion);
}

/* Top-Right: Subtle Corner Pause Button + Transient Fork Stage Toast */
.sg-cluster-right {
  grid-column: 3;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.sg-stage-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: var(--sg-paper);
  border: var(--sg-border);
  border-radius: 999px;
  box-shadow: var(--sg-shadow-chip);
  padding: 4px 10px;
  opacity: 0;
  transform: translateY(-5px);
  transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.sg-stage-pill.sg-stage-announce {
  opacity: 1;
  transform: translateY(0);
}

.sg-stage-badge {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sg-stage-glyph {
  width: 11px;
  height: 11px;
  display: block;
  border: 1.5px solid var(--sg-ink);
  border-radius: 3px;
}

.sg-stage-badge[data-shape='diamond'] .sg-stage-glyph {
  width: 10px;
  height: 10px;
  transform: rotate(45deg);
}

.sg-stage-badge[data-shape='circle'] .sg-stage-glyph {
  border-radius: 999px;
}

.sg-stage-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.sg-stage-name {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--sg-ink);
}

.sg-stage-mult {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--sg-marigold);
  border: 1px solid var(--sg-ink);
  font-family: var(--sg-font-display);
  font-size: 11px;
  font-weight: 800;
  color: var(--sg-ink);
}

.sg-icon-btn {
  pointer-events: auto;
  cursor: pointer;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border-radius: 999px;
  border: var(--sg-border);
  background: var(--sg-paper);
  box-shadow: var(--sg-shadow-pill);
  color: var(--sg-ink);
  opacity: 0.82;
  transition: opacity 0.16s ease, transform 0.1s ease, background-color 0.14s ease;
  flex-shrink: 0;
}

.sg-icon-btn:hover {
  opacity: 1;
  background: var(--sg-paper-bright);
}

.sg-icon-btn:active {
  transform: translateY(2px);
  box-shadow: 0 1px 0 var(--sg-ink);
}

.sg-icon-btn svg {
  width: 14px;
  height: 14px;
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

/* Single-Slot Top Broadcast Rail (Strictly Above Horizon) */
.sg-top-rail {
  position: absolute;
  top: max(76px, calc(env(safe-area-inset-top) + 64px));
  left: 50%;
  transform: translateX(-50%);
  width: min(410px, calc(100% - 28px));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
  z-index: 3;
}

.sg-broadcast-ribbon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  background: var(--sg-paper-bright);
  border: var(--sg-border);
  box-shadow: var(--sg-shadow-chip);
  overflow: hidden;
  opacity: 0;
  transform: translateY(-6px) scale(0.95);
  transition: opacity 0.18s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
  box-sizing: border-box;
}

.sg-broadcast-ribbon.sg-ribbon-visible {
  opacity: 1;
  transform: translateY(0) scale(1);
}

.sg-broadcast-ribbon[data-tone='delivery'] {
  background: var(--sg-pine);
  color: var(--sg-paper-bright);
}

.sg-broadcast-ribbon[data-tone='warning'] {
  background: var(--sg-marigold);
  color: var(--sg-ink);
}

.sg-ribbon-content {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
}

.sg-ribbon-primary {
  font-family: var(--sg-font-display);
  font-size: 17px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.sg-ribbon-sep {
  opacity: 0.65;
  font-size: 12px;
}

.sg-ribbon-detail {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.sg-ribbon-time {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--sg-paper-bright);
  border: 1.5px solid var(--sg-ink);
  color: var(--sg-pine);
  font-family: var(--sg-font-display);
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.sg-ribbon-combo {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--sg-gold-bright);
  border: 1.5px solid var(--sg-ink);
  font-family: var(--sg-font-display);
  font-size: 12px;
  font-weight: 800;
  color: var(--sg-ink);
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
  width: min(312px, calc(100% - 36px));
  background: var(--sg-paper);
  border: var(--sg-border-heavy);
  border-radius: 16px;
  box-shadow: var(--sg-shadow-modal);
  padding: 10px 16px 11px;
  text-align: center;
  box-sizing: border-box;
  z-index: 4;
}

.sg-wipeout-banner[data-mode='airlift'] {
  background: #fff3e0;
}

.sg-wipeout-title {
  font-family: var(--sg-font-display);
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.02em;
  color: var(--sg-vermilion);
}

.sg-wipeout-sub {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--sg-ink-soft);
  margin: 2px 0 8px;
}

.sg-wipeout-bar {
  height: 6px;
  background: var(--sg-paper-warm);
  border: 1.5px solid var(--sg-ink);
  border-radius: 999px;
  overflow: hidden;
}

.sg-wipeout-fill {
  height: 100%;
  width: 0%;
  background: var(--sg-vermilion);
  border-radius: 999px;
}

.sg-wipeout-banner[data-mode='airlift'] .sg-wipeout-fill {
  background: var(--sg-marigold);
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
  top: max(62px, calc(env(safe-area-inset-top) + 52px));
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
  border-bottom: 1.5px solid rgba(28, 49, 43, 0.2);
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

/* Vibrant Storybook Flat Folk-Tale Modal Overlay (Start / Pause / Sundown) */
.sg-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
    max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  background: rgba(20, 34, 30, 0.42);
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
  border: 1.5px solid var(--sg-ink);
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
  border: var(--sg-border);
  border-radius: 12px;
  box-shadow: 2px 2px 0 var(--sg-ink);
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
  border: var(--sg-border);
  border-radius: 13px;
  box-shadow: 2px 2px 0 var(--sg-ink);
  padding: 8px 9px;
  color: var(--sg-ink);
  transition: transform 0.08s ease, background-color 0.14s ease, box-shadow 0.14s ease;
}

.sg-skier-card:hover {
  background: #fff3d6;
}

.sg-skier-card:active {
  transform: translate(1px, 1px);
  box-shadow: 1px 1px 0 var(--sg-ink);
}

.sg-skier-card[data-selected='true'] {
  background: #fff0c2;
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
  border: 2px solid var(--sg-ink);
  border-radius: 9px;
  background: radial-gradient(circle at 35% 30%, #fffaf0 0%, #f5e2b8 100%);
  box-shadow: 1.5px 1.5px 0 var(--sg-ink);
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
  border: 1.5px solid var(--sg-ink);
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
  border: var(--sg-border);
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
  border-color: var(--sg-ink);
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
  border: var(--sg-border);
  background: var(--sg-paper-bright);
  color: var(--sg-ink);
  box-shadow: 2px 2px 0 var(--sg-ink);
}

.sg-modal-toggle-btn[data-active='true'] {
  color: var(--sg-paper-bright);
  background: var(--sg-cobalt);
}

.sg-controls-box {
  background: var(--sg-paper-bright);
  border: var(--sg-border);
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
  border: 1.5px solid var(--sg-ink);
  font-family: var(--sg-font-mono);
  font-size: 10px;
  font-weight: 700;
  color: var(--sg-ink);
}

.sg-modal-actions {
  display: flex;
  gap: 10px;
}

.sg-cta-btn {
  flex: 1;
  cursor: pointer;
  appearance: none;
  font-family: var(--sg-font-display);
  font-size: 18px;
  font-weight: 800;
  padding: 11px 16px;
  border-radius: 12px;
  border: var(--sg-border-heavy);
  box-shadow: 0 4px 0 var(--sg-ink);
  transition: transform 0.08s ease, box-shadow 0.08s ease;
}

.sg-cta-btn:active {
  transform: translateY(2px);
  box-shadow: 0 2px 0 var(--sg-ink);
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
  .sg-hud-card {
    padding: 4px 8px;
    gap: 7px;
  }

  .sg-score-value {
    font-size: 18px;
  }

  .sg-delivered-sub {
    display: none;
  }

  .sg-clock-pill {
    min-width: 96px;
    padding: 4px 10px 5px;
  }

  .sg-clock-time {
    font-size: 19px;
  }

  .sg-stage-pill {
    display: none;
  }

  .sg-stage-pill.sg-stage-announce {
    display: inline-flex;
  }

  .sg-top-rail {
    top: max(66px, calc(env(safe-area-inset-top) + 56px));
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
