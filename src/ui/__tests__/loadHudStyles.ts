import fs from 'node:fs';
import path from 'node:path';

const STYLES_DIR = path.resolve(__dirname, '../styles');
const STYLE_FILES = [
  'tokens.css',
  'hud.css',
  'cover-menu.css',
  'overlays.css',
  'dev-panel.css',
] as const;

export const HUD_STYLES = STYLE_FILES.map((file) =>
  fs.readFileSync(path.join(STYLES_DIR, file), 'utf8'),
).join('\n');
