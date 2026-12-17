from pathlib import Path
import os

from dotenv import load_dotenv

RAIZ = Path(__file__).resolve().parent.parent
ENV = RAIZ / ".env"
load_dotenv(ENV)

DB_PATH = RAIZ / "data" / "sercop.duckdb"
FTS_PATH = RAIZ / "data" / "busqueda.sqlite"


def ajuste(nombre: str, defecto: str = "") -> str:
    return os.getenv(nombre, defecto)


def guardar_env(valores: dict[str, str]):
    """Actualiza (o crea) claves en el archivo .env local."""
    lineas = ENV.read_text(encoding="utf-8").splitlines() if ENV.exists() else []
    pendientes = dict(valores)
    nuevas = []
    for l in lineas:
        k = l.split("=", 1)[0].strip()
        if k in pendientes:
            nuevas.append(f"{k}={pendientes.pop(k)}")
        else:
            nuevas.append(l)
    nuevas += [f"{k}={v}" for k, v in pendientes.items()]
    ENV.write_text("\n".join(nuevas) + "\n", encoding="utf-8")
    for k, v in valores.items():
        os.environ[k] = v
