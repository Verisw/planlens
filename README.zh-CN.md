<div align="center">

# PlanLens

**面向 AI 编程 Agent 的纯本地蓝图透视、客观验真与长周期上下文工作台。**

把 AI 动辄几百行的文字方案和黑盒代码改动，翻译成一眼能看懂的依赖关系图、显式拍板卡片、客观 Git/测试验真、可折叠的迭代交付胶囊，以及确定性的四层防漂移上下文系统——严格绑定 `127.0.0.1` 运行，**零运行时依赖**、**不强依赖任何第三方终端**。

[English](README.md) · [简体中文](README.zh-CN.md)

[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18-18181b?style=flat-square)](https://nodejs.org/)
[![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-16a34a?style=flat-square)](package.json)
[![Local-Only](https://img.shields.io/badge/bind-127.0.0.1%20only-2563eb?style=flat-square)](#安全边界)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-52525b?style=flat-square)](LICENSE)

<br />

<img src="docs/assets/workbench-dag-en.png" alt="PlanLens 曜石暗色工作室界面 — 交互式依赖图与节点详情" width="100%" />

</div>

---

## 为什么需要 PlanLens？

长时间或大批量用 AI 写代码时，文件落地很快，但**人很容易跟不上进度、看不懂黑盒改动**：

| 以前（大段纯文字方案 & 黑盒 Diff）         | 现在（`planlens`）                                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| 500 行 Markdown 方案把关键风险埋在字里行间 | **交互式依赖图（DAG）**：节点由来、上下游关系、大白话变化摘要与输入/输出示例                                                           |
| AI 的隐含假设悄悄落地成线上 Bug            | **显式拍板卡片**：标注 `低 / 中 / 高` 风险、备选方案与改选后果，一键 `批准` / `改选` / `驳回`                                          |
| AI 口头说 _“已测完没问题”_ 却没有证据      | **客观验真**：核对真实 Git 改动、绑定 `evidence.json` 测试结果、自动后台复验保绿，并扫描新增行里的 `TODO` / `mock` / `stub` 假完成占位 |
| 计划外改了别的文件却没人发现               | **可解释的计划外改动**：说明由哪个改动引起、本文件改动理由，并智能推荐归属节点                                                         |
| 需求叠加多轮后 AI 忘老决策、步调漂移       | **四层确定性上下文引擎**：路径作用域红线、已封存迭代 1 行摘要、冷存档（`.planlens/iterations/iter-N.md`）与 Tier 1 的 45% 预算护栏     |
| 开了多个终端来回复制粘贴审批结果           | **双向实时闭环**：网页拍板/打回/提新需求直接回传挂载终端（`planlens wait`）或派发给任意 AI CLI                                         |

---

## 完整 6 阶段开发生命周期

PlanLens 不只是「看计划的图」，你可以在一个工作台里推完整个项目生命周期：

```mermaid
flowchart LR
  A["1. 拍板决策\n（假设与方案对比）"] --> B["2. 派发执行\n（任意 AI CLI 或终端）"]
  B --> C["3. 开发追踪\n（活 DAG + 实时改动）"]
  C --> D["4. 客观验真\n（自动复验 + 现场试跑）"]
  D --> E["5. 人工验收\n（通过 / 打回联动返工）"]
  E --> F["6. 交付折叠\n（本地 commit + iter-N 胶囊）"]
  F -.->|"跨迭代连线\n与冷存档指针"| A
```

- **自动复验保绿（消除无意义重复审批）**：已验收节点的专属代码发生变动且配置了 `verifyCmd` 时，后台会自动重跑验证。通过即自动保持 **`✓ 已验收`**，只有失败或出现诚实告警才退回提醒你。
- **每轮交付自动折叠**：在 **`交付收尾`** 完成本地 commit（或点 **`封存已验收`**）后，本轮已验收能力自动收拢为 **「已交付」绿色虚线胶囊**（含能力数与短 commit SHA），并保留跨迭代因果连线指向下一轮需求，支持随时展开/折叠。

---

## 界面预览

### 双工作室主题（曜石暗色 & 纸感浅色）

<p align="center">
  <img src="docs/assets/workbench-light-en.png" alt="PlanLens 纸感浅色工作室界面" width="100%" />
</p>

### 迭代交付折叠与跨迭代血缘

<p align="center">
  <img src="docs/assets/iteration-folding-en.png" alt="PlanLens 迭代交付折叠胶囊与跨轮依赖连线" width="100%" />
</p>

### 四层上下文与防漂移中心

零额外 LLM Token：全局/路径作用域红线、已锁定决策台账（支持一键晋升全局红线）、`Context-Rev` 版本盖章与 100 分一致性体检。

<p align="center">
  <img src="docs/assets/context-center-en.png" alt="PlanLens 上下文与防漂移中心（含路径作用域红线）" width="100%" />
</p>

---

## 3 秒快速体验（无需 Git 仓库）

```bash
git clone https://github.com/Verisw/planlens.git
cd planlens
npm install && npm run build
node dist/cli.js --demo
```

自动打开 `http://127.0.0.1:4310/` 交互式演示工作台，**零磁盘写入**、**无需 Git 仓库**，顶部可一键切换 **`中文`** / **`EN`**（或通过 `?lang=zh` / `?lang=en` 指定）。

---

## 独立可用 —— 不强依赖 Orca

**PlanLens 完全不需要安装 Orca 也能 100% 完整使用**。它通过统一执行器接口适配主流 AI 编程工具：

| AI 工具 / 环境               | 接入方式                                               | 能力说明                                                                                                  |
| ---------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Claude Code**              | `planlens hook install --target claude`                | `PostToolUse` 被动记录证据 + `PreToolUse(ExitPlanMode)` 阻塞审批门禁 + `claude -p` 后台执行               |
| **Gemini CLI / Antigravity** | `planlens hook install --target gemini`                | `AfterTool` 被动记录证据 + `BeforeTool(exit_plan_mode)` 阻塞审批门禁 + `agy` / `gemini` 执行器            |
| **Cursor**                   | `planlens hook install --target cursor`                | `afterFileEdit` / `afterShellExecution` 被动记录 + `planlens wait` 回传                                   |
| **Codex CLI**                | `planlens wait` / `codex exec` 执行器                  | 结构化反馈回传 + 自动探测本机 CLI                                                                         |
| **自定义 CLI 执行器**        | `.planlens/runners.json` 或 `~/.planlens/runners.json` | 任意可执行文件，支持 `argsTemplate: ["--prompt", "{{prompt}}"]` 及可选 `modelArgsTemplate` / `models`     |
| **按终端自选模型**           | 新需求 / 节点派发 / AI 整理蓝图 / 新建工作区           | 每个执行器独立选择模型（支持 Orca 实时模型探测、内置预设与自定义模型 ID），自动透传 `--model` 并独立记忆  |
| **仅存需求箱**               | 内置 `Inbox Only`                                      | 生成带上下文包的 `.planlens/request-*.md`，随时粘贴给任意 AI                                              |
| **Orca _（可选增强）_**      | 自动探测本机 `orca` CLI                                | 额外解锁：一键接入/创建 Worktree、在 Orca 内开可见交互终端 tab、聚焦窗口、**验收/重派后自动回收终端 tab** |

### 接入真实项目

```bash
cd /path/to/your/repo

# 初始化 .planlens/blueprint.json（锁定当前 HEAD SHA）并安装 Agent 协议 SKILL.md
node /path/to/planlens/dist/cli.js init --skill

# 可选：从已有 Markdown 计划稿或 Git 改动自动生成初始蓝图
node /path/to/planlens/dist/cli.js init --from-plan

# 启动本地工作台
node /path/to/planlens/dist/cli.js open

# 自动探测并安装原生终端钩子
node /path/to/planlens/dist/cli.js hook install --target auto
```

---

## 长周期上下文工程（0 额外 LLM Token）

借鉴 Anthropic Context Engineering、Claude Code 作用域规则、Cursor `.mdc` globs、Cline Memory Bank 与 Append-only ADR 实践，针对活 DAG 做了纯确定性适配：

| 层级                        | 包含内容                                                                                           | 长周期防膨胀策略                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Tier 1 · 固定记忆**       | 全局目标、基线引用、全局与**路径作用域红线**（如 `paths: ["ui/src/**"]`）、活跃 ADR、`Context-Rev` | **45% 预算护栏**；与当前模块无关的作用域细则自动跳过                       |
| **Tier 2 · 当前活跃上下文** | 直接上游 2 跳、行为变化、文件范围与并行/返工兄弟节点                                               | 聚焦当前任务，避免多 AI 并行撞车                                           |
| **Tier 3 · 里程碑地图**     | 已封存迭代（**每轮只占 1 行摘要**）+ 其余活跃节点                                                  | 在 `tokenBudget`（`800–8000`）下阶梯压缩（`full` → `compact` → `minimal`） |
| **Tier 4 · 护栏与冷存档**   | 防幻觉条款与冷存档指针（`.planlens/iterations/iter-N.md`）                                         | 仅在真正修改历史老模块时按需读取                                           |

- **100 分一致性体检**：检测已验收节点证据过期、运行中任务持有旧 `Context-Rev`、返工阻塞、未细化空壳节点、`expectedFiles` 重叠、计划外改动、缺少 `verifyCmd` 及固定记忆臃肿（`tier1_bloat`）。
- **漂移策略（`warn` \| `block`）**：高风险漂移时可警告或拦截新需求派发（支持显式勾选强制派发）。

---

## 常用 CLI 命令

| 命令                                                                                 | 说明                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `planlens` / `planlens open [--port 4310] [--plan plan.md] [--no-open] [--readonly]` | 启动纯本地工作台服务（`127.0.0.1`）                                |
| `planlens --demo [--port 4310] [--no-open]`                                          | 启动零磁盘写入交互式演示模式                                       |
| `planlens init [--from-plan] [--skill [dir]]`                                        | 初始化锁定 `HEAD` SHA 的蓝图并可选安装 `SKILL.md`                  |
| `planlens wait [--timeout <sec>] [--json]`                                           | 挂起等待网页确认/新需求，结构化结果输出到 `stdout`                 |
| `planlens run [--node <id>] [--all-changed] -- <cmd...>`                             | 实时流式透传命令输出并写入 `.planlens/evidence.json`               |
| `planlens verify --cmd "<cmd>" [--node <id>] [--all-changed]`                        | 执行验证命令并记录证据，原样透传退出码                             |
| `planlens status [--json] [--plan plan.md]`                                          | 输出节点状态、诚实告警与计划外改动（有失败/漂移返回退出码 `2`）    |
| `planlens context [--sync] [--json]`                                                 | 检查上下文健康度与 `Context-Rev`，同步 `.planlens/context-pack.md` |
| `planlens hook install --target <auto\|claude\|cursor\|codex\|gemini\|all>`          | 安装原生终端钩子                                                   |
| `planlens note [--node <id>] "<message>"`                                            | 向工作台实时推送一条进度备注                                       |

---

## 中英文全栈双语

- 界面文案内置 100% 键名对称的 `en` / `zh` 词典（由 `test/i18n.test.ts` 严格校验）。
- 演示模式内置完整双语覆层。
- 后端执行器名称、语义连线标签、需求/节点/蓝图整理派单提示词、建议 commit 消息、交付摘要与迭代冷存档均跟随当前语言动态生成，并有自动化单测保证英文模式下 **0 中文泄漏**。

---

## 安全边界

- **仅监听回环地址**：严格绑定 `127.0.0.1`，绝不监听 `0.0.0.0`。
- **`Host` 与 `Origin` 校验**：拒绝非本机来源请求（`403`），防 DNS 重绑定与跨域攻击。
- **零遥测、零外发**：所有解析、Git 检查、扫描、上下文编译与本地提交均完全在本机执行。
- **安全执行进程**：Git 与自定义执行器使用 `execFile` / `spawn`（`shell: false`），页面执行 `verifyCmd` 前弹窗确认命令原文。
- **安全移出工作区**：舰队「移出」仅停止对应本地服务并从 `~/.planlens/registry.json` 注销，**绝不删除**任何项目代码、Git Worktree 或 `.planlens/` 记录。
- **仅限本地 commit**：`交付收尾` 自动排除 `.planlens/`，绝不自动 push 或合并远程分支。
- **只读与演示隔离**：`--readonly` 拦截全部写接口；`--demo` 零磁盘写入。

---

## 开发与测试

```bash
npm install
npm run smoke    # 服务端编译 + 前端构建 + UI 类型检查 + CLI 校验 + 全量 Vitest
```

共 20 个测试套件（114 个测试用例），覆盖协议校验、Git 差异检查、诚实扫描、返工联动、共享文件归属转移、舰队代理隔离、移出工作区、Orca 终端自动回收（隔离 mock）、自动复验保绿、迭代折叠/归档、四层上下文工程、双语零泄漏与 UI 设计规范检查。

---

## 开源协议

[GNU General Public License v3.0 (GPL-3.0)](LICENSE) © 2026 Verisw / planlens contributors
