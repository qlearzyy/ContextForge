@echo off
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.20 or newer with npm from https://nodejs.org/ and then reopen this installer.
  pause
  exit /b 1
)
node.exe "%~dp0scripts\install-mcp-companion.mjs"
set "TOKEN_SAVER_INSTALL_STATUS=%errorlevel%"
pause
exit /b %TOKEN_SAVER_INSTALL_STATUS%
