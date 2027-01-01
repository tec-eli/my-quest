@echo off
rem Opens my-quest with a double click. Installs dependencies the first time.
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" call npm install
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installation failed. Check that Node.js is installed, then try again.
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" .
