import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const requireCjs = createRequire(import.meta.url);
const core = requireCjs('../src/install-core.cjs');
const { askYesNo } = requireCjs('../src/confirm.cjs');

/// Agent:::parseFlags 解析安装脚本参数
function parseFlags(argv) {
  const flags = { assumeYes: false, help: false };
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--yes' || arg === '-y') flags.assumeYes = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else {
      process.stderr.write(`[ES] 未知参数: ${arg}\n`);
      process.exit(1);
    }
  }
  return flags;
}

/// Agent:::main 安装/更新 es 命令
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write('用法: pnpm run escmd:install [--yes|-y]\n');
    process.exit(0);
  }

  const platform = process.platform;
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const entryPath = path.join(pkgRoot, 'bin', 'es.js');
  if (!fs.existsSync(entryPath)) {
    process.stderr.write(`[ES] 入口文件不存在: ${entryPath}\n`);
    process.exit(1);
  }

  const binDir = core.getBinDir({ platform });
  const shimPath = core.getShimPath(binDir, platform);
  const shellInfo = core.selectShellRc({ platform });

  const shimExists = fs.existsSync(shimPath);
  let rcContent = '';
  let rcExists = false;
  if (shellInfo) {
    rcExists = fs.existsSync(shellInfo.rcPath);
    if (rcExists) rcContent = fs.readFileSync(shellInfo.rcPath, 'utf8');
  }
  const blockPresent = Boolean(shellInfo && rcExists && core.hasBlock(rcContent));
  const installed = shimExists || blockPresent;

  if (installed) {
    const oldTarget = shimExists ? core.extractShimTarget(fs.readFileSync(shimPath, 'utf8')) : null;
    process.stdout.write('[ES] 检测到已有 escmd 安装，本次将执行覆盖更新：\n');
    process.stdout.write(`  - shim: ${shimPath}${oldTarget ? `（旧目标: ${oldTarget}）` : ''}\n`);
    process.stdout.write(`  - PATH: ${shellInfo ? shellInfo.rcPath : 'Windows 用户 PATH'}\n`);
    let confirmed = false;
    if (flags.assumeYes) {
      process.stdout.write('[ES] 已指定 --yes，跳过确认\n');
      confirmed = true;
    } else {
      try {
        confirmed = await askYesNo('是否覆盖更新 escmd？');
      } catch (error) {
        if (error && error.code === 'ESCMD_NON_TTY') {
          process.stderr.write('[ES] 当前不是交互式终端，无法确认；请加 --yes 重试\n');
          process.exit(1);
        }
        process.stderr.write(`[ES] 确认失败: ${error.message}\n`);
        process.exit(1);
      }
    }
    if (!confirmed) {
      process.stdout.write('[ES] 已取消，未做任何修改\n');
      process.exit(1);
    }
  }

  try {
    fs.mkdirSync(binDir, { recursive: true });
    const shimContent = platform === 'win32'
      ? core.buildWindowsShim(entryPath)
      : core.buildPosixShim(entryPath);
    fs.writeFileSync(shimPath, shimContent, platform === 'win32' ? 'utf8' : { encoding: 'utf8', mode: 0o755 });
    if (platform !== 'win32') {
      try {
        fs.chmodSync(shimPath, 0o755);
      } catch {
        // ignore chmod failure
      }
    }
  } catch (error) {
    process.stderr.write(`[ES] 写入 shim 失败: ${error.message}\n`);
    process.exit(1);
  }

  if (platform === 'win32') {
    try {
      const { command, args } = core.buildWindowsPathArgs(binDir);
      execFileSync(command, args, { stdio: 'inherit' });
    } catch (error) {
      process.stderr.write(`[ES] 更新 Windows 用户 PATH 失败: ${error.message}\n`);
      process.exit(1);
    }
  } else if (shellInfo) {
    try {
      const content = rcExists ? fs.readFileSync(shellInfo.rcPath, 'utf8') : '';
      const block = core.renderPathBlock(binDir, { shell: shellInfo.shell });
      const { content: next, changed } = core.upsertBlock(content, block);
      if (changed || !rcExists) {
        fs.mkdirSync(path.dirname(shellInfo.rcPath), { recursive: true });
        fs.writeFileSync(shellInfo.rcPath, next, 'utf8');
      }
    } catch (error) {
      process.stderr.write(`[ES] 更新 PATH 配置失败: ${error.message}\n`);
      process.exit(1);
    }
  }

  process.stdout.write('[ES] 已安装 es 命令：\n');
  process.stdout.write(`  - shim: ${shimPath}\n`);
  process.stdout.write(`  - PATH: ${shellInfo ? shellInfo.rcPath : 'Windows 用户 PATH'}\n`);
  if (platform !== 'win32') {
    process.stdout.write(`[ES] 请执行 \`source ${shellInfo.rcPath}\` 或打开新终端后运行 \`es help\` / \`es reload\` 验证。\n`);
  } else {
    process.stdout.write('[ES] 请打开新终端后运行 `es help` / `es reload` 验证。\n');
  }
  const legacy = path.join(os.homedir(), '.dsh', 'scripts', 'es');
  if (fs.existsSync(legacy)) {
    process.stdout.write(`[ES] 检测到旧脚本 ${legacy}：已保留未动；新 shim 在 PATH 中优先，如不再需要可手动删除。\n`);
  }
}

main().catch((error) => {
  process.stderr.write(`[ES] ${error && error.stack ? error.stack : error}\n`);
  process.exit(1);
});
