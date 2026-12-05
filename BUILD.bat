@echo off
call npm install || exit /b 1
call npm run tauri build || exit /b 1
echo.
echo Готово: src-tauri\target\release\bundle\nsis\*.exe и \msi\*.msi
pause
