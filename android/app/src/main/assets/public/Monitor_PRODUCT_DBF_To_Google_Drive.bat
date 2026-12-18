@echo off
title ScanCount - Monitor product.dbf to Google Drive
REM ============================================================================
REM ScanCount Continuous File Watcher for MicroBiz product.dbf -> Google Drive
REM Source:      "C:\Program Files (x86)\Microbiz\Business\product.dbf"
REM Destination: "G:\My Drive\product.dbf"
REM
REM How it works:
REM   - Monitors "product.dbf" every 5 seconds for any byte or timestamp change.
REM   - Whenever MicroBiz updates "product.dbf" (sales, receiving, or edits),
REM     automatically copies ONLY "product.dbf" to Google Drive using ROBOCOPY.
REM   - IMPORTANT: Double-click to run normally (do NOT "Run as administrator").
REM   - Pass "/once" or "/silent" to run a single check-and-copy and exit.
REM ============================================================================

set "POS_DIR=C:\Program Files (x86)\Microbiz\Business"
set "POS_FILENAME=product.dbf"
set "SYNC_DIR=G:\My Drive"
set "POLL_SECONDS=5"
set "SNAPSHOT_FILE=%TEMP%\scancount_last_%POS_FILENAME%"

if exist "%SYNC_DIR%\NUL" goto :drive_ready
if exist "G:\My Drive\NUL" set "SYNC_DIR=G:\My Drive" & goto :drive_ready
if exist "%USERPROFILE%\My Drive\NUL" set "SYNC_DIR=%USERPROFILE%\My Drive" & goto :drive_ready
if exist "%USERPROFILE%\Google Drive\My Drive\NUL" set "SYNC_DIR=%USERPROFILE%\Google Drive\My Drive" & goto :drive_ready
if exist "%USERPROFILE%\Google Drive\NUL" set "SYNC_DIR=%USERPROFILE%\Google Drive" & goto :drive_ready

:drive_ready
if not exist "%POS_DIR%\%POS_FILENAME%" goto :missing_pos
if not exist "%SYNC_DIR%\NUL" mkdir "%SYNC_DIR%" >nul 2>&1

if /I "%~1"=="/silent" goto :watch_loop
if /I "%~1"=="/once" goto :watch_loop

echo ============================================================================
echo   ScanCount Live Watcher: Monitoring "%POS_FILENAME%" for changes
echo   Source POS File : "%POS_DIR%\%POS_FILENAME%"
echo   Google Drive    : "%SYNC_DIR%\%POS_FILENAME%"
echo   Check Interval  : Every %POLL_SECONDS% seconds (Keep this window open/minimized)
echo ============================================================================
echo.

REM Force an immediate sync check on startup
if exist "%SNAPSHOT_FILE%" del /f /q "%SNAPSHOT_FILE%" >nul 2>&1

:watch_loop
if not exist "%POS_DIR%\%POS_FILENAME%" goto :missing_pos
if not exist "%SYNC_DIR%\%POS_FILENAME%" goto :do_copy
if not exist "%SNAPSHOT_FILE%" goto :do_copy

REM Compare current product.dbf against last synced snapshot (detects 1-byte in-place DBF updates)
fc /b "%POS_DIR%\%POS_FILENAME%" "%SNAPSHOT_FILE%" >nul 2>&1
if errorlevel 1 goto :do_copy
goto :wait_next

:do_copy
if exist "%SYNC_DIR%\%POS_FILENAME%" attrib -R -H -S "%SYNC_DIR%\%POS_FILENAME%" >nul 2>&1

robocopy "%POS_DIR%" "%SYNC_DIR%" "%POS_FILENAME%" /COPY:DT /IS /IT /A-:RSH /R:3 /W:1 /NP /NFL /NDL /NJH /NJS >nul
set "RC=%ERRORLEVEL%"
if %RC% GEQ 8 goto :copy_error

copy /y "%POS_DIR%\%POS_FILENAME%" "%SNAPSHOT_FILE%" >nul 2>&1
echo [%DATE% %TIME%] [SYNCED] Change detected in "%POS_FILENAME%" -^> Copied to "%SYNC_DIR%\%POS_FILENAME%"

if /I "%~1"=="/silent" exit /b 0
if /I "%~1"=="/once" exit /b 0
goto :wait_next

:wait_next
if /I "%~1"=="/silent" exit /b 0
if /I "%~1"=="/once" exit /b 0
timeout /t %POLL_SECONDS% /nobreak >nul
goto :watch_loop

:missing_pos
echo [%DATE% %TIME%] [ERROR] POS file not found at: "%POS_DIR%\%POS_FILENAME%"
if /I "%~1"=="/silent" exit /b 1
if /I "%~1"=="/once" exit /b 1
timeout /t %POLL_SECONDS% /nobreak >nul
goto :watch_loop

:copy_error
echo [%DATE% %TIME%] [ERROR] Robocopy failed (Exit Code %RC%) copying to "%SYNC_DIR%\%POS_FILENAME%".
echo   1. Make sure Google Drive for Desktop is running and "%SYNC_DIR%" exists.
echo   2. Double-click this .bat file normally (do NOT "Run as administrator").
if /I "%~1"=="/silent" exit /b 1
if /I "%~1"=="/once" pause & exit /b 1
timeout /t %POLL_SECONDS% /nobreak >nul
goto :watch_loop
