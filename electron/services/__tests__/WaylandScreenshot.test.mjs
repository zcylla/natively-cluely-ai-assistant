import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { captureLinuxScreenshot } = require('../../../dist-electron/electron/ScreenshotHelper.js');

async function withTools(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-wayland-capture-'));
  const before = { PATH: process.env.PATH, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, NATIVELY_CAPTURE_TEST_ARGS: process.env.NATIVELY_CAPTURE_TEST_ARGS };
  fs.writeFileSync(path.join(dir, 'grim'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$NATIVELY_CAPTURE_TEST_ARGS"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'slurp'), '#!/bin/sh\nprintf "10,20 640x480\\n"\n', { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${before.PATH}`;
  process.env.WAYLAND_DISPLAY = 'wayland-test';
  process.env.NATIVELY_CAPTURE_TEST_ARGS = path.join(dir, 'args');
  try {
    await run(dir);
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Wayland full-screen capture passes the destination literally to grim', () => withTools(async dir => {
  const output = path.join(dir, 'screen "quotes" $(touch injected).png');
  await captureLinuxScreenshot(output, false, { x: -1920, y: 0, width: 1920, height: 1080 });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'args'), 'utf8').trimEnd().split('\n'), ['-g', '-1920,0 1920x1080', output]);
  assert.equal(fs.existsSync(path.join(dir, 'injected')), false);
}));

test('full-screen capture requires a target monitor instead of capturing every screen', () => withTools(async dir => {
  await assert.rejects(captureLinuxScreenshot(path.join(dir, 'all.png'), false), /target display/);
  await assert.rejects(captureLinuxScreenshot(path.join(dir, 'empty.png'), false, { x: 0, y: 0, width: 0, height: 1080 }), /target display/);
  assert.equal(fs.existsSync(path.join(dir, 'args')), false);
}));

test('Wayland region capture passes slurp geometry to grim', () => withTools(async dir => {
  const output = path.join(dir, 'region.png');
  await captureLinuxScreenshot(output, true);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'args'), 'utf8').trimEnd().split('\n'), ['-g', '10,20 640x480', output]);
}));

test('cancelled selection does not capture the whole screen', () => withTools(async dir => {
  fs.writeFileSync(path.join(dir, 'slurp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await assert.rejects(captureLinuxScreenshot(path.join(dir, 'cancelled.png'), true));
  assert.equal(fs.existsSync(path.join(dir, 'args')), false);
}));
