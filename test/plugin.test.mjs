import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  runPlugin,
  parseNpmSpec,
  isValidIdentifier,
  looksLikeFile,
} = require('../src/plugin.cjs');
const {
  detectPackageManager,
  globalInstallArgs,
} = require('../src/package-manager.cjs');
const { NonInteractiveError } = require('../src/confirm.cjs');

function withHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'escmd-plugin-'));
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => fs.rmSync(home, { recursive: true, force: true }));
}

function readConfig(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
}

test('local file in ~/.escmd registers under plugins without installing', () => withHome(async (home) => {
  fs.writeFileSync(path.join(home, 'mytools.js'), 'module.exports = { hi: 1 };\n');
  const result = await runPlugin({
    packageArg: 'mytools.js',
    alias: 'myTool',
    home,
    resolve: () => { throw new Error('should not resolve npm'); },
    detectPM: () => { throw new Error('should not detect pm'); },
  });
  assert.equal(result.code, 0, result.err.join('\n'));
  assert.equal(readConfig(home).plugins.myTool, 'mytools.js');
  assert.ok(result.out.some((line) => line.includes('本地文件')));
}));

test('local file outside ~/.escmd is rejected', () => withHome(async (home) => {
  const outside = path.join(home, '..', `escmd-outside-${process.pid}.js`);
  fs.writeFileSync(outside, 'module.exports = {};\n');
  try {
    const result = await runPlugin({ packageArg: outside, alias: 'evil', home });
    assert.equal(result.code, 1);
    assert.ok(result.err.some((e) => e.includes('找不到')));
    assert.equal(fs.existsSync(path.join(home, 'config.json')), false);
  } finally {
    fs.rmSync(outside, { force: true });
  }
}));

test('already installed npm package is registered without installing', () => withHome(async (home) => {
  const result = await runPlugin({
    packageArg: 'es-toolkit',
    alias: 'toolkit',
    home,
    resolve: (name) => name === 'es-toolkit',
    detectPM: () => { throw new Error('should not detect pm'); },
    runInstall: () => { throw new Error('should not install'); },
  });
  assert.equal(result.code, 0, result.err.join('\n'));
  assert.equal(readConfig(home).globals.toolkit, 'es-toolkit');
  assert.ok(result.out.some((line) => line.includes('已全局安装')));
}));

test('missing npm package asks y/n, installs with pnpm and registers', () => withHome(async (home) => {
  let installed = false;
  const calls = [];
  const questions = [];
  const result = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => installed,
    detectPM: () => 'pnpm',
    confirm: async (q) => { questions.push(q); return true; },
    runInstall: (pm, spec) => { calls.push([pm, spec]); installed = true; },
  });
  assert.equal(result.code, 0, result.err.join('\n'));
  assert.equal(questions.length, 1);
  assert.ok(questions[0].includes('y/N') === false);
  assert.ok(questions[0].includes('是否使用 pnpm 全局安装'));
  assert.deepEqual(calls, [['pnpm', 'fake-pkg']]);
  assert.equal(readConfig(home).globals.fakePkg, 'fake-pkg');
  assert.ok(result.out.some((line) => line.includes('已自动全局安装')));
}));

test('declining install confirmation cancels without changes', () => withHome(async (home) => {
  let installCalled = false;
  const result = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => false,
    detectPM: () => 'pnpm',
    confirm: async () => false,
    runInstall: () => { installCalled = true; },
  });
  assert.equal(result.code, 1);
  assert.equal(installCalled, false);
  assert.ok(result.err.some((e) => e.includes('已取消')));
  assert.equal(fs.existsSync(path.join(home, 'config.json')), false);
}));

test('no package manager available fails before asking', () => withHome(async (home) => {
  let asked = false;
  const result = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => false,
    detectPM: () => null,
    confirm: async () => { asked = true; return true; },
    runInstall: () => { throw new Error('should not install'); },
  });
  assert.equal(result.code, 1);
  assert.equal(asked, false);
  assert.ok(result.err.some((e) => e.includes('未找到可用的全局包管理器')));
}));

test('non-interactive install confirmation is refused', () => withHome(async (home) => {
  const result = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => false,
    detectPM: () => 'npm',
    confirm: async () => { throw new NonInteractiveError(); },
    runInstall: () => { throw new Error('should not install'); },
  });
  assert.equal(result.code, 1);
  assert.ok(result.err.some((e) => e.includes('不是交互式终端')));
}));

test('installer failure or unresolved after install does not write config', () => withHome(async (home) => {
  const failed = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => false,
    detectPM: () => 'pnpm',
    confirm: async () => true,
    runInstall: () => { throw new Error('network down'); },
  });
  assert.equal(failed.code, 1);
  assert.ok(failed.err.some((e) => e.includes('全局安装 fake-pkg 失败')));
  assert.equal(fs.existsSync(path.join(home, 'config.json')), false);

  const stillMissing = await runPlugin({
    packageArg: 'fake-pkg',
    alias: 'fakePkg',
    home,
    resolve: () => false,
    detectPM: () => 'npm',
    confirm: async () => true,
    runInstall: () => {},
  });
  assert.equal(stillMissing.code, 1);
  assert.ok(stillMissing.err.some((e) => e.includes('无法在全局根中解析')));
  assert.equal(fs.existsSync(path.join(home, 'config.json')), false);
}));

test('alias conflicts are rejected without writing config', () => withHome(async (home) => {
  const cases = [
    ['console', '冲突'],
    ['es', 'es-toolkit'],
    ['123bad', '非法'],
    ['class', '保留字'],
  ];
  for (const [alias, expected] of cases) {
    const result = await runPlugin({ packageArg: 'es-toolkit', alias, home, resolve: () => true });
    assert.equal(result.code, 1, `alias ${alias} should fail`);
    assert.ok(result.err.some((e) => e.includes(expected)), `${alias}: ${result.err.join(';')}`);
  }
  assert.equal(fs.existsSync(path.join(home, 'config.json')), false);
}));

test('existing alias with same target is idempotent, different target conflicts', () => withHome(async (home) => {
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    globals: { x: 'es-toolkit' },
  }, null, 2));
  const same = await runPlugin({ packageArg: 'es-toolkit', alias: 'x', home, resolve: () => true });
  assert.equal(same.code, 0);
  assert.ok(same.out.some((line) => line.includes('无需更改')));

  const different = await runPlugin({ packageArg: 'dayjs', alias: 'x', home, resolve: () => true });
  assert.equal(different.code, 1);
  assert.ok(different.err.some((e) => e.includes('名称冲突')));
  assert.equal(readConfig(home).globals.x, 'es-toolkit');
}));

test('invalid config.json is refused and other fields are preserved', () => withHome(async (home) => {
  fs.writeFileSync(path.join(home, 'config.json'), '{bad');
  const bad = await runPlugin({ packageArg: 'es-toolkit', alias: 'y', home, resolve: () => true });
  assert.equal(bad.code, 1);
  assert.ok(bad.err.some((e) => e.includes('无法解析')));

  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ other: 1, globals: {} }));
  const ok = await runPlugin({ packageArg: 'es-toolkit', alias: 'y', home, resolve: () => true });
  assert.equal(ok.code, 0);
  assert.equal(readConfig(home).other, 1);
  assert.equal(readConfig(home).globals.y, 'es-toolkit');
}));

test('npm spec and identifier helpers', () => {
  assert.deepEqual(parseNpmSpec('dayjs'), { name: 'dayjs', version: null, spec: 'dayjs' });
  assert.deepEqual(parseNpmSpec('@scope/pkg@1.2.3'), {
    name: '@scope/pkg', version: '1.2.3', spec: '@scope/pkg@1.2.3',
  });
  assert.equal(parseNpmSpec('-g'), null);
  assert.equal(parseNpmSpec('a b'), null);
  assert.equal(parseNpmSpec('../x'), null);
  assert.equal(parseNpmSpec('a/b'), null);
  assert.equal(parseNpmSpec('@scope'), null);
  assert.equal(isValidIdentifier('foo_1$'), true);
  assert.equal(isValidIdentifier('class'), false);
  assert.equal(isValidIdentifier('1abc'), false);
  assert.equal(looksLikeFile('mytools.js'), true);
  assert.equal(looksLikeFile('./mytools.js'), true);
  assert.equal(looksLikeFile('dayjs'), false);
  assert.equal(looksLikeFile('@scope/pkg'), false);
});

test('package manager detection prefers pnpm, falls back to npm, never yarn', () => {
  const calls = [];
  const pnpmFirst = detectPackageManager((cmd) => {
    calls.push(cmd);
    if (cmd === 'pnpm') return '12.0.0';
    throw new Error('no');
  });
  assert.equal(pnpmFirst, 'pnpm');

  const calls2 = [];
  const npmFallback = detectPackageManager((cmd) => {
    calls2.push(cmd);
    if (cmd === 'npm') return '10.0.0';
    throw new Error('no');
  });
  assert.equal(npmFallback, 'npm');
  assert.deepEqual(calls2, ['pnpm', 'npm']);
  assert.equal(calls.includes('yarn'), false);
  assert.equal(calls2.includes('yarn'), false);

  const none = detectPackageManager(() => { throw new Error('no'); });
  assert.equal(none, null);

  assert.deepEqual(globalInstallArgs('pnpm', 'dayjs'), ['add', '-g', 'dayjs']);
  assert.deepEqual(globalInstallArgs('npm', 'dayjs'), ['install', '-g', 'dayjs']);
});
