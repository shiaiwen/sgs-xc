---
name: update-reference
description: >-
  更新本仓库的小抄逆向参考。从 xiaochao.org 下载经典版脚本和微端压缩包，按清单校验并解压微端包，改写参考规则里的当前文件，并把 log.xiaochao.org 的更新日志告诉用户。
  在用户说更新参考、刷新参考工程、下载最新小抄脚本、下载微端包、看更新日志、对照 xiaochao.org 经典版，
  或要动 .reference/currencies 里的参考脚本时使用。
---

# 更新参考工程

逆向参考的主要文件夹是 `.reference/currencies/`。脚本、更新日志、微端压缩包和解压目录都只放在这里。

对照小抄行为只认从 xiaochao.org 下载的经典版脚本。那里不是游戏官网。微端压缩包不是脚本来源。

## 当前文件

先读 `.cursor/rules/reference-xiaochao-zip.mdc`，里面写的路径才是当前对照文件。不要凭记忆沿用旧版本号。

## 不要拿来对照行为

- `.reference/currencies/` 以外的旧脚本、旧微端包已经删除，不要再找 `appbak/`、`app-bak/`。
- `.reference/docs/reference-reverse-index.md` 里的行号来自 1.6.84，不能套到新脚本上。
- 微端解压目录里没有 `xiaochao.js`。不要把下载的脚本说成从微端包里解出来的。

`.reference/currencies/` 不进 git，也不要在 `src/features/**` 里依赖或注入这份脚本。

## 更新步骤

1. 拉取 `https://xiaochao.org/download/classic/manifest.json`。只接受 `format` 为 1、版本号是三段数字、`url` 指向 `xiaochao.org` 上的 `小抄.user.js`、`sha256` 为 64 位十六进制、`size` 为正整数且不超过 16MB 的清单。
2. 按清单里的 `url` 下载到 `.reference/currencies/xiaochao-<版本>.user.js`。不要覆盖当前对照文件，先写成新文件。
3. 校验文件字节数等于 `size`，SHA256 等于 `sha256`，文件头 `// @version` 等于清单版本。任一不符就删掉新文件，不要改规则。
4. 校验通过后，把 `.cursor/rules/reference-xiaochao-zip.mdc` 里的当前路径改成这个新文件。上一版脚本从 `.reference/currencies/` 删掉。
5. 拉取 `https://log.xiaochao.org/updates.txt`，原样保存为 `.reference/currencies/updates.txt`。这个地址不是游戏官网。日志里比刚下载的脚本新的经典版条目，对照行为时以日志为准。
6. 下载微端压缩包并解压，都放在 `.reference/currencies/`。入口是 `https://xiaochao.org/download/weiduan/xiaochao-latest.zip`。用响应头 `Content-Disposition` 里的文件名，保存为 `.reference/currencies/xiaochao-weiduan-<版本>.zip`。确认是 zip 而不是 HTML 错误页，并用 `unzip -t` 测完整性。解压到 `.reference/currencies/xiaochao-weiduan-<版本>/`：外层先解开，再把里面的 `app.zip` 解到同目录的 `app/`，`app.zip` 原文件留着。同版本目录已存在且 zip 校验一致时不必重下。换了新版本后，删掉 `.reference/currencies/` 里上一版微端 zip 和解压目录。微端包只有外壳，里面没有小抄脚本，不要把它当成脚本来源。

## 回复里必须告诉用户

每次更新都要在回复里写出更新日志，不能只说已经下载。按日志原文摘经典版条目，版本从新到旧：

- 刚下载的脚本版本本身的条目
- 比这份脚本更新的经典版条目。有这些条目时写明：脚本还停在下载到的版本，多出来的行为以日志为准
- 没有更新的条目时，写明日志最新经典版和脚本版本一致
- 这次下载到的微端版本，以及日志里该版本的微端条目

重制版条目不展开，除非用户这次正问到它们。

不要为了更新参考去跑 `refresh-reference-reverse.js`。那个工具默认仍指向旧微端包，并会改写 `xiaochao.js`。

## 微端怎么把脚本跑起来

这只说明外壳，不是参考脚本的存放位置。

- 地址在微端 `app/script-manifest.js`。经典版清单是 `https://xiaochao.org/download/classic/manifest.json`，脚本是 `https://xiaochao.org/download/小抄.user.js`。重制版是另一份清单和 `小抄重制版.user.js`，不作为本仓库的主要对照文件。
- `app/script-store.js` 先拉清单再拉脚本，核对版本、大小和 SHA256，写入微端用户数据目录的 `classic.json`。跟踪更新关掉时只用这份缓存。
- 游戏页 `app/script/electron_renderer.js` 在文档一开始执行脚本原文，并设置 `__XIAOCHAO_MICROCLIENT_INJECTED__`。地址含 `/220/h5_2/` 用经典版，含 `/220/miniGame/` 用重制版。
- 若这一步没有缓存，`app/script/electron_frame.js` 会在页面加载后再要一次。经典版可以再下 `小抄.user.js` 并插入 `script` 标签。重制版没有缓存就不再临时下载。
