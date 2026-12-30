# 猛鬼宿舍 ETC 修改版 · 网页完整版

在线游玩：**https://etqwfd.github.io/mgss-etc-web/**

《猛鬼宿舍 / 躺平发育》v17.2.1 的 ETC 修改版网页打包：免登录、全模式解锁、内置修改器 / 魔盒 / 黑市 / 联机大厅入口。
网站为纯静态 GitHub Pages，游戏本体位于 `play/`，根目录 `index.html` 是自适应外壳（手机全屏；电脑居中竖屏画框，支持全屏）。

## 玩法与技术栈

- 游戏本体：**LayaAir（LayaBox）HTML5 游戏**，游戏逻辑为 TypeScript/JavaScript 编译后的 JS，在浏览器 WebGL/Canvas 运行。
- 原版安卓壳：LayaNative（Java/JNI + C++ 原生库）；PC 壳：Electron + Node.js。
- 本修改版新增：前端 JS（`etc_boot.js`、`pc_shim.js`）+ Java 桥接 + C++ 原生桥 + Node.js 局域网内核。
- 网页版直接使用 PC 静态包 `pc_web`，不需要登录，单机内容完整可玩（全关卡、修改器、魔盒、黑市、本地存档）。
- **v41 联机修订（2026-12-30）**：① 修复联机“只是换皮单机”：跳过官方随机 AI 匹配动画，房主与加入玩家握手后同步进入同一局经典模式，各自分配独立房间与身体；② 修复局内时间/倒计时/猎梦者/门/金币不同步：客户端倒计时与怪物由房主权威快照 20Hz 驱动，修复房主镜像钱包缺失导致赠礼失败；③ 加入房间页支持键盘/点击直接输入 5 位房号，不再只能搜索附近房间；连接改为现场 UDP 发现 + 多候选端口重试，修复 `connect ECONNREFUSED` 与端口占用冲突；④ 房主大厅显示 TCP 监听状态与直连地址；⑤ 网页外壳（v40）全屏竖屏锁定保持不变。
- **v40 网页修订（2026-12-29）**：① 修复手机浏览器全屏后被系统转为横屏、Laya 竖屏画面被旋转导致只能歪头玩：外壳与 `play/` 游戏页双层竖屏保护 + 全屏后自动调用 `screen.orientation.lock('portrait')`，竖屏保护层放入全屏元素内部，全屏时同样生效；手机横屏时显示“请保持竖屏游玩”提示而绝不显示侧翻画面。② 重新设计网页外壳 UI：新品牌顶栏、加载卡片、桌面信息面板、手机顶部半透明全屏/刷新悬浮条；新增全屏竖屏锁定、刷新按钮与深色青金配色；手机全屏铺满、电脑全屏居中竖屏画框。③ Service Worker 缓存升级 `mgss-etc-web-v41-20261230`。
- **v40 已有**：优化局域网事件缓存/轮询与内存占用（缓解手机进房闪退、卡顿）；修复联机解散/迟到进场竞态与真人身份错乱（两人不再共用身体）；赠送金币/蜜露可在真人之间正常到账；经典模式结束可三选一技能（ETC 面板新增「技能获取」开关，三选一面板支持刷新 3 次）；门等级严格锁定原版最高 15 级粉色门；河神/肌肉蜜獾等盲盒物品开出自建可正常使用；喵喵魔盒支持自选奖励。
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

## 竖屏 / 全屏行为说明

- 网页外壳和 `play/index.html` 都内置竖屏保护：进入全屏时尝试 `screen.orientation.lock('portrait')`，若浏览器不支持或系统保持横屏，则在屏幕内显示“请保持竖屏游玩”提示，并隐藏游戏画面，不会出现需要歪头看的侧翻画面。
- 手机竖屏全屏时游戏铺满；电脑全屏时游戏保持居中竖屏画框，不会把竖屏游戏拉伸成横屏。
- 部分 iOS / 微信内置浏览器不支持脚本锁定方向，此时请关闭系统方向锁定并将手机转回竖屏。

## 目录结构

```
index.html            自适应外壳（竖屏锁定 / 手机全屏 / 桌面居中竖屏画框）
sw.js                 Service Worker（静态资源缓存 + 503 重试，加速二次打开）
play/                 游戏本体（来自 work/pc_web，约 440 个文件，约 24MB，已注入竖屏保护）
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

本仓库由本地 `work/build_web_repo.py` 生成：将 `work/pc_web`（由 `work/build_pc_web.py` 从核心脚本与 v41 修改 bundle 构建）复制到 `play/`，再套上外壳与助手。更新游戏时重新运行：

```bash
python3 work/inject_mod.py
python3 work/build_pc_web.py
python3 work/build_web_repo.py
# 然后提交并推送本仓库 main 分支，GitHub Pages 自动更新
```

## 声明

仅供学习交流与个人娱乐，请勿用于商业用途；游戏版权归原开发者所有。如喜欢请支持正版。
