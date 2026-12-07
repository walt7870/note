# @note/theme 主题模板

笔记程序各端共用的主题模板工具：内置预设、模板校验、三层叠加、派生色、对比度检查、CSS 变量输出。纯 TypeScript，无依赖。接口约定见 `docs/API.md`「主题模板（v1）」，服务端实现见 `apps/server/src/theme.rs`；本包的校验与服务端逐条对齐，前端导入时先在本地给出同样的错误。

```bash
npm test         # node --test，需 Node ≥ 22.18（直接运行 .ts）
npm run build    # 生成 dist/theme-{crisp,paper,soft}.css；任一预设对比度不达标时失败
```

## 模板格式

一份模板是一个 JSON 对象，只有 `schema`、`id`、`name`、`base` 必填，其余字段省略即沿用 `base` 预设：

```json
{
  "schema": 1,
  "id": "my-brand",
  "name": "我的品牌",
  "base": "crisp",
  "colors": {
    "light": { "accent": "#2f5d8a" },
    "dark":  { "accent": "#8fb4da" }
  },
  "typography": { "reading_font": "serif", "reading_size": 17, "reading_line_height": 1.85, "reading_width": 700 },
  "shape": { "radius": "default" },
  "density": "comfortable"
}
```

| 字段 | 取值 |
| --- | --- |
| `schema` | 固定 `1` |
| `id` | `^[a-z0-9][a-z0-9-]{0,39}$` |
| `name` | 去掉首尾空白后 1–40 个字符，不能含控制字符；在登录页按纯文本显示 |
| `base` | `crisp`（清爽，默认）、`paper`（纸感）、`soft`（柔和） |
| `colors.light` / `colors.dark` | 12 个键：`accent` `accent_ink` `on_accent` `bg` `panel` `surface` `line` `text` `text_2` `text_3` `selected` `mark`，值为 `#rrggbb`（存储时转小写） |
| `typography.ui_font` | `system-sans`、`system-serif`、`rounded` |
| `typography.reading_font` | `sans`（黑体）、`serif`（宋体） |
| `typography.reading_size` | 整数 14–20（px） |
| `typography.reading_line_height` | 1.5–2.0 |
| `typography.reading_width` | 整数 560–860（px） |
| `shape.radius` | `sharp`、`default`、`round` |
| `density` | `compact`、`comfortable` |

可选字段写 `null` 会被拒绝（要清除就省略），未知字段会被拒绝，整份模板不超过 16 KB。明暗模式不在模板里，只存在各设备本地。

## 三层叠加

```
内置预设（base）  ←  站点模板（管理员设置）  ←  个人偏好（用户保存）
```

- 生效的预设是 `personal.base ?? site.base ?? 'crisp'`。
- 站点模板只在它的 `base` 与生效预设相同时才叠加；个人选了别的预设，就从那个预设的默认值开始，不会把站点的品牌色混进另一套配色里。
- 只覆盖了部分颜色时，依赖它的颜色重新推导而不是沿用预设：改了 `accent`，`accent_ink`、`on_accent`、`selected`、悬停色、浅底色、焦点环都按新色计算；改了 `bg`/`text`，悬停、代码块底色和粗分隔线重算；只给浅色强调色时，深色强调色自动生成一档更亮、对比度足够的同色。
- 推导出的文字色保证 4.5:1；显式写死的颜色不会被修改，由对比度检查拦下。

```ts
import { resolveTheme, buildCss, contrastErrors, diffFromPreset } from '@note/theme';

const t = resolveTheme({ site, personal });   // 两者都可为 null
if (contrastErrors(t).length) { /* 拒绝保存，explain(c) 给出原因 */ }
const css = buildCss(t);                       // :root 浅色 + prefers-color-scheme 深色 + data-theme 手动切换
const minimal = diffFromPreset(t, t.base);     // 只保留与预设不同的字段，用于保存或导出
```

## 对比度规则

浅色、深色两套都检查（`checkContrast`）：

- 错误（不能保存）：正文、次级与辅助文字对主背景和侧栏，正文对卡片和高亮底，按钮文字对强调色，强调文字对主背景和选中底，都要 ≥ 4.5:1；强调色对主背景 < 1.5:1（按钮和选中项几乎看不见）。
- 提示（可以保存）：焦点环与强调色按钮对主背景 < 3:1。按钮靠文字识别，焦点环这时自动改用强调文字色。

## CSS 变量

`buildCss` / `themeVars` 输出的变量是各端样式的唯一来源，界面代码不写颜色字面量。主要有：

- 颜色：`--accent` `--accent-ink` `--on-accent` `--bg` `--panel` `--surface` `--surface-2` `--line` `--line-strong` `--text` `--text-2` `--text-3` `--selected` `--mark` `--hover` `--accent-hover` `--accent-soft` `--focus` `--ok` `--warn` `--danger` `--danger-soft` `--code-bg` `--code-num`，以及派生的 `--ring` `--glow` `--scrim` `--skeleton` `--shadow-pop` `--shadow-card` 等。
- 排版：`--font-ui` `--font-read` `--mono` `--read-size` `--read-lh` `--read-width` `--read-h1/h2/h3` `--fs-xs…xl`。
- 形状与密度：`--r-s/m/l/xl` `--r-btn` `--row` `--ctl` `--pad`；`soft` 的分层外壳 `--shell-inset` `--shell-radius` `--shell-shadow`。

手动模式用 `<html data-theme="light|dark">`，不设则跟随系统。

## 新增一个预设

1. 复制 `presets/crisp.json` 为 `presets/<id>.json`，`id` 与 `base` 都写新名字；12 个颜色键和 `tokens`（`surface_2` `hover` `line_strong` `accent_hover` `accent_soft` `focus` `ok` `warn` `danger` `danger_soft` `code_bg` `code_num`）浅深两套都要写全，`typography`、`shape`、`density` 也写全。
2. 在 `src/types.ts` 的 `BASES` 加上新名字，在 `src/presets.ts` 导入并加入 `PRESETS`、`PRESET_ORDER`、`PRESET_NOTES`（一句话特点）。
3. 服务端 `apps/server/src/theme.rs` 的 `base` 白名单要同步加上，否则保存会被拒绝。
4. `npm test && npm run build`：预设不完整或对比度不达标都会失败。

## 示例：品牌模板

公司蓝 + 宋体正文 + 稍宽版心，深色只给强调色，其余沿用纸感预设并自动推导：

```json
{
  "schema": 1,
  "id": "acme-blue",
  "name": "Acme 蓝",
  "base": "paper",
  "colors": {
    "light": { "accent": "#1f4fa3" },
    "dark":  { "accent": "#8fb0ec" }
  },
  "typography": { "reading_font": "serif", "reading_size": 17, "reading_width": 720 },
  "shape": { "radius": "default" }
}
```

管理员在 Web「设置 → 外观」导入后点「设为站点默认」，或在服务器上 `note-server theme set acme-blue.json`。
