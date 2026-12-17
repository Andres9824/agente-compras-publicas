"""Acceso a DuckDB (analítica) y SQLite FTS5 (búsqueda de texto)."""
from __future__ import annotations

import datetime as dt
import decimal
import math
import re
import sqlite3
import threading

import duckdb
import pyarrow as pa

from .config import DB_PATH, FTS_PATH

_con: duckdb.DuckDBPyConnection | None = None
_lock = threading.Lock()


def con() -> duckdb.DuckDBPyConnection:
    global _con
    with _lock:
        if _con is None:
            _con = duckdb.connect(
                str(DB_PATH), read_only=True,
                config={"enable_external_access": False, "memory_limit": "6GB"},
            )
            _con.execute("SET lock_configuration=true")
    return _con


def limpiar(v):
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    if isinstance(v, decimal.Decimal):
        return float(v)
    return v


def consulta(sql: str, params: list | None = None, limite: int | None = None,
             timeout: float = 60.0, registrar: dict | None = None) -> dict:
    """Ejecuta una consulta en un cursor propio con tiempo límite. Devuelve columnas y filas."""
    cur = con().cursor()
    for nombre, tabla in (registrar or {}).items():
        cur.register(nombre, tabla)
    timer = threading.Timer(timeout, cur.interrupt)
    timer.start()
    try:
        res = cur.execute(sql, params or [])
        cols = [d[0] for d in res.description] if res.description else []
        filas = res.fetchmany(limite) if limite else res.fetchall()
        hay_mas = bool(limite) and len(res.fetchmany(1)) > 0
    except duckdb.InterruptException:
        raise TimeoutError(f"La consulta superó {timeout:.0f} s")
    finally:
        timer.cancel()
        cur.close()
    return {"columnas": cols, "filas": [[limpiar(v) for v in f] for f in filas], "truncado": hay_mas}


def registros(sql: str, params: list | None = None, **kw) -> list[dict]:
    r = consulta(sql, params, **kw)
    return [dict(zip(r["columnas"], f)) for f in r["filas"]]


# ---------------------------------------------------------------- SQL seguro del agente
_PROHIBIDO = re.compile(
    r"\b(insert|update|delete|drop|create|alter|attach|detach|copy|export|import|install|load|"
    r"pragma|set|reset|call|checkpoint|vacuum|read_csv\w*|read_json\w*|read_parquet|read_text|"
    r"read_blob|glob|parquet_scan|sniff_csv)\b", re.I)


def validar_sql(sql: str) -> str:
    sql = sql.strip().rstrip(";").strip()
    try:
        stmts = duckdb.extract_statements(sql)
    except Exception as e:
        raise ValueError(f"SQL inválido: {e}")
    if len(stmts) != 1:
        raise ValueError("Envía una sola sentencia SQL.")
    if stmts[0].type != duckdb.StatementType.SELECT:
        raise ValueError("Sólo se permiten consultas SELECT / WITH.")
    if _PROHIBIDO.search(re.sub(r"'[^']*'", "''", sql)):
        raise ValueError("La consulta usa funciones o comandos no permitidos.")
    return sql


# ---------------------------------------------------------------- búsqueda de texto
_local = threading.local()


def fts() -> sqlite3.Connection:
    c = getattr(_local, "fts", None)
    if c is None:
        c = sqlite3.connect(f"file:{FTS_PATH.as_posix()}?mode=ro", uri=True, check_same_thread=False)
        _local.fts = c
    return c


def consulta_fts(texto: str) -> str:
    """Convierte texto libre en una consulta FTS5 tolerante.
    - palabras sueltas: AND con prefijo (medicamento* encuentra medicamentos)
    - "frase exacta" entre comillas
    - códigos con guiones (SIE-BCE-001-2020) se buscan como frase
    - OR / NOT / -palabra se respetan
    """
    texto = texto.strip()
    if not texto:
        return ""
    positivos, negativos = [], []
    negar_sig = False
    for p in re.findall(r'"[^"]+"|\S+', texto):
        if p.upper() in ("OR", "AND"):
            if positivos and positivos[-1] not in ("OR", "AND"):
                positivos.append(p.upper())
            continue
        if p.upper() == "NOT":
            negar_sig = True
            continue
        neg = negar_sig or (p.startswith("-") and len(p) > 1)
        negar_sig = False
        p = p.lstrip("-")
        toks = re.findall(r"\w+", p.strip('"'), flags=re.UNICODE)
        if not toks:
            continue
        if p.startswith('"') or len(toks) > 1:
            q = '"' + " ".join(toks) + '"'
        else:
            q = f'"{toks[0]}"*' if len(toks[0]) >= 4 else f'"{toks[0]}"'
        (negativos if neg else positivos).append(q)
    while positivos and positivos[-1] in ("OR", "AND"):
        positivos.pop()
    if not positivos:  # sólo negaciones: se buscan como positivas
        return " ".join(negativos)
    q = " ".join(positivos)
    if negativos:
        q = f"({q})" + "".join(f" NOT {n}" for n in negativos)
    return q


def ids_por_texto(texto: str, maximo: int = 300_000) -> pa.Table | None:
    q = consulta_fts(texto)
    if not q:
        return None
    try:
        filas = fts().execute(
            "SELECT rowid, bm25(busqueda, 8.0, 6.0, 3.0, 3.0, 3.0, 1.0) FROM busqueda "
            "WHERE busqueda MATCH ? ORDER BY rank LIMIT ?", (q, maximo)).fetchall()
    except sqlite3.OperationalError as e:
        raise ValueError(f"Consulta de búsqueda inválida: {e}")
    ids = [f[0] for f in filas]
    score = [-f[1] for f in filas]
    return pa.table({"id": pa.array(ids, pa.int64()), "score": pa.array(score, pa.float64())})
