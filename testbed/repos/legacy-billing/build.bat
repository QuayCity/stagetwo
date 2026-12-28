@echo off
rem The build as it ran on the old build server.
nuget restore Billing.sln
"%MSBUILD%" Billing.sln /p:Configuration=Release /m
if errorlevel 1 exit /b 1
