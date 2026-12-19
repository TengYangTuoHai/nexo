@echo off
setlocal
where py >nul 2>nul
if %ERRORLEVEL%==0 (
  py -3 "%~dp0fake-codex" %*
  exit /b %ERRORLEVEL%
)
python "%~dp0fake-codex" %*
exit /b %ERRORLEVEL%
