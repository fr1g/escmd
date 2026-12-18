'use strict';

/// Agent:::getHelpText 返回 es 命令帮助文本
function getHelpText() {
  return [
    'es — 启动 Node，并预注入 es-toolkit 与 ~/.escmd 中的全局变量',
    '',
    '用法:',
    '  es                        打开 Node REPL（带预注入全局变量）',
    '  es <script.js> [args...]  运行 Node 脚本',
    '  es -e "<code>"            执行一段代码（其余参数透传给 node）',
    '  es reload                 重新加载 ~/.escmd 并打印加载结果（校验用）',
    '  es path                   在文件管理器中打开 ~/.escmd（不存在会自动创建）',
    '  es plugin <packageName> <alias>',
    '                            把 ~/.escmd 内 JS 文件或全局 npm 包的主导出',
    '                            注册为名为 alias 的全局变量',
    '  es help                   显示本帮助',
    '',
    '~/.escmd 目录:',
    '  *.js / *.cjs / *.mjs      自动加载；具名导出注入为同名全局变量，',
    '                            非对象默认导出按文件名 camelCase 注入',
    '  config.json               {"globals": {"别名": "npm包名"},',
    '                             "plugins": {"别名": "文件.js"}}',
    '',
    '说明:',
    '  - es-toolkit 全局名为 es（子模块如 es.chunk、es.util.hash），不注入 _',
    '  - 全局 npm 包从 npm / pnpm 的全局 node_modules 解析',
    '  - es plugin 遇到未全局安装的 npm 包会先询问 y/n，再优先用 pnpm',
    '    （否则 npm，永不使用 yarn）执行全局安装',
    '  - 别名与已有全局变量/保留字冲突时拒绝执行并说明原因',
    '  - 所有二次确认均为 y/n；非交互环境可传 --yes 跳过确认',
    '',
  ].join('\n');
}

module.exports = { getHelpText };
