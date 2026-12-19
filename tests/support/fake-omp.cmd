@echo off
setlocal
where py >nul 2>nul
if %ERRORLEVEL%==0 (
  py -3 "%~dp0fake-omp" %*
  exit /b %ERRORLEVEL%
)
python "%~dp0fake-omp" %*
exit /b %ERRORLEVEL%
