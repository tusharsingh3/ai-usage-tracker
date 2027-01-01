// scripts/package.mjs — Builds a clean Chrome Web Store zip archive excluding
// development, git, docs, tests, and CI files.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, cpSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const distDir = join(root, 'dist');
const stageDir = join(distDir, 'stage');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const zipPath = join(distDir, `ai-usage-tracker-v${manifest.version}.zip`);

const RUNTIME_ENTRIES = [
  'manifest.json',
  'shared.js',
  'providers.js',
  'background.js',
  'content.js',
  'content_github.js',
  'content_openai.js',
  'popup.html',
  'popup.js',
  'options.html',
  'options.js',
  'fonts',
  'icons',
  'LICENSE',
];

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
if (existsSync(zipPath)) rmSync(zipPath);

for (const entry of RUNTIME_ENTRIES) {
  const src = join(root, entry);
  if (!existsSync(src)) {
    throw new Error(`Missing required runtime entry for package: ${entry}`);
  }
  cpSync(src, join(stageDir, entry), { recursive: true });
}

execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir });
rmSync(stageDir, { recursive: true, force: true });

console.log(`Packaged clean extension archive: ${zipPath}`);
