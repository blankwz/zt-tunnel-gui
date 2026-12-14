@echo off
setlocal
echo ==^> Running Go unit tests...
go test ./internal/...
if errorlevel 1 exit /b 1

if not exist build\bin mkdir build\bin
echo ==^> Building single-file Windows GUI EXE (with embedded icon)...
go mod tidy
go build -tags "desktop,production" -ldflags "-w -s -H windowsgui" -o build\bin\zt-tunnel-gui.exe .
if errorlevel 1 exit /b 1

echo ==^> Done! Output: build\bin\zt-tunnel-gui.exe
endlocal
