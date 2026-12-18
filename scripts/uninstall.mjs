import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);
const core = requireCjs('../src/install-core.cjs');
const { askYesNo } = requireCjs('../src/confirm.cjs');

/// Agent:::parseFlags 解析卸载脚本参数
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

/// Agent:::main 卸载 es 命令与 PATH 配置
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write('用法: pnpm run escmd:uninstall [--yes|-y]\n');
    process.exit(0);
  }
  const platform = process.platform;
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
  if (!shimExists && !blockPresent) {
    process.stdout.write('[ES] 未检测到 escmd 安装，无需卸载\n');
    process.exit(0);
  }

  process.stdout.write('[ES] 将移除：\n');
  if (shimExists) process.stdout.write(`  - shim: ${shimPath}\n`);
  if (blockPresent && shellInfo) process.stdout.write(`  - PATH 块: ${shellInfo.rcPath}\n`);
  if (platform === 'win32') process.stdout.write('  - Windows 用户 PATH 中的 escmd bin 目录\n');

  let confirmed = false;
  if (flags.assumeYes) {
    process.stdout.write('[ES] 已指定 --yes，跳过确认\n');
    confirmed = true;
  } else {
    try {
      confirmed = await askYesNo('确认卸载 escmd？');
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

  try {
    if (shimExists) fs.rmSync(shimPath, { force: true });
  } catch (error) {
    process.stderr.write(`[ES] 删除 shim 失败: ${error.message}\n`);
    process.exit(1);
  }
  if (platform === 'win32') {
    try {
      const { command, args } = core.buildWindowsPathArgs(binDir, { remove: true });
      execFileSync(command, args, { stdio: 'inherit' });
    } catch (error) {
      process.stderr.write(`[ES] 更新 Windows 用户 PATH 失败: ${error.message}\n`);
      process.exit(1);
    }
  } else if (blockPresent && shellInfo) {
    try {
      const { content } = core.removeBlock(fs.readFileSync(shellInfo.rcPath, 'utf8'));
      fs.writeFileSync(shellInfo.rcPath, content, 'utf8');
    } catch (error) {
      process.stderr.write(`[ES] 移除 PATH 配置失败: ${error.message}\n`);
      process.exit(1);
    }
  }
  process.stdout.write('[ES] 已卸载 es 命令与 PATH 配置（~/.escmd 与旧脚本未改动）\n');
}

main().catch((error) => {
  process.stderr.write(`[ES] ${error && error.stack ? error.stack : error}\n`);
  process.exit(1);
});
