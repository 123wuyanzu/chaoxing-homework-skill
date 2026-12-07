@echo off
REM Keep this file ASCII-only. All Chinese messages are printed by install.mjs,
REM because cmd.exe parses .bat using the system code page and UTF-8 Chinese here
REM would be garbled on most Chinese Windows installs.
chcp 65001 >nul
title Chaoxing Homework Skill - Install

echo.
echo ===============================================
echo   Chaoxing Homework Skill - Install
echo ===============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  [X] Node.js not found.
  echo.
  echo  This skill requires Node.js 22 or later.
  echo  Download: https://nodejs.org/
  echo  Check "Add to PATH" during setup, then reopen this window.
  echo.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do echo  Node version: %%v
echo.

node "%~dp0install.mjs" %*
set EXITCODE=%errorlevel%

echo.
if %EXITCODE%==0 (
  echo  Done. You can close this window.
) else (
  echo  Install did not finish. Please screenshot the message above.
)
echo.
pause
exit /b %EXITCODE%
