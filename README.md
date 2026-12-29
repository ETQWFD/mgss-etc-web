# 猛鬼宿舍 ETC 修改版 · 网页完整版

在线游玩：**https://etqwfd.github.io/mgss-etc-web/**

《猛鬼宿舍 / 躺平发育》v17.2.1 的 ETC 修改版网页打包：免登录、全模式解锁、内置修改器 / 魔盒 / 黑市 / 联机大厅入口。
网站为纯静态 GitHub Pages，游戏本体位于 `play/`，根目录 `index.html` 是自适应外壳（手机全屏；电脑居中竖屏画框，支持全屏）。

## 玩法与技术栈

- 游戏本体：**LayaAir（LayaBox）HTML5 游戏**，游戏逻辑为 TypeScript/JavaScript 编译后的 JS，在浏览器 WebGL/Canvas 运行。
- 原版安卓壳：LayaNative（Java/JNI + C++ 原生库）；PC 壳：Electron + Node.js。
- 本修改版新增：前端 JS（`etc_boot.js`、`pc_shim.js`）+ Java 桥接 + C++ 原生桥 + Node.js 局域网内核。
- 网页版直接使用 PC 静态包 `pc_web`，不需要登录，单机内容完整可玩（全关卡、修改器、魔盒、黑市、本地存档）。
- **v40 更新**：优化局域网事件缓存/轮询与内存占用（缓解手机进房闪退、卡顿）；修复联机解散/迟到进场竞态与真人身份错乱（两人不再共用身体）；赠送金币/蜜露可在真人之间正常到账；经典模式结束可三选一技能（ETC 面板新增「技能获取」开关，三选一面板支持刷新 3 次）；门等级严格锁定原版最高 15 级粉色门；河神/肌肉蜜獾等盲盒物品开出自建可正常使用；喵喵魔盒支持自选奖励；Service Worker 缓存升级 v40。
- **v39 已有**：真人独立身体/昵称/实时坐标同步、AI 不抢真人房间、退出房主审批、房主退出自动解散、局内实时文字连麦与金币/蜜露赠送。

## 局域网联机边界（请先看）

纯 GitHub Pages 只能托管静态文件，**无法在网站服务器上运行 Node.js 联机内核**。因此：

- 手机/电脑浏览器直接打开网页：**单机完整可玩**；点击“真实局域网联机”会提示本地联机服务未启动。
- 想在电脑浏览器使用网页版的“真实局域网联机大厅”，请在本机运行附带的零依赖助手 `helper/lan_core.js`（需要 Node.js 18+），再刷新网页即可：
  - Windows：双击 `helper/start-lan-helper.bat`，或命令行 `node helper/lan_core.js`
  - macOS / Linux：`node helper/lan_core.js`
  - 助手只监听本机 `127.0.0.1:45911` 控制口，以及局域网 TCP `45912` / UDP `45913`；保持窗口开启。
- 同一局域网内运行该助手的电脑之间可以建房/加入；安装了安卓版（自带原生联机内核）的设备也可以搜索并加入。
- 纯手机浏览器无法运行本地助手，手机端联机请使用安卓 APK 或驱动器。安卓 / PC 下载见：https://github.com/ETQWFD/mgss-etc-mod/releases

## 目录结构

```
index.html            自适应外壳（手机全屏 / 桌面居中竖屏画框）
sw.js                 Service Worker（静态资源缓存 + 503 重试，加速二次打开）
play/                 游戏本体（来自 work/pc_web，约 440 个文件，约 24MB）
helper/lan_core.js    桌面浏览器局域网联机助手（可选）
helper/start-lan-helper.bat  Windows 一键启动助手
favicon.png
.nojekyll
```

## 本地预览

```bash
git clone https://github.com/ETQWFD/mgss-etc-web.git
cd mgss-etc-web
python3 -m http.server 8080
# 打开 http://127.0.0.1:8080/
```

## 发布与更新

本仓库由本地 `work/build_web_repo.py` 生成：将 `work/pc_web`（由 `work/build_pc_web.py` 从核心脚本与 v40 修改 bundle 构建）复制到 `play/`，再套上外壳与助手。更新游戏时重新运行：

```bash
python3 work/inject_mod.py
python3 work/build_pc_web.py
python3 work/build_web_repo.py
# 然后提交并推送本仓库 main 分支，GitHub Pages 自动更新
```

## 声明

仅供学习交流与个人娱乐，请勿用于商业用途；游戏版权归原开发者所有。如喜欢请支持正版。
