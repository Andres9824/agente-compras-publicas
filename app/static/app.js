"use strict";
/* ================================================================ utilidades */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("es-EC");
const nf2 = new Intl.NumberFormat("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fN = (v) => (v == null ? "—" : nf.format(v));
const fUSD = (v) => (v == null ? "—" : "USD " + nf2.format(v));
const fCorto = (v) => {
  if (v == null) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toLocaleString("es-EC", { maximumFractionDigits: 2 }) + " mil M";
  if (a >= 1e6) return (v / 1e6).toLocaleString("es-EC", { maximumFractionDigits: 1 }) + " M";
  if (a >= 1e3) return (v / 1e3).toLocaleString("es-EC", { maximumFractionDigits: 1 }) + " k";
  return nf.format(Math.round(v));
};
const fPct = (v) => (v == null ? "—" : (v * 100).toLocaleString("es-EC", { maximumFractionDigits: 1 }) + " %");
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v != null)).toString();
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
async function api(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) {
    let m = r.statusText;
    try { m = (await r.json()).detail || m; } catch {}
    throw new Error(m);
  }
  return r.json();
}
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const ic = (n, cls = "ic") => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
const escribiendo = `<span class="escribiendo"><i></i><i></i><i></i></span>`;

/* ================================================================ tema, pestañas, ajustes */
(function tema() {
  const t = store.get("tema", null);
  if (t) document.documentElement.dataset.theme = t;
  $("#btn-tema").onclick = () => {
    const oscuro = document.documentElement.dataset.theme === "dark";
    document.documentElement.dataset.theme = oscuro ? "light" : "dark";
    store.set("tema", document.documentElement.dataset.theme);
    Graficos.repintar();
  };
})();

const cargadas = {};
function irA(tab) {
  $$("#tabs button").forEach((b) => b.classList.toggle("activo", b.dataset.tab === tab));
  $$(".tab").forEach((s) => s.classList.toggle("activo", s.id === "tab-" + tab));
  store.set("tab", tab);
  if (!cargadas[tab]) { cargadas[tab] = true; ({ dashboard: Dashboard.cargar, buscador: () => Buscador.buscar(1) }[tab] || (() => {}))(); }
  Graficos.redimensionar();
}
$$("#tabs button").forEach((b) => (b.onclick = () => irA(b.dataset.tab)));
$$("[data-ir]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); irA(b.dataset.ir); }));
// buscador global de la cabecera (Ctrl+K)
$("#busq-global").addEventListener("submit", (e) => {
  e.preventDefault();
  $("#q").value = $("#q-global").value;
  $("#q-global").value = "";
  cargadas.buscador = true;
  irA("buscador");
  Buscador.buscar(1);
});
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    const g = $("#q-global");
    (g.offsetParent ? g : (irA("buscador"), $("#q"))).focus();
  }
});

async function refrescarEstado() {
  const e = await api("/api/estado");
  $("#estado-ajustes").textContent =
    (e.datos ? "✓ Bases de datos listas. " : "✗ Faltan bases: ejecuta etl/construir_db.py. ") +
    (e.deepseek ? `✓ API key configurada (modelo ${e.modelo}).` : "✗ Falta la API key de DeepSeek.");
  return e;
}
$("#btn-ajustes").onclick = async () => { await refrescarEstado(); $("#dlg-ajustes").showModal(); };
$("#form-ajustes").addEventListener("submit", async (ev) => {
  if (ev.submitter?.value !== "guardar") return;
  ev.preventDefault();
  const datos = Object.fromEntries(new FormData(ev.target));
  await api("/api/ajustes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos) });
  ev.target.reset();
  await refrescarEstado();
});

/* ================================================================ gráficos (ECharts) */
const Graficos = {
  lista: [],
  base() {
    const t = css("--texto"), t2 = css("--texto-2"), rej = css("--rejilla");
    return {
      textStyle: { color: t, fontFamily: "'Hanken Grotesk', sans-serif", fontSize: 12 },
      grid: { left: 8, right: 32, top: 16, bottom: 8, containLabel: true },
      tooltip: { backgroundColor: "#111111", borderColor: "#111111", borderRadius: 0, padding: [8, 12], extraCssText: "box-shadow:none", textStyle: { color: "#f2f2ef", fontFamily: "'Hanken Grotesk', sans-serif", fontSize: 13 } },
      _ax: { axisLine: { lineStyle: { color: rej } }, axisTick: { show: false }, axisLabel: { color: t2 }, splitLine: { lineStyle: { color: rej } } },
    };
  },
  /* spec: {el, tipo: barras|barras_horizontales|lineas|area|pastel, cats, series:[{nombre, datos}], fmt, onClick} */
  crear(spec) {
    const prev = echarts.getInstanceByDom(spec.el);
    if (prev) prev.dispose();
    if (spec.tipo === "barras_horizontales") spec.el.style.height = Math.max(240, spec.cats.length * 24 + 40) + "px";
    const ch = echarts.init(spec.el, null, { renderer: "svg" });
    ch.setOption(this.opcion(spec));
    if (spec.onClick) ch.on("click", (p) => spec.onClick(p.name, p));
    this.lista = this.lista.filter((x) => x.el.isConnected && x.el !== spec.el);
    this.lista.push({ el: spec.el, spec, ch });
    return ch;
  },
  opcion(spec) {
    const b = this.base();
    const fmt = spec.fmt || fCorto;
    const horiz = spec.tipo === "barras_horizontales";
    const multi = spec.series.length > 1;
    // una serie: verde de marca; varias: paleta categórica validada (orden fijo)
    const colores = multi || spec.tipo === "pastel"
      ? [css("--serie-1"), css("--serie-2"), "#8b8b85", "#c9c9c2", "#5a5a55", "#f5e57a", "#3a3a37", "#b5a200"]
      : [css("--graf-1")];
    const ejeCat = { type: "category", data: spec.cats, ...b._ax, splitLine: { show: false },
      axisLabel: { ...b._ax.axisLabel, width: horiz ? 190 : undefined, overflow: horiz ? "truncate" : undefined, hideOverlap: true } };
    const ejeVal = { type: "value", ...b._ax, axisLabel: { ...b._ax.axisLabel, formatter: fmt } };
    if (horiz) ejeCat.inverse = true;
    const ttFmt = (ps) => {
      ps = Array.isArray(ps) ? ps : [ps];
      return `<b>${esc(ps[0].name)}</b><br>` + ps.map((p) => `${multi ? p.marker + esc(p.seriesName) + ": " : ""}${fmt(p.value)}${spec.extra ? spec.extra(p.dataIndex) : ""}`).join("<br>");
    };
    if (spec.tipo === "pastel") {
      return { textStyle: b.textStyle, color: colores, tooltip: { ...b.tooltip, trigger: "item", formatter: (p) => `<b>${esc(p.name)}</b><br>${fmt(p.value)} (${p.percent}%)` },
        series: [{ type: "pie", radius: ["45%", "72%"], itemStyle: { borderColor: css("--fondo"), borderWidth: 2 },
          label: { color: css("--texto-2") }, data: spec.cats.map((c, i) => ({ name: c, value: spec.series[0].datos[i] })) }] };
    }
    const linea = spec.tipo === "lineas" || spec.tipo === "area";
    return {
      textStyle: b.textStyle, color: colores, animationDuration: 300,
      grid: { ...b.grid, top: multi ? 34 : 16 },
      legend: multi ? { top: 0, textStyle: { color: css("--texto-2") } } : undefined,
      tooltip: { ...b.tooltip, trigger: "axis", axisPointer: { type: linea ? "line" : "shadow" }, formatter: ttFmt },
      xAxis: horiz ? ejeVal : ejeCat, yAxis: horiz ? ejeCat : ejeVal,
      dataZoom: !horiz && spec.cats.length > 60 ? [{ type: "inside" }] : undefined,
      series: spec.series.map((s) => ({
        name: s.nombre, type: linea ? "line" : "bar", data: s.datos, showSymbol: linea && spec.cats.length < 40, symbolSize: 8,
        lineStyle: { width: 2 },
        areaStyle: spec.tipo === "area" || (linea && !multi)
          ? { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: colores[0] + "40" }, { offset: 1, color: colores[0] + "00" }]) }
          : undefined,
        barMaxWidth: 28, itemStyle: { borderRadius: 0 }, emphasis: { itemStyle: { color: "#fbec2c", borderColor: "#111111", borderWidth: 1 } }, cursor: spec.onClick ? "pointer" : "default",
      })),
    };
  },
  repintar() { this.lista.forEach((x) => x.el.isConnected && x.ch.setOption(this.opcion(x.spec), true)); },
  redimensionar() { this.lista.forEach((x) => x.el.isConnected && x.ch.resize()); },
};
addEventListener("resize", () => Graficos.redimensionar());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => Graficos.repintar());

/* ================================================================ filtros comunes */
let OPC = null;
async function opciones() { return OPC || (OPC = await api("/api/opciones")); }

async function crearFiltros(cont, alCambiar, { montos = false } = {}) {
  const o = await opciones();
  const sel = (n, et, vals, todos = "Todos") =>
    `<label>${et}<select name="${n}"><option value="">${todos}</option>${vals.map((v) => `<option>${esc(v)}</option>`).join("")}</select></label>`;
  cont.innerHTML =
    sel("anio_desde", "Desde", o.anios, "—") + sel("anio_hasta", "Hasta", o.anios, "—") +
    sel("provincia", "Provincia", o.provincias) + sel("categoria", "Categoría", o.categorias) +
    sel("tipo_proceso", "Tipo de proceso", o.tipos) +
    (montos ? `<label>Monto mín.<input name="monto_min" type="number" min="0" step="any"></label><label>Monto máx.<input name="monto_max" type="number" min="0" step="any"></label>
      <label>Orden<select name="orden"><option value="relevancia">Relevancia</option><option value="monto_desc">Monto ↓</option><option value="monto_asc">Monto ↑</option><option value="fecha_desc">Más recientes</option><option value="fecha_asc">Más antiguos</option></select></label>` : "") +
    `<input type="hidden" name="entidad_ruc"><input type="hidden" name="proveedor_ruc">
     <button type="button" class="sec" data-limpiar>Limpiar</button><span class="ayuda" data-extra></span>`;
  $$("select, input", cont).forEach((e) => e.addEventListener("change", alCambiar));
  $("[data-limpiar]", cont).onclick = () => { $$("select, input", cont).forEach((e) => (e.value = e.name === "orden" ? "relevancia" : "")); $("[data-extra]", cont).textContent = ""; alCambiar(); };
  return {
    valores: () => Object.fromEntries($$("select, input", cont).map((e) => [e.name, e.value])),
    poner(n, v, etiqueta) {
      const e = $(`[name="${n}"]`, cont);
      if (!e) return;
      if (e.tagName === "SELECT" && v && ![...e.options].some((x) => x.value === v)) e.add(new Option(v, v));
      e.value = v ?? "";
      if (etiqueta) $("[data-extra]", cont).textContent = etiqueta;
    },
  };
}

function tabla(cols, filas, { enlaces = {}, num = [] } = {}) {
  const esNum = (c, i) => num.includes(c) || filas.some((f) => typeof f[i] === "number") && !/(^id$|ruc|anio|codigo)/i.test(c);
  const nums = cols.map(esNum);
  return `<table class="t"><thead><tr>${cols.map((c, i) => `<th class="${nums[i] ? "num" : ""}">${esc(c)}</th>`).join("")}</tr></thead><tbody>` +
    filas.map((f) => `<tr>${f.map((v, i) => {
      const c = cols[i];
      let txt = typeof v === "number" && nums[i] ? (Number.isInteger(v) ? fN(v) : nf2.format(v)) : esc(typeof v === "object" && v ? JSON.stringify(v) : v ?? "");
      if (enlaces[c] && v != null) txt = `<a data-abrir="${enlaces[c]}" data-val="${esc(v)}">${txt}</a>`;
      return `<td class="${nums[i] ? "num" : ""}">${txt}</td>`;
    }).join("")}</tr>`).join("") + "</tbody></table>";
}
// enlaces delegados: abrir proceso / proveedor / entidad
document.addEventListener("click", (ev) => {
  const a = ev.target.closest("[data-abrir]");
  if (!a) return;
  ev.preventDefault();
  Panel.abrir(a.dataset.abrir, a.dataset.val);
});

/* ================================================================ dashboard */
const Dashboard = {
  filtros: null,
  async cargar() {
    if (!Dashboard.filtros) Dashboard.filtros = await crearFiltros($("#filtros-dash"), () => Dashboard.cargar());
    const f = Dashboard.filtros.valores();
    $("#kpis").innerHTML = `<div class="kpi"><div class="e"><span class="giro"></span> Calculando…</div></div>`;
    let d;
    try { d = await api("/api/dashboard?" + qs(f)); } catch (e) { $("#kpis").innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
    const k = d.kpi;
    const kp = (i, v, e, t = "", cls = "") => `<div class="kpi ${cls}" title="${esc(t)}"><span class="tile">${ic(i)}</span><div><div class="v">${v}</div><div class="e">${e}</div></div></div>`;
    $("#kpis").innerHTML =
      kp("coins", "USD " + fCorto(k.monto), "Monto adjudicado · " + fUSD(k.monto), fUSD(k.monto), "destacado") + kp("file", fN(k.procesos), "Procesos") +
      kp("building", fN(k.entidades), "Entidades contratantes") + kp("users", fN(k.proveedores), "Proveedores adjudicados") +
      kp("trend", k.oferentes_prom == null ? "—" : nf2.format(k.oferentes_prom), "Oferentes promedio en competitivos") +
      kp("alert", fPct(k.pct_oferente_unico), "Competitivos con un solo oferente") +
      kp("scale", fPct(k.ahorro_pct), "Adjudicado bajo el referencial", "1 − adjudicado / referencial, en procesos con ambos montos");

    const porNombre = (arr) => ({ cats: arr.map((x) => x.nombre), m: arr.map((x) => x.monto), n: arr.map((x) => x.procesos) });
    const extraN = (n) => (i) => `<br>${fN(n[i])} procesos`;
    const a = d.por_anio;
    Graficos.crear({ el: $("#g-anio"), tipo: "barras", cats: a.map((x) => String(x.anio)), series: [{ nombre: "Monto", datos: a.map((x) => x.monto) }],
      extra: extraN(a.map((x) => x.procesos)), onClick: (n) => { Dashboard.filtros.poner("anio_desde", n); Dashboard.filtros.poner("anio_hasta", n); Dashboard.cargar(); } });
    Graficos.crear({ el: $("#g-mes"), tipo: "lineas", cats: d.por_mes.map((x) => x.mes), series: [{ nombre: "Procesos", datos: d.por_mes.map((x) => x.procesos) }],
      fmt: fN, extra: ((m) => (i) => `<br>USD ${fCorto(m[i])}`)(d.por_mes.map((x) => x.monto)) });
    const t = porNombre(d.por_tipo);
    Graficos.crear({ el: $("#g-tipo"), tipo: "barras_horizontales", cats: t.cats, series: [{ nombre: "Monto", datos: t.m }], extra: extraN(t.n),
      onClick: (n) => { Dashboard.filtros.poner("tipo_proceso", n); Dashboard.cargar(); } });
    const p = porNombre(d.por_provincia);
    Graficos.crear({ el: $("#g-prov"), tipo: "barras_horizontales", cats: p.cats, series: [{ nombre: "Monto", datos: p.m }], extra: extraN(p.n),
      onClick: (n) => { if (n !== "SIN DATO") { Dashboard.filtros.poner("provincia", n); Dashboard.cargar(); } } });
    const c = porNombre(d.por_categoria);
    Graficos.crear({ el: $("#g-cat"), tipo: "barras_horizontales", cats: c.cats, series: [{ nombre: "Monto", datos: c.m }], extra: extraN(c.n),
      onClick: (n) => { Dashboard.filtros.poner("categoria", n); Dashboard.cargar(); } });
    Graficos.crear({ el: $("#g-ofer"), tipo: "barras", cats: d.oferentes.map((x) => x.nombre + (x.nombre === "1" ? " oferente" : "")), series: [{ nombre: "Procesos", datos: d.oferentes.map((x) => x.procesos) }], fmt: fN });
    Graficos.crear({ el: $("#g-unico"), tipo: "lineas", cats: a.map((x) => String(x.anio)), series: [{ nombre: "% un oferente", datos: a.map((x) => x.pct_oferente_unico) }], fmt: fPct });

    $("#t-entidades").innerHTML = listaTop(d.top_entidades, "entidad");
    $("#t-proveedores").innerHTML = listaTop(d.top_proveedores, "proveedor");
  },
};
function listaTop(arr, tipo) {
  return `<table class="t"><thead><tr><th>Nombre</th><th class="num">Procesos</th><th class="num">Monto USD</th></tr></thead><tbody>` +
    arr.map((x, i) => `<tr><td><span class="rank">${i + 1}</span><a data-abrir="${tipo}" data-val="${esc(x.ruc)}">${esc(x.nombre)}</a></td><td class="num">${fN(x.procesos)}</td><td class="num">${fCorto(x.monto)}</td></tr>`).join("") +
    "</tbody></table>";
}

/* ================================================================ buscador */
const Buscador = {
  filtros: null, pagina: 1,
  async buscar(pagina = 1) {
    if (!Buscador.filtros) Buscador.filtros = await crearFiltros($("#filtros-busq"), () => Buscador.buscar(1), { montos: true });
    Buscador.pagina = pagina;
    const f = { ...Buscador.filtros.valores(), q: $("#q").value, pagina, tam: 25 };
    const url = qs(f);
    $("#resumen-busq").innerHTML = `<span class="giro"></span> Buscando…`;
    let r;
    const t0 = performance.now();
    try { r = await api("/api/buscar?" + url); } catch (e) { $("#resumen-busq").innerHTML = `<span class="error">${esc(e.message)}</span>`; return; }
    const ms = Math.round(performance.now() - t0);
    $("#resumen-busq").innerHTML = `<span><b>${fN(r.total)}</b> procesos</span><span>·</span><span>monto adjudicado <b>${fUSD(r.monto_total)}</b></span>
      <span class="etq">${ms} ms</span><a href="/api/exportar?${esc(url)}" download>${ic("download")} Exportar CSV</a>`;
    $("#resultados").innerHTML = r.resultados.map((x) => `
      <div class="res" data-abrir="proceso" data-val="${x.id}">
        <div class="cab"><span class="cod">${esc(x.codigo)}</span><span class="monto">${fUSD(x.monto ?? x.monto_referencial)}${x.monto == null && x.monto_referencial != null ? ' <span class="etq">referencial</span>' : ""}</span></div>
        <div class="desc">${esc((x.descripcion || x.titulo || "").slice(0, 300))}</div>
        <div class="meta">
          <span class="etq">${ic("calendar")}${esc(x.fecha || "s/f")}</span>
          <span class="etq">${ic("building")}${esc((x.entidad_nombre || "").slice(0, 60))}</span>
          ${x.provincia ? `<span class="etq verde">${ic("pin")}${esc(x.provincia)}</span>` : ""}
          <span class="etq verde">${esc(x.tipo_proceso || "")}</span>
          ${x.num_oferentes != null ? `<span class="etq">${ic("users")}${x.num_oferentes} oferente${x.num_oferentes === 1 ? "" : "s"}</span>` : ""}
          ${x.proveedores ? `<span class="etq">→ ${esc(x.proveedores.slice(0, 80))}</span>` : ""}</div>
      </div>`).join("") || `<div class="vacio"><span class="tile">${ic("search")}</span><p><b>Sin resultados.</b><br>Prueba con menos palabras o quita algún filtro.</p></div>`;
    const fac = r.facetas || {};
    const bloque = (t, campo, arr) => !arr?.length ? "" : `<h4>${t}</h4>` + arr.filter((x) => x.valor != null)
      .map((x) => `<a data-faceta="${campo}" data-v="${esc(x.valor)}"><span>${esc(x.valor)}</span><span>${fN(x.n)}</span></a>`).join("");
    $("#facetas").innerHTML = bloque("Año", "anio", fac.anio) + bloque("Tipo de proceso", "tipo_proceso", fac.tipo_proceso) + bloque("Provincia", "provincia", fac.provincia);
    $$("#facetas [data-faceta]").forEach((a) => (a.onclick = () => {
      const c = a.dataset.faceta, v = a.dataset.v;
      if (c === "anio") { Buscador.filtros.poner("anio_desde", v); Buscador.filtros.poner("anio_hasta", v); } else Buscador.filtros.poner(c, v);
      Buscador.buscar(1);
    }));
    const paginas = Math.ceil(r.total / 25);
    $("#paginacion").innerHTML = paginas > 1 ? `<button class="sec" ${pagina <= 1 ? "disabled" : ""} data-p="${pagina - 1}">←</button>
      <span>Página ${fN(pagina)} de ${fN(paginas)}</span><button class="sec" ${pagina >= paginas ? "disabled" : ""} data-p="${pagina + 1}">→</button>` : "";
    $$("#paginacion [data-p]").forEach((b) => (b.onclick = () => { Buscador.buscar(+b.dataset.p); $("main").scrollTo(0, 0); }));
  },
};
$("#form-buscar").addEventListener("submit", (e) => { e.preventDefault(); cargadas.buscador = true; Buscador.buscar(1); });
$$("#ejemplos-busq [data-ej]").forEach((b) => (b.onclick = () => { $("#q").value = b.dataset.ej; Buscador.buscar(1); }));

/* ================================================================ actores */
$$("#seg-actor button").forEach((b) => (b.onclick = () => {
  $$("#seg-actor button").forEach((x) => x.classList.toggle("activo", x === b));
  $("#tipo-actor").value = b.dataset.v;
  $("#q-actor").placeholder = b.dataset.v === "proveedor" ? "Nombre o RUC del proveedor…" : "Nombre o RUC de la entidad…";
  if ($("#q-actor").value.trim()) $("#form-actores").requestSubmit();
}));
$("#form-actores").addEventListener("submit", async (e) => {
  e.preventDefault();
  const tipo = $("#tipo-actor").value;
  $("#lista-actores").innerHTML = `<div class="vacio"><span class="giro"></span></div>`;
  try {
    const r = await api(`/api/actores?${qs({ q: $("#q-actor").value, tipo })}`);
    $("#lista-actores").innerHTML = r.length ? `<div class="actores">` + r.map((x) => `
      <div class="actor" data-abrir="${tipo}" data-val="${esc(x.ruc)}">
        <span class="tile">${ic(tipo === "proveedor" ? "users" : "building")}</span>
        <div><b>${esc(x.nombre)}</b><span class="ruc">RUC ${esc(x.ruc)}${x.provincia ? " · " + esc(x.provincia) : ""}</span>
          <div class="datos-a"><span><strong>${fN(x.n_procesos)}</strong> procesos</span><span><strong>USD ${fCorto(x.monto_total)}</strong></span><span>${x.primer_anio}–${x.ultimo_anio}</span></div></div>
      </div>`).join("") + "</div>"
      : `<div class="vacio"><span class="tile">${ic("search")}</span><p><b>No encontramos coincidencias.</b><br>Revisa el nombre o prueba con el RUC.</p></div>`;
  } catch (er) { $("#lista-actores").innerHTML = `<p class="error">${esc(er.message)}</p>`; }
});

/* ================================================================ panel de detalle */
const Panel = {
  pila: [],
  async abrir(tipo, val, apilar = true) {
    if (apilar) Panel.pila.push([tipo, val]);
    $("#panel").classList.remove("oculto");
    $("#velo").classList.remove("oculto");
    $("#panel-atras").style.visibility = Panel.pila.length > 1 ? "visible" : "hidden";
    const c = $("#panel-cuerpo");
    c.innerHTML = `<span class="giro"></span> Cargando…`;
    try {
      if (tipo === "proceso") await Panel.proceso(val, c);
      else await Panel.actor(tipo, val, c);
      c.scrollTo(0, 0);
    } catch (e) { c.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  },
  async proceso(id, c) {
    const d = await api("/api/proceso/" + encodeURIComponent(id));
    const p = d.proceso;
    $("#panel-titulo").textContent = p.codigo || p.ocid;
    const fila = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${v}</dd>`);
    const monto = (et, v) => (v == null ? "" : `<div><span>${et}</span><b>${fUSD(v)}</b></div>`);
    c.innerHTML = `<div class="ficha-cab">
        <div class="meta" style="display:flex;gap:6px;flex-wrap:wrap">
          <span class="etq verde">${esc(p.tipo_proceso || "")}</span><span class="etq">${ic("calendar")}${esc(p.fecha || "s/f")}</span>
          ${p.provincia ? `<span class="etq">${ic("pin")}${esc(p.provincia)}</span>` : ""}<span class="etq">${esc(p.estado || "")}</span></div>
        <div class="titulo">${esc(p.descripcion || p.titulo)}</div>
        <div>${ic("building")} <a data-abrir="entidad" data-val="${esc(p.entidad_ruc)}">${esc(p.entidad_nombre)}</a></div>
        <div class="ficha-montos">${monto("Referencial", p.monto_referencial)}${monto("Adjudicado", p.monto_adjudicado)}${monto("Contratado", p.monto_contratado)}
          ${p.num_oferentes != null ? `<div><span>Oferentes</span><b>${p.num_oferentes}</b></div>` : ""}</div>
      </div>
      <h4>Datos del proceso</h4><dl class="datos">
      ${fila("Código", esc(p.codigo))}${fila("OCID", esc(p.ocid))}${fila("Fecha", esc(p.fecha))}
      ${fila("Entidad", `<a data-abrir="entidad" data-val="${esc(p.entidad_ruc)}">${esc(p.entidad_nombre)}</a> (${esc(p.entidad_ruc)})`)}
      ${fila("Ubicación", esc([p.provincia, p.canton].filter(Boolean).join(" / ")))}
      ${fila("Tipo de proceso", esc(p.tipo_detalle))}${fila("Categoría", esc(p.categoria))}${fila("Método", esc(p.metodo))}${fila("Estado", esc(p.estado))}
      ${fila("Monto referencial", fUSD(p.monto_referencial))}${fila("Monto adjudicado", fUSD(p.monto_adjudicado))}${fila("Monto contratado", fUSD(p.monto_contratado))}
      ${fila("Presupuesto", fUSD(p.presupuesto))}${fila("Partida", esc(p.partida))}${fila("Oferentes", p.num_oferentes)}
      ${fila("Periodo de ofertas", esc([p.fecha_inicio_ofertas, p.fecha_fin_ofertas].filter(Boolean).join(" → ")))}
      ${fila("CPC", esc([p.cpc, p.cpc_descripcion].filter(Boolean).join(" · ")))}${fila("Convenio", esc(p.convenio))}${fila("Etapas OCDS", esc(p.etapas))}
    </dl>`;
    const sec = (t, filas, cols, op) => filas.length ? `<h4>${t} (${filas.length})</h4><div class="tabla-scroll">${tabla(cols, filas.map((f) => cols.map((k) => f[k])), op)}</div>` : "";
    c.innerHTML += sec("Adjudicaciones", d.adjudicaciones, ["proveedor_ruc", "proveedor_nombre", "proveedor_provincia", "estado", "fecha", "monto"], { enlaces: { proveedor_ruc: "proveedor" } });
    c.innerHTML += sec("Contratos", d.contratos, ["contrato_id", "estado", "fecha_firma", "fecha_inicio", "fecha_fin", "duracion_dias", "monto"]);
    c.innerHTML += sec("Ítems", d.items, ["descripcion", "cpc", "cantidad", "unidad", "precio_unitario", "total"]);
    c.innerHTML += sec("Ofertas", d.ofertas, ["oferente_ruc", "oferente_nombre", "estado", "fecha"], { enlaces: { oferente_ruc: "proveedor" } });
  },
  async actor(tipo, ruc, c) {
    const d = await api(`/api/${tipo}/${encodeURIComponent(ruc)}`);
    const i = d.info;
    $("#panel-titulo").textContent = i.nombre;
    c.innerHTML = `<div class="ficha-cab">
        <div style="display:flex;gap:12px;align-items:center"><span class="tile">${ic(tipo === "proveedor" ? "users" : "building")}</span>
          <div><div class="titulo" style="margin:0">${esc(i.nombre)}</div><span class="ayuda">RUC ${esc(i.ruc)} · ${esc([i.provincia, i.canton].filter(Boolean).join(" / "))}</span></div></div>
        <div class="ficha-montos"><div><span>Monto total</span><b>${fUSD(i.monto_total)}</b></div><div><span>Procesos</span><b>${fN(i.n_procesos)}</b></div>
          ${i.n_entidades != null ? `<div><span>Entidades distintas</span><b>${fN(i.n_entidades)}</b></div>` : ""}<div><span>Años activos</span><b>${i.primer_anio}–${i.ultimo_anio}</b></div></div>
      </div>
      <h4>Monto por año</h4><div class="tarjeta"><div class="graf" id="g-panel"></div></div>`;
    const otros = tipo === "proveedor" ? ["Principales entidades contratantes", d.entidades, "entidad"] : ["Principales proveedores", d.proveedores, "proveedor"];
    c.innerHTML += `<h4>${otros[0]}</h4><div class="tarjeta">` + listaTop(otros[1], otros[2]) + "</div>";
    c.innerHTML += `<h4>Por tipo de proceso</h4><div class="tarjeta">` + tabla(["Tipo", "Procesos", "Monto USD"], d.tipos.map((x) => [x.nombre, x.procesos, x.monto])) + "</div>";
    c.innerHTML += `<h4>Procesos de mayor monto</h4><div class="tabla-scroll">` +
      tabla(["id", "codigo", "fecha", "entidad_nombre", "descripcion", "monto"], d.procesos.map((x) => [x.id, x.codigo, x.fecha, x.entidad_nombre, (x.descripcion || "").slice(0, 120), x.monto]), { enlaces: { id: "proceso" } }) + "</div>";
    Graficos.crear({ el: $("#g-panel"), tipo: "barras", cats: d.por_anio.map((x) => String(x.anio)), series: [{ nombre: "Monto", datos: d.por_anio.map((x) => x.monto) }],
      extra: ((n) => (k) => `<br>${fN(n[k])} procesos`)(d.por_anio.map((x) => x.procesos)) });
  },
};
$("#panel-cerrar").onclick = $("#velo").onclick = () => { $("#panel").classList.add("oculto"); $("#velo").classList.add("oculto"); Panel.pila = []; };
$("#panel-atras").onclick = () => { Panel.pila.pop(); const u = Panel.pila[Panel.pila.length - 1]; if (u) Panel.abrir(u[0], u[1], false); };
addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#panel").classList.contains("oculto")) $("#panel-cerrar").click(); });

/* ================================================================ consola SQL */
let ultimoSQL = null;
async function ejecutarSQL() {
  $("#sql-info").innerHTML = `<span class="giro"></span>`;
  const t0 = performance.now();
  try {
    const r = await api("/api/sql", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sql: $("#sql-texto").value, limite: 5000 }) });
    ultimoSQL = r;
    $("#sql-info").textContent = `${fN(r.filas.length)} filas${r.truncado ? " (limitado a 5.000)" : ""} · ${Math.round(performance.now() - t0)} ms`;
    const enl = {};
    r.columnas.forEach((c) => { if (c === "id" || c === "proceso_id") enl[c] = "proceso"; if (c === "proveedor_ruc") enl[c] = "proveedor"; if (c === "entidad_ruc") enl[c] = "entidad"; });
    $("#sql-res").innerHTML = `<div class="tabla-scroll">${tabla(r.columnas, r.filas, { enlaces: enl })}</div>`;
  } catch (e) { $("#sql-info").textContent = ""; $("#sql-res").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
$("#btn-sql").onclick = ejecutarSQL;
$("#sql-texto").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); ejecutarSQL(); } });
function descargarCSV(cols, filas, nombre) {
  const q = (v) => (v == null ? "" : /[",;\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const txt = "﻿" + [cols, ...filas].map((f) => f.map(q).join(",")).join("\n");
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([txt], { type: "text/csv" })), download: nombre });
  a.click(); URL.revokeObjectURL(a.href);
}
$("#btn-sql-csv").onclick = () => ultimoSQL && descargarCSV(ultimoSQL.columnas, ultimoSQL.filas, "consulta_sercop.csv");

/* ================================================================ chat con el agente */
/* Sesiones: cada conversación se guarda en localStorage (sesiones) salvo en modo incógnito,
   que vive solo en memoria y se descarta al salir de él o al recargar la página. */
const Sesiones = {
  CLAVE: "sesiones",
  MAX: 100,
  lista: [],
  actual: null,      // objeto sesión en curso (puede no estar guardado aún)
  incognito: false,
  cargar() {
    Sesiones.lista = store.get(Sesiones.CLAVE, []);
    // migración del chat único anterior
    const viejo = store.get("chat", null);
    if (Array.isArray(viejo) && viejo.length) Sesiones.lista.unshift(Sesiones.crear(viejo));
    if (viejo) { try { localStorage.removeItem("chat"); } catch {} }
    Sesiones.guardarTodo();
    const id = store.get("sesion-actual", null);
    Sesiones.actual = Sesiones.lista.find((x) => x.id === id) || Sesiones.crear();
  },
  crear(mensajes = []) {
    const ahora = Date.now();
    return { id: ahora.toString(36) + Math.random().toString(36).slice(2, 7), titulo: "", creado: ahora, actualizado: ahora, mensajes };
  },
  tituloDe(x) {
    if (x.titulo) return x.titulo;
    const p = x.mensajes.find((m) => m.role === "user");
    const t = p ? p.content.replace(/\s+/g, " ").trim() : "Nueva conversación";
    return t.length > 60 ? t.slice(0, 57) + "…" : t;
  },
  guardarTodo() {
    Sesiones.lista.sort((a, b) => b.actualizado - a.actualizado);
    Sesiones.lista = Sesiones.lista.slice(0, Sesiones.MAX);
    store.set(Sesiones.CLAVE, Sesiones.lista);
  },
  /* llamado tras cada intercambio: persiste la sesión (salvo incógnito) */
  persistir(x) {
    if (x.incognito) return;
    x.actualizado = Date.now();
    x.mensajes = x.mensajes.slice(-60);
    if (!Sesiones.lista.includes(x)) Sesiones.lista.unshift(x);
    Sesiones.guardarTodo();
    if (x === Sesiones.actual) store.set("sesion-actual", x.id);
    Sesiones.pintar();
  },
  abrir(x) {
    if (Chat.enCurso) Chat.enCurso.abort();
    Sesiones.actual = x;
    if (!x.incognito) store.set("sesion-actual", x.id);
    Chat.pintarHistorial();
    Sesiones.pintar();
    if (matchMedia("(max-width: 900px)").matches) Sesiones.plegar(true);
  },
  nueva() {
    const x = Sesiones.crear();
    if (Sesiones.incognito) x.incognito = true;
    Sesiones.abrir(x);
    $("#pregunta").focus();
  },
  alternarIncognito() {
    Sesiones.incognito = !Sesiones.incognito;
    Sesiones.nueva();   // el incógnito empieza siempre en una conversación limpia; al salir se descarta
  },
  borrar(id) {
    Sesiones.lista = Sesiones.lista.filter((x) => x.id !== id);
    Sesiones.guardarTodo();
    if (Sesiones.actual.id === id) Sesiones.nueva(); else Sesiones.pintar();
  },
  borrarTodo() {
    Sesiones.lista = [];
    Sesiones.guardarTodo();
    try { localStorage.removeItem("sesion-actual"); } catch {}
    Sesiones.incognito = false;
    Sesiones.nueva();
  },
  renombrar(id, el) {
    const x = Sesiones.lista.find((s) => s.id === id);
    if (!x) return;
    const inp = document.createElement("input");
    inp.className = "ses-renombrar";
    inp.value = Sesiones.tituloDe(x);
    el.replaceWith(inp);
    inp.focus(); inp.select();
    let hecho = false;
    const fin = (ok) => {
      if (hecho) return; hecho = true;
      if (ok) { x.titulo = inp.value.trim().slice(0, 80); store.set(Sesiones.CLAVE, Sesiones.lista); }
      Sesiones.pintar();
    };
    inp.onkeydown = (e) => { if (e.key === "Enter") fin(true); else if (e.key === "Escape") fin(false); };
    inp.onblur = () => fin(true);
    inp.onclick = (e) => e.stopPropagation();
  },
  grupo(t) {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    const hoy = d.getTime(), dia = 864e5;
    if (t >= hoy) return "Hoy";
    if (t >= hoy - dia) return "Ayer";
    if (t >= hoy - 7 * dia) return "Últimos 7 días";
    if (t >= hoy - 30 * dia) return "Últimos 30 días";
    return "Anteriores";
  },
  pintar() {
    const inc = Sesiones.incognito;
    $("#tab-agente").classList.toggle("incognito", inc);
    $("#ses-incognito").setAttribute("aria-pressed", inc);
    $("#ses-incognito").classList.toggle("on", inc);
    $("#aviso-incognito").hidden = !Sesiones.actual.incognito;
    $("#chat-titulo").textContent = Sesiones.actual.mensajes.length && !Sesiones.actual.incognito ? Sesiones.tituloDe(Sesiones.actual) : "";
    $("#ses-borrar-todo").disabled = !Sesiones.lista.length;
    const f = $("#ses-filtro").value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const norm = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const vis = Sesiones.lista.filter((x) => !f || norm(Sesiones.tituloDe(x)).includes(f) || x.mensajes.some((m) => norm(m.content).includes(f)));
    let html = "", g = null;
    for (const x of vis) {
      const gr = Sesiones.grupo(x.actualizado);
      if (gr !== g) { html += `<div class="ses-grupo">${gr}</div>`; g = gr; }
      html += `<div class="ses-item${x === Sesiones.actual ? " activo" : ""}" data-id="${esc(x.id)}" role="button" tabindex="0">
        ${ic("chat")}<span class="ses-titulo" title="${esc(Sesiones.tituloDe(x))}">${esc(Sesiones.tituloDe(x))}</span>
        <span class="ses-acc"><button type="button" class="icono" data-acc="renombrar" title="Renombrar">${ic("edit")}</button><button type="button" class="icono" data-acc="borrar" title="Borrar conversación">${ic("trash")}</button></span>
      </div>`;
    }
    if (!vis.length) html = `<p class="ses-vacio">${f ? "Sin coincidencias." : "Aún no hay conversaciones guardadas."}</p>`;
    $("#ses-lista").innerHTML = html;
  },
  plegar(si) {
    $("#tab-agente").classList.toggle("sin-historial", si);
    if (!matchMedia("(max-width: 900px)").matches) store.set("ses-plegado", si);
  },
};
/* confirmación en dos clics, sin diálogos nativos */
function confirmarEn(btn, texto, accion) {
  if (btn.dataset.confirmar) { delete btn.dataset.confirmar; btn.classList.remove("confirmar"); accion(); return; }
  const orig = btn.innerHTML;
  btn.dataset.confirmar = "1"; btn.classList.add("confirmar");
  const sp = btn.querySelector("span"); if (sp) sp.textContent = texto; else btn.title = texto;
  setTimeout(() => { if (btn.isConnected && btn.dataset.confirmar) { delete btn.dataset.confirmar; btn.classList.remove("confirmar"); btn.innerHTML = orig; } }, 3500);
}
$("#ses-lista").addEventListener("click", (e) => {
  const it = e.target.closest(".ses-item"); if (!it) return;
  const id = it.dataset.id, b = e.target.closest("button[data-acc]");
  if (b?.dataset.acc === "borrar") { e.stopPropagation(); confirmarEn(b, "¿Borrar?", () => Sesiones.borrar(id)); return; }
  if (b?.dataset.acc === "renombrar") { e.stopPropagation(); Sesiones.renombrar(id, $(".ses-titulo", it)); return; }
  if (e.target.closest("input")) return;
  const x = Sesiones.lista.find((s) => s.id === id);
  if (x && x !== Sesiones.actual) { Sesiones.incognito = false; Sesiones.abrir(x); }
});
$("#ses-lista").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("ses-item")) e.target.click(); });
$("#ses-nueva").onclick = () => Sesiones.nueva();
$("#ses-incognito").onclick = () => Sesiones.alternarIncognito();
$("#ses-borrar-todo").onclick = (e) => confirmarEn(e.currentTarget, "Confirmar: borrar todo", () => Sesiones.borrarTodo());
$("#ses-filtro").addEventListener("input", () => Sesiones.pintar());
$("#ses-plegar").onclick = () => Sesiones.plegar(true);
$("#ses-mostrar").onclick = () => Sesiones.plegar(false);
$("#ses-velo").onclick = () => Sesiones.plegar(true);

const Chat = {
  get historial() { return Sesiones.actual.mensajes; },
  enCurso: null,
  md(t) { return DOMPurify.sanitize(marked.parse(t || "")); },
  /* sin conversación: portada con la entrada grande; con conversación: entrada fija abajo */
  ubicarEntrada() {
    const conversando = Chat.historial.length > 0;
    $("#tab-agente").classList.toggle("conversando", conversando);
    $("#bienvenida").style.display = conversando ? "none" : "";
    (conversando ? $("#dock") : $("#hero-slot")).prepend($("#form-chat"));
    $("#pregunta").placeholder = conversando ? "Escribe tu siguiente pregunta…" : "Pregunta lo que quieras sobre contratación pública…";
  },
  pintarHistorial() {
    $$("#mensajes .msg").forEach((m) => m.remove());
    Chat.ubicarEntrada();
    for (const m of Chat.historial) m.role === "user" ? Chat.burbujaUsuario(m.content) : (Chat.nuevoAsistente().texto.innerHTML = Chat.md(m.content));
    $("#mensajes").scrollTop = Chat.historial.length ? $("#mensajes").scrollHeight : 0;
  },
  burbujaUsuario(t) {
    const d = document.createElement("div");
    d.className = "msg usuario";
    d.innerHTML = `<div class="burbuja">${esc(t)}</div>`;
    $("#mensajes").append(d);
  },
  nuevoAsistente() {
    const d = document.createElement("div");
    d.className = "msg asistente";
    d.innerHTML = `<span class="avatar">${ic("spark")}</span><div class="cuerpo"><div class="pasos"></div><div class="texto"></div></div>`;
    $("#mensajes").append(d);
    return { pasos: $(".pasos", d), texto: $(".texto", d) };
  },
  abajo() { const m = $("#mensajes"); if (m.scrollHeight - m.scrollTop - m.clientHeight < 300) m.scrollTop = m.scrollHeight; },
  etiqueta(ev) {
    const a = ev.args || {};
    const m = { consultar_sql: ["db", "Consultando la base" + (a.proposito ? ": " + a.proposito : "")], buscar_procesos: ["search", `Buscando “${a.texto || ""}”`],
      ver_proceso: ["file", "Revisando el proceso " + (a.codigo || a.id || "")], buscar_actor: [a.tipo === "entidad" ? "building" : "users", `Buscando ${a.tipo || ""} “${a.texto || ""}”`],
      crear_grafico: ["chart", "Creando gráfico: " + (a.titulo || "")] }[ev.nombre] || ["spark", ev.nombre];
    return ic(m[0]) + `<span>${esc(m[1])}</span>`;
  },
  botonEnviar(enCurso) {
    $("#btn-enviar").innerHTML = ic(enCurso ? "stop" : "arrow");
    $("#btn-enviar").title = enCurso ? "Detener" : "Enviar (Enter)";
  },
  async enviar(texto) {
    texto = texto.trim();
    if (!texto || Chat.enCurso) return;
    const sesion = Sesiones.actual, hist = sesion.mensajes;   // fijadas: el usuario puede cambiar de sesión mientras responde
    hist.push({ role: "user", content: texto });
    Chat.ubicarEntrada();
    Chat.burbujaUsuario(texto);
    const ui = Chat.nuevoAsistente();
    ui.texto.innerHTML = escribiendo;
    $("#mensajes").scrollTop = $("#mensajes").scrollHeight;
    $("#pregunta").focus();
    const ctrl = new AbortController();
    Chat.enCurso = ctrl;
    Chat.botonEnviar(true);
    let respuesta = "", razon = null, pend = false;
    const pasos = {};
    const render = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; ui.texto.innerHTML = respuesta.trim() ? Chat.md(respuesta) : escribiendo; Chat.abajo(); }); };
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mensajes: hist }), signal: ctrl.signal });
      if (!r.ok) {
        let m = r.statusText;
        try { m = (await r.json()).detail || m; } catch {}
        throw new Error(m);
      }
      const lector = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await lector.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const linea = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!linea.startsWith("data: ")) continue;
          const ev = JSON.parse(linea.slice(6));
          if (ev.tipo === "modelo") ui.texto.parentElement.insertAdjacentHTML("beforeend", `<div class="modelo" title="Modelo reportado por la API">${ic("spark")}Respondido por ${esc(ev.nombre)}</div>`);
          else if (ev.tipo === "texto") { respuesta += ev.texto; render(); }
          else if (ev.tipo === "razonamiento") {
            if (!razon) { const d = document.createElement("details"); d.className = "paso"; d.innerHTML = `<summary>${ic("spark")}<span>Razonamiento</span></summary><div class="det razon"></div>`; ui.pasos.append(d); razon = $(".razon", d); }
            razon.textContent += ev.texto;
          } else if (ev.tipo === "herramienta") {
            if (respuesta.trim()) { const p = document.createElement("div"); p.innerHTML = Chat.md(respuesta); ui.pasos.append(p); respuesta = ""; render(); }
            const d = document.createElement("details");
            d.className = "paso";
            d.innerHTML = `<summary>${Chat.etiqueta(ev)}<span class="giro"></span></summary><div class="det"></div>`;
            ui.pasos.append(d);
            pasos[ev.id] = d;
            if (ev.args?.sql) $(".det", d).innerHTML = `<pre>${esc(ev.args.sql)}</pre>`;
            Chat.abajo();
          } else if (ev.tipo === "resultado") Chat.pintarResultado(pasos[ev.id], ev);
          else if (ev.tipo === "error") { respuesta += `\n\n**Error:** ${ev.texto}`; render(); }
        }
      }
    } catch (e) {
      if (e.name !== "AbortError") respuesta += `\n\n**Error de conexión:** ${e.message}`;
      else respuesta += "\n\n_(detenido)_";
    } finally {
      Chat.enCurso = null;
      Chat.botonEnviar(false);
      ui.texto.innerHTML = Chat.md(respuesta);
      hist.push({ role: "assistant", content: respuesta || "(sin respuesta)" });
      Sesiones.persistir(sesion);
      Chat.abajo();
    }
  },
  pintarResultado(d, ev) {
    if (!d) return;
    const s = $("summary", d);
    s.querySelector(".giro")?.remove();
    s.insertAdjacentHTML("beforeend", ` <span class="ayuda">· ${ev.ok ? (ev.resumen ? esc(ev.resumen) + " · " : "") + ev.segundos + " s" : "error"}</span>`);
    if (!ev.ok) d.classList.add("error");
    const det = $(".det", d);
    if (ev.error) det.insertAdjacentHTML("beforeend", `<p class="error">${esc(ev.error)}</p>`);
    if (ev.tabla) {
      const enl = {};
      ev.tabla.columnas.forEach((c) => { if (c === "id" || c === "proceso_id") enl[c] = "proceso"; if (/proveedor_ruc|oferente_ruc/.test(c)) enl[c] = "proveedor"; if (c === "entidad_ruc") enl[c] = "entidad"; });
      det.insertAdjacentHTML("beforeend", `<div class="tabla-scroll" style="max-height:320px">${tabla(ev.tabla.columnas, ev.tabla.filas, { enlaces: enl })}</div>`);
    }
    if (ev.proceso_id) det.insertAdjacentHTML("beforeend", `<a data-abrir="proceso" data-val="${ev.proceso_id}">Abrir ficha del proceso →</a>`);
    if (ev.grafico) {
      const g = ev.grafico, el = document.createElement("div");
      el.className = "graf-chat";
      d.insertAdjacentElement("afterend", el);
      const ix = g.columnas.indexOf(g.x);
      Graficos.crear({ el, tipo: g.tipo, cats: g.filas.map((f) => String(f[ix])),
        series: g.series.map((s) => ({ nombre: s, datos: g.filas.map((f) => f[g.columnas.indexOf(s)]) })) });
      const tt = document.createElement("div");
      tt.className = "graf-titulo"; tt.textContent = g.titulo;
      el.insertAdjacentElement("beforebegin", tt);
    }
    Chat.abajo();
  },
};
$("#form-chat").addEventListener("submit", (e) => {
  e.preventDefault();
  if (Chat.enCurso) { Chat.enCurso.abort(); return; }
  const t = $("#pregunta").value; $("#pregunta").value = ""; $("#pregunta").style.height = ""; Chat.enviar(t);
});
$("#pregunta").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#form-chat").requestSubmit(); } });
$("#pregunta").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px"; });
$("#btn-nuevo").onclick = () => Sesiones.nueva();
$$(".sugerencias button").forEach((b) => (b.onclick = () => Chat.enviar(b.dataset.q)));

/* cifras del universo de datos en la portada */
api("/api/dashboard").then((d) => {
  const k = d.kpi, c = (v, e) => `<div class="cifra"><b>${v}</b><span>${e}</span></div>`;
  $("#cifras").innerHTML = c(fCorto(k.procesos), "procesos") + c("USD " + fCorto(k.monto), "adjudicados") +
    c(fN(k.proveedores), "proveedores") + c(fN(k.entidades), "entidades") + c(d.por_anio.length, "años de datos");
}).catch(() => {});

/* barra de progreso de scroll bajo la cabecera */
(function progreso() {
  const barra = $(".barra");
  const medir = (el) => {
    const max = el.scrollHeight - el.clientHeight;
    barra.style.setProperty("--progreso", (max > 0 ? (el.scrollTop / max) * 100 : 0) + "%");
  };
  addEventListener("scroll", (e) => { if (e.target instanceof Element && (e.target.matches("main, .mensajes"))) medir(e.target); }, true);
  $$("#tabs button").forEach((b) => b.addEventListener("click", () => barra.style.setProperty("--progreso", "0%")));
})();

/* ================================================================ inicio */
Sesiones.cargar();
Sesiones.plegar(matchMedia("(max-width: 900px)").matches || store.get("ses-plegado", false));
Chat.pintarHistorial();
Sesiones.pintar();
irA(store.get("tab", "agente"));
refrescarEstado().then((e) => {
  if (e.publico) { $("#btn-ajustes").hidden = true; return; }
  if (!e.deepseek) $("#dlg-ajustes").showModal();
}).catch(() => {});
