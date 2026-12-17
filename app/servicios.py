"""Consultas de negocio: filtros, dashboard, buscador y fichas."""
from __future__ import annotations

from dataclasses import dataclass, fields
from functools import lru_cache

from .db import consulta, ids_por_texto, registros


@dataclass(frozen=True)
class Filtros:
    anio_desde: int | None = None
    anio_hasta: int | None = None
    provincia: str | None = None
    categoria: str | None = None
    tipo_proceso: str | None = None
    entidad_ruc: str | None = None
    proveedor_ruc: str | None = None
    monto_min: float | None = None
    monto_max: float | None = None

    def sql(self, alias: str = "p") -> tuple[str, list]:
        w, prm = [], []
        a = f"{alias}." if alias else ""
        if self.anio_desde:
            w.append(f"{a}anio >= ?"); prm.append(self.anio_desde)
        if self.anio_hasta:
            w.append(f"{a}anio <= ?"); prm.append(self.anio_hasta)
        if self.provincia:
            w.append(f"{a}provincia = ?"); prm.append(self.provincia)
        if self.categoria:
            w.append(f"{a}categoria = ?"); prm.append(self.categoria)
        if self.tipo_proceso:
            w.append(f"{a}tipo_proceso = ?"); prm.append(self.tipo_proceso)
        if self.entidad_ruc:
            w.append(f"{a}entidad_ruc = ?"); prm.append(self.entidad_ruc)
        if self.proveedor_ruc:
            w.append(f"contains({a}proveedores_ruc, ?)"); prm.append(self.proveedor_ruc)
        if self.monto_min is not None:
            w.append(f"{a}monto >= ?"); prm.append(self.monto_min)
        if self.monto_max is not None:
            w.append(f"{a}monto <= ?"); prm.append(self.monto_max)
        return (" AND ".join(w) or "TRUE"), prm

    @classmethod
    def de_dict(cls, d: dict) -> "Filtros":
        nombres = {f.name for f in fields(cls)}
        return cls(**{k: (v if v not in ("", None) else None) for k, v in d.items() if k in nombres})


# ------------------------------------------------------------------ opciones
@lru_cache(maxsize=1)
def opciones() -> dict:
    def lista(sql):
        return [r[0] for r in consulta(sql)["filas"] if r[0] is not None]
    return {
        "anios": lista("SELECT DISTINCT anio FROM procesos ORDER BY 1"),
        "provincias": lista("SELECT provincia FROM procesos WHERE provincia IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC"),
        "categorias": lista("SELECT categoria FROM procesos GROUP BY 1 ORDER BY count(*) DESC"),
        "tipos": lista("SELECT tipo_proceso FROM procesos WHERE tipo_proceso IS NOT NULL GROUP BY 1 HAVING count(*) > 20 ORDER BY count(*) DESC"),
    }


# ------------------------------------------------------------------ dashboard
@lru_cache(maxsize=256)
def dashboard(f: Filtros) -> dict:
    w, prm = f.sql("p")
    kpi = registros(f"""
        SELECT count(*) AS procesos, sum(monto) AS monto, count(DISTINCT entidad_ruc) AS entidades,
               avg(num_oferentes) FILTER (WHERE metodo IN ('open','selective')) AS oferentes_prom,
               avg(CASE WHEN num_oferentes = 1 THEN 1.0 ELSE 0 END)
                   FILTER (WHERE metodo IN ('open','selective') AND categoria <> 'Catálogo electrónico') AS pct_oferente_unico,
               sum(monto_referencial) FILTER (WHERE monto IS NOT NULL) AS referencial,
               sum(monto) FILTER (WHERE monto_referencial IS NOT NULL) AS adjudicado_con_ref
        FROM procesos p WHERE {w}""", prm)[0]
    kpi["proveedores"] = consulta(f"""
        SELECT count(DISTINCT a.proveedor_ruc) FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE {w}""", prm)["filas"][0][0]
    if kpi.get("referencial") and kpi.get("adjudicado_con_ref"):
        kpi["ahorro_pct"] = 1 - kpi["adjudicado_con_ref"] / kpi["referencial"]

    por_anio = registros(f"""
        SELECT anio, count(*) AS procesos, sum(monto) AS monto,
               avg(CASE WHEN num_oferentes = 1 THEN 1.0 ELSE 0 END)
                   FILTER (WHERE metodo IN ('open','selective') AND categoria <> 'Catálogo electrónico') AS pct_oferente_unico
        FROM procesos p WHERE {w} GROUP BY 1 ORDER BY 1""", prm)
    por_mes = registros(f"""
        SELECT strftime(date_trunc('month', fecha), '%Y-%m') AS mes, count(*) AS procesos, sum(monto) AS monto
        FROM procesos p WHERE {w} AND fecha IS NOT NULL GROUP BY 1 ORDER BY 1""", prm)
    por_tipo = registros(f"""
        SELECT tipo_proceso AS nombre, count(*) AS procesos, sum(monto) AS monto
        FROM procesos p WHERE {w} GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 15""", prm)
    por_categoria = registros(f"""
        SELECT categoria AS nombre, count(*) AS procesos, sum(monto) AS monto
        FROM procesos p WHERE {w} GROUP BY 1 ORDER BY monto DESC NULLS LAST""", prm)
    por_provincia = registros(f"""
        SELECT coalesce(provincia, 'SIN DATO') AS nombre, count(*) AS procesos, sum(monto) AS monto
        FROM procesos p WHERE {w} GROUP BY 1 ORDER BY monto DESC NULLS LAST""", prm)
    top_entidades = registros(f"""
        SELECT entidad_ruc AS ruc, any_value(entidad_nombre) AS nombre, count(*) AS procesos, sum(monto) AS monto
        FROM procesos p WHERE {w} GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 15""", prm)
    top_proveedores = registros(f"""
        SELECT a.proveedor_ruc AS ruc, any_value(a.proveedor_nombre) AS nombre,
               count(DISTINCT a.proceso_id) AS procesos, sum(a.monto / greatest(a.n_proveedores, 1)) AS monto
        FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE {w} AND a.proveedor_ruc IS NOT NULL GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 15""", prm)
    oferentes = registros(f"""
        SELECT CASE WHEN num_oferentes >= 6 THEN '6+' ELSE CAST(num_oferentes AS VARCHAR) END AS nombre,
               count(*) AS procesos
        FROM procesos p WHERE {w} AND metodo IN ('open','selective') AND num_oferentes IS NOT NULL
              AND categoria <> 'Catálogo electrónico'
        GROUP BY 1 ORDER BY 1""", prm)
    return dict(kpi=kpi, por_anio=por_anio, por_mes=por_mes, por_tipo=por_tipo,
                por_categoria=por_categoria, por_provincia=por_provincia,
                top_entidades=top_entidades, top_proveedores=top_proveedores, oferentes=oferentes)


# ------------------------------------------------------------------ buscador
COLS_LISTA = """p.id, p.ocid, p.codigo, p.fecha, p.anio, p.titulo, p.descripcion, p.tipo_proceso,
    p.categoria, p.estado, p.entidad_ruc, p.entidad_nombre, p.provincia, p.canton,
    p.monto_referencial, p.monto, p.num_oferentes, p.proveedores"""

ORDENES = {
    "relevancia": "score DESC",
    "monto_desc": "p.monto DESC NULLS LAST",
    "monto_asc": "p.monto ASC NULLS LAST",
    "fecha_desc": "p.fecha DESC NULLS LAST",
    "fecha_asc": "p.fecha ASC NULLS LAST",
}


def buscar(texto: str, f: Filtros, orden: str = "relevancia", pagina: int = 1, tam: int = 25,
           facetas: bool = True) -> dict:
    w, prm = f.sql("p")
    tam = max(1, min(tam, 200))
    off = (max(1, pagina) - 1) * tam
    reg = {}
    if texto and texto.strip():
        tabla = ids_por_texto(texto)
        if tabla is None:
            return {"total": 0, "resultados": []}
        reg["_hits"] = tabla
        desde = "_hits h JOIN procesos p ON p.id = h.id"
        sel_score = "h.score"
    else:
        desde = "procesos p"
        sel_score = "0.0"
        if orden == "relevancia":
            orden = "fecha_desc"
    ord_sql = ORDENES.get(orden, ORDENES["relevancia"])
    base = f"SELECT {COLS_LISTA}, {sel_score} AS score FROM {desde} WHERE {w}"
    res = registros(f"{base} ORDER BY {ord_sql} LIMIT {tam} OFFSET {off}", prm, registrar=reg)
    agg = registros(f"SELECT count(*) AS total, sum(p.monto) AS monto FROM {desde} WHERE {w}", prm, registrar=reg)[0]
    out = {"total": agg["total"], "monto_total": agg["monto"], "pagina": pagina, "tam": tam, "resultados": res}
    if facetas:
        out["facetas"] = {
            "anio": registros(f"SELECT p.anio AS valor, count(*) AS n FROM {desde} WHERE {w} GROUP BY 1 ORDER BY 1", prm, registrar=reg),
            "tipo_proceso": registros(f"SELECT p.tipo_proceso AS valor, count(*) AS n FROM {desde} WHERE {w} GROUP BY 1 ORDER BY 2 DESC LIMIT 10", prm, registrar=reg),
            "provincia": registros(f"SELECT p.provincia AS valor, count(*) AS n FROM {desde} WHERE {w} GROUP BY 1 ORDER BY 2 DESC LIMIT 10", prm, registrar=reg),
        }
    return out


# ------------------------------------------------------------------ fichas
def proceso(pid: int | None = None, codigo: str | None = None) -> dict | None:
    if pid is None and codigo:
        r = consulta("SELECT id FROM procesos WHERE codigo = ? OR ocid = ? OR ocid = 'ocds-5wno2w-' || ? LIMIT 1",
                     [codigo, codigo, codigo])["filas"]
        if not r:
            return None
        pid = r[0][0]
    p = registros("SELECT * EXCLUDE (texto_items) FROM procesos WHERE id = ?", [pid])
    if not p:
        return None
    return {
        "proceso": p[0],
        "adjudicaciones": registros("SELECT * EXCLUDE (proceso_id, ocid) FROM adjudicaciones WHERE proceso_id = ?", [pid]),
        "contratos": registros("SELECT * EXCLUDE (proceso_id, ocid) FROM contratos WHERE proceso_id = ?", [pid]),
        "items": registros("SELECT * EXCLUDE (proceso_id, ocid) FROM items WHERE proceso_id = ? LIMIT 500", [pid]),
        "ofertas": registros("SELECT * EXCLUDE (proceso_id, ocid) FROM ofertas WHERE proceso_id = ? LIMIT 500", [pid]),
    }


def proveedor(ruc: str) -> dict | None:
    info = registros("SELECT * FROM proveedores WHERE ruc = ?", [ruc])
    if not info:
        return None
    por_anio = registros("""
        SELECT a.anio, count(DISTINCT a.proceso_id) AS procesos, sum(a.monto / greatest(a.n_proveedores,1)) AS monto
        FROM adjudicaciones a WHERE a.proveedor_ruc = ? GROUP BY 1 ORDER BY 1""", [ruc])
    entidades = registros("""
        SELECT p.entidad_ruc AS ruc, any_value(p.entidad_nombre) AS nombre, count(*) AS procesos,
               sum(a.monto / greatest(a.n_proveedores,1)) AS monto
        FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE a.proveedor_ruc = ? GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 20""", [ruc])
    tipos = registros("""
        SELECT p.tipo_proceso AS nombre, count(*) AS procesos, sum(a.monto / greatest(a.n_proveedores,1)) AS monto
        FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE a.proveedor_ruc = ? GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 10""", [ruc])
    procesos = registros(f"""
        SELECT {COLS_LISTA} FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE a.proveedor_ruc = ? ORDER BY p.monto DESC NULLS LAST LIMIT 50""", [ruc])
    return {"info": info[0], "por_anio": por_anio, "entidades": entidades, "tipos": tipos, "procesos": procesos}


def entidad(ruc: str) -> dict | None:
    info = registros("SELECT * FROM entidades WHERE ruc = ?", [ruc])
    if not info:
        return None
    por_anio = registros("SELECT anio, count(*) AS procesos, sum(monto) AS monto FROM procesos WHERE entidad_ruc = ? GROUP BY 1 ORDER BY 1", [ruc])
    proveedores = registros("""
        SELECT a.proveedor_ruc AS ruc, any_value(a.proveedor_nombre) AS nombre, count(DISTINCT a.proceso_id) AS procesos,
               sum(a.monto / greatest(a.n_proveedores,1)) AS monto
        FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
        WHERE p.entidad_ruc = ? GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 20""", [ruc])
    tipos = registros("SELECT tipo_proceso AS nombre, count(*) AS procesos, sum(monto) AS monto FROM procesos WHERE entidad_ruc = ? GROUP BY 1 ORDER BY monto DESC NULLS LAST LIMIT 10", [ruc])
    procesos = registros(f"SELECT {COLS_LISTA} FROM procesos p WHERE entidad_ruc = ? ORDER BY monto DESC NULLS LAST LIMIT 50", [ruc])
    return {"info": info[0], "por_anio": por_anio, "proveedores": proveedores, "tipos": tipos, "procesos": procesos}


def buscar_actores(texto: str, tipo: str = "proveedor", limite: int = 20) -> list[dict]:
    tabla = "proveedores" if tipo == "proveedor" else "entidades"
    texto = (texto or "").strip()
    if not texto:
        return []
    if texto.isdigit():
        return registros(f"SELECT * FROM {tabla} WHERE ruc LIKE ? ORDER BY monto_total DESC NULLS LAST LIMIT ?", [texto + "%", limite])
    palabras = [x for x in texto.upper().split() if x]
    w = " AND ".join(["strip_accents(upper(nombre)) LIKE strip_accents(?)"] * len(palabras))
    return registros(f"SELECT * FROM {tabla} WHERE {w} ORDER BY monto_total DESC NULLS LAST LIMIT ?",
                     [f"%{p}%" for p in palabras] + [limite])
