'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveFromRoots, getGlobalRoots } = require('./global-roots.cjs');
const { detectPackageManager, runGlobalInstall } = require('./package-manager.cjs');
const { askYesNo } = require('./confirm.cjs');
const { resolveHome } = require('./loader.cjs');

const RESERVED_WORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with',
  'yield', 'let', 'static', 'await', 'implements', 'interface', 'package', 'private',
  'protected', 'public',
]);

const FILE_EXTS = /\.(js|cjs|mjs)$/i;

/// Agent:::isValidIdentifier 校验全局变量名是合法 JS 标识符
function isValidIdentifier(name) {
  if (typeof name !== 'string') return false;
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) return false;
  return !RESERVED_WORDS.has(name);
}

/// Agent:::looksLikeFile 判断参数是否按文件路径处理
function looksLikeFile(arg) {
  if (typeof arg !== 'string' || !arg) return false;
  if (FILE_EXTS.test(arg)) return true;
  if (arg.startsWith('.') || arg.startsWith('~') || arg.startsWith('/')) return true;
  if (/^[A-Za-z]:[\\/]/.test(arg)) return true;
  if (arg.includes('\\')) return true;
  return false;
}

/// Agent:::parseNpmSpec 解析 npm 包规格（name / @scope/name / 可选 @version）
function parseNpmSpec(arg) {
  if (typeof arg !== 'string' || !arg) return null;
  if (/^-/.test(arg) || /\s/.test(arg) || arg.includes('\\')) return null;
  let name = arg;
  let version = null;
  const at = arg.lastIndexOf('@');
  if (arg.startsWith('@')) {
    const slash = arg.indexOf('/');
    if (slash === -1) return null;
    if (at > slash) {
      name = arg.slice(0, at);
      version = arg.slice(at + 1);
    }
    if (!/^@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  } else {
    if (at > 0) {
      name = arg.slice(0, at);
      version = arg.slice(at + 1);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  }
  if (version !== null && !/^[A-Za-z0-9._+-]+$/.test(version)) return null;
  return { name, version, spec: arg };
}

/// Agent:::findLocalFile 在 ~/.escmd 内定位 JS 文件（防目录逃逸）
function findLocalFile(arg, home) {
  if (!fs.existsSync(home)) return null;
  let homeReal;
  try {
    homeReal = fs.realpathSync(home);
  } catch {
    return null;
  }
  const candidates = path.isAbsolute(arg)
    ? [arg]
    : [path.resolve(home, arg), path.resolve(process.cwd(), arg)];
  for (const candidate of candidates) {
    if (!FILE_EXTS.test(candidate)) continue;
    let stat;
    try {
      stat = fs.statSync(candidate);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    let real;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      continue;
    }
    if (!(real === homeReal || real.startsWith(homeReal + path.sep))) continue;
    return path.relative(homeReal, real);
  }
  return null;
}

function isExistingGlobalName(name) {
  if (name === 'es') return true;
  try {
    return name in globalThis;
  } catch {
    return false;
  }
}

function writeConfig(home, configPath, config) {
  fs.mkdirSync(home, { recursive: true });
  const tmpPath = path.join(home, `.config.json.tmp-${process.pid}`);
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, configPath);
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

/// Agent:::runPlugin 执行 es plugin <packageName> <alias>
async function runPlugin(options = {}) {
  const out = [];
  const err = [];
  const fail = (message, code = 1) => ({ code, out, err: err.concat(message) });

  const packageArg = options.packageArg;
  const alias = options.alias;
  if (typeof packageArg !== 'string' || !packageArg || typeof alias !== 'string' || !alias) {
    return fail('用法: es plugin <packageName> <alias>');
  }
  if (!isValidIdentifier(alias)) {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(alias) && RESERVED_WORDS.has(alias)) {
      return fail(`[ES] 名称冲突：别名 "${alias}" 是 JS 保留字，不能作为全局变量名`);
    }
    return fail(`[ES] 非法的全局变量名 "${alias}"：必须是合法 JS 标识符`);
  }
  if (isExistingGlobalName(alias)) {
    return fail(
      alias === 'es'
        ? '[ES] 名称冲突：全局变量 "es" 已被 es-toolkit 占用'
        : `[ES] 名称冲突：全局变量 "${alias}" 已存在（Node 内置/既有全局），拒绝覆盖`,
    );
  }

  const home = path.resolve(options.home || resolveHome());
  const configPath = path.join(home, 'config.json');
  let config = {};
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config root must be an object');
      }
      config = parsed;
    } catch (error) {
      return fail(`[ES] 无法解析 ${configPath}: ${error.message}`);
    }
  }
  if (config.globals === undefined) config.globals = {};
  if (config.plugins === undefined) config.plugins = {};
  if (!config.globals || typeof config.globals !== 'object' || Array.isArray(config.globals)) {
    return fail('[ES] config.json 的 "globals" 必须是对象');
  }
  if (!config.plugins || typeof config.plugins !== 'object' || Array.isArray(config.plugins)) {
    return fail('[ES] config.json 的 "plugins" 必须是对象');
  }

  let localFile = null;
  let npmSpec = null;
  if (looksLikeFile(packageArg)) {
    localFile = findLocalFile(packageArg, home);
    if (!localFile) {
      return fail(`[ES] 找不到 ~/.escmd 内的文件 "${packageArg}"（必须是 ~/.escmd 内的 .js/.cjs/.mjs 普通文件）`);
    }
  } else {
    npmSpec = parseNpmSpec(packageArg);
    if (!npmSpec) {
      return fail(`[ES] 非法的 npm 包规格 "${packageArg}"（支持 name、@scope/name、可选 @version；文件名请写 *.js）`);
    }
  }

  const inGlobals = Object.prototype.hasOwnProperty.call(config.globals, alias);
  const inPlugins = Object.prototype.hasOwnProperty.call(config.plugins, alias);
  if (inGlobals || inPlugins) {
    const same = localFile
      ? inPlugins && !inGlobals && config.plugins[alias] === localFile
      : inGlobals && !inPlugins && config.globals[alias] === npmSpec.name;
    if (same) {
      out.push(`[ES] "${alias}" 已注册（目标一致），无需更改`);
      return { code: 0, out, err };
    }
    const existing = inPlugins ? `plugins["${alias}"] = ${config.plugins[alias]}` : `globals["${alias}"] = ${config.globals[alias]}`;
    return fail(`[ES] 名称冲突：别名 "${alias}" 已存在（${existing}），与本次目标不同；拒绝执行`);
  }

  if (localFile) {
    config.plugins[alias] = localFile;
    try {
      writeConfig(home, configPath, config);
    } catch (error) {
      return fail(`[ES] 写入 config.json 失败: ${error.message}`);
    }
    out.push(`[ES] 已注册全局别名: ${alias} -> ${localFile}（~/.escmd 本地文件，仅接入，不安装）`);
    out.push('[ES] 提示: 运行 es reload 校验；已打开的 es 会话需重新启动后生效。');
    return { code: 0, out, err };
  }

  const name = npmSpec.name;
  const spec = npmSpec.spec;
  const rootsProvider = () => options.roots || getGlobalRoots();
  const resolveFn = options.resolve || ((pkgName) => resolveFromRoots(pkgName, rootsProvider()) !== null);

  let installed = false;
  try {
    installed = Boolean(resolveFn(name));
  } catch {
    installed = false;
  }
  let autoInstalled = false;
  if (!installed) {
    const detectPM = options.detectPM || detectPackageManager;
    let pm = null;
    try {
      pm = detectPM();
    } catch {
      pm = null;
    }
    if (pm !== 'pnpm' && pm !== 'npm') {
      return fail('[ES] 未找到可用的全局包管理器（需要 pnpm 或 npm；不使用 yarn）');
    }
    const confirmFn = options.confirm
      || ((question) => askYesNo(question, { assumeYes: Boolean(options.assumeYes) }));
    let confirmed = false;
    try {
      confirmed = await confirmFn(`[ES] 全局未安装 ${spec}，是否使用 ${pm} 全局安装？`);
    } catch (error) {
      if (error && error.code === 'ESCMD_NON_TTY') {
        return fail('[ES] 当前不是交互式终端，无法确认安装；请在交互式终端运行或加 --yes');
      }
      return fail(`[ES] 确认失败: ${error.message}`);
    }
    if (!confirmed) {
      return fail(`[ES] 已取消全局安装 ${spec}，未做任何修改`);
    }
    const runInstall = options.runInstall || ((pmName, packageSpec) => runGlobalInstall(pmName, packageSpec));
    out.push(`[ES] 使用 ${pm} 全局安装 ${spec} ...`);
    try {
      runInstall(pm, spec);
    } catch (error) {
      return fail(`[ES] 全局安装 ${spec} 失败: ${error.message}`);
    }
    let resolvedAfter = false;
    try {
      resolvedAfter = Boolean(resolveFn(name));
    } catch {
      resolvedAfter = false;
    }
    if (!resolvedAfter) {
      return fail(`[ES] 安装完成但无法在全局根中解析 ${name}，未写入配置`);
    }
    autoInstalled = true;
  }

  config.globals[alias] = name;
  try {
    writeConfig(home, configPath, config);
  } catch (error) {
    return fail(`[ES] 写入 config.json 失败: ${error.message}`);
  }
  out.push(
    `[ES] 已注册全局别名: ${alias} -> ${name}（npm 包${autoInstalled ? '，已自动全局安装' : '，已全局安装'}）`,
  );
  out.push('[ES] 提示: 运行 es reload 校验；已打开的 es 会话需重新启动后生效。');
  return { code: 0, out, err };
}

module.exports = {
  runPlugin,
  isValidIdentifier,
  looksLikeFile,
  parseNpmSpec,
  findLocalFile,
};
