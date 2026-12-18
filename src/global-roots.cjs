'use strict';

const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

function execCapture(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: opts.timeout ?? 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      shell: process.platform === 'win32',
    }).trim();
  } catch {
    return '';
  }
}

function addRoot(list, candidate) {
  if (!candidate) return;
  const abs = path.resolve(candidate);
  if (!fs.existsSync(abs)) return;
  let real = abs;
  try {
    real = fs.realpathSync(abs);
  } catch {
    // keep unresolved path
  }
  if (list.some((entry) => entry.path === abs || entry.real === real)) return;
  list.push({ path: abs, real });
}

/// Agent:::getGlobalRoots 收集 npm 与 pnpm 全局 node_modules 候选根目录
function getGlobalRoots() {
  const entries = [];
  const envOverride = process.env.ESCMD_GLOBAL_ROOTS;
  if (envOverride) {
    for (const p of envOverride.split(path.delimiter)) addRoot(entries, p);
    return entries.map((entry) => entry.path);
  }
  for (const p of (process.env.NODE_PATH || '').split(path.delimiter)) addRoot(entries, p);

  const npmRoot = execCapture('npm', ['root', '-g']);
  addRoot(entries, npmRoot);

  const pnpmRoot = execCapture('pnpm', ['root', '-g']);
  if (pnpmRoot) {
    addRoot(entries, path.join(pnpmRoot, 'node_modules'));
    try {
      for (const name of fs.readdirSync(pnpmRoot)) {
        const entry = path.join(pnpmRoot, name);
        let stat;
        try {
          stat = fs.statSync(entry);
        } catch {
          continue;
        }
        if (!stat.isDirectory()) continue;
        addRoot(entries, path.join(entry, 'node_modules'));
        addRoot(entries, path.join(entry, 'node_modules', '.pnpm', 'node_modules'));
      }
    } catch {
      // pnpm global root unreadable: ignore
    }
  }
  return entries.map((entry) => entry.path);
}

function makeRequire(root) {
  return createRequire(path.join(root, '__escmd_resolve__.cjs'));
}

/// Agent:::resolveFromRoots 在候选全局根中查找可解析的模块
function resolveFromRoots(spec, roots) {
  for (const root of roots) {
    try {
      const resolved = makeRequire(root).resolve(spec);
      return { root, resolved };
    } catch {
      // try next root
    }
  }
  return null;
}

/// Agent:::loadFromRoots 从候选全局根加载模块并返回其导出
function loadFromRoots(spec, roots) {
  let lastError;
  for (const root of roots) {
    try {
      return { root, value: makeRequire(root)(spec) };
    } catch (error) {
      lastError = error;
    }
  }
  const error = new Error(
    lastError ? lastError.message : `Cannot find module '${spec}' in global roots`,
  );
  error.cause = lastError;
  throw error;
}

/// Agent:::mainExport 取模块的主导出（CJS module.exports / ESM default 否则 namespace）
function mainExport(mod) {
  if (mod && typeof mod === 'object' && mod[Symbol.toStringTag] === 'Module') {
    if (Object.prototype.hasOwnProperty.call(mod, 'default')) return mod.default;
    return mod;
  }
  return mod;
}

module.exports = {
  execCapture,
  getGlobalRoots,
  resolveFromRoots,
  loadFromRoots,
  mainExport,
};
