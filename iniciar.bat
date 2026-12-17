@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
if not exist data\sercop.duckdb (
  echo Construyendo las bases de datos por primera vez...
  python etl\extraer.py || goto :error
  python etl\construir_db.py || goto :error
)
start "" http://127.0.0.1:8000
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
goto :eof
:error
echo Ocurrio un error. Revisa los mensajes anteriores.
pause
