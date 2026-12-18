# escmd

跨平台的 `es` 命令：启动 Node 时预注入 `es-toolkit`（全局 `es`）以及 `~/.escmd` 中配置的全局变量。

用 `es` 可以直接在 REPL 或脚本里使用：

```js
es.chunk([1, 2, 3], 2)   // es-toolkit 的 chunk
dayjs().format()          // 通过 ~/.escmd/config.json 映射的全局包
myTool()                  // 自己在 ~/.escmd 里写的工具函数
```

## 前置要求

- Node.js `>= 20`
- pnpm（用于安装本包及可选的全局包安装）
- 全局安装 `es-toolkit`（`es` 启动时会从全局 node_modules 加载它）：

  ```sh
  pnpm add -g es-toolkit
  # 或
  npm install -g es-toolkit
  ```

## 安装、更新与卸载

```sh
cd ~/Documents/_private/escmd
pnpm install
pnpm run escmd:install
```

`escmd:install` 会：

- 在 `~/.local/bin`（Windows 为 `%LOCALAPPDATA%\escmd\bin`）生成 `es` shim（Windows 为 `es.cmd`）；
- 把该目录前置加入 PATH：macOS/Linux 根据 `$SHELL` 写入 `~/.zshrc`、`~/.bashrc`、`~/.config/fish/config.fish` 或 `~/.profile` 的 `# >>> escmd >>>` 标记块；Windows 写入用户 PATH 环境变量。

安装完成后重开终端（或 `source ~/.zshrc`），然后验证：

```sh
which es          # 应指向 ~/.local/bin/es
es help
es reload
```

> 旧的 `~/.dsh/scripts/es` 与 `es-toolkit-init.js` 不会被删除；`~/.local/bin` 前置到 PATH 后新 `es` 优先。如果不再需要旧脚本可手动删除。

### 更新

再次运行 `pnpm run escmd:install` 即可作为更新：脚本检测到已安装（shim 或 PATH 块已存在）后会**列出将被覆盖的路径并要求 y/n 二次确认**（默认 N）；确认后覆盖 shim 与 PATH 标记块（幂等，不会重复追加）。

```sh
pnpm run escmd:install          # 交互式 y/n 确认
pnpm run escmd:install -- --yes # 跳过确认（非交互环境必须加 --yes）
```

更新包内代码本身不需要重新安装（shim 指向本包内的 `bin/es.js`）；重新运行安装可刷新路径/配置并复核安装。

### 卸载

```sh
pnpm run escmd:uninstall          # 交互式 y/n 确认
pnpm run escmd:uninstall -- --yes # 跳过确认
```

卸载只移除 shim 与 PATH 标记块，不会改动 `~/.escmd` 与旧的 `~/.dsh/scripts/` 脚本。

## `es` 用法

```sh
es                          # 打开带预注入全局变量的 Node REPL
es script.js [args...]      # 运行脚本
es -e "es.chunk([1,2,3],2)" # 透传给 node 执行代码
es help                     # 显示 escmd 帮助
es reload                   # 校验加载 ~/.escmd 并打印报告
es path                     # 在文件管理器中打开 ~/.escmd（不存在会自动创建）
es plugin <name> <alias>    # 注册全局别名（见下）
```

启动 Node（`es` REPL、`es <script>`、`es -e ...`）时会在 stderr 输出两行启动信息；`es help`、`es reload`、`es path`、`es plugin` 等子命令不输出：

```
[ES] ESCMD version 0.1.0
[ES] Loading node with pre-imports
```

除 `help`、`reload`、`plugin` 外，其余参数都会透传给 node（`es -v` 输出 node 版本等）。`reload`、`help`、`plugin` 是保留子命令；要运行同名脚本请写 `es ./reload`。

### 预注入的 es-toolkit

- 全局名 `es`：`es.chunk(...)` 等所有 es-toolkit 顶层函数；
- 子模块懒加载：`es.array`、`es.util`、`es.compat` 等 14 个子模块；
- 二层挂载：如 `es.util.hash(...)`；
- **不注入 `_`**（Node REPL 中 `_` 是内置的上次结果变量，无法稳定作为工具库别名）。

### 全局 node_modules 的查找

`es` 会同时从以下位置解析全局包（合并进 `NODE_PATH`，用户脚本里 `require('全局包')` 也能工作）：

1. 现有 `NODE_PATH`；
2. `npm root -g` 的输出；
3. `pnpm root -g` 对应目录下的全局包（扫描 pnpm 的哈希目录布局，包括 `node_modules` 与 `.pnpm/node_modules`）。

pnpm 全局安装的包不在 `npm root -g` 下，因此两套位置都会被检查。

## `~/.escmd` 目录

`~/.escmd`（可用环境变量 `ESCMD_HOME` 指向其他目录）保存你自定义的全局工具与配置：

```
~/.escmd/
├── config.json      # 可选：全局 npm 包映射 + 本地文件别名
├── mytools.js       # 自己写的工具模块（自动加载）
└── ...
```

### 自己写的工具：自动注入为全局变量

把 `.js` / `.cjs` / `.mjs` 文件放在 `~/.escmd/` 顶层即可自动加载（不递归子目录，忽略点文件）。导出会成为全局变量：

```js
// ~/.escmd/mytools.js  （CommonJS）
module.exports = {
  greet(name) {
    return `hello ${name}`;
  },
  answer: 42,
};
```

之后在 `es` 中：

```js
greet('world')   // 'hello world'
answer           // 42
```

也支持 ESM（`.mjs`，或 Node 支持 require 的 ESM `.js`）：

```js
// ~/.escmd/esm-tools.mjs
export const esmFoo = 1;
export default { defKey: 2 };
```

映射规则：

1. 具名导出 → 同名全局变量（`esmFoo`、`greet`、`answer`）；
2. `module.exports` / ESM `default` 若是对象，其自有可枚举键也逐个注入；
3. 若导出本身不是对象（函数/原始值，如 `module.exports = function(){}` 或 `export default fn`），则以**文件名 camelCase**作为全局名（`my-tool.js` → `myTool`）；
4. 遇到已存在的全局名（Node 内置如 `console`/`process`，或 `es`、先前注入的名字）时**跳过并打印警告**，不会覆盖。

加载失败（语法错误、带顶层 await 的 ESM 等）会打印 `[ES] failed to load <file>: ...`，其余模块继续加载。

### 全局 npm 包映射为全局变量

在 `config.json` 的 `globals` 中把"全局变量名"映射到"全局 npm 包名（可带子路径）"：

```json
{
  "globals": {
    "dayjs": "dayjs",
    "compat": "es-toolkit/compat"
  },
  "plugins": {
    "myTool": "mytools.js"
  }
}
```

- 包必须先**全局安装**（`pnpm add -g dayjs` 或 `npm install -g dayjs`）；
- 映射的"主导出"取值规则：CJS 取 `module.exports`；ESM 命名空间有 `default` 则取 `default`，否则取整个命名空间；
- 找不到的包会打印警告并继续加载其余内容。

### 校验：`es reload`

```sh
es reload
```

它会重新执行一次完整的加载（es-toolkit → config.globals → 自动扫描模块 → config.plugins）并打印报告，例如：

```
[ES] home: /Users/you/.escmd
[ES] es-toolkit: ok (es)
[ES] modules: 1 (globals: greet, answer)
[ES] packages: 1 (dayjs -> dayjs)
[ES] plugins: 1 (myTool -> mytools.js)
```

警告/错误输出到 stderr；有任何配置/模块/包加载错误时退出码为 1，否则为 0。

> `es reload` 是新的加载校验：它不会热更新已经打开的 `es` 会话；已开的会话需要重新启动 `es` 才会拿到新的全局变量。

### 打开配置目录：`es path`

```sh
es path
```

会确保 `~/.escmd` 存在（不存在则创建），打印目录路径到 stdout，并用系统文件管理器打开（macOS Finder `open`、Windows `explorer.exe`、Linux `xdg-open`）。

## `es plugin <packageName> <alias>`

把某个来源的主导出注册成名为 `alias` 的全局变量，并写入 `~/.escmd/config.json`（下次 `es` 会话生效）。

### 注册 `~/.escmd` 里的本地文件

```sh
es plugin mytools.js myTool
# 也接受 ./mytools.js、~/.escmd/mytools.js、绝对路径
```

- 文件必须位于 `~/.escmd` 目录内（层级逃逸会被拒绝），扩展名 `.js/.cjs/.mjs`，是普通文件；
- **只接入，不安装**，不复制也不修改文件；仅把 `"myTool": "mytools.js"` 写入 `config.json` 的 `plugins` 段；
- 由于自动扫描也会加载该文件的具名导出，`mytools.js` 里的导出同时也会作为同名全局存在（除非冲突）。

### 注册全局 npm 包

```sh
es plugin dayjs dayjs
es plugin @scope/pkg myPkg
es plugin dayjs@1.11.13 dayjs
```

- 先检查所有全局根（npm 与 pnpm 的全局 node_modules）：**已可解析则不安装**，直接把"全局变量名 → 包名"写入 `config.json` 的 `globals` 段；
- 未全局安装时，会**先弹出 y/n 确认**：

  ```
  [ES] 全局未安装 <spec>，是否使用 pnpm 全局安装？ (y/N)
  ```

  - `y`/`yes` → 自动选择包管理器并安装：**优先 pnpm**（`pnpm add -g <spec>`），pnpm 不可用时回退 **npm**（`npm install -g <spec>`），**永不使用 yarn**；
  - `n` 或直接回车 → 取消，不做任何修改，退出码 1；
  - 非交互终端且未传 `--yes` → 拒绝执行并提示加 `--yes`；
  - `es plugin --yes <packageName> <alias>` 可跳过安装确认；
- 安装失败或安装后仍无法在全局根解析时，报错退出且**不写入** `config.json`；
- npm 包参数拒绝 `-` 开头、含空白/路径分隔符等可能造成命令注入的写法。

### 冲突与幂等

- `alias` 必须是合法 JS 标识符，且不能是 JS 保留字；
- `alias` 与已有全局冲突时**拒绝执行并说明原因**，不写 `config.json`：
  - Node 内置/既有全局（如 `console`、`process`）；
  - `es-toolkit` 占用的 `es`；
  - 已在 `config.json` 的 `globals`/`plugins` 中且指向**不同来源**的别名；
- 已注册且来源完全相同 → 提示"已注册（目标一致），无需更改"，退出码 0（幂等）。

## 加载顺序

`es` 进程启动时按以下顺序注入（后者遇到已存在的全局名会跳过并警告，不会覆盖）：

1. `es`（es-toolkit）；
2. `config.json` 的 `globals`（全局 npm 包）；
3. `~/.escmd` 顶层自动扫描的 JS 模块；
4. `config.json` 的 `plugins`（本地文件别名）。

## 跨平台说明

| 平台 | shim 位置 | PATH 注册方式 |
| --- | --- | --- |
| macOS / Linux | `~/.local/bin/es`（POSIX sh 脚本） | 写入 shell rc 文件的 `# >>> escmd >>>` 标记块，前置该目录 |
| Windows | `%LOCALAPPDATA%\escmd\bin\es.cmd` | 通过 PowerShell 写入用户 PATH 环境变量（前置并去重） |

所有二次确认统一为 y/n 格式（`(y/N)`，仅 `y`/`yes` 通过，默认 N）。非交互环境请显式传 `--yes`。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `command not found: es` | 重开终端或 `source ~/.zshrc`；确认 `echo $PATH` 含 `~/.local/bin` 且排在最前 |
| 仍旧运行旧的 es | `which -a es` 检查；确认 `~/.local/bin` 在 `~/.dsh/scripts` 之前；必要时手动删除旧 `~/.dsh/scripts/es` |
| es-toolkit 没有注入 | 确认它装在全局：`pnpm add -g es-toolkit` 或 `npm install -g es-toolkit`；`es reload` 会显示 `es-toolkit: missing` |
| 全局包找不到 | 先 `pnpm add -g <pkg>` 或 `npm install -g <pkg>`；`es reload` 会打印失败项与原因 |
| `es plugin` 提示名称冲突 | 换一个别名；冲突时不会写任何配置 |
| `es plugin` 安装前提示非交互 | 在交互式终端重新运行，或加 `--yes` |
| `es reload` 退出码 1 | 看 stderr 的 `[ES] ...` 错误行（config.json 语法、模块加载失败、全局包缺失等） |
| ESM 模块加载失败 | 避免顶层 await；可改用 `.cjs` 或普通导出 |
| 安装更新在非交互环境失败 | 加 `--yes`：`pnpm run escmd:install -- --yes` |
| Windows 下 PATH 未生效 | 打开新的终端窗口（用户 PATH 更新只对新进程生效） |

## 开发与测试

```sh
cd ~/Documents/_private/escmd
pnpm test
```

测试覆盖：loader 注入/冲突/配置解析/ESM、`es plugin` 的本地文件与 npm 包注册（含 y/n 确认、包管理器探测、失败回滚）、shim/PATH 块生成与更新、统一 y/n 确认工具。
