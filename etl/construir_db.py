"""
Construye las bases locales a partir de los Parquet extraídos:

  data/sercop.duckdb    -> tablas analíticas (procesos, adjudicaciones, contratos, items,
                           ofertas, proveedores, entidades)
  data/busqueda.sqlite  -> índice de texto completo (SQLite FTS5, BM25, sin tildes)

Uso:  python etl/construir_db.py
"""
from __future__ import annotations

import sqlite3
import sys
import time
from pathlib import Path

import duckdb

RAIZ = Path(__file__).resolve().parent.parent
PQ = RAIZ / "data" / "parquet"
DB = RAIZ / "data" / "sercop.duckdb"
FTS = RAIZ / "data" / "busqueda.sqlite"

# Reparación de textos dañados en origen (carácter de reemplazo U+FFFD)
REPARAR = [
    ("Cuant�a", "Cuantía"), ("Asesor�a", "Asesoría"), ("Jur�dico", "Jurídico"),
    ("art�stica", "artística"), ("cient�fica", "científica"), ("Cat�logo", "Catálogo"),
    ("electr�nico", "electrónico"), ("Electr�nica", "Electrónica"), ("Licitaci�n", "Licitación"),
    ("Cotizaci�n", "Cotización"), ("Contrataci�n", "Contratación"), ("Comunicaci�n", "Comunicación"),
    ("Selecci�n", "Selección"), ("P�blic", "Públic"), ("�nicos", "únicos"),
    (" � ", " – "), ("�", ""),
]


def reparar_sql(col: str) -> str:
    expr = col
    for a, b in REPARAR:
        expr = f"replace({expr}, '{a}', '{b}')"
    return expr


def paso(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def construir_duckdb():
    tmp = DB.with_suffix(".tmp.duckdb")
    tmp.unlink(missing_ok=True)
    con = duckdb.connect(str(tmp))
    con.execute("SET preserve_insertion_order=false")
    con.execute(f"SET temp_directory='{(RAIZ / 'data' / 'tmp').as_posix()}'")

    def src(t):
        return f"read_parquet('{(PQ / t).as_posix()}/**/*.parquet', hive_partitioning=false)"

    paso("procesos (deduplicando por ocid)...")
    tp = reparar_sql("tipo_proceso")
    con.execute(f"""
    CREATE TABLE procesos AS
    WITH base AS (
        SELECT *, row_number() OVER (PARTITION BY ocid ORDER BY anio DESC, release_id DESC) AS rn
        FROM {src('procesos')}
    ), limpio AS (
        SELECT * EXCLUDE (rn, tipo_proceso, fecha),
               {tp} AS tipo_detalle,
               TRY_CAST(fecha AS DATE) AS fecha
        FROM base WHERE rn = 1
    )
    SELECT
        row_number() OVER (ORDER BY fecha, ocid) AS id,
        ocid, release_id, anio, fecha, year(fecha) AS anio_fecha, month(fecha) AS mes,
        codigo, titulo, descripcion, estado,
        metodo,
        CASE WHEN tipo_detalle LIKE 'Catálogo electrónico%'
             THEN trim(split_part(tipo_detalle, ' en el convenio', 1))
             ELSE tipo_detalle END AS tipo_proceso,
        tipo_detalle,
        CASE categoria WHEN 'goods' THEN 'Bienes' WHEN 'services' THEN 'Servicios'
                       WHEN 'works' THEN 'Obras'
                       ELSE CASE WHEN tipo_detalle LIKE 'Catálogo electrónico%' THEN 'Catálogo electrónico'
                                 ELSE 'Sin categoría' END END AS categoria,
        coalesce(monto_adjudicado, monto_contratado) AS monto,
        monto_referencial, monto_adjudicado, monto_contratado, presupuesto, partida,
        entidad_ruc, entidad_nombre, provincia, canton,
        num_oferentes, TRY_CAST(fecha_inicio_ofertas AS DATE) AS fecha_inicio_ofertas,
        TRY_CAST(fecha_fin_ofertas AS DATE) AS fecha_fin_ofertas,
        n_adjudicaciones, n_contratos, n_items,
        proveedores, proveedores_ruc, cpc, cpc_descripcion, convenio, etapas, texto_items
    FROM limpio
    ORDER BY fecha
    """)
    con.execute("CREATE TABLE _sel AS SELECT ocid, release_id, id FROM procesos")

    for t, extra in [
        ("adjudicaciones", "TRY_CAST(x.fecha AS DATE) AS fecha"),
        ("contratos", "TRY_CAST(x.fecha_firma AS DATE) AS fecha_firma, TRY_CAST(x.fecha_inicio AS DATE) AS fecha_inicio, TRY_CAST(x.fecha_fin AS DATE) AS fecha_fin"),
        ("items", None),
        ("ofertas", "TRY_CAST(x.fecha AS DATE) AS fecha"),
    ]:
        paso(f"{t}...")
        excl = {"adjudicaciones": "fecha", "contratos": "fecha_firma, fecha_inicio, fecha_fin",
                "ofertas": "fecha"}.get(t)
        cols = f"x.* EXCLUDE (release_id, {excl}), {extra}" if excl else "x.* EXCLUDE (release_id)"
        con.execute(f"""
            CREATE TABLE {t} AS
            SELECT s.id AS proceso_id, {cols}
            FROM {src(t)} x JOIN _sel s USING (ocid, release_id)
            ORDER BY s.id
        """)
    con.execute("DROP TABLE _sel")

    paso("proveedores...")
    con.execute("""
    CREATE TABLE proveedores AS
    SELECT proveedor_ruc AS ruc,
           mode(proveedor_nombre) AS nombre,
           mode(proveedor_provincia) AS provincia,
           mode(proveedor_canton) AS canton,
           count(DISTINCT a.ocid) AS n_procesos,
           sum(a.monto / greatest(a.n_proveedores, 1)) AS monto_total,
           count(DISTINCT p.entidad_ruc) AS n_entidades,
           min(a.anio) AS primer_anio, max(a.anio) AS ultimo_anio
    FROM adjudicaciones a JOIN procesos p ON p.id = a.proceso_id
    WHERE proveedor_ruc IS NOT NULL
    GROUP BY proveedor_ruc
    """)

    paso("entidades...")
    con.execute("""
    CREATE TABLE entidades AS
    SELECT entidad_ruc AS ruc, mode(entidad_nombre) AS nombre, mode(provincia) AS provincia,
           mode(canton) AS canton, count(*) AS n_procesos, sum(monto) AS monto_total,
           min(anio) AS primer_anio, max(anio) AS ultimo_anio
    FROM procesos WHERE entidad_ruc IS NOT NULL GROUP BY entidad_ruc
    """)

    paso("índices...")
    con.execute("CREATE UNIQUE INDEX ix_proc_id ON procesos(id)")
    con.execute("CREATE INDEX ix_proc_ocid ON procesos(ocid)")
    con.execute("CREATE INDEX ix_adj_proc ON adjudicaciones(proceso_id)")
    con.execute("CREATE INDEX ix_con_proc ON contratos(proceso_id)")
    con.execute("CREATE INDEX ix_items_proc ON items(proceso_id)")
    con.execute("CREATE INDEX ix_of_proc ON ofertas(proceso_id)")
    con.execute("CREATE INDEX ix_prov_ruc ON proveedores(ruc)")
    con.execute("CREATE INDEX ix_ent_ruc ON entidades(ruc)")

    for t in ["procesos", "adjudicaciones", "contratos", "items", "ofertas", "proveedores", "entidades"]:
        print(f"   {t:15s} {con.execute(f'SELECT count(*) FROM {t}').fetchone()[0]:>12,}")
    con.execute("CHECKPOINT")
    con.close()
    DB.unlink(missing_ok=True)
    tmp.rename(DB)


def construir_fts():
    paso("índice de texto completo (SQLite FTS5)...")
    tmp = FTS.with_suffix(".tmp.sqlite")
    tmp.unlink(missing_ok=True)
    s = sqlite3.connect(tmp)
    s.executescript("""
        PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-400000;
        CREATE VIRTUAL TABLE busqueda USING fts5(
            codigo, titulo, descripcion, entidad, proveedores, items,
            content='', tokenize='unicode61 remove_diacritics 2'
        );
    """)
    con = duckdb.connect(str(DB), read_only=True)
    rel = con.execute("""
        SELECT id, codigo, titulo, descripcion, entidad_nombre, proveedores,
               concat_ws(' ', cpc_descripcion, texto_items, convenio)
        FROM procesos
    """)
    n = 0
    while True:
        filas = rel.fetchmany(100_000)
        if not filas:
            break
        s.executemany("INSERT INTO busqueda(rowid, codigo, titulo, descripcion, entidad, proveedores, items) VALUES (?,?,?,?,?,?,?)", filas)
        n += len(filas)
        print(f"   {n:,}", flush=True)
    con.close()
    paso("optimizando índice...")
    s.execute("INSERT INTO busqueda(busqueda) VALUES('optimize')")
    s.commit()
    s.close()
    FTS.unlink(missing_ok=True)
    tmp.rename(FTS)


def main():
    t0 = time.time()
    if "--solo-fts" not in sys.argv:
        construir_duckdb()
    construir_fts()
    paso(f"Listo en {(time.time()-t0)/60:.1f} min")


if __name__ == "__main__":
    main()
