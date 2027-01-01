@echo off
title The Chairman and The Fool
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

echo Checking the app's parts...
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo The app's parts could not be downloaded. Check the internet connection and try again.
  pause
  exit /b 1
)

rem Uses the saved keys, and asks only for one that is missing or does not work.
node scripts\setup.js --saved
if errorlevel 1 (
  pause
  exit /b 1
)

node server\index.js --open
pause
