@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo ALPEN 3D - Lokaler Start
echo Verzeichnis: %~dp0
echo Adresse:     http://127.0.0.1:8102
echo.

where python >nul 2>nul
if %errorlevel% equ 0 (
  python server.py --port 8102 --open
  goto :done
)

where py >nul 2>nul
if %errorlevel% equ 0 (
  py -3 server.py --port 8102 --open
  goto :done
)

echo Fehler: Python 3 wurde nicht gefunden.
echo Bitte Python 3 installieren und erneut versuchen.
pause
exit /b 1

:done
if %errorlevel% neq 0 (
  echo.
  echo Der Server wurde mit Fehlercode %errorlevel% beendet.
  pause
  exit /b %errorlevel%
)
endlocal
