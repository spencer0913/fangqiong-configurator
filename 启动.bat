@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动本地预览服务器 http://127.0.0.1:5178
start "" http://127.0.0.1:5178/index.html
python -m http.server 5178 --bind 127.0.0.1
pause
