@echo off
cd /d "%~dp0"
echo ============================================
echo  FOX TEAM - Сервер
echo ============================================
echo.

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
)

if not exist "uploads" mkdir uploads

echo.
echo ============================================
echo  Server: http://localhost:3456
echo  API:    http://localhost:3456/api/news
echo  Bot:    отправьте /start в Telegram
echo ============================================
echo.
echo If adminId is empty in config.json, the first
echo person to send /start becomes admin.
echo.
echo Use .env file for sensitive config:
echo   BOT_TOKEN=your_token
echo   ADMIN_ID=your_id
echo   PORT=3456
echo.

node server.js
pause
