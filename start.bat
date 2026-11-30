@echo off
title WorldQuant Brain Multi-Account Local Agent
cd /d "%~dp0"
if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
)
echo Starting WorldQuant Brain Multi-Account Local Agent...
start "" http://localhost:3000
node src/server.js
pause

