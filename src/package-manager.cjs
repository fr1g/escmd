'use strict';

const { execFileSync } = require('node:child_process');

function defaultRunner(cmd, args, opts = {}) {
  const options = {
    encoding: 'utf8',
    stdio: opts.stdio ?? ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: process.platform === 'win32',
  };
  if (opts.timeout !== undefined) options.timeout = opts.timeout;
  return execFileSync(cmd, args, options);
}

/// Agent:::detectPackageManager 探测全局包管理器：pnpm 优先，其次 npm，永不使用 yarn
function detectPackageManager(runner = defaultRunner) {
  for (const pm of ['pnpm', 'npm']) {
    try {
      const out = runner(pm, ['--version'], { timeout: 8000 });
      if (String(out).trim()) return pm;
    } catch {
      // try next package manager
    }
  }
  return null;
}

/// Agent:::globalInstallArgs 生成全局安装参数
function globalInstallArgs(pm, spec) {
  if (pm === 'pnpm') return ['add', '-g', spec];
  return ['install', '-g', spec];
}

/// Agent:::runGlobalInstall 执行全局安装（交互输出透传）
function runGlobalInstall(pm, spec, opts = {}) {
  const runner = opts.runner || defaultRunner;
  return runner(pm, globalInstallArgs(pm, spec), { stdio: 'inherit' });
}

module.exports = {
  defaultRunner,
  detectPackageManager,
  globalInstallArgs,
  runGlobalInstall,
};
