@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\astro\package.json" (
  echo Run npm install in this directory, then open this file again.
  goto finished
)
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
echo Install the Node.js version listed in package.json, then open this file again.
:finished
pause
