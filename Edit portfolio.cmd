@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if not errorlevel 1 (
  node.exe portfolio\edit.mjs
  goto finished
)
for /d %%N in ("%LOCALAPPDATA%\Zed\node\node-v*-win-x64") do (
  if exist "%%~fN\node.exe" (
    "%%~fN\node.exe" portfolio\edit.mjs
    goto finished
  )
)
echo Install Node.js 22 or newer, then open this file again.
:finished
pause
