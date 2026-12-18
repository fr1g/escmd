'use strict';

const os = require('node:os');
const path = require('node:path');

const START_MARKER = '# >>> escmd >>>';
const END_MARKER = '# <<< escmd <<<';
const SHIM_MARKER_POSIX = '# escmd shim';
const SHIM_MARKER_WIN = 'rem escmd shim';

/// Agent:::getBinDir 计算 es 命令的安装目录
function getBinDir({ platform = process.platform, env = process.env, homedir = os.homedir() } = {}) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(homedir, 'AppData', 'Local');
    return path.join(localAppData, 'escmd', 'bin');
  }
  return path.join(homedir, '.local', 'bin');
}

/// Agent:::getShimPath 计算 es shim 文件路径
function getShimPath(binDir, platform = process.platform) {
  return platform === 'win32' ? path.join(binDir, 'es.cmd') : path.join(binDir, 'es');
}

/// Agent:::selectShellRc 选择需要写入 PATH 的 shell 配置文件
function selectShellRc({ platform = process.platform, env = process.env, homedir = os.homedir() } = {}) {
  if (platform === 'win32') return null;
  const shell = path.basename(env.SHELL || 'sh');
  if (shell === 'zsh') return { rcPath: path.join(homedir, '.zshrc'), shell: 'zsh' };
  if (shell === 'bash') return { rcPath: path.join(homedir, '.bashrc'), shell: 'bash' };
  if (shell === 'fish') return { rcPath: path.join(homedir, '.config', 'fish', 'config.fish'), shell: 'fish' };
  return { rcPath: path.join(homedir, '.profile'), shell: 'sh' };
}

function displayPathForShell(binDir, homedir) {
  let p = binDir.split(path.sep).join('/');
  if (homedir) {
    const homePosix = homedir.split(path.sep).join('/');
    if (p === homePosix) return '$HOME';
    if (p.startsWith(`${homePosix}/`)) return `$HOME${p.slice(homePosix.length)}`;
  }
  return p;
}

/// Agent:::renderPathBlock 生成 PATH 前置块文本
function renderPathBlock(binDir, { shell = 'sh', homedir = os.homedir() } = {}) {
  const display = displayPathForShell(binDir, homedir);
  if (shell === 'fish') {
    return [START_MARKER, `fish_add_path -m "${display}"`, END_MARKER].join('\n');
  }
  return [
    START_MARKER,
    'case ":$PATH:" in',
    `  *":${display}:"*) ;;`,
    `  *) export PATH="${display}:$PATH" ;;`,
    'esac',
    END_MARKER,
  ].join('\n');
}

/// Agent:::upsertBlock 幂等写入/替换标记块
function upsertBlock(content, blockText, { startMarker = START_MARKER, endMarker = END_MARKER } = {}) {
  const text = content || '';
  const start = text.indexOf(startMarker);
  if (start !== -1) {
    const end = text.indexOf(endMarker, start);
    if (end !== -1) {
      const endIndex = end + endMarker.length;
      const before = text.slice(0, start);
      const after = text.slice(endIndex);
      const next = before + blockText + after;
      return { content: next, changed: next !== text };
    }
  }
  const prefix = text.length === 0 ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
  const next = `${text}${prefix}${blockText}\n`;
  return { content: next, changed: true };
}

function hasBlock(content, startMarker = START_MARKER) {
  return typeof content === 'string' && content.includes(startMarker);
}

/// Agent:::removeBlock 移除标记块
function removeBlock(content, { startMarker = START_MARKER, endMarker = END_MARKER } = {}) {
  const text = content || '';
  const start = text.indexOf(startMarker);
  if (start === -1) return { content: text, changed: false };
  const end = text.indexOf(endMarker, start);
  if (end === -1) return { content: text, changed: false };
  let before = text.slice(0, start);
  let after = text.slice(end + endMarker.length);
  if (after.startsWith('\r\n')) after = after.slice(2);
  else if (after.startsWith('\n')) after = after.slice(1);
  if (before.endsWith('\n\n')) before = before.slice(0, -1);
  const next = before + after;
  return { content: next, changed: next !== text };
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/// Agent:::buildPosixShim 生成 POSIX es shim 内容
function buildPosixShim(entryPath) {
  return `#!/bin/sh\n${SHIM_MARKER_POSIX}\nexec node ${shQuote(entryPath)} "$@"\n`;
}

/// Agent:::buildWindowsShim 生成 Windows es.cmd 内容
function buildWindowsShim(entryPath) {
  return `@echo off\r\n${SHIM_MARKER_WIN}\r\nnode "${entryPath}" %*\r\n`;
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/// Agent:::buildWindowsPathArgs 生成更新/移除 Windows 用户 PATH 的 PowerShell 调用参数
function buildWindowsPathArgs(binDir, { remove = false } = {}) {
  const dirLiteral = psSingleQuote(binDir);
  const prefix = `$d = ${dirLiteral}; $p = [Environment]::GetEnvironmentVariable('Path','User'); if ($null -eq $p) { $p = '' }; $parts = @($p -split ';' | Where-Object { $_ -and $_ -ne $d }); `;
  const body = remove
    ? `$new = ($parts -join ';')`
    : `$new = (@($d) + $parts) -join ';'`;
  const script = `${prefix}${body}; [Environment]::SetEnvironmentVariable('Path', $new, 'User')`;
  return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
}

function extractShimTarget(content) {
  if (typeof content !== 'string') return null;
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('exec node ') && line.endsWith(' "$@"')) {
      const quoted = line.slice('exec node '.length, -' "$@"'.length);
      if (quoted.startsWith("'") && quoted.endsWith("'")) {
        return quoted.slice(1, -1).replaceAll(`'\\''`, "'");
      }
      return quoted;
    }
    const win = line.match(/^node "(.+)" %\*$/);
    if (win) return win[1];
  }
  return null;
}

module.exports = {
  START_MARKER,
  END_MARKER,
  SHIM_MARKER_POSIX,
  SHIM_MARKER_WIN,
  getBinDir,
  getShimPath,
  selectShellRc,
  renderPathBlock,
  upsertBlock,
  removeBlock,
  hasBlock,
  buildPosixShim,
  buildWindowsShim,
  buildWindowsPathArgs,
  extractShimTarget,
};
