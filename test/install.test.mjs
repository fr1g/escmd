import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../src/install-core.cjs');
const { askYesNo, NonInteractiveError } = require('../src/confirm.cjs');

test('bin dir, shim path and shell rc selection', () => {
  assert.equal(core.getBinDir({ platform: 'darwin', homedir: '/Users/x' }), '/Users/x/.local/bin');
  assert.equal(
    core.getBinDir({ platform: 'linux', homedir: '/home/x' }),
    '/home/x/.local/bin',
  );
  assert.equal(
    core.getBinDir({
      platform: 'win32',
      homedir: '/Users/x',
      env: { LOCALAPPDATA: '/Users/x/AppData/Local' },
    }),
    path.join('/Users/x/AppData/Local', 'escmd', 'bin'),
  );
  assert.equal(core.getShimPath('/bin-dir', 'darwin'), path.join('/bin-dir', 'es'));
  assert.equal(core.getShimPath('/bin-dir', 'win32'), path.join('/bin-dir', 'es.cmd'));

  assert.deepEqual(
    core.selectShellRc({ platform: 'darwin', env: { SHELL: '/bin/zsh' }, homedir: '/Users/x' }),
    { rcPath: '/Users/x/.zshrc', shell: 'zsh' },
  );
  assert.deepEqual(
    core.selectShellRc({ platform: 'linux', env: { SHELL: '/bin/bash' }, homedir: '/home/x' }),
    { rcPath: '/home/x/.bashrc', shell: 'bash' },
  );
  assert.deepEqual(
    core.selectShellRc({ platform: 'darwin', env: { SHELL: '/opt/homebrew/bin/fish' }, homedir: '/Users/x' }),
    { rcPath: '/Users/x/.config/fish/config.fish', shell: 'fish' },
  );
  assert.deepEqual(
    core.selectShellRc({ platform: 'linux', env: { SHELL: '/bin/sh' }, homedir: '/home/x' }),
    { rcPath: '/home/x/.profile', shell: 'sh' },
  );
  assert.equal(core.selectShellRc({ platform: 'win32', env: {}, homedir: '/Users/x' }), null);
});

test('path block rendering and idempotent upsert/remove', () => {
  const block = core.renderPathBlock('/Users/x/.local/bin', { shell: 'zsh', homedir: '/Users/x' });
  assert.ok(block.includes(core.START_MARKER));
  assert.ok(block.includes(core.END_MARKER));
  assert.ok(block.includes('$HOME/.local/bin'));
  assert.ok(block.includes('case ":$PATH:" in'));

  const fish = core.renderPathBlock('/Users/x/.local/bin', { shell: 'fish', homedir: '/Users/x' });
  assert.ok(fish.includes('fish_add_path -m "$HOME/.local/bin"'));

  const first = core.upsertBlock('', block);
  assert.equal(first.changed, true);
  const second = core.upsertBlock(first.content, block);
  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
  assert.equal((second.content.match(/>>> escmd >>>/g) || []).length, 1);

  const appended = core.upsertBlock('export FOO=1\n', block);
  assert.match(appended.content, /export FOO=1\n\n# >>> escmd >>>/);

  const otherBlock = core.renderPathBlock('/opt/other/bin', { shell: 'bash', homedir: '/Users/x' });
  const replaced = core.upsertBlock(appended.content, otherBlock);
  assert.equal(replaced.changed, true);
  assert.equal((replaced.content.match(/>>> escmd >>>/g) || []).length, 1);
  assert.ok(replaced.content.includes(otherBlock));

  const removed = core.removeBlock(appended.content);
  assert.equal(removed.changed, true);
  assert.equal(removed.content.includes(core.START_MARKER), false);
  assert.match(removed.content, /^export FOO=1\n$/);
});

test('shim generation and target extraction', () => {
  const entry = '/Users/x/Documents/_private/escmd/bin/es.js';
  const posix = core.buildPosixShim(entry);
  assert.ok(posix.startsWith('#!/bin/sh\n'));
  assert.ok(posix.includes(core.SHIM_MARKER_POSIX));
  assert.ok(posix.includes('exec node'));
  assert.ok(posix.includes('"$@"'));
  assert.equal(core.extractShimTarget(posix), entry);

  const quoted = core.buildPosixShim("/Users/x/it's/escmd/bin/es.js");
  assert.equal(core.extractShimTarget(quoted), "/Users/x/it's/escmd/bin/es.js");

  const win = core.buildWindowsShim('C:\\Users\\x\\escmd\\bin\\es.js');
  assert.ok(win.includes('@echo off'));
  assert.ok(win.includes(core.SHIM_MARKER_WIN));
  assert.ok(win.includes('%*'));
  assert.equal(core.extractShimTarget(win), 'C:\\Users\\x\\escmd\\bin\\es.js');
});

test('windows PATH update commands prepend/remove the bin dir', () => {
  const add = core.buildWindowsPathArgs('C:\\Users\\x\\AppData\\Local\\escmd\\bin');
  assert.equal(add.command, 'powershell.exe');
  const addScript = add.args[add.args.length - 1];
  assert.ok(addScript.includes("C:\\Users\\x\\AppData\\Local\\escmd\\bin"));
  assert.ok(addScript.includes('SetEnvironmentVariable'));
  assert.ok(addScript.includes('+ $parts'));

  const rm = core.buildWindowsPathArgs('C:\\Users\\x\\AppData\\Local\\escmd\\bin', { remove: true });
  const rmScript = rm.args[rm.args.length - 1];
  assert.ok(rmScript.includes('SetEnvironmentVariable'));
  assert.ok(!rmScript.includes('+ $parts'));
});

function fakeInput(text) {
  const stream = new PassThrough();
  stream.isTTY = true;
  stream.end(text);
  return stream;
}

test('askYesNo uses y/N semantics and refuses non-TTY', async () => {
  const out = new PassThrough();
  assert.equal(await askYesNo('Q?', { input: fakeInput('y\n'), output: out }), true);
  assert.equal(await askYesNo('Q?', { input: fakeInput('YES\n'), output: out }), true);
  assert.equal(await askYesNo('Q?', { input: fakeInput('n\n'), output: out }), false);
  assert.equal(await askYesNo('Q?', { input: fakeInput('\n'), output: out }), false);
  assert.equal(await askYesNo('Q?', { input: fakeInput('maybe\n'), output: out }), false);

  const nonTTY = new PassThrough();
  await assert.rejects(
    () => askYesNo('Q?', { input: nonTTY, output: out }),
    (error) => error instanceof NonInteractiveError && error.code === 'ESCMD_NON_TTY',
  );
  assert.equal(await askYesNo('Q?', { input: nonTTY, output: out, assumeYes: true }), true);
});
