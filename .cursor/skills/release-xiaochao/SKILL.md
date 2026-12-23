---
name: release-xiaochao
description: >-
  执行或解答本仓库的小抄快速发版流程（目标 2 分钟内完成）：并行准备草稿与线上核对、统一用根目录 npm run release 并行构建打包与三路远端上传、串联核验线上清单后再按需发全服公告。
  在用户说发版、发新版本、发布小抄、快速发版、打包上线、发更新公告、发远程通知，或询问发版流程和线上更新状态时触发。
---

# 小抄发版流程（目标 2 分钟内）

统一入口是根目录 `npm run release`（`tools/release.js`）。流水线已做并行化与 SSH 批量化，脚本自身目标耗时在 120 秒以内；操作者（Agent）也要减少工具往返和串行等待，才能把“从调用到发版结束”压进 2 分钟。

`apps/extension/docs/发版.md` 里还留有旧路径（如 `d:\workspace\sgs-extension`）和旧手动步骤，不要照旧手动拆步部署，一律走 `npm run release`。

## 强制红线

- **未经明确指令绝不打包或发版**：日常改代码只做验证，不跑 `pack` / `build` / `release` / `deploy`。只有用户明确要求发版（或明确指定某一步打包/部署）时才执行，遵循 `.cursor/rules/no-build-without-request.mdc`。
- **公告顺序不可逆**：全服新功能公告只能在 `npm run release` 全部成功、且线上清单 `https://xc.95chong.cn/downloads/manifest.json` 已变成新版本之后发送。禁止发版前或发版中途发公告。
- **不擅自提交或推送 git**：发版脚本只写文件、不提交 commit。发版前后都不要自行 `git commit` / `git push`，需要提交先征得用户同意。
- **不泄露口令**：公告口令读取自本机 `apps/server/.env` 的 `XC_ADMIN_TOKEN`，不要打印、读取外发或写进公告正文。
- **禁用直角引号**：技能文案、公告、文档中禁止使用 U+300C / U+300D，引用用半角双引号（AGENTS.md 强制规则）。
- **临时文件不要写进 `scratch/`**：按仓库规则 `scratch/` 禁止写入；临时脚本用根目录 `.tmp-` 前缀并在用完后删除。

## 关键事实

- **小抄版本号**：写在 `apps/extension/package.json` 的 `version`（当前如 `1.0.100`）。根目录 `package.json` 的版本不是小抄版本，微端壳自身版本也与它无关。
- **自动递增版本号**：`npm run release` 第一步 `pack` 带 `RELEASE_BUILD=1`，先把 `apps/extension/package.json` 末位版本号加 1 写回，再并行跑 lint 与两路 Vite 构建（Vite 配置在启动时读版本号，所以先递增再构建）。公告和核验用打包日志里的新版本号（`脚本 vX.Y.Z`），不是发版前看到的旧号。确需沿用当前版本须用户确认后用 `RELEASE_NO_BUMP=1 npm run release`。
- **lint 与构建并行但门禁仍在**：根目录全量 `npm run lint` 与 electron/userscript 两路构建并行执行，全部通过后才清空 `release/` 产出 zip 与清单；任一失败则打包中止，不生成新版本产物。
- **微端发行壳取自 HEAD**：正式 `pack` 用 `git ls-tree HEAD` 取 `apps/extension/tools/release-app-shell` 的快照，工作区未提交的壳改动不会打进正式包。若本次改了发行壳，需先提醒用户并征得同意后提交，否则包内仍是旧壳；壳文件变动时 `tools/release-shell-version.json` 的 `shellVersion` 会自动 +1，该记录文件也需提交。
- **更新日志来源**：发版前在 `apps/log/content/releases/_draft.md` 写条目，一行一条以 `- ` 开头（可选标题含“近期”的小节写近期更新）。`ensure-changelog` 按递增后的新版本号生成 `<新版本>.md` 并清空草稿。若同名 md 已存在则复用；若草稿缺失或没有 `- ` 条目，在本地准备阶段中止（不上传远端）。
- **2 分钟提速点**（脚本已实现，不要在技能外手改回串行）：
  - 本地准备（更新日志、拷贝门户、归档安装包）三路并行。
  - 三路远端上传并行：门户 downloads、版本服务（锁文件哈希不变且有 `node_modules` 时跳过远端 `npm ci`）、日志站（远端哈希一次批量 SSH 取回，Next 构建与新包上传并行，索引原子替换一次 SSH 完成）。
  - 脚本结束打印 `总耗时 Xs`；失败时等已并发启动的上传落定后汇总报错，避免杀到一半的 scp。

## 快速执行步骤（压时间的关键：少开工具轮次）

### 1. 一轮并行完成发版前检查（约 10~15 秒）

在**同一轮工具调用**里并行发出这些只读请求，不要一轮查一个：

- `curl -s https://xc.95chong.cn/downloads/manifest.json`：确认线上当前 `version`（客户端逐段比较版本，新版本必须更大）。
- `Read` `apps/log/content/releases/_draft.md` 和 `apps/extension/package.json`。
- 如需概括本次发版内容，用 `git diff --stat HEAD` / 已知的本次会话改动整理，不要为发版做无关的全仓探索。

检查 `apps/log/content/releases/` 下是否已有预期新版本对应的 `.md`（`ensure-changelog` 若遇到同名已存在文件会直接复用）。随后用一次 `Write` 把本次真实改动写入 `apps/log/content/releases/_draft.md`，每条 `- ` 开头，不要用 `log:new` 手动指定递增前版本号（会导致与自动 +1 后的版本不一致）。

若本次改动了 `tools/release-app-shell`，先停下来请用户确认提交；否则直接进入下一步。

### 2. 一条串联命令完成发版与线上核验（目标 70~110 秒）

为了少一次模型往返，把发版和只读核验用 `&&` 串在同一条 Bash 命令里执行（发版失败会短路，不会跑核验）：

```bash
npm run release && curl -s https://xc.95chong.cn/downloads/manifest.json
```

- **Bash 工具的 timeout 仍设 300~600 秒**（防网络/SSH 挂死的安全上限），**不要设成 120 秒硬杀超时**；2 分钟是目标预算，慢网络下宁可让它正常跑完也不要截断上传。
- 流水线阶段（`tools/release.js`）：

  | 阶段 | 执行方式 | 包含内容 |
  | --- | --- | --- |
  | 1. 打包小抄 | 串行（后续都依赖版本号和产物） | `npm run pack -w apps/extension`：版本号 +1，并行跑根 lint 与两路 vite build，产出 `app.zip`、`wd-xc-<新版本>.zip`、清单和油猴 payload |
  | 2. 本地准备 | 三项并行 | `ensure-changelog`（生成 `<新版本>.md`、清空草稿）、`copy:portal`（拷到 `apps/portal/public/downloads`）、`archive-release`（更新 `apps/log` 归档与索引） |
  | 3. 远端部署 | 三项并行，等全部落定再汇总结果 | `deploy:downloads -w apps/portal`（只传 downloads，不做整站 build）、`deploy -w apps/server`（锁文件未变跳过远端 `npm ci`）、`deploy -w apps/log`（批量哈希校验 + 并行构建上传） |

- 命令末尾就是线上 `manifest.json` 内容，直接检查它的 `version` 是否等于打包日志中的新版本号。若需要额外确认手动包，再查 `https://xc.95chong.cn/downloads/wd-xc-<新版本>.zip` 与 `app.zip` 是否返回 HTTP 200（不要沿用旧文档里的无版本号 `wd-xc.zip`）。
- **中途失败处理**：终端会指出哪个步骤失败（或线上可能处于中间状态）。
  - 不要继续执行公告，也不要擅自跳步手敲后续上传命令。
  - 把失败步骤、报错摘要、命令末尾/现场 `manifest.json` 版本和已完成步骤告诉用户；修复后是否重跑（默认会再次 +1 版本号）由用户决定。
  - 若失败发生在最后阶段、线上 `manifest.json` 或版本接口**已经是新版本**，不要整条重跑 `npm run release`（会再 +1 造成新版本还没发下载、旧号又跳号）；经用户确认后只补跑失败的官方部署子命令（如 `npm run deploy -w apps/log`，幂等且不重递增版本号），随后重新核验再决定是否发公告。

### 3. 发送全服公告（用户要求或本次发版包含公告时执行）

线上核验通过后从仓库根目录执行：

```bash
npm run notice -- "vX.Y.Z 已发布：新增 xxx 功能，修复 xxx 问题"
```

- 通知正文原样全服展示（`broadcast: true`），`vX.Y.Z` 用真实发布的新版本号，内容来自本次更新日志。
- 外层用半角双引号；正文内部不要嵌套未转义的半角双引号，也不要用直角引号。
- 缺少 `XC_ADMIN_TOKEN` 或接口返回非 `ok` 会非零退出，报告原因即可，不要连发重试造成刷屏。
- 客户端登录拉取一次、之后每 5 分钟拉取一次，用户点“已读”后本机不再重复弹。

### 4. 收尾汇报

回复用户时写清：
- 发布的新版本号、线上 `manifest.json` 核验到的版本、`release.js` 打印的总耗时（若超过 120s 顺带说明耗时大头）。
- 各阶段是否全部完成；若发了公告，写明公告发送成功。
- 提醒本次发版产生、建议随代码一起提交的文件（用 `git status` 核对后列出，不擅自 commit）：
  - `apps/extension/package.json`（版本号递增）
  - `apps/log/content/releases/<新版本>.md`（新增）
  - `apps/log/content/releases/_draft.md`（草稿被清空）
  - `apps/log/content/downloads.json`、`apps/log/content/userscripts.json`（归档索引更新）
  - `apps/extension/tools/release-shell-version.json`（仅当外壳有变动时更新）
