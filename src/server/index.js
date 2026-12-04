// Starts the server. In production it also serves the built app (npm run build makes src/dist).
//   PORT       (default 3000)
//   VTT_DATA   folder for the database and asset files (default: data/ next to src/)
//   ANTHROPIC_API_KEY   turns on AI import (Module Editor, Import text…); without it AI import is off
//   VTT_AI_MONTHLY_USD  the most AI import may spend in a month, for the whole server (default 10)
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`SimpleVTT needs Node 22.13 or later (for node:sqlite). You have ${process.version}.`);
  process.exit(1);
}

const { createApp } = await import('./app.js');
const SRC = join(fileURLToPath(import.meta.url), '..', '..');
const data = process.env.VTT_DATA || join(SRC, '..', 'data');
const dist = join(SRC, 'dist');
const port = Number(process.env.PORT) || 3000;

createApp({ dbPath: join(data, 'vtt.db'), assetDir: join(data, 'assets'), staticDir: existsSync(dist) && process.env.VTT_DEV !== '1' ? dist : null })
  .listen(port, () => console.log(`SimpleVTT server at http://localhost:${port}/`));
