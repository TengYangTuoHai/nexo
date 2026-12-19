@echo off
setlocal
set "SH=%ProgramFiles%\Git\bin\sh.exe"
if not exist "%SH%" set "SH=%ProgramFiles%\Git\usr\bin\sh.exe"
if not exist "%SH%" (
  echo this fixture needs Git for Windows: sh.exe was not found 1>&2
  exit /b 1
)
"%SH%" "%~dp0fake-claude" %*
exit /b %ERRORLEVEL%
