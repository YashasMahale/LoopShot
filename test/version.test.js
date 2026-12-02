// The app's version numbers live in a few places; this keeps them in step.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('app version numbers match everywhere', () => {
  const gradle = read('android/app/build.gradle');
  const code = Number(gradle.match(/versionCode (\d+)/)[1]);
  const name = gradle.match(/versionName "([^"]+)"/)[1];
  const config = read('public/js/config.js');
  assert.equal(Number(config.match(/LOOPSHOT_BUILD = (\d+)/)[1]), code, 'LOOPSHOT_BUILD in public/js/config.js');
  assert.equal(config.match(/LOOPSHOT_VERSION = '([^']+)'/)[1], name, 'LOOPSHOT_VERSION in public/js/config.js');
  assert.equal(JSON.parse(read('package.json')).version, name, 'version in package.json');
  assert.ok(read('public/index.html').includes(`v${name}<`), 'version label in public/index.html');
});

test('update settings never point past the current build', () => {
  const { GAME_CONFIG } = require('../api/game-config');
  const code = Number(read('android/app/build.gradle').match(/versionCode (\d+)/)[1]);
  const a = GAME_CONFIG.app.android;
  assert.ok(a.latestVersionCode <= code, 'latestVersionCode is higher than the newest build');
  assert.ok(a.minVersionCode <= a.latestVersionCode, 'minVersionCode is higher than latestVersionCode');
});
