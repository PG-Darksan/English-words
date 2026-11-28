@echo off
setlocal
set "TARGET=%~dp0dist\index.html"
if not exist "%TARGET%" (
  echo dist\index.html が見つかりません: "%TARGET%"
  pause
  exit /b 1
)
start "" "%TARGET%"
endlocal
