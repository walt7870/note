#!/usr/bin/env node
import { runStdio } from '../src/mcp.js';

try {
  await runStdio();
} catch (e) {
  process.stderr.write(`note-mcp 启动失败：${e?.message ?? e}\n`);
  process.exit(1);
}
