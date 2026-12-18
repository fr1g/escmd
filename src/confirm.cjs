'use strict';

const readline = require('node:readline/promises');

class NonInteractiveError extends Error {
  constructor() {
    super('non-interactive input required');
    this.name = 'NonInteractiveError';
    this.code = 'ESCMD_NON_TTY';
  }
}

/// Agent:::askYesNo 统一的 y/n 二次确认（仅 y/yes 通过，默认 N，非 TTY 拒绝）
async function askYesNo(question, opts = {}) {
  if (opts.assumeYes) return true;
  const input = opts.input || process.stdin;
  const output = opts.output || process.stdout;
  if (opts.skipTTYCheck !== true && !input.isTTY) {
    throw new NonInteractiveError();
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(`${question} (y/N) `);
    return /^(y|yes)$/i.test(String(answer).trim());
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

module.exports = {
  askYesNo,
  NonInteractiveError,
};
