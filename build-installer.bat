@echo off
setlocal
REM ========================================
REM   seal-tool installer build
REM
REM   output (CARGO_TARGET_DIR is D:\rustbuild\seal-tool):
REM     (msi target disabled, see README)
REM     %CARGO_TARGET_DIR%\release\bundle\nsis\   *-setup.exe
REM
REM   machine-specific setup is identical to build.bat:
REM   - Rust gnu toolchain at %USERPROFILE%\.cargo
REM   - full mingw64 binutils borrowed from markdown-reader tools
REM   - ASCII-only CARGO_TARGET_DIR to dodge gnu-binutils unicode paths
REM   - static-link WebView2Loader via shim lib in STATICLIB_DIR
REM
REM   encoding: this file is GBK like build.bat. cmd reads .bat as OEM code
REM   page, so the Chinese mingw path below only survives when saved as GBK.
REM ========================================

set "CARGO_BIN=%USERPROFILE%\.cargo\bin"
set "MG_MINGW=D:\开发\markdown阅读器\.tools\mingw64\mingw64\bin"
set "TARGET_DIR=D:\rustbuild\seal-tool"
set "STATICLIB_DIR=D:\rustbuild\staticlib"

set "PATH=%CARGO_BIN%;%MG_MINGW%;C:\Windows\System32;C:\Windows;%PATH%"
set "CARGO_TARGET_DIR=%TARGET_DIR%"
set "RUSTFLAGS=-C link-self-contained=no -L native=%STATICLIB_DIR%"

REM WiX (msi) and NSIS (nsis) are downloaded from GitHub on first use and cached in
REM %LOCALAPPDATA%\tauri. Direct GitHub access times out on this machine, so keep the
REM local proxy set; on a machine that already has the cache this is a no-op.
if not defined HTTPS_PROXY set "HTTPS_PROXY=http://127.0.0.1:7897"
if not defined HTTP_PROXY set "HTTP_PROXY=http://127.0.0.1:7897"

set "PS_EXE="
where pwsh >nul 2>&1 && set "PS_EXE=pwsh"
if not defined PS_EXE if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set PS_EXE="%ProgramFiles%\PowerShell\7\pwsh.exe"
if not defined PS_EXE if exist "%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe" set "PS_EXE=%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe"
if not defined PS_EXE set "PS_EXE=powershell"

cd /d "%~dp0"
if errorlevel 1 goto fail

if exist node_modules goto skip_npm
echo [1/3] npm install ...
call npm install
if errorlevel 1 goto fail
:skip_npm

if exist "%STATICLIB_DIR%\libWebView2Loader.dll.a" goto skip_static
echo [2/3] WebView2Loader static shim lib is missing, run build.bat once first
goto fail
:skip_static

REM mingw default-manifest.o must be hidden around the link step (see build.bat)
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Hide
if errorlevel 1 goto fail

echo [3/3] tauri build (nsis) ...
call npx tauri build --bundles nsis --features tauri/custom-protocol
set BUILD_ERR=%errorlevel%

%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Restore

if not "%BUILD_ERR%"=="0" goto fail

echo.
echo ========================================
echo   INSTALLER BUILD OK
echo ========================================
REM msi target is disabled: see README "为什么只出 NSIS"
dir /b "%CARGO_TARGET_DIR%\release\bundle\nsis\*.exe"
goto end

:fail
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File scripts\manifest-guard.ps1 -Action Restore
echo.
echo INSTALLER BUILD FAILED!
exit /b 1

:end
endlocal
exit /b 0
