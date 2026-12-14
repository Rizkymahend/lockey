@echo off
rem Restarts the LOCKEY dev server on port 3300 (stops only the process listening on that port).
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":3300 .*LISTENING"') do taskkill /PID %%p /F >nul 2>&1
cd /d %~dp0launchpad\frontend
echo Starting LOCKEY on http://127.0.0.1:3300 ...
npx next dev -p 3300
