const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

describe('manifest & packaging integrity', () => {
  it('keeps manifest.json version aligned with package.json', () => {
    assert.equal(manifest.version, pkg.version);
  });

  it('references only existing files in manifest.json', () => {
    const files = [
      manifest.background?.service_worker,
      manifest.options_ui?.page,
      manifest.action?.default_popup,
      ...Object.values(manifest.icons || {}),
      ...Object.values(manifest.action?.default_icon || {}),
      ...(manifest.content_scripts || []).flatMap((cs) => cs.js || []),
    ].filter(Boolean);

    for (const rel of files) {
      assert.ok(fs.existsSync(path.join(root, rel)), `Missing manifest file: ${rel}`);
    }
  });
});
