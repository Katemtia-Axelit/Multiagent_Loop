@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
set "TOKEN=%~1"

if not defined TOKEN (
  echo.
  set /p "TOKEN=Enter Task Token: "
)
if not defined TOKEN (
  echo ERROR: Task Token is required.
  pause
  exit /b 2
)

set "DISPATCHER=%ROOT%controller-dispatch-task.js"
set "MANIFEST=%ROOT%dispatch-plans\%TOKEN%.json"
set "PROMPT=%ROOT%dispatch-prompts\%TOKEN%.md"
set "INTENT=%ROOT%state\dispatch-auto\%TOKEN%.json"
set "TASK=%ROOT%tasks\%TOKEN%.json"
set "RECEIPT=%ROOT%dispatches\%TOKEN%.json"
set "LOG=%TEMP%\cursor-controller-dispatch-launcher.log"
set "NODE_EXE="

if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE (
  for /f "delims=" %%N in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%N"
)

if not defined NODE_EXE (
  echo ERROR: node.exe was not found.
  pause
  exit /b 3
)
if not exist "%DISPATCHER%" (
  echo ERROR: Official dispatcher is missing: "%DISPATCHER%"
  pause
  exit /b 4
)
if not exist "%MANIFEST%" (
  echo ERROR: Dispatch manifest is missing: "%MANIFEST%"
  pause
  exit /b 5
)
if not exist "%PROMPT%" (
  echo ERROR: Dispatch prompt is missing: "%PROMPT%"
  pause
  exit /b 6
)

rem Never replay a token once durable SEND_INTENT or task artifacts exist.
if exist "%INTENT%" (
  echo STOP: SEND_INTENT already exists for this token.
  echo Do NOT click again or replay this token. Inspect its journal and receipt.
  pause
  exit /b 10
)
if exist "%TASK%" (
  echo STOP: task registration already exists for this token. No retry.
  pause
  exit /b 11
)
if exist "%RECEIPT%" (
  echo STOP: a dispatch receipt already exists for this token. No retry.
  pause
  exit /b 12
)

echo.
echo Official one-shot Cursor dispatch
echo Token: %TOKEN%
echo Dispatcher: %DISPATCHER%
echo.
echo This invokes the existing official controller-dispatch-task.js run command once.
echo It does not retry an ambiguous send and does not edit lifecycle records directly.
echo.

pushd "%ROOT%"
"%NODE_EXE%" "%DISPATCHER%" run "%TOKEN%" > "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
type "%LOG%"
popd

echo.
if "%RC%"=="0" (
  echo Dispatcher returned success. Verify the receipt/state before treating it as submitted.
) else (
  echo Dispatcher did not return success. This may still be an ambiguous send.
  echo Do NOT run this token again. Inspect SEND_INTENT, journal, transcript and receipt.
)
echo Exit code: %RC%
echo Log: %LOG%
echo.
pause
exit /b %RC%
