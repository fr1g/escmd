#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const requireCjs = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')).version;

const { getGlobalRoots } = requireCjs('../src/global-roots.cjs');
const { load, formatReport, resolveHome } = requireCjs('../src/loader.cjs');
const { getHelpText } = requireCjs('../src/cli-help.cjs');
const { runPlugin } = requireCjs('../src/plugin.cjs');

/// Agent:::buildNodePath 合并现有 NODE_PATH 与全局根目录
function buildNodePath() {
  const existing = (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean);
  let roots = [];
  try {
    roots = getGlobalRoots();
  } catch {
    roots = [];
  }
  const all = [];
  for (const entry of [...existing, ...roots]) {
    if (entry && !all.includes(entry)) all.push(entry);
  }
  return all.join(path.delimiter);
}

/// Agent:::main es 命令入口分发
async function main() {
  const args = process.argv.slice(2);
  const first = args[0];

  if (first === 'help' || (args.length === 1 && first === '--help')) {
    process.stdout.write(getHelpText());
    process.exit(0);
  }

  if (first === 'reload') {
    if (args.length > 1) {
      process.stderr.write('[ES] 用法: es reload\n');
      process.exit(1);
    }
    const report = load();
    process.stdout.write(`${formatReport(report)}\n`);
    for (const warning of report.warnings) process.stderr.write(`${warning}\n`);
    for (const error of report.errors) process.stderr.write(`${error}\n`);
    process.exit(report.ok ? 0 : 1);
  }

  if (first === 'path') {
    if (args.length > 1) {
      process.stderr.write('[ES] 用法: es path\n');
      process.exit(1);
    }
    const home = resolveHome();
    try {
      fs.mkdirSync(home, { recursive: true });
    } catch (error) {
      process.stderr.write(`[ES] 创建目录失败: ${error.message}\n`);
      process.exit(1);
    }
    process.stdout.write(`${home}\n`);
    let command;
    let commandArgs;
    if (process.platform === 'darwin') {
      command = 'open';
      commandArgs = [home];
    } else if (process.platform === 'win32') {
      command = 'explorer.exe';
      commandArgs = [home];
    } else {
      command = 'xdg-open';
      commandArgs = [home];
    }
    const opened = spawnSync(command, commandArgs, { stdio: 'ignore' });
    if (opened.error) {
      process.stderr.write(`[ES] 无法打开目录 ${home}: ${opened.error.message}\n`);
      process.exit(1);
    }
    if (process.platform !== 'win32' && typeof opened.status === 'number' && opened.status !== 0) {
      process.stderr.write(`[ES] 无法打开目录 ${home}: ${command} 退出码 ${opened.status}\n`);
      process.exit(1);
    }
    process.exit(0);
  }

  if (first === 'plugin') {
    let assumeYes = false;
    const rest = args.slice(1).filter((arg) => {
      if (arg === '--yes' || arg === '-y') {
        assumeYes = true;
        return false;
      }
      return true;
    });
    if (rest.length !== 2) {
      process.stderr.write('用法: es plugin <packageName> <alias>\n');
      process.exit(1);
    }
    const result = await runPlugin({ packageArg: rest[0], alias: rest[1], assumeYes });
    for (const line of result.out) process.stdout.write(`${line}\n`);
    for (const line of result.err) process.stderr.write(`${line}\n`);
    process.exit(result.code);
  }

  process.stderr.write(`[ES] ESCMD version ${pkgVersion}\n`);
  process.stderr.write('[ES] Loading node with pre-imports\n');
  const env = { ...process.env, NODE_PATH: buildNodePath() };
  const preload = path.join(pkgRoot, 'src', 'preload.cjs');
  const child = spawnSync(process.execPath, ['--require', preload, ...args], {
    stdio: 'inherit',
    env,
  });
  if (child.error) {
    process.stderr.write(`[ES] failed to start node: ${child.error.message}\n`);
    process.exit(1);
  }
  if (child.signal) {
    process.kill(process.pid, child.signal);
    process.exit(1);
  }
  process.exit(child.status ?? 1);
}

main().catch((error) => {
  process.stderr.write(`[ES] ${error && error.stack ? error.stack : error}\n`);
  process.exit(1);
});
