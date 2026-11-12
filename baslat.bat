@echo off
title Kelime Avcisi Bot
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode

if exist node_modules goto deps_ok
echo [1/3] Paketler yukleniyor, biraz surebilir...
call npm install
if errorlevel 1 goto hata
:deps_ok

node scripts\setup.mjs
if errorlevel 1 goto hata

if exist .next\BUILD_ID goto build_ok
echo [2/3] Uygulama hazirlaniyor...
call npm run build
if errorlevel 1 goto hata
:build_ok

echo.
echo [3/3] Bot calisiyor. Tarayicida su adresi ac:  http://localhost:3000
echo Kapatmak icin bu pencereyi kapat.
echo.
call npm start
goto son

:nonode
echo Node.js kurulu degil. https://nodejs.org adresinden LTS surumunu kur,
echo sonra bu dosyayi tekrar calistir.
goto son

:hata
echo.
echo Bir hata olustu. Yukaridaki mesaji kontrol et.

:son
pause
