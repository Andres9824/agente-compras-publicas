"""
Extrae los releases OCDS del SERCOP (releases_YYYY.zip) y los aplana a Parquet.

Lee cada ZIP en streaming (un release package por línea), sin descomprimir a disco.
Salida: data/parquet/<tabla>/anio=<YYYY>/part-<n>.parquet

Uso:
    python etl/extraer.py                 # todos los años encontrados
    python etl/extraer.py 2024 2025       # sólo algunos años
    python etl/extraer.py --workers 3
"""
from __future__ import annotations

import argparse
import shutil
import sys
import time
import zipfile
from multiprocessing import Pool
from pathlib import Path

import orjson
import pyarrow as pa
import pyarrow.parquet as pq

RAIZ = Path(__file__).resolve().parent.parent
DIR_ZIPS = RAIZ  # los releases_YYYY.zip están en la raíz del proyecto
DIR_PARQUET = RAIZ / "data" / "parquet"
LOTE = 50_000  # releases por archivo parquet

S, F, I = pa.string(), pa.float64(), pa.int32()

ESQUEMAS = {
    "procesos": pa.schema([
        ("ocid", S), ("release_id", S), ("anio", I), ("fecha", S), ("etapas", S),
        ("codigo", S), ("titulo", S), ("descripcion", S), ("estado", S),
        ("metodo", S), ("tipo_proceso", S), ("categoria", S),
        ("monto_referencial", F), ("presupuesto", F), ("partida", S),
        ("entidad_ruc", S), ("entidad_nombre", S), ("provincia", S), ("canton", S),
        ("num_oferentes", I), ("fecha_inicio_ofertas", S), ("fecha_fin_ofertas", S),
        ("monto_adjudicado", F), ("monto_contratado", F),
        ("n_adjudicaciones", I), ("n_contratos", I), ("n_items", I),
        ("proveedores", S), ("proveedores_ruc", S), ("cpc", S), ("cpc_descripcion", S),
        ("convenio", S), ("texto_items", S),
    ]),
    "adjudicaciones": pa.schema([
        ("ocid", S), ("release_id", S), ("anio", I), ("fecha", S), ("award_id", S),
        ("estado", S), ("proveedor_ruc", S), ("proveedor_nombre", S),
        ("proveedor_provincia", S), ("proveedor_canton", S), ("n_proveedores", I),
        ("monto", F),
    ]),
    "contratos": pa.schema([
        ("ocid", S), ("release_id", S), ("anio", I), ("contrato_id", S), ("award_id", S),
        ("estado", S), ("monto", F), ("fecha_firma", S), ("fecha_inicio", S),
        ("fecha_fin", S), ("duracion_dias", I),
    ]),
    "items": pa.schema([
        ("ocid", S), ("release_id", S), ("anio", I), ("origen", S), ("award_id", S),
        ("item_id", S), ("cpc", S), ("cpc_descripcion", S), ("descripcion", S),
        ("cantidad", F), ("unidad", S), ("precio_unitario", F), ("total", F),
    ]),
    "ofertas": pa.schema([
        ("ocid", S), ("release_id", S), ("anio", I), ("oferta_id", S), ("fecha", S),
        ("estado", S), ("oferente_ruc", S), ("oferente_nombre", S),
    ]),
}


def ruc(pid: str | None) -> str | None:
    """'EC-RUC-1799999999001-123456' -> '1799999999001'"""
    if not pid:
        return None
    partes = pid.split("-")
    if len(partes) >= 3 and partes[0] == "EC":
        return partes[2]
    return pid


def num(v):
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def entero(v):
    try:
        return int(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def monto(obj):
    if isinstance(obj, dict):
        v = obj.get("value") if "amount" not in obj else obj
        if isinstance(v, dict):
            return num(v.get("amount"))
    return None


def fecha(v):
    return v[:10] if isinstance(v, str) and len(v) >= 10 else None


def dedup_join(valores, sep=" | ", maximo=None):
    vistos, out = set(), []
    for v in valores:
        if v is not None and not isinstance(v, str):
            v = str(v)
        if v and v not in vistos:
            vistos.add(v)
            out.append(v)
    s = sep.join(out)
    if maximo and len(s) > maximo:
        s = s[:maximo]
    return s or None


def dic(x):
    return x if isinstance(x, dict) else {}


def lst(x):
    return [e for e in x if isinstance(e, dict)] if isinstance(x, list) else []


def aplanar(r: dict, anio: int, filas: dict):
    ocid = r.get("ocid")
    rid = r.get("id")
    t = dic(r.get("tender"))
    buyer = dic(r.get("buyer"))
    partes = {p.get("id"): p for p in lst(r.get("parties"))}

    comprador = partes.get(buyer.get("id")) or partes.get(dic(t.get("procuringEntity")).get("id")) or {}
    dir_c = dic(comprador.get("address"))

    awards = lst(r.get("awards"))
    contracts = lst(r.get("contracts"))
    base = {"ocid": ocid, "release_id": rid, "anio": anio}

    # --- adjudicaciones e items de adjudicación
    nombres_prov, rucs_prov, textos = [], [], []
    monto_adj = 0.0
    hay_adj = False
    n_items = 0
    primer_cpc = (None, None)
    for a in awards:
        sups = lst(a.get("suppliers")) or [{}]
        m = monto(a)
        if m is not None:
            monto_adj += m
            hay_adj = True
        for s in sups:
            sp = partes.get(s.get("id")) or {}
            ds = dic(sp.get("address"))
            nombres_prov.append(s.get("name"))
            rucs_prov.append(ruc(s.get("id")))
            filas["adjudicaciones"].append({
                **base, "fecha": fecha(a.get("date")) or fecha(r.get("date")),
                "award_id": a.get("id"), "estado": a.get("status"),
                "proveedor_ruc": ruc(s.get("id")), "proveedor_nombre": s.get("name"),
                "proveedor_provincia": ds.get("region"), "proveedor_canton": ds.get("locality"),
                "n_proveedores": len(sups), "monto": m,
            })
        for it in lst(a.get("items")):
            n_items += 1
            filas["items"].append(fila_item(base, it, "adjudicacion", a.get("id")))
            textos.append(it.get("description"))
            if primer_cpc[0] is None:
                c = dic(it.get("classification"))
                primer_cpc = (c.get("id"), c.get("description"))

    # --- items del tender (sólo si no hubo items adjudicados)
    titems = lst(t.get("items"))
    if n_items == 0:
        for it in titems:
            n_items += 1
            filas["items"].append(fila_item(base, it, "proceso", None))
            textos.append(it.get("description"))
            if primer_cpc[0] is None:
                c = dic(it.get("classification"))
                primer_cpc = (c.get("id"), c.get("description"))

    # --- contratos
    monto_con = 0.0
    hay_con = False
    for c in contracts:
        m = monto(c)
        if m is not None:
            monto_con += m
            hay_con = True
        per = dic(c.get("period"))
        filas["contratos"].append({
            **base, "contrato_id": c.get("id"), "award_id": c.get("awardID"),
            "estado": c.get("status"), "monto": m, "fecha_firma": fecha(c.get("dateSigned")),
            "fecha_inicio": fecha(per.get("startDate")), "fecha_fin": fecha(per.get("endDate")),
            "duracion_dias": entero(per.get("durationInDays")),
        })

    # --- ofertas
    bids = dic(r.get("bids"))
    for b in lst(bids.get("details")):
        for tr in lst(b.get("tenderers")) or [{}]:
            filas["ofertas"].append({
                **base, "oferta_id": b.get("id"), "fecha": fecha(b.get("date")),
                "estado": b.get("status"), "oferente_ruc": ruc(tr.get("id")),
                "oferente_nombre": tr.get("name"),
            })

    planning = dic(r.get("planning"))
    budget = dic(planning.get("budget"))
    tp = dic(t.get("tenderPeriod"))
    rel = lst(r.get("relatedProcesses"))
    num_of = entero(t.get("numberOfTenderers"))
    if num_of is None and t.get("tenderers"):
        num_of = len(t["tenderers"])

    filas["procesos"].append({
        **base, "fecha": fecha(r.get("date")), "etapas": ",".join(map(str, r.get("tag") or [])),
        "codigo": t.get("id"), "titulo": t.get("title"), "descripcion": t.get("description"),
        "estado": t.get("status"), "metodo": t.get("procurementMethod"),
        "tipo_proceso": t.get("procurementMethodDetails"),
        "categoria": t.get("mainProcurementCategory"),
        "monto_referencial": monto(t), "presupuesto": num(dic(budget.get("amount")).get("amount")),
        "partida": budget.get("id"),
        "entidad_ruc": ruc(buyer.get("id")), "entidad_nombre": buyer.get("name"),
        "provincia": dir_c.get("region"), "canton": dir_c.get("locality"),
        "num_oferentes": num_of,
        "fecha_inicio_ofertas": fecha(tp.get("startDate")), "fecha_fin_ofertas": fecha(tp.get("endDate")),
        "monto_adjudicado": monto_adj if hay_adj else None,
        "monto_contratado": monto_con if hay_con else None,
        "n_adjudicaciones": len(awards), "n_contratos": len(contracts), "n_items": n_items,
        "proveedores": dedup_join(nombres_prov, maximo=1000),
        "proveedores_ruc": dedup_join(rucs_prov, sep=",", maximo=500),
        "cpc": primer_cpc[0], "cpc_descripcion": primer_cpc[1],
        "convenio": dedup_join([p.get("title") for p in rel if isinstance(p, dict)], maximo=500),
        "texto_items": dedup_join(textos, sep=" ; ", maximo=3000),
    })


def fila_item(base, it, origen, award_id):
    c = dic(it.get("classification"))
    u = dic(it.get("unit"))
    pu = num(dic(u.get("value")).get("amount"))
    q = num(it.get("quantity"))
    return {
        **base, "origen": origen, "award_id": award_id, "item_id": it.get("id"),
        "cpc": c.get("id"), "cpc_descripcion": c.get("description"),
        "descripcion": it.get("description"), "cantidad": q, "unidad": u.get("name"),
        "precio_unitario": pu, "total": (pu * q) if (pu is not None and q is not None) else None,
    }


def volcar(filas: dict, anio: int, parte: int):
    for tabla, rows in filas.items():
        if not rows:
            continue
        d = DIR_PARQUET / tabla / f"anio={anio}"
        d.mkdir(parents=True, exist_ok=True)
        esquema = ESQUEMAS[tabla]
        cols_txt = [f.name for f in esquema if f.type == pa.string()]
        for row in rows:  # algunos ids vienen como números o listas en origen
            for c in cols_txt:
                v = row.get(c)
                if v is not None and not isinstance(v, str):
                    row[c] = orjson.dumps(v).decode() if isinstance(v, (dict, list)) else str(v)
        tbl = pa.Table.from_pylist(rows, schema=esquema)
        pq.write_table(tbl, d / f"part-{parte:04d}.parquet", compression="zstd")
        rows.clear()


def procesar_anio(anio: int) -> tuple[int, int, int, float]:
    zpath = DIR_ZIPS / f"releases_{anio}.zip"
    for tabla in ESQUEMAS:
        shutil.rmtree(DIR_PARQUET / tabla / f"anio={anio}", ignore_errors=True)
    t0 = time.time()
    filas = {k: [] for k in ESQUEMAS}
    n = errores = parte = 0
    with zipfile.ZipFile(zpath) as z:
        nombre = next(i.filename for i in z.infolist() if i.filename.endswith(".json"))
        with z.open(nombre) as f:
            for linea in f:
                linea = linea.strip()
                if linea.startswith(b"[{"):
                    linea = linea[1:]
                if linea.endswith(b","):
                    linea = linea[:-1]
                if linea.endswith(b"}]"):  # último elemento del arreglo
                    linea = linea[:-1]
                if not linea or linea in (b"[", b"]"):
                    continue
                try:
                    try:
                        pkg = orjson.loads(linea)
                    except orjson.JSONDecodeError:
                        pkg = orjson.loads(linea.decode("utf-8", "replace"))
                except Exception:
                    errores += 1
                    continue
                rels = pkg.get("releases") if isinstance(pkg, dict) else None
                if rels is None and isinstance(pkg, dict) and "ocid" in pkg:
                    rels = [pkg]
                for r in rels or []:
                    try:
                        aplanar(r, anio, filas)
                        n += 1
                    except Exception:
                        errores += 1
                if len(filas["procesos"]) >= LOTE:
                    volcar(filas, anio, parte)
                    parte += 1
                    print(f"  [{anio}] {n:,} releases ({time.time()-t0:.0f}s)", flush=True)
    volcar(filas, anio, parte)
    return anio, n, errores, time.time() - t0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("anios", nargs="*", type=int)
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    anios = args.anios or sorted(int(p.stem.split("_")[1]) for p in DIR_ZIPS.glob("releases_*.zip"))
    # los ZIP más grandes primero para balancear la carga
    anios.sort(key=lambda a: -(DIR_ZIPS / f"releases_{a}.zip").stat().st_size)
    print(f"Procesando años: {sorted(anios)} con {args.workers} procesos")
    t0 = time.time()
    with Pool(min(args.workers, len(anios))) as pool:
        for anio, n, err, dt in pool.imap_unordered(procesar_anio, anios):
            print(f"OK {anio}: {n:,} releases, {err} errores, {dt/60:.1f} min", flush=True)
    print(f"Extracción completa en {(time.time()-t0)/60:.1f} min")


if __name__ == "__main__":
    sys.exit(main())
