@echo off
rem Publica la app en internet mediante un Cloudflare Quick Tunnel (URL *.trycloudflare.com).
rem Requiere en .env:  MODO_PUBLICO=1   (CLAVE_ACCESO=<contraseña> es opcional)
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
findstr /b /c:"MODO_PUBLICO=1" .env >nul || (echo Falta MODO_PUBLICO=1 en .env & pause & goto :eof)
start "Agente SERCOP (servidor)" python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
timeout /t 5 /nobreak >nul
echo.
echo Busca abajo la linea con  https://....trycloudflare.com  : esa es la URL publica.
echo Cierra esta ventana (y la del servidor) para dejar de publicar.
echo.
cloudflared tunnel --url http://127.0.0.1:8000
