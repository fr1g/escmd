'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getGlobalRoots, loadFromRoots, mainExport } = require('./global-roots.cjs');

const ES_TOOLKIT_SUBMODULES = [
  'util', 'compat', 'array', 'object', 'function', 'math', 'string',
  'predicate', 'promise', 'map', 'set', 'iterator', 'error', 'bigint',
];

const NESTED_SUBMODULES = {
  util: { hash: 'hash' },
};

function resolveHome(options = {}) {
  const home = options.home || process.env.ESCMD_HOME || path.join(os.homedir(), '.escmd');
  return path.resolve(home);
}

/// Agent:::camelCaseName 将文件名转为合法的 camelCase 标识符
function camelCaseName(fileName) {
  const base = fileName.replace(/\.(js|cjs|mjs)$/i, '');
  const parts = base.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  let name = parts
    .map((part, index) => {
      if (index === 0) return part.replace(/^./, (ch) => ch.toLowerCase());
      return part.replace(/^./, (ch) => ch.toUpperCase());
    })
    .join('');
  if (!name) name = '_module';
  if (/^[0-9]/.test(name)) name = `_${name}`;
  return name;
}

function attachNestedSubmodule(name, mod, roots) {
  for (const [mount, exportName] of Object.entries(NESTED_SUBMODULES[name] || {})) {
    if (mount in mod) continue;
    try {
      Object.defineProperty(mod, mount, {
        get: () => loadFromRoots(`es-toolkit/${name}/${mount}`, roots).value[exportName],
        configurable: true,
        enumerable: false,
      });
    } catch {
      // ignore nested mount failure
    }
  }
  return mod;
}

/// Agent:::attachEsToolkit 为 es-toolkit 挂载懒加载子模块（保持旧行为）
function attachEsToolkit(esToolkit, roots) {
  for (const name of ES_TOOLKIT_SUBMODULES) {
    try {
      Object.defineProperty(esToolkit, name, {
        get: () => attachNestedSubmodule(name, loadFromRoots(`es-toolkit/${name}`, roots).value, roots),
        configurable: true,
        enumerable: false,
      });
    } catch {
      // ignore submodule define failure
    }
  }
  return esToolkit;
}

/// Agent:::createInjector 创建带冲突检查的全局注入器
function createInjector(target, report) {
  const injectedNames = new Set();
  return function inject(name, value, source) {
    if (typeof name !== 'string' || !name) return false;
    if (name in target || injectedNames.has(name)) {
      report.warnings.push(`[ES] skip ${name} from ${source}: already defined`);
      return false;
    }
    try {
      target[name] = value;
      injectedNames.add(name);
      report.injected.push({ name, source });
      return true;
    } catch (error) {
      report.warnings.push(`[ES] failed to define global ${name} from ${source}: ${error.message}`);
      return false;
    }
  };
}

/// Agent:::injectModuleExports 把用户模块导出注入为全局变量
function injectModuleExports(mod, fileName, inject) {
  const isObject = mod !== null && typeof mod === 'object';
  if (!isObject) {
    inject(camelCaseName(fileName), mod, `module ${fileName}`);
    return;
  }
  const hasDefault = Object.prototype.hasOwnProperty.call(mod, 'default');
  for (const key of Object.keys(mod)) {
    if (key === 'default' || key === '__esModule') continue;
    inject(key, mod[key], `module ${fileName}`);
  }
  if (hasDefault) {
    const def = mod.default;
    if (def !== null && typeof def === 'object') {
      for (const key of Object.keys(def)) {
        inject(key, def[key], `module ${fileName} (default)`);
      }
    } else {
      inject(camelCaseName(fileName), def, `module ${fileName} (default)`);
    }
  }
}

/// Agent:::load 执行一次完整预加载并返回报告
function load(options = {}) {
  const home = resolveHome(options);
  const target = options.target || globalThis;
  const report = {
    ok: true,
    home,
    roots: [],
    esToolkit: false,
    modules: [],
    packages: [],
    plugins: [],
    injected: [],
    warnings: [],
    errors: [],
  };

  let roots;
  if (options.roots) {
    roots = options.roots.slice();
  } else {
    try {
      roots = getGlobalRoots();
    } catch (error) {
      roots = [];
      report.warnings.push(`[ES] failed to detect global roots: ${error.message}`);
    }
  }
  report.roots = roots;

  let esToolkit = null;
  try {
    esToolkit = loadFromRoots('es-toolkit', roots).value;
  } catch {
    report.warnings.push(
      '[ES] es-toolkit not found in global roots (install with: pnpm add -g es-toolkit or npm install -g es-toolkit)',
    );
  }
  if (esToolkit) {
    attachEsToolkit(esToolkit, roots);
    target.es = esToolkit;
    report.esToolkit = true;
    report.injected.push({ name: 'es', source: 'es-toolkit' });
  }

  let config = { globals: {}, plugins: {} };
  const configPath = path.join(home, 'config.json');
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config root must be an object');
      }
      config = parsed;
    } catch (error) {
      report.errors.push(`[ES] invalid config.json: ${error.message}`);
    }
  }

  const inject = createInjector(target, report);

  if (config.globals !== undefined && (config.globals === null || typeof config.globals !== 'object' || Array.isArray(config.globals))) {
    report.errors.push('[ES] invalid config.json: "globals" must be an object');
  } else if (config.globals) {
    for (const [alias, spec] of Object.entries(config.globals)) {
      if (typeof spec !== 'string') {
        report.errors.push(`[ES] invalid globals entry for ${alias}: expected string package specifier`);
        continue;
      }
      try {
        const mod = loadFromRoots(spec, roots).value;
        const ok = inject(alias, mainExport(mod), `config globals (${spec})`);
        report.packages.push({ alias, spec, ok });
      } catch (error) {
        report.errors.push(`[ES] failed to load global package ${spec} for ${alias}: ${error.message}`);
        report.packages.push({ alias, spec, ok: false });
      }
    }
  }

  if (fs.existsSync(home)) {
    let entries = [];
    try {
      entries = fs.readdirSync(home, { withFileTypes: true });
    } catch (error) {
      report.errors.push(`[ES] failed to read ${home}: ${error.message}`);
    }
    const files = entries
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => /\.(js|cjs|mjs)$/i.test(name) && !name.startsWith('.'))
      .sort();
    for (const file of files) {
      const abs = path.join(home, file);
      try {
        const resolved = require.resolve(abs);
        delete require.cache[resolved];
      } catch {
        // not resolvable yet; require below reports the error
      }
      let mod;
      try {
        mod = require(abs);
      } catch (error) {
        report.errors.push(`[ES] failed to load ${file}: ${error.message}`);
        continue;
      }
      const before = report.injected.length;
      injectModuleExports(mod, file, inject);
      report.modules.push({ file, injected: report.injected.length - before });
    }
  }

  if (config.plugins !== undefined && (config.plugins === null || typeof config.plugins !== 'object' || Array.isArray(config.plugins))) {
    report.errors.push('[ES] invalid config.json: "plugins" must be an object');
  } else if (config.plugins) {
    let homeReal = null;
    try {
      homeReal = fs.realpathSync(home);
    } catch {
      homeReal = null;
    }
    for (const [alias, file] of Object.entries(config.plugins)) {
      if (typeof file !== 'string') {
        report.errors.push(`[ES] invalid plugins entry for ${alias}: expected string file name`);
        continue;
      }
      try {
        if (!homeReal) throw new Error('~/.escmd directory does not exist');
        const abs = path.resolve(home, file);
        if (!/\.(js|cjs|mjs)$/i.test(abs)) throw new Error('file must be .js/.cjs/.mjs');
        let stat;
        try {
          stat = fs.statSync(abs);
        } catch {
          throw new Error('file not found in ~/.escmd');
        }
        if (!stat.isFile()) throw new Error('not a regular file');
        const absReal = fs.realpathSync(abs);
        if (!(absReal === homeReal || absReal.startsWith(homeReal + path.sep))) {
          throw new Error('file must be inside ~/.escmd');
        }
        let mod;
        try {
          const resolved = require.resolve(absReal);
          delete require.cache[resolved];
        } catch {
          // ignore cache clearing failure
        }
        mod = require(absReal);
        const ok = inject(alias, mainExport(mod), `config plugins (${file})`);
        report.plugins.push({ alias, file, ok });
      } catch (error) {
        report.errors.push(`[ES] failed to load plugin ${alias} (${file}): ${error.message}`);
        report.plugins.push({ alias, file, ok: false });
      }
    }
  }

  for (const warning of report.warnings) void warning;
  report.ok = report.errors.length === 0;
  return report;
}

/// Agent:::formatReport 将加载报告格式化为可读行
function formatReport(report) {
  const lines = [];
  lines.push(`[ES] home: ${report.home}`);
  lines.push(`[ES] es-toolkit: ${report.esToolkit ? 'ok (es)' : 'missing'}`);
  const moduleNames = report.injected
    .filter((item) => item.source.startsWith('module '))
    .map((item) => item.name);
  lines.push(`[ES] modules: ${report.modules.length}${moduleNames.length ? ` (globals: ${moduleNames.join(', ')})` : ''}`);
  lines.push(`[ES] packages: ${report.packages.length}${report.packages.length ? ` (${report.packages.map((p) => `${p.alias} -> ${p.spec}${p.ok ? '' : ' [failed]'}`).join(', ')})` : ''}`);
  lines.push(`[ES] plugins: ${report.plugins.length}${report.plugins.length ? ` (${report.plugins.map((p) => `${p.alias} -> ${p.file}${p.ok ? '' : ' [failed]'}`).join(', ')})` : ''}`);
  return lines.join('\n');
}

module.exports = {
  load,
  formatReport,
  resolveHome,
  camelCaseName,
};
