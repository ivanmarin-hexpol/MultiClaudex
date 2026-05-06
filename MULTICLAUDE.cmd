@echo off
setlocal
title MULTICLAUDE IA
cd /d "%~dp0"

echo.
echo ==========================================
echo  MULTICLAUDE IA
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js no esta instalado o no esta en el PATH.
  echo Instala Node.js LTS desde https://nodejs.org/
  echo.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm no esta disponible en el PATH.
  echo Reinstala Node.js LTS marcando la opcion de npm.
  echo.
  pause
  exit /b 1
)

set NEED_INSTALL=0

if not exist "node_modules\blessed" set NEED_INSTALL=1
if not exist "node_modules\electron" set NEED_INSTALL=1
if not exist "node_modules\@xterm\xterm" set NEED_INSTALL=1
if not exist "node_modules\@xterm\addon-fit" set NEED_INSTALL=1

if "%NEED_INSTALL%"=="1" (
  echo Instalando dependencias...
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] No se pudieron instalar las dependencias.
    echo Revisa el error de npm mostrado arriba.
    echo.
    pause
    exit /b 1
  )
)

echo Arrancando MultiClaude IA Desktop...
echo.
set ELECTRON_DISABLE_GPU=1
set ELECTRON_NO_SANDBOX=1
set ELECTRON_ENABLE_LOGGING=0
call npm start
set EXIT_CODE=%ERRORLEVEL%

echo.
if not "%EXIT_CODE%"=="0" (
  echo [ERROR] MultiClaude IA se cerro con codigo %EXIT_CODE%.
) else (
  echo MultiClaude IA se ha cerrado.
)
echo.
pause
exit /b %EXIT_CODE%
