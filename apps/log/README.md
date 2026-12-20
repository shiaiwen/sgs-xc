# 小抄更新日志

静态站点，域名 [https://log.95chong.cn](https://log.95chong.cn)。页面在构建时生成。左侧是版本列表，右侧是该版本的说明。

## 本地运行

在仓库根目录执行：

```bash
npm run dev:log
```

浏览器打开 http://localhost:3010 。

## 用命令生成

在 `apps/log` 目录执行：

版本号跟小抄同一个号，以 `apps/extension/package.json` 里的 `version` 为准。当前是 `1.0.41`。

```bash
npm run new-release -- --version 1.0.41 --today --note "修复记牌闪一下" --recent "下载页补了安装说明"
```

仓库根目录用下面这条，参数相同：

```bash
npm run log:new -- --version 1.0.41 --today --note "修复记牌闪一下" --recent "下载页补了安装说明"
```

不写 `--version` 时，按 `content/releases` 里最高的版本号把最后一段加一。`--bump minor` 升中间那段，`--bump major` 升第一段。发布时仍写成小抄当前的版本号。

`--note` 是本次更新，`--recent` 是近期更新，都可以重复，一次一条。不写 `--recent`，文件里就没有近期更新这一节。日期不写就是上海当天，也可以用 `--date 2026-10-27`。

同名文件已经存在时，命令会失败，原来的文件不动。确定要重写再加 `--force`。只看内容、不写文件，加 `--dry-run`。

不带 `--note`，并且是在本机终端里直接运行时，会一行一行询问，空行结束。

## 发版时怎么维护最省事

推荐日常只改 **`content/releases/_draft.md`**：一行一条，以 `-` 开头。改功能顺手记一笔，不用想版本号。

根目录执行 **`npm run release`** 时流程是：小抄打包并给 `package.json` 末位加一 → 若没有 `content/releases/<新版本>.md`，就用 `_draft.md` 自动生成并清空草稿 → 最后 **`npm run deploy`** 把站点推到 log.95chong.cn。

这一版已经手写好了完整 md，就放在 `content/releases/<版本>.md`，发版会跳过生成。

临时用命令写一版：`npm run log:new -- --version … --note "…"`，参数见上文。

## 新增一版

也可以自己在 `content/releases` 新建 `.md`。文件名用小抄的版本号，例如 `1.0.41.md`。上面的命令会写成 `<版本号>.md`。版本号和日期写在开头，正文用 Markdown。

```md
---
version: "1.0.41"
title: "小抄 1.0.41"
date: "2026-10-28"
---

## 本次更新：

- 写下这一版改了什么。

## 近期更新：

- 补一条稍早的变化。没有就删掉这一节。
```

`version` 和 `date` 必填，并且都要加引号。`title` 不写时，页面标题用`小抄`加版本号。

列表按日期从新到旧排。同一天再按版本号从高到低排。版本号不要重复，重复时构建会失败。

## 部署

1. DNS 给 `log.95chong.cn` 加一条 A 记录，指向和门户同一台机器。
2. 确认服务器证书包含 `log.95chong.cn`。参考配置沿用 `/etc/nginx/ssl/fullchain.cer` 和 `/etc/nginx/ssl/95chong.cn.key`，只有证书里已经有这个域名时才能直接用。
3. 把 `deploy/log.nginx.conf` 放到服务器 Nginx 配置目录，然后重载 Nginx。站点目录是 `/opt/log/dist`。
4. 在 `apps/log` 执行 `npm run deploy`。脚本会先构建，再上传到服务器。

默认上传到 `admin@123.56.3.130:/opt/log`。要换机器或目录，设置 `LOG_SSH` 和 `LOG_REMOTE`。没设 `LOG_SSH` 时会沿用 `XC_SSH`。

## 历史安装包归档（从 1.0.70 开始）

在日志站选择带`可下载`的版本，即可下载该版微端手动安装包，查看大小与 SHA-256。
没有真实产物的旧日志不展示下载按钮，不回填猜测包。版本链接：`https://log.95chong.cn/?v=1.0.70`。

- 包：`apps/log/public/downloads/wd-xc-<版本>.zip`（Git 忽略，不提交大文件）。
- 索引：`apps/log/content/downloads.json`（版本、文件名、字节数、SHA-256，随代码提交）。
- 线上包及索引：`https://log.95chong.cn/downloads/wd-xc-<版本>.zip`、`/downloads/index.json`。
- `npm run release` 在正式下载与版本服务上传后，运行 `archive-release`，然后部署日志站。
  归档读取已有 `apps/extension/release`，校验包内 app.zip、xiaochao.js 的发布哈希和脚本版本，绝不重新构建。
- 独立补存已验证的本地正式包：`npm run archive-release -w apps/log`；只归档不升级版本、不发布扩展。
- 日志站 `npm run deploy -w apps/log` 会先合并远端索引并校验已有包，不能把 SSH 错误当空索引。
  同版本同哈希可重复执行；同版本不同哈希失败，禁止覆盖。缺少真实包时失败，不能发布虚假链接。
- 部署只增量覆盖网站页面，**不清空远端 `/opt/log/dist`**，也不让静态构建覆盖 `downloads`。
  历史包保留在远端 `dist/downloads`；新电脑没有旧包也能部署。新包上传前后校验哈希，索引最后更新。
- 从空服务器恢复时须先从备份还原索引中的安装包；Git 只有元数据，不代替二进制备份。

## 历史油猴脚本归档（从下一版本开始）

正式发布时除微端安装包外，还会归档带版本号的油猴脚本，日志站对应版本显示下载入口、大小与 SHA-256。
脚本头部 `@version` 必须与发布清单一致，不回填更早版本。

- 脚本：`apps/log/public/downloads/sgs-xc-<版本>.user.js`（Git 忽略，不提交大文件）。
- 索引：`apps/log/content/userscripts.json`（版本、文件名、字节数、SHA-256、发布时间，随代码提交）。
- 线上脚本与索引：`https://log.95chong.cn/downloads/sgs-xc-<版本>.user.js`、`/downloads/userscripts.json`。
- 服务器最多保留最新 10 个脚本版本。部署时先合并本机与远端索引并校验保留版本的远端文件哈希，再上传缺失脚本、更新索引，最后删除超出 10 个的旧 `.user.js` 文件。
  只清理脚本归档，不动微端安装包和其他下载文件；清理失败只告警，不影响新版本下载。
- `npm run release` 在归档安装包时一并校验并归档油猴脚本。
- 从空服务器恢复时同样需要先从备份还原脚本文件；Git 只有索引元数据。

归档测试（安装包与脚本）：`npm run test:archive -w apps/log`。
