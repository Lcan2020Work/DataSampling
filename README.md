# 数据快速更新与页面展示说明

本文档用于把新的 Target / Sim 采样 Excel 表格快速更新到页面，并生成可直接发给别人查看的单文件 HTML。

## 一、环境准备（仅首次）

需要 Node.js（建议 20.x 及以上）。在项目根目录执行：

```powershell
npm install
```

## 二、三步完成更新

1. **放入表格**：把新的 `.xlsx`（或 `.xlsm`）表格放到 `src/data/latest/` 目录。
   - 目录里只有一份时直接使用该份。
   - 有多份时，脚本自动选择**修改时间最新**的一份，并在终端列出被忽略的文件。
   - `~$` 开头的 Excel 临时文件会被自动忽略。
2. **执行更新命令**：在项目根目录运行：

   ```powershell
   npm run update
   ```

3. **拿到分享文件**：命令执行完成后，项目根目录会生成：

   ```text
   Target and Sim Compare <YYYYMMDD-HHmmss>.html
   ```

   例如：`Target and Sim Compare 20261217-181808.html`。该文件为单文件 HTML（样式、脚本、数据已全部内联），直接复制发给别人，用浏览器打开即可查看页面效果。

> 同时 `dist/index.html` 也会随 `vite build` 同步更新。

## 三、脚本自动完成了什么

`npm run update` 等价于执行 `node tools/update-from-latest.cjs`，流程如下：

1. 扫描 `src/data/latest/`，选出最新一份表格。
2. 读取表格中的 `target_case1_samples` 和 `sim_case1_samples` 两张工作表。
3. 解析并合并逐行数据（网元/端口/放大器/OCH 行）与 OCM 64 频点数据（S2–S5 各 64 个频点）。
4. 重写 `src/data/demo.js` 中的数据区：`ROWS / S8 / OT / O8 / DBV`（保留文件其余查询函数与位置拓扑 `POS`）。
5. 自动加载生成后的 `src/data/demo.js` 与 Excel 原始值逐项校验：
   - 校验不通过时自动还原 `demo.js` 并报错退出，不会留下半成品数据。
6. 执行 Vite 构建，并把构建产物复制为根目录下带时间戳的 HTML 文件。

## 四、表格格式要求

- **工作表名**：包含 `target_case1_samples`（Target 数据）与 `sim_case1_samples`（Sim 数据）。
- **列结构**（前 13 列）：
  - 第 1 列：`NE`（S1–S6）
  - 第 2 列：`MO / object`（OCH / PORT / AMPLIFIER / OCM）
  - 第 3 列：`name/index`（如 `PORT-1-1-LINE`、`AMPLIFIER-1-1-BAL`、`OCM-186150000`）
  - 第 4 列：`leaf / metric`（`INPUT-POWER` / `OUTPUT-POWER` / `OSNR` / `OPTICAL-POWER`）
  - 第 5–13 列：9 个 KEY 对应值（`-3` 到 `5`）；缺失值写 `-` 或留空。
- **Non-OCM 行**：Target 与 Sim 按 `NE + MO + name + leaf` 自动匹配；只存在于一张表的行（如仅 Sim 存在的 MPO1 占位行）也会保留展示。
- **OCM 行**：`name/index` 使用 `OCM-频率` 格式（如 `OCM-186150000`），频率需属于页面支持的 64 个频点（L 波段 186150–190800，C 波段 191400–196050，步进 150）。
- OCH 行跨波段按 slot 维度（网元 + 指标，忽略名称）对齐，名称原样保留，不再按固定槽位号替换（槽位 / 端口命名可随表格变化）。

## 五、常用其他命令

| 命令 | 说明 |
| --- | --- |
| `npm run update` | 更新数据 + 构建 + 生成根目录带时间戳 HTML（推荐） |
| `npm run update -- --no-build` | 只更新 `src/data/demo.js`，不执行构建、不生成 HTML |
| `npm run dev` | 本地开发服务器，实时预览 |
| `npm run smoke` | 运行冒烟测试（挂载、图表渲染、交互、持久化、dispose 释放等） |
| `npm run build` | 仅构建到 `dist/index.html` |

## 六、注意事项

- **数据文件是生成产物**：`src/data/demo.js` 的数据区每次执行 `npm run update` 都会被覆盖；若手工改过 `demo.js` 数据，请先备份。
- **浏览器缓存**：每次更新会刷新数据版本号 `DBV`，页面会自动丢弃 `localStorage` 中旧版本数据；如仍看到旧图表，请强刷页面（`Ctrl + F5`）。
- **不要删改脚本模板结构**：`tools/update-from-latest.cjs` 依赖 `src/data/demo.js` 中的 `const S8 = [` 与 `const DBV = ...` 结构进行替换。
- **HTML 命名**：每次执行都会按当前时间生成新文件，不会覆盖历史分享文件；不需要的旧 HTML 可自行清理。
- 更新完成后建议至少打开一次生成的 HTML 检查数据展示是否正常；需要自动化验证时可运行 `npm run smoke`（要求 18 项全部通过）。
