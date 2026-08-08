@echo off
cd /d "%~dp0"

set "VAULT=%~1"
if "%VAULT%"=="" set "VAULT=.\vault"

if not defined PORT set "PORT=7440"
set "URL=http://127.0.0.1:%PORT%"

if not exist node_modules (
    echo Installing dependencies (first run)...
    npm install
)

if not exist .env (
    if "%ANTHROPIC_API_KEY%"=="" if "%MINDLINK_PROVIDER%"=="" if "%VAULTMIND_PROVIDER%"=="" (
        echo NOTE: no .env found - copy .env.example to .env and add ANTHROPIC_API_KEY
        echo       (or run with MINDLINK_PROVIDER=ollama / =mock).
    )
)

node engine/src/cli.js init "%VAULT%"

echo.
echo Starting LFE Mindlink on %URL%  (Ctrl+C to stop)
start "" /B node engine/src/cli.js serve "%VAULT%" -p %PORT%

echo Waiting for engine to become ready...
for /l %%i in (1,1,40) do (
    curl -sf -m 1 "%URL%/api/health" >nul 2>&1
    if not errorlevel 1 goto ready
    timeout /t 1 >nul
)
echo Engine did not become ready within timeout.

:ready
echo Opening %URL% ...
start "" "%URL%"

echo.
echo LFE Mindlink running at %URL%  (Ctrl+C to stop)
pause
