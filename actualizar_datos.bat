@echo off
rem Reconstruye las bases tras reemplazar/agregar releases_YYYY.zip en esta carpeta.
rem Uso: actualizar_datos.bat            (todos los anios)
rem      actualizar_datos.bat 2026       (solo re-extrae 2026 y reconstruye)
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
python etl\extraer.py %* && python etl\construir_db.py
pause
