---
title: 安装与下载教程
description: 下载小抄，了解如何切换微端大区、安装浏览器脚本，以及排查版本号不显示的问题。
---

## 下载入口

- **下载页（推荐，自动获取最新版）**：[xc.95chong.cn/downloads](/downloads)
- **油猴脚本直链**：[安装 / 更新小抄脚本](/downloads/sgs-xc.user.js)（需先安装 [Tampermonkey 篡改猴](https://www.tampermonkey.net/)）
- **历史版本与更新日志**：[log.95chong.cn](https://log.95chong.cn/)

## 微端怎么从 OL 服切换到 4399、快玩或百度区？

**第一步：** 在微端登录页面，点击左上角的"切换大区"。

![微端左上角的"切换大区"按钮](../../public/faq/install-guide/switch-region.png)

**第二步：** 在弹窗中选择账号所在的大区（4399、快玩或百度）。等待页面刷新后，使用对应平台的账号登录。

![切换游戏大区弹窗中的 OL、4399、快玩和百度选项](../../public/faq/install-guide/region-list.png)

**注意：** 切换大区只会刷新当前页面，不会更改下次启动微端时的默认大区。

## 浏览器油猴脚本安装

1. 在浏览器中安装 [Tampermonkey 篡改猴](https://www.tampermonkey.net/) 扩展。
2. 点击[脚本小抄](/downloads/sgs-xc.user.js)，在弹出的 Tampermonkey 页面确认安装或更新。
3. 在篡改猴的管理面板中确认小抄脚本已启用，然后刷新游戏页面。

### 浏览器安装小抄后，仍然看不到版本号怎么办？

先检查浏览器是否允许篡改猴运行用户脚本。以 Chrome 为例：

**第一步：打开篡改猴的详情页。** 在地址栏输入 `chrome://extensions/` 并按回车，找到"篡改猴"，确认扩展已启用，再点击"详情"。

![点击篡改猴卡片左下角的"详情"](../../public/faq/install-guide/tampermonkey-details.png)

**第二步：开启"允许运行用户脚本"。** 在详情页向下滚动，找到"允许运行用户脚本"，打开右侧开关。

!["允许运行用户脚本"右侧的开关已开启](../../public/faq/install-guide/allow-user-scripts.png)

回到游戏页面，**刷新页面并进入大厅**，查看小抄版本号是否显示。

安装或使用遇到问题，可以前往[需求与 bug 反馈](/feedback/new)提交工单。
