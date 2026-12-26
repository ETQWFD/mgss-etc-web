@echo off
chcp 65001 >nul
title 猛鬼宿舍 ETC 网页版 · 局域网联机助手
where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js，请先安装 Node.js 18 或更高版本: https://nodejs.org/
  pause
  exit /b 1
)
echo 正在启动局域网联机助手（控制端口 45911，请保持本窗口打开）...
node "%~dp0lan_core.js"
pause
