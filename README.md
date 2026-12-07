# note

个人笔记程序：把各 app 分享的内容和自己的随手记录收进收件箱，再按知识库整理；同时给 `creation`、`blog` 等项目里的 agent 提供检索接口（CLI 和 MCP）。

- 规划：[docs/PLAN.md](docs/PLAN.md)
- 接口约定：[docs/API.md](docs/API.md)
- Agent 接入：[docs/AGENTS-INTEGRATION.md](docs/AGENTS-INTEGRATION.md)

| 目录 | 内容 |
|---|---|
| `apps/server` | 服务端：Rust（axum + SQLite/FTS5），静态二进制 |
| `apps/web` | Web 交互层（React + TipTap），各端共用 |
| `apps/mobile` | Capacitor 安卓壳，接收系统分享 |
| `packages/agent` | `note` 命令行工具和 `note-mcp` |
| `deploy` | 部署脚本、openresty 配置、备份 |

线上地址：https://www.niuwancheng.cn/note/
