# Agente de compras públicas (SERCOP)

> Plantilla pública. Los datos no vienen en el repositorio: se descargan del portal de datos abiertos del SERCOP y se procesan en tu PC. Nunca subas `data/`, `.env` ni los `releases_*.zip`.

App web local para explorar los datos abiertos OCDS del SERCOP (2015–2026) con un agente de IA (DeepSeek),
dashboard analítico, buscador de texto completo, fichas de proveedores/entidades y consola SQL.

## Primeros pasos
1. `pip install -r requirements.txt` y copia `.env.example` como `.env`.
2. Descarga los archivos anuales OCDS (`releases_YYYY.zip`) del portal de datos abiertos de compras públicas del Ecuador y déjalos en la raíz del proyecto.
3. La primera vez que ejecutes `iniciar.bat` se construyen `data/sercop.duckdb` y `data/busqueda.sqlite` (unos minutos).

## Uso
1. Doble clic en `iniciar.bat` (o `python -m uvicorn app.main:app --port 8000`) y abre http://127.0.0.1:8000
2. En ⚙ Ajustes pega tu API key de DeepSeek (se guarda en `.env`, ver `.env.example`).

## Actualizar datos
Reemplaza/agrega `releases_YYYY.zip` en esta carpeta y ejecuta `actualizar_datos.bat` (≈4 min todo).
Para un solo año: `actualizar_datos.bat 2026`.

## Arquitectura
- `etl/extraer.py` — lee los ZIP en streaming y aplana OCDS a Parquet (`data/parquet/`).
- `etl/construir_db.py` — deduplica por `ocid` (última versión) y crea `data/sercop.duckdb`
  (procesos, adjudicaciones, contratos, items, ofertas, proveedores, entidades) y `data/busqueda.sqlite` (FTS5/BM25).
- `app/` — FastAPI + agente DeepSeek con herramientas: `consultar_sql` (solo lectura, sin acceso a archivos),
  `buscar_procesos`, `ver_proceso`, `buscar_actor`, `crear_grafico`.

## Notas sobre los datos
- `monto` = adjudicado (o contratado si no hay adjudicación). `anio` = año del archivo de publicación.
- Las ínfimas cuantías no forman parte del OCDS publicado.
- Si una adjudicación tiene varios proveedores, el monto se reparte entre ellos en los totales por proveedor.

## Publicarlo en internet
`publicar.bat` abre un túnel rápido de Cloudflare (requiere `cloudflared`). Con `MODO_PUBLICO=1` se bloquean los ajustes, se limita el uso por IP (`CHAT_POR_HORA`, `CHAT_DIA_GLOBAL`) y se acotan el tiempo y las filas de las consultas SQL; `CLAVE_ACCESO` pide una contraseña.

## Sintaxis del buscador
`mantenimiento vehiculos` (todas, con prefijo) · `"papel bond"` (frase) · `vacuna OR biologico` · `insulina -jeringa` · códigos `SIE-GADMQ-001-2020`.

## Licencia
MIT. Más proyectos en [mi portafolio](https://andres-lema.pages.dev).
