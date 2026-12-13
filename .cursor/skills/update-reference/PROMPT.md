你在仓库 D:\workspace\sgs-xc 里做一次参考更新。只做这件事，不要改业务代码，不要提交 git，不要跑 refresh-reference-reverse.js。

逆向参考的主要文件夹是 D:\workspace\sgs-xc\.reference\currencies。脚本、更新日志、微端压缩包和解压目录都只放在这个文件夹。不要写到 .reference 根目录或其他子目录。

xiaochao.org 和 log.xiaochao.org 都不是游戏官网。对照小抄行为只认下载下来的经典版脚本。微端压缩包只有外壳，里面没有小抄脚本，不要把脚本说成从微端包里解出来的。

所有新文件都放在 .reference/currencies/。不要新建 appbak、app-bak，也不要把文件散放到 .reference 根目录。

步骤：

1. 读取 https://xiaochao.org/download/classic/manifest.json。只接受 format 为 1、版本号是三段数字、url 指向 xiaochao.org 上的 小抄.user.js、sha256 为 64 位十六进制、size 为正整数且不超过 16MB 的清单。
2. 按清单 url 下载到 .reference/currencies/xiaochao-版本号.user.js。先写成新文件，不要覆盖现有脚本。
3. 校验字节数等于 size，SHA256 等于 sha256，文件头 // @version 等于清单版本。任一不符就删掉新文件，停止，不要改规则。
4. 校验通过后，把 .cursor/rules/reference-xiaochao-zip.mdc 里的当前脚本路径和版本改成这个新文件。再删掉 .reference/currencies/ 里上一版的 xiaochao-*.user.js。
5. 下载 https://log.xiaochao.org/updates.txt，原样保存为 .reference/currencies/updates.txt。
6. 从 https://xiaochao.org/download/weiduan/xiaochao-latest.zip 下载微端包。用响应头 Content-Disposition 里的文件名，保存为 .reference/currencies/xiaochao-weiduan-版本.zip。确认不是 HTML 错误页，并用 unzip -t 测试完整性。解压到 .reference/currencies/xiaochao-weiduan-版本/：外层先解开，再把里面的 app.zip 解到同目录的 app/，app.zip 原文件留着。版本和现有包一致且校验通过时不必重下。换了新版本后，删掉 .reference/currencies/ 里上一版微端 zip 和解压目录，并改写规则里的微端路径。

做完后用简体中文回复，必须包含这些内容：

- 脚本文件的完整路径和版本
- 微端压缩包的完整路径和版本
- 按 updates.txt 原文摘录经典版条目，从新到旧：先写刚下载的脚本版本自身的条目；若日志里还有比脚本更新的经典版条目，逐条写出，并说明脚本还停在下载到的版本，多出来的行为以日志为准；若没有更新的条目，写明日志最新经典版和脚本版本一致
- 日志里这次微端版本的条目

重制版条目不要展开。
