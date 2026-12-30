@echo off
title Q1 Host Launcher
cd /d "%~dp0"

echo ==========================================
echo    Q1 Host - One-Click Start
echo ==========================================

if not exist ".env" (
  echo [1/4] Creating .env automatically...
  if exist ".env.vps" (
    copy /Y ".env.vps" ".env" >nul
  ) else if exist ".env.example" (
    copy /Y ".env.example" ".env" >nul
  ) else (
    >".env" echo NODE_ENV=production
    >>".env" echo PORT=3000
    >>".env" echo APP_URL=http://localhost:3000
    >>".env" echo DISCORD_CLIENT_ID=1586100514905530384
    >>".env" echo DISCORD_CLIENT_SECRET=
    >>".env" echo GEMINI_API_KEY=
  )
) else (
  echo [1/4] Found .env
)

findstr /R "^DISCORD_CLIENT_SECRET=." ".env" >nul 2>&1
if errorlevel 1 (
  echo.
  echo Required once: DISCORD_CLIENT_SECRET
  echo Get it from: https://discord.com/developers/applications/1586100514905530384/oauth2
  set /p "INPUT_SECRET=Paste DISCORD_CLIENT_SECRET and press Enter (or Enter to skip): "
  if defined INPUT_SECRET (
    powershell -NoProfile -Command "$k='DISCORD_CLIENT_SECRET'; $v=$env:INPUT_SECRET; $lines = @(Get-Content -LiteralPath '.env' | Where-Object { $_ -notmatch ('^' + $k + '=') }); $lines += ($k + '=' + $v); Set-Content -LiteralPath '.env' -Value $lines -Encoding UTF8"
    set "INPUT_SECRET="
    echo Saved DISCORD_CLIENT_SECRET to .env
  )
)

findstr /R "^GEMINI_API_KEY=." ".env" >nul 2>&1
if errorlevel 1 (
  set /p "INPUT_GEMINI=(Optional) Paste GEMINI_API_KEY and press Enter (or Enter to skip): "
  if defined INPUT_GEMINI (
    powershell -NoProfile -Command "$k='GEMINI_API_KEY'; $v=$env:INPUT_GEMINI; $lines = @(Get-Content -LiteralPath '.env' | Where-Object { $_ -notmatch ('^' + $k + '=') }); $lines += ($k + '=' + $v); Set-Content -LiteralPath '.env' -Value $lines -Encoding UTF8"
    set "INPUT_GEMINI="
    echo Saved GEMINI_API_KEY to .env
  )
)

where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js is not installed. Install Node.js 22 from https://nodejs.org and run start.bat again.
  pause
  exit /b 1
)

if not exist "node_modules\.bin\vite.cmd" (
  echo [2/4] Installing dependencies...
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    echo ERROR: npm install failed. Check the error above.
    pause
    exit /b 1
  )
) else (
  echo [2/4] Dependencies ready.
)

if not exist "dist\index.html" (
  echo [3/4] Building site...
  call npm run build
  if errorlevel 1 (
    echo ERROR: npm run build failed. Check the error above.
    pause
    exit /b 1
  )
) else (
  echo [3/4] Build ready.
)

echo [4/4] Starting Q1 Host on http://localhost:3000 ...
start "" "http://localhost:3000"
call "node_modules\.bin\tsx.cmd" server.ts
pause
