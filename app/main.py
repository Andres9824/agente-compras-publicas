"""API local del Agente SERCOP.  Ejecutar:  python -m uvicorn app.main:app --port 8000"""
from __future__ import annotations

import base64
import hmac
import ipaddress
import json
import threading
import time
from collections import defaultdict, deque
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import agente
from . import servicios as sv
from .config import DB_PATH, FTS_PATH, ajuste, guardar_env
from .db import consulta, validar_sql

app = FastAPI(title="Agente SERCOP", docs_url="/api/docs")
ESTATICOS = Path(__file__).parent / "static"

# ---------------------------------------------------------------- modo público
# MODO_PUBLICO=1 activa: contraseña opcional (CLAVE_ACCESO, HTTP Basic), bloqueo de /api/ajustes,
# límites de uso por IP y menor tiempo máximo / filas para SQL.
PUBLICO = ajuste("MODO_PUBLICO", "0") == "1"
CLAVE = ajuste("CLAVE_ACCESO")
CHAT_POR_HORA = int(ajuste("CHAT_POR_HORA", "30"))
# Tope global de preguntas al agente por día (todas las IP juntas): limita el gasto en DeepSeek.
CHAT_DIA_GLOBAL = int(ajuste("CHAT_DIA_GLOBAL", "300"))
SQL_MAX_FILAS_PUBLICO = 1000

# grupo -> [(máximo de solicitudes, ventana en segundos), ...]   (sólo en modo público)
LIMITES = {
    "chat":     [(CHAT_POR_HORA, 3600)],
    "chat_global": [(CHAT_DIA_GLOBAL, 86400)],
    "sql":      [(20, 60), (200, 3600)],
    "exportar": [(5, 3600)],
    "api":      [(60, 60), (1000, 3600)],
}
_uso: dict[tuple[str, str], deque] = defaultdict(deque)
_uso_lock = threading.Lock()


def grupo_limite(ruta: str) -> str | None:
    if not ruta.startswith("/api/") or ruta == "/api/estado":
        return None
    for g in ("chat", "sql", "exportar"):
        if ruta == f"/api/{g}":
            return g
    return "api"


def exceso(ip: str, grupo: str) -> str | None:
    """Registra la solicitud; si supera algún límite devuelve el mensaje de error."""
    ahora = time.time()
    ventana_max = max(v for _, v in LIMITES[grupo])
    with _uso_lock:
        cola = _uso[(ip, grupo)]
        while cola and ahora - cola[0] > ventana_max:
            cola.popleft()
        for maximo, ventana in LIMITES[grupo]:
            if sum(1 for t in cola if ahora - t <= ventana) >= maximo:
                unidad = {60: "minuto", 3600: "hora", 86400: "día"}.get(ventana, "periodo")
                return f"Límite de uso alcanzado ({maximo} solicitudes por {unidad}). Intenta más tarde."
        cola.append(ahora)
        if len(_uso) > 50_000:      # evita crecimiento sin fin de memoria
            for k in [k for k, c in _uso.items() if k[1] != "chat_global" and (not c or ahora - c[-1] > 3600)]:
                del _uso[k]
    return None


def ip_cliente(req: Request) -> str:
    """IP del visitante para los límites. En IPv6 se usa la red /64 (los primeros 4 bloques):
    cada hogar recibe millones de direcciones con ese prefijo y puede rotarlas a voluntad."""
    ip = req.headers.get("cf-connecting-ip") or (req.client.host if req.client else "?")
    try:
        dir_ip = ipaddress.ip_address(ip)
        if dir_ip.version == 6 and dir_ip.ipv4_mapped is None:
            return str(ipaddress.ip_network(f"{dir_ip}/64", strict=False))
    except ValueError:
        pass
    return ip


@app.middleware("http")
async def proteger(req: Request, siguiente):
    if PUBLICO and CLAVE:
        ok = False
        cab = req.headers.get("authorization", "")
        if cab.startswith("Basic "):
            try:
                _, _, pw = base64.b64decode(cab[6:]).decode("utf-8").partition(":")
                ok = hmac.compare_digest(pw.encode(), CLAVE.encode())
            except Exception:
                ok = False
        if not ok:
            return Response("Acceso restringido", status_code=401,
                            headers={"WWW-Authenticate": 'Basic realm="Agente SERCOP", charset="UTF-8"'})
    if PUBLICO:
        grupo = grupo_limite(req.url.path)
        if grupo and (msg := exceso(ip_cliente(req), grupo)):
            return JSONResponse({"detail": msg}, status_code=429)
        if grupo == "chat" and exceso("*", "chat_global"):
            return JSONResponse({"detail": "El agente alcanzó su cupo de preguntas de hoy. Vuelve mañana."},
                                status_code=429)
    return await siguiente(req)


def filtros(req: Request) -> sv.Filtros:
    q = dict(req.query_params)
    for k in ("anio_desde", "anio_hasta"):
        if q.get(k):
            q[k] = int(q[k])
    for k in ("monto_min", "monto_max"):
        if q.get(k):
            q[k] = float(q[k])
    return sv.Filtros.de_dict(q)


@app.get("/api/estado")
def estado():
    ok = DB_PATH.exists() and FTS_PATH.exists()
    return {"datos": ok, "deepseek": bool(ajuste("DEEPSEEK_API_KEY")), "publico": PUBLICO,
            "modelo": ajuste("DEEPSEEK_MODEL", "deepseek-chat")}


@app.get("/api/opciones")
def opciones():
    return sv.opciones()


@app.get("/api/dashboard")
def dashboard(req: Request):
    return sv.dashboard(filtros(req))


@app.get("/api/buscar")
def buscar(req: Request, q: str = "", orden: str = "relevancia", pagina: int = 1, tam: int = 25):
    try:
        return sv.buscar(q, filtros(req), orden=orden, pagina=pagina, tam=tam)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/exportar")
def exportar(req: Request, q: str = "", orden: str = "relevancia"):
    """CSV con hasta 50.000 resultados de la búsqueda actual."""
    r = sv.buscar(q, filtros(req), orden=orden, pagina=1, tam=200, facetas=False)
    import csv, io
    filas, pagina = list(r["resultados"]), 1
    while len(filas) < min(r["total"], 50_000):
        pagina += 1
        filas += sv.buscar(q, filtros(req), orden=orden, pagina=pagina, tam=200, facetas=False)["resultados"]
    buf = io.StringIO()
    if filas:
        w = csv.DictWriter(buf, fieldnames=list(filas[0].keys()))
        w.writeheader(); w.writerows(filas)
    return StreamingResponse(iter(["﻿" + buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": "attachment; filename=procesos_sercop.csv"})


@app.get("/api/proceso/{pid}")
def proceso(pid: int):
    r = sv.proceso(pid=pid)
    if not r:
        raise HTTPException(404, "Proceso no encontrado")
    return r


@app.get("/api/proveedor/{ruc}")
def proveedor(ruc: str):
    r = sv.proveedor(ruc)
    if not r:
        raise HTTPException(404, "Proveedor no encontrado")
    return r


@app.get("/api/entidad/{ruc}")
def entidad(ruc: str):
    r = sv.entidad(ruc)
    if not r:
        raise HTTPException(404, "Entidad no encontrada")
    return r


@app.get("/api/actores")
def actores(q: str, tipo: str = "proveedor"):
    return sv.buscar_actores(q, tipo, 30)


@app.post("/api/sql")
async def sql(req: Request):
    body = await req.json()
    try:
        s = validar_sql(body.get("sql", ""))
        return consulta(s, limite=min(int(body.get("limite", 1000)), SQL_MAX_FILAS_PUBLICO if PUBLICO else 10**9),
                        timeout=30 if PUBLICO else 120)
    except (ValueError, TimeoutError) as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(400, f"Error de DuckDB: {e}")


@app.post("/api/ajustes")
async def ajustes(req: Request):
    if PUBLICO:
        raise HTTPException(403, "Los ajustes están deshabilitados en modo público.")
    body = await req.json()
    nuevos = {k: str(v).strip() for k, v in body.items()
              if k in ("DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_BASE_URL") and str(v).strip()}
    if nuevos:
        guardar_env(nuevos)
    return estado()


@app.post("/api/chat")
async def chat(req: Request):
    body = await req.json()
    historial = body.get("mensajes", [])

    def eventos():
        try:
            for ev in agente.conversar(historial):
                yield f"data: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'tipo': 'error', 'texto': str(e)}, ensure_ascii=False)}\n\n"

    # generador síncrono: Starlette lo ejecuta en un hilo, sin bloquear el servidor
    return StreamingResponse(eventos(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/")
def inicio():
    return FileResponse(ESTATICOS / "index.html")


app.mount("/static", StaticFiles(directory=ESTATICOS), name="static")
