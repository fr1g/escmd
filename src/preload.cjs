'use strict';

// 预加载入口：由 `es` 通过 node --require 加载。
// 注入 es-toolkit（全局 es）以及 ~/.escmd 中配置的全局变量。
const { load } = require('./loader.cjs');

const report = load();

for (const warning of report.warnings) {
  console.error(warning);
}
for (const error of report.errors) {
  console.error(error);
}
