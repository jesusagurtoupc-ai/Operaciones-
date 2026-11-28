"use client";

import { Children, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import TopNav, { CONTENEDOR, EncabezadoPagina } from "@/components/layout/TopNav";
import { formatoSoles, CAMPUS_PRINCIPAL, nombreCampus, diasEntre, formatoFecha } from "@/lib/shared";
import { useConfirmarEnLinea, useMe } from "@/lib/client";
import {
  SubirExcel, CATEGORIAS_HVAC, ESTADOS, ESTADO_CODIGO, FECHA_INFORME_EXCEL, serieMala, sinTildes, compacto, aforoDeTablas, tablasDeArchivo,
  type Equipo, type Datos, type Aforo,
} from "@/components/inventario/CargaExcel";
import { descargarExcelInventario } from "@/lib/importarExcel";
import { qrSvg } from "@/lib/qr";
import FotosMaterial from "@/components/materiales/FotosMaterial";

/**
 * Inventario de equipos (aire acondicionado, ventilación, extracción, presurización, cortinas de aire).
 *
 * Datos: el inventario guardado desde la app (/api/inventario) o, si nunca se guardó, la consolidación
 * de tres Excel (public/inventario-equipos.json). Un equipo que aparece en varios archivos es UNA fila;
 * los repetidos (misma serie, marca y modelo) se omiten. Todo se calcula aquí, en el navegador.
 *
 * Secciones: KPI · tipo de equipo y buscador · gráficos (estado por tipo, antigüedad) · mapa por pabellón
 * y piso · cantidades por tipo · prioridad de reemplazo · datos por completar · correctivos por ambiente
 * · lista con ficha (QR, edición tras el mantenimiento, correctivos del ambiente) · subir Excel.
 */

/** Lo que acompaña al inventario (de /api/inventario?extra=1). */
type Extra = {
  tickets: Record<string, { n: number; monto: number; n6?: number }>;
  verificado: Record<string, string>;
  mantenimiento: Record<string, string>;
  fallas: Record<string, number>;
  config: { precios?: Record<string, number>; presupuesto?: Record<string, number>; frecuencias?: Record<string, number>; aforo?: Aforo };
  evolucion: { mes: string; datos: Record<string, number> }[];
};
const EXTRA_VACIO: Extra = { tickets: {}, verificado: {}, mantenimiento: {}, fallas: {}, config: {}, evolucion: [] };
const DATOS_VACIOS: Datos = {
  generado: "", corte: "", fuentes: [], leidos: {}, contable_total: 0, contable_baja: 0, contable_enlazados: 0, repetidos: [], equipos: [],
};
type Ticket = { id: number; refer: number | null; ticket: string | null; descripcion: string; lugar: string | null; estado: string; monto: number | null; f_reg: string | null };

/* ───────── Clasificaciones ───────── */

const estadoDe = (e: Equipo) => ESTADOS[e.estado] ?? e.estado;
const COLOR_ESTADO: Record<string, string> = {
  Operativo: "bg-teal-soft text-teal border-teal/30",
  "Con observación": "bg-aviso-soft text-aviso border-aviso/30",
  Inoperativo: "bg-danger-soft text-danger border-danger/30",
  "Sin informe": "bg-page text-ink-soft border-line",
};
const RELLENO_ESTADO: Record<string, string> = {
  Operativo: "#127a56",
  "Con observación": "#d49a1e",
  Inoperativo: "#d0112d",
  "Sin informe": "#c8cfda",
};

/**
 * Tipo de equipo, de lo registrado, como "Categoría/Subtipo": Aire acondicionado (Split, VRV/VRF, Fan coil
 * de agua helada), Ventilación (Inyector, Ventilador centrífugo, Jetfan), Extracción (Extractor, Extractor
 * de monóxido), Presurizador, Cortina de aire, Damper.
 */
const SISTEMAS_HVAC = ["Agua helada", "Expansión directa", "Ventilación mecánica", "Monóxido y jetfan", "Cortinas de aire", "Presurización"];
function tipoEquipo(e: Equipo): string {
  // Otros sistemas (bombas, tableros, UPS…) cargados por Excel: su sistema es la categoría y su tipo, el subtipo.
  if (e.sistema && !SISTEMAS_HVAC.includes(e.sistema)) return e.tipo ? `${e.sistema}/${e.tipo}` : e.sistema;
  // El "tipo" del Excel dice "VM - INYECTOR / EXTRACTOR" para ambos: se decide por el nombre y el subtipo.
  const n = `${e.nombre} ${e.subtipo ?? ""}`.toUpperCase();
  if (n.includes("DAMPER")) return "Damper";
  if (e.sistema === "Agua helada" || e.sistema === "Expansión directa") {
    const t = (e.tipo ?? "").toUpperCase();
    const sub = t === "SPLIT" ? "Split" : t === "VRV/VRF" ? "VRV/VRF" : t === "AGUA HELADA" || e.sistema === "Agua helada" ? "Fan coil de agua helada" : "Sin dato";
    return `Aire acondicionado/${sub}`;
  }
  if (n.includes("JETFAN")) return "Ventilación/Jetfan";
  if (n.includes("PRESURIZADOR") || e.sistema === "Presurización") return "Presurizador";
  if (n.includes("CORTINA")) return "Cortina de aire";
  if (n.includes("MONOXIDO") || e.sistema === "Monóxido y jetfan") return "Extracción/Extractor de monóxido";
  if (n.includes("INYECTOR")) return "Ventilación/Inyector";
  if (n.includes("EXTRACTOR")) return "Extracción/Extractor";
  return "Ventilación/Ventilador centrífugo";
}
const ORDEN_TIPOS = ["Aire acondicionado", "Ventilación", "Extracción", "Presurizador", "Cortina de aire", "Damper"];
const enTipo = (e: Equipo, v: string) => !v || tipoEquipo(e) === v || tipoEquipo(e).startsWith(v + "/");
const tipoTexto = (e: Equipo) => tipoEquipo(e).replace("/", " · ");
/** Categoría del equipo para el Excel descargado: «Aire acondicionado», «Ventilación», «Tableros eléctricos»… */
const categoria = (e: Equipo) => tipoEquipo(e).split("/")[0];
/**
 * «Detalle del tipo» del Excel descargado: lo que precisa la categoría, sin repetir lo ya dicho. En aire
 * acondicionado, ventilación y extracción empieza con el sistema («Agua helada · FAN COIL», «Expansión directa ·
 * SPLIT · UE SPLIT PARED»); en los demás la categoría ya es el sistema («Tablero de control · Adosado»). Al volver
 * a cargarlo se separa en sistema · tipo · subtipo (ver CATEGORIAS_HVAC en CargaExcel).
 */
function detalleTipo(e: Equipo): string {
  const hvac = CATEGORIAS_HVAC.includes(categoria(e));
  const partes = tipoUnificado(e).split(" · ");
  return (hvac ? partes : partes.slice(1)).join(" · ");
}
function tipoUnificado(e: Equipo): string {
  const raiz = (v: string) => sinTildes(v).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean).map((w) => w.replace(/(ES|S)$/, "")).join("");
  const partes = [e.sistema || "Sin dato"];
  for (const v of [e.tipo, e.subtipo]) {
    const t = (v ?? "").trim();
    if (!t) continue;
    const r = raiz(t);
    // Se omite solo si ya está dicho («AGUA HELADA» en «Agua helada»); «UE SPLIT PARED» sí suma a «SPLIT».
    if (partes.some((p) => raiz(p).includes(r))) continue;
    partes.push(t);
  }
  return partes.join(" · ");
}

const vidaDe = (e: Equipo) =>
  e.meses_excedidos == null ? "Sin dato" : e.meses_excedidos > 0 ? "Vida útil superada" : "Dentro de su vida útil";
const reemplazo = (e: Equipo) => /reemplazo/i.test(e.alerta);

/** Datos que faltan, para completarlos en la próxima visita de mantenimiento. */
const FALTANTES: { clave: string; texto: string; falta: (e: Equipo) => boolean }[] = [
  { clave: "informe", texto: "Sin informe de mantenimiento", falta: (e) => !e.estado },
  { clave: "anio", texto: "Sin año de fabricación o ingreso", falta: (e) => !e.anio },
  { clave: "serie", texto: "Sin N° de serie (o ilegible)", falta: (e) => serieMala(e.serie) },
  { clave: "marca", texto: "Sin marca o modelo", falta: (e) => !e.marca || !e.modelo },
  { clave: "codigo", texto: "Sin código de equipo", falta: (e) => !e.codigo },
  { clave: "pabellon", texto: "Sin pabellón o piso", falta: (e) => !e.pabellon || !e.piso },
];

/* ───────── Mantenimiento preventivo ───────── */
/** Frecuencia sugerida (meses) por categoría; se cambia en la página y queda para todos. */
const FRECUENCIA_SUGERIDA: Record<string, number> = {
  "Aire acondicionado": 3, Ventilación: 6, Extracción: 6, Presurizador: 6, "Cortina de aire": 6, Damper: 12,
  // Otros sistemas (cargados por Excel): valores habituales; se ajustan en la tabla «Mantenimiento preventivo».
  "Tableros eléctricos": 12, "Tablero eléctrico": 12, Bombas: 6, "Bombas de agua": 6, UPS: 6, "Grupo electrógeno": 3,
  Ascensores: 1, Extintores: 12, "Detección de incendio": 6, "Pozo a tierra": 12, "Pozos a tierra": 12,
};
const hoyISO = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" });
function sumarMesesISO(f: string, m: number) {
  const [y, mo, d] = f.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + m, Math.min(d, 28)));
  return t.toISOString().slice(0, 10);
}
function mantDe(e: Equipo, extra: Extra) {
  const cat = tipoEquipo(e).split("/")[0];
  const frec = extra.config.frecuencias?.[cat] ?? FRECUENCIA_SUGERIDA[cat] ?? 6;
  const ultimo = [extra.mantenimiento[e.codigo], e.ultimo_mant, e.informe ? FECHA_INFORME_EXCEL : undefined]
    .filter((x): x is string => !!x).sort().pop() ?? null;
  const proximo = ultimo ? sumarMesesISO(ultimo, frec) : null;
  const hoy = hoyISO();
  const estado = !proximo ? "Sin registro" : proximo < hoy ? "Vencido" : proximo <= sumarMesesISO(hoy, 1) ? "Próximo" : "Al día";
  return { frec, ultimo, proximo, estado, cat };
}

/**
 * Puntaje de prioridad de reemplazo: fallas registradas (15 c/u, máx. 45) + inoperativo (100) + recomienda reemplazo (60) + con observación (10)
 * + meses que pasó su vida útil (0,3 por mes, máx. 60). Cuanto más alto, antes conviene reemplazarlo.
 */
function prioridad(e: Equipo, fallas = 0): number {
  let p = Math.min(45, fallas * 15); // fallas registradas en la bitácora (pasó a inoperativo o con observación)
  if (e.estado === "INOPERATIVO") p += 100;
  if (reemplazo(e)) p += 60;
  if (e.estado === "OPERATIVO CON OBSERVACION") p += 10;
  if ((e.meses_excedidos ?? 0) > 0) p += Math.min(60, (e.meses_excedidos ?? 0) * 0.3);
  return Math.round(p);
}
const razones = (e: Equipo, fallas = 0) =>
  [
    fallas > 0 && `${fallas} falla(s) registrada(s)`,
    e.estado === "INOPERATIVO" && "inoperativo",
    reemplazo(e) && "el informe recomienda reemplazo",
    e.estado === "OPERATIVO CON OBSERVACION" && "con observación",
    (e.meses_excedidos ?? 0) > 0 && `${e.meses_excedidos} meses pasado de su vida útil`,
  ]
    .filter(Boolean)
    .join(" · ");

/* ───────── Filtros ───────── */

type Filtros = {
  q: string;
  equipo: string;
  reemplazo: boolean;
  estado: string;
  vida: string;
  pabellon: string;
  piso: string;
  falta: string;
  /** Control: "no_verificado", "mant:Vencido", "mant:Sin registro", "mant:Próximo", "con_tickets", "fallas". */
  control: string;
};
const VACIO: Filtros = { q: "", equipo: "", reemplazo: false, estado: "", vida: "", pabellon: "", piso: "", falta: "", control: "" };
const TEXTO_CONTROL: Record<string, string> = {
  no_verificado: "No verificados este año",
  "mant:Vencido": "Mantenimiento vencido",
  "mant:Próximo": "Mantenimiento en los próximos 30 días",
  "mant:Sin registro": "Sin mantenimiento registrado",
  con_tickets: "Con correctivos enlazados",
  fallas: "Con fallas registradas",
  repetidas: "Fallas repetidas (3+ correctivos en 6 meses)",
};
/** Equipos con 3 o más correctivos en los últimos 6 meses: conviene evaluar reemplazarlos. */
const FALLAS_REPETIDAS = 3;
const esRepetido = (e: Equipo, extra: Extra) => (extra.tickets[e.codigo]?.n6 ?? 0) >= FALLAS_REPETIDAS;
const CLAVE = "inventario-filtros";
const CLAVE_VISTA = "inventario-pestana";
const ORDEN_PISO_N = (p?: string) => {
  const n = Number(/(\d+)/.exec(p ?? "")?.[1] ?? 0);
  return !p ? 999 : p === "Azotea" ? 100 : p.startsWith("Sótano") ? -n : n;
};
const ORD_ESTADO: Record<string, number> = { INOPERATIVO: 0, "OPERATIVO CON OBSERVACION": 1, "": 2, OPERATIVO: 3 };
/** Órdenes de la lista de equipos. */
const ORDENES: Record<string, { texto: string; cmp: (a: Equipo, b: Equipo, x: Extra) => number }> = {
  ubicacion: { texto: "Ubicación (pabellón y piso)", cmp: (a, b) =>
    (a.pabellon ? 0 : 1) - (b.pabellon ? 0 : 1) || (a.pabellon ?? "").localeCompare(b.pabellon ?? "") || ORDEN_PISO_N(a.piso) - ORDEN_PISO_N(b.piso) || a.ubicacion.localeCompare(b.ubicacion) },
  prioridad: { texto: "Prioridad de reemplazo", cmp: (a, b, x) => prioridad(b, x.fallas[b.codigo] ?? 0) - prioridad(a, x.fallas[a.codigo] ?? 0) },
  estado: { texto: "Estado (inoperativos primero)", cmp: (a, b) => (ORD_ESTADO[a.estado] ?? 2) - (ORD_ESTADO[b.estado] ?? 2) },
  antiguedad: { texto: "Más antiguos primero", cmp: (a, b) => (a.anio ?? 9999) - (b.anio ?? 9999) },
  mantenimiento: { texto: "Mantenimiento más atrasado", cmp: (a, b, x) => (mantDe(a, x).proximo ?? "0").localeCompare(mantDe(b, x).proximo ?? "0") },
  tipo: { texto: "Tipo de equipo", cmp: (a, b) => tipoEquipo(a).localeCompare(tipoEquipo(b)) },
};
type Vista = "resumen" | "equipos" | "mantenimiento" | "reemplazo" | "aforo" | "datos";
const VISTAS: { id: Vista; texto: string }[] = [
  { id: "resumen", texto: "Resumen" },
  { id: "equipos", texto: "Equipos" },
  { id: "mantenimiento", texto: "Mantenimiento" },
  { id: "reemplazo", texto: "Reemplazo y costos" },
  { id: "aforo", texto: "Aforo" },
  { id: "datos", texto: "Datos" },
];
type Salvo = keyof Filtros;

type Control = (e: Equipo, clave: string) => boolean;
function cumple(e: Equipo, f: Filtros, q: string, salvo?: Salvo, ctl?: Control) {
  if (salvo !== "control" && f.control && ctl && !ctl(e, f.control)) return false;
  if (salvo !== "equipo" && !enTipo(e, f.equipo)) return false;
  if (salvo !== "estado" && f.estado && estadoDe(e) !== f.estado) return false;
  if (salvo !== "vida" && f.vida && vidaDe(e) !== f.vida) return false;
  if (salvo !== "reemplazo" && f.reemplazo && !reemplazo(e)) return false;
  if (salvo !== "pabellon" && f.pabellon && (e.pabellon || "Sin dato") !== f.pabellon) return false;
  if (salvo !== "piso" && f.piso && (e.piso || "Sin dato") !== f.piso) return false;
  if (salvo !== "falta" && f.falta && !FALTANTES.find((x) => x.clave === f.falta)?.falta(e)) return false;
  if (q) {
    const t = sinTildes(
      `${tipoTexto(e)} ${e.codigo} ${e.nombre} ${e.ubicacion} ${e.pabellon ?? ""} ${e.piso ?? ""} ${e.marca ?? ""} ${e.modelo ?? ""} ${e.serie ?? ""} ${e.sistema} ${e.observaciones ?? ""}`
    );
    if (!q.split(" ").every((p) => t.includes(p))) return false;
  }
  return true;
}

/* ───────── Correctivos del mismo ambiente (cruce aproximado por ubicación) ───────── */

/** Códigos de ambiente en un texto: "A617", "A-617", "aula B406", "laboratorio 406 B". */
function codigosAmbiente(texto: string): Set<string> {
  const t = sinTildes(texto).toUpperCase();
  const r = new Set<string>();
  for (const m of t.matchAll(/(?<![A-Z0-9])([AB])\s*-?\s*(\d{3})(?!\d)/g)) r.add(m[1] + m[2]);
  for (const m of t.matchAll(/(?<!\d)(\d{3})\s*-?\s*([AB])(?![A-Z0-9])/g)) r.add(m[2] + m[1]);
  return r;
}
function claveAmbiente(e: Equipo): { codigos: Set<string>; frase: string; pab: string } {
  const pab = /Pabellón ([AB])/.exec(e.pabellon ?? "")?.[1] ?? "";
  const codigos = codigosAmbiente(e.ubicacion);
  if (pab) {
    const m = /(?:AULA|LAB(?:ORATORIO)?|SALON|OFICINA)\.?\s*(\d{3})(?!\d)/i.exec(sinTildes(e.ubicacion));
    if (m) codigos.add(pab + m[1]);
  }
  const frase = compacto(e.ubicacion);
  return { codigos, frase: codigos.size === 0 && frase.length >= 10 ? frase : "", pab };
}
function correctivosDe(e: Equipo, tickets: { t: Ticket; codigos: Set<string>; texto: string; pab: string }[]) {
  const k = claveAmbiente(e);
  if (k.codigos.size === 0 && !k.frase) return [];
  return tickets
    .filter((x) => {
      if (k.codigos.size) return [...k.codigos].some((c) => x.codigos.has(c));
      // Por nombre del ambiente: además, el ticket no debe ser de otro pabellón.
      return x.texto.includes(k.frase) && (!k.pab || !x.pab || x.pab.includes(k.pab));
    })
    .map((x) => x.t);
}

/* ───────── Página ───────── */

export default function InventarioPage() {
  const me = useMe();
  const esAdmin = me?.rol === "admin";
  const [datos, setDatos] = useState<Datos | null>(null);
  // "vacio": campus sin inventario todavía (el archivo consolidado es solo del campus principal).
  const [fuente, setFuente] = useState<"app" | "archivo" | "vacio">("archivo");
  const [error, setError] = useState("");
  const [f, setF] = useState<Filtros>(VACIO);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [vista, setVista] = useState<Vista>("resumen");
  const [orden, setOrden] = useState<keyof typeof ORDENES>("ubicacion");
  const [mostrar, setMostrar] = useState(50);
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [cargandoTickets, setCargandoTickets] = useState(false);
  const [extra, setExtra] = useState<Extra>(EXTRA_VACIO);
  const qDiferida = useDeferredValue(f.q);

  useEffect(() => {
    // Primero el inventario guardado desde la app; si nunca se guardó, el archivo consolidado.
    fetch("/api/inventario", { cache: "no-cache" })
      .then(async (r) => {
        if (r.ok) {
          setFuente("app");
          return r.json();
        }
        if (r.status !== 404) throw new Error(String(r.status));
        if (me?.campus && me.campus !== CAMPUS_PRINCIPAL) {
          setFuente("vacio");
          return { ...DATOS_VACIOS, generado: new Date().toISOString(), corte: new Date().toISOString().slice(0, 10) };
        }
        const a = await fetch("/inventario-equipos.json");
        if (!a.ok) throw new Error(String(a.status));
        setFuente("archivo");
        return a.json();
      })
      // El archivo base trae también el cuadro de aforos del campus principal: no es parte del inventario.
      .then((d: Datos & { aforo?: unknown }) => {
        const inventario = { ...d };
        delete inventario.aforo;
        setDatos(inventario);
      })
      .catch(() => setError("No se pudo cargar el inventario. Revisa tu conexión y recarga la página."));
    try {
      // Un QR abre /inventario?equipo=CÓDIGO: se busca ese equipo y se abre su ficha.
      const desdeQr = new URLSearchParams(window.location.search).get("equipo");
      if (desdeQr) {
        setF({ ...VACIO, q: desdeQr }); // eslint-disable-line react-hooks/set-state-in-effect
        setAbierto(desdeQr);
        setVista("equipos");
        return;
      }
      const v = sessionStorage.getItem(CLAVE_VISTA);
      if (v && VISTAS.some((x) => x.id === v)) setVista(v as Vista);
      const g = JSON.parse(sessionStorage.getItem(CLAVE) || "null");
      if (g && typeof g === "object") {
        const s = (v: unknown) => (typeof v === "string" ? v : "");
        setF({ q: s(g.q), equipo: s(g.equipo), reemplazo: g.reemplazo === true, estado: s(g.estado), vida: s(g.vida),
          pabellon: s(g.pabellon), piso: s(g.piso), falta: s(g.falta), control: s(g.control) });
      }
    } catch {
      /* sin almacenamiento */
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(CLAVE, JSON.stringify(f));
    } catch {
      /* sin almacenamiento */
    }
    setMostrar(50); // eslint-disable-line react-hooks/set-state-in-effect
  }, [f]);

  // Datos de control (correctivos enlazados, verificaciones, mantenimientos, fallas, configuración y
  // evolución). Si el inventario aún es el del archivo, la primera visita de un administrador lo guarda en
  // la app: desde ahí hay bitácora, evolución mensual y edición.
  async function cargarExtra() {
    try {
      const r = await fetch("/api/inventario?extra=1");
      if (r.ok) setExtra({ ...EXTRA_VACIO, ...(await r.json()) });
    } catch {
      /* sin conexión: se ve el inventario sin los datos de control */
    }
  }
  useEffect(() => {
    if (!datos) return;
    if (fuente === "app" || fuente === "vacio") {
      void cargarExtra();
      return;
    }
    if (!esAdmin) return;
    void fetch("/api/inventario", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...datos, motivo: "Consolidación inicial de los 3 Excel" }),
    }).then((r) => {
      if (r.ok) setFuente("app"); // dispara la carga de los datos de control
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datos !== null, fuente, esAdmin]);
  async function guardarConfig(clave: "precios" | "presupuesto" | "frecuencias", valor: Record<string, number>) {
    setExtra((x) => ({ ...x, config: { ...x.config, [clave]: valor } }));
    const r = await fetch("/api/inventario?accion=config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clave, valor }),
    });
    if (!r.ok) setError((await r.json().catch(() => ({}))).error || "No se pudo guardar la configuración");
  }
  const anioActual = hoyISO().slice(0, 4);
  const ctl: Control = (e, c) => {
    if (c === "no_verificado") return !(extra.verificado[e.codigo] ?? "").startsWith(anioActual);
    if (c === "con_tickets") return !!extra.tickets[e.codigo];
    if (c === "fallas") return (extra.fallas[e.codigo] ?? 0) > 0;
    if (c === "repetidas") return esRepetido(e, extra);
    if (c.startsWith("mant:")) return mantDe(e, extra).estado === c.slice(5);
    return true;
  };

  const q = sinTildes(qDiferida.trim()).replace(/\s+/g, " ");
  const equipos: Equipo[] = useMemo(() => datos?.equipos ?? [], [datos]);
  // Búsqueda por ambiente: si lo escrito es un aula, oficina u otro lugar, se muestra su ficha.
  // Lista de ambientes de la que se eligió uno: para volver a ella desde la ficha.
  const [previaAmb, setPreviaAmb] = useState<{ q: string; pabellon: string; piso: string; elegido: string; clave: string; n: number } | null>(null);
  const ambientes = useMemo(() => {
    const lista = ambientesDe(equipos, qDiferida, f.pabellon);
    // Se eligió un ambiente de la lista: se muestra ese, aunque otros lugares también contengan el texto
    // («AULA 201» y «PASADIZO … AULA 201 / AULA 202»).
    if (previaAmb && qDiferida === previaAmb.elegido) {
      const elegido = lista.find((a) => a.clave === previaAmb.clave);
      if (elegido) return [elegido];
    }
    return lista;
  }, [equipos, qDiferida, f.pabellon, previaAmb]);
  const visibles: Equipo[] = useMemo(() => equipos.filter((e) => cumple(e, f, q, undefined, ctl)), [equipos, f, q, extra]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opciones del selector "Tipo de equipo", con cuántos hay (con los demás filtros aplicados).
  const opcionesTipo = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of equipos) {
      if (!cumple(e, f, q, "equipo", ctl)) continue;
      const t = tipoEquipo(e);
      const [cat] = t.split("/");
      m.set(cat, (m.get(cat) ?? 0) + 1);
      if (t !== cat) m.set(t, (m.get(t) ?? 0) + 1);
    }
    const ord = (c: string) => ORDEN_TIPOS.indexOf(c) + 1 || 99;
    const cats = [...new Set(equipos.map((e) => tipoEquipo(e).split("/")[0]))].sort((a, b) => ord(a) - ord(b));
    const out: { valor: string; texto: string; n: number; sub: boolean }[] = [];
    for (const c of cats) {
      const subs = [...new Set(equipos.map(tipoEquipo).filter((t) => t.startsWith(c + "/")))].sort(
        (a, b) => (m.get(b) ?? 0) - (m.get(a) ?? 0) || a.localeCompare(b)
      );
      out.push({ valor: c, texto: subs.length ? `${c} (todos)` : c, n: m.get(c) ?? 0, sub: false });
      for (const t of subs) out.push({ valor: t, texto: t.slice(c.length + 1), n: m.get(t) ?? 0, sub: true });
    }
    return out;
  }, [equipos, f, q, extra]); // eslint-disable-line react-hooks/exhaustive-deps
  const totalSinTipo = useMemo(() => equipos.filter((e) => cumple(e, f, q, "equipo", ctl)).length, [equipos, f, q, extra]); // eslint-disable-line react-hooks/exhaustive-deps

  const kpi = useMemo(() => {
    const k = { total: visibles.length, op: 0, obs: 0, inop: 0, sin: 0, reemp: 0, vida: 0, verif: 0, vencido: 0 };
    for (const e of visibles) {
      const s = estadoDe(e);
      if (s === "Operativo") k.op++;
      else if (s === "Con observación") k.obs++;
      else if (s === "Inoperativo") k.inop++;
      else k.sin++;
      if (reemplazo(e)) k.reemp++;
      if ((e.meses_excedidos ?? 0) > 0) k.vida++;
      if ((extra.verificado[e.codigo] ?? "").startsWith(anioActual)) k.verif++;
      if (mantDe(e, extra).estado === "Vencido") k.vencido++;
    }
    return k;
  }, [visibles, extra, anioActual]);

  // Correctivos: se cargan solo si se piden (cada página de la lista es una consulta al servidor).
  const ticketsIdx = useMemo(
    () =>
      (tickets ?? []).map((t) => ({
        t,
        codigos: codigosAmbiente(t.descripcion ?? ""),
        texto: compacto(`${t.descripcion ?? ""}`),
        pab: (t.lugar ?? "").toUpperCase().replace(/PABELLON\s*/g, ""),
      })),
    [tickets]
  );
  async function cargarCorrectivos() {
    if (tickets || cargandoTickets) return;
    setCargandoTickets(true);
    try {
      const todos: Ticket[] = [];
      for (let p = 1; p <= 20; p++) {
        const r = await fetch(`/api/correctivos?pageSize=200&page=${p}`);
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        todos.push(...(d.data as Ticket[]));
        if (p >= (d.pagination?.totalPages ?? 1)) break;
      }
      setTickets(todos);
    } catch {
      setError("No se pudieron cargar los correctivos para cruzarlos con el inventario.");
    } finally {
      setCargandoTickets(false);
    }
  }

  const set = (cambio: Partial<Filtros>) => setF((x) => ({ ...x, ...cambio }));
  const irA = (v: Vista) => {
    setVista(v);
    try {
      sessionStorage.setItem(CLAVE_VISTA, v);
    } catch {
      /* sin almacenamiento */
    }
  };
  /** Abre la ficha de un equipo en la pestaña Equipos. */
  const abrir = (codigo: string) => {
    set({ q: codigo });
    setAbierto(codigo);
    irA("equipos");
    document.getElementById("pestanas")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const hayFiltros = Object.entries(f).some(([, v]) => !!v);
  const chips: { texto: string; quitar: Partial<Filtros> }[] = [
    f.equipo && { texto: f.equipo.replace("/", " · "), quitar: { equipo: "" } },
    f.q && { texto: `“${f.q}”`, quitar: { q: "" } },
    f.estado && { texto: f.estado, quitar: { estado: "" } },
    f.vida && { texto: f.vida, quitar: { vida: "" } },
    f.reemplazo && { texto: "Recomienda reemplazo", quitar: { reemplazo: false } },
    (f.pabellon || f.piso) && { texto: [f.pabellon, f.piso].filter(Boolean).join(" · "), quitar: { pabellon: "", piso: "" } },
    f.falta && { texto: FALTANTES.find((x) => x.clave === f.falta)?.texto ?? f.falta, quitar: { falta: "" } },
    f.control && { texto: TEXTO_CONTROL[f.control] ?? f.control, quitar: { control: "" } },
  ].filter(Boolean) as { texto: string; quitar: Partial<Filtros> }[];
  // El mapa usa todos los filtros menos pabellón y piso (si no, al tocar una casilla quedaría solo ella).
  const baseMapa: Equipo[] = useMemo(
    () => (f.pabellon || f.piso ? equipos.filter((e) => cumple(e, { ...f, pabellon: "", piso: "" }, q, undefined, ctl)) : visibles),
    [equipos, f, q, extra, visibles] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ordenados: Equipo[] = useMemo(() => [...visibles].sort((a, b) => ORDENES[orden].cmp(a, b, extra)), [visibles, orden, extra]);
  const nPrioridad = visibles.filter((e) => e.estado === "INOPERATIVO" || reemplazo(e) || (extra.fallas[e.codigo] ?? 0) >= 2).length;

  function exportar() {
    const cols = [
      ["Código", 11], ["Tipo de equipo", 20], ["Detalle del tipo", 34], ["Equipo", 26], ["Pabellón", 11],
      ["Piso", 9], ["Ubicación", 32], ["Marca", 15], ["Modelo", 20], ["N° Serie", 22], ["Capacidad", 14], ["Año", 7],
      ["Vida útil (meses)", 10], ["Meses de uso", 10], ["Meses excedidos", 10], ["Estado", 16], ["Alerta", 26],
      ["Informe de mantenimiento", 26], ["Observaciones", 60], ["Prioridad de reemplazo", 10], ["Precio S/ (contable)", 12],
      ["Fecha de ingreso", 12], ["Último mantenimiento", 12], ["Próximo mantenimiento", 12], ["Mantenimiento", 12],
      ["Verificado en campo", 12], ["Correctivos enlazados", 10], ["Gastado en correctivos S/", 12], ["Fuentes", 30],
      // Ocultas: sistema, tipo y subtipo tal cual, para que al volver a cargar el Excel no cambie nada.
      ["Sistema", 18], ["Tipo", 16], ["Subtipo", 14],
    ] as const;
    const ocultas = new Set(["Sistema", "Tipo", "Subtipo"]);
    descargarExcelInventario(
      cols.map(([titulo, ancho]) => ({ titulo, ancho, oculta: ocultas.has(titulo) })),
      visibles.map((e) => [
        e.codigo || null, categoria(e), detalleTipo(e) || null, e.nombre || null, e.pabellon || null,
        e.piso || null, e.ubicacion || null, e.marca || null, e.modelo || null, e.serie || null, e.capacidad || null,
        e.anio ?? null, e.vida_util ?? null, e.meses_uso ?? null, e.meses_excedidos ?? null, estadoDe(e), e.alerta || null,
        e.informe || null, (e.observaciones || "").replace(/\s*\n\s*/g, " · ") || null, prioridad(e, extra.fallas[e.codigo] ?? 0) || null,
        e.precio ?? null, e.fecha_ingreso ?? null, mantDe(e, extra).ultimo, mantDe(e, extra).proximo, mantDe(e, extra).estado,
        extra.verificado[e.codigo]?.slice(0, 10) ?? null, extra.tickets[e.codigo]?.n ?? null, extra.tickets[e.codigo]?.monto ?? null,
        e.fuentes.join(", "), e.sistema, e.tipo || null, e.subtipo || null,
      ]),
      {
        titulo: `INVENTARIO DE EQUIPOS – ${nombreCampus(me?.campus ?? CAMPUS_PRINCIPAL).toUpperCase()}`,
        detalle: `${visibles.length} equipo(s)${hayFiltros ? " (con filtros)" : ""} · datos al ${fecha(datos?.corte)}`,
      },
      "inventario-equipos",
      "Inventario",
      1 // una hoja por tipo de equipo (Aire acondicionado, Ventilación, Tableros eléctricos…)
    );
  }

  /** Etiquetas con QR de los equipos visibles (con código), en una ventana lista para imprimir. */
  function imprimirEtiquetas() {
    const conCodigo = visibles.filter((e) => e.codigo);
    const w = window.open("", "_blank");
    if (!w) return;
    const base = `${window.location.origin}/inventario?equipo=`;
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
    const etiquetas = conCodigo
      .map(
        (e) => `<div class="et">${qrSvg(base + encodeURIComponent(e.codigo), 110)}<div class="tx"><b>${esc(e.codigo)}</b>
<span>${esc(e.nombre || tipoTexto(e))}</span><span>${esc([e.pabellon, e.piso].filter(Boolean).join(" · "))}</span>
<span>${esc(e.ubicacion)}</span><span class="m">${esc([e.marca, e.modelo].filter(Boolean).join(" "))}</span></div></div>`
      )
      .join("");
    w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas QR · Inventario</title>
<style>body{font-family:Arial,sans-serif;margin:12px}h1{font-size:14px;margin:0 0 8px}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.et{display:flex;gap:6px;align-items:center;border:1px dashed #999;padding:6px;break-inside:avoid}.et svg{flex:none}.tx{display:flex;flex-direction:column;font-size:10px;line-height:1.25;min-width:0}
.tx b{font-size:13px}.tx span{overflow:hidden;text-overflow:ellipsis}.m{color:#555}@media print{h1,button{display:none}body{margin:6mm}}
button{margin:0 0 10px;padding:6px 12px}</style></head><body><h1>${conCodigo.length} etiqueta(s) · al escanear se abre la ficha del equipo</h1>
<button onclick="print()">Imprimir</button><div class="g">${etiquetas}</div></body></html>`);
    w.document.close();
  }

  /**
   * Etiquetas QR de reporte por equipo: al escanearlas (sin usuario) se abre el formulario público con el
   * lugar ya escrito («Equipo CÓDIGO · nombre · ubicación»). El reporte llega a Gestión → Reportes del campus,
   * firmado como QR oficial; desde ahí se gestiona la cotización y el ticket.
   */
  async function imprimirEtiquetasReporte() {
    const conCodigo = visibles.filter((e) => e.codigo).slice(0, 500);
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write("<p style='font-family:Arial'>Preparando etiquetas…</p>");
    const lugarDe = (e: Equipo) =>
      [`Equipo ${e.codigo}`, e.nombre || tipoTexto(e), e.ubicacion || [e.pabellon, e.piso].filter(Boolean).join(" ")]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 120);
    try {
      const r = await fetch("/api/gestion/reportes?accion=qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lugares: conCodigo.map(lugarDe) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "No se pudieron firmar los QR");
      const firmas = new Map((d.data as { lugar: string; s: string; c: string }[]).map((f) => [f.lugar, f]));
      const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
      const base = `${window.location.origin}/reportar`;
      const et = conCodigo
        .map((e) => {
          const f = firmas.get(lugarDe(e));
          if (!f) return "";
          const url = `${base}?l=${encodeURIComponent(f.lugar)}&s=${f.s}${f.c && f.c !== "principal" ? `&c=${f.c}` : ""}`;
          return `<div class="et">${qrSvg(url, 120)}<div class="tx"><span class="t">¿Falla este equipo?</span><b>${esc(e.codigo)}</b>
<span>${esc(e.nombre || tipoTexto(e))}</span><span class="m">Escanéalo con la cámara y repórtalo. No necesitas usuario.</span></div></div>`;
        })
        .join("");
      w.document.open();
      w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>QR para reportar fallas · Inventario</title>
<style>body{font-family:Arial,sans-serif;margin:12px}h1{font-size:14px;margin:0 0 8px}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.et{display:flex;gap:8px;align-items:center;border:1px dashed #999;padding:6px;break-inside:avoid}.et svg{flex:none}.tx{display:flex;flex-direction:column;font-size:10px;line-height:1.3;min-width:0}
.tx b{font-size:14px}.t{color:#d0112d;font-weight:bold;font-size:11px}.m{color:#555}@media print{h1,button{display:none}body{margin:6mm}}
button{margin:0 0 10px;padding:6px 12px}</style></head><body><h1>${conCodigo.length} etiqueta(s) · al escanear se abre el formulario para reportar una falla de ese equipo</h1>
<button onclick="print()">Imprimir</button><div class="g">${et}</div></body></html>`);
      w.document.close();
    } catch (err) {
      w.document.body.innerHTML = `<p style="font-family:Arial;color:#d0112d">${err instanceof Error ? err.message : "No se pudieron preparar las etiquetas"}</p>`;
    }
  }

  return (
    <div className="min-h-screen bg-page">
      <TopNav />
      <main className={CONTENEDOR}>
        <EncabezadoPagina
          titulo="Inventario de equipos"
          descripcion={
            <>
              Equipos del campus, su estado, mantenimiento y reemplazo
              {datos?.corte ? ` · datos al ${fecha(datos.corte)}` : ""}
              {fuente === "app" && datos?.motivo ? ` · ${datos.motivo}` : ""}
            </>
          }
          acciones={
            datos ? (
              <>
                <button type="button" onClick={exportar} disabled={visibles.length === 0} className={BOTON}>
                  Descargar Excel ({visibles.length})
                </button>
                <button type="button" onClick={imprimirEtiquetas} disabled={!visibles.some((e) => e.codigo)} className={BOTON}>
                  Etiquetas QR ({visibles.filter((e) => e.codigo).length})
                </button>
                {esAdmin && (
                  <button
                    type="button"
                    onClick={() => void imprimirEtiquetasReporte()}
                    disabled={!visibles.some((e) => e.codigo)}
                    className={BOTON}
                    title="QR que cualquier persona escanea para reportar una falla de ese equipo (sin usuario). El reporte llega a Gestión → Reportes."
                  >
                    QR para reportar fallas
                  </button>
                )}
                {esAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      // Lleva a «Datos» (donde está la carga) y abre de una vez el selector de archivo.
                      irA("datos");
                      setTimeout(() => {
                        document.getElementById("cargar-inventario")?.scrollIntoView({ behavior: "smooth", block: "start" });
                        document.getElementById("archivo-carpeta")?.click();
                      }, 80);
                    }}
                    title="Elegir una carpeta: se revisan todas sus subcarpetas y archivos, y se agregan los equipos que no estén en el inventario"
                    className="inline-flex items-center gap-1.5 rounded-md bg-ink px-3.5 py-2 text-sm font-semibold text-white hover:bg-slate-hover"
                  >
                    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
                    </svg>
                    Cargar inventario
                  </button>
                )}
              </>
            ) : undefined
          }
        />

        {error && <p className="mb-4 text-sm text-danger bg-white border border-line p-3">{error}</p>}
        {!datos && !error && <div className="h-40 bg-white border border-line animate-pulse" aria-busy="true" />}

        {datos && (
          <>
            {/* Indicadores: siguen a los filtros; un toque filtra. */}
            <div className="grid gap-3 grid-cols-2 lg:grid-cols-6">
              <button type="button" onClick={() => setF(VACIO)}
                className={`${TARJETA} col-span-2 lg:col-span-1 text-left px-4 py-3 ${!hayFiltros ? "ring-1 ring-ink border-ink" : "hover:bg-page"}`}>
                <span className="block text-[11px] uppercase tracking-wider text-ink-soft">Equipos</span>
                <span className="block font-display font-bold text-4xl tabular-nums leading-tight">{kpi.total.toLocaleString("es-PE")}</span>
                <span className="block text-xs text-ink-soft">{hayFiltros ? `de ${equipos.length} · toca para ver todos` : "únicos en el inventario"}</span>
              </button>
              <EstadoResumen kpi={kpi} activo={f.estado} alElegir={(s2) => set({ estado: f.estado === s2 ? "" : s2 })} />
              <Par titulo="Riesgo" filas={[
                { texto: "Recomienda reemplazo", n: kpi.reemp, total: kpi.total, color: "#7a1f9c", activo: f.reemplazo, alTocar: () => set({ reemplazo: !f.reemplazo }) },
                { texto: "Vida útil superada", n: kpi.vida, total: kpi.total, color: "#9c4a1f", activo: f.vida === "Vida útil superada",
                  alTocar: () => set({ vida: f.vida ? "" : "Vida útil superada" }) },
              ]} />
              <Par titulo="Control" filas={[
                { texto: `Verificados ${anioActual}`, n: kpi.verif, total: kpi.total, color: "#1f6f8a", activo: f.control === "no_verificado",
                  alTocar: () => set({ control: f.control === "no_verificado" ? "" : "no_verificado" }), nota: "toca: los no verificados" },
                { texto: "Mantenimiento vencido", n: kpi.vencido, total: kpi.total, color: "#b4531f", activo: f.control === "mant:Vencido",
                  alTocar: () => set({ control: f.control === "mant:Vencido" ? "" : "mant:Vencido" }) },
              ]} />
            </div>

            {/* Filtros y pestañas: quedan a la vista al bajar */}
            <div id="pestanas" className="sticky top-14 sm:top-16 z-20 -mx-3 sm:-mx-5 px-3 sm:px-5 pt-3 bg-page/95 backdrop-blur-sm scroll-mt-16">
              <div className={`${TARJETA} p-2.5 flex flex-wrap gap-2 items-center`}>
                <select
                  value={f.equipo}
                  onChange={(e) => set({ equipo: e.target.value })}
                  aria-label="Tipo de equipo"
                  className={`border rounded-md px-2 py-2 text-sm bg-white max-w-[15rem] ${f.equipo ? "border-ink font-medium" : "border-line-strong"}`}
                >
                  <option value="">Todos los tipos ({totalSinTipo})</option>
                  {opcionesTipo.map((o) => (
                    <option key={o.valor} value={o.valor} disabled={o.n === 0 && o.valor !== f.equipo}>
                      {o.sub ? "\u00a0\u00a0\u00a0– " : ""}
                      {o.texto} ({o.n})
                    </option>
                  ))}
                </select>
                <Buscador
                  valor={f.q}
                  alCambiar={(q) => set({ q })}
                  equipos={equipos}
                  tipos={opcionesTipo}
                  alAbrir={abrir}
                  alFiltrar={(cambio) => set(cambio)}
                  alElegirAmbiente={(a) => set({ q: a.ubicacion, pabellon: a.pabellon || "", piso: "" })}
                />
                {chips.map((c) => (
                  <button key={c.texto} type="button" onClick={() => set(c.quitar)} title="Quitar este filtro"
                    className="text-xs bg-ink text-white rounded-full pl-3 pr-2 py-1 flex items-center gap-1 max-w-[16rem]">
                    <span className="truncate">{c.texto}</span><span aria-hidden="true" className="opacity-70">✕</span>
                  </button>
                ))}
                {chips.length > 1 && (
                  <button type="button" onClick={() => setF(VACIO)} className="text-xs underline text-ink-soft px-1">Quitar todos</button>
                )}
              </div>
              <nav className="flex gap-1 overflow-x-auto mt-2 border-b border-line" aria-label="Secciones del inventario">
                {VISTAS.map((v) => {
                  const n = v.id === "equipos" ? visibles.length : v.id === "mantenimiento" ? kpi.vencido : v.id === "reemplazo" ? nPrioridad : null;
                  return (
                    <button key={v.id} type="button" onClick={() => irA(v.id)}
                      className={`whitespace-nowrap px-3 sm:px-4 py-2 text-sm border-b-2 -mb-px transition-colors ${
                        vista === v.id ? "border-amber text-ink font-semibold" : "border-transparent text-ink-soft hover:text-ink"}`}>
                      {v.texto}
                      {n !== null && <span className={`ml-1.5 text-xs tabular-nums ${vista === v.id ? "text-amber-hover" : ""}`}>{n}</span>}
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="mt-4 space-y-5">
              {ambientes.length === 1 && vista !== "aforo" && (
                <FichaAmbiente
                  amb={ambientes[0]}
                  volver={
                    previaAmb && f.q === previaAmb.elegido
                      ? {
                          n: previaAmb.n,
                          alVolver: () => {
                            set({ q: previaAmb.q, pabellon: previaAmb.pabellon, piso: previaAmb.piso });
                            setPreviaAmb(null);
                          },
                        }
                      : undefined
                  }
                  extra={extra}
                  alAbrir={abrir}
                  alVerLista={() => {
                    irA("equipos");
                    document.getElementById("pestanas")?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                />
              )}
              {ambientes.length > 1 && vista !== "aforo" && (
                <ElegirAmbiente
                  ambientes={ambientes}
                  alElegir={(a) => {
                    setPreviaAmb({ q: f.q, pabellon: f.pabellon, piso: f.piso, elegido: a.ubicacion, clave: a.clave, n: ambientes.length });
                    set({ q: a.ubicacion, pabellon: a.pabellon || "", piso: "" });
                  }}
                />
              )}
              {visibles.length === 0 && vista !== "datos" && vista !== "aforo" && ambientes.length === 0 && (
                <SinResultados
                  q={f.q}
                  equipos={equipos}
                  hayFiltros={chips.length > (f.q ? 1 : 0)}
                  alBuscar={(q) => set({ q })}
                  alQuitarFiltros={() => setF({ ...VACIO, q: f.q })}
                />
              )}

              {vista === "resumen" && visibles.length > 0 && (
                <>
                  <div className="grid lg:grid-cols-2 gap-5">
                    <EstadoPorTipo visibles={visibles} alElegir={(t) => set({ equipo: t === f.equipo ? "" : t })} />
                    <Antiguedad visibles={visibles} />
                  </div>
                  <Mapa base={baseMapa} f={f} alAbrir={abrir} alElegir={(pabellon, piso) =>
                    set(f.pabellon === pabellon && f.piso === piso ? { pabellon: "", piso: "" } : { pabellon, piso })} />
                  <div className={`grid gap-5 items-start ${extra.evolucion.length ? "lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]" : ""}`}>
                    <CantidadPorTipo visibles={visibles} alElegir={(t) => set({ equipo: t === f.equipo ? "" : t })} />
                    <Evolucion filas={extra.evolucion} />
                  </div>
                </>
              )}

              {vista === "equipos" && visibles.length > 0 && (
                <section className={TARJETA}>
                  <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 border-b border-line">
                    <span className="text-xs text-ink-soft">{visibles.length} equipo(s) · toca uno para ver su ficha</span>
                    <label className="text-xs flex items-center gap-1.5">
                      <span className="text-ink-soft">Ordenar por</span>
                      <select value={orden} onChange={(e) => setOrden(e.target.value as keyof typeof ORDENES)}
                        className="border border-line-strong rounded px-2 py-1 text-xs bg-white">
                        {Object.entries(ORDENES).map(([k, o]) => <option key={k} value={k}>{o.texto}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="hidden sm:grid grid-cols-[7rem_1fr_14rem_9rem] gap-x-4 px-4 py-1.5 text-[11px] uppercase tracking-wider text-ink-soft bg-page border-b border-line">
                    <span>Código</span><span>Equipo · ubicación</span><span>Marca y modelo · año</span><span className="text-right">Estado</span>
                  </div>
                  {visibles.length === 0 ? (
                    <p className="p-6 text-sm text-ink-soft">Ningún equipo cumple estos filtros.</p>
                  ) : (
                    <ul>
                      {ordenados.slice(0, mostrar).map((e, i) => {
                        const id = e.codigo || `s${i}-${e.ubicacion}`;
                        const est = estadoDe(e);
                        const abiertoAqui = abierto === id;
                        return (
                          <li key={id} className="border-b border-line/60 last:border-0">
                                <button
                                  type="button"
                                  onClick={() => setAbierto(abiertoAqui ? null : id)}
                                  className="w-full text-left px-4 py-2.5 hover:bg-page grid gap-x-4 gap-y-0.5 sm:grid-cols-[7rem_1fr_14rem_9rem] items-center"
                                >
                                  <span className="font-mono text-xs text-ink-soft">{e.codigo || "sin código"}</span>
                                  <span className="min-w-0">
                                    <span className="font-medium">{e.nombre || e.tipo || "Equipo"}</span>
                                    <span className="ml-1.5 text-[11px] text-ink-soft border border-line rounded px-1.5 py-px align-middle">{tipoTexto(e)}</span>
                                    <span className="block text-xs text-ink-soft truncate">
                                      {[e.pabellon, e.piso, e.ubicacion].filter(Boolean).join(" · ")}
                                    </span>
                                  </span>
                                  <span className="text-xs text-ink-soft truncate">
                                    {[e.marca, e.modelo].filter(Boolean).join(" ") || "—"}
                                    {e.anio ? ` · ${e.anio}` : ""}
                                  </span>
                                  <span className="flex flex-wrap gap-1 sm:justify-end">
                                    <span className={`text-[11px] px-2 py-0.5 border rounded-full ${COLOR_ESTADO[est] ?? COLOR_ESTADO["Sin informe"]}`}>{est}</span>
                                    {reemplazo(e) && <span className="text-[11px] px-2 py-0.5 border rounded-full bg-purple-50 text-purple-800 border-purple-200">Reemplazo</span>}
                                  </span>
                                </button>
                                {abiertoAqui && (
                                  <Detalle
                                    e={e}
                                    esAdmin={esAdmin}
                                    extra={extra}
                                    alVerificar={(fechaIso) => setExtra((x) => ({ ...x, verificado: { ...x.verificado, [e.codigo]: fechaIso } }))}
                                    tickets={tickets ? correctivosDe(e, ticketsIdx) : null}
                                    cargando={cargandoTickets}
                                    alCargarTickets={() => void cargarCorrectivos()}
                                    alGuardar={async (cambios) => {
                                      if (!datos) return "Sin datos";
                                      // La primera edición guarda en la app el inventario del archivo (luego, solo el equipo).
                                      if (fuente === "archivo") {
                                        const r0 = await fetch("/api/inventario", {
                                          method: "POST",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ ...datos, motivo: "Consolidación de los 3 Excel (19/11/2026)" }),
                                        });
                                        if (!r0.ok) return (await r0.json().catch(() => ({}))).error || "No se pudo guardar";
                                        setFuente("app");
                                      }
                                      const r = await fetch("/api/inventario", {
                                        method: "PATCH",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({ codigo: e.codigo, cambios }),
                                      });
                                      const d = await r.json().catch(() => ({}));
                                      if (!r.ok) return d.error || "No se pudo guardar";
                                      setDatos((x) => x && { ...x, equipos: x.equipos.map((y) => (y.codigo === e.codigo ? { ...y, ...d.equipo } : y)) });
                                      void cargarExtra(); // bitácora, fallas, mantenimiento y evolución al día
                                      return "";
                                    }}
                                  />
                                )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {visibles.length > mostrar && (
                    <button type="button" onClick={() => setMostrar((m) => m + 100)} className="w-full text-sm py-2.5 border-t border-line hover:bg-page">
                      Ver más ({visibles.length - mostrar} restantes)
                    </button>
                  )}
                </section>
              )}

              {vista === "mantenimiento" && visibles.length > 0 && (
                <>
                  <Preventivo visibles={visibles} extra={extra} f={f} editable={esAdmin}
                    alElegir={(c) => set({ control: f.control === c ? "" : c })} alGuardar={(v) => void guardarConfig("frecuencias", v)}
                    alVer={() => irA("equipos")} />
                  <CalendarioPreventivo visibles={visibles} extra={extra} alAbrir={abrir} />
                </>
              )}

              {vista === "reemplazo" && visibles.length > 0 && (
                <>
                  <AvisoRepetidas visibles={visibles} extra={extra} alAbrir={abrir}
                    alVer={() => { set({ control: "repetidas" }); irA("equipos"); }} />
                  <Prioridad visibles={visibles} extra={extra} editable={esAdmin}
                    alGuardarPrecios={(v) => void guardarConfig("precios", v)} alAbrir={abrir} />
                  <PlanPorAnios visibles={visibles} extra={extra} editable={esAdmin}
                    alGuardar={(v) => void guardarConfig("presupuesto", v)} alAbrir={abrir} />
                  <div className="grid lg:grid-cols-2 gap-5 items-start">
                    <GastoPorEquipo visibles={visibles} extra={extra} alAbrir={abrir}
                      alElegir={(c) => set({ control: f.control === c ? "" : c })} f={f} />
                    <CorrectivosPorAmbiente visibles={visibles} ticketsIdx={tickets ? ticketsIdx : null} cargando={cargandoTickets}
                      alCargar={() => void cargarCorrectivos()} alBuscar={(u) => { set({ q: u }); irA("equipos"); }} />
                  </div>
                </>
              )}

              {vista === "aforo" && (
                <SeccionAforo
                  esAdmin={esAdmin}
                  principal={!me?.campus || me.campus === CAMPUS_PRINCIPAL}
                  guardado={extra.config.aforo}
                  alGuardar={(a) => setExtra((x) => ({ ...x, config: { ...x.config, aforo: a } }))}
                />
              )}

              {vista === "datos" && (
                <>
                  <DatosPorCompletar visibles={visibles} f={f} alElegir={(c) => { set({ falta: f.falta === c ? "" : c }); irA("equipos"); }} />
                  {esAdmin && <SubirExcel actual={datos} alGuardar={(d) => { setDatos(d); setFuente("app"); setF(VACIO); void cargarExtra(); }} />}

                  <details className={`${TARJETA} text-xs text-ink-soft px-4 py-3`} open>
                    <summary className="cursor-pointer font-medium text-ink">Origen de los datos y repetidos omitidos</summary>
                    <ul className="list-disc pl-5 mt-2 space-y-1">
                      <li>
                        {fuente === "app"
                          ? "Inventario guardado en la app (se edita equipo por equipo o subiendo un Excel)."
                          : "Consolidación inicial de los tres Excel (aún no se ha editado en la app)."}
                      </li>
                      {datos.leidos && (
                        <li>
                          Se leyeron {Object.entries(datos.leidos).map(([k, v]) => `${v} de ${k}`).join(", ")}: un equipo que está en varios
                          archivos cuenta una sola vez (se unen por su código).
                        </li>
                      )}
                      {datos.contable_total > 0 && (
                        <li>
                          Registro contable de aire acondicionado: {datos.contable_total} activos ({datos.contable_baja} de baja). Usa otros
                          códigos, así que no se suma; {datos.contable_enlazados} se enlazaron por N° de serie o código de barra.
                        </li>
                      )}
                      {datos.repetidos?.length > 0 && (
                        <li>
                          {datos.repetidos.length} repetidos omitidos (misma serie, marca y modelo):{" "}
                          {datos.repetidos.map((r) => `${r.codigo}${r.se_conserva ? ` (se conserva ${r.se_conserva})` : ""}`).join(", ")}.
                        </li>
                      )}
                      {datos.fuentes?.length > 0 && <li>Archivos: {datos.fuentes.join(" · ")}.</li>}
                    </ul>
                  </details>
                </>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

const BOTON =
  "border border-line-strong rounded-md px-4 py-2 text-sm font-medium bg-white hover:bg-concrete-dim disabled:opacity-50";
const TARJETA = "bg-white border border-line rounded-lg";

/* ───────── Aforo ───────── */

const fmtN = (n: number | null | undefined, dec = 0) => (n === null || n === undefined ? "—" : n.toLocaleString("es-PE", { maximumFractionDigits: dec }));

/**
 * Aforo del campus (cuadro de aforos por pabellón y piso): total, por pabellón, por piso y por ambiente. Lo guardado
 * en la app manda; en el campus principal, si aún no se cargó uno, se usa el cuadro de public/inventario-equipos.json.
 * Los administradores cargan uno nuevo desde el Excel del cuadro de aforos.
 */
function SeccionAforo({ esAdmin, principal, guardado, alGuardar }: {
  esAdmin: boolean;
  principal: boolean;
  guardado?: Aforo;
  alGuardar: (a: Aforo) => void;
}) {
  const [base, setBase] = useState<Aforo | null | undefined>(undefined);
  const [previa, setPrevia] = useState<Aforo | null>(null);
  const [msg, setMsg] = useState("");
  const [leyendo, setLeyendo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [pab, setPab] = useState("");
  const [q, setQ] = useState("");
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const confirmar = useConfirmarEnLinea();

  useEffect(() => {
    if (guardado || !principal) return;
    let vivo = true;
    fetch("/inventario-equipos.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { aforo?: Aforo } | null) => vivo && setBase(d?.aforo ?? null))
      .catch(() => vivo && setBase(null));
    return () => {
      vivo = false;
    };
  }, [guardado, principal]);

  const aforo = previa ?? guardado ?? base ?? null;
  const qn = sinTildes(q.trim());
  const pabellones = (aforo?.pabellones ?? []).filter((p) => !pab || p.nombre === pab);
  const maxSub = Math.max(1, ...(aforo?.pabellones ?? []).flatMap((p) => p.niveles.map((n) => n.subtotal ?? 0)));

  async function leer(f: File) {
    setMsg("");
    setLeyendo(true);
    try {
      const a = aforoDeTablas(await tablasDeArchivo(f), f.name);
      if (!a) setMsg("No se encontró un cuadro de aforos: hace falta una hoja con las columnas «Ambiente» y «aforo», y filas «AFORO 1º PISO».");
      else setPrevia(a);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "No se pudo leer el archivo.");
    }
    setLeyendo(false);
  }
  async function guardar() {
    if (!previa) return;
    setGuardando(true);
    const r = await fetch("/api/inventario?accion=config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clave: "aforo", valor: previa }),
    });
    setGuardando(false);
    if (!r.ok) {
      setMsg((await r.json().catch(() => ({}))).error || "No se pudo guardar el cuadro de aforos.");
      return;
    }
    alGuardar({ ...previa, cargado: new Date().toISOString() });
    setPrevia(null);
    setMsg(`✓ Cuadro de aforos guardado: ${fmtN(previa.total)} personas`);
  }
  const alternar = (k: string) => setAbiertos((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });

  const cargar = esAdmin && (
    <label className={`${BOTON} inline-flex items-center gap-2 cursor-pointer`}>
      {leyendo ? "Leyendo…" : aforo ? "Cargar otro cuadro de aforos…" : "Cargar cuadro de aforos (Excel)…"}
      <input
        type="file"
        accept=".xlsx,.xlsm,.xls,.ods,.csv"
        className="sr-only"
        disabled={leyendo}
        onChange={(x) => {
          const fl = x.target.files?.[0];
          if (fl) void leer(fl);
          x.target.value = "";
        }}
      />
    </label>
  );

  if (aforo === null && base === undefined && !guardado && principal) {
    return <p className="text-sm text-ink-soft">Cargando el cuadro de aforos…</p>;
  }
  if (!aforo) {
    return (
      <section className={`${TARJETA} px-4 py-6 text-center`}>
        <p className="font-semibold">Aún no hay un cuadro de aforos para este campus</p>
        <p className="text-sm text-ink-soft mt-1">
          {esAdmin ? "Carga el Excel del cuadro de aforos (una hoja por pabellón, con su aforo por piso y por ambiente)." : "Un administrador puede cargarlo desde esta pestaña."}
        </p>
        <div className="mt-3 flex justify-center">{cargar}</div>
        {msg && <p className="text-sm text-danger mt-2">{msg}</p>}
      </section>
    );
  }

  const fecha = aforo.pabellones.map((p) => p.fecha).filter(Boolean).sort().pop();
  return (
    <section className="space-y-4">
      {previa && (
        <div className="rounded-lg border-2 border-teal bg-teal-soft px-4 py-3 text-sm">
          <p className="font-semibold">Vista previa de «{previa.archivo}»</p>
          <p className="text-ink-soft">
            Aforo total {fmtN(previa.total)} personas · {previa.pabellones.map((p) => `${p.nombre}: ${fmtN(p.total)}`).join(" · ")}.
            {(guardado ?? base) && ` Hoy: ${fmtN((guardado ?? base)!.total)} personas.`} Revisa abajo y guarda.
          </p>
          <div className="flex flex-wrap gap-2 mt-2">
            <button
              type="button"
              disabled={guardando}
              onClick={() => (guardado ? confirmar.pedir("aforo", () => void guardar()) : void guardar())}
              className={`rounded-md px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-50 ${confirmar.armado === "aforo" ? "bg-danger" : "bg-teal"}`}
            >
              {guardando ? "Guardando…" : confirmar.armado === "aforo" ? "¿Seguro? Clic otra vez: reemplaza el cuadro actual" : "Guardar cuadro de aforos"}
            </button>
            <button type="button" onClick={() => setPrevia(null)} className="rounded-md border border-line-strong px-3 py-2 text-sm bg-white">
              Cancelar
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className={`${TARJETA} px-4 py-3 col-span-2 sm:col-span-1 border-l-4 border-l-amber`}>
          <p className="text-[10px] uppercase tracking-wider text-ink-soft">Aforo total del campus</p>
          <p className="text-3xl font-bold tabular-nums">{fmtN(aforo.total)}</p>
          <p className="text-xs text-ink-soft">personas</p>
        </div>
        {aforo.pabellones.map((p) => (
          <button
            key={p.nombre}
            type="button"
            onClick={() => setPab(pab === p.nombre ? "" : p.nombre)}
            aria-pressed={pab === p.nombre}
            className={`${TARJETA} px-4 py-3 text-left hover:border-line-strong ${pab === p.nombre ? "ring-2 ring-amber" : ""}`}
          >
            <p className="text-[10px] uppercase tracking-wider text-ink-soft">{p.nombre}</p>
            <p className="text-2xl font-bold tabular-nums">{fmtN(p.total)}</p>
            <p className="text-xs text-ink-soft">
              {p.niveles.length} nivel(es) · {p.niveles.reduce((s, n) => s + n.ambientes.length, 0)} ambiente(s)
            </p>
          </button>
        ))}
      </div>

      <div className={`${TARJETA} px-4 py-3 flex flex-wrap items-center gap-3`}>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Buscar ambiente (aula, laboratorio, auditorio…)"
          className="flex-1 min-w-[14rem] border border-line-strong rounded-md px-3 py-1.5 text-sm"
          aria-label="Buscar ambiente en el cuadro de aforos"
        />
        {pab && (
          <button type="button" onClick={() => setPab("")} className="text-xs bg-ink text-white rounded-full pl-3 pr-2 py-1">
            {pab} <span aria-hidden="true" className="opacity-70">✕</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setAbiertos(abiertos.size ? new Set() : new Set(pabellones.flatMap((p) => p.niveles.map((n) => `${p.nombre}|${n.nombre}`))))}
          className="text-xs underline text-ink-soft"
        >
          {abiertos.size ? "Cerrar todos los pisos" : "Abrir todos los pisos"}
        </button>
        {cargar}
      </div>
      {msg && <p className={`text-sm ${msg.startsWith("✓") ? "text-teal" : "text-danger"}`}>{msg}</p>}

      {pabellones.map((p) => {
        const niveles = p.niveles
          .map((n) => ({ ...n, ambientes: qn ? n.ambientes.filter((a) => sinTildes(`${a.ambiente} ${a.de ?? ""}`).includes(qn)) : n.ambientes }))
          .filter((n) => !qn || n.ambientes.length);
        if (!niveles.length) return null;
        return (
          <div key={p.nombre} className={`${TARJETA} overflow-hidden`}>
            <div className="px-4 py-3 border-b border-line flex flex-wrap items-baseline gap-x-3">
              <h3 className="font-semibold">{p.nombre}</h3>
              <span className="text-sm text-ink-soft">Aforo total {fmtN(p.total)} personas{p.fecha ? ` · cálculo del ${formatoFecha(p.fecha)}` : ""}</span>
            </div>
            <ul>
              {niveles.map((n) => {
                const k = `${p.nombre}|${n.nombre}`;
                const abierto = !!qn || abiertos.has(k);
                const conAst = n.ambientes.filter((a) => a.noSuma).length;
                return (
                  <li key={k} className="border-b border-line last:border-b-0">
                    <button type="button" onClick={() => alternar(k)} aria-expanded={abierto} className="w-full px-4 py-2 flex items-center gap-3 text-left hover:bg-page">
                      <span className="w-40 shrink-0 text-sm font-medium">{n.nombre}</span>
                      <span className="flex-1 h-2.5 rounded-full bg-concrete-dim overflow-hidden" aria-hidden="true">
                        <span className="block h-full bg-amber/80" style={{ width: `${((n.subtotal ?? 0) / maxSub) * 100}%` }} />
                      </span>
                      <span className="w-24 text-right tabular-nums text-sm font-semibold">{fmtN(n.subtotal)}</span>
                      <span className="w-24 text-right text-xs text-ink-soft hidden sm:inline">{n.ambientes.length} amb.</span>
                      <span aria-hidden="true" className="text-ink-soft text-xs">{abierto ? "▲" : "▼"}</span>
                    </button>
                    {abierto && (
                      <div className="overflow-x-auto px-4 pb-3">
                        <table className="w-full text-xs">
                          <thead className="text-ink-soft">
                            <tr className="border-b border-line">
                              <th className="text-left font-semibold py-1.5 pr-2">Ambiente</th>
                              <th className="text-right font-semibold py-1.5 px-2">Área m²</th>
                              <th className="text-left font-semibold py-1.5 px-2">Índice de ocupación</th>
                              <th className="text-right font-semibold py-1.5 px-2">Por área</th>
                              <th className="text-right font-semibold py-1.5 px-2">Por mobiliario</th>
                              <th className="text-right font-semibold py-1.5 px-2">Aforo</th>
                              <th className="text-left font-semibold py-1.5 pl-2">Norma</th>
                            </tr>
                          </thead>
                          <tbody>
                            {n.ambientes.map((a, i) => (
                              <tr key={i} className={`border-b border-line last:border-b-0 ${a.noSuma ? "text-ink-soft" : ""}`}>
                                <td className={`py-1 pr-2 ${a.de ? "pl-4" : "font-medium"}`}>
                                  {a.de ? `↳ ${a.ambiente}` : a.ambiente}
                                  {a.noSuma && (
                                    <span className="ml-1.5 rounded bg-aviso-soft text-aviso px-1 text-[10px] font-semibold" title="Marcado (*): no se suma al aforo total del local">
                                      (*) no suma
                                    </span>
                                  )}
                                </td>
                                <td className="py-1 px-2 text-right tabular-nums">{fmtN(a.area, 2)}</td>
                                <td className="py-1 px-2">{a.indice || "—"}</td>
                                <td className="py-1 px-2 text-right tabular-nums">{fmtN(a.porArea === null ? null : Math.floor(a.porArea))}</td>
                                <td className="py-1 px-2 text-right tabular-nums">{fmtN(a.porMobiliario)}</td>
                                <td className="py-1 px-2 text-right tabular-nums font-semibold text-ink">{fmtN(a.aforo)}</td>
                                <td className="py-1 pl-2 text-ink-soft">{a.norma || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {conAst > 0 && <p className="text-[11px] text-ink-soft mt-1">El subtotal del piso es el del cuadro (incluye los ambientes marcados (*)).</p>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {p.notas.length > 0 && (
              <ul className="px-4 py-2 bg-page text-[11px] text-ink-soft list-disc pl-8">
                {p.notas.map((t, i) => <li key={i}>{t}</li>)}
              </ul>
            )}
          </div>
        );
      })}
      {qn && pabellones.every((p) => !p.niveles.some((n) => n.ambientes.some((a) => sinTildes(`${a.ambiente} ${a.de ?? ""}`).includes(qn)))) && (
        <p className="text-sm text-ink-soft">Ningún ambiente del cuadro coincide con «{q}».</p>
      )}
      <p className="text-xs text-ink-soft">
        Fuente: {aforo.archivo}
        {fecha ? ` · cálculo del ${formatoFecha(fecha)}` : ""}
        {aforo.cargado ? ` · cargado en la app el ${formatoFecha(aforo.cargado.slice(0, 10))}` : ""}. El total del campus es la suma de los
        totales de cada pabellón del cuadro.
      </p>
    </section>
  );
}

/** Estado de mantenimiento: barra con las 4 partes y sus cantidades (un toque filtra por esa parte). */
function EstadoResumen({ kpi, activo, alElegir }: {
  kpi: { total: number; op: number; obs: number; inop: number; sin: number }; activo: string; alElegir: (s: string) => void;
}) {
  const partes: [string, number][] = [["Operativo", kpi.op], ["Con observación", kpi.obs], ["Inoperativo", kpi.inop], ["Sin informe", kpi.sin]];
  return (
    <div className={`${TARJETA} px-4 py-3 col-span-2 lg:col-span-3`}>
      <span className="block text-[11px] uppercase tracking-wider text-ink-soft">Estado según el último mantenimiento</span>
      <div className="flex h-3 rounded-full overflow-hidden bg-concrete-dim mt-2" aria-hidden="true">
        {partes.map(([s, n]) => n > 0 && <span key={s} style={{ width: `${(n / (kpi.total || 1)) * 100}%`, background: RELLENO_ESTADO[s] }} />)}
      </div>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-1">
        {partes.map(([s, n]) => (
          <button key={s} type="button" onClick={() => alElegir(s)}
            className={`text-left rounded-md px-2 py-1 ${activo === s ? "bg-ink text-white" : "hover:bg-page"}`}>
            <span className="flex items-center gap-1.5 text-xs">
              <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: RELLENO_ESTADO[s] }} />
              <span className={activo === s ? "" : "text-ink-soft"}>{s}</span>
            </span>
            <span className="font-display font-bold text-2xl tabular-nums leading-tight">{n.toLocaleString("es-PE")}</span>
            <span className={`text-xs ml-1 ${activo === s ? "text-white/80" : "text-ink-soft"}`}>{kpi.total ? Math.round((n / kpi.total) * 100) : 0}%</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Tarjeta con dos indicadores (riesgo o control); cada uno filtra al tocarlo. */
function Par({ titulo, filas }: {
  titulo: string;
  filas: { texto: string; n: number; total: number; color: string; activo: boolean; alTocar: () => void; nota?: string }[];
}) {
  return (
    <div className={`${TARJETA} px-2 py-2`}>
      <span className="block px-2 text-[11px] uppercase tracking-wider text-ink-soft">{titulo}</span>
      {filas.map((x) => (
        <button key={x.texto} type="button" onClick={x.alTocar} title={x.nota}
          className={`w-full text-left rounded-md px-2 py-1 mt-0.5 flex items-baseline gap-2 ${x.activo ? "bg-ink text-white" : "hover:bg-page"}`}>
          <span className="w-1 self-stretch rounded-full" style={{ background: x.color }} />
          <span className="font-display font-bold text-2xl tabular-nums leading-tight">{x.n.toLocaleString("es-PE")}</span>
          <span className="text-xs leading-tight">
            {x.texto}
            <span className={`block ${x.activo ? "text-white/80" : "text-ink-soft"}`}>{x.total ? Math.round((x.n / x.total) * 100) : 0}%</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function Titulo({ children, nota }: { children: ReactNode; nota?: string }) {
  return (
    <div className="px-4 pt-3 pb-2">
      <h2 className="font-semibold text-sm">{children}</h2>
      {nota && <p className="text-xs text-ink-soft">{nota}</p>}
    </div>
  );
}

/** Barras apiladas: estado de mantenimiento de cada tipo de equipo. */
function EstadoPorTipo({ visibles, alElegir }: { visibles: Equipo[]; alElegir: (t: string) => void }) {
  const filas = useMemo(() => {
    const m = new Map<string, Record<string, number>>();
    for (const e of visibles) {
      const t = tipoEquipo(e);
      const r = m.get(t) ?? {};
      r[estadoDe(e)] = (r[estadoDe(e)] ?? 0) + 1;
      m.set(t, r);
    }
    const cat = (t: string) => ORDEN_TIPOS.indexOf(t.split("/")[0]) + 1 || 99;
    return [...m].map(([t, r]) => ({ t, r, n: Object.values(r).reduce((a, b) => a + b, 0) }))
      .sort((a, b) => cat(a.t) - cat(b.t) || b.n - a.n);
  }, [visibles]);
  const max = Math.max(...filas.map((x) => x.n));
  return (
    <section className={TARJETA}>
      <Titulo nota="Toca un tipo para filtrar por él">Estado de mantenimiento por tipo de equipo</Titulo>
      <div className="px-4 pb-3 space-y-1.5">
        {filas.map(({ t, r, n }) => (
          <button key={t} type="button" onClick={() => alElegir(t)} className="w-full flex items-center gap-2 text-xs text-left group">
            <span className="w-44 shrink-0 truncate group-hover:underline" title={t.replace("/", " · ")}>{t.replace("/", " · ")}</span>
            <span className="flex-1 flex h-4 bg-concrete-dim">
              {Object.keys(RELLENO_ESTADO).map((s) =>
                r[s] ? <span key={s} title={`${s}: ${r[s]}`} style={{ width: `${(r[s] / max) * 100}%`, background: RELLENO_ESTADO[s] }} /> : null
              )}
            </span>
            <span className="w-9 text-right tabular-nums font-medium">{n}</span>
          </button>
        ))}
      </div>
      <Leyenda />
    </section>
  );
}
function Leyenda() {
  return (
    <div className="px-4 pb-3 flex flex-wrap gap-3 text-[11px] text-ink-soft">
      {Object.entries(RELLENO_ESTADO).map(([s, c]) => (
        <span key={s} className="flex items-center gap-1">
          <span className="w-2.5 h-2.5 inline-block" style={{ background: c }} />
          {s}
        </span>
      ))}
    </div>
  );
}

/** Antigüedad: cuántos equipos por periodo de fabricación o ingreso. */
function Antiguedad({ visibles }: { visibles: Equipo[] }) {
  const tramos = [
    { t: "Antes de 2005", d: (a: number) => a < 2005 },
    { t: "2005 – 2009", d: (a: number) => a >= 2005 && a <= 2009 },
    { t: "2010 – 2014", d: (a: number) => a >= 2010 && a <= 2014 },
    { t: "2015 – 2019", d: (a: number) => a >= 2015 && a <= 2019 },
    { t: "2020 en adelante", d: (a: number) => a >= 2020 },
  ];
  const cuenta = tramos.map((x) => visibles.filter((e) => e.anio && x.d(e.anio)).length);
  const sinDato = visibles.filter((e) => !e.anio).length;
  const max = Math.max(1, ...cuenta, sinDato);
  const conAnio = visibles.filter((e) => e.anio);
  const prom = conAnio.length ? Math.round(conAnio.reduce((s, e) => s + (2026 - (e.anio as number)), 0) / conAnio.length) : null;
  return (
    <section className={TARJETA}>
      <Titulo nota={prom !== null ? `Edad promedio: ${prom} años (de ${conAnio.length} equipos con año)` : undefined}>
        Antigüedad (año de fabricación o ingreso)
      </Titulo>
      <div className="px-4 pb-4 flex items-end gap-3 h-44">
        {[...tramos.map((x, i) => ({ t: x.t, n: cuenta[i] })), { t: "Sin dato", n: sinDato }].map(({ t, n }) => (
          <div key={t} className="flex-1 flex flex-col items-center justify-end h-full min-w-0">
            <span className="text-xs tabular-nums font-medium">{n}</span>
            <div className="w-full" style={{ height: `${(n / max) * 100}%`, minHeight: n ? 2 : 0, background: t === "Sin dato" ? "#c8cfda" : "#2f6fb0" }} />
            <span className="mt-1 text-[10px] text-ink-soft text-center leading-tight">{t}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Mapa: pisos de cada pabellón, con cuántos equipos y cuántos con problemas (color por % con problemas). */
/**
 * Mapa: pisos de cada pabellón, con cuántos equipos y cuántos con problemas (color según la gravedad).
 * A la derecha, el detalle del piso elegido o, si no hay uno, los pisos con más problemas.
 * `base` son los equipos con todos los filtros salvo pabellón y piso (para que el mapa no se reduzca
 * a la casilla elegida).
 */
function Mapa({ base, f, alElegir, alAbrir }: {
  base: Equipo[]; f: Filtros; alElegir: (pab: string, piso: string) => void; alAbrir: (codigo: string) => void;
}) {
  const ordenPiso = (p: string) => {
    const n = Number(/(\d+)/.exec(p)?.[1] ?? 0);
    return p === "Azotea" ? 100 : p.startsWith("Sótano") ? -n : p === "Sin dato" ? -100 : n;
  };
  const pabs = [...new Set(base.map((e) => e.pabellon || "Sin dato"))].sort((a, b) => (a === "Sin dato" ? 1 : b === "Sin dato" ? -1 : a.localeCompare(b)));
  const pisos = [...new Set(base.map((e) => e.piso || "Sin dato"))].sort((a, b) => ordenPiso(b) - ordenPiso(a));
  const de = (pab: string, piso: string) => base.filter((e) => (e.pabellon || "Sin dato") === pab && (e.piso || "Sin dato") === piso);
  const resumen = (es: Equipo[]) => {
    const inop = es.filter((e) => e.estado === "INOPERATIVO").length;
    const obs = es.filter((e) => e.estado === "OPERATIVO CON OBSERVACION").length;
    return { n: es.length, inop, obs, pct: es.length ? (inop * 2 + obs) / (es.length * 2) : 0 };
  };
  const color = (pct: number) => (pct >= 0.6 ? "#f6c7ce" : pct >= 0.35 ? "#fbe0b8" : pct > 0 ? "#fdf1d8" : "#e6f4ec");
  const elegido = f.pabellon && f.piso ? { pab: f.pabellon, piso: f.piso } : null;
  const ranking = pabs
    .flatMap((pab) => pisos.map((piso) => ({ pab, piso, ...resumen(de(pab, piso)) })))
    .filter((c) => c.inop + c.obs > 0)
    .sort((a, b) => b.inop - a.inop || b.pct - a.pct || b.obs - a.obs)
    .slice(0, 8);
  return (
    <section className={TARJETA}>
      <Titulo nota="Cada casilla: equipos · inoperativos (rojo) · con observación (ámbar). Toca una para ver su detalle y filtrar.">
        Mapa por pabellón y piso
      </Titulo>
      <div className="px-4 pb-4 grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-5">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-separate border-spacing-1 table-fixed">
            <thead>
              <tr>
                <th className="w-16" />
                {pabs.map((p) => (
                  <th key={p} className="font-medium text-ink-soft px-2 text-center">{p}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pisos.map((piso) => (
                <tr key={piso}>
                  <td className="pr-2 text-ink-soft whitespace-nowrap">{piso}</td>
                  {pabs.map((pab) => {
                    const c = resumen(de(pab, piso));
                    const sel = elegido?.pab === pab && elegido?.piso === piso;
                    return (
                      <td key={pab} className="p-0">
                        {c.n > 0 ? (
                          <button
                            type="button"
                            onClick={() => alElegir(pab, piso)}
                            className={`w-full min-w-[5rem] h-12 flex flex-col items-center justify-center rounded ${sel ? "ring-2 ring-ink" : "hover:ring-1 hover:ring-ink-soft"}`}
                            style={{ background: color(c.pct) }}
                            title={`${pab} · ${piso}: ${c.n} equipos, ${c.inop} inoperativos, ${c.obs} con observación`}
                          >
                            <span className="font-semibold text-sm tabular-nums">{c.n}</span>
                            <span className="tabular-nums">
                              <span className="text-danger">{c.inop}</span> · <span className="text-aviso">{c.obs}</span>
                            </span>
                          </button>
                        ) : (
                          <span className="w-full min-w-[5rem] h-12 block rounded bg-page" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-ink-soft">
            {[["#e6f4ec", "Sin problemas"], ["#fdf1d8", "Pocos"], ["#fbe0b8", "Varios"], ["#f6c7ce", "Muchos (inoperativos)"]].map(([c, t]) => (
              <span key={t} className="flex items-center gap-1"><span className="w-3 h-3 rounded-sm inline-block" style={{ background: c }} />{t}</span>
            ))}
          </div>
        </div>

        {/* Panel derecho: detalle del piso elegido, o los pisos con más problemas */}
        <div className="border-t lg:border-t-0 lg:border-l border-line pt-4 lg:pt-0 lg:pl-5 min-w-0">
          {elegido ? (
            <DetallePiso es={de(elegido.pab, elegido.piso)} titulo={`${elegido.pab} · ${elegido.piso}`}
              alCerrar={() => alElegir(elegido.pab, elegido.piso)} alAbrir={alAbrir} />
          ) : (
            <>
              <p className="text-sm font-semibold">Pisos con más problemas</p>
              <p className="text-xs text-ink-soft mb-2">Primero los que tienen más inoperativos. Toca uno para ver su detalle.</p>
              {ranking.length === 0 ? (
                <p className="text-sm text-ink-soft">Ningún piso tiene equipos inoperativos o con observación.</p>
              ) : (
                <ol className="space-y-1">
                  {ranking.map((c, i) => (
                    <li key={c.pab + c.piso}>
                      <button type="button" onClick={() => alElegir(c.pab, c.piso)}
                        className="w-full flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-page text-left">
                        <span className="w-5 text-xs text-ink-soft tabular-nums">{i + 1}</span>
                        <span className="flex-1 min-w-0">
                          <span className="text-sm font-medium">{c.pab} · {c.piso}</span>
                          <span className="flex h-1.5 mt-1 rounded-full overflow-hidden bg-concrete-dim">
                            <span style={{ width: `${(c.inop / c.n) * 100}%`, background: RELLENO_ESTADO.Inoperativo }} />
                            <span style={{ width: `${(c.obs / c.n) * 100}%`, background: RELLENO_ESTADO["Con observación"] }} />
                          </span>
                        </span>
                        <span className="text-xs tabular-nums text-right whitespace-nowrap">
                          <b className="text-danger">{c.inop}</b> inop. · <b className="text-aviso">{c.obs}</b> obs.
                          <span className="block text-ink-soft">de {c.n} equipos</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              <p className="text-sm font-semibold mt-5 mb-1">Por pabellón</p>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-ink-soft border-b border-line">
                    <th className="py-1 font-medium">Pabellón</th>
                    <th className="py-1 font-medium text-right">Equipos</th>
                    <th className="py-1 font-medium text-right">Inop.</th>
                    <th className="py-1 font-medium text-right">Obs.</th>
                    <th className="py-1 font-medium w-1/3 pl-3">Con problemas</th>
                  </tr>
                </thead>
                <tbody>
                  {pabs.map((pab) => {
                    const c = resumen(base.filter((e) => (e.pabellon || "Sin dato") === pab));
                    const pct = c.n ? Math.round(((c.inop + c.obs) / c.n) * 100) : 0;
                    return (
                      <tr key={pab} className="border-b border-line/60 last:border-0">
                        <td className="py-1.5 font-medium">{pab}</td>
                        <td className="py-1.5 text-right tabular-nums">{c.n}</td>
                        <td className="py-1.5 text-right tabular-nums text-danger">{c.inop}</td>
                        <td className="py-1.5 text-right tabular-nums text-aviso">{c.obs}</td>
                        <td className="py-1.5 pl-3">
                          <span className="flex items-center gap-2">
                            <span className="flex-1 flex h-1.5 rounded-full overflow-hidden bg-concrete-dim">
                              <span style={{ width: `${c.n ? (c.inop / c.n) * 100 : 0}%`, background: RELLENO_ESTADO.Inoperativo }} />
                              <span style={{ width: `${c.n ? (c.obs / c.n) * 100 : 0}%`, background: RELLENO_ESTADO["Con observación"] }} />
                            </span>
                            <span className="tabular-nums w-8 text-right">{pct}%</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** Detalle de un piso: estado, tipos de equipo y los equipos con problemas (un toque abre su ficha). */
function DetallePiso({ es, titulo, alCerrar, alAbrir }: { es: Equipo[]; titulo: string; alCerrar: () => void; alAbrir: (c: string) => void }) {
  const estados = Object.keys(RELLENO_ESTADO).map((s) => [s, es.filter((e) => estadoDe(e) === s).length] as const);
  const tipos = [...es.reduce((m, e) => m.set(tipoTexto(e), (m.get(tipoTexto(e)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  // Todos los equipos del piso: primero los inoperativos y con observación.
  const lista = [...es].sort((a, b) => (ORD_ESTADO[a.estado] ?? 2) - (ORD_ESTADO[b.estado] ?? 2) || a.ubicacion.localeCompare(b.ubicacion));
  const nProblemas = es.filter((e) => e.estado === "INOPERATIVO" || e.estado === "OPERATIVO CON OBSERVACION").length;
  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">{titulo}</p>
          <p className="text-xs text-ink-soft">{es.length} equipo(s)</p>
        </div>
        <button type="button" onClick={alCerrar} className="text-xs underline text-ink-soft">Ver todos los pisos</button>
      </div>
      <div className="flex h-2.5 mt-2 rounded-full overflow-hidden bg-concrete-dim">
        {estados.map(([s, n]) => n > 0 && <span key={s} title={`${s}: ${n}`} style={{ width: `${(n / (es.length || 1)) * 100}%`, background: RELLENO_ESTADO[s] }} />)}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {estados.map(([s, n]) => (
          <span key={s} className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm" style={{ background: RELLENO_ESTADO[s] }} />{s} <b>{n}</b></span>
        ))}
      </div>
      <p className="text-[11px] uppercase tracking-wider text-ink-soft mt-3 mb-1">Tipos de equipo</p>
      <div className="flex flex-wrap gap-1">
        {tipos.map(([t, n]) => <span key={t} className="text-xs border border-line rounded px-1.5 py-0.5">{t} <b>{n}</b></span>)}
      </div>
      <p className="text-[11px] uppercase tracking-wider text-ink-soft mt-3 mb-1">
        Equipos del piso ({es.length}) · {nProblemas} con problemas, primero
      </p>
      {lista.length === 0 ? (
        <p className="text-xs text-ink-soft">Sin equipos.</p>
      ) : (
        <ul className="max-h-[26rem] overflow-y-auto divide-y divide-line/60">
          {lista.map((e, i) => (
            <li key={(e.codigo || "") + i}>
              <button type="button" disabled={!e.codigo} onClick={() => e.codigo && alAbrir(e.codigo)}
                className="w-full text-left py-1.5 flex items-center gap-2 hover:bg-page rounded px-1">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: RELLENO_ESTADO[estadoDe(e)] }} />
                <span className="min-w-0 flex-1">
                  <span className="text-xs font-medium">{e.nombre}</span>
                  <span className="text-xs text-ink-soft"> · {e.ubicacion}</span>
                </span>
                <span className="text-[11px] text-ink-soft whitespace-nowrap">{estadoDe(e)}</span>
                <span className="font-mono text-[11px] text-ink-soft w-16 text-right">{e.codigo || "s/c"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CantidadPorTipo({ visibles, alElegir }: { visibles: Equipo[]; alElegir: (t: string) => void }) {
  const pabs = [...new Set(visibles.map((e) => e.pabellon || "Sin dato"))].sort();
  const m = new Map<string, Map<string, number>>();
  for (const e of visibles) {
    const fila = m.get(tipoEquipo(e)) ?? new Map<string, number>();
    fila.set(e.pabellon || "Sin dato", (fila.get(e.pabellon || "Sin dato") ?? 0) + 1);
    m.set(tipoEquipo(e), fila);
  }
  const cat = (t: string) => ORDEN_TIPOS.indexOf(t.split("/")[0]) + 1 || 99;
  const filas = [...m].sort((a, b) => cat(a[0]) - cat(b[0]) || sum(b[1]) - sum(a[1]));
  return (
    <section className={`${TARJETA} overflow-x-auto`}>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-ink-soft border-b border-line">
            <th className="px-4 py-2 font-medium">Cantidad por tipo de equipo</th>
            {pabs.map((p) => (
              <th key={p} className="px-3 py-2 font-medium text-right">{p}</th>
            ))}
            <th className="px-4 py-2 font-medium text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {filas.map(([t, f]) => (
            <tr key={t} className="border-b border-line/60 last:border-0">
              <td className="px-4 py-1.5">
                <button type="button" className="hover:underline text-left" onClick={() => alElegir(t)}>{t.replace("/", " · ")}</button>
              </td>
              {pabs.map((p) => (
                <td key={p} className="px-3 py-1.5 text-right tabular-nums">{f.get(p) ?? "—"}</td>
              ))}
              <td className="px-4 py-1.5 text-right tabular-nums font-semibold">{sum(f)}</td>
            </tr>
          ))}
          <tr className="bg-page font-semibold">
            <td className="px-4 py-1.5">Total</td>
            {pabs.map((p) => (
              <td key={p} className="px-3 py-1.5 text-right tabular-nums">{filas.reduce((s, [, f]) => s + (f.get(p) ?? 0), 0)}</td>
            ))}
            <td className="px-4 py-1.5 text-right tabular-nums">{visibles.length}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

/** Entrada de un número que se guarda al salir del campo (precio, presupuesto, meses). */
function Numero({ valor, alCambiar, editable, ancho = "w-24", paso = 100, prefijo }: {
  valor?: number; alCambiar: (v: number | null) => void; editable: boolean; ancho?: string; paso?: number; prefijo?: string;
}) {
  if (!editable) return <span className="tabular-nums">{valor ? `${prefijo ?? ""}${valor.toLocaleString("es-PE")}` : "—"}</span>;
  return (
    <input type="number" min={0} step={paso} defaultValue={valor ?? ""} key={valor ?? "x"}
      onBlur={(e) => {
        const n = Number(e.target.value.replace(",", "."));
        const v = e.target.value.trim() && n > 0 ? n : null;
        if (v !== (valor ?? null)) alCambiar(v);
      }}
      className={`${ancho} border border-line-strong rounded px-1 py-0.5 text-right`} placeholder={prefijo ?? ""} />
  );
}
const conValor = (o: Record<string, number> | undefined, k: string, v: number | null) => {
  const n = { ...(o ?? {}) };
  if (v === null) delete n[k];
  else n[k] = v;
  return n;
};

/** Prioridad de reemplazo, con costo estimado según un precio de referencia por tipo (compartido). */
function Prioridad({ visibles, extra, editable, alGuardarPrecios, alAbrir }: {
  visibles: Equipo[]; extra: Extra; editable: boolean; alGuardarPrecios: (v: Record<string, number>) => void; alAbrir: (codigo: string) => void;
}) {
  const [ver, setVer] = useState(15);
  const precios = extra.config.precios ?? {};
  const fallas = (e: Equipo) => extra.fallas[e.codigo] ?? 0;
  const lista: Equipo[] = useMemo(
    () => visibles.filter((e) => e.estado === "INOPERATIVO" || reemplazo(e) || fallas(e) >= 2)
      .sort((a, b) => prioridad(b, fallas(b)) - prioridad(a, fallas(a))),
    [visibles, extra] // eslint-disable-line react-hooks/exhaustive-deps
  );
  if (lista.length === 0) return null;
  const tipos = [...new Set(lista.map(tipoEquipo))].sort();
  const costo = lista.reduce((s, e) => s + (precios[tipoEquipo(e)] ?? 0), 0);
  const sinPrecio = lista.filter((e) => !precios[tipoEquipo(e)]).length;
  return (
    <details className={TARJETA} open>
      <summary className="cursor-pointer list-none">
        <Titulo nota="Inoperativos, con reemplazo recomendado o con 2+ fallas registradas; por puntaje: fallas, inoperativo, recomienda reemplazo, observación y meses pasado de su vida útil.">
          Prioridad de reemplazo · {lista.length} equipo(s)
          {costo > 0 && <span className="font-normal text-ink-soft"> · costo estimado {formatoSoles(costo, 0)}{sinPrecio ? ` (falta precio de ${sinPrecio})` : ""}</span>}
        </Titulo>
      </summary>
      <div className="px-4 pb-3">
        <p className="text-xs text-ink-soft mb-1">
          Precio de referencia por equipo (S/, sin IGV){editable ? " — lo usan todos y el plan por años:" : ":"}
        </p>
        <div className="flex flex-wrap gap-2 mb-3">
          {tipos.map((t) => (
            <label key={t} className="flex items-center gap-1 text-xs border border-line rounded px-2 py-1">
              <span>{t.replace("/", " · ")}</span>
              <Numero valor={precios[t]} editable={editable} prefijo="S/ " alCambiar={(v) => alGuardarPrecios(conValor(precios, t, v))} />
            </label>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-soft border-b border-line">
                <th className="py-1.5 pr-2 font-medium">#</th>
                <th className="py-1.5 pr-2 font-medium">Equipo</th>
                <th className="py-1.5 pr-2 font-medium">Por qué</th>
                <th className="py-1.5 pr-2 font-medium text-right">Puntaje</th>
                <th className="py-1.5 font-medium text-right">Costo ref.</th>
              </tr>
            </thead>
            <tbody>
              {lista.slice(0, ver).map((e, i) => (
                <tr key={(e.codigo || "") + i} className="border-b border-line/60 last:border-0 align-top">
                  <td className="py-1.5 pr-2 tabular-nums text-ink-soft">{i + 1}</td>
                  <td className="py-1.5 pr-2">
                    <button type="button" className="text-left hover:underline" onClick={() => e.codigo && alAbrir(e.codigo)}>
                      <span className="font-mono text-xs text-ink-soft">{e.codigo || "sin código"}</span> {e.nombre}
                    </button>
                    <span className="block text-xs text-ink-soft">{[e.pabellon, e.piso, e.ubicacion].filter(Boolean).join(" · ")}</span>
                  </td>
                  <td className="py-1.5 pr-2 text-xs">{razones(e, fallas(e))}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums font-semibold">{prioridad(e, fallas(e))}</td>
                  <td className="py-1.5 text-right tabular-nums text-xs">{precios[tipoEquipo(e)] ? formatoSoles(precios[tipoEquipo(e)], 0) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {lista.length > ver && (
          <button type="button" onClick={() => setVer(lista.length)} className="mt-2 text-xs underline">Ver los {lista.length}</button>
        )}
      </div>
    </details>
  );
}

/** Plan de reemplazo por años: reparte la lista de prioridad según el presupuesto de cada año. */
function PlanPorAnios({ visibles, extra, editable, alGuardar, alAbrir }: {
  visibles: Equipo[]; extra: Extra; editable: boolean; alGuardar: (v: Record<string, number>) => void; alAbrir: (codigo: string) => void;
}) {
  const precios = extra.config.precios ?? {};
  const presupuesto = extra.config.presupuesto ?? {};
  const base = Number(hoyISO().slice(0, 4));
  const anios = [base + 1, base + 2, base + 3].map(String);
  const fallas = (e: Equipo) => extra.fallas[e.codigo] ?? 0;
  const candidatos = visibles
    .filter((e) => e.estado === "INOPERATIVO" || reemplazo(e) || fallas(e) >= 2 || (e.meses_excedidos ?? 0) > 0)
    .sort((a, b) => prioridad(b, fallas(b)) - prioridad(a, fallas(a)));
  const conPrecio = candidatos.filter((e) => precios[tipoEquipo(e)]);
  // Reparto: en orden de prioridad, cada equipo va al primer año con presupuesto suficiente.
  const plan = anios.map((a) => ({ anio: a, tope: presupuesto[a] ?? 0, usado: 0, equipos: [] as Equipo[] }));
  const fuera: Equipo[] = [];
  for (const e of conPrecio) {
    const c = precios[tipoEquipo(e)];
    const p = plan.find((x) => x.tope - x.usado >= c);
    if (p) {
      p.usado += c;
      p.equipos.push(e);
    } else fuera.push(e);
  }
  const [abierto, setAbierto] = useState<string | null>(null);
  return (
    <section className={TARJETA}>
      <Titulo nota="Reparte los equipos en orden de prioridad (inoperativos, reemplazo recomendado, fallas y vida útil superada) según el presupuesto de cada año y el precio de referencia de su tipo.">
        Plan de reemplazo por años
      </Titulo>
      <div className="px-4 pb-3">
        {Object.keys(precios).length === 0 ? (
          <p className="text-sm text-ink-soft">Primero pon un precio de referencia por tipo en «Prioridad de reemplazo».</p>
        ) : (
          <>
            <div className="grid sm:grid-cols-3 gap-3">
              {plan.map((p) => (
                <div key={p.anio} className="border border-line rounded p-3">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <b>{p.anio}</b>
                    <label className="text-xs flex items-center gap-1">
                      Presupuesto
                      <Numero valor={presupuesto[p.anio]} editable={editable} ancho="w-28" paso={1000} prefijo="S/ "
                        alCambiar={(v) => alGuardar(conValor(presupuesto, p.anio, v))} />
                    </label>
                  </div>
                  <p className="mt-2 text-2xl font-display font-bold tabular-nums">{p.equipos.length} <span className="text-sm font-normal text-ink-soft">equipo(s)</span></p>
                  <p className="text-xs text-ink-soft">{formatoSoles(p.usado, 0)} de {formatoSoles(p.tope, 0)}{p.tope ? ` · queda ${formatoSoles(p.tope - p.usado, 0)}` : ""}</p>
                  {p.equipos.length > 0 && (
                    <button type="button" className="mt-1 text-xs underline" onClick={() => setAbierto(abierto === p.anio ? null : p.anio)}>
                      {abierto === p.anio ? "Ocultar" : "Ver equipos"}
                    </button>
                  )}
                  {abierto === p.anio && (
                    <ul className="mt-1 text-xs space-y-0.5 max-h-48 overflow-y-auto">
                      {p.equipos.map((e, i) => (
                        <li key={(e.codigo || "") + i}>
                          <button type="button" className="hover:underline text-left" onClick={() => e.codigo && alAbrir(e.codigo)}>
                            {e.codigo || "s/c"} · {e.nombre} · {e.ubicacion}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-soft">
              {fuera.length > 0 && `${fuera.length} equipo(s) no entran en los 3 años con estos presupuestos. `}
              {candidatos.length - conPrecio.length > 0 && `${candidatos.length - conPrecio.length} sin precio de referencia para su tipo.`}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

/** Mantenimiento preventivo: último registrado + frecuencia por categoría → vencidos y próximos. */
function Preventivo({ visibles, extra, f, editable, alElegir, alGuardar, alVer }: {
  visibles: Equipo[]; extra: Extra; f: Filtros; editable: boolean; alElegir: (c: string) => void; alGuardar: (v: Record<string, number>) => void;
  alVer: () => void;
}) {
  const ESTADOS_M = ["Vencido", "Próximo", "Al día", "Sin registro"] as const;
  const cuenta: Record<string, number> = { Vencido: 0, Próximo: 0, "Al día": 0, "Sin registro": 0 };
  const porCat = new Map<string, Record<string, number>>();
  for (const e of visibles) {
    const m = mantDe(e, extra);
    cuenta[m.estado]++;
    const fila = porCat.get(m.cat) ?? { Vencido: 0, Próximo: 0, "Al día": 0, "Sin registro": 0 };
    fila[m.estado]++;
    porCat.set(m.cat, fila);
  }
  const cats = [...new Set(visibles.map((e) => tipoEquipo(e).split("/")[0]))].sort(
    (a, b) => (ORDEN_TIPOS.indexOf(a) + 1 || 99) - (ORDEN_TIPOS.indexOf(b) + 1 || 99)
  );
  const frec = extra.config.frecuencias ?? {};
  const color: Record<string, string> = { Vencido: "#d0112d", Próximo: "#d49a1e", "Al día": "#127a56", "Sin registro": "#8a8f9c" };
  return (
    <section className={TARJETA}>
      <Titulo nota={`Último mantenimiento: el registrado en la app o, si no hay, el informe del Excel (nov-2025). Toca un estado para ver esos equipos.`}>
        Mantenimiento preventivo
      </Titulo>
      <div className="px-4 pb-3">
        <div className="flex flex-wrap gap-2">
          {Object.entries(cuenta).map(([k, n]) => (
            <button key={k} type="button" onClick={() => alElegir(k === "Al día" ? "" : `mant:${k}`)} disabled={k === "Al día"}
              className={`text-xs border rounded-full px-3 py-1 ${f.control === `mant:${k}` ? "bg-ink text-white border-ink" : "border-line hover:bg-page"}`}>
              <span className="inline-block w-2 h-2 rounded-full mr-1" style={{ background: color[k] }} />
              {k === "Próximo" ? "Próximos 30 días" : k} <b className="tabular-nums">{n}</b>
            </button>
          ))}
          {f.control.startsWith("mant:") && (
            <button type="button" onClick={alVer} className="text-xs underline font-medium ml-1">Ver estos equipos →</button>
          )}
        </div>
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-soft border-b border-line">
                <th className="py-1.5 font-medium">Categoría</th>
                <th className="py-1.5 font-medium text-right">Cada</th>
                {ESTADOS_M.map((k) => <th key={k} className="py-1.5 font-medium text-right">{k === "Próximo" ? "Próx. 30 días" : k}</th>)}
              </tr>
            </thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5">{c}</td>
                  <td className="py-1.5 text-right">
                    <Numero valor={frec[c] ?? FRECUENCIA_SUGERIDA[c] ?? 6} editable={editable} ancho="w-14" paso={1}
                      alCambiar={(v) => alGuardar(conValor(frec, c, v))} /> <span className="text-xs text-ink-soft">meses</span>
                  </td>
                  {ESTADOS_M.map((k) => (
                    <td key={k} className={`py-1.5 text-right tabular-nums ${k === "Vencido" && porCat.get(c)?.[k] ? "text-danger font-semibold" : ""}`}>
                      {porCat.get(c)?.[k] || "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-ink-soft mt-2">
          Frecuencias sugeridas{editable ? ": cámbialas en la columna «Cada» según tu contrato (se guardan para todos)" : ""}.
        </p>
      </div>
    </section>
  );
}

/**
 * Documentos PDF de un equipo (ficha técnica, manual, informes): se suben aquí (administradores) y se ven en un
 * visor dentro de la página, igual que las cotizaciones y OC de los tickets. Hasta 8 por equipo, 4 MB cada uno.
 */
function DocumentosEquipo({ codigo, editable }: { codigo: string; editable: boolean }) {
  type Doc = { id: number; nombre: string; tamano?: number; subido_por?: string | null; creado_en?: string };
  const clave = `equipo:${codigo}`;
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [msg, setMsg] = useState("");
  const [subiendo, setSubiendo] = useState(false);
  const [viendo, setViendo] = useState<Doc | null>(null);
  const [borrando, setBorrando] = useState<number | null>(null);
  const entrada = useRef<HTMLInputElement>(null);

  const cargar = useCallback(() => {
    fetch(`/api/materiales/fotos?pdf=1&clave=${encodeURIComponent(clave)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setDocs(d.data?.[clave] ?? []))
      .catch(() => setDocs([]));
  }, [clave]);
  useEffect(() => {
    cargar();
  }, [cargar]);
  useEffect(() => {
    if (!viendo) return;
    const tecla = (ev: KeyboardEvent) => ev.key === "Escape" && setViendo(null);
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [viendo]);

  async function subir(lista: FileList | null) {
    if (!lista?.length) return;
    setMsg("");
    setSubiendo(true);
    let ok = 0;
    for (const archivo of Array.from(lista)) {
      if (!/\.pdf$/i.test(archivo.name) && archivo.type !== "application/pdf") {
        setMsg(`«${archivo.name}» no es PDF.`);
        continue;
      }
      if (archivo.size > 4 * 1024 * 1024) {
        setMsg(`«${archivo.name}» pesa más de 4 MB.`);
        continue;
      }
      const form = new FormData();
      form.append("clave", clave);
      form.append("file", archivo);
      const r = await fetch("/api/materiales/fotos", { method: "POST", body: form });
      if (r.ok) ok++;
      else setMsg((await r.json().catch(() => ({}))).error || "No se pudo subir.");
    }
    setSubiendo(false);
    if (entrada.current) entrada.current.value = "";
    if (ok) cargar();
  }

  async function borrar(id: number) {
    const r = await fetch(`/api/materiales/fotos?id=${id}`, { method: "DELETE" });
    setBorrando(null);
    if (r.ok) setDocs((d) => (d ?? []).filter((x) => x.id !== id));
    else setMsg((await r.json().catch(() => ({}))).error || "No se pudo borrar.");
  }

  const kb = (n?: number) => (!n ? "" : n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
  const url = (d: Doc) => `/api/materiales/fotos?id=${d.id}`;

  return (
    <div>
      {docs === null ? (
        <p className="text-xs text-ink-soft">Cargando…</p>
      ) : docs.length === 0 ? (
        <p className="text-xs text-ink-soft">Sin documentos.</p>
      ) : (
        <ul className="divide-y divide-line border border-line rounded-md text-sm">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center gap-2 px-3 py-2">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#d0112d" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
                <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" />
              </svg>
              <button type="button" onClick={() => setViendo(d)} className="truncate text-left font-medium hover:underline" title={`Ver ${d.nombre}`}>
                {d.nombre}
              </button>
              <span className="text-xs text-ink-soft shrink-0 hidden sm:inline">{kb(d.tamano)}</span>
              <span className="ml-auto flex items-center gap-3 shrink-0 text-xs">
                <button type="button" onClick={() => setViendo(d)} className="font-medium underline">Ver</button>
                <a href={`${url(d)}&descargar=1`} className="underline text-ink-soft">Descargar</a>
                {editable && (borrando === d.id ? (
                  <span className="inline-flex items-center gap-2">
                    <button type="button" onClick={() => void borrar(d.id)} className="font-medium text-danger underline">Sí, borrar</button>
                    <button type="button" onClick={() => setBorrando(null)} className="text-ink-soft underline">No</button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setBorrando(d.id)} className="text-ink-soft hover:text-danger underline">Borrar</button>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {editable && (docs?.length ?? 0) < 8 && (
        <label className={`mt-2 inline-flex items-center gap-2 text-xs font-medium border border-line-strong rounded-md px-3 py-1.5 bg-white hover:bg-concrete-dim cursor-pointer ${subiendo ? "opacity-50 pointer-events-none" : ""}`}>
          <input ref={entrada} type="file" accept="application/pdf,.pdf" multiple className="sr-only" onChange={(ev) => void subir(ev.target.files)} />
          {subiendo ? "Subiendo…" : "+ Agregar PDF"}
        </label>
      )}
      {msg && <p className="text-xs text-danger mt-1">{msg}</p>}

      {viendo && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-2 sm:p-6" onClick={() => setViendo(null)}>
          <div role="dialog" aria-modal="true" aria-label={viendo.nombre} className="bg-white rounded-lg shadow-xl w-full max-w-5xl h-[90vh] flex flex-col" onClick={(ev) => ev.stopPropagation()}>
            <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-line">
              <p className="text-xs font-medium truncate">{viendo.nombre}</p>
              <div className="flex items-center gap-3 shrink-0">
                <a href={url(viendo)} target="_blank" rel="noopener" className="text-xs font-medium hover:underline">Abrir en otra pestaña</a>
                <a href={`${url(viendo)}&descargar=1`} className="text-xs font-medium hover:underline">Descargar</a>
                <button type="button" onClick={() => setViendo(null)} className="border border-line-strong rounded-md px-3 py-0.5 text-xs font-medium hover:bg-concrete-dim">Cerrar</button>
              </div>
            </div>
            <iframe src={url(viendo)} title={viendo.nombre} className="flex-1 w-full rounded-b-lg bg-concrete-dim" />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Calendario de preventivos: los próximos 12 meses con los equipos que tocan mantenimiento en cada uno
 * (según el último registrado y la frecuencia de su sistema). Los vencidos van juntos en la primera casilla.
 */
function CalendarioPreventivo({ visibles, extra, alAbrir }: { visibles: Equipo[]; extra: Extra; alAbrir: (c: string) => void }) {
  const hoy = hoyISO();
  const mesHoy = hoy.slice(0, 7);
  const [elegido, setElegido] = useState<string>("vencidos");
  const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const meses = Array.from({ length: 12 }, (_, i) => sumarMesesISO(`${mesHoy}-01`, i).slice(0, 7));
  const grupos = new Map<string, Equipo[]>([["vencidos", []], ...meses.map((m) => [m, []] as [string, Equipo[]])]);
  let sinRegistro = 0;
  for (const e of visibles) {
    const m = mantDe(e, extra);
    if (!m.proximo) {
      sinRegistro++;
      continue;
    }
    const clave = m.proximo < hoy ? "vencidos" : m.proximo.slice(0, 7);
    grupos.get(clave)?.push(e);
  }
  const lista = (grupos.get(elegido) ?? []).slice().sort((a, b) => (mantDe(a, extra).proximo ?? "").localeCompare(mantDe(b, extra).proximo ?? ""));
  const casilla = (clave: string, titulo: string, sub: string, rojo = false) => {
    const n = grupos.get(clave)?.length ?? 0;
    const activo = elegido === clave;
    return (
      <button key={clave} type="button" onClick={() => setElegido(clave)} aria-pressed={activo}
        className={`rounded-md border px-2 py-2 text-left transition-colors ${activo ? "border-ink bg-ink text-white" : rojo && n ? "border-danger/30 bg-danger-soft hover:bg-danger-soft" : "border-line hover:bg-page"}`}>
        <span className={`block text-[11px] ${activo ? "text-white/80" : "text-ink-soft"}`}>{sub}</span>
        <span className="block text-sm font-medium capitalize">{titulo}</span>
        <span className={`block text-lg font-semibold tabular-nums ${!activo && rojo && n ? "text-danger" : ""}`}>{n}</span>
      </button>
    );
  };
  return (
    <section className={TARJETA}>
      <Titulo nota="Equipos que tocan mantenimiento preventivo en cada mes. Toca un mes para ver la lista; toca un equipo para abrir su ficha.">
        Calendario de preventivos
      </Titulo>
      <div className="px-4 pb-3">
        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-13 gap-2">
          {casilla("vencidos", "Vencidos", "atrasados", true)}
          {meses.map((m) => casilla(m, MESES[Number(m.slice(5, 7)) - 1], m.slice(0, 4)))}
        </div>
        <div className="mt-3">
          {lista.length === 0 ? (
            <p className="text-sm text-ink-soft">Ningún equipo en este periodo.</p>
          ) : (
            <ul className="divide-y divide-line border border-line rounded-md max-h-72 overflow-y-auto text-sm">
              {lista.slice(0, 200).map((e) => {
                const m = mantDe(e, extra);
                return (
                  <li key={e.codigo}>
                    <button type="button" onClick={() => alAbrir(e.codigo)} className="w-full text-left px-3 py-1.5 hover:bg-page flex gap-3 items-baseline">
                      <span className={`tabular-nums text-xs w-20 shrink-0 ${m.proximo && m.proximo < hoy ? "text-danger font-semibold" : "text-ink-soft"}`}>
                        {m.proximo?.split("-").reverse().join("/")}
                      </span>
                      <span className="font-mono text-xs text-ink-soft shrink-0">{e.codigo}</span>
                      <span className="truncate">{e.nombre || tipoTexto(e)} · {e.ubicacion}</span>
                      <span className="ml-auto text-xs text-ink-soft shrink-0">{m.cat} · cada {m.frec} m</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {lista.length > 200 && <p className="text-xs text-ink-soft mt-1">Se muestran 200 de {lista.length}.</p>}
          {sinRegistro > 0 && (
            <p className="text-xs text-ink-soft mt-2">{sinRegistro} equipo(s) sin mantenimiento registrado no aparecen: registra su último mantenimiento en su ficha.</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** Aviso de equipos con fallas repetidas: 3 o más correctivos enlazados en los últimos 6 meses. */
function AvisoRepetidas({ visibles, extra, alAbrir, alVer }: { visibles: Equipo[]; extra: Extra; alAbrir: (c: string) => void; alVer: () => void }) {
  const rep = visibles.filter((e) => esRepetido(e, extra)).sort((a, b) => (extra.tickets[b.codigo]?.n6 ?? 0) - (extra.tickets[a.codigo]?.n6 ?? 0));
  if (rep.length === 0) return null;
  return (
    <section className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3">
      <p className="text-sm font-semibold text-danger">
        {rep.length} equipo{rep.length === 1 ? "" : "s"} con fallas repetidas ({FALLAS_REPETIDAS} o más correctivos en 6 meses): conviene evaluar su reemplazo.
      </p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {rep.slice(0, 8).map((e) => (
          <li key={e.codigo}>
            <button type="button" onClick={() => alAbrir(e.codigo)} className="text-xs bg-white border border-danger/30 rounded-full px-3 py-1 hover:bg-danger-soft">
              <span className="font-mono">{e.codigo}</span> {e.nombre || tipoTexto(e)} · <b>{extra.tickets[e.codigo]?.n6}</b> en 6 meses
            </button>
          </li>
        ))}
        {rep.length > 8 && (
          <li><button type="button" onClick={alVer} className="text-xs underline font-medium px-1 py-1">Ver los {rep.length} →</button></li>
        )}
      </ul>
    </section>
  );
}

/** Evolución mensual de los KPI (una foto por mes, desde que el inventario está en la app). */
function Evolucion({ filas }: { filas: Extra["evolucion"] }) {
  if (filas.length === 0) return null;
  const max = Math.max(...filas.map((x) => Number(x.datos.total) || 0), 1);
  const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const partes: [string, string][] = [["operativos", "Operativo"], ["observacion", "Con observación"], ["inoperativos", "Inoperativo"], ["sin_informe", "Sin informe"]];
  return (
    <section className={TARJETA}>
      <Titulo nota={filas.length === 1 ? "Se guarda una foto por mes: desde el próximo mes se verá la tendencia." : "Una foto por mes (la última de cada mes)."}>
        Evolución del inventario
      </Titulo>
      <div className="px-4 pb-3 flex items-end gap-3 h-48 overflow-x-auto">
        {filas.map(({ mes, datos: d }) => (
          <div key={mes} className="flex flex-col items-center justify-end h-full min-w-14">
            <span className="text-[10px] text-ink-soft tabular-nums">{d.inoperativos ?? 0} inop.</span>
            <div className="w-10 flex flex-col-reverse" style={{ height: `${((Number(d.total) || 0) / max) * 100}%` }}>
              {partes.map(([k, s]) => (
                <div key={k} title={`${s}: ${d[k] ?? 0}`} style={{ height: `${((Number(d[k]) || 0) / (Number(d.total) || 1)) * 100}%`, background: RELLENO_ESTADO[s] }} />
              ))}
            </div>
            <span className="mt-1 text-[10px] text-ink-soft">{MESES[Number(mes.slice(5, 7)) - 1]} {mes.slice(2, 4)}</span>
          </div>
        ))}
      </div>
      <Leyenda />
    </section>
  );
}

/** Gasto en correctivos por equipo (tickets enlazados al equipo exacto) y fallas registradas. */
function GastoPorEquipo({ visibles, extra, f, alAbrir, alElegir }: {
  visibles: Equipo[]; extra: Extra; f: Filtros; alAbrir: (c: string) => void; alElegir: (c: string) => void;
}) {
  const precios = extra.config.precios ?? {};
  const filas = visibles
    .filter((e) => extra.tickets[e.codigo])
    .map((e) => ({ e, ...extra.tickets[e.codigo], precio: precios[tipoEquipo(e)] ?? 0 }))
    .sort((a, b) => b.monto - a.monto)
    .slice(0, 15);
  const conFallas = visibles.filter((e) => (extra.fallas[e.codigo] ?? 0) >= 2).length;
  return (
    <section className={TARJETA}>
      <Titulo nota="Tickets enlazados al equipo exacto (en cada ticket: «Equipo del inventario»). Si lo gastado en correctivos pasa la mitad del precio de reemplazo, conviene evaluar reemplazarlo.">
        Gasto en correctivos por equipo
      </Titulo>
      <div className="px-4 pb-3">
        <div className="flex flex-wrap gap-2 mb-2">
          <button type="button" onClick={() => alElegir("con_tickets")}
            className={`text-xs border rounded-full px-3 py-1 ${f.control === "con_tickets" ? "bg-ink text-white border-ink" : "border-line hover:bg-page"}`}>
            Con correctivos enlazados <b>{visibles.filter((e) => extra.tickets[e.codigo]).length}</b>
          </button>
          <button type="button" onClick={() => alElegir("fallas")}
            className={`text-xs border rounded-full px-3 py-1 ${f.control === "fallas" ? "bg-ink text-white border-ink" : "border-line hover:bg-page"}`}>
            Con fallas registradas <b>{visibles.filter((e) => (extra.fallas[e.codigo] ?? 0) > 0).length}</b>
            {conFallas > 0 && <span> (2 o más: {conFallas})</span>}
          </button>
        </div>
        {filas.length === 0 ? (
          <p className="text-sm text-ink-soft">Aún no hay tickets enlazados a equipos de esta lista.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-soft border-b border-line">
                <th className="py-1.5 font-medium">Equipo</th>
                <th className="py-1.5 font-medium text-right">Correctivos</th>
                <th className="py-1.5 font-medium text-right">Gastado</th>
                <th className="py-1.5 font-medium text-right">vs. reemplazo</th>
              </tr>
            </thead>
            <tbody>
              {filas.map(({ e, n, monto, precio }) => {
                const pct = precio ? Math.round((monto / precio) * 100) : null;
                return (
                  <tr key={e.codigo} className="border-b border-line/60 last:border-0">
                    <td className="py-1.5">
                      <button type="button" className="hover:underline text-left" onClick={() => alAbrir(e.codigo)}>
                        <span className="font-mono text-xs text-ink-soft">{e.codigo}</span> {e.nombre} · {e.ubicacion}
                      </button>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{n}</td>
                    <td className="py-1.5 text-right tabular-nums font-semibold">{formatoSoles(monto, 0)}</td>
                    <td className={`py-1.5 text-right tabular-nums ${pct !== null && pct >= 50 ? "text-danger font-semibold" : "text-ink-soft"}`}>
                      {pct === null ? "—" : `${pct}%`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function DatosPorCompletar({ visibles, f, alElegir }: { visibles: Equipo[]; f: Filtros; alElegir: (clave: string) => void }) {
  const filas = FALTANTES.map((x) => ({ ...x, n: visibles.filter(x.falta).length })).filter((x) => x.n > 0);
  if (filas.length === 0) return null;
  return (
    <section className={TARJETA}>
      <Titulo nota="Para pedirlos en la próxima visita de mantenimiento. Toca uno para ver esos equipos.">Datos por completar</Titulo>
      <div className="px-4 pb-3 flex flex-wrap gap-2">
        {filas.map((x) => (
          <button key={x.clave} type="button" onClick={() => alElegir(x.clave)}
            className={`text-xs border rounded-full px-3 py-1 ${f.falta === x.clave ? "bg-ink text-white border-ink" : "border-line hover:bg-page"}`}>
            {x.texto} <b className="tabular-nums">{x.n}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

type IdxTicket = { t: Ticket; codigos: Set<string>; texto: string; pab: string };
function CorrectivosPorAmbiente({ visibles, ticketsIdx, cargando, alCargar, alBuscar }: {
  visibles: Equipo[]; ticketsIdx: IdxTicket[] | null; cargando: boolean; alCargar: () => void; alBuscar: (u: string) => void;
}) {
  const ranking = useMemo(() => {
    if (!ticketsIdx) return [];
    const m = new Map<string, { ubic: string; equipos: number; tickets: Map<number, Ticket> }>();
    for (const e of visibles) {
      const ts = correctivosDe(e, ticketsIdx);
      if (ts.length === 0) continue;
      // Un mismo ambiente escrito de varias formas ("AULA 408 (LAB…) N° 01", "AULA 408 ( LAB…)") se agrupa por su código.
      const amb = claveAmbiente(e);
      const k = amb.codigos.size ? [...amb.codigos].sort().join(" / ") : `${e.pabellon ?? ""} · ${e.ubicacion}`;
      const r = m.get(k) ?? { ubic: amb.codigos.size ? `${e.pabellon ?? ""} · ${e.ubicacion}` : e.ubicacion, equipos: 0, tickets: new Map<number, Ticket>() };
      r.equipos++;
      ts.forEach((t) => r.tickets.set(t.id, t));
      m.set(k, r);
    }
    return [...m].map(([k, r]) => ({ k: /^[AB]\d{3}/.test(k) ? `${k} · ${r.ubic.split(" · ").slice(1).join(" · ")}` : k, ubic: r.ubic.split(" · ").pop() ?? r.ubic, equipos: r.equipos, n: r.tickets.size,
      monto: [...r.tickets.values()].reduce((s, t) => s + (Number(t.monto) || 0), 0) }))
      .sort((a, b) => b.n - a.n || b.monto - a.monto).slice(0, 12);
  }, [visibles, ticketsIdx]);
  return (
    <section className={TARJETA}>
      <Titulo nota="Cruce aproximado por ubicación (código de aula como A617 o nombre del ambiente): los tickets no traen el código del equipo.">
        Ambientes con más correctivos
      </Titulo>
      <div className="px-4 pb-3">
        {!ticketsIdx ? (
          <button type="button" onClick={alCargar} disabled={cargando} className={BOTON}>
            {cargando ? "Cargando correctivos…" : "Cruzar con los correctivos"}
          </button>
        ) : ranking.length === 0 ? (
          <p className="text-sm text-ink-soft">Ningún ambiente de estos equipos aparece en los correctivos.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-soft border-b border-line">
                <th className="py-1.5 font-medium">Ambiente</th>
                <th className="py-1.5 font-medium text-right">Equipos</th>
                <th className="py-1.5 font-medium text-right">Correctivos</th>
                <th className="py-1.5 font-medium text-right">Monto</th>
              </tr>
            </thead>
            <tbody>
              {ranking.map((r) => (
                <tr key={r.k} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5"><button type="button" className="hover:underline text-left" onClick={() => alBuscar(r.ubic)}>{r.k}</button></td>
                  <td className="py-1.5 text-right tabular-nums">{r.equipos}</td>
                  <td className="py-1.5 text-right tabular-nums font-semibold">{r.n}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatoSoles(r.monto, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

type Bitacora = { id: number; tipo: string; detalle: Record<string, string | null>; usuario: string | null; creado_en: string };
type TicketExacto = { id: number; refer: number | null; descripcion: string; estado: string; monto: number | null };

function Bloque({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold text-ink border-b border-line pb-1 mb-2">{titulo}</p>
      {Children.toArray(children).length ? <dl className="space-y-1.5">{children}</dl> : <p className="text-xs text-ink-soft">Sin datos en el inventario.</p>}
    </div>
  );
}

function Detalle({ e, esAdmin, extra, alVerificar, tickets, cargando, alCargarTickets, alGuardar }: {
  e: Equipo;
  esAdmin: boolean;
  extra: Extra;
  alVerificar: (fechaIso: string) => void;
  tickets: Ticket[] | null;
  cargando: boolean;
  alCargarTickets: () => void;
  alGuardar: (cambios: Record<string, string>) => Promise<string>;
}) {
  const [editando, setEditando] = useState(false);
  const [form, setForm] = useState({ estado: estadoDe(e), informe: e.informe ?? "", alerta: e.alerta ?? "", observaciones: e.observaciones ?? "", fecha: "" });
  const [bitacora, setBitacora] = useState<Bitacora[] | null>(null);
  const [exactos, setExactos] = useState<TicketExacto[] | null>(null);
  const [nota, setNota] = useState("");
  const mant = mantDe(e, extra);
  const verificado = extra.verificado[e.codigo];
  // Bitácora y correctivos enlazados del equipo (solo los que tienen código).
  useEffect(() => {
    if (!e.codigo) return;
    const c = encodeURIComponent(e.codigo);
    fetch(`/api/inventario?bitacora=${c}`).then((r) => (r.ok ? r.json() : { data: [] })).then((d) => setBitacora(d.data ?? [])).catch(() => setBitacora([]));
    fetch(`/api/inventario?tickets=${c}`).then((r) => (r.ok ? r.json() : { data: [] })).then((d) => setExactos(d.data ?? [])).catch(() => setExactos([]));
  }, [e.codigo, e.editado_en, verificado]);
  async function verificar() {
    setMsg("");
    const r = await fetch("/api/inventario?accion=verificar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codigo: e.codigo, nota }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setMsg(d.error || "No se pudo registrar");
    setNota("");
    setMsg("✓ Verificado hoy");
    alVerificar(new Date().toISOString());
  }
  const [msg, setMsg] = useState("");
  const [guardando, setGuardando] = useState(false);
  const campo = (t: string, v: string | number | null | undefined) =>
    v === null || v === undefined || v === "" ? null : (
      <div>
        <dt className="text-[11px] uppercase tracking-wider text-ink-soft">{t}</dt>
        <dd className="text-sm">{v}</dd>
      </div>
    );
  const url = typeof window !== "undefined" && e.codigo ? `${window.location.origin}/inventario?equipo=${encodeURIComponent(e.codigo)}` : "";
  async function guardar() {
    setGuardando(true);
    setMsg("");
    const cambios: Record<string, string> = { estado: ESTADO_CODIGO[form.estado] ?? "", informe: form.informe, alerta: form.alerta, observaciones: form.observaciones };
    if (form.fecha) cambios.ultimo_mant = form.fecha;
    const r = await alGuardar(cambios);
    setGuardando(false);
    if (r) setMsg(r);
    else {
      setMsg("✓ Guardado");
      setEditando(false);
    }
  }
  return (
    <div className="px-4 pb-4 pt-1 bg-page/60">
      <div className="flex flex-wrap gap-4">
        <div className="flex-1 min-w-[260px] grid sm:grid-cols-3 gap-4">
          <Bloque titulo="Identificación">
            {campo("Tipo / subtipo", [e.tipo, e.subtipo].filter(Boolean).join(" / "))}
            {campo("Marca y modelo", [e.marca, e.modelo].filter(Boolean).join(" "))}
            {campo("N° de serie", e.serie)}
            {campo("Capacidad", e.capacidad)}
            {campo("Registro contable", e.cod_contable ? `${e.cod_contable}${e.estado_contable ? ` · ${e.estado_contable}` : ""}` : null)}
            {campo("Precio y fecha de ingreso", e.precio ? `${formatoSoles(e.precio)}${e.fecha_ingreso ? ` · ${fecha(e.fecha_ingreso)}` : ""}` : null)}
            {campo("OC de compra", e.oc)}
          </Bloque>
          <Bloque titulo="Estado y vida útil">
            {campo("Informe de mantenimiento", e.informe)}
            {campo("Alerta", e.alerta)}
            {campo("Año", e.anio ? `${e.anio}${e.base_anio ? ` (${e.base_anio})` : ""}${e.confianza ? ` · confianza ${e.confianza.toLowerCase()}` : ""}` : null)}
            {campo("Vida útil y uso", e.vida_util ? `${e.vida_util} meses · ${e.meses_uso ?? "—"} de uso${(e.meses_excedidos ?? 0) > 0 ? ` · ${e.meses_excedidos} excedidos` : ""}` : null)}
            {campo("Prioridad de reemplazo", prioridad(e, extra.fallas[e.codigo] ?? 0) || null)}
          </Bloque>
          <Bloque titulo="Mantenimiento y control">
            {campo("Último mantenimiento", mant.ultimo ? `${fecha(mant.ultimo)}${mant.ultimo === FECHA_INFORME_EXCEL ? " (informe del Excel)" : ""}` : "Sin registro")}
            {campo("Próximo", mant.proximo ? `${fecha(mant.proximo)} · ${mant.estado} (cada ${mant.frec} meses)` : null)}
            {campo("Verificado en campo", verificado ? fecha(verificado) : "Nunca")}
            {campo("Fallas registradas", extra.fallas[e.codigo] || null)}
            {campo("Correctivos enlazados", extra.tickets[e.codigo] ? `${extra.tickets[e.codigo].n} · ${formatoSoles(extra.tickets[e.codigo].monto, 0)}` : null)}
            {campo("Última edición", e.editado_por ? `${e.editado_por} · ${fecha(e.editado_en)}` : null)}
            {campo("Fuentes", e.fuentes.join(", "))}
          </Bloque>
        </div>
        {url && (
          <div className="text-center">
            <div className="bg-white border border-line p-1 inline-block" dangerouslySetInnerHTML={{ __html: qrSvg(url, 112) }} />
            <p className="text-[10px] text-ink-soft">QR de la ficha</p>
          </div>
        )}
      </div>
      {e.observaciones && e.observaciones !== "Sin observaciones (NA)" && !editando && (
        <div className="mt-3">
          <p className="text-[11px] uppercase tracking-wider text-ink-soft">Observaciones del mantenimiento</p>
          <p className="text-sm whitespace-pre-line">{e.observaciones}</p>
        </div>
      )}

      <div className="mt-4 grid lg:grid-cols-2 gap-x-6 gap-y-3">
        <div className="min-w-0">
      {/* Documentos PDF del equipo (ficha técnica, manual, informes): se ven aquí mismo */}
      {e.codigo && (
        <div className="mt-3">
          <p className="text-[11px] uppercase tracking-wider text-ink-soft mb-1">Documentos (ficha técnica, manual, informes)</p>
          <DocumentosEquipo codigo={e.codigo} editable={esAdmin} />
        </div>
      )}

      {/* Fotos de la placa (serie, marca, modelo) */}
      {e.codigo && (
        <div className="mt-3">
          <p className="text-[11px] uppercase tracking-wider text-ink-soft mb-1">Fotos de la placa</p>
          <FotosMaterial clave={`equipo:${e.codigo}`} descripcion={[e.marca, e.modelo, e.nombre].filter(Boolean).join(" ")} editable={esAdmin} />
        </div>
      )}

      {/* Correctivos enlazados a este equipo (exactos) */}
      {exactos && exactos.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] uppercase tracking-wider text-ink-soft">Correctivos de este equipo</p>
          <ul className="text-sm">
            {exactos.map((t) => (
              <li key={t.id}>
                <a href={`/correctivos/${t.id}`} className="hover:underline">
                  <span className="font-mono text-xs text-ink-soft">Ref {t.refer ?? "—"}</span> {t.descripcion?.slice(0, 90)}
                </a>
                <span className="text-xs text-ink-soft"> · {t.estado}{t.monto ? ` · ${formatoSoles(Number(t.monto), 0)}` : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Correctivos del mismo ambiente */}
      <div className="mt-3">
        <p className="text-[11px] uppercase tracking-wider text-ink-soft">Correctivos del mismo ambiente (aproximado)</p>
        {!tickets ? (
          <button type="button" onClick={alCargarTickets} disabled={cargando} className="text-xs underline">
            {cargando ? "Cargando…" : "Ver correctivos de este ambiente"}
          </button>
        ) : tickets.length === 0 ? (
          <p className="text-xs text-ink-soft">No se encontraron correctivos de este ambiente.</p>
        ) : (
          <ul className="text-sm">
            {tickets.slice(0, 10).map((t) => (
              <li key={t.id}>
                <a href={`/correctivos/${t.id}`} className="hover:underline">
                  <span className="font-mono text-xs text-ink-soft">Ref {t.refer ?? "—"}</span> {t.descripcion?.slice(0, 90)}
                </a>
                <span className="text-xs text-ink-soft"> · {t.estado}{t.monto ? ` · ${formatoSoles(Number(t.monto), 0)}` : ""}</span>
              </li>
            ))}
            {tickets.length > 10 && <li className="text-xs text-ink-soft">…y {tickets.length - 10} más</li>}
          </ul>
        )}
      </div>

        </div>
        <div className="min-w-0">
      {/* Bitácora del equipo */}
      {bitacora && bitacora.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] uppercase tracking-wider text-ink-soft">Bitácora</p>
          <ol className="text-xs border-l-2 border-line pl-3 space-y-1">
            {bitacora.slice(0, 20).map((b) => (
              <li key={b.id}>
                <b>{fecha(b.creado_en)}</b> · {b.usuario ?? "—"} ·{" "}
                {b.tipo === "verificacion"
                  ? `Verificado en campo${b.detalle?.nota ? ` (${b.detalle.nota})` : ""}`
                  : b.tipo === "mantenimiento"
                    ? `Mantenimiento del ${fecha(b.detalle?.fecha)}${b.detalle?.informe ? ` · ${b.detalle.informe}` : ""}`
                    : b.detalle?.despues !== null && b.detalle?.despues !== undefined
                      ? `Estado: ${ESTADOS[b.detalle.antes ?? ""] ?? b.detalle.antes} → ${ESTADOS[b.detalle.despues] ?? b.detalle.despues}`
                      : "Observaciones actualizadas"}
              </li>
            ))}
          </ol>
        </div>
      )}

        </div>
      </div>
      {/* Verificación en campo (administradores) */}
      {esAdmin && e.codigo && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input value={nota} onChange={(x) => setNota(x.target.value)} placeholder="Nota (opcional): placa legible, ubicación correcta…"
            className="flex-1 min-w-[200px] border border-line-strong rounded px-2 py-1 text-sm" />
          <button type="button" onClick={() => void verificar()} className="border border-line-strong rounded-md px-3 py-1 text-sm font-medium bg-white">
            ✓ Verificado hoy
          </button>
        </div>
      )}

      {/* Edición tras el mantenimiento (administradores, equipos con código) */}
      {esAdmin && e.codigo && (
        <div className="mt-3">
          {!editando ? (
            <button type="button" onClick={() => setEditando(true)} className="text-xs underline">Actualizar estado tras el mantenimiento</button>
          ) : (
            <div className="grid sm:grid-cols-4 gap-2 bg-white border border-line p-3">
              <label className="text-xs">Estado
                <select value={form.estado} onChange={(x) => setForm({ ...form, estado: x.target.value })} className="mt-0.5 w-full border border-line-strong rounded px-2 py-1.5 text-sm">
                  {Object.values(ESTADOS).map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
              <label className="text-xs">Informe de mantenimiento
                <input value={form.informe} onChange={(x) => setForm({ ...form, informe: x.target.value })} className="mt-0.5 w-full border border-line-strong rounded px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs">Fecha del mantenimiento (si se hizo)
                <input type="date" value={form.fecha} max={hoyISO()} onChange={(x) => setForm({ ...form, fecha: x.target.value })} className="mt-0.5 w-full border border-line-strong rounded px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs">Alerta (p. ej. "Recomienda reemplazo")
                <input value={form.alerta} onChange={(x) => setForm({ ...form, alerta: x.target.value })} className="mt-0.5 w-full border border-line-strong rounded px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs sm:col-span-4">Observaciones
                <textarea value={form.observaciones} onChange={(x) => setForm({ ...form, observaciones: x.target.value })} rows={3} className="mt-0.5 w-full border border-line-strong rounded px-2 py-1.5 text-sm" />
              </label>
              <div className="sm:col-span-4 flex items-center gap-3">
                <button type="button" onClick={() => void guardar()} disabled={guardando} className="bg-slate-ink text-white rounded-md px-4 py-1.5 text-sm font-medium disabled:opacity-50">
                  {guardando ? "Guardando…" : "Guardar"}
                </button>
                <button type="button" onClick={() => setEditando(false)} className="text-sm underline">Cancelar</button>
              </div>
            </div>
          )}
          {msg && <p className={`text-xs mt-1 ${msg.startsWith("✓") ? "text-teal" : "text-danger"}`}>{msg}</p>}
        </div>
      )}
    </div>
  );
}

const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
const fecha = (iso?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
};

/* ───────── Búsqueda por ambiente ───────── */

type Ambiente = { clave: string; ubicacion: string; pabellon: string; piso: string; es: Equipo[] };

/**
 * Ambientes (aula, oficina, SS.HH., auditorio…) a los que se refiere lo escrito: por su código ("a616",
 * "616 a", "A-616") o porque todas las palabras están en el nombre del lugar ("aula 616", "auditorio").
 * Si una coincide exactamente con lo escrito, es esa sola.
 */
function ambientesDe(equipos: Equipo[], texto: string, pabellon = ""): Ambiente[] {
  const t = texto.trim();
  if (t.length < 2) return [];
  const cods = codigosAmbiente(t);
  let Q = sinTildes(t).toUpperCase();
  // «piso 4» o «sótano 1» dentro de lo escrito: el ambiente debe estar en ese piso (no es parte del nombre).
  const mPiso = /\b(PISO|SOTANO)\s*(\d+)\b/.exec(Q);
  const pisoQ = mPiso ? `${mPiso[1]} ${mPiso[2]}` : null;
  if (mPiso) Q = Q.replace(mPiso[0], " ");
  const palabras = Q.split(/\s+/).filter(Boolean);
  if (cods.size === 0 && palabras.length === 0) return [];
  // Números: deben empezar un número del nombre («6» encuentra 602 pero no 506). Letras: sin puntos ni
  // espacios («sshh» = «SS.HH.»).
  const enNombre = (p: string, nombre: string) =>
    /^\d+$/.test(p) ? new RegExp(`(?<!\\d)${p}`).test(nombre) : compacto(nombre).includes(compacto(p));
  const m = new Map<string, Ambiente>();
  for (const e of equipos) {
    const ubic = (e.ubicacion ?? "").trim();
    if (!ubic) continue;
    // El filtro de pabellón va antes de buscar el nombre exacto: si no, un «AULA 201» de otro pabellón
    // impedía abrir la ficha y la lista volvía a aparecer.
    if (pabellon && (e.pabellon || "Sin dato") !== pabellon) continue;
    if (pisoQ && sinTildes(e.piso ?? "").toUpperCase() !== pisoQ) continue;
    const nombre = sinTildes(ubic).toUpperCase();
    const pab = sinTildes(e.pabellon ?? "").toUpperCase().split(/\s+/);
    const porCodigo = cods.size > 0 && [...cods].some((c) => claveAmbiente(e).codigos.has(c));
    // Las palabras que nombran el pabellón («pabellón b») se aceptan; las demás deben estar en el nombre del lugar.
    const resto = palabras.filter((p) => !(pab.includes(p) && !enNombre(p, nombre)));
    const porTexto = resto.length > 0 && resto.every((p) => enNombre(p, nombre)) && palabras.every((p) => enNombre(p, nombre) || pab.includes(p));
    if (!porCodigo && !porTexto) continue;
    const clave = `${e.pabellon ?? ""}|${nombre}`;
    const a = m.get(clave) ?? { clave, ubicacion: ubic, pabellon: e.pabellon ?? "", piso: e.piso ?? "", es: [] };
    a.es.push(e);
    m.set(clave, a);
  }
  const lista = [...m.values()].sort((a, b) => b.es.length - a.es.length || a.ubicacion.localeCompare(b.ubicacion, "es", { numeric: true }));
  const exacto = lista.filter((a) => compacto(a.ubicacion) === compacto(t));
  return exacto.length === 1 ? exacto : lista;
}

/** Varios ambientes posibles: se elige uno (con su pabellón, piso y cuántos equipos tiene). */
function ElegirAmbiente({ ambientes, alElegir }: { ambientes: Ambiente[]; alElegir: (a: Ambiente) => void }) {
  const MAX = 18;
  return (
    <section className={`${TARJETA} p-4`}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber">Ambientes</p>
      <p className="text-sm font-medium mt-0.5">
        {ambientes.length} ambientes coinciden: elige uno para ver su ficha
      </p>
      <div className="flex flex-wrap gap-2 mt-3">
        {ambientes.slice(0, MAX).map((a) => (
          <button
            key={a.clave}
            type="button"
            onClick={() => alElegir(a)}
            className="text-left border border-line-strong rounded-lg px-3 py-1.5 hover:border-ink hover:bg-page transition-colors"
          >
            <span className="block text-sm font-semibold leading-tight">📍 {a.ubicacion}</span>
            <span className="block text-[11px] text-ink-soft">
              {[a.pabellon, a.piso].filter(Boolean).join(" · ") || "Sin pabellón"} · {a.es.length} equipo{a.es.length === 1 ? "" : "s"}
            </span>
          </button>
        ))}
        {ambientes.length > MAX && <span className="text-xs text-ink-soft self-center">y {ambientes.length - MAX} más: escribe un poco más</span>}
      </div>
    </section>
  );
}

/**
 * Ficha del ambiente: sus equipos (estado, marca, año), los correctivos que lo mencionan, el próximo
 * mantenimiento y acciones para reportar una falla o imprimir el QR del lugar.
 */
function FichaAmbiente({ amb, extra, alAbrir, alVerLista, volver }: {
  amb: Ambiente;
  extra: Extra;
  alAbrir: (codigo: string) => void;
  alVerLista: () => void;
  /** Se llegó eligiendo de una lista de ambientes: botón para volver a ella. */
  volver?: { n: number; alVolver: () => void };
}) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [sinAcceso, setSinAcceso] = useState(false);
  const [msg, setMsg] = useState("");
  const lugar = [amb.ubicacion, amb.pabellon, amb.piso].filter(Boolean).join(" · ");

  // Correctivos del ambiente: se busca por el número del aula (o el nombre del lugar) y se quedan los que
  // corresponden de verdad a este ambiente (mismo cruce que «Correctivos por ambiente»).
  useEffect(() => {
    let vivo = true;
    const codigos = claveAmbiente(amb.es[0]).codigos;
    const numero = [...codigos][0]?.slice(1);
    const termino = numero ?? amb.ubicacion.slice(0, 60);
    setTickets(null); // eslint-disable-line react-hooks/set-state-in-effect
    setSinAcceso(false);
    fetch(`/api/correctivos?q=${encodeURIComponent(termino)}&pageSize=100&facetas=0`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as { data: Ticket[] };
        const idx = d.data.map((t) => ({
          t,
          codigos: codigosAmbiente(t.descripcion ?? ""),
          texto: compacto(`${t.descripcion ?? ""}`),
          pab: (t.lugar ?? "").toUpperCase().replace(/PABELLON\s*/g, ""),
        }));
        const propios = correctivosDe(amb.es[0], idx).sort((a, b) => (b.f_reg ?? "").localeCompare(a.f_reg ?? "") || b.id - a.id);
        if (vivo) setTickets(propios);
      })
      .catch(() => {
        if (vivo) {
          setSinAcceso(true);
          setTickets([]);
        }
      });
    return () => {
      vivo = false;
    };
  }, [amb.clave]); // eslint-disable-line react-hooks/exhaustive-deps

  const hoy = hoyISO();
  const mants = amb.es.map((e) => mantDe(e, extra));
  const vencidos = mants.filter((m) => m.estado === "Vencido").length;
  const proximo = mants.map((m) => m.proximo).filter((x): x is string => !!x && x >= hoy).sort()[0] ?? null;
  const dias = proximo ? diasEntre(hoy, proximo) : null;
  const cuenta = (s: string) => amb.es.filter((e) => estadoDe(e) === s).length;
  const sistemas = [...new Set(amb.es.map((e) => e.sistema).filter(Boolean))].join(", ");
  const anioActual = hoy.slice(0, 4);
  const delAnio = (tickets ?? []).filter((t) => (t.f_reg ?? "").startsWith(anioActual)).length;

  /** Pide el enlace firmado para reportar en este lugar (el mismo que va en el QR del ambiente). */
  async function enlaceReporte(): Promise<string> {
    const r = await fetch("/api/gestion/reportes?accion=qr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lugares: [lugar.slice(0, 120)] }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d?.data?.[0]) throw new Error(d?.error || "No se pudo preparar el enlace de reporte");
    const f = d.data[0] as { lugar: string; s: string; c: string };
    return `${window.location.origin}/reportar?l=${encodeURIComponent(f.lugar)}&s=${f.s}${f.c && f.c !== "principal" ? `&c=${f.c}` : ""}`;
  }
  async function reportar() {
    setMsg("");
    const w = window.open("", "_blank");
    try {
      const url = await enlaceReporte();
      if (w) w.location.href = url;
    } catch (e) {
      w?.close();
      setMsg(e instanceof Error ? e.message : "No se pudo abrir el reporte");
    }
  }
  async function imprimirQr() {
    setMsg("");
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write("<p style='font-family:Arial'>Preparando el QR…</p>");
    try {
      const url = await enlaceReporte();
      const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
      w.document.open();
      w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>QR · ${esc(amb.ubicacion)}</title>
<style>body{font-family:Arial,sans-serif;margin:12px}.et{border:1px dashed #999;padding:16px;text-align:center;width:260px}
.et svg{display:block;margin:6px auto}.t{font-weight:bold;font-size:17px;margin:0;color:#d0112d}.s{font-size:12px;margin:6px 0;color:#333}
.l{font-size:14px;font-weight:bold;margin:6px 0 0}button{margin:0 0 10px;padding:6px 12px}@media print{button{display:none}body{margin:8mm}}</style></head>
<body><button onclick="print()">Imprimir</button><div class="et"><p class="t">¿Algo no funciona aquí?</p>${qrSvg(url, 190)}
<p class="s">Escanea con la cámara y repórtalo.<br>No necesitas usuario.</p><p class="l">${esc(lugar)}</p></div></body></html>`);
      w.document.close();
    } catch (e) {
      w.document.body.innerHTML = `<p style="font-family:Arial;color:#d0112d">${e instanceof Error ? e.message : "No se pudo preparar el QR"}</p>`;
    }
  }

  const COLOR_TICKET: Record<string, string> = {
    Finalizado: "bg-teal-soft text-teal",
    "Por Ejecutar": "bg-aviso-soft text-aviso",
    "Ingresado a PS": "bg-aviso-soft text-aviso",
  };
  return (
    <section className={`${TARJETA} overflow-hidden`} aria-label={`Ambiente ${amb.ubicacion}`}>
      <div className="grid lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="p-4 sm:p-5 border-b lg:border-b-0 lg:border-r border-line">
          {volver && (
            <button
              type="button"
              onClick={volver.alVolver}
              className="mb-3 inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2.5 py-1 text-xs font-medium hover:bg-concrete-dim"
            >
              <span aria-hidden="true">←</span> Volver a los {volver.n} ambientes
            </button>
          )}
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber">Ambiente</p>
          <h2 className="font-display font-bold text-3xl leading-tight tracking-tight">{amb.ubicacion}</h2>
          <p className="text-sm text-ink-soft">{[amb.pabellon, amb.piso, sistemas].filter(Boolean).join(" · ")}</p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-4">
            <div className="rounded-md bg-page px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-ink-soft">Equipos</p>
              <p className="text-xl font-bold tabular-nums">{amb.es.length}</p>
            </div>
            <div className={`rounded-md px-3 py-2 ${cuenta("Inoperativo") ? "bg-danger-soft" : "bg-page"}`}>
              <p className="text-[10px] uppercase tracking-wider text-ink-soft">Estado</p>
              <p className="text-xs font-semibold leading-tight mt-1">
                {cuenta("Inoperativo") > 0 && <span className="block text-danger">{cuenta("Inoperativo")} inoperativo{cuenta("Inoperativo") === 1 ? "" : "s"}</span>}
                {cuenta("Con observación") > 0 && <span className="block text-aviso">{cuenta("Con observación")} con observación</span>}
                {cuenta("Operativo") > 0 && <span className="block text-teal">{cuenta("Operativo")} operativo{cuenta("Operativo") === 1 ? "" : "s"}</span>}
                {amb.es.length - cuenta("Inoperativo") - cuenta("Con observación") - cuenta("Operativo") > 0 && (
                  <span className="block text-ink-soft">{amb.es.length - cuenta("Inoperativo") - cuenta("Con observación") - cuenta("Operativo")} sin informe</span>
                )}
              </p>
            </div>
            <div className="rounded-md bg-page px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-ink-soft">Correctivos {anioActual}</p>
              <p className="text-xl font-bold tabular-nums">{sinAcceso ? "—" : tickets === null ? "…" : delAnio}</p>
            </div>
            <div className={`rounded-md px-3 py-2 ${vencidos ? "bg-danger-soft" : dias !== null && dias <= 30 ? "bg-aviso-soft" : "bg-page"}`}>
              <p className="text-[10px] uppercase tracking-wider text-ink-soft">Mantenimiento</p>
              <p className={`text-sm font-bold leading-tight mt-1 ${vencidos ? "text-danger" : dias !== null && dias <= 30 ? "text-aviso" : ""}`}>
                {vencidos
                  ? `Vencido en ${vencidos} equipo${vencidos === 1 ? "" : "s"}`
                  : dias === null
                    ? "Sin registro"
                    : dias === 0
                      ? "Toca hoy"
                      : `En ${dias} día${dias === 1 ? "" : "s"}`}
              </p>
              {!vencidos && proximo && <p className="text-[11px] text-ink-soft">{formatoFecha(proximo)}</p>}
            </div>
          </div>

          <ul className="mt-4 divide-y divide-line border-y border-line">
            {amb.es.map((e) => {
              const est = estadoDe(e);
              return (
                <li key={`${e.codigo}-${e.nombre}-${e.serie ?? ""}`}>
                  <button
                    type="button"
                    onClick={() => e.codigo && alAbrir(e.codigo)}
                    disabled={!e.codigo}
                    className="w-full text-left flex items-center gap-3 py-2.5 hover:bg-page disabled:hover:bg-transparent px-1"
                  >
                    <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: RELLENO_ESTADO[est] ?? RELLENO_ESTADO["Sin informe"] }} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold truncate">
                        {e.nombre || tipoTexto(e)}
                        {e.marca ? <span className="font-normal text-ink-soft"> · {e.marca}</span> : null}
                      </span>
                      <span className="block text-xs text-ink-soft truncate">
                        <span className="font-mono-tag">{e.codigo || "sin código"}</span>
                        {e.anio ? ` · ${e.anio}` : ""}
                        {(e.meses_excedidos ?? 0) > 0 ? " · vida útil excedida" : ""}
                      </span>
                    </span>
                    <span className={`text-[11px] px-2 py-0.5 border rounded-full shrink-0 ${COLOR_ESTADO[est] ?? COLOR_ESTADO["Sin informe"]}`}>{est}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="flex flex-wrap gap-2 mt-4">
            <button type="button" onClick={() => void reportar()} className="rounded-md bg-ink text-white px-3 py-1.5 text-sm font-medium hover:bg-slate-hover">
              🛠 Reportar falla en este ambiente
            </button>
            <button type="button" onClick={() => void imprimirQr()} className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium hover:bg-concrete-dim">
              🖨 Imprimir QR del ambiente
            </button>
            <button type="button" onClick={alVerLista} className="rounded-md px-3 py-1.5 text-sm font-medium text-teal hover:underline">
              Ver en la lista →
            </button>
          </div>
          {msg && <p className="text-xs text-danger mt-2">{msg}</p>}
        </div>

        <div className="p-4 sm:p-5 bg-page/40">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-soft">Correctivos del ambiente</p>
          {sinAcceso ? (
            <p className="text-sm text-ink-soft mt-2">No tienes acceso a la página de Correctivos.</p>
          ) : tickets === null ? (
            <p className="text-sm text-ink-soft mt-2">Buscando correctivos…</p>
          ) : tickets.length === 0 ? (
            <p className="text-sm text-ink-soft mt-2">No hay correctivos que mencionen este ambiente.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {tickets.slice(0, 6).map((t) => (
                <li key={t.id}>
                  <a href={`/correctivos/${t.id}`} className="block bg-white border border-line rounded-lg px-3 py-2 hover:border-ink-soft">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">#{t.refer ?? t.id}</span>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full ${COLOR_TICKET[t.estado] ?? "bg-danger-soft text-danger"}`}>{t.estado || "Sin estado"}</span>
                    </span>
                    <span className="block text-sm leading-snug line-clamp-2 mt-0.5">{t.descripcion}</span>
                    <span className="block text-xs text-ink-soft mt-0.5">
                      {formatoFecha(t.f_reg)}
                      {t.monto !== null && t.monto !== undefined ? ` · ${formatoSoles(t.monto)}` : ""}
                    </span>
                  </a>
                </li>
              ))}
              {tickets.length > 6 && (
                <li className="text-xs text-ink-soft">y {tickets.length - 6} más · búscalos en Correctivos con «{amb.ubicacion}»</li>
              )}
            </ul>
          )}
          <AlimentacionAmbiente amb={amb} />
        </div>
      </div>
    </section>
  );
}

/* ───────── Alimentación eléctrica del ambiente (planos de tableros) ───────── */

type CircuitoAmb = { tablero: string; ubicTablero: string; circuito: string; llave: string; descripcion: string };
const PALABRAS_VACIAS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "EL", "Y", "PISO", "PABELLON", "SOTANO", "AZOTEA", "NIVEL", "ZONA", "AREA", "PREGRADO", "POSTGRADO"]);
/** Formas en que los planos escriben lo mismo que el inventario. */
const EQUIVALENTES: Record<string, string[]> = { HOMBRES: ["HOMBRE", "VARON", "VARONES"], MUJERES: ["MUJER", "DAMAS"], SSHH: ["SSHH", "BANO", "BANOS"], LABORATORIO: ["LAB", "LABORATORIO"] };
/**
 * Circuitos de los planos eléctricos que alimentan un ambiente: los que nombran su número («AULA A-616»,
 * «AULAS 616,617») o sus palabras («DATA CENTER», «SS.HH. VARONES»), en tableros del mismo pabellón (y, si
 * se busca por nombre, del mismo piso).
 */
function circuitosDeAmbiente(
  amb: { ubicacion: string; pabellon: string; piso: string },
  C: Record<string, { f: string[][] }>,
  ubic: Record<string, string>
): CircuitoAmb[] {
  const nombre = sinTildes(amb.ubicacion).toUpperCase();
  const pab = /PABELLON\s+([AB])/.exec(sinTildes(amb.pabellon).toUpperCase())?.[1] ?? "";
  const piso = sinTildes(amb.piso).toUpperCase().trim();
  const numero = /(?<!\d)(\d{3})(?!\d)/.exec(nombre)?.[1] ?? "";
  const compac = (t: string) => t.replace(/[^A-Z0-9]/g, "");
  const claves = nombre.split(/[^A-Z0-9.]+/).map(compac).filter((w) => w.length >= 3 && !PALABRAS_VACIAS.has(w) && !/^\d+$/.test(w));
  const esta = (k: string, dc: string) => (EQUIVALENTES[k] ?? [k]).some((x) => dc.includes(x));
  const out: CircuitoAmb[] = [];
  for (const [tablero, v] of Object.entries(C)) {
    const u = ubic[tablero] ?? "";
    const pabT = /Pab\.?\s*([AB])/.exec(u)?.[1] ?? "";
    if (pab && pabT && pab !== pabT) continue;
    const pisoT = sinTildes(u.split("·")[0] ?? "").toUpperCase().trim();
    for (const f of v.f) {
      const d = sinTildes(f[3] ?? "").toUpperCase();
      if (!d || /^(RESERVA|ESPACIO)/.test(d)) continue;
      let ok = false;
      if (numero) ok = new RegExp(`(?<!\\d)${numero}(?!\\d)`).test(d);
      else if (claves.length && (claves.length < 2 || !piso || !pisoT || piso === pisoT)) {
        const dc = compac(d);
        // La primera palabra (lo que es el lugar) y al menos dos en total (o todas, si hay menos).
        ok = esta(claves[0], dc) && claves.filter((k) => esta(k, dc)).length >= Math.min(2, claves.length);
      }
      if (ok) out.push({ tablero, ubicTablero: u, circuito: f[0], llave: f[1] ?? "", descripcion: f[3] });
    }
  }
  return out;
}

/** Circuitos y ubicación de los tableros, leídos una vez de la página de Tableros eléctricos. */
let planosElectricos: Promise<{ C: Record<string, { f: string[][] }>; ubic: Record<string, string> }> | null = null;
function cargarPlanosElectricos() {
  planosElectricos ??= fetch("/tableros-circuitos.html")
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
    .then((html) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      const C = JSON.parse(doc.getElementById("datos-circuitos")?.textContent ?? "{}");
      const ubic = JSON.parse(doc.getElementById("datos-tableros-ubicacion")?.textContent ?? "{}");
      return { C, ubic };
    })
    .catch((e) => {
      planosElectricos = null;
      throw e;
    });
  return planosElectricos;
}

/** Sección de la ficha del ambiente: de qué tablero y circuito se alimenta (se carga al pedirlo). */
function AlimentacionAmbiente({ amb }: { amb: Ambiente }) {
  const [estado, setEstado] = useState<"" | "cargando" | "error">("");
  const [lista, setLista] = useState<CircuitoAmb[] | null>(null);
  useEffect(() => {
    setLista(null); // eslint-disable-line react-hooks/set-state-in-effect
    setEstado("");
  }, [amb.clave]);
  async function ver() {
    setEstado("cargando");
    try {
      const { C, ubic } = await cargarPlanosElectricos();
      setLista(circuitosDeAmbiente(amb, C, ubic));
      setEstado("");
    } catch {
      setEstado("error");
    }
  }
  const porTablero = new Map<string, CircuitoAmb[]>();
  for (const c of lista ?? []) porTablero.set(c.tablero, [...(porTablero.get(c.tablero) ?? []), c]);
  return (
    <div className="mt-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-soft">Alimentación eléctrica</p>
      {lista === null ? (
        <button
          type="button"
          onClick={() => void ver()}
          disabled={estado === "cargando"}
          className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-white px-3 py-1.5 text-sm font-medium hover:bg-concrete-dim disabled:opacity-60"
        >
          ⚡ {estado === "cargando" ? "Buscando en los planos…" : "Ver de qué tablero se alimenta"}
        </button>
      ) : lista.length === 0 ? (
        <p className="text-sm text-ink-soft mt-2">Los planos eléctricos no nombran este ambiente en ningún circuito.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {[...porTablero.entries()].map(([t, cs]) => (
            <li key={t} className="bg-white border border-line rounded-lg px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold font-mono-tag">{t}</span>
                <a href={`/gestion/tableros#t=${encodeURIComponent(t)}&k=${encodeURIComponent(cs[0].circuito)}`} className="text-xs font-medium text-teal hover:underline shrink-0">
                  Ver en el tablero →
                </a>
              </div>
              {cs[0].ubicTablero && <p className="text-[11px] text-ink-soft">{cs[0].ubicTablero}</p>}
              <ul className="mt-1 space-y-0.5">
                {cs.map((c) => (
                  <li key={c.circuito} className="text-xs flex gap-2">
                    <span className="font-mono-tag font-semibold shrink-0 w-12">{c.circuito}</span>
                    <span className="text-ink-soft shrink-0 w-14 tabular-nums">{c.llave}</span>
                    <span className="min-w-0">{c.descripcion}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {estado === "error" && <p className="text-xs text-danger mt-1">No se pudieron leer los planos eléctricos. Intenta de nuevo.</p>}
    </div>
  );
}

/* ───────── Buscador: sugerencias, QR y voz ───────── */

type Sugerencia =
  | { tipo: "equipo"; e: Equipo }
  | { tipo: "ambiente"; a: Ambiente }
  | { tipo: "marca"; marca: string; n: number }
  | { tipo: "tipo"; valor: string; texto: string; n: number };

const textoBusqueda = (e: Equipo) =>
  sinTildes(`${tipoTexto(e)} ${e.codigo} ${e.nombre} ${e.ubicacion} ${e.pabellon ?? ""} ${e.piso ?? ""} ${e.marca ?? ""} ${e.modelo ?? ""} ${e.serie ?? ""}`);

/** Partes de un texto resaltadas donde aparece alguna palabra buscada. */
function Resaltar({ texto, q }: { texto: string; q: string }) {
  const palabras = sinTildes(q).split(/\s+/).filter((p) => p.length >= 1);
  if (!palabras.length || !texto) return <>{texto}</>;
  const base = sinTildes(texto);
  const marcas = new Array(texto.length).fill(false);
  for (const p of palabras) {
    let i = base.indexOf(p);
    while (i >= 0) {
      for (let k = i; k < i + p.length; k++) marcas[k] = true;
      i = base.indexOf(p, i + p.length);
    }
  }
  const partes: ReactNode[] = [];
  let i = 0;
  while (i < texto.length) {
    let j = i;
    while (j < texto.length && marcas[j] === marcas[i]) j++;
    partes.push(marcas[i] ? <mark key={i} className="bg-[#ffe58f] text-inherit rounded-sm px-px">{texto.slice(i, j)}</mark> : texto.slice(i, j));
    i = j;
  }
  return <>{partes}</>;
}

/** Lo que entiende el micrófono del navegador (Chrome y Edge; en Safari puede no estar). */
type Reconocedor = { lang: string; interimResults: boolean; maxAlternatives: number; start: () => void; stop: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };

/**
 * Buscador del inventario: mientras se escribe, un menú propone equipos, ambientes, marcas y tipos (con
 * flechas y Enter); en el celular, botones para escanear el QR del equipo o del ambiente y para dictar.
 */
function Buscador({ valor, alCambiar, equipos, tipos, alAbrir, alFiltrar, alElegirAmbiente }: {
  valor: string;
  alCambiar: (q: string) => void;
  equipos: Equipo[];
  tipos: { valor: string; texto: string; n: number; sub: boolean }[];
  alAbrir: (codigo: string) => void;
  alFiltrar: (cambio: Partial<Filtros>) => void;
  alElegirAmbiente: (a: Ambiente) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState(-1);
  const [escaneando, setEscaneando] = useState(false);
  const [escuchando, setEscuchando] = useState(false);
  const [aviso, setAviso] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const reconocedor = useRef<Reconocedor | null>(null);
  const qDif = useDeferredValue(valor);
  const [soporte, setSoporte] = useState({ qr: false, voz: false });
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    setSoporte({ qr: "BarcodeDetector" in w && !!navigator.mediaDevices, voz: "SpeechRecognition" in w || "webkitSpeechRecognition" in w }); // eslint-disable-line react-hooks/set-state-in-effect
  }, []);

  const textos = useMemo(() => equipos.map((e) => ({ e, t: textoBusqueda(e) })), [equipos]);
  const sugerencias = useMemo<{ grupo: string; items: Sugerencia[] }[]>(() => {
    const q = sinTildes(qDif.trim()).replace(/\s+/g, " ");
    if (q.length < 2) return [];
    const palabras = q.split(" ");
    const eqs = textos.filter((x) => palabras.every((p) => x.t.includes(p))).map((x) => x.e);
    const ambs = ambientesDe(equipos, qDif).slice(0, 3);
    const marcas = new Map<string, number>();
    for (const e of equipos) if (e.marca && palabras.every((p) => sinTildes(e.marca!).includes(p))) marcas.set(e.marca, (marcas.get(e.marca) ?? 0) + 1);
    const tps = tipos.filter((t) => !t.sub && palabras.every((p) => sinTildes(t.texto).includes(p))).slice(0, 2);
    const grupos: { grupo: string; items: Sugerencia[] }[] = [];
    if (eqs.length) grupos.push({ grupo: `Equipos · ${eqs.length}`, items: eqs.slice(0, 5).map((e) => ({ tipo: "equipo", e })) });
    if (ambs.length) grupos.push({ grupo: "Ambientes", items: ambs.map((a) => ({ tipo: "ambiente", a })) });
    const ms = [...marcas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([marca, n]) => ({ tipo: "marca" as const, marca, n }));
    const ts = tps.map((t) => ({ tipo: "tipo" as const, valor: t.valor, texto: t.texto.replace(" (todos)", ""), n: t.n }));
    if (ms.length || ts.length) grupos.push({ grupo: "Marcas y tipos", items: [...ms, ...ts] });
    return grupos;
  }, [qDif, textos, equipos, tipos]);
  const planos = sugerencias.flatMap((g) => g.items);

  function elegir(sg: Sugerencia) {
    setAbierto(false);
    setActivo(-1);
    if (sg.tipo === "equipo") alAbrir(sg.e.codigo);
    else if (sg.tipo === "ambiente") alElegirAmbiente(sg.a);
    else if (sg.tipo === "marca") alCambiar(sg.marca);
    else alFiltrar({ equipo: sg.valor, q: "" });
  }

  // Cámara: QR de un equipo (…/inventario?equipo=X) o de un ambiente (…/reportar?l=lugar).
  useEffect(() => {
    if (!escaneando) return;
    let flujo: MediaStream | null = null;
    let vivo = true;
    (async () => {
      try {
        flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current) return;
        video.current.srcObject = flujo;
        await video.current.play();
        const Detector = (window as unknown as { BarcodeDetector: new (o: object) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const det = new Detector({ formats: ["qr_code"] });
        while (vivo) {
          const r = await det.detect(video.current).catch(() => []);
          const leido = r[0]?.rawValue;
          if (leido) {
            setEscaneando(false);
            let codigo = "";
            let lugar = "";
            try {
              const u = new URL(leido);
              codigo = u.searchParams.get("equipo") ?? "";
              lugar = (u.searchParams.get("l") ?? "").replace(/^Equipo\s+\S+\s+·\s+/, "");
            } catch {
              codigo = leido.trim();
            }
            if (codigo && equipos.some((e) => e.codigo === codigo)) alAbrir(codigo);
            else if (lugar) alCambiar(lugar.split(" · ")[0]);
            else setAviso("Ese QR no es de un equipo ni de un ambiente del inventario.");
            break;
          }
          await new Promise((res) => setTimeout(res, 300));
        }
      } catch {
        setAviso("No se pudo usar la cámara. Revisa el permiso de cámara del navegador.");
        setEscaneando(false);
      }
    })();
    return () => {
      vivo = false;
      flujo?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [escaneando]);

  function dictar() {
    setAviso("");
    if (escuchando) {
      reconocedor.current?.stop();
      return;
    }
    const w = window as unknown as Record<string, new () => Reconocedor>;
    const R = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!R) return;
    const r = new R();
    r.lang = "es-PE";
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (ev) => {
      const t = ev.results[0]?.[0]?.transcript ?? "";
      // «aula seiscientos dieciséis» llega como «aula 616»; se quitan el punto final y las mayúsculas.
      alCambiar(t.replace(/[.,]$/, "").trim());
      setAbierto(true);
    };
    r.onerror = () => setAviso("No se entendió. Intenta de nuevo, cerca del micrófono.");
    r.onend = () => setEscuchando(false);
    reconocedor.current = r;
    setEscuchando(true);
    r.start();
  }

  let indice = -1;
  return (
    <div className="relative flex-1 min-w-[200px] flex items-center gap-1.5">
      <input
        type="search"
        value={valor}
        onChange={(e) => {
          alCambiar(e.target.value);
          setAbierto(true);
          setActivo(-1);
        }}
        onFocus={() => setAbierto(true)}
        onBlur={() => setTimeout(() => setAbierto(false), 150)}
        onKeyDown={(e) => {
          if (!abierto || planos.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActivo((i) => (i + 1) % planos.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActivo((i) => (i <= 0 ? planos.length - 1 : i - 1));
          } else if (e.key === "Enter" && activo >= 0) {
            e.preventDefault();
            elegir(planos[activo]);
          } else if (e.key === "Escape") {
            setAbierto(false);
          }
        }}
        role="combobox"
        aria-expanded={abierto && planos.length > 0}
        aria-controls="sugerencias-inventario"
        aria-autocomplete="list"
        aria-activedescendant={activo >= 0 ? `sug-${activo}` : undefined}
        aria-label="Buscar en el inventario"
        placeholder="Buscar código, equipo, ambiente, marca, modelo, serie…"
        className="flex-1 min-w-0 border border-line-strong rounded-md px-3 py-2 text-sm"
      />
      {soporte.voz && (
        <button
          type="button"
          onClick={dictar}
          aria-label={escuchando ? "Dejar de escuchar" : "Dictar la búsqueda"}
          title={escuchando ? "Escuchando… toca para parar" : "Dictar la búsqueda"}
          className={`shrink-0 w-9 h-9 inline-flex items-center justify-center rounded-md border ${escuchando ? "bg-danger text-white border-danger animate-pulse" : "border-line-strong hover:bg-concrete-dim"}`}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        </button>
      )}
      {soporte.qr && (
        <button
          type="button"
          onClick={() => {
            setAviso("");
            setEscaneando(true);
          }}
          aria-label="Escanear el QR de un equipo o ambiente"
          title="Escanear el QR de un equipo o ambiente"
          className="shrink-0 h-9 px-2.5 inline-flex items-center gap-1.5 rounded-md bg-ink text-white text-xs font-semibold hover:bg-slate-hover"
        >
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />
            <rect x="8" y="8" width="8" height="8" rx="1" />
          </svg>
          QR
        </button>
      )}

      {abierto && sugerencias.length > 0 && (
        <div
          id="sugerencias-inventario"
          role="listbox"
          className="absolute left-0 right-0 sm:right-auto sm:w-[34rem] max-w-[calc(100vw-1.5rem)] top-full mt-1 bg-white border border-line rounded-lg shadow-xl z-40 overflow-hidden"
        >
          {sugerencias.map((g) => (
            <div key={g.grupo} role="group" aria-label={g.grupo}>
              <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-soft">{g.grupo}</p>
              {g.items.map((sg) => {
                indice++;
                const i = indice;
                const sel = i === activo;
                return (
                  <div
                    key={i}
                    id={`sug-${i}`}
                    role="option"
                    aria-selected={sel}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      elegir(sg);
                    }}
                    onMouseEnter={() => setActivo(i)}
                    className={`flex items-center gap-2.5 px-3 py-1.5 cursor-pointer text-sm ${sel ? "bg-danger-soft shadow-[inset_3px_0_0_var(--color-danger)]" : ""}`}
                  >
                    {sg.tipo === "equipo" ? (
                      <>
                        <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: RELLENO_ESTADO[estadoDe(sg.e)] ?? RELLENO_ESTADO["Sin informe"] }} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">
                            <Resaltar texto={sg.e.nombre || tipoTexto(sg.e)} q={valor} />
                            {sg.e.marca && <span className="font-normal text-ink-soft"> · <Resaltar texto={sg.e.marca} q={valor} /></span>}
                          </span>
                          <span className="block truncate text-xs text-ink-soft">
                            <span className="font-mono-tag"><Resaltar texto={sg.e.codigo || "sin código"} q={valor} /></span> · <Resaltar texto={sg.e.ubicacion} q={valor} />
                            {sg.e.piso ? ` · ${sg.e.piso}` : ""}
                          </span>
                        </span>
                        {sel && <span className="text-[11px] text-ink-soft shrink-0">ver ficha ↵</span>}
                      </>
                    ) : sg.tipo === "ambiente" ? (
                      <>
                        <span aria-hidden="true">📍</span>
                        <span className="flex-1 truncate">
                          <Resaltar texto={sg.a.ubicacion} q={valor} />
                          <span className="text-xs text-ink-soft"> · {[sg.a.pabellon, sg.a.piso].filter(Boolean).join(" · ")}</span>
                        </span>
                        <span className="text-[11px] text-ink-soft shrink-0">{sg.a.es.length} equipo{sg.a.es.length === 1 ? "" : "s"}</span>
                      </>
                    ) : sg.tipo === "marca" ? (
                      <>
                        <span aria-hidden="true">🏷</span>
                        <span className="flex-1 truncate">Marca <b><Resaltar texto={sg.marca} q={valor} /></b></span>
                        <span className="text-[11px] text-ink-soft shrink-0">{sg.n} equipos</span>
                      </>
                    ) : (
                      <>
                        <span aria-hidden="true">⚙</span>
                        <span className="flex-1 truncate">Tipo <b><Resaltar texto={sg.texto} q={valor} /></b></span>
                        <span className="text-[11px] text-ink-soft shrink-0">{sg.n} · filtrar</span>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <p className="px-3 py-1.5 border-t border-line text-[11px] text-ink-soft hidden sm:block">↑ ↓ para moverse · Enter para abrir · Esc para cerrar</p>
        </div>
      )}

      {aviso && <p className="absolute left-0 top-full mt-1 text-xs text-danger bg-white border border-danger/30 rounded px-2 py-1 z-30">{aviso}</p>}

      {escaneando && (
        <div className="fixed inset-0 z-[60] bg-black/85 flex flex-col items-center justify-center p-4" role="dialog" aria-label="Escanear QR">
          <div className="relative w-full max-w-sm aspect-square rounded-xl overflow-hidden bg-black">
            <video ref={video} className="w-full h-full object-cover" muted playsInline />
            <div className="absolute inset-[15%] border-[3px] border-white rounded-xl" />
            <div className="absolute left-[15%] right-[15%] top-1/2 h-0.5 bg-danger shadow-[0_0_10px_var(--color-danger)]" />
          </div>
          <p className="text-white text-sm mt-4 text-center">Apunta al QR pegado en el equipo o en el ambiente</p>
          <button type="button" onClick={() => setEscaneando(false)} className="mt-4 rounded-md bg-white px-4 py-2 text-sm font-semibold">
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
}

/* ───────── Sin resultados: corrección de errores y sinónimos ───────── */

/** Distancia de edición (letras cambiadas, faltantes o de más), con corte para no gastar en palabras lejanas. */
function distancia(a: string, b: string, tope: number): number {
  if (Math.abs(a.length - b.length) > tope) return tope + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let min = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < min) min = cur[j];
    }
    if (min > tope) return tope + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Palabras de uso diario que en el inventario se escriben de otra forma. */
const SINONIMOS: Record<string, string> = {
  bano: "ss.hh", banos: "ss.hh", sshh: "ss.hh", servicios: "ss.hh", aire: "split", ac: "split", "a/c": "split",
  extractora: "extractor", ventilador: "extractor", soler: "soler & palau", "s&p": "soler & palau", lab: "laboratorio",
  auditorium: "auditorio",
};

/**
 * Cuando la búsqueda no encuentra nada: propone la corrección más probable («compreso» → compresor) y
 * los sinónimos de uso diario, y si hay otros filtros puestos ofrece quitarlos.
 */
function SinResultados({ q, equipos, hayFiltros, alBuscar, alQuitarFiltros }: {
  q: string;
  equipos: Equipo[];
  hayFiltros: boolean;
  alBuscar: (q: string) => void;
  alQuitarFiltros: () => void;
}) {
  const textos = useMemo(() => equipos.map(textoBusqueda), [equipos]);
  const vocab = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of textos) for (const w of t.split(/[^a-z0-9.&/-]+/)) if (w.length >= 3) m.set(w, (m.get(w) ?? 0) + 1);
    return m;
  }, [textos]);
  const propuesta = useMemo(() => {
    const palabras = sinTildes(q.trim()).split(/\s+/).filter(Boolean);
    if (!palabras.length) return null;
    let cambio = false;
    const nuevas = palabras.map((p) => {
      if (SINONIMOS[p]) {
        cambio = true;
        return SINONIMOS[p];
      }
      if (vocab.has(p) || /^\d+$/.test(p) || p.length < 3) return p;
      if ([...vocab.keys()].some((w) => w.startsWith(p))) return p;
      const tope = p.length <= 5 ? 1 : 2;
      let mejor = "";
      let dMejor = tope + 1;
      let nMejor = 0;
      for (const [w, n] of vocab) {
        const d = distancia(p, w, tope);
        if (d < dMejor || (d === dMejor && n > nMejor)) {
          mejor = w;
          dMejor = d;
          nMejor = n;
        }
      }
      if (mejor && dMejor <= tope) {
        cambio = true;
        return mejor;
      }
      return p;
    });
    if (!cambio) return null;
    const texto = nuevas.join(" ");
    const n = textos.filter((t) => nuevas.every((p) => t.includes(p))).length;
    return n ? { texto, n } : null;
  }, [q, vocab, textos]);
  const soloPrimera = useMemo(() => {
    const p = sinTildes(q.trim()).split(/\s+/).filter(Boolean);
    if (p.length < 2) return null;
    const n = textos.filter((t) => t.includes(p[0])).length;
    return n ? { texto: p[0], n } : null;
  }, [q, textos]);
  return (
    <div className={`${TARJETA} p-5`}>
      {propuesta ? (
        <div className="rounded-md border border-aviso/40 bg-aviso-soft px-4 py-3">
          <p className="text-sm font-semibold">
            ¿Quisiste decir{" "}
            <button type="button" onClick={() => alBuscar(propuesta.texto)} className="text-danger underline underline-offset-2">
              {propuesta.texto}
            </button>
            ?
          </p>
          <p className="text-xs text-ink-soft mt-0.5">
            {propuesta.n} equipo{propuesta.n === 1 ? "" : "s"} con esa corrección.
          </p>
        </div>
      ) : (
        <p className="text-sm font-medium">Ningún equipo cumple estos filtros.</p>
      )}
      <ul className="mt-3 text-sm text-ink-soft space-y-1">
        {hayFiltros && (
          <li>
            •{" "}
            <button type="button" onClick={alQuitarFiltros} className="text-teal font-medium hover:underline">
              Quitar los demás filtros
            </button>{" "}
            y buscar solo «{q}»
          </li>
        )}
        {soloPrimera && (
          <li>
            • Buscar solo{" "}
            <button type="button" onClick={() => alBuscar(soloPrimera.texto)} className="text-teal font-medium hover:underline">
              «{soloPrimera.texto}»
            </button>{" "}
            ({soloPrimera.n} equipos)
          </li>
        )}
        <li>• Prueba con el código, la marca, el ambiente («aula 616», «a616») o una palabra más corta.</li>
      </ul>
    </div>
  );
}

