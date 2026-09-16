@echo off
setlocal
REM ========================================
REM   seal-tool one-click build
REM   output: release\合同章工具.exe
REM
REM   machine-specific setup (edit when switching machines):
REM   - Rust gnu toolchain at %USERPROFILE%\.cargo
REM   - full mingw64 binutils borrowed from markdown-reader tools
REM   - ASCII-only CARGO_TARGET_DIR to dodge gnu-binutils
REM     unicode-path bugs; static-link WebView2Loader via shim
REM ========================================

set "CARGO_BIN=%USERPROFILE%\.cargo\bin"
set "MG_MINGW=D:\开发\markdown阅读器\.tools\mingw64\mingw64\bin"
set "TARGET_DIR=D:\rustbuild\seal-tool"
set "STATICLIB_DIR=D:\rustbuild\staticlib"

set "PATH=%CARGO_BIN%;%MG_MINGW%;C:\Windows\System32;C:\Windows;%PATH%"
set "CARGO_TARGET_DIR=%TARGET_DIR%"
set "RUSTFLAGS=-C link-self-contained=no -L native=%STATICLIB_DIR%"

cd /d "%~dp0"
if errorlevel 1 goto fail

if exist "%STATICLIB_DIR%\libWebView2Loader.dll.a" goto skip_static
echo [1/4] preparing static WebView2Loader shim lib ...
call :prepare_staticlib
if errorlevel 1 goto fail
goto after_static
:skip_static
echo [1/4] static shim lib exists, skip
:after_static

if exist node_modules goto skip_npm
echo [2/4] npm install ...
call npm install
if errorlevel 1 goto fail
goto after_npm
:skip_npm
echo [2/4] node_modules exists, skip
:after_npm

echo [3/4] vite build ...
call npx vite build
if errorlevel 1 goto fail

echo [4/4] cargo release build ...
pushd src-tauri
call cargo build --release --features tauri/custom-protocol
set BUILD_ERR=%errorlevel%
popd
if not "%BUILD_ERR%"=="0" goto fail

if not exist release mkdir release
copy /y "%TARGET_DIR%\release\seal-tool.exe" "release\合同章工具.exe" >nul
if errorlevel 1 goto fail

echo.
echo ========================================
echo   BUILD OK: release\合同章工具.exe
for %%A in ("release\合同章工具.exe") do echo   size: %%~zA bytes
echo ========================================
goto end

:prepare_staticlib
setlocal
set "REG=%USERPROFILE%\.cargo\registry\src"
set "STATIC_LIB="
for /f "delims=" %%F in ('dir /s /b "%REG%\webview2-com-sys-*\x64\WebView2LoaderStatic.lib" 2^>nul ^| findstr /r "webview2-com-sys-[0-9]"') do if not defined STATIC_LIB set "STATIC_LIB=%%F"
if defined STATIC_LIB goto have_lib
echo   ERROR: WebView2LoaderStatic.lib not found, run cargo fetch first
endlocal
exit /b 1
:have_lib
mkdir "%STATICLIB_DIR%" 2>nul
copy /y "%STATIC_LIB%" "%STATICLIB_DIR%\libWebView2Loader.dll.a" >nul
gcc -c scripts\msvc_compat.c -o "%STATICLIB_DIR%\msvc_compat.o"
if errorlevel 1 goto ps_fail
gcc -c scripts\sec_cookie.c -o "%STATICLIB_DIR%\cookie.o"
if errorlevel 1 goto ps_fail
ar r "%STATICLIB_DIR%\libWebView2Loader.dll.a" "%STATICLIB_DIR%\msvc_compat.o" "%STATICLIB_DIR%\cookie.o"
if errorlevel 1 goto ps_fail
endlocal
exit /b 0
:ps_fail
endlocal
exit /b 1

:fail
echo.
echo BUILD FAILED!
exit /b 1

:end
endlocal
exit /b 0
