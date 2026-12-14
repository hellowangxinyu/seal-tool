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

REM prefer PowerShell 7 (pwsh) and fall back to Windows PowerShell 5.1;
REM the .ps1 helpers need either one, but 7 is the intended default.
set "PS_EXE="
where pwsh >nul 2>&1 && set "PS_EXE=pwsh"
if not defined PS_EXE if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set PS_EXE="%ProgramFiles%\PowerShell\7\pwsh.exe"
REM Microsoft Store installs live under WindowsApps and expose only a version
REM alias in LOCALAPPDATA; probe it too so a stale PATH cannot drop us to 5.1.
if not defined PS_EXE if exist "%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe" set PS_EXE="%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe"
if not defined PS_EXE set "PS_EXE=powershell"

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


REM === default-manifest guard (inserted) ===
REM mingw's default-manifest.o auto-links via gcc specs and conflicts with
REM tauri-build's manifest, which can strip the Common-Controls v6 dependency and
REM make the exe fail to start with 0xC0000139. Hide it around the build.
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Hide
REM === end default-manifest guard ===

echo [4/4] cargo release build ...
pushd src-tauri
call cargo build --release --features tauri/custom-protocol
set BUILD_ERR=%errorlevel%
popd
if not "%BUILD_ERR%"=="0" goto fail

if not exist release mkdir release
REM install the build into release\ and rename it to the Chinese deliverable name,
REM all inside PowerShell (cmd code page would corrupt the Chinese filename)
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\install-release.ps1
if errorlevel 1 goto fail

echo.
echo ========================================
echo   BUILD OK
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
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Restore
echo.
echo BUILD FAILED!
exit /b 1


:end
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Restore
endlocal
exit /b 0
