"use client";

/**
 * Carga de equipos al inventario desde Excel (administradores). Se usa en la página Inventario y en el Panel
 * (botón «Cargar Excel»). También tiene los tipos del inventario y las funciones que comparten.
 */

import { useMemo, useState } from "react";
import { useConfirmarEnLinea } from "@/lib/client";
import { descargarExcelInventario } from "@/lib/importarExcel";
import { CAMPUS_PRINCIPAL } from "@/lib/shared";

export type Equipo = {
  codigo: string;
  sistema: string;
  tipo?: string;
  subtipo?: string;
  nombre: string;
  pabellon?: string;
  piso?: string;
  ubicacion: string;
  marca?: string;
  modelo?: string;
  serie?: string;
  capacidad?: string;
  anio?: number | null;
  base_anio?: string;
  confianza?: string;
  vida_util?: number | null;
  meses_uso?: number | null;
  meses_excedidos?: number | null;
  informe?: string;
  estado: string;
  observaciones?: string;
  alerta: string;
  fuentes: string[];
  cod_contable?: string;
  cod_barra?: string;
  estado_contable?: string;
  precio?: number | null;
  fecha_ingreso?: string | null;
  oc?: string;
  editado_por?: string;
  editado_en?: string;
  /** Fecha del último mantenimiento registrado en la app (YYYY-MM-DD). */
  ultimo_mant?: string;
};

export type Datos = {
  generado: string;
  corte: string;
  fuentes: string[];
  leidos: Record<string, number>;
  contable_total: number;
  contable_baja: number;
  contable_enlazados: number;
  repetidos: { codigo: string; se_conserva: string | null; motivo: string }[];
  equipos: Equipo[];
  motivo?: string;
};

export const ESTADOS: Record<string, string> = {
  OPERATIVO: "Operativo",
  "OPERATIVO CON OBSERVACION": "Con observación",
  INOPERATIVO: "Inoperativo",
  "": "Sin informe",
};
export const ESTADO_CODIGO: Record<string, string> = Object.fromEntries(Object.entries(ESTADOS).map(([k, v]) => [v, k]));
export const serieMala = (s?: string) => !s || /^(ilegible|-+|n\/?a|s\/?n|0)$/i.test(s.trim());
/** Informe del Excel de depreciados: corresponde al mantenimiento de noviembre de 2025. */
export const FECHA_INFORME_EXCEL = "2025-11-15";
export const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
export const compacto = (s: string) => sinTildes(s).toUpperCase().replace(/[^A-Z0-9]/g, "");

const BOTON =
  "border border-line-strong rounded-md px-4 py-2 text-sm font-medium bg-white hover:bg-concrete-dim disabled:opacity-50";
const TARJETA = "bg-white border border-line rounded-lg";

/**
 * Inventario actual del campus, igual que lo muestra la página Inventario: el guardado en la app; si nunca se
 * guardó, el archivo consolidado (solo el campus principal) o un inventario vacío.
 */
export async function cargarInventarioActual(campus: string | undefined): Promise<Datos> {
  const r = await fetch("/api/inventario", { cache: "no-cache" });
  if (r.ok) return r.json();
  if (r.status !== 404) throw new Error("No se pudo cargar el inventario.");
  if (campus && campus !== CAMPUS_PRINCIPAL) {
    return { generado: new Date().toISOString(), corte: new Date().toISOString().slice(0, 10), fuentes: [], leidos: {},
      contable_total: 0, contable_baja: 0, contable_enlazados: 0, repetidos: [], equipos: [] };
  }
  const a = await fetch("/inventario-equipos.json");
  if (!a.ok) throw new Error("No se pudo cargar el inventario.");
  return a.json();
}

/* ───────── Cargar inventario desde Excel ───────── */

/**
 * Nombres de columna que se reconocen (sin importar tildes, mayúsculas ni signos). El primero de cada lista
 * es el de «Descargar Excel» y la plantilla; los demás, los de otros Excel (inventarios de proveedores,
 * del área contable…).
 */
/**
 * Categorías del Excel descargado (columna «Tipo de equipo») que agrupan varios sistemas: su «Detalle del tipo»
 * empieza con el sistema. En las demás («Tableros eléctricos», «Proyectores»…) la categoría es el sistema.
 */
export const CATEGORIAS_HVAC = ["Aire acondicionado", "Ventilación", "Extracción", "Presurizador", "Cortina de aire", "Damper"];

const COLUMNAS: Record<string, string[]> = {
  codigo: ["Código", "Cód. Equipo", "Codigo de equipo", "COD_ACTIVO", "Cod activo", "Cod", "Código del equipo", "Código patrimonial", "Código de activo",
    "Código de inventario", "Cod. inventario", "N° de inventario", "Nro inventario", "Código interno", "N° activo", "Activo fijo", "Placa", "Etiqueta"],
  sistema: ["Sistema"],
  tipo: ["Tipo", "Tipo equipo", "Tipo de equipo", "Tipo de equipo (Excel)", "Clase", "Categoría", "Familia"],
  subtipo: ["Subtipo", "Sub tipo"],
  nombre: ["Equipo", "Nombre equipo", "Nombre de equipo", "Nombre", "Descripción", "Equipos", "Nombre del equipo", "Descripción del equipo",
    "Descripción del bien", "Descripción del activo", "Denominación", "Activo", "Bien", "Artículo"],
  pabellon: ["Pabellón", "Edificio / Pabellón", "Edificio", "Torre", "Bloque"],
  piso: ["Piso", "Nivel"],
  ubicacion: ["Ubicación", "Ambiente", "Area", "Lugar", "Ubicación del equipo", "Área / ambiente", "Ubicación física", "Dependencia",
    "Oficina", "Aula", "Sala", "Local", "Ambiente / área", "Zona"],
  marca: ["Marca", "Fabricante"],
  modelo: ["Modelo", "Mod."],
  serie: ["N° Serie", "Serie", "Nro serie", "Numero de serie", "N° de serie", "Nº Serie", "No. Serie", "S/N", "Serial", "N/S", "Número de serie"],
  capacidad: ["Capacidad"],
  anio: ["Año", "Año de fabricación", "Año (fabricación o ingreso)"],
  vida_util: ["Vida útil (meses)"],
  meses_uso: ["Meses de uso", "Meses de uso al corte"],
  meses_excedidos: ["Meses excedidos"],
  estado: ["Estado", "Estado en mantenimiento"],
  alerta: ["Alerta", "Alerta del informe"],
  informe: ["Informe de mantenimiento"],
  observaciones: ["Observaciones", "Observaciones del mantenimiento"],
  precio: ["Precio S/ (contable)", "Precio", "Precio S/."],
  fecha_ingreso: ["Fecha de ingreso", "Fecha Ing."],
  ultimo_mant: ["Último mantenimiento"],
  fuentes: ["Fuentes"],
};
const normCab = (s: string) => sinTildes(String(s)).toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Columnas de la plantilla (las mismas de «Descargar Excel», sin las calculadas). */
const PLANTILLA = ["Código", "Sistema", "Tipo", "Subtipo", "Equipo", "Pabellón", "Piso", "Ubicación", "Marca", "Modelo",
  "N° Serie", "Capacidad", "Año", "Vida útil (meses)", "Estado", "Alerta", "Informe de mantenimiento", "Observaciones"];

/** Nombres de sistema y de marca escritos de otra forma → los unificados del inventario. */
const SISTEMAS_ALIAS: Record<string, string> = {
  AAAGUAHELADA: "Agua helada", AGUAHELADA: "Agua helada", EDEEXPANSIONDIRECTA: "Expansión directa", EXPANSIONDIRECTA: "Expansión directa",
  VENTILACIONMECANICA: "Ventilación mecánica", EXTRACTORDEMONOXIDOYJETFAN: "Monóxido y jetfan", MONOXIDOYJETFAN: "Monóxido y jetfan",
  CORTINASDEAIRE: "Cortinas de aire", EQUIPODEPRESURIZACION: "Presurización", PRESURIZACION: "Presurización",
};
const MARCAS_ALIAS: Record<string, string> = { SP: "SOLER & PALAU", SOLE: "SOLER & PALAU", SOLERPALAU: "SOLER & PALAU", FIRSTCO: "FIRST CO.", MCQUAY: "MC QUAY" };
const normSistema = (v: string) => SISTEMAS_ALIAS[normCab(v)] ?? v.trim();
function normMarca(v: string): string {
  const t = v.trim().replace(/[ .]+$/, "").toUpperCase();
  if (!t || /^(ILEGIBLE|-+|N\/?A|S\/?N)$/.test(t)) return "";
  return MARCAS_ALIAS[normCab(t)] ?? t;
}
const sinValor = (v: string) => (/^(ILEGIBLE|-+|N\/?A|S\/?N|0)$/i.test(v.trim()) ? "" : v.trim());

function normPabellon(v: string): string {
  const m = /^(?:PAB(?:ELLON)?\.?\s*)?([A-Z])$/i.exec(sinTildes(v).trim());
  return m ? `Pabellón ${m[1].toUpperCase()}` : v.trim();
}
function normPiso(v: string): string {
  const t = sinTildes(v).toUpperCase().replace(/\s+/g, " ").trim();
  let m = /^(?:PISO\s*)?(\d{1,2})$/.exec(t);
  if (m) return `Piso ${Number(m[1])}`;
  m = /^(?:SOTANO|S)\s*-?\s*(\d)$/.exec(t);
  if (m) return `Sótano ${Number(m[1])}`;
  if (t.startsWith("AZOTEA")) return "Azotea";
  return v.trim();
}

/**
 * Equipos de una tabla (filas de un Excel, de una tabla de Word o de un PDF). La fila de encabezado es la
 * primera con una columna de código o de equipo, y una de ubicación. null si la tabla no es de equipos.
 */
/**
 * Equipos de una tabla. Con `todo` (hojas de cálculo) no se deja ninguna fila con datos: las columnas no
 * reconocidas se guardan en Observaciones («[OTROS DATOS] Columna: valor») y una hoja sin encabezados
 * reconocidos se carga igual, marcada «[REVISAR]».
 */
export function equiposDeFilas(
  filas: unknown[][],
  fuente: string,
  todo = false,
  // Cargar también hojas sin encabezados reconocidos (solo con «Elegir archivos de Excel»: en una carpeta entrarían
  // actas, cronogramas y listas que no son inventario).
  permitirGenerica = todo,
): { equipos: Equipo[]; repetidos: number; columnas: string[]; notas: number; generica: boolean } | null {
  const alias = Object.fromEntries(Object.entries(COLUMNAS).map(([k, v]) => [k, v.map(normCab)]));
  // Fila de encabezado: la primera que tiene una columna de código o de equipo, y una de ubicación.
  // Los nombres de columna se buscan en orden de prioridad: con «Tipo de equipo» y «Tipo» en la misma hoja, «Tipo»
  // es el tipo.
  const exacto = (r: unknown[], k: string) => {
    const celdas = r.map((c) => normCab(String(c ?? "")));
    for (const a of alias[k]) {
      const i = celdas.indexOf(a);
      if (i >= 0) return i;
    }
    return -1;
  };
  // Si no está exacto: la celda empieza con un nombre de columna conocido de 5 letras o más («UBICACIÓN ACTUAL»),
  // en una columna que no sea ya de otro dato.
  const buscar = (r: unknown[], k: string) => {
    const i = exacto(r, k);
    if (i >= 0) return i;
    const ocupadas = new Set(Object.keys(COLUMNAS).filter((o) => o !== k).map((o) => exacto(r, o)));
    return r.findIndex((c, j) => !ocupadas.has(j) && alias[k].some((a) => a.length >= 5 && normCab(String(c)).startsWith(a) && normCab(String(c)).length <= a.length + 14));
  };
  // Encabezado: una columna de código o de equipo, y además ubicación, serie, modelo o (con código) marca.
  // Sin código ni equipo también vale un detalle por equipo: ubicación y dos de serie, marca o modelo
  // («UBICACIÓN DEL EQUIPO | SERIE DEL EQUIPO | MARCA DEL EQUIPO | MODELO DEL EQUIPO»).
  // El encabezado se busca en las primeras 60 filas (en hojas enormes, buscarlo en todas congela la página).
  const inicio = filas.slice(0, 60);
  let iCab = inicio.findIndex((r) => {
    const cod = buscar(r, "codigo") >= 0;
    const propios = ["serie", "marca", "modelo"].filter((k) => buscar(r, k) >= 0).length;
    if (!cod && buscar(r, "nombre") < 0) return buscar(r, "ubicacion") >= 0 && propios >= 2;
    return buscar(r, "ubicacion") >= 0 || buscar(r, "serie") >= 0 || buscar(r, "modelo") >= 0 || (cod && buscar(r, "marca") >= 0);
  });
  const texto = (c: unknown) => String(c instanceof Date ? c.toISOString().slice(0, 10) : c ?? "").replace(/\s+/g, " ").trim();
  const llenas = (r: unknown[]) => r.filter((c) => texto(c)).length;
  let generica = false;
  let idx: Record<string, number> = {};
  if (iCab >= 0) {
    idx = Object.fromEntries(Object.keys(COLUMNAS).map((k) => [k, buscar(filas[iCab], k)]));
    // «Nombre» o «Descripción» con solo un lugar (p. ej. una lista de personas por área) no es un inventario:
    // hace falta algún dato propio de equipos. En una hoja de cálculo se carga igual, marcada para revisar.
    const generico = idx.codigo < 0 && ["NOMBRE", "DESCRIPCION"].includes(normCab(String(filas[iCab][idx.nombre] ?? "")));
    if (generico && !["marca", "modelo", "serie", "tipo", "subtipo", "sistema", "capacidad", "anio", "estado"].some((k) => idx[k] >= 0)) {
      if (!permitirGenerica) return null;
      generica = true;
    }
  } else {
    if (!permitirGenerica) return null;
    // Sin encabezado reconocido: la primera fila con dos o más textos es el encabezado y cada fila con datos, un equipo.
    iCab = inicio.findIndex((r) => r.filter((c) => texto(c) && Number.isNaN(Number(texto(c)))).length >= 2);
    if (iCab < 0 || !filas.slice(iCab + 1).some((r) => llenas(r) >= 2)) return null;
    generica = true;
    idx = Object.fromEntries(Object.keys(COLUMNAS).map((k) => [k, buscar(filas[iCab], k)]));
  }
  const cab = filas[iCab];
  const NUMERACION = /^(N|NO|NRO|NUM|NUMERO|ITEM|ITEMS|CORRELATIVO|ORDEN)$/;
  // Sin columna de equipo ni código: se usa como nombre la columna con más textos.
  if (idx.nombre < 0 && idx.codigo < 0 && generica) {
    const usadas = new Set(Object.values(idx));
    let mejor = -1;
    let max = 0;
    for (let j = 0; j < cab.length; j++) {
      if (usadas.has(j) || NUMERACION.test(normCab(texto(cab[j])))) continue;
      const n = filas.slice(iCab + 1).filter((r) => texto(r[j]) && Number.isNaN(Number(texto(r[j])))).length;
      if (n > max) [mejor, max] = [j, n];
    }
    idx.nombre = mejor;
  }
  // Columnas que no son de la app: su dato va a Observaciones para no perder nada.
  const mapeadas = new Set(Object.values(idx).filter((j) => j >= 0));
  // «Detalle del tipo» y la categoría «Tipo de equipo» del Excel descargado: se leen con el tipo (o, si vienen
  // Sistema, Tipo y Subtipo ocultos, sobran): no van a Observaciones.
  for (const j of cab.flatMap((c, k) => (["DETALLEDELTIPO", "TIPODEEQUIPO"].includes(normCab(texto(c))) ? [k] : []))) mapeadas.add(j);
  const extras = todo
    ? cab.map((c, j) => [j, texto(c) || `Columna ${j + 1}`] as const).filter(([j, t]) => !mapeadas.has(j) && !NUMERACION.test(normCab(t)))
    : [];
  const ancho = Math.min(MAX_COLUMNAS, filas.slice(iCab + 1, iCab + 200).reduce((m, r) => Math.max(m, r.length), cab.length));
  if (todo) for (let j = cab.length; j < ancho; j++) if (!mapeadas.has(j)) extras.push([j, `Columna ${j + 1}`]);
  const txt = (r: unknown[], k: string) => {
    const v = idx[k] >= 0 ? r[idx[k]] : "";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v ?? "").replace(/\s+/g, " ").trim();
  };
  const largo = (r: unknown[], k: string) => (idx[k] >= 0 ? String(r[idx[k]] ?? "").trim() : "");
  const num = (r: unknown[], k: string) => {
    const v = txt(r, k).replace(",", ".");
    return v && !Number.isNaN(Number(v)) ? Number(v) : null;
  };
  const fechaDe = (r: unknown[], k: string) => (/^\d{4}-\d{2}-\d{2}/.test(txt(r, k)) ? txt(r, k).slice(0, 10) : null);
  // Sin columna de equipo: el tipo de equipo se deduce de las demás columnas (horas de lámpara → proyector).
  const cabTexto = normCab(filas[iCab].map((c) => String(c ?? "")).join(" "));
  const tipoDeducido = idx.nombre >= 0 ? "" : (
    [[/LAMPARA|LUMEN|PROYECC/, "PROYECTOR"], [/TONER|IMPRESION|PAGINAS/, "IMPRESORA"], [/BTU|REFRIGERANTE|FRIGORIA/, "AIRE ACONDICIONADO"],
     [/PULGADA|PANTALLA/, "PANTALLA"], [/PROCESADOR|RAM|DISCODURO/, "COMPUTADORA"], [/KVA|BATERIA/, "UPS"]] as [RegExp, string][]
  ).find(([re]) => re.test(cabTexto))?.[1] ?? "";
  // «Tipo de equipo» unificado del Excel descargado de la app («Agua helada · FAN COIL»), sin columna Sistema:
  // sistema · tipo · subtipo.
  // Con «Detalle del tipo»: «Tipo de equipo» es la categoría («Aire acondicionado») y el detalle trae el sistema
  // (si la categoría agrupa varios) y luego el tipo y el subtipo.
  const tipoUnificado = idx.sistema < 0 && idx.tipo >= 0 && normCab(texto(filas[iCab][idx.tipo])) === "TIPODEEQUIPO";
  const iDetalle = cab.findIndex((c) => normCab(texto(c)) === "DETALLEDELTIPO");
  const tipoDeFila = (r: unknown[]) => {
    if (!tipoUnificado) return { sistema: normSistema(txt(r, "sistema")), tipo: txt(r, "tipo"), subtipo: txt(r, "subtipo") };
    const partir = (v: string) => (v ? v.split(/\s+·\s+/) : []);
    if (iDetalle >= 0) {
      const cat = txt(r, "tipo");
      const det = partir(texto(r[iDetalle]));
      const [s = cat, t = "", ...sub] = CATEGORIAS_HVAC.includes(cat) ? det : [cat, ...det];
      return { sistema: normSistema(s), tipo: t, subtipo: sub.join(" · ") };
    }
    const [s = "", t = "", ...sub] = partir(txt(r, "tipo"));
    return { sistema: normSistema(s), tipo: t, subtipo: idx.subtipo >= 0 ? txt(r, "subtipo") : sub.join(" · ") };
  };
  const equipos: Equipo[] = [];
  const vistos = new Set<string>();
  let repetidos = 0;
  let notas = 0;
  const cabNorm = cab.map((c) => normCab(texto(c)));
  for (const r of filas.slice(iCab + 1)) {
    let codigo = txt(r, "codigo");
    if (/^\d{1,8}$/.test(codigo)) codigo = codigo.padStart(8, "0"); // 7674 → 00007674 (Excel quita los ceros)
    const n = llenas(r);
    if (!n) continue;
    // Encabezado repetido (al cambiar de página) o fila de total.
    if (r.every((c, j) => !texto(c) || normCab(texto(c)) === cabNorm[j]) || /^(SUB)?TOTAL/.test(normCab(texto(r.find((c) => texto(c)))))) {
      notas++;
      continue;
    }
    // Una sola celda con dato y sin código: un título de sección o una nota («PISO 2»), no un equipo.
    if (!codigo && n < 2) {
      notas++;
      continue;
    }
    const ubicacion = txt(r, "ubicacion");
    const otros = extras.map(([j, t]) => [t, texto(r[j])] as const).filter(([, v]) => v);
    const nombre =
      txt(r, "nombre") ||
      (idx.nombre < 0 && (ubicacion || txt(r, "serie") || txt(r, "modelo"))
        ? txt(r, "tipo") || txt(r, "subtipo") || tipoDeducido || ["EQUIPO", txt(r, "marca"), txt(r, "modelo")].filter(Boolean).join(" ")
        : "") ||
      (todo ? txt(r, "tipo") || txt(r, "subtipo") || tipoDeducido || otros.find(([, v]) => Number.isNaN(Number(v)))?.[1] || "EQUIPO SIN NOMBRE" : "");
    if (!codigo && !nombre && !ubicacion) continue;
    const serie = txt(r, "serie");
    const llaveSerie = serieMala(serie) ? "" : `${compacto(serie)}|${txt(r, "marca").toUpperCase()}|${txt(r, "modelo").toUpperCase()}`;
    // Repetido dentro del Excel: el mismo código, la misma serie, o una fila SIN código idéntica a otra en todo.
    // Dos equipos iguales en el mismo ambiente sin código ni serie (3 fan coils en un aula) son equipos distintos.
    const llave = codigo ? `c:${codigo}` : `f:${compacto(r.map(texto).join("|"))}`;
    if (vistos.has(llave) || (!codigo && llaveSerie && vistos.has(`s:${llaveSerie}`))) {
      repetidos++;
      continue;
    }
    vistos.add(llave);
    if (llaveSerie) vistos.add(`s:${llaveSerie}`);
    const estadoTxt = txt(r, "estado");
    const um = fechaDe(r, "ultimo_mant");
    equipos.push({
      codigo, nombre, ubicacion, serie: sinValor(serie),
      ...tipoDeFila(r),
      pabellon: normPabellon(txt(r, "pabellon")), piso: normPiso(txt(r, "piso")), marca: normMarca(txt(r, "marca")), modelo: sinValor(txt(r, "modelo")),
      capacidad: txt(r, "capacidad"), anio: num(r, "anio"), vida_util: num(r, "vida_util"),
      meses_uso: num(r, "meses_uso"), meses_excedidos: num(r, "meses_excedidos"),
      estado: ESTADO_CODIGO[estadoTxt] ?? (estadoTxt ? sinTildes(estadoTxt).toUpperCase() : ""),
      alerta: txt(r, "alerta"), informe: txt(r, "informe"),
      observaciones: [
        generica ? "[REVISAR] Fila de una hoja sin columnas de equipo reconocidas." : "",
        largo(r, "observaciones").replace(/ · /g, "\n"),
        otros.length ? `[OTROS DATOS] ${otros.map(([t, v]) => `${t}: ${v}`).join(" · ")}` : "",
      ].filter(Boolean).join("\n"),
      precio: num(r, "precio"),
      fecha_ingreso: fechaDe(r, "fecha_ingreso"),
      ...(um && um !== FECHA_INFORME_EXCEL ? { ultimo_mant: um } : {}),
      fuentes: txt(r, "fuentes") ? txt(r, "fuentes").split(/,\s*/) : [fuente],
    });
  }
  const columnas = Object.keys(COLUMNAS).filter((k) => idx[k] >= 0).map((k) => COLUMNAS[k][0]);
  return { equipos, repetidos, columnas, notas, generica };
}

/**
 * Cargar inventario (administradores): la plantilla para llenar a mano y la carga de archivos o de una
 * carpeta completa (ver CargarCarpeta). Se reconocen columnas con otros nombres (ver COLUMNAS) y pabellón
 * y piso escritos de otra forma. Solo se agregan los equipos que no están en el inventario.
 */
export function SubirExcel({ actual, alGuardar }: { actual: Datos; alGuardar: (d: Datos) => void }) {
  function plantilla() {
    descargarExcelInventario(
      PLANTILLA.map((t) => ({ titulo: t, ancho: t === "Observaciones" ? 50 : t === "Ubicación" || t === "Equipo" ? 28 : 16 })),
      [["00099001", "Bombas", "Sumergible", "Desagüe", "ELECTROBOMBA SUMERGIBLE 1", "Pabellón B", "Sótano 3", "POZO SÉPTICO",
        "PEDROLLO", "VXm 10/35", "SN-12345", "1 HP", 2019, 120, "Operativo", "", "", "Fila de ejemplo: bórrala y escribe tus equipos"]],
      { titulo: "PLANTILLA – CARGA DE EQUIPOS AL INVENTARIO", detalle: "Código, Equipo y Ubicación son los datos clave. Estado: Operativo, Con observación, Inoperativo o vacío." },
      "plantilla-inventario"
    );
  }
  return (
    <section id="cargar-inventario" className={`${TARJETA} px-4 py-3 scroll-mt-40`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold text-sm">Cargar equipos</h2>
          <p className="text-xs text-ink-soft mt-0.5 max-w-2xl">
            Sirve la plantilla, el Excel de «Descargar Excel» u otro inventario: se reconocen columnas como Código / Cód. Equipo / N° de
            inventario, Equipo / Descripción, Ubicación / Ambiente / Oficina, Pabellón, Piso, Marca, Modelo, Serie, Sistema, Tipo, Estado y
            Observaciones, aunque estén escritas de otra forma. Los equipos que ya están en el inventario no se vuelven a agregar.
          </p>
        </div>
        <button type="button" onClick={plantilla} className={BOTON}>Descargar plantilla</button>
      </div>
      <CargarCarpeta actual={actual} alGuardar={alGuardar} />
    </section>
  );
}

/* ───────── Cargar una carpeta completa ───────── */

const MAX_PDF = 4 * 1024 * 1024; // lo que acepta el servidor por pedido: los PDF más grandes se parten
const MAX_ARCHIVO = 150 * 1024 * 1024;

type Tabla = { nombre: string; filas: unknown[][] };
/** Lo que se pudo sacar de un archivo: sus tablas y su texto, línea por línea. */
type Contenido = { tablas: Tabla[]; lineas: string[]; nota?: string };
type Archivo = { ruta: string; nombre: string; tam: number; datos: () => Promise<ArrayBuffer> };

type ResultadoArchivo = {
  carpeta: string;
  ruta: string;
  estado: "ok" | "sin" | "omitido" | "error";
  detalle: string;
  lineas: number;
  equipos: Equipo[];
  incluir: boolean;
};

const ext = (n: string) => (/\.([a-z0-9]+)$/i.exec(n)?.[1] ?? "").toLowerCase();
const HOJAS = new Set(["xlsx", "xlsm", "xlsb", "xls", "xltx", "xltm", "ods", "fods", "csv", "tsv", "dif", "sylk", "slk", "dbf", "prn", "numbers"]);
const TEXTO = new Set(["txt", "md", "log", "json", "xml", "ini", "cfg", "yaml", "yml", "sql", "tex", "vcf"]);
const HTML = new Set(["htm", "html", "xhtml", "mht", "mhtml"]);
const SIN_TEXTO: Record<string, string> = {
  imagen: "png jpg jpeg gif webp heic heif bmp tif tiff svg ico",
  "plano de AutoCAD o 3D": "dwg dxf dwf rvt skp ifc nwd step stp",
  video: "mp4 mov avi mkv wmv webm 3gp",
  audio: "mp3 wav m4a ogg aac wma opus",
  programa: "exe msi dll bat cmd apk dmg iso",
};
const tipoSinTexto = (e: string) => Object.entries(SIN_TEXTO).find(([, v]) => v.split(" ").includes(e))?.[0] ?? null;

/** Entradas de un archivo comprimido (.zip, .docx, .pptx, .odt…) con su contenido bajo demanda. */
/** Parte de un .zip: se lee entera o, para archivos grandes, como flujo que se descomprime de a poco. */
type ParteZip = (() => Promise<Uint8Array>) & { flujo: () => ReadableStream<Uint8Array> };
async function leerZip(buf: ArrayBuffer): Promise<Map<string, ParteZip>> {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let fin = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new Error("no es un archivo comprimido válido");
  const n = v.getUint16(fin + 10, true);
  let p = v.getUint32(fin + 16, true);
  const out = new Map<string, ParteZip>();
  for (let k = 0; k < n && p + 46 <= buf.byteLength && v.getUint32(p, true) === 0x02014b50; k++) {
    const metodo = v.getUint16(p + 10, true);
    const tam = v.getUint32(p + 20, true);
    const largoNombre = v.getUint16(p + 28, true);
    const largoExtra = v.getUint16(p + 30, true);
    const largoComent = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const utf8 = (v.getUint16(p + 8, true) & 0x800) !== 0;
    const bytesNombre = u8.subarray(p + 46, p + 46 + largoNombre);
    const nombre = utf8 ? new TextDecoder().decode(bytesNombre) : new TextDecoder("windows-1252").decode(bytesNombre);
    const crudo = () => {
      const ini = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      return u8.subarray(ini, ini + tam);
    };
    const flujo = () => {
      if (metodo !== 0 && metodo !== 8) throw new Error("compresión no soportada");
      const f = new Blob([crudo().slice()]).stream();
      return metodo === 0 ? f : f.pipeThrough(new DecompressionStream("deflate-raw"));
    };
    const leer = async () => (metodo === 0 ? crudo().slice() : new Uint8Array(await new Response(flujo()).arrayBuffer()));
    out.set(nombre, Object.assign(leer, { flujo }));
    p += 46 + largoNombre + largoExtra + largoComent;
  }
  return out;
}

const xmlDe = async (zip: Map<string, () => Promise<Uint8Array>>, nombre: string) => {
  const f = zip.get(nombre);
  return f ? new DOMParser().parseFromString(new TextDecoder().decode(await f()), "application/xml") : null;
};
const textoNodo = (n: Element, ns: string, etiqueta: string) =>
  [...n.getElementsByTagNameNS(ns, etiqueta)].map((x) => x.textContent ?? "").join("").replace(/\s+/g, " ").trim();

/** Cada fila de una tabla también como línea («Marca» | «YORK» → «Marca\tYORK»), para leer fichas en tablas de dos columnas. */
const filasComoLineas = (tablas: Tabla[]) => tablas.flatMap((t) => t.filas.map((r) => r.map((c) => String(c ?? "").trim()).filter(Boolean).join("\t")));

/** Filas con datos que se leen por hoja (un inventario no llega; más es una base de datos o un registro). */
const MAX_FILAS = 50000;
/** Columnas que se leen por hoja: más allá suele ser solo formato aplicado a la hoja entera. */
const MAX_COLUMNAS = 300;

/** Le da un respiro al navegador si ya se trabajó más de 40 ms seguidos (así la página no se congela). */
let ultimoRespiro = 0;
async function respirar() {
  const ahora = performance.now();
  if (ahora - ultimoRespiro < 40) return;
  await new Promise((ok) => setTimeout(ok, 0));
  ultimoRespiro = performance.now();
}

const ENTIDADES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const desescapar = (t: string) =>
  t.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTIDADES[e.toLowerCase()],
  );
/** Texto de un <si> o <is>: la suma de sus <t>. */
const textoXml = (x: string) => desescapar([...x.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join(""));

/**
 * Recorre un XML grande a medida que se descomprime, sin cargarlo entero: entrega cada elemento completo que calce
 * con `patron` y descansa para que la página siga respondiendo. `cb` devuelve false para dejar de leer.
 */
async function recorrerXml(flujo: ReadableStream<Uint8Array>, patron: RegExp, cb: (m: RegExpExecArray) => boolean | void) {
  const lector = flujo.getReader();
  const dec = new TextDecoder();
  let resto = "";
  for (;;) {
    const { done, value } = await lector.read();
    resto += done ? dec.decode() : dec.decode(value, { stream: true });
    const re = new RegExp(patron.source, "g");
    let fin = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(resto))) {
      fin = re.lastIndex;
      if (cb(m) === false) {
        await lector.cancel().catch(() => {});
        return;
      }
    }
    // Lo que quedó sin cerrar pasa al siguiente trozo; si no hay ningún elemento abierto, se descarta.
    resto = resto.slice(fin);
    const abierto = resto.search(new RegExp(`<(?:\\w+:)?${patron.source.match(/\(\?:\\w\+:\)\?(\w+)/)?.[1] ?? "row"}\\b`));
    resto = abierto < 0 ? resto.slice(-200) : resto.slice(abierto);
    if (done) return;
    await respirar();
  }
}

/**
 * Excel moderno (.xlsx, .xlsm, .xltx, .xltm) leído directamente de su XML, fila por fila a medida que se descomprime.
 * Así no se congela la página con hojas que tienen formato hasta la fila 1 048 576, y se leen también los archivos
 * que guardan el texto dentro de cada celda («inlineStr») o con rutas absolutas.
 */
async function hojasXlsx(buf: ArrayBuffer): Promise<{ tablas: Tabla[]; nota?: string }> {
  const zip = await leerZip(buf);
  // Las rutas dentro del zip pueden venir con otra capitalización o con «/» al inicio.
  const partes = new Map([...zip.keys()].map((k) => [k.replace(/^\/+/, "").toLowerCase(), k]));
  const parte = (ruta: string) => zip.get(partes.get(ruta.replace(/^\/+/, "").toLowerCase()) ?? "");
  const textoDe = async (ruta: string) => {
    const f = parte(ruta);
    return f ? new TextDecoder().decode(await f()) : "";
  };
  const resolver = (base: string, destino: string) => {
    if (destino.startsWith("/")) return destino.slice(1);
    const out = base.split("/").slice(0, -1);
    for (const t of destino.split("/")) {
      if (t === "..") out.pop();
      else if (t && t !== ".") out.push(t);
    }
    return out.join("/");
  };
  const atributo = (x: string, n: string) => new RegExp(`(?:^|\\s)(?:\\w+:)?${n}="([^"]*)"`).exec(x)?.[1];
  const libro = await textoDe("xl/workbook.xml");
  if (!libro) throw new Error("libro de Excel sin xl/workbook.xml");
  const fecha1904 = /date1904="(1|true)"/.test(libro);
  const destino = new Map<string, string>();
  let compartidosRuta = "xl/sharedStrings.xml";
  let estilosRuta = "xl/styles.xml";
  for (const m of (await textoDe("xl/_rels/workbook.xml.rels")).matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
    const ruta = resolver("xl/workbook.xml", desescapar(atributo(m[1], "Target") ?? ""));
    destino.set(atributo(m[1], "Id") ?? "", ruta);
    const tipo = atributo(m[1], "Type") ?? "";
    if (/sharedStrings$/.test(tipo)) compartidosRuta = ruta;
    if (/styles$/.test(tipo)) estilosRuta = ruta;
  }
  // Textos compartidos (también por partes: pueden ser muchos).
  const compartidos: string[] = [];
  const sst = parte(compartidosRuta);
  if (sst) await recorrerXml(sst.flujo(), /<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/, (m) => void compartidos.push(m[1] ? textoXml(m[1]) : ""));
  // Formatos de fecha: los estilos cuyo formato es de fecha convierten el número de serie en «AAAA-MM-DD».
  const estilos = await textoDe(estilosRuta);
  const formatos = new Map([...estilos.matchAll(/<(?:\w+:)?numFmt\b([^>]*)\/?>/g)].map((m) => [Number(atributo(m[1], "numFmtId")), desescapar(atributo(m[1], "formatCode") ?? "")]));
  const esFecha = (id: number) =>
    (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58) ||
    /[dmyhs]/i.test((formatos.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "").replace(/General/gi, ""));
  const xfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(estilos)?.[1] ?? "";
  const estiloFecha = [...xfs.matchAll(/<(?:\w+:)?xf\b([^>]*)/g)].map((m) => esFecha(Number(atributo(m[1], "numFmtId") ?? 0)));
  const aFecha = (n: number) => {
    const d = new Date(Date.UTC(fecha1904 ? 1904 : 1899, fecha1904 ? 0 : 11, fecha1904 ? 1 : 30) + Math.round(n * 86400000));
    return Number.isNaN(d.getTime()) ? n : d.toISOString().slice(0, 10);
  };
  const col = (ref: string) => {
    const letras = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? "";
    let n = 0;
    for (const c of letras) n = n * 26 + c.charCodeAt(0) - 64;
    return n - 1;
  };
  const tablas: Tabla[] = [];
  const recortadas: string[] = [];
  const hojas = [...libro.matchAll(/<(?:\w+:)?sheet\b([^>]*)\/?>/g)];
  for (let h = 0; h < hojas.length; h++) {
    const nombre = desescapar(atributo(hojas[h][1], "name") ?? `Hoja${h + 1}`);
    const f = parte(destino.get(atributo(hojas[h][1], "id") ?? "") ?? `xl/worksheets/sheet${h + 1}.xml`);
    if (!f) continue;
    const filas: unknown[][] = [];
    await recorrerXml(f.flujo(), /<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/, (m) => {
      const cuerpo = m[1];
      // Filas solo con formato (sin <v> ni <is>): se saltan sin leerlas.
      if (!cuerpo || !/<(?:\w+:)?(?:v|is)\b/.test(cuerpo)) return;
      const valores: unknown[] = [];
      for (const c of cuerpo.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        if (!c[2]) continue;
        const ref = atributo(c[1], "r");
        const j = ref ? col(ref) : valores.length;
        if (j >= MAX_COLUMNAS) continue;
        const tipo = atributo(c[1], "t") ?? "n";
        const v = desescapar(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(c[2])?.[1] ?? "");
        let valor: unknown = "";
        if (tipo === "inlineStr") valor = textoXml(/<(?:\w+:)?is>([\s\S]*?)<\/(?:\w+:)?is>/.exec(c[2])?.[1] ?? "");
        else if (tipo === "s") valor = compartidos[Number(v)] ?? "";
        else if (tipo === "b") valor = v === "1" ? "VERDADERO" : "FALSO";
        else if (tipo === "n" && v !== "") valor = estiloFecha[Number(atributo(c[1], "s") ?? 0)] ? aFecha(Number(v)) : Number(v);
        else valor = v;
        while (valores.length < j) valores.push("");
        valores[j] = valor;
      }
      if (!valores.some((x) => String(x ?? "").trim())) return;
      filas.push(valores);
      if (filas.length >= MAX_FILAS) {
        recortadas.push(nombre);
        return false;
      }
    });
    tablas.push({ nombre, filas });
  }
  return { tablas, nota: recortadas.length ? `se leyeron las primeras ${MAX_FILAS} filas con datos de: ${recortadas.join(", ")}` : undefined };
}

/** Word (.docx): tablas y párrafos. */
async function contenidoWord(buf: ArrayBuffer): Promise<Contenido> {
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const zip = await leerZip(buf);
  const tablas: Tabla[] = [];
  const lineas: string[] = [];
  for (const parte of [...zip.keys()].filter((k) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(k))) {
    const xml = await xmlDe(zip, parte);
    if (!xml) continue;
    [...xml.getElementsByTagNameNS(W, "tbl")].forEach((t, k) =>
      tablas.push({
        nombre: `tabla ${tablas.length + k + 1}`,
        filas: [...t.getElementsByTagNameNS(W, "tr")].map((tr) => [...tr.getElementsByTagNameNS(W, "tc")].map((tc) => textoNodo(tc, W, "t"))),
      })
    );
    for (const p of xml.getElementsByTagNameNS(W, "p")) {
      // Párrafos con tabulaciones: cada tramo por separado («Marca:\tYORK»).
      const t = [...p.getElementsByTagNameNS(W, "*")]
        .map((x) => (x.localName === "t" ? x.textContent ?? "" : x.localName === "tab" ? "\t" : x.localName === "br" ? "\n" : ""))
        .join("");
      lineas.push(...t.split("\n"));
    }
  }
  return { tablas, lineas: [...lineas, ...filasComoLineas(tablas)] };
}

/** PowerPoint (.pptx): tablas y textos de cada diapositiva. */
async function contenidoPowerPoint(buf: ArrayBuffer): Promise<Contenido> {
  const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const zip = await leerZip(buf);
  const tablas: Tabla[] = [];
  const lineas: string[] = [];
  const diapos = [...zip.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
  for (const d of diapos) {
    const xml = await xmlDe(zip, d);
    if (!xml) continue;
    for (const t of xml.getElementsByTagNameNS(A, "tbl"))
      tablas.push({ nombre: `${d.replace(/^ppt\/slides\/|\.xml$/g, "")}`, filas: [...t.getElementsByTagNameNS(A, "tr")].map((tr) => [...tr.getElementsByTagNameNS(A, "tc")].map((tc) => textoNodo(tc, A, "t"))) });
    for (const p of xml.getElementsByTagNameNS(A, "p")) lineas.push(textoNodo(p, A, "t"));
  }
  return { tablas, lineas: [...lineas, ...filasComoLineas(tablas)] };
}

/** OpenDocument de texto o presentación (.odt, .odp): tablas y párrafos. */
async function contenidoOpenDocument(buf: ArrayBuffer): Promise<Contenido> {
  const T = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
  const X = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
  const xml = await xmlDe(await leerZip(buf), "content.xml");
  if (!xml) return { tablas: [], lineas: [] };
  const tablas = [...xml.getElementsByTagNameNS(T, "table")].map((t, k) => ({
    nombre: t.getAttributeNS(T, "name") || `tabla ${k + 1}`,
    filas: [...t.getElementsByTagNameNS(T, "table-row")].map((r) => [...r.getElementsByTagNameNS(T, "table-cell")].map((c) => (c.textContent ?? "").trim())),
  }));
  const lineas = [...xml.getElementsByTagNameNS(X, "p"), ...xml.getElementsByTagNameNS(X, "h")].map((p) => p.textContent ?? "");
  return { tablas, lineas: [...lineas, ...filasComoLineas(tablas)] };
}

/** Texto de un documento RTF (sin formato). */
function textoRtf(t: string): string[] {
  return t
    .replace(/\\par[d]?|\\line|\\row/g, "\n")
    .replace(/\\cell/g, "\t")
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode((Number(n) + 65536) % 65536))
    .replace(/\{\\\*[^{}]*\}|\\[a-z]+-?\d* ?|[{}]/gi, "")
    .split("\n");
}

/** Correo (.eml): el cuerpo en texto (y el HTML sin etiquetas). */
function textoCorreo(t: string): string[] {
  const qp = (x: string) => x.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return qp(t)
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "")
    .replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .split(/\r?\n/);
}

/**
 * Formatos binarios antiguos sin un lector propio (.doc, .ppt, .msg, .pub…): se recuperan los textos que
 * guardan (en UTF-16 y en 8 bits). En Word antiguo, el carácter 7 separa las celdas de una tabla.
 */
function textoDeBinario(buf: ArrayBuffer): Contenido {
  const u8 = new Uint8Array(buf);
  const trozos: string[] = [];
  let actual = "";
  const vale = (c: number) => c === 7 || c === 9 || c === 13 || (c >= 32 && c < 0xfffe && !(c >= 0x7f && c < 0xa0));
  for (let i = 0; i + 1 < u8.length; i += 2) {
    const c = u8[i] | (u8[i + 1] << 8);
    if (vale(c)) actual += String.fromCharCode(c);
    else {
      if (actual.replace(/[\x07\t\r ]/g, "").length >= 4) trozos.push(actual);
      actual = "";
    }
  }
  if (actual.length >= 4) trozos.push(actual);
  let ascii = "";
  for (const b of u8) {
    if (b === 7 || b === 9 || b === 13 || (b >= 32 && b < 127) || b >= 0xc0) ascii += String.fromCharCode(b);
    else {
      if (ascii.replace(/[\x07\t\r ]/g, "").length >= 6) trozos.push(ascii);
      ascii = "";
    }
  }
  const lineas: string[] = [];
  const filas: string[][] = [];
  for (const t of trozos)
    for (const l of t.split("\r")) {
      if (l.includes("\x07")) filas.push(l.split("\x07").map((x) => x.trim()).filter((x, k, a) => x || k < a.length - 1));
      else lineas.push(l);
    }
  return { tablas: filas.length ? [{ nombre: "tablas", filas }] : [], lineas, nota: "lectura aproximada (formato antiguo)" };
}

/** PDF: el servidor da cada línea con la posición de sus trozos; las columnas salen del encabezado. */
async function contenidoPdf(buf: ArrayBuffer, nombre: string): Promise<Contenido> {
  // Los PDF de más de 4 MB se parten por páginas en el navegador y se leen por partes.
  const partes: Blob[] = [];
  if (buf.byteLength <= MAX_PDF) partes.push(new Blob([buf], { type: "application/pdf" }));
  else {
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const total = doc.getPageCount();
    let porParte = Math.max(1, Math.floor((total * (MAX_PDF * 0.8)) / buf.byteLength));
    for (let ini = 0; ini < total; ) {
      const fin = Math.min(total, ini + porParte);
      const nuevo = await PDFDocument.create();
      (await nuevo.copyPages(doc, Array.from({ length: fin - ini }, (_, k) => ini + k))).forEach((pg) => nuevo.addPage(pg));
      const bytes = await nuevo.save();
      if (bytes.byteLength > MAX_PDF && fin - ini > 1) {
        porParte = Math.max(1, Math.floor((fin - ini) / 2));
        continue;
      }
      if (bytes.byteLength > MAX_PDF) throw new Error(`la página ${ini + 1} pesa más de 4 MB`);
      partes.push(new Blob([bytes as BlobPart], { type: "application/pdf" }));
      ini = fin;
    }
  }
  const paginas: { x: number; t: string }[][][] = [];
  let cid = false;
  for (const parte of partes) {
    const fd = new FormData();
    fd.append("file", parte, nombre);
    const r = await fetch("/api/documentos/leer?filas=1", { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || "no se pudo leer el PDF");
    paginas.push(...((d.data?.paginas ?? []) as { x: number; t: string }[][][]));
    cid ||= !!d.data?.fuentesCID;
  }
  const alias = new Set(Object.values(COLUMNAS).flat().map(normCab));
  const esCabecera = (l: { t: string }[]) => {
    const n = l.filter((c) => alias.has(normCab(c.t))).length;
    return n >= 3 || (n >= 2 && l.length <= 4);
  };
  const filas: string[][] = [];
  const lineas: string[] = [];
  let cols: number[] | null = null;
  for (const pg of paginas) {
    for (const l of pg) {
      lineas.push(l.map((c) => c.t).join("\t"));
      if (esCabecera(l)) {
        cols = l.map((c) => c.x);
        if (filas.length === 0) filas.push(l.map((c) => c.t));
        continue;
      }
      if (!cols) continue;
      const fila = new Array(cols.length).fill("");
      for (const c of l) {
        let k = 0;
        for (let i = 0; i < cols.length; i++) if (cols[i] <= c.x + 6) k = i;
        fila[k] = fila[k] ? `${fila[k]} ${c.t}` : c.t;
      }
      filas.push(fila);
    }
  }
  if (paginas.length === 0 || lineas.every((l) => !l.trim())) throw new Error("el PDF no tiene texto (puede ser escaneado)");
  return { tablas: filas.length ? [{ nombre: "", filas }] : [], lineas, nota: cid ? "algunas letras del PDF pueden leerse mal" : undefined };
}

/** Tablas y líneas de un archivo, según su tipo. null = no tiene texto que leer (imagen, video…). */
async function contenidoDe(a: Archivo): Promise<Contenido | null> {
  const e = ext(a.nombre);
  if (tipoSinTexto(e)) return null;
  const buf = await a.datos();
  if (HOJAS.has(e) || HTML.has(e)) {
    let tablas: Tabla[] = [];
    let nota: string | undefined;
    let leido = false;
    // Excel moderno: lector propio, por partes (no congela la página con hojas enormes).
    if (/^(xlsx|xlsm|xltx|xltm)$/.test(e)) {
      try {
        ({ tablas, nota } = await hojasXlsx(buf));
        leido = true;
      } catch {
        // Si el archivo no es un Excel moderno válido (p. ej. un .xls renombrado), se intenta con la librería.
      }
    }
    if (!leido) {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(buf, { type: "array", cellDates: true, dense: true, sheetRows: MAX_FILAS });
      tablas = wb.SheetNames.map((h) => {
        const ws = wb.Sheets[h];
        // Rango recortado a MAX_COLUMNAS columnas y sin filas vacías: con formato en toda la hoja, el rango llega a
        // XFD1048576 y rellenar cada celda vacía congela la página.
        if (ws["!ref"]) {
          const rango = XLSX.utils.decode_range(ws["!ref"]);
          rango.e.c = Math.min(rango.e.c, rango.s.c + MAX_COLUMNAS - 1);
          ws["!ref"] = XLSX.utils.encode_range(rango);
        }
        return { nombre: h, filas: XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", blankrows: false }) };
      });
    }
    // Cada fila también como línea: así se leen las fichas hechas en Excel («Marca» | «YORK»).
    return { tablas, nota, lineas: filasComoLineas(tablas.map((t) => ({ ...t, filas: t.filas.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c))) }))) };
  }
  if (e === "docx" || e === "docm" || e === "dotx") return contenidoWord(buf);
  if (e === "pptx" || e === "pptm" || e === "ppsx") return contenidoPowerPoint(buf);
  if (e === "odt" || e === "odp") return contenidoOpenDocument(buf);
  if (e === "pdf") return contenidoPdf(buf, a.nombre);
  const texto = () => {
    const u8 = new Uint8Array(buf);
    const utf16 = (u8[0] === 0xff && u8[1] === 0xfe) || (u8[0] === 0xfe && u8[1] === 0xff);
    const t = new TextDecoder(utf16 ? (u8[0] === 0xff ? "utf-16le" : "utf-16be") : "utf-8").decode(u8);
    return t.includes("�") && !utf16 ? new TextDecoder("windows-1252").decode(u8) : t;
  };
  if (e === "rtf") return { tablas: [], lineas: textoRtf(texto()) };
  if (e === "eml" || e === "mht") return { tablas: [], lineas: textoCorreo(texto()) };
  if (TEXTO.has(e)) return { tablas: [], lineas: texto().split(/\r?\n/) };
  // Cualquier otro: si parece texto, línea por línea; si no, los textos que guarde por dentro.
  const muestra = new Uint8Array(buf.slice(0, 4096));
  const binario = muestra.some((b) => b === 0) || muestra.filter((b) => b < 9 || (b > 13 && b < 32)).length > muestra.length * 0.05;
  return binario ? textoDeBinario(buf) : { tablas: [], lineas: texto().split(/\r?\n/) };
}

/** Etiquetas de una ficha de equipo («Marca: YORK», «N° de serie: …») → la columna que corresponde. */
const ETIQUETAS: Record<string, string> = (() => {
  const m: Record<string, string> = {};
  for (const [k, v] of Object.entries(COLUMNAS)) for (const a of v) m[normCab(a)] = k;
  Object.assign(m, {
    CODIGODELEQUIPO: "codigo", CODIGOEQUIPO: "codigo", CODEQUIPO: "codigo", CODIGOPATRIMONIAL: "codigo", CODIGODEACTIVO: "codigo",
    EQUIPO: "nombre", NOMBREDELEQUIPO: "nombre", DESCRIPCIONDELEQUIPO: "nombre",
    UBICACIONDELEQUIPO: "ubicacion", AMBIENTE: "ubicacion", LOCAL: "ubicacion", AREA: "ubicacion",
    NSERIE: "serie", NDESERIE: "serie", NUMERODESERIE: "serie", NRODESERIE: "serie", SERIAL: "serie", SN: "serie",
    MARCA: "marca", MODELO: "modelo", CAPACIDAD: "capacidad", PABELLON: "pabellon", PISO: "piso", NIVEL: "piso",
    TIPODEEQUIPO: "tipo", SISTEMA: "sistema", ESTADO: "estado", ESTADODELEQUIPO: "estado", ANODEFABRICACION: "anio",
  });
  return m;
})();

/**
 * Equipos escritos como fichas, línea por línea: «Equipo: UC SPLIT · Marca: YORK · Serie: …». Cada línea
 * se parte en tramos (por tabulación, «|», «;» o dos espacios) y cada tramo «etiqueta: valor» (o una celda
 * con la etiqueta y la siguiente con el valor) llena un dato; cuando un dato se repite empieza otro equipo.
 */
function equiposDeLineas(lineas: string[], fuente: string): Equipo[] {
  const registros: Record<string, string>[] = [];
  let actual: Record<string, string> = {};
  let generico = false; // el nombre vino de «Nombre:» o «Descripción:» (puede ser una persona o una tarea)
  const cerrar = () => {
    const propio = actual.codigo || actual.marca || actual.serie || actual.modelo;
    if ((actual.codigo || actual.nombre) && (propio || (actual.ubicacion && !generico))) registros.push(actual);
    actual = {};
    generico = false;
  };
  for (const linea of lineas) {
    const tramos = linea.split(/\t|\s{2,}|\s\|\s|;\s/).map((x) => x.trim()).filter(Boolean);
    for (let i = 0; i < tramos.length; i++) {
      let clave = "";
      let valor = "";
      let etiqueta = "";
      const m = /^([^:=]{2,40}?)\s*[:=]\s*(.*)$/.exec(tramos[i]);
      if (m && ETIQUETAS[normCab(m[1])]) {
        etiqueta = m[1];
        clave = ETIQUETAS[normCab(m[1])];
        valor = m[2].trim();
        if (!valor && tramos[i + 1] && !ETIQUETAS[normCab(tramos[i + 1].replace(/:.*$/, ""))]) valor = tramos[++i];
      } else if (ETIQUETAS[normCab(tramos[i])] && tramos[i + 1] && !ETIQUETAS[normCab(tramos[i + 1].replace(/:.*$/, ""))]) {
        // Tabla de dos columnas: «Marca» | «YORK».
        etiqueta = tramos[i];
        clave = ETIQUETAS[normCab(tramos[i])];
        valor = tramos[++i];
      }
      if (!clave || !valor || valor.length > 120) continue;
      if (actual[clave]) cerrar();
      actual[clave] = valor;
      if (clave === "nombre") generico = ["NOMBRE", "DESCRIPCION"].includes(normCab(etiqueta));
    }
  }
  cerrar();
  if (!registros.length) return [];
  const claves = Object.keys(COLUMNAS);
  const filas: unknown[][] = [claves.map((k) => COLUMNAS[k][0]), ...registros.map((r) => claves.map((k) => r[k] ?? ""))];
  return equiposDeFilas(filas, fuente)?.equipos ?? [];
}

/** Archivos de un .zip como si fueran una subcarpeta más. */
async function archivosDeZip(a: Archivo): Promise<Archivo[]> {
  const zip = await leerZip(await a.datos());
  return [...zip.entries()]
    .filter(([n]) => !n.endsWith("/"))
    .map(([n, f]) => ({
      ruta: `${a.ruta}/${n}`,
      nombre: n.split("/").pop() ?? n,
      tam: 0,
      datos: async () => {
        const u = await f();
        return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
      },
    }));
}

/* ───────── Cuadro de aforos ───────── */

/** Un ambiente del cuadro de aforos. `noSuma`: marcado (*) en el cuadro, no se suma al aforo del local. */
export type AmbienteAforo = {
  ambiente: string;
  /** Ambiente al que pertenece una fila «Docente» (va debajo del aula). */
  de?: string;
  area: number | null;
  indice: string;
  porArea: number | null;
  porMobiliario: number | null;
  aforo: number | null;
  noSuma: boolean;
  norma: string;
};
export type NivelAforo = { nombre: string; subtotal: number | null; ambientes: AmbienteAforo[] };
export type PabellonAforo = { nombre: string; total: number | null; fecha: string; niveles: NivelAforo[]; notas: string[] };
export type Aforo = { archivo: string; total: number; pabellones: PabellonAforo[]; cargado?: string };

/** Tablas (hojas) de un archivo de Excel, con el mismo lector de la carga de inventario. */
export async function tablasDeArchivo(f: File): Promise<{ nombre: string; filas: unknown[][] }[]> {
  const c = await contenidoDe({ ruta: f.name, nombre: f.name, tam: f.size, datos: () => f.arrayBuffer() });
  return c?.tablas ?? [];
}

/**
 * Lee un cuadro de aforos (una hoja por pabellón): «PABELLÓN A», el encabezado «Ambiente | Área m2 | Índice de
 * ocupación | aforo por (m2/pers. · mobiliario) | aforo elegido | parcial | subtotal | norma», filas «AFORO 1º PISO»
 * con su subtotal, los ambientes y «AFORO TOTAL (A)». Un valor con (*) no suma al total del local.
 */
export function aforoDeTablas(tablas: { nombre: string; filas: unknown[][] }[], archivo: string): Aforo | null {
  const tx = (c: unknown) => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? "")).replace(/\s+/g, " ").trim();
  const nm = (c: unknown) => {
    const t = tx(c).replace(/\(\*\)/g, "").trim().replace(",", ".");
    return t && !Number.isNaN(Number(t)) ? Number(t) : null;
  };
  const pabellones: PabellonAforo[] = [];
  for (const t of tablas) {
    const filas = t.filas.map((r) => (Array.isArray(r) ? r : []));
    const iCab = filas.findIndex((r) => r.some((c) => normCab(tx(c)) === "AMBIENTE") && r.some((c) => normCab(tx(c)).includes("AFORO")));
    if (iCab < 0) continue;
    const cab = filas[iCab].map((c) => normCab(tx(c)));
    const sub = (filas[iCab + 1] ?? []).map((c) => normCab(tx(c)));
    const col = (re: RegExp, en = cab) => en.findIndex((c) => re.test(c));
    const C = {
      ambiente: col(/^AMBIENTE$/),
      area: col(/^AREA/),
      indice: col(/^INDICE/),
      porArea: col(/^M2PERS/, sub),
      porMobiliario: col(/^MOBILIARIO|ESTADISTICO/, sub),
      aforo: col(/ELEGIDO|MAYOR/),
      parcial: col(/^PARCIAL/),
      subtotal: col(/^SUBTOTAL/),
      norma: col(/^NORMA/),
    };
    if (C.porArea < 0 && col(/^AFOROPOR/) >= 0) C.porArea = col(/^AFOROPOR/);
    let nombre = t.nombre;
    let fecha = "";
    for (const r of filas.slice(0, iCab)) {
      for (const c of r) {
        const m = /^PABELL[OÓ]N\s+(.+)$/i.exec(tx(c));
        if (m) nombre = `Pabellón ${m[1].trim()}`;
        if (!fecha && (c instanceof Date || /^\d{4}-\d{2}-\d{2}$/.test(tx(c)))) fecha = tx(c);
      }
    }
    const pab: PabellonAforo = { nombre, total: null, fecha, niveles: [], notas: [] };
    let nivel: NivelAforo | null = null;
    let ultimo = "";
    let cerrado = false;
    for (const r of filas.slice(iCab + 1)) {
      const celdas = r.map(tx);
      const unido = normCab(celdas.join(" "));
      // «AFORO TOTAL (A):» (la nota «(*) … no se contabilizan para el aforo total …» no es el total).
      const k = celdas.findIndex((c) => /^AFORO\s+TOTAL/i.test(c));
      if (k >= 0 && pab.total === null) {
        pab.total = r.slice(k + 1).map(nm).find((v) => v !== null) ?? null;
        cerrado = true;
        continue;
      }
      const a = celdas[C.ambiente] ?? "";
      if (cerrado || /^\(\*\)|^SE CONSIDERA|^NOTA/i.test(a)) {
        if (/^\(\*\)|^SE CONSIDERA|^NOTA/i.test(a)) pab.notas.push(a);
        continue;
      }
      if (/^AFORO\b/i.test(a)) {
        nivel = { nombre: a.replace(/^AFORO\s*/i, "").replace(/\s+/g, " ").trim(), subtotal: C.subtotal >= 0 ? nm(r[C.subtotal]) : null, ambientes: [] };
        if (nivel.subtotal === null) nivel.subtotal = r.map(nm).find((v) => v !== null) ?? null;
        pab.niveles.push(nivel);
        continue;
      }
      if (!a || !nivel || /^M2PERS/.test(unido)) continue;
      const v = (j: number) => (j >= 0 ? r[j] : "");
      const aforo = nm(v(C.aforo)) ?? nm(v(C.parcial));
      if (aforo === null && nm(v(C.area)) === null) continue;
      const docente = /^DOCENTES?$/i.test(a);
      nivel.ambientes.push({
        ambiente: a,
        ...(docente && ultimo ? { de: ultimo } : {}),
        area: nm(v(C.area)),
        indice: tx(v(C.indice)),
        porArea: nm(v(C.porArea)) === null ? null : Math.floor(nm(v(C.porArea))! * 100) / 100,
        porMobiliario: nm(v(C.porMobiliario)),
        aforo,
        noSuma: /\(\*\)/.test(tx(v(C.aforo)) + tx(v(C.parcial))),
        norma: tx(v(C.norma)),
      });
      if (!docente) ultimo = a;
    }
    if (pab.niveles.length) {
      // Sin fila de total: la suma de los subtotales de cada piso.
      if (pab.total === null) pab.total = pab.niveles.reduce((s, n) => s + (n.subtotal ?? 0), 0);
      pabellones.push(pab);
    }
  }
  if (!pabellones.length) return null;
  return { archivo, total: pabellones.reduce((s, p) => s + (p.total ?? 0), 0), pabellones };
}

/**
 * Cargar una carpeta: entra carpeta por carpeta (subcarpetas y archivos .zip incluidos) y lee cada archivo
 * de cualquier tipo, línea por línea: tablas (Excel y similares —todas las hojas—, CSV, Word, PowerPoint,
 * OpenDocument, PDF, HTML) y fichas escritas como texto. Todo archivo queda en el resumen con lo que se
 * encontró o por qué no se pudo leer. Solo se agregan los equipos que no están en el inventario (mismo
 * código; o, sin código, misma serie+marca+modelo o mismo equipo y ubicación) ni se repiten entre archivos.
 */
export function CargarCarpeta({ actual, alGuardar }: { actual: Datos; alGuardar: (d: Datos) => void }) {
  const [resultados, setResultados] = useState<ResultadoArchivo[] | null>(null);
  const [progreso, setProgreso] = useState<{ i: number; n: number; carpeta: string; ruta: string } | null>(null);
  const [carpeta, setCarpeta] = useState("");
  const [msg, setMsg] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [verTodos, setVerTodos] = useState(false);
  // Qué hacer con lo leído: se pregunta apenas termina la lectura.
  const [modo, setModo] = useState<"agregar" | "reemplazar" | null>(null);
  const confirmar = useConfirmarEnLinea();

  async function leerCarpeta(lista: FileList, desdeExcel = false) {
    setMsg("");
    setResultados(null);
    setModo(null);
    const ruta = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const archivos: Archivo[] = [...lista].map((f) => ({ ruta: ruta(f), nombre: f.name, tam: f.size, datos: () => f.arrayBuffer() }));
    if (!archivos.length) {
      setMsg("La carpeta está vacía.");
      return;
    }
    setCarpeta(archivos[0].ruta.includes("/") ? archivos[0].ruta.split("/")[0] : `${archivos.length} archivo(s) seleccionado(s)`);
    // Carpeta por carpeta: primero los archivos de la carpeta principal, luego cada subcarpeta en orden.
    const dir = (r: string) => r.split("/").slice(0, -1).join("/");
    const cola = [...archivos].sort((a, b) => dir(a.ruta).localeCompare(dir(b.ruta), "es", { numeric: true }) || a.ruta.localeCompare(b.ruta, "es", { numeric: true }));
    const out: ResultadoArchivo[] = [];
    for (let i = 0; i < cola.length; i++) {
      // Se le da un respiro al navegador entre archivo y archivo: la página sigue respondiendo y la barra avanza.
      await new Promise((ok) => setTimeout(ok, 0));
      const a = cola[i];
      const carpetaA = dir(a.ruta);
      setProgreso({ i: i + 1, n: cola.length, carpeta: carpetaA, ruta: a.ruta });
      const r: ResultadoArchivo = { carpeta: carpetaA, ruta: a.ruta, estado: "sin", detalle: "", lineas: 0, equipos: [], incluir: true };
      out.push(r);
      const e = ext(a.nombre);
      try {
        if (/^~\$/.test(a.nombre)) {
          r.estado = "omitido";
          r.detalle = "archivo temporal de Office (se crea al tener abierto el documento)";
          continue;
        }
        if (a.tam > MAX_ARCHIVO) {
          r.estado = "omitido";
          r.detalle = "pesa más de 150 MB";
          continue;
        }
        if (e === "zip") {
          // El .zip se abre y sus archivos entran a la cola como una subcarpeta más.
          const dentro = await archivosDeZip(a);
          cola.splice(i + 1, 0, ...dentro);
          r.estado = "omitido";
          r.detalle = `comprimido: ${dentro.length} archivo(s) adentro, revisados abajo`;
          continue;
        }
        if (/^(rar|7z|tar|gz)$/.test(e)) {
          r.estado = "omitido";
          r.detalle = `comprimido .${e}: descomprímelo en la carpeta para revisarlo`;
          continue;
        }
        const c = await contenidoDe(a);
        if (!c) {
          r.estado = "omitido";
          r.detalle = `${tipoSinTexto(e)}: no contiene texto que leer`;
          continue;
        }
        const llenaL = (l: string) => l.replace(/\t/g, "").trim();
        r.lineas = Math.max(c.lineas.filter(llenaL).length, c.tablas.reduce((s, t) => s + t.filas.filter((f) => f.some((x) => String(x ?? "").trim())).length, 0));
        const hoja = HOJAS.has(e);
        const deTablas = new Set<string>();
        const llaveT = (eq: Equipo) => (eq.codigo ? `c:${eq.codigo}` : `u:${compacto(eq.nombre + eq.ubicacion + (eq.serie ?? ""))}`);
        let repetidosArchivo = 0;
        let notasArchivo = 0;
        const revisar: string[] = [];
        // Hojas o tablas con datos cuyas columnas no se reconocieron: se muestran sus encabezados para corregirlos.
        const sinColumnas: string[] = [];
        const lineasDeTablas = new Set<string>();
        // En una hoja de cálculo se carga cada fila con datos, aunque las columnas no se reconozcan.
        const lecturas = c.tablas.map((t) => ({ t, res: equiposDeFilas(t.filas, t.nombre ? `${a.ruta} › ${t.nombre}` : a.ruta, hoja, hoja && desdeExcel) }));
        // Libro con una hoja de inventario completa (8 columnas o más de la app) y hojas de apoyo (validación,
        // resumen, cambios aplicados…): solo se cargan las hojas de inventario; las demás se listan.
        const completa = (r: (typeof lecturas)[number]["res"]) => !!r && !r.generica && r.columnas.length >= 8;
        const hayTodos = lecturas.some((l) => /^todos$/i.test(l.t.nombre.trim()) && completa(l.res));
        const deApoyo = lecturas.some((l) => completa(l.res))
          ? lecturas.filter((l) => (!completa(l.res) && l.res?.equipos.length) || (hayTodos && !/^todos$/i.test(l.t.nombre.trim()) && l.res?.equipos.length))
          : [];
        for (const { t, res } of lecturas) {
          if (deApoyo.some((l) => l.t === t)) {
            // Tampoco se leen sus filas como fichas.
            for (const l of filasComoLineas([t])) lineasDeTablas.add(l);
            continue;
          }
          const eqs = res?.equipos ?? [];
          for (const eq of eqs) {
            r.equipos.push(eq);
            deTablas.add(llaveT(eq));
          }
          repetidosArchivo += res?.repetidos ?? 0;
          notasArchivo += res?.notas ?? 0;
          if (res?.generica && eqs.length) revisar.push(t.nombre || "tabla");
          if (eqs.length) for (const l of filasComoLineas([t])) lineasDeTablas.add(l);
          const llenas = t.filas.filter((f) => f.some((x) => String(x ?? "").trim()));
          if (!eqs.length && llenas.length >= 2) {
            const cab = (llenas.find((f) => f.filter((x) => String(x ?? "").trim()).length >= 2) ?? llenas[0])
              .map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 6);
            sinColumnas.push(`${t.nombre || "tabla"} (${cab.join(", ")}${cab.length === 6 ? "…" : ""})`);
          }
        }
        // Fichas en texto («Marca: YORK»), sin volver a leer las filas de tablas ya cargadas.
        for (const eq of equiposDeLineas(c.lineas.filter((l) => !lineasDeTablas.has(l)), a.ruta)) {
          if (deTablas.has(llaveT(eq))) continue;
          deTablas.add(llaveT(eq));
          r.equipos.push(eq);
        }
        if (r.equipos.length) {
          r.estado = "ok";
          r.detalle = `${r.equipos.length} equipo${r.equipos.length === 1 ? "" : "s"} · ${r.lineas} fila(s) o línea(s) leída(s)`;
          if (repetidosArchivo) r.detalle += ` · ${repetidosArchivo} fila(s) repetida(s) dentro del archivo`;
          if (notasArchivo) r.detalle += ` · ${notasArchivo} título(s), total(es) o nota(s) de una sola celda`;
          if (revisar.length) r.detalle += ` · hojas sin columnas reconocidas, cargadas para revisar: ${revisar.slice(0, 4).join(", ")}`;
          if (deApoyo.length) {
            r.detalle += hayTodos
              ? ` · se cargó la hoja «Todos»; las hojas por sistema la repiten y no se cargaron (${deApoyo.length})`
              : ` · hojas de apoyo no cargadas: ${deApoyo.map((l) => l.t.nombre).slice(0, 8).join(", ")}`;
          }
          if (c.nota) r.detalle += ` · ${c.nota}`;
        } else {
          r.detalle = `${r.lineas} línea(s) leída(s), ningún equipo${c.nota ? ` · ${c.nota}` : ""}`;
        }
        if (sinColumnas.length) {
          r.detalle += ` · sin columna de equipo o código reconocida en: ${sinColumnas.slice(0, 4).join("; ")}${sinColumnas.length > 4 ? ` y ${sinColumnas.length - 4} más` : ""}`;
        }
      } catch (err) {
        r.estado = "error";
        r.detalle = err instanceof Error ? err.message : "no se pudo leer";
      }
    }
    setProgreso(null);
    setResultados(out);
  }

  // Equipos nuevos: ni en el inventario ni repetidos entre los archivos elegidos.
  const calculo = useMemo(() => {
    if (!resultados) return null;
    const llaveS = (e: Equipo) => (serieMala(e.serie) ? "" : `${compacto(e.serie ?? "")}|${(e.marca ?? "").toUpperCase()}|${(e.modelo ?? "").toUpperCase()}`);
    const llaveU = (e: Equipo) => compacto(e.nombre + e.ubicacion + (e.serie ?? ""));
    const codigosInv = new Set(actual.equipos.map((e) => e.codigo).filter(Boolean));
    const seriesInv = new Set(actual.equipos.map(llaveS).filter(Boolean));
    // Equipos sin código ni serie: se cuentan. Si el inventario ya tiene 2 «FAN COIL · AULA 101» y el archivo trae 3,
    // entra 1; y entre archivos vale el que más trae.
    const nombresInv = new Map<string, number>();
    for (const e of actual.equipos) nombresInv.set(llaveU(e), (nombresInv.get(llaveU(e)) ?? 0) + 1);
    const codigos = new Set<string>();
    const series = new Set<string>();
    const nombres = new Map<string, number>();
    const nuevos: Equipo[] = [];
    // Para reemplazar: todos los equipos de los archivos, sin repetir entre ellos.
    const unicos: Equipo[] = [];
    let enInventario = 0;
    let entreArchivos = 0;
    let total = 0;
    for (const r of resultados) {
      if (!r.incluir) continue;
      const enArchivo = new Map<string, number>();
      for (const e of r.equipos) {
        total++;
        const s = llaveS(e);
        const u = llaveU(e);
        const eq = { ...e, sistema: e.sistema || "Sin dato" };
        if (e.codigo || s) {
          if (e.codigo ? codigos.has(e.codigo) : series.has(s)) {
            entreArchivos++;
            continue;
          }
          if (e.codigo) codigos.add(e.codigo);
          if (s) series.add(s);
          unicos.push(eq);
          if (e.codigo ? codigosInv.has(e.codigo) : seriesInv.has(s)) enInventario++;
          else nuevos.push(eq);
          continue;
        }
        // Sin código ni serie: el n-ésimo igual de este archivo.
        const k = (enArchivo.get(u) ?? 0) + 1;
        enArchivo.set(u, k);
        const previos = nombres.get(u) ?? 0;
        if (k <= previos) entreArchivos++;
        else unicos.push(eq);
        if (k <= (nombresInv.get(u) ?? 0)) {
          if (k > previos) enInventario++;
        } else if (k > previos) nuevos.push(eq);
      }
      for (const [u, k] of enArchivo) nombres.set(u, Math.max(nombres.get(u) ?? 0, k));
    }
    return { nuevos, unicos, enInventario, entreArchivos, total };
  }, [resultados, actual]);

  async function guardar(como: "agregar" | "reemplazar") {
    if (!calculo) return;
    const lista = como === "agregar" ? calculo.nuevos : calculo.unicos;
    if (!lista.length) return;
    setGuardando(true);
    const usados = (resultados ?? []).filter((r) => r.incluir && r.estado === "ok");
    const hoy = new Date().toISOString().slice(0, 10);
    const datos: Datos =
      como === "agregar"
        ? {
            ...actual,
            equipos: [...actual.equipos, ...calculo.nuevos],
            motivo: `Agregado desde «${carpeta}»: ${calculo.nuevos.length} equipo(s) nuevo(s) de ${usados.length} archivo(s)`,
          }
        : {
            generado: hoy,
            corte: hoy,
            fuentes: usados.map((r) => r.ruta),
            leidos: Object.fromEntries(usados.map((r) => [r.ruta, r.equipos.length])),
            contable_total: 0,
            contable_baja: 0,
            contable_enlazados: 0,
            repetidos: [],
            equipos: calculo.unicos,
            motivo: `Reemplazado por «${carpeta}»: ${calculo.unicos.length} equipo(s) de ${usados.length} archivo(s)`,
          };
    const r = await fetch("/api/inventario", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos) });
    setGuardando(false);
    if (!r.ok) {
      setMsg((await r.json().catch(() => ({}))).error || "No se pudo guardar.");
      return;
    }
    alGuardar(datos);
    setResultados(null);
    setModo(null);
    setMsg(
      como === "agregar"
        ? `✓ Agregados ${calculo.nuevos.length} equipo(s) nuevos desde «${carpeta}»`
        : `✓ Inventario reemplazado: ahora tiene ${calculo.unicos.length} equipo(s) de «${carpeta}» (antes ${actual.equipos.length})`,
    );
  }

  const porCarpeta = useMemo(() => {
    const m = new Map<string, ResultadoArchivo[]>();
    for (const r of resultados ?? []) m.set(r.carpeta, [...(m.get(r.carpeta) ?? []), r]);
    return [...m.entries()];
  }, [resultados]);
  const vista = calculo ? (modo === "reemplazar" ? calculo.unicos : calculo.nuevos) : [];
  const cuenta = (est: ResultadoArchivo["estado"]) => (resultados ?? []).filter((r) => r.estado === est).length;
  const ICONO = { ok: "✓", sin: "·", omitido: "–", error: "✕" } as const;
  const COLOR = { ok: "text-teal", sin: "text-ink-soft", omitido: "text-aviso", error: "text-danger" } as const;
  return (
    <div className="mt-3 rounded-lg border border-line bg-page/60 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 cursor-pointer rounded-md bg-ink px-3.5 py-2 text-sm font-semibold text-white hover:bg-slate-hover">
          📁 Elegir una carpeta…
          <input
            id="archivo-carpeta"
            type="file"
            multiple
            className="sr-only"
            // Atributos para elegir una carpeta completa (con todas sus subcarpetas).
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(x) => {
              const fl = x.target.files;
              if (fl && fl.length) void leerCarpeta(fl);
              x.target.value = "";
            }}
          />
        </label>
        <label className={`${BOTON} inline-flex items-center gap-2 cursor-pointer`}>
          📄 Elegir archivos de Excel…
          <input
            id="archivo-inventario"
            type="file"
            multiple
            accept=".xlsx,.xlsm,.xlsb,.xls,.xltx,.xltm,.ods,.fods,.csv,.tsv,.dbf,.numbers,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onChange={(x) => {
              const fl = x.target.files;
              if (fl && fl.length) void leerCarpeta(fl, true);
              x.target.value = "";
            }}
          />
        </label>
        <p className="text-xs text-ink-soft basis-full">
          <b>Carpeta:</b> entra a cada subcarpeta (y a los .zip) y lee línea por línea todos los archivos (Excel, CSV, Word, PowerPoint, PDF,
          texto, correos, formatos antiguos). <b>Archivos de Excel:</b> elige uno o varios a la vez (Ctrl o Shift para marcar varios); se leen
          todas sus hojas fila por fila y cada fila con datos es un equipo (las columnas que la app no tiene se guardan en Observaciones). Al terminar de leer se pregunta si quieres <b>agregar</b> los equipos nuevos o <b>reemplazar</b> el inventario.
        </p>
      </div>

      {progreso && (
        <div className="mt-3" role="status" aria-live="polite">
          <div className="h-2 rounded-full bg-concrete-dim overflow-hidden">
            <div className="h-full bg-teal transition-all" style={{ width: `${(progreso.i / progreso.n) * 100}%` }} />
          </div>
          <p className="text-xs text-ink-soft mt-1 truncate">
            Archivo {progreso.i} de {progreso.n} · carpeta «{progreso.carpeta || carpeta}» · {progreso.ruta.split("/").pop()}
          </p>
        </div>
      )}

      {resultados && calculo && (
        <div className="mt-3 text-sm">
          <p className="font-semibold">
            «{carpeta}»: {porCarpeta.length} carpeta(s), {resultados.length} archivo(s) revisado(s) ·{" "}
            <span className="text-teal">{cuenta("ok")} con equipos</span> · {cuenta("sin")} sin equipos ·{" "}
            <span className="text-aviso">{cuenta("omitido")} sin texto u omitidos</span>
            {cuenta("error") > 0 && <span className="text-danger"> · {cuenta("error")} con error</span>}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
            {[
              ["Equipos encontrados", calculo.total, ""],
              ["Nuevos para agregar", calculo.nuevos.length, "text-teal"],
              ["Ya en el inventario", calculo.enInventario, "text-ink-soft"],
              ["Repetidos entre archivos", calculo.entreArchivos, "text-ink-soft"],
            ].map(([t, n, c]) => (
              <div key={t as string} className="rounded-md bg-white border border-line px-3 py-2">
                <p className="text-[10px] uppercase tracking-wider text-ink-soft">{t}</p>
                <p className={`text-xl font-bold tabular-nums ${c}`}>{n}</p>
              </div>
            ))}
          </div>

          {calculo.unicos.length > 0 && (
            <fieldset className={`mt-3 rounded-lg border-2 p-3 ${modo ? "border-line bg-white" : "border-teal bg-teal-soft"}`}>
              <legend className="px-1 text-sm font-semibold">¿Qué quieres hacer con esta información?</legend>
              <div className="grid sm:grid-cols-2 gap-2">
                {([
                  ["agregar", "➕ Agregar al inventario", `Se suman ${calculo.nuevos.length} equipo(s) nuevo(s). Los ${actual.equipos.length} que ya están no cambian y los repetidos no se agregan.`],
                  ["reemplazar", "🔄 Reemplazar el inventario", `El inventario pasa a ser solo estos ${calculo.unicos.length} equipo(s) (sin repetidos). Se quitan los ${actual.equipos.length} actuales.`],
                ] as const).map(([v, t, d]) => (
                  <label
                    key={v}
                    className={`flex gap-2 cursor-pointer rounded-md border px-3 py-2 ${modo === v ? (v === "reemplazar" ? "border-danger bg-danger-soft" : "border-teal bg-teal-soft") : "border-line bg-white hover:border-line-strong"}`}
                  >
                    <input type="radio" name="modo-carga" checked={modo === v} onChange={() => setModo(v)} className="mt-1" />
                    <span>
                      <span className="block text-sm font-semibold">{t}</span>
                      <span className="block text-xs text-ink-soft">{d}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="mt-3 bg-white border border-line rounded-lg max-h-80 overflow-y-auto">
            {porCarpeta.map(([c, lista]) => (
              <details key={c} open={lista.some((r) => r.estado === "ok" || r.estado === "error") || cuenta("ok") === 0} className="border-b border-line last:border-b-0">
                <summary className="cursor-pointer px-3 py-1.5 text-xs font-semibold flex items-center gap-2">
                  📂 <span className="truncate">{c || carpeta}</span>
                  <span className="ml-auto font-normal text-ink-soft shrink-0">
                    {lista.length} archivo(s) · {lista.reduce((s, r) => s + r.equipos.length, 0)} equipo(s)
                  </span>
                </summary>
                <ul className="pb-1.5">
                  {lista.map((r) => (
                    <li key={r.ruta} className="flex items-start gap-2 px-3 py-0.5 text-xs">
                      {r.estado === "ok" ? (
                        <input
                          type="checkbox"
                          checked={r.incluir}
                          onChange={(e) => setResultados((rs) => rs!.map((x) => (x.ruta === r.ruta ? { ...x, incluir: e.target.checked } : x)))}
                          aria-label={`Incluir ${r.ruta}`}
                          className="mt-0.5"
                        />
                      ) : (
                        <span className={`w-3.5 text-center shrink-0 ${COLOR[r.estado]}`} aria-hidden="true">{ICONO[r.estado]}</span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="font-medium break-all">{r.ruta.split("/").pop()}</span>
                        <span className={`block ${COLOR[r.estado]}`}>{r.detalle}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>

          {(modo === "reemplazar" ? calculo.unicos : calculo.nuevos).length > 0 && (
            <div className="mt-3 bg-white border border-line rounded-lg overflow-x-auto">
              <p className="px-2 pt-1.5 text-xs font-semibold">
                {modo === "reemplazar" ? `Equipos que tendrá el inventario (${calculo.unicos.length})` : `Equipos nuevos (${calculo.nuevos.length})`}
              </p>
              <table className="w-full text-xs">
                <thead className="bg-page text-ink-soft">
                  <tr>
                    {["Código", "Equipo", "Ubicación", "Marca · modelo · serie", "Archivo"].map((t) => (
                      <th key={t} className="text-left font-semibold px-2 py-1.5">{t}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(verTodos ? vista : vista.slice(0, 15)).map((e, k) => (
                    <tr key={k} className="border-t border-line">
                      <td className="px-2 py-1 font-mono-tag">{e.codigo || "—"}</td>
                      <td className="px-2 py-1">{e.nombre || "—"}</td>
                      <td className="px-2 py-1">{[e.ubicacion, e.pabellon, e.piso].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="px-2 py-1">{[e.marca, e.modelo, e.serie].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="px-2 py-1 text-ink-soft truncate max-w-[14rem]">{e.fuentes[0]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {vista.length > 15 && (
                <button type="button" onClick={() => setVerTodos((v) => !v)} className="w-full text-xs text-teal py-1.5 hover:underline">
                  {verTodos ? "Ver menos" : `Ver los ${vista.length}`}
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2 mt-3">
            {calculo.unicos.length === 0 ? (
              <p className="text-sm text-ink-soft self-center">No se encontraron equipos en los archivos elegidos.</p>
            ) : !modo ? (
              <p className="text-sm text-ink-soft self-center">Elige arriba si quieres agregar o reemplazar.</p>
            ) : modo === "agregar" ? (
              <button
                type="button"
                onClick={() => void guardar("agregar")}
                disabled={guardando || calculo.nuevos.length === 0}
                className="rounded-md bg-teal px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {guardando ? "Guardando…" : calculo.nuevos.length ? `Agregar ${calculo.nuevos.length} equipo(s) nuevo(s)` : "No hay equipos nuevos"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => confirmar.pedir("reemplazar", () => void guardar("reemplazar"))}
                disabled={guardando}
                className={`rounded-md px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-50 ${confirmar.armado === "reemplazar" ? "bg-danger ring-2 ring-danger/40" : "bg-ink"}`}
              >
                {guardando
                  ? "Guardando…"
                  : confirmar.armado === "reemplazar"
                    ? `¿Seguro? Clic otra vez: se quitan ${actual.equipos.length} y quedan ${calculo.unicos.length}`
                    : `Reemplazar el inventario con ${calculo.unicos.length} equipo(s)`}
              </button>
            )}
            <button type="button" onClick={() => { setResultados(null); setModo(null); }} className="rounded-md border border-line-strong px-3 py-2 text-sm">
              Cancelar
            </button>
          </div>
        </div>
      )}
      {msg && <p className={`text-sm mt-2 ${msg.startsWith("✓") ? "text-teal" : "text-danger"}`}>{msg}</p>}
    </div>
  );
}
