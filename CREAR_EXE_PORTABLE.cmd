@echo off
setlocal
title Crear MultiClaude IA EXE
cd /d "%~dp0"

if not exist "node_modules\electron" (
  echo Instalando dependencias...
  call npm install
  if errorlevel 1 pause & exit /b 1
)

echo Generando EXE portable en dist...
call npm run build:win
echo.
echo Revisa la carpeta dist.
pause
