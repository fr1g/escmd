import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { load, formatReport, camelCaseName } = require('../src/loader.cjs');
const { getGlobalRoots, mainExport } = require('../src/global-roots.cjs');

function makeHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'escmd-loader-'));
}

function withHome(fn) {
  const home = makeHome();
  try {
    return fn(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const realRoots = getGlobalRoots();

test('es-toolkit is injected as global es and _ is not injected', () => {
  withHome((home) => {
    const target = {};
    const report = load({ home: path.join(home, 'missing'), roots: realRoots, target });
    assert.equal(report.esToolkit, true);
    assert.equal(typeof target.es, 'object');
    assert.equal(typeof target.es.chunk, 'function');
    assert.equal(typeof target.es.util.hash, 'function');
    assert.equal('_' in target, false);
    assert.ok(formatReport(report).includes('es-toolkit: ok (es)'));
  });
});

test('missing es-toolkit warns but does not fail', () => {
  withHome((home) => {
    const report = load({ home, roots: [], target: {} });
    assert.equal(report.esToolkit, false);
    assert.equal(report.ok, true);
    assert.ok(report.warnings.some((w) => w.includes('es-toolkit not found')));
  });
});

test('user modules inject named exports, default object keys and camelCase default', () => {
  withHome((home) => {
    fs.writeFileSync(path.join(home, 'mytools.cjs'), "module.exports = { greet: () => 'hi', answer: 42 };\n");
    fs.writeFileSync(path.join(home, 'fn-tool.js'), 'module.exports = function fnTool() {};\n');
    fs.writeFileSync(path.join(home, 'esm.mjs'), 'export const esmFoo = 1;\nexport default { defKey: 2 };\n');
    const target = {};
    const report = load({ home, roots: realRoots, target });
    assert.equal(report.ok, true, report.errors.join('\n'));
    assert.equal(typeof target.greet, 'function');
    assert.equal(target.answer, 42);
    assert.equal(typeof target.fnTool, 'function');
    assert.equal(target.esmFoo, 1);
    assert.equal(target.defKey, 2);
    assert.equal(report.modules.length, 3);
    // ESM main export is default
    const esm = require(path.join(home, 'esm.mjs'));
    assert.deepEqual(mainExport(esm), { defKey: 2 });
    assert.equal(camelCaseName('my-tools.js'), 'myTools');
  });
});

test('existing globals are skipped with warnings', () => {
  withHome((home) => {
    fs.writeFileSync(
      path.join(home, 'conflict.js'),
      "module.exports = { console: 1, toString: 2, uniqueName: 3 };\n",
    );
    const target = { console: { original: true }, toString: 'keep' };
    const report = load({ home, roots: realRoots, target });
    assert.equal(report.ok, true);
    assert.equal(target.console.original, true);
    assert.equal(target.toString, 'keep');
    assert.equal(target.uniqueName, 3);
    assert.ok(report.warnings.some((w) => w.includes('skip console')));
    assert.ok(report.warnings.some((w) => w.includes('skip toString')));
  });
});

test('config globals and plugins inject main exports', () => {
  withHome((home) => {
    fs.writeFileSync(path.join(home, 'mytools.cjs'), "module.exports = { greet: () => 'hi', answer: 42 };\n");
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({
        globals: { alias: 'es-toolkit' },
        plugins: { myTool: 'mytools.cjs' },
      }, null, 2),
    );
    const target = {};
    const report = load({ home, roots: realRoots, target });
    assert.equal(report.ok, true, report.errors.join('\n'));
    assert.equal(typeof target.alias.chunk, 'function');
    assert.equal(typeof target.greet, 'function');
    assert.equal(typeof target.myTool.greet, 'function');
    assert.equal(target.myTool.answer, 42);
    assert.equal(report.packages[0].ok, true);
    assert.equal(report.plugins[0].ok, true);
    assert.ok(formatReport(report).includes('packages: 1'));
    assert.ok(formatReport(report).includes('plugins: 1'));
  });
});

test('missing home is fine and invalid config.json is reported', () => {
  withHome((home) => {
    const okReport = load({ home: path.join(home, 'missing'), roots: realRoots, target: {} });
    assert.equal(okReport.ok, true);
    assert.equal(okReport.errors.length, 0);

    fs.writeFileSync(path.join(home, 'config.json'), '{ bad json');
    const badReport = load({ home, roots: realRoots, target: {} });
    assert.equal(badReport.ok, false);
    assert.ok(badReport.errors.some((e) => e.includes('invalid config.json')));
  });
});

test('a broken module does not block other modules', () => {
  withHome((home) => {
    fs.writeFileSync(path.join(home, 'bad.js'), 'module.exports = {\n');
    fs.writeFileSync(path.join(home, 'good.js'), 'module.exports = { goodName: 1 };\n');
    const target = {};
    const report = load({ home, roots: realRoots, target });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.includes('failed to load bad.js')));
    assert.equal(target.goodName, 1);
  });
});

test('plugin file path escaping home is rejected', () => {
  withHome((home) => {
    const outside = path.join(home, '..', `escmd-outside-${process.pid}.js`);
    fs.writeFileSync(outside, 'module.exports = { x: 1 };\n');
    try {
      fs.mkdirSync(path.join(home, 'inner'), { recursive: true });
      fs.writeFileSync(
        path.join(home, 'inner', 'config.json'),
        JSON.stringify({ plugins: { escaped: outside } }),
      );
      const report = load({ home: path.join(home, 'inner'), roots: realRoots, target: {} });
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.includes('file must be inside')));
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });
});

test('ESCMD_GLOBAL_ROOTS overrides global roots', () => {
  const dir = makeHome();
  const previous = process.env.ESCMD_GLOBAL_ROOTS;
  try {
    process.env.ESCMD_GLOBAL_ROOTS = dir;
    assert.deepEqual(getGlobalRoots(), [dir]);
  } finally {
    if (previous === undefined) delete process.env.ESCMD_GLOBAL_ROOTS;
    else process.env.ESCMD_GLOBAL_ROOTS = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
