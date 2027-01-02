/*
 * AHSPAI - Motor de reglas (corre en el servidor, dentro de Orbita)
 *
 * No sabe nada de internet: solo recibe jugadas y dice si se valen.
 *   crearPartida(config, cartas)      -> partida nueva
 *   jugar(partida, asiento, accion)   -> { ok, error, eventos }
 *   vistaPara(partida, asiento)       -> lo que ESE jugador puede ver (sin manos ni mazos ajenos)
 *
 * Modos: "1v1", "ffa" (3 o 4, todos contra todos), "2v2" (equipos, comparten recursos y puntos).
 */
"use strict";
const crypto = require("crypto");

// ------------------------------------------------------------------
// Reglas fijas del libro
// ------------------------------------------------------------------
const REGLAS = {
  puntosParaGanar: 30,
  manoInicial: 5,
  limiteMano: 10,
  bajadasPorTurno: 2,
  mulligansPorTurno: 3,
  retiradasPorTurno: 3,
  desdeReservaPorTurno: 3,
  limiteTurnos: 0,
  recursosIniciales: { alimento: 4, capital: 4, creencia: 4 },
  casillas: { batalla: 5, defensa: 3, permanentes: 2 },
  mazos: {
    principal: [30, 60],
    sobrenatural: [2, 12],
    recursos: [8, 12],
  },
  copias: { normal: 3, peonSinEfecto: 4, lider: 1, sobrenatural: 2 },
};
const RECURSOS = ["alimento", "capital", "creencia"];

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------
function barajar(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
const mal = (error) => ({ ok: false, error, eventos: [] });

function carta(g, inst) {
  return g.cartas[inst.carta];
}
// ------------------------------------------------------------------
// Valores de ataque y defensa (reglamento: "Puntos de aplicación")
//   Herida: -1 ATK permanente y acumulable.  Contusión: -1 DEF permanente y acumulable.
//   Daño / potenciar / disminuir: modificadores en inst.mods
//     { ataque, defensa, dura: "turno" | "siempre" | "hasta_atacar", texto, desde }
//     "turno" = se borra al terminar el turno (el Daño del reglamento)
//   Honor (Nombre) +N: todas TUS cartas en tablero con ese nombre ganan +N de ATK y DEF.
//   Acuartelar: la estructura gana +1 ATK o +1 DEF por cada unidad adentro (lo elige el dueño).
//   Nunca baja de 0 (las cartas no mueren por herida o contusión).
// ------------------------------------------------------------------
function bonoDe(est, u) { return u.bonoCuartel || (est.pos === "atk" ? "atk" : "def"); }
function bonos(g, inst) {
  const lista = [];
  for (const m of inst.mods || []) lista.push({ ataque: m.ataque || 0, defensa: m.defensa || 0, texto: m.texto || "", dura: m.dura || "siempre" });
  // Honor de las cartas del mismo tablero
  const j = duenoEnTablero(g, inst);
  if (j) {
    const nombre = String(carta(g, inst).nombre || "").toLowerCase();
    for (const h of cartasEnTablero(j)) {
      const ch = carta(g, h);
      if (!(ch.acciones || []).includes("honor") || !ch.honor) continue;
      if (!nombre.includes(String(ch.honor).toLowerCase())) continue;
      const m = /honor\s*\([^)]*\)\s*\+\s*(\d+)/i.exec(ch.efecto || "");
      const n = m ? Number(m[1]) : 1;
      lista.push({ ataque: n, defensa: n, texto: `Honor (${ch.honor})`, dura: "aura" });
    }
  }
  // Efectos "(En tablero)" de otras cartas (auras): ver efectos.js
  if (j) {
    for (const x of g.jugadores) {
      const enTab = cartasEnTablero(x);
      const fuentes = [...enTab, ...enTab.flatMap((c) => c.equipos || []), ...x.permanentes.filter(Boolean)];
      for (const f of fuentes) {
        const d = EF.cartas[f.carta];
        if (!d || !d.aura) continue;
        if (f !== inst && !alcanza(g, inst, carta(g, f))) continue;
        const r = d.aura(g, f, x, inst, j);
        if (r && (r.ataque || r.defensa)) lista.push({ ataque: r.ataque || 0, defensa: r.defensa || 0, texto: carta(g, f).nombre, dura: "aura" });
      }
    }
  }
  for (const u of inst.acuartelados || []) {
    lista.push(bonoDe(inst, u) === "atk" ? { ataque: 1, defensa: 0, texto: "Acuartelada", dura: "aura" } : { ataque: 0, defensa: 1, texto: "Acuartelada", dura: "aura" });
  }
  return lista;
}
function ataqueDe(g, inst) {
  const b = bonos(g, inst).reduce((n, x) => n + x.ataque, 0);
  return Math.max(0, (carta(g, inst).ataque || 0) + b - (inst.herida || 0));
}
function defensaDe(g, inst) {
  const b = bonos(g, inst).reduce((n, x) => n + x.defensa, 0);
  return Math.max(0, (carta(g, inst).defensa || 0) + b - (inst.contusion || 0));
}
// Herramientas para los efectos de las cartas
function herir(inst, n = 1) { inst.herida = (inst.herida || 0) + n; }
function contusionar(inst, n = 1) { inst.contusion = (inst.contusion || 0) + n; }
function curar(inst) { inst.herida = 0; inst.contusion = 0; } // Hospitalidad
function modificar(inst, ataque, defensa, dura, texto, desde) {
  if (!Array.isArray(inst.mods)) inst.mods = [];
  inst.mods.push({ ataque: ataque || 0, defensa: defensa || 0, dura: dura || "siempre", texto: texto || "", desde: desde || "" });
}
function quitarMods(inst, filtro) { if (Array.isArray(inst.mods)) inst.mods = inst.mods.filter((m) => !filtro(m)); }
// Todas las cartas de un tablero (también las acuarteladas, que cuentan como "en tablero")
function cartasEnTablero(j) {
  const out = [];
  for (const c of [...j.batalla, ...j.defensa]) if (c) { out.push(c); for (const u of c.acuartelados || []) out.push(u); }
  return out;
}
function duenoEnTablero(g, inst) {
  for (const j of g.jugadores) if (cartasEnTablero(j).includes(inst)) return j;
  return null;
}
function tieneAccion(g, inst, nombre) {
  return (carta(g, inst).acciones || []).includes(nombre);
}

const ALCANCE = { V: "fuego", T: "viento", F: "agua", A: "tierra" };
function alcanza(g, inst, fuente) {
  if (!tieneAccion(g, inst, "inalcanzable")) return true;
  const elementos = (fuente && fuente.elemento) || [];
  const letra = String(carta(g, inst).inalcanzable || "D").toUpperCase();
  if (ALCANCE[letra]) return elementos.includes(ALCANCE[letra]);
  return !elementos.some((e) => ["agua", "viento", "tierra", "fuego"].includes(e));
}
function yaEquipada(g, inst, idCarta) {
  const nombre = (g.cartas[idCarta] || {}).nombre;
  return (inst.equipos || []).some((e) => carta(g, e).nombre === nombre);
}

// ------------------------------------------------------------------
// Validar un mazo
// ------------------------------------------------------------------
function maxCopias(c) {
  if (c.sobrenatural) return REGLAS.copias.sobrenatural;
  if (c.alineamiento === "lider") return REGLAS.copias.lider;
  if (c.tipo === "unidad" && c.alineamiento === "peon" && !c.efecto) return REGLAS.copias.peonSinEfecto;
  return REGLAS.copias.normal;
}
function validarMazo(mazo, cartas) {
  for (const nombre of ["principal", "sobrenatural", "recursos"]) {
    const lista = mazo[nombre] || [];
    const [min, max] = REGLAS.mazos[nombre];
    if (lista.length < min || lista.length > max) return `mazo_${nombre}_${lista.length}_debe_ser_${min}_a_${max}`;
    for (const id of lista) if (!cartas[id]) return `carta_no_existe_${id}`;
  }
  // El mazo de recursos solo lleva estructuras; el sobrenatural solo unidades sobrenaturales
  for (const id of mazo.recursos) if (cartas[id].tipo !== "estructura") return `en_recursos_solo_estructuras_${id}`;
  for (const id of mazo.sobrenatural) if (!cartas[id].sobrenatural) return `en_sobrenatural_solo_sobrenaturales_${id}`;
  for (const id of mazo.principal) {
    const c = cartas[id];
    if (c.tipo === "estructura" || c.sobrenatural) return `no_va_en_principal_${id}`;
  }
  // Copias
  const cuenta = {};
  for (const id of [...mazo.principal, ...mazo.sobrenatural, ...mazo.recursos]) cuenta[id] = (cuenta[id] || 0) + 1;
  for (const [id, n] of Object.entries(cuenta)) {
    const max = maxCopias(cartas[id]);
    if (n > max) return `demasiadas_copias_${id}_${n}_max_${max}`;
  }
  return null;
}

// ------------------------------------------------------------------
// Crear partida
// ------------------------------------------------------------------
// config = { modo, jugadores: [{ id, mazo: { principal, sobrenatural, recursos } }] }
function crearPartida(config, cartas) {
  const modo = config.modo;
  const n = config.jugadores.length;
  if (modo === "1v1" && n !== 2) throw new Error("1v1 necesita 2 jugadores");
  if (modo === "ffa" && (n < 3 || n > 4)) throw new Error("ffa necesita 3 o 4 jugadores");
  if (modo === "2v2" && n !== 4) throw new Error("2v2 necesita 4 jugadores");

  const g = {
    modo,
    cartas,
    fase: "mano_inicial", // mano_inicial -> jugando -> terminada
    turno: 0,
    actual: 0,
    etapa: "",            // robo -> nucleo1 -> batalla -> nucleo2
    jugadores: [],
    equipos: {},
    cont: null,
    ataque: null,         // ataque esperando respuesta del defensor
    ganador: null,        // número de equipo
    puntos: [16, 20, 25, 30].includes(Number(config.puntos)) ? Number(config.puntos) : REGLAS.puntosParaGanar, // puntos para ganar
    sigUid: 1,
    cola: [],             // efectos de cartas que se están resolviendo (ver "EFECTOS")
    pendiente: null,      // pregunta al jugador (elegir cartas u opción) que frena la cola
    ventana: null,
    limiteTurnos: config.limiteTurnos === undefined ? REGLAS.limiteTurnos : config.limiteTurnos,
  };

  config.jugadores.forEach((j, asiento) => {
    const error = validarMazo(j.mazo, cartas);
    if (error) throw new Error(`Mazo inválido del jugador ${j.id}: ${error}`);
    // En 2v2 los equipos son asiento 0+2 y 1+3 (igual que orb_slot() mod 2) y así los turnos se alternan
    const equipo = modo === "2v2" ? asiento % 2 : asiento;
    const nuevas = (lista, origen) => barajar(lista.map((id) => ({
      uid: g.sigUid++, carta: id, dueno: asiento, origen,
      pos: "atk", herida: 0, contusion: 0, ataco: false, salioDeReserva: false,
    })));
    g.jugadores.push({
      id: j.id, asiento, equipo,
      principal: nuevas(j.mazo.principal, "principal"),
      recursos: nuevas(j.mazo.recursos, "recursos"),
      sobrenatural: nuevas(j.mazo.sobrenatural, "sobrenatural"), // boca arriba, se elige de aquí
      mano: [],
      batalla: Array(REGLAS.casillas.batalla).fill(null),
      defensa: Array(REGLAS.casillas.defensa).fill(null),
      permanentes: Array(REGLAS.casillas.permanentes).fill(null),
      reserva: [], mausoleo: [], reciclaje: [], abismo: [], // abismo = fuera del juego
      listo: false, eliminado: false, pantallas: j.pantallas !== false,
    });
    if (!g.equipos[equipo]) g.equipos[equipo] = { pv: 0, recursos: { ...REGLAS.recursosIniciales } };
  });
  return g;
}

// ------------------------------------------------------------------
// Buscar cartas
// ------------------------------------------------------------------
function buscarEnCampo(g, uid) {
  for (const j of g.jugadores) {
    for (const zona of ["batalla", "defensa"]) {
      const i = j[zona].findIndex((c) => c && c.uid === uid);
      if (i >= 0) return { jug: j, zona, casilla: i, inst: j[zona][i] };
    }
  }
  return null;
}
// ------------------------------------------------------------------
// Acuartelar: unidades guardadas dentro de una estructura
// "2 Unid. humana común" → hasta 2, humanas, clase común. También: animales, sobrenaturales, espiritista.
// Adentro no atacan ni las pueden atacar; al salir pueden atacar ese mismo turno.
// ------------------------------------------------------------------
function reglaCuartel(c) {
  const t = String((c && c.acuartelar) || "").toLowerCase();
  if (!t) return null;
  const max = parseInt(t, 10) || 0;
  if (max <= 0) return null;
  const especies = [];
  if (/human/.test(t)) especies.push("humano");
  if (/animal/.test(t)) especies.push("animal");
  if (/sobrenatural/.test(t)) especies.push("sobrenatural");
  return { max, especies, comun: /com[uú]n/.test(t), espiritista: /espiritista/.test(t) };
}
// null si la unidad cabe en ese cuartel; si no, el motivo
function motivoNoCabe(regla, c) {
  if (c.tipo !== "unidad") return "solo_unidades_se_acuartelan";
  const especie = c.sobrenatural ? "sobrenatural" : c.especie;
  if (regla.especies.length && !regla.especies.includes(especie)) return "esa_unidad_no_cabe_aqui";
  if (regla.comun && c.clase !== "comun") return "solo_unidades_comunes";
  if (regla.espiritista && c.alineamiento !== "espiritista") return "solo_unidades_espiritistas";
  return null;
}
// Busca una unidad acuartelada de un jugador
function buscarEnCuartel(j, uid) {
  for (const zona of ["batalla", "defensa"]) for (const est of j[zona]) {
    if (!est || !Array.isArray(est.acuartelados)) continue;
    const i = est.acuartelados.findIndex((c) => c.uid === uid);
    if (i >= 0) return { est, i, inst: est.acuartelados[i] };
  }
  return null;
}
function campoVacio(j) {
  return j.batalla.every((c) => !c) && j.defensa.every((c) => !c);
}
// Cartas en el campo de un jugador de cierto tipo ("unidad" o "estructura")
function enCampo(g, j, tipo) {
  return [...j.batalla, ...j.defensa].filter((c) => c && carta(g, c).tipo === tipo);
}
// ¿Se puede atacar directo a este rival? Normal: campo vacío. Demoledor: basta con que no tenga estructuras.
// Unidades del rival en su zona de batalla (son las que bloquean atacar estructuras o directo)
function unidadesEnBatalla(g, j) {
  return j.batalla.filter((c) => c && carta(g, c).tipo === "unidad");
}
function puedeAtacarDirecto(g, rival, demoledor) {
  return demoledor ? enCampo(g, rival, "estructura").length === 0 : campoVacio(rival);
}
function esEstructura(g, inst) {
  return carta(g, inst).tipo === "estructura";
}
function estructuraInactiva(g, inst) {
  return esEstructura(g, inst) && !/^activ/i.test(carta(g, inst).brio || "activa");
}
function rivales(g, j) {
  return g.jugadores.filter((o) => o.equipo !== j.equipo && !o.eliminado);
}
function sacarDe(lista, uid) {
  const i = lista.findIndex((c) => c.uid === uid);
  return i >= 0 ? lista.splice(i, 1)[0] : null;
}
function limpiarInst(inst) {
  inst.herida = 0; inst.contusion = 0; inst.ataco = false; inst.salioDeReserva = false; inst.pos = "atk";
  inst.soloDefensa = false; inst.inbloqueable = false; inst.usoDirecto = false; inst.sinAgrupar = undefined; inst.movioTurno = undefined; inst.bonoCuartel = undefined;
  inst.mods = []; // al salir del tablero se pierden potenciadores y disminuciones
}

// ------------------------------------------------------------------
// Puntos y fin de partida
// ------------------------------------------------------------------
function darPuntos(g, equipo, cantidad, ev, motivo) {
  if (cantidad <= 0 || g.fase === "terminada") return;
  g.equipos[equipo].pv += cantidad;
  ev.push({ tipo: "puntos", equipo, cantidad, total: g.equipos[equipo].pv, motivo });
  if (g.equipos[equipo].pv >= g.puntos) terminar(g, equipo, ev, "puntos");
}
function terminar(g, equipo, ev, motivo) {
  if (g.fase === "terminada") return;
  g.fase = "terminada";
  g.ganador = equipo;
  ev.push({ tipo: "fin", ganador: equipo, motivo });
}
function revisarSobrevivientes(g, ev) {
  const vivos = new Set(g.jugadores.filter((j) => !j.eliminado).map((j) => j.equipo));
  if (vivos.size === 1) terminar(g, [...vivos][0], ev, "ultimo_en_pie");
}
function eliminar(g, j, ev, motivo) {
  if (j.eliminado) return;
  j.eliminado = true;
  ev.push({ tipo: "eliminado", jugador: j.asiento, motivo });
  revisarSobrevivientes(g, ev);
}

// Los objetos/unidades equipadas se van al mausoleo de su dueño (también los equipos de los equipos)
function soltarEquipos(g, inst, ev) {
  for (const e of inst.equipos || []) { soltarEquipos(g, e, ev); limpiarInst(e); g.jugadores[e.dueno].mausoleo.push(e); ev.push({ tipo: "movida", uid: e.uid, carta: e.carta, de: "equipo", a: "mausoleo", jugador: e.dueno }); }
  inst.equipos = [];
}
function elegirQuienQueda(g, j, est, dentro, caben, conDano) {
  const ids = new Set(dentro.map((u) => u.uid));
  for (const u of dentro) j.mausoleo.push(u);
  encolar(g, j.asiento, est, [
    { op: "elegir", de: [{ j: "yo", zona: "mausoleo" }], filtro: { si: (gg, c) => ids.has(c.uid) }, min: caben, max: caben, titulo: `No caben todas en el tablero: elige ${caben} que se quedan. Las demás van al Mausoleo` },
    { op: "fn", f: (gg, ctx, ev) => {
      for (const u of dentro) {
        const k = j.mausoleo.indexOf(u);
        if (k < 0) continue;
        const r = (ctx.vars.sel || []).includes(u) ? colocarEn(gg, j, u, u.pos) : null;
        if (!r) { soltarEquipos(gg, u, ev); limpiarInst(u); ev.push({ tipo: "sale_del_cuartel", jugador: j.asiento, uid: u.uid, carta: u.carta, a: "mausoleo" }); continue; }
        j.mausoleo.splice(k, 1);
        if (conDano) { if (u.pos === "def") contusionar(u); else herir(u); }
        ev.push({ tipo: "sale_del_cuartel", jugador: j.asiento, uid: u.uid, carta: u.carta, a: r.zona, casilla: r.casilla, pos: u.pos });
      }
    } },
  ], "cuartel");
}
function derrotar(g, inst, ev, equipoQueGana, sinSustituto) {
  const lugar = buscarEnCampo(g, inst.uid);
  if (!lugar) return;
  if (!sinSustituto) for (const c of cartasEnTablero(lugar.jug)) {
    const d = EF.cartas[c.carta];
    if (c === inst || !d || !d.sustituye || !d.sustituye(g, c, inst)) continue;
    const matadorAntes = g._matador;
    const caer = (quien) => [{ op: "fn", f: (gg, ctx, ev2) => { gg._matador = matadorAntes; derrotar(gg, quien, ev2, equipoQueGana, true); gg._matador = null; } }];
    encolar(g, lugar.jug.asiento, c, [{ op: "opcion", titulo: `${carta(g, c).nombre}: ¿la descartas para salvar ${carta(g, inst).nombre}?`, opciones: ["Sí, salvarla", "No"], ramas: [caer(c), caer(inst)] }], "sustituir");
    return;
  }
  // Una carta puede morir en su lugar (Curandero Chamán)
  for (const c of cartasEnTablero(lugar.jug)) {
    const d = EF.cartas[c.carta];
    if (c !== inst && d && d.reemplaza && d.reemplaza(g, c, inst)) {
      ev.push({ tipo: "reemplaza", uid: c.uid, carta: c.carta, salva: inst.uid });
      return derrotar(g, c, ev, equipoQueGana);
    }
  }
  const matador = g._matador && g._matador !== inst ? g._matador : null;
  const nAcuartelados = (inst.acuartelados || []).length;
  lugar.jug[lugar.zona][lugar.casilla] = null;
  // Reglamento: al morir la unidad equipada, se descartan sus equipos
  soltarEquipos(g, inst, ev);
  limpiarInst(inst);
  g.jugadores[inst.dueno] ? g.jugadores[inst.dueno].mausoleo.push(inst) : lugar.jug.mausoleo.push(inst);
  ev.push({ tipo: "derrotada", uid: inst.uid, carta: inst.carta, jugador: lugar.jug.asiento });
  disparar(g, inst, "alDerrotar", inst.dueno !== undefined ? inst.dueno : lugar.jug.asiento, { acuartelados: nAcuartelados }); // "(En tablero/mausoleo): al ser derrotada..."
  // Estructura con unidades acuarteladas (reglamento): vuelven al tablero en la casilla de la estructura
  // (y si no caben, en otras casillas libres) con 1 Herida si estaban en ATK o 1 Contusión si en DEF.
  // Las que no quepan van al Mausoleo. Santa Catedral: las manda a la reserva.
  const dentro = Array.isArray(inst.acuartelados) ? inst.acuartelados : [];
  inst.acuartelados = [];
  const aReserva = /acuarteladas se env[ií]an al mazo de reserva/i.test(carta(g, inst).efecto || "");
  const jd = lugar.jug;
  const libres = [[lugar.zona, lugar.casilla]];
  for (const z of ["defensa", "batalla"]) jd[z].forEach((c, k) => { if (!c && !(z === lugar.zona && k === lugar.casilla)) libres.push([z, k]); });
  if (!aReserva && dentro.length > libres.length) elegirQuienQueda(g, jd, inst, dentro.splice(0), libres.length, true);
  for (const u of dentro) {
    if (aReserva) {
      soltarEquipos(g, u, ev); limpiarInst(u); u.entroReserva = g.turno; jd.reserva.push(u);
      ev.push({ tipo: "sale_del_cuartel", jugador: jd.asiento, uid: u.uid, carta: u.carta, a: "reserva" });
      continue;
    }
    const lib = libres.shift();
    if (lib) {
      if (u.pos === "def") contusionar(u); else herir(u);
      jd[lib[0]][lib[1]] = u;
      ev.push({ tipo: "sale_del_cuartel", jugador: jd.asiento, uid: u.uid, carta: u.carta, a: lib[0], casilla: lib[1], pos: u.pos, herida: u.pos !== "def", contusion: u.pos === "def" });
    } else {
      soltarEquipos(g, u, ev); limpiarInst(u); jd.mausoleo.push(u);
      ev.push({ tipo: "sale_del_cuartel", jugador: jd.asiento, uid: u.uid, carta: u.carta, a: "mausoleo" });
    }
  }
  if (equipoQueGana !== undefined) {
    let pv = carta(g, inst).pv || 0;
    const dm = matador && EF.cartas[matador.carta];
    if (dm && dm.pvAlDerrotar) pv = dm.pvAlDerrotar(g, matador, inst, pv);
    darPuntos(g, equipoQueGana, pv, ev, "derrota_en_combate");
  }
  if (matador) { const jm = duenoEnTablero(g, matador); if (jm) disparar(g, matador, "alDerrotarOtra", jm.asiento, { victima: inst }); }
}

// ------------------------------------------------------------------
// Turnos
// ------------------------------------------------------------------
function empezarTurno(g, ev) {
  // Saltar a los eliminados
  let vueltas = 0;
  while (g.jugadores[g.actual].eliminado && vueltas++ < g.jugadores.length) g.actual = (g.actual + 1) % g.jugadores.length;
  const j = g.jugadores[g.actual];
  g.turno++;
  g.etapa = "robo";
  g.ataque = null;
  g.cont = { bajadas: 0, mulligans: 0, retiradas: 0, desdeReserva: 0 };
  for (const z of ["batalla", "defensa"]) for (const c of j[z]) if (c) {
    c.ataco = false; c.salioDeReserva = false;
    for (const u of c.acuartelados || []) { u.ataco = false; u.salioDeReserva = false; }
  }
  ev.push({ tipo: "turno", jugador: j.asiento, turno: g.turno });

  // Sin cartas en mano, mazo principal ni reserva: queda fuera
  if (j.mano.length === 0 && j.principal.length === 0 && j.reserva.length === 0) {
    eliminar(g, j, ev, "sin_cartas");
    if (g.fase !== "terminada") pasarTurno(g, ev);
    return;
  }
  // Si no hay de dónde robar, se salta el robo
  if (j.principal.length === 0 && j.recursos.length === 0) {
    g.etapa = "nucleo1";
    ev.push({ tipo: "etapa", etapa: g.etapa });
  }
}
function pasarTurno(g, ev) {
  // El "Daño" (y todo lo que dura un turno) se borra al terminar el turno
  for (const x of g.jugadores) for (const c of cartasEnTablero(x)) quitarMods(c, (m) => m.dura === "turno");
  g.ventana = null;
  if (g.limiteTurnos && g.turno >= g.limiteTurnos * g.jugadores.length) {
    const orden = Object.keys(g.equipos).map(Number).filter((e) => g.jugadores.some((x) => x.equipo === e && !x.eliminado)).sort((x, y) => g.equipos[y].pv - g.equipos[x].pv);
    const empate = orden.length > 1 && g.equipos[orden[0]].pv === g.equipos[orden[1]].pv;
    terminar(g, empate ? null : orden[0], ev, "limite_de_turnos");
    return;
  }
  g.actual = (g.actual + 1) % g.jugadores.length;
  empezarTurno(g, ev);
}

function robar(g, j, mazo, ev) {
  const lista = j[mazo];
  if (lista.length === 0) return false;
  const inst = lista.shift();
  j.mano.push(inst);
  ev.push({ tipo: "robo", jugador: j.asiento, mazo, privado: { uid: inst.uid, carta: inst.carta } });
  return true;
}

// ------------------------------------------------------------------
// Combate (tabla del libro)
// ------------------------------------------------------------------
function resolverAtaque(g, ev) {
  const a = g.ataque;
  g.ataque = null;
  if (a.anulado) return; // Santo Grial
  const enPie = (a.emboscadas || []).filter((u) => buscarEnCampo(g, u));
  if (enPie.length) {
    a.objetivo = enPie[0];
  }
  const lugarA = buscarEnCampo(g, a.atacante);
  if (!lugarA) return; // el atacante ya no está
  const atacante = lugarA.inst;
  const yo = lugarA.jug;
  // Agrupar: el grupo ataca junto (los que sigan en el campo)
  const grupo = [atacante, ...(a.grupo || []).map((u) => buscarEnCampo(g, u)).filter((l) => l && l.jug === yo).map((l) => l.inst)];
  const objetivoInst = a.objetivo !== undefined ? (buscarEnCampo(g, a.objetivo) || {}).inst : null;
  const extraCombate = (c, otro, rol) => { const d = EF.cartas[c.carta]; const r = d && d.combate && otro ? d.combate(g, c, otro, rol) : null; return r ? (rol === "defiende" ? r.defensa || 0 : r.ataque || 0) : 0; };
  const atk = grupo.reduce((n, c) => n + ataqueDe(g, c) + extraCombate(c, objetivoInst, "ataca"), 0); // se calcula antes de quitar los bonos "hasta atacar"
  for (const c of grupo) {
    c.ataco = true;
    quitarMods(c, (m) => m.dura === "hasta_atacar"); // ej. Hacha Arrojadiza: dura hasta que ataca
    // Equipos que se descartan después de atacar (Hacha Arrojadiza)
    for (const e of [...(c.equipos || [])]) if (EF.cartas[e.carta] && EF.cartas[e.carta].descartarAlAtacar) mover(g, e, "mausoleo", null, ev);
  }

  // Ataque directo
  if (a.directo !== undefined) {
    const rival = g.jugadores[a.directo];
    if (!puedeAtacarDirecto(g, rival, a.demoledor)) { ev.push({ tipo: "ataque_anulado", motivo: "campo_ya_no_vacio" }); return; }
    ev.push({ tipo: "ataque_directo", atacante: atacante.uid, jugador: rival.asiento });
    darPuntos(g, yo.equipo, 1, ev, "ataque_directo");
    if (g.fase !== "terminada") for (const c of grupo) disparar(g, c, "alAtacarDirecto", yo.asiento, { rival: rival.asiento });
    return;
  }

  const lugarD = buscarEnCampo(g, a.objetivo);
  if (!lugarD) { ev.push({ tipo: "ataque_anulado", motivo: "objetivo_ya_no_esta" }); return; }
  const defensor = lugarD.inst;
  const rival = lugarD.jug;
  const esEstructura = carta(g, defensor).tipo === "estructura";
  let resultado;

  g._matador = atacante; // para efectos "al derrotar a una carta" (Carlos I, Pizarro, Pedro...)
  if (defensor.pos === "def") {
    const def = defensaDe(g, defensor) + extraCombate(defensor, atacante, "defiende");
    // Estructuras: si el ataque iguala la defensa, también cae
    const cae = esEstructura ? atk >= def : atk > def;
    resultado = cae ? "defensor_derrotado" : "nulo";
    ev.push({ tipo: "combate", atacante: atacante.uid, grupo: a.grupo, objetivo: defensor.uid, ataque: atk, defensa: def, resultado });
    if (cae) { derrotar(g, defensor, ev, yo.equipo); penetrar(g, grupo, defensor, rival, yo, atk - def, ev); }
  } else {
    const atkRival = ataqueDe(g, defensor) + extraCombate(defensor, atacante, "ataca");
    resultado = atk > atkRival ? "defensor_derrotado" : atk === atkRival ? "ambos_derrotados" : "atacante_derrotado";
    ev.push({ tipo: "combate", atacante: atacante.uid, grupo: a.grupo, objetivo: defensor.uid, ataque: atk, ataqueRival: atkRival, resultado });
    if (resultado !== "atacante_derrotado") derrotar(g, defensor, ev, yo.equipo);
    if (resultado !== "defensor_derrotado") for (const c of grupo) derrotar(g, c, ev, rival.equipo); // si pierde el grupo, caen todos
    if (resultado === "defensor_derrotado") penetrar(g, grupo, defensor, rival, yo, atk - atkRival, ev);
  }
  g._matador = null;
  // Después de atacar (Viejo Camac: pasa a defensa)
  for (const c of grupo) { const d = EF.cartas[c.carta]; if (d && d.trasAtacar && buscarEnCampo(g, c.uid)) d.trasAtacar(g, c, ev); }
}

// Inbloqueable: daño de penetración. Lo que sobra del ataque va a una estructura del rival
// (cae si alcanza su defensa) o, si no tiene estructuras, es un ataque directo. Inamovible lo anula.
function penetrar(g, grupo, defensor, rival, yo, sobra, ev) {
  if (sobra <= 0 || g.fase === "terminada") return;
  if (grupo.some((c) => esEstructura(g, c))) return;
  if (!grupo.some((c) => tieneAccion(g, c, "inbloqueable") || tieneAccion(g, c, "imbloqueable") || c.inbloqueable)) return;
  if (tieneAccion(g, defensor, "inamovible")) { ev.push({ tipo: "penetracion_anulada", uid: defensor.uid }); return; }
  const est = rival.defensa.filter((c) => c && carta(g, c).tipo === "estructura").sort((x, y) => defensaDe(g, x) - defensaDe(g, y))[0];
  if (est) {
    const cae = sobra >= defensaDe(g, est);
    ev.push({ tipo: "penetracion", objetivo: est.uid, ataque: sobra, defensa: defensaDe(g, est), cae });
    if (cae) derrotar(g, est, ev, yo.equipo);
  } else {
    ev.push({ tipo: "penetracion", jugador: rival.asiento, ataque: sobra, directo: true });
    darPuntos(g, yo.equipo, 1, ev, "ataque_directo");
  }
}

// ¿Alguien del lado defensor puede responder? (Emboscar / Reacción en la mano)
function puedeResponder(g, defensores) {
  return defensores.some((j) => jugablesDefensa(g, j).length > 0);
}

// ==================================================================
// EFECTOS DE CARTAS
//   Cada efecto es una lista de "pasos" que se van corriendo en g.cola.
//   Si un paso necesita que el jugador elija (cartas u opción), se guarda
//   en g.pendiente y la partida espera la jugada { tipo: "elegir", ... }.
//   Los efectos de cada carta están en efectos.js.
// ==================================================================
const EF = require("./efectos.js")({
  carta, ataqueDe, defensaDe, herir, contusionar, curar, modificar, quitarMods, cartasEnTablero,
  anular, yaEquipada, tieneAccion,
  mover, ubicar, filtro, darPuntos, robar, derrotar, colocarEn, casillaLibre, rivales, barajar, RECURSOS,
  activarCarta: (...a) => activarCarta(...a), disparar: (...a) => disparar(...a), encolar: (...a) => encolar(...a),
  equiparA: (...a) => equiparA(...a), pagar: (...a) => pagar(...a), puedePagar: (...a) => puedePagar(...a), limpiarInst: (...a) => limpiarInst(...a),
});
const ZONAS_LISTA = ["mano", "principal", "recursos", "sobrenatural", "reserva", "mausoleo", "reciclaje", "abismo"];

// Dónde está una carta (cualquier zona). Devuelve { jug, zona, quitar() } o null
function ubicar(g, uid) {
  for (const j of g.jugadores) {
    for (const z of ZONAS_LISTA) {
      const i = j[z].findIndex((c) => c.uid === uid);
      if (i >= 0) return { jug: j, zona: z, inst: j[z][i], quitar: () => j[z].splice(i, 1) };
    }
    for (const z of ["batalla", "defensa", "permanentes"]) {
      const i = j[z].findIndex((c) => c && c.uid === uid);
      if (i >= 0) return { jug: j, zona: z, casilla: i, inst: j[z][i], quitar: () => { j[z][i] = null; } };
    }
    for (const z of ["batalla", "defensa"]) for (const c of j[z]) {
      if (!c) continue;
      const k = (c.acuartelados || []).findIndex((u) => u.uid === uid);
      if (k >= 0) return { jug: j, zona: "cuartel", inst: c.acuartelados[k], quitar: () => c.acuartelados.splice(k, 1) };
      const q = (c.equipos || []).findIndex((u) => u.uid === uid);
      if (q >= 0) return { jug: j, zona: "equipo", inst: c.equipos[q], portador: c, quitar: () => { c.equipos.splice(q, 1); quitarMods(c, (m) => m.desde === uid); } };
    }
  }
  return null;
}
function zonasDe(c) { return c.tipo === "estructura" ? ["defensa"] : c.movil === false ? ["batalla"] : ["batalla", "defensa"]; }
function hayLugar(j, c) { return zonasDe(c).some((z) => casillaLibre(j, z) >= 0); }
function casillaLibre(j, zona) { const i = j[zona].findIndex((c) => !c); return i; }
// Pone una carta en el tablero del jugador (unidades en batalla, estructuras en defensa). false si no hay lugar.
function colocarEn(g, j, inst, pos, zonaPreferida) {
  const c = carta(g, inst);
  const zonas = zonasDe(c);
  if (zonaPreferida === "defensa") zonas.reverse();
  for (const z of zonas) {
    const k = casillaLibre(j, z);
    if (k >= 0) { j[z][k] = inst; inst.pos = pos || inst.pos || "atk"; return { zona: z, casilla: k }; }
  }
  return null;
}
// Mueve una carta a otra zona. destino: mano | mausoleo | abismo | reserva | reciclaje | principal | recursos | fondo | colocar
function mover(g, inst, destino, jugDestino, ev, extra) {
  const lugar = ubicar(g, inst.uid);
  const dueno = g.jugadores[inst.dueno] || (lugar && lugar.jug);
  const j = jugDestino || dueno;
  if (destino === "colocar") {
    if (!hayLugar(j, carta(g, inst))) return false;
  }
  if (lugar) {
    lugar.quitar();
    // Si sale del tablero: pierde bonos y se van sus equipos y acuartelados
    if (["batalla", "defensa", "cuartel"].includes(lugar.zona) && destino !== "colocar") salirDelTablero(g, inst, lugar.jug, ev);
  }
  switch (destino) {
    case "mano": j.mano.push(inst); break;
    case "mausoleo": case "abismo": case "reciclaje": dueno[destino].push(inst); limpiarInst(inst); break;
    case "reserva": limpiarInst(inst); inst.entroReserva = g.turno; dueno.reserva.push(inst); break;
    case "principal": case "recursos": limpiarInst(inst); dueno[destino].push(inst); break; // al fondo
    case "mazo": { limpiarInst(inst); const m = inst.origen === "recursos" ? "recursos" : inst.origen === "sobrenatural" ? "sobrenatural" : "principal"; dueno[m].push(inst); barajar(dueno[m]); break; }
    case "colocar": { const r = colocarEn(g, j, inst, (extra && extra.pos) || "atk"); if (!r) { dueno.mausoleo.push(inst); break; } if (j !== dueno) inst.controla = j.asiento; ev.push({ tipo: "colocada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, zona: r.zona, casilla: r.casilla, pos: inst.pos }); return true; }
    default: dueno.mausoleo.push(inst);
  }
  ev.push({ tipo: "movida", uid: inst.uid, carta: inst.carta, de: lugar ? lugar.zona : "", a: destino, jugador: (destino === "mano" ? j : dueno).asiento });
  return true;
}
// Lo que pasa cuando una carta deja el tablero (no por derrota): equipos al mausoleo, acuartelados salen
function salirDelTablero(g, inst, j, ev) {
  soltarEquipos(g, inst, ev);
  const caben = [...j.batalla, ...j.defensa].filter((c) => !c).length;
  if ((inst.acuartelados || []).length > caben && caben > 0) elegirQuienQueda(g, j, inst, inst.acuartelados.splice(0), caben, false);
  for (const u of inst.acuartelados || []) { const r = colocarEn(g, j, u, u.pos); if (!r) { soltarEquipos(g, u, ev); limpiarInst(u); j.mausoleo.push(u); } }
  inst.acuartelados = [];
}

// Filtros para elegir cartas: { tipo, especie, clase, alineamiento, naturaleza, elemento, nombre, sobrenatural,
//   maxAtaque, maxDefensa, maxAtkODef, excluir, noElemento }  (los arrays son "cualquiera de")
function rasgos(g, inst) {
  const c = carta(g, inst);
  if (c.tipo !== "unidad") return c;
  const jo = duenoEnTablero(g, inst);
  if (!jo) return c;
  let r = c;
  for (const x of g.jugadores) for (const f of cartasEnTablero(x)) {
    const d = EF.cartas[f.carta];
    const t = d && d.transforma ? d.transforma(c, x, jo) : null;
    if (t) r = { ...r, ...t };
  }
  return r;
}
function agrupable(g, c) {
  return tieneAccion(g, c, "agrupar") && c.pos === "atk" && !c.ataco && !c.soloDefensa && c.sinAgrupar !== g.turno && !(c.noAtacaHasta !== undefined && g.turno <= c.noAtacaHasta);
}
function seAgrupan(g, a, b) {
  const pide = (x, otra) => { const f = (EF.cartas[x.carta] || {}).agruparCon; return !f || filtro(f)(g, otra); };
  return pide(a, b) && pide(b, a);
}
function agrupaCon(g, j, inst) {
  if (g.etapa !== "batalla" || g.actual !== j.asiento || !agrupable(g, inst) || !j.batalla.includes(inst)) return [];
  if (g.jugadores.some((x) => cartasEnTablero(x).some((c) => (EF.cartas[c.carta] || {}).anulaAgrupar))) return [];
  return j.batalla.filter((c) => c && c !== inst && agrupable(g, c) && seAgrupan(g, inst, c)).map((c) => c.uid);
}
function filtro(f) {
  const lista = (x) => (x === undefined ? null : Array.isArray(x) ? x : [x]);
  const prueba = (g, inst) => {
    if (!carta(g, inst)) return false;
    const c = rasgos(g, inst);
    const en = (v, l) => !l || l.includes(v);
    if (!en(c.tipo, lista(f.tipo))) return false;
    if (f.especie && !lista(f.especie).includes(c.sobrenatural ? "sobrenatural" : c.especie) && !lista(f.especie).includes(c.especie)) return false;
    if (!en(c.clase, lista(f.clase))) return false;
    if (!en(c.alineamiento, lista(f.alineamiento))) return false;
    if (!en(c.naturaleza, lista(f.naturaleza))) return false;
    if (f.elemento && !lista(f.elemento).some((e) => (c.elemento || []).includes(e))) return false;
    if (f.noElemento && lista(f.noElemento).some((e) => (c.elemento || []).includes(e))) return false;
    if (f.nombre && !String(c.nombre || "").toLowerCase().includes(String(f.nombre).toLowerCase())) return false;
    if (f.sobrenatural !== undefined && !!c.sobrenatural !== f.sobrenatural) return false;
    if (f.maxAtaque !== undefined && ataqueDe(g, inst) > f.maxAtaque) return false;
    if (f.maxDefensa !== undefined && defensaDe(g, inst) > f.maxDefensa) return false;
    if (f.maxAtkODef !== undefined && ataqueDe(g, inst) > f.maxAtkODef && defensaDe(g, inst) > f.maxAtkODef) return false;
    if (f.excluir && lista(f.excluir).includes(inst.carta)) return false;
    if (f.si && !f.si(g, inst)) return false;
    return true;
  };
  prueba.noEquipada = !!f.noEquipada;
  return prueba;
}
// Cartas candidatas: de = [{ j: "yo"|"rival"|"todos", zona }]
function candidatos(g, ctx, de, f, costo) {
  const out = [];
  const yo = g.jugadores[ctx.jugador];
  for (const d of de) {
    const jugs = d.j === "yo" ? [yo] : d.j === "rival" ? rivales(g, yo) : g.jugadores.filter((x) => !x.eliminado);
    for (const j of jugs) {
      let lista;
      if (d.zona === "tablero") lista = cartasEnTablero(j);
      else if (d.zona === "campo") lista = [...j.batalla, ...j.defensa].filter(Boolean);
      else lista = j[d.zona] || [];
      for (const inst of lista) {
        if (f && !f(g, inst)) continue;
        if (f && f.noEquipada && yaEquipada(g, inst, ctx.carta)) continue;
        // Cartas que no pueden ser afectadas por este efecto (ej. Furufurhue en defensa)
        const di = EF.cartas[inst.carta];
        const cf = g.cartas[ctx.carta] || {};
        const enMesa = !costo && ["tablero", "campo"].includes(d.zona) && inst.uid !== ctx.fuente;
        if (enMesa && !alcanza(g, inst, cf)) continue;
        if (enMesa && cf.tipo === "suceso" && cf.alineamiento === "simple" && tieneAccion(g, inst, "imparable")) continue;
        if (!costo && di && di.inmune && ["tablero", "campo"].includes(d.zona) && di.inmune(g, inst, ctx)) continue;
        out.push({ inst, jugador: j.asiento, zona: d.zona });
      }
    }
  }
  return out;
}
// Agrega un efecto a la cola. pasos: array de pasos o función (g, ctx) => pasos
function encolar(g, jugador, fuente, pasos, nombre) {
  const lista = typeof pasos === "function" ? pasos : pasos.slice();
  g.cola.push({ jugador, fuente: fuente ? fuente.uid : 0, carta: fuente ? fuente.carta : "", nombre: nombre || "", pasos: Array.isArray(lista) ? lista : null, gen: Array.isArray(lista) ? null : lista, vars: {}, responde: g._responde || null });
}
// Corre la cola hasta que haya que esperar al jugador
function ejecutar(g, ev) {
  let vueltas = 0;
  if (g.ventana) return;
  while (g.cola.length && !g.pendiente && g.fase !== "terminada" && vueltas++ < 500) {
    const ctx = g.cola[0];
    if (ctx.gen) { ctx.pasos = ctx.gen(g, ctx) || []; ctx.gen = null; }
    if (!ctx.pasos.length) { g.cola.shift(); continue; }
    const paso = ctx.pasos.shift();
    try { correrPaso(g, ctx, paso, ev); }
    catch (e) { ev.push({ tipo: "efecto_error", carta: ctx.carta, error: String(e.message || e) }); }
    if (g.pendiente && !g.jugadores[g.pendiente.jugador].pantallas) responderPendiente(g, g.pendiente.jugador, eleccionAutomatica(g), ev);
  }
  // Si un ataque estaba esperando que terminara una respuesta, se resuelve ahora
  if (!g.cola.length && !g.pendiente && g.ataque && g.ataque.respondido && g.fase !== "terminada") {
    const a = g.ataque;
    if (!a.anulado && buscarEnCampo(g, a.atacante)) {
      a.respondido = false;
      if (puedeResponder(g, a.defensores.map((x) => g.jugadores[x]))) { ev.push({ tipo: "esperando_respuesta", defensores: a.defensores }); return; }
      a.respondido = true;
    }
    resolverAtaque(g, ev);
    if (g.cola.length) ejecutar(g, ev);
  }
}
function eleccionAutomatica(g) {
  const p = g.pendiente;
  if (p.tipo === "opcion") return { opcion: 0 };
  const propias = p.opciones.every((o) => o.jugador === p.jugador && ["principal", "recursos", "sobrenatural"].includes(o.zona));
  const paraMi = /equip|toma|busca|coloca|cura/i.test(p.titulo);
  const orden = [...p.opciones].sort((a, b) => ((a.jugador === p.jugador) === (b.jugador === p.jugador) ? 0 : (a.jugador === p.jugador) === paraMi ? -1 : 1));
  return { uids: orden.slice(0, propias ? p.max : p.min).map((o) => o.uid) };
}
function anular(g, uid, ev) {
  const antes = g.cola.length;
  g.cola = g.cola.filter((c, i) => i === 0 || c.fuente !== uid || !["alBajar", "alActivar", "usar"].includes(c.nombre));
  ev.push({ tipo: "anulado", uid, cantidad: antes - g.cola.length });
  return antes !== g.cola.length;
}
const ABREN_VENTANA = ["bajar", "activar", "usar_efecto", "acuartelar", "equipar", "desde_reserva"];
function jugablesReaccion(g, j) {
  if (!j.pantallas || j.eliminado) return [];
  return [...j.mano, ...j.sobrenatural].filter((c) => {
    if (!tieneAccion(g, c, "reaccion") || !extraOk(g, j, c) || puedePagar(g, j, costoDe(g, c))) return false;
    return carta(g, c).tipo !== "unidad" || hayLugar(j, carta(g, c));
  }).map((c) => ({ uid: c.uid, como: "reaccion" }));
}
function abrirVentana(g, por, uid, ronda, ev) {
  if (g.fase !== "jugando") return;
  const l = ubicar(g, uid);
  if (!l) return;
  const jugadores = rivales(g, g.jugadores[por]).filter((x) => jugablesReaccion(g, x).length).map((x) => x.asiento);
  if (!jugadores.length) return;
  g.ventana = { por, uid, carta: l.inst.carta, jugadores, ronda };
  ev.push({ tipo: "esperando_reaccion", por, carta: l.inst.carta, jugadores });
}
function responderVentana(g, j, accion, ev) {
  const v = g.ventana;
  if (!v.jugadores.includes(j.asiento)) return mal("no_te_toca_responder");
  if (accion.uid === undefined) {
    v.jugadores = v.jugadores.filter((x) => x !== j.asiento);
    if (!v.jugadores.length) g.ventana = null;
    return { ok: true, eventos: ev };
  }
  if (!jugablesReaccion(g, j).some((x) => x.uid === Number(accion.uid))) return mal("esa_carta_no_se_puede_jugar_ahora");
  const l = ubicar(g, Number(accion.uid));
  const inst = l.inst;
  const enEspera = g.cola;
  g.cola = [];
  g._responde = { uid: v.uid, carta: v.carta };
  pagar(g, j, costoDe(g, inst));
  ponerEnJuego(g, j, inst, l, accion, "reaccion", ev);
  g._responde = null;
  g.cola = [...g.cola, ...enEspera];
  g.ventana = null;
  abrirVentana(g, j.asiento, inst.uid, v.ronda + 1, ev);
  return { ok: true, eventos: ev };
}
function ponerEnJuego(g, j, inst, l, accion, como, ev) {
  const c = carta(g, inst);
  if (c.tipo !== "unidad") { activarCarta(g, j, inst, l, ev, como); return; }
  l.quitar();
  const r = colocarEn(g, j, inst, accion.pos === "def" ? "def" : "atk", accion.zona);
  ev.push({ tipo: "bajada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, zona: r.zona, casilla: r.casilla, pos: inst.pos, costo: costoDe(g, inst), como });
  if (como === "emboscar") {
    delete g.ataque.directo;
    g.ataque.emboscadas = [...(g.ataque.emboscadas || []), inst.uid];
    if (g.ataque.emboscadas.length === 1) g.ataque.objetivo = inst.uid;
    ev.push({ tipo: "emboscada", jugador: j.asiento, uid: inst.uid, atacante: g.ataque.atacante });
  }
  if (c.genera) { const rec = g.equipos[j.equipo].recursos; for (const x of RECURSOS) rec[x] += c.genera[x] || 0; }
  pagarExtra(g, j, inst);
  disparar(g, inst, "alBajar", j.asiento);
}
function correrPaso(g, ctx, paso, ev) {
  const yo = g.jugadores[ctx.jugador];
  switch (paso.op) {
    // Elegir cartas: { de, filtro, min, max, titulo, guardar }
    case "elegir": {
      const cand = candidatos(g, ctx, paso.de, paso.filtro ? filtro(paso.filtro) : null, paso.costo);
      const max = Math.min(paso.max === undefined ? 1 : paso.max, cand.length);
      const min = Math.min(paso.min === undefined ? 0 : paso.min, max);
      if (max === 0) { ctx.vars[paso.guardar || "sel"] = []; return; }
      g.pendiente = {
        jugador: ctx.jugador, tipo: "cartas", titulo: paso.titulo || "Elige", carta: ctx.carta, min, max,
        opciones: cand.map((c) => ({ uid: c.inst.uid, carta: c.inst.carta, zona: c.zona, jugador: c.jugador })),
        guardar: paso.guardar || "sel",
      };
      return;
    }
    // Elegir una opción: { titulo, opciones: [texto], ramas: [[pasos], ...], si?: [fn(g,ctx) => bool] }
    case "opcion": {
      g.pendiente = { jugador: ctx.jugador, tipo: "opcion", titulo: paso.titulo || "Elige un efecto", carta: ctx.carta, opciones: paso.opciones, ramas: paso.ramas, min: 1, max: 1 };
      return;
    }
    // Mover lo elegido: { que: "sel", a: destino, pos }
    case "mover": {
      for (const inst of selDe(g, ctx, paso.que)) mover(g, inst, paso.a, paso.a === "mano" || paso.a === "colocar" ? yo : null, ev, paso);
      return;
    }
    case "fn": paso.f(g, ctx, ev, yo); return;
    default: throw new Error("paso_desconocido_" + paso.op);
  }
}
function selDe(g, ctx, nombre) {
  const v = ctx.vars[nombre || "sel"] || [];
  return v.map((x) => (x && x.uid !== undefined && !x.carta ? x : x)).filter(Boolean);
}
// Respuesta del jugador a la pregunta pendiente
function responderPendiente(g, asiento, accion, ev) {
  const p = g.pendiente;
  if (p.jugador !== asiento) return mal("esperando_a_otro_jugador");
  if (p.tipo === "opcion") {
    const i = Math.floor(Number(accion.opcion));
    if (!(i >= 0 && i < p.opciones.length)) return mal("opcion_invalida");
    g.pendiente = null;
    const ctx = g.cola[0];
    ctx.pasos.unshift(...(p.ramas[i] || []));
    ev.push({ tipo: "opcion_elegida", jugador: asiento, carta: p.carta, opcion: i, texto: p.opciones[i] });
  } else {
    const uids = Array.isArray(accion.uids) ? accion.uids.map(Number) : [];
    if (new Set(uids).size !== uids.length) return mal("repetida");
    if (uids.length < p.min || uids.length > p.max) return mal(`elige_entre_${p.min}_y_${p.max}`);
    const validas = new Set(p.opciones.map((o) => o.uid));
    if (!uids.every((u) => validas.has(u))) return mal("eleccion_invalida");
    const insts = uids.map((u) => ubicar(g, u)).filter(Boolean).map((l) => l.inst);
    g.pendiente = null;
    g.cola[0].vars[p.guardar] = insts;
    for (const x of g.jugadores) for (const m of ["principal", "recursos"]) if (p.opciones.some((o) => o.jugador === x.asiento && o.zona === m)) barajar(x[m]);
    ev.push({ tipo: "elegido", jugador: asiento, carta: p.carta, cantidad: insts.length });
  }
  return { ok: true, eventos: ev };
}
// ---- Pagar el costo de una carta ----
function puedePagar(g, j, costo) {
  const rec = g.equipos[j.equipo].recursos;
  for (const r of RECURSOS) if ((rec[r] || 0) < ((costo || {})[r] || 0)) return `falta_${r}`;
  return null;
}
function pagar(g, j, costo) { const rec = g.equipos[j.equipo].recursos; for (const r of RECURSOS) rec[r] -= (costo || {})[r] || 0; }
function costoDe(g, inst) { return carta(g, inst).costo || {}; }

// ---- Equipar una carta (objeto, suceso o unidad) a una unidad del tablero ----
function equiparA(g, obj, objetivo, ev, mods) {
  const l = ubicar(g, obj.uid);
  if (l) l.quitar();
  if (!Array.isArray(objetivo.equipos)) objetivo.equipos = [];
  objetivo.equipos.push(obj);
  obj.desequipoTurno = -1;
  for (const m of mods || []) modificar(objetivo, m.ataque, m.defensa, m.dura || "siempre", carta(g, obj).nombre, obj.uid);
  ev.push({ tipo: "equipada", uid: obj.uid, carta: obj.carta, objetivo: objetivo.uid });
}

// ---- ¿Qué cartas de la mano puede jugar este jugador como respuesta a un ataque? ----
function cabeEmboscada(g) {
  return (g.ataque.emboscadas || []).length < 1 + (g.ataque.grupo || []).length;
}
function jugablesDefensa(g, j) {
  if (!g.ataque || g.ataque.respondido || !g.ataque.defensores.includes(j.asiento) || g.pendiente) return [];
  const out = [];
  for (const c of [...j.mano, ...j.sobrenatural]) {
    const k = carta(g, c);
    const embosca = tieneAccion(g, c, "emboscar"), reacciona = tieneAccion(g, c, "reaccion");
    if (!embosca && !reacciona) continue;
    if (!extraOk(g, j, c)) continue;
    if (puedePagar(g, j, costoDe(g, c))) continue;
    if (k.tipo === "unidad" && !hayLugar(j, k)) continue;
    const cabe = k.tipo !== "unidad" || cabeEmboscada(g);
    if (!reacciona && !cabe) continue;
    out.push({ uid: c.uid, como: embosca && cabe ? "emboscar" : "reaccion" });
  }
  return out;
}
// ---- Responder a un ataque con una carta (sin límite de cartas por ataque) ----
function responderAtaque(g, j, accion, ev) {
  const ok = jugablesDefensa(g, j).find((x) => x.uid === Number(accion.uid));
  if (!ok) return mal("esa_carta_no_se_puede_jugar_ahora");
  const l = ubicar(g, ok.uid);
  const inst = l.inst;
  pagar(g, j, costoDe(g, inst));
  g.ataque.respondido = true;
  ponerEnJuego(g, j, inst, l, accion, ok.como, ev);
  abrirVentana(g, j.asiento, inst.uid, 1, ev);
  return { ok: true, eventos: ev };
}
// ---- Activar un suceso u objeto (ya pagado) ----
function activarCarta(g, j, inst, lugar, ev, como) {
  const def = EF.cartas[inst.carta] || {};
  const c = carta(g, inst);
  ev.push({ tipo: "activada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, como: como || "" });
  // ¿Se queda en la zona de sucesos permanentes? (efectos "En tablero" que no se equipan)
  const queda = !!def.permanente;
  if (lugar.zona !== "permanentes") {
    lugar.quitar();
    if (queda) { const k = casillaLibre(j, "permanentes"); if (k >= 0) j.permanentes[k] = inst; else { j.reciclaje.push(inst); } }
    else j.reciclaje.push(inst); // queda "en uso" en el reciclaje mientras se resuelve (los equipos lo sacan de ahí)
  } else if (!queda) { lugar.quitar(); j.reciclaje.push(inst); }
  if (como !== "gratis") pagarExtra(g, j, inst);
  if (def.alActivar) disparar(g, inst, "alActivar", j.asiento, { como });
  else ev.push({ tipo: "efecto_pendiente", carta: inst.carta, nota: "efecto_todavia_no_programado" });
}

// Costos extra (sacrificios, requisitos): los define efectos.js con { puede(g, j, inst), pasos }
function extraOk(g, j, inst) {
  const k = carta(g, inst);
  const d = (EF.cartas[inst.carta] || {}).costoExtra;
  if (!k.costoExtra && !d) return true;
  return !!(d && d.puede(g, j, inst));
}
function pagarExtra(g, j, inst) {
  const d = (EF.cartas[inst.carta] || {}).costoExtra;
  if (d && d.pasos) encolar(g, j.asiento, inst, typeof d.pasos === "function" ? (gg, ctx) => d.pasos(gg, ctx, inst) : d.pasos, "costo_extra");
}
// Disparadores de las cartas
function disparar(g, inst, cuando, jugador, extra) {
  const def = EF.cartas[inst.carta];
  if (!def || !def[cuando]) return false;
  const pasos = def[cuando];
  encolar(g, jugador, inst, typeof pasos === "function" ? (gg, ctx) => pasos(gg, ctx, inst, extra) : pasos, cuando);
  return true;
}

// ------------------------------------------------------------------
// Jugadas
// ------------------------------------------------------------------
function jugar(g, asiento, accion) {
  const r = jugarInterno(g, asiento, accion);
  if (!r.ok) return r;
  if (ABREN_VENTANA.includes(accion.tipo)) abrirVentana(g, asiento, Number(accion.uid), 0, r.eventos);
  ejecutar(g, r.eventos);
  return r;
}
function jugarInterno(g, asiento, accion) {
  if (g.fase === "terminada") return mal("partida_terminada");
  const j = g.jugadores[asiento];
  if (!j) return mal("jugador_no_existe");
  if (!accion || typeof accion.tipo !== "string") return mal("accion_invalida");
  const ev = [];
  const t = accion.tipo;

  // ---- Rendirse: en cualquier momento ----
  if (t === "rendirse") {
    if (j.eliminado) return mal("ya_eliminado");
    eliminar(g, j, ev, "se_rindio");
    // Lo que una carta le estaba preguntando a este jugador se cancela (para que no se trabe la partida)
    if (g.pendiente && g.pendiente.jugador === asiento) g.pendiente = null;
    g.cola = g.cola.filter((c) => c.jugador !== asiento);
    if (g.ventana) {
      g.ventana.jugadores = g.ventana.jugadores.filter((x) => x !== asiento);
      if (!g.ventana.jugadores.length || g.ventana.por === asiento) g.ventana = null;
    }
    if (g.ataque && g.ataque.defensores.includes(asiento)) g.ataque.defensores = g.ataque.defensores.filter((x) => x !== asiento);
    if (g.fase !== "terminada" && g.fase === "jugando" && g.actual === asiento) { g.cola = []; g.pendiente = null; g.ataque = null; pasarTurno(g, ev); }
    else if (g.fase === "jugando") { if (g.ataque && !g.ataque.defensores.length) g.ataque.respondido = true; ejecutar(g, ev); }
    return { ok: true, eventos: ev };
  }

  // ---- Mano inicial: cada uno elige cuántas de las 5 saca de Recursos ----
  if (g.fase === "mano_inicial") {
    if (t !== "mano_inicial") return mal("primero_elige_mano_inicial");
    if (j.listo) return mal("ya_elegiste");
    const deRecursos = Math.floor(Number(accion.de_recursos) || 0);
    if (deRecursos < 0 || deRecursos > REGLAS.manoInicial) return mal("cantidad_invalida");
    for (let i = 0; i < REGLAS.manoInicial; i++) robar(g, j, i < deRecursos ? "recursos" : "principal", ev);
    j.listo = true;
    if (g.jugadores.every((x) => x.listo)) {
      g.fase = "jugando";
      g.actual = 0;
      empezarTurno(g, ev);
    }
    return { ok: true, eventos: ev };
  }

  if (g.ventana) {
    if (t !== "responder") return mal("esperando_reaccion");
    return responderVentana(g, j, accion, ev);
  }

  // ---- Una carta le está preguntando algo a un jugador: solo se responde eso ----
  if (g.pendiente) {
    if (t !== "elegir") return mal("primero_elige");
    return responderPendiente(g, asiento, accion, ev);
  }

  // ---- Responder a un ataque (le toca al defensor, no al del turno) ----
  if (g.ataque && !g.ataque.respondido) {
    if (t !== "responder") return mal("esperando_respuesta_al_ataque");
    if (!g.ataque.defensores.includes(asiento)) return mal("no_te_toca_responder");
    if (accion.uid === undefined) { resolverAtaque(g, ev); return { ok: true, eventos: ev }; } // no responder
    return responderAtaque(g, j, accion, ev);
  }
  if (g.ataque) return mal("se_esta_resolviendo_el_ataque");

  if (asiento !== g.actual) return mal("no_es_tu_turno");
  const e = g.etapa;
  const enNucleo = e === "nucleo1" || e === "nucleo2";

  switch (t) {
    // ---------- Robo de inicio de turno ----------
    case "robar": {
      if (e !== "robo") return mal("ya_robaste");
      const mazo = accion.mazo === "recursos" ? "recursos" : "principal";
      if (!robar(g, j, mazo, ev)) return mal("mazo_vacio");
      g.etapa = "nucleo1";
      ev.push({ tipo: "etapa", etapa: g.etapa });
      return { ok: true, eventos: ev };
    }

    // ---------- Bajar unidad o estructura ----------
    case "bajar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      if (g.cont.bajadas >= REGLAS.bajadasPorTurno) return mal("limite_de_bajadas");
      const desde = accion.desde === "sobrenatural" ? "sobrenatural" : "mano";
      const lista = j[desde];
      const inst = lista.find((c) => c.uid === accion.uid);
      if (!inst) return mal("carta_no_esta");
      const c = carta(g, inst);
      if (c.tipo !== "unidad" && c.tipo !== "estructura") return mal("solo_unidades_o_estructuras");
      // Unidades a la zona de batalla, estructuras a la defensiva
      const zona = c.tipo === "estructura" ? "defensa" : (accion.zona === "defensa" ? "defensa" : "batalla");
      if (!zonasDe(c).includes(zona)) return mal("unidad_inmovil_solo_en_la_zona_de_batalla");
      const casilla = Math.floor(Number(accion.casilla));
      if (!(casilla >= 0 && casilla < j[zona].length)) return mal("casilla_invalida");
      if (j[zona][casilla]) return mal("casilla_ocupada");
      if (!extraOk(g, j, inst)) return mal("falta_costo_extra"); // sacrificios, requisitos
      const costo = c.costo || {};
      const rec = g.equipos[j.equipo].recursos;
      for (const r of RECURSOS) if ((rec[r] || 0) < (costo[r] || 0)) return mal(`falta_${r}`);
      for (const r of RECURSOS) rec[r] -= costo[r] || 0;
      sacarDe(lista, inst.uid);
      inst.pos = accion.pos === "def" ? "def" : "atk";
      j[zona][casilla] = inst;
      g.cont.bajadas++;
      ev.push({ tipo: "bajada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, zona, casilla, pos: inst.pos, costo });
      pagarExtra(g, j, inst); // primero se paga el costo extra (va primero en la cola)
      disparar(g, inst, "alBajar", j.asiento); // efecto "(Al bajar)"
      if (tieneAccion(g, inst, "lealtad") && EF.lealtad) encolar(g, j.asiento, inst, EF.lealtad(g, inst), "lealtad");
      // Las unidades generan al bajar (las estructuras bajadas NO generan)
      if (c.tipo === "unidad" && c.genera) {
        for (const r of RECURSOS) rec[r] += c.genera[r] || 0;
        ev.push({ tipo: "genera", equipo: j.equipo, recursos: c.genera });
      }
      return { ok: true, eventos: ev };
    }

    // ---------- Acuartelar (desde el campo) ----------
    case "acuartelar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const lugarE = buscarEnCampo(g, accion.estructura);
      if (!lugarE || lugarE.jug !== j) return mal("estructura_no_esta");
      const est = lugarE.inst;
      const regla = reglaCuartel(carta(g, est));
      if (!regla) return mal("esa_estructura_no_acuartela");
      if (!Array.isArray(est.acuartelados)) est.acuartelados = [];
      if (est.acuartelados.length >= regla.max) return mal("cuartel_lleno");
      const lugarU = buscarEnCampo(g, accion.uid);
      if (!lugarU) return mal(ubicar(g, Number(accion.uid)) ? "primero_bajala_al_tablero" : "carta_no_esta");
      if (lugarU.jug !== j) return mal("carta_no_esta");
      const inst = lugarU.inst;
      const c = carta(g, inst);
      const motivo = motivoNoCabe(regla, c);
      if (motivo) return mal(motivo);
      // Reglamento: cada carta se puede acuartelar una vez por turno
      if (inst.acuarteloTurno === g.turno) return mal("ya_se_acuartelo_este_turno");
      if (c.movil === false) return mal("carta_inmovil");
      if (inst.ataco) return mal("ya_ataco_este_turno");
      j[lugarU.zona][lugarU.casilla] = null;
      // La estructura gana +1 según su posición: en defensa +1 DEF, en ataque +1 ATK
      inst.bonoCuartel = ["atk", "def"].includes(accion.bono) ? accion.bono : est.pos === "atk" ? "atk" : "def";
      inst.acuarteloTurno = g.turno;
      est.acuartelados.push(inst);
      ev.push({ tipo: "acuartelada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, estructura: est.uid, desde: "campo", bono: inst.bonoCuartel });
      return { ok: true, eventos: ev };
    }

    // ---------- Sacar del cuartel (puede atacar ese mismo turno) ----------
    case "desacuartelar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const lugar = buscarEnCuartel(j, accion.uid);
      if (!lugar) return mal("carta_no_esta");
      const zona = accion.zona === "defensa" ? "defensa" : "batalla";
      const casilla = Math.floor(Number(accion.casilla));
      if (!(casilla >= 0 && casilla < j[zona].length)) return mal("casilla_invalida");
      if (j[zona][casilla]) return mal("casilla_ocupada");
      const inst = lugar.inst;
      lugar.est.acuartelados.splice(lugar.i, 1);
      if (accion.pos === "atk" || accion.pos === "def") inst.pos = accion.pos;
      j[zona][casilla] = inst;
      const de = EF.cartas[lugar.est.carta];
      if (de && de.alDesacuartelar) de.alDesacuartelar(g, inst); // Pirca: +1/+1 al salir
      ev.push({ tipo: "desacuartelada", jugador: j.asiento, uid: inst.uid, carta: inst.carta, estructura: lugar.est.uid, zona, casilla, pos: inst.pos });
      return { ok: true, eventos: ev };
    }

    // ---------- Activar un suceso u objeto ----------
    case "activar": {
      if (e === "robo") return mal("primero_roba");
      const l = ubicar(g, Number(accion.uid));
      if (!l || l.jug !== j || l.zona !== "mano") return mal("carta_no_esta");
      const c = carta(g, l.inst);
      if (c.tipo !== "suceso" && c.tipo !== "objeto") return mal("solo_sucesos_u_objetos");
      if (!extraOk(g, j, l.inst)) return mal("falta_costo_extra");
      const falta = puedePagar(g, j, costoDe(g, l.inst));
      if (falta) return mal(falta);
      const def = EF.cartas[l.inst.carta] || {};
      if (def.permanente && casillaLibre(j, "permanentes") < 0) return mal("zona_permanente_llena");
      if (def.soloEquipa && !candidatos(g, { jugador: asiento, carta: l.inst.carta, fuente: l.inst.uid }, [{ j: "todos", zona: "campo" }], filtro({ ...def.equipa.objetivo, noEquipada: true })).length) return mal("no_hay_a_quien_equipar");
      pagar(g, j, costoDe(g, l.inst));
      activarCarta(g, j, l.inst, l, ev, "");
      return { ok: true, eventos: ev };
    }

    // ---------- Equipar una unidad del campo a otra (Caballo Andaluz, Demonio Legión) ----------
    case "equipar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const lu = buscarEnCampo(g, Number(accion.uid));
      const lo = buscarEnCampo(g, Number(accion.objetivo));
      if (!lu || lu.jug !== j || !lo || lo.jug !== j || lu.inst === lo.inst) return mal("carta_no_esta");
      const def = EF.cartas[lu.inst.carta] || {};
      if (!def.equipable) return mal("esta_carta_no_se_equipa");
      if (!filtro(def.equipable.objetivo)(g, lo.inst)) return mal("no_se_puede_equipar_ahi");
      if (yaEquipada(g, lo.inst, lu.inst.carta)) return mal("ya_tiene_una_carta_igual_equipada");
      const c = carta(g, lu.inst);
      equiparA(g, lu.inst, lo.inst, ev, [{ ataque: ataqueDe(g, lu.inst), defensa: defensaDe(g, lu.inst), dura: "siempre" }]);
      void c;
      return { ok: true, eventos: ev };
    }

    // ---------- Desequipar un objeto: moverlo a otra unidad o al mausoleo (1 vez por turno) ----------
    case "desequipar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const l = ubicar(g, Number(accion.uid));
      if (!l || l.zona !== "equipo" || l.jug !== j) return mal("carta_no_esta");
      const c = carta(g, l.inst);
      if (c.tipo !== "objeto") return mal("solo_objetos_se_desequipan");
      if (l.inst.desequipoTurno === g.turno) return mal("ya_se_desequipo_este_turno");
      const def = EF.cartas[l.inst.carta] || {};
      // Lo que el objeto le daba al portador (Guallcanga: solo defensa, Báculo: inbloqueable) se recalcula al quitarlo
      const recalcular = (u) => { if (!u) return; const eq = u.equipos || []; u.soloDefensa = eq.some((x) => x.carta === "AHA-22"); u.inbloqueable = eq.some((x) => x.carta === "GL-10"); };
      if (accion.objetivo === undefined) { l.quitar(); recalcular(l.portador); limpiarInst(l.inst); j.mausoleo.push(l.inst); ev.push({ tipo: "movida", uid: l.inst.uid, carta: l.inst.carta, de: "equipo", a: "mausoleo", jugador: j.asiento }); return { ok: true, eventos: ev }; }
      const lo = buscarEnCampo(g, Number(accion.objetivo));
      if (!lo || lo.jug !== j || lo.inst === l.portador) return mal("objetivo_invalido");
      if (def.equipa && !filtro(def.equipa.objetivo)(g, lo.inst)) return mal("no_se_puede_equipar_ahi");
      if (yaEquipada(g, lo.inst, l.inst.carta)) return mal("ya_tiene_una_carta_igual_equipada");
      const obj = l.inst;
      const antes = l.portador;
      equiparA(g, obj, lo.inst, ev, def.equipa ? def.equipa.mods : []);
      recalcular(antes); recalcular(lo.inst);
      if (lo.inst.soloDefensa) lo.inst.pos = "def";
      obj.desequipoTurno = g.turno;
      return { ok: true, eventos: ev };
    }

    // ---------- Activar un efecto de "En tablero" de una carta (los que se usan 1 vez por turno) ----------
    case "usar_efecto": {
      const lu = ubicar(g, Number(accion.uid));
      if (!lu || lu.jug !== j || !["batalla", "defensa", "cuartel", "permanentes"].includes(lu.zona)) return mal("carta_no_esta");
      const def = EF.cartas[lu.inst.carta] || {};
      if (!def.usar) return mal("esta_carta_no_tiene_efecto_para_usar");
      if (def.usar.etapas && !def.usar.etapas.includes(e)) return mal("no_se_puede_usar_ahora");
      if (lu.inst.usoTurno === g.turno) return mal("ya_se_uso_este_turno");
      lu.inst.usoTurno = g.turno;
      encolar(g, j.asiento, lu.inst, (gg, ctx) => def.usar.pasos(gg, ctx, lu.inst), "usar");
      ev.push({ tipo: "efecto_usado", jugador: j.asiento, uid: lu.inst.uid, carta: lu.inst.carta });
      return { ok: true, eventos: ev };
    }

    case "desde_mausoleo": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const inst = j.mausoleo.find((c) => c.uid === Number(accion.uid));
      const def = inst && (EF.cartas[inst.carta] || {}).enMausoleo;
      if (!def) return mal("carta_no_esta");
      if (!def.puede(g, j, inst)) return mal("no_cumple_la_condicion");
      mover(g, inst, "mano", j, ev);
      return { ok: true, eventos: ev };
    }

    // Hospitalidad (N): quita Herida y Contusión a N cartas de tu tablero (1 vez por turno por carta)
    case "hospitalidad": {
      if (e === "robo") return mal("primero_roba");
      const lu = ubicar(g, Number(accion.uid));
      if (!lu || lu.jug !== j || !["batalla", "defensa", "cuartel", "permanentes"].includes(lu.zona)) return mal("carta_no_esta");
      if (!tieneAccion(g, lu.inst, "hospitalidad")) return mal("esta_carta_no_tiene_hospitalidad");
      if (lu.inst.hospTurno === g.turno) return mal("ya_se_uso_este_turno");
      const n = Number(carta(g, lu.inst).hospitalidad) || 1;
      const heridas = cartasEnTablero(j).filter((c) => (c.herida || 0) + (c.contusion || 0) > 0);
      if (!heridas.length) return mal("no_hay_cartas_heridas");
      lu.inst.hospTurno = g.turno;
      encolar(g, j.asiento, lu.inst, [
        { op: "elegir", de: [{ j: "yo", zona: "tablero" }], filtro: { si: (gg, c) => (c.herida || 0) + (c.contusion || 0) > 0 }, min: 1, max: n, titulo: `Hospitalidad: cura ${n} carta(s)` },
        { op: "fn", f: (gg, ctx, ev2) => { for (const c of ctx.vars.sel || []) { curar(c); ev2.push({ tipo: "curada", uid: c.uid }); } } },
      ], "hospitalidad");
      ev.push({ tipo: "efecto_usado", jugador: j.asiento, uid: lu.inst.uid, carta: lu.inst.carta, accion: "hospitalidad" });
      return { ok: true, eventos: ev };
    }

    // ---------- Estructura como recurso ----------
    case "jugar_recurso": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const inst = j.mano.find((c) => c.uid === accion.uid);
      if (!inst) return mal("carta_no_esta");
      const c = carta(g, inst);
      if (c.tipo !== "estructura") return mal("solo_estructuras");
      sacarDe(j.mano, inst.uid);
      j.reciclaje.push(inst);
      const rec = g.equipos[j.equipo].recursos;
      for (const r of RECURSOS) rec[r] += (c.genera || {})[r] || 0;
      ev.push({ tipo: "recurso", jugador: j.asiento, uid: inst.uid, carta: inst.carta, recursos: c.genera || {} });
      return { ok: true, eventos: ev };
    }

    // ---------- Cambiar posición o casilla ----------
    case "cambiar": {
      if (!enNucleo) return mal("solo_en_nucleo");
      const lugar = buscarEnCampo(g, accion.uid);
      if (!lugar || lugar.jug !== j) return mal("carta_no_esta");
      const inst = lugar.inst;
      if (carta(g, inst).movil === false) return mal("carta_inmovil");
      if (inst.ataco) return mal("ya_ataco_este_turno");
      if (accion.pos === "atk" && inst.soloDefensa) return mal("esta_carta_solo_puede_defender");
      if ((accion.pos === "atk" || accion.pos === "def") && accion.pos !== inst.pos) {
        inst.pos = accion.pos;
      }
      if (accion.zona !== undefined) {
        const zona = accion.zona === "defensa" ? "defensa" : "batalla";
        const casilla = Math.floor(Number(accion.casilla));
        if (!(casilla >= 0 && casilla < j[zona].length)) return mal("casilla_invalida");
        const otra = j[zona][casilla];
        if (otra === inst) return mal("ya_esta_en_esa_casilla");
        if (inst.movioTurno === g.turno) return mal("esa_carta_ya_se_movio_este_turno");
        if (otra && otra.movioTurno === g.turno) return mal("la_otra_carta_ya_se_movio_este_turno");
        if (otra && carta(g, otra).movil === false) return mal("la_otra_carta_es_inmovil");
        if (otra && otra.ataco) return mal("la_otra_carta_ya_ataco");
        if (carta(g, inst).tipo === "estructura" && zona !== "defensa") return mal("estructura_solo_en_defensa");
        if (otra && carta(g, otra).tipo === "estructura" && lugar.zona !== "defensa") return mal("estructura_solo_en_defensa");
        j[lugar.zona][lugar.casilla] = otra; // intercambio (o deja vacío)
        j[zona][casilla] = inst;
        inst.movioTurno = g.turno;
        if (otra) otra.movioTurno = g.turno;
      }
      ev.push({ tipo: "cambio", jugador: j.asiento, uid: inst.uid, pos: inst.pos, zona: accion.zona, casilla: accion.casilla });
      return { ok: true, eventos: ev };
    }

    // ---------- Mulligan ----------
    case "mulligan": {
      if (!enNucleo) return mal("solo_en_nucleo");
      if (g.cont.mulligans >= REGLAS.mulligansPorTurno) return mal("limite_de_mulligan");
      const inst = j.mano.find((c) => c.uid === accion.uid);
      if (!inst) return mal("carta_no_esta");
      const de = accion.robar_de === "recursos" ? "recursos" : "principal";
      // Al fondo de su mazo
      const mazoDeVuelta = inst.origen === "recursos" ? "recursos" : "principal";
      if (inst.origen === "sobrenatural") return mal("no_aplica");
      if (j[de].length === 0 && !(de === mazoDeVuelta)) return mal("mazo_vacio");
      sacarDe(j.mano, inst.uid);
      j[mazoDeVuelta].push(inst);
      g.cont.mulligans++;
      // uid y a qué mazo vuelve (para la animación); la carta solo la ve su dueño
      ev.push({ tipo: "mulligan", jugador: j.asiento, uid: inst.uid, a: mazoDeVuelta, robar_de: de, privado: { carta: inst.carta } });
      robar(g, j, de, ev);
      for (const eq of new Set(rivales(g, j).map((o) => o.equipo))) darPuntos(g, eq, 1, ev, "mulligan_rival");
      return { ok: true, eventos: ev };
    }

    // ---------- Enviar a la reserva ----------
    case "a_reserva": {
      if (!enNucleo) return mal("solo_en_nucleo");
      if (g.cont.retiradas >= REGLAS.retiradasPorTurno) return mal("limite_de_retiradas");
      const lugar = buscarEnCampo(g, accion.uid);
      if (!lugar || lugar.jug !== j) return mal("carta_no_esta");
      const inst = lugar.inst;
      const c = carta(g, inst);
      if (c.tipo !== "unidad" || c.clase !== "comun" || !["humano", "animal"].includes(c.especie)) return mal("solo_humano_o_animal_comun");
      if (c.movil === false) return mal("carta_inmovil");
      if (inst.ataco) return mal("ya_ataco_este_turno");
      if (inst.salioDeReserva) return mal("salio_de_reserva_este_turno");
      j[lugar.zona][lugar.casilla] = null;
      soltarEquipos(g, inst, ev);
      limpiarInst(inst);
      inst.entroReserva = g.turno; // no se puede sacar en este mismo turno
      j.reserva.push(inst);
      g.cont.retiradas++;
      ev.push({ tipo: "a_reserva", jugador: j.asiento, uid: inst.uid });
      return { ok: true, eventos: ev };
    }

    // ---------- Colocar desde la reserva (no genera, no cuenta como bajada) ----------
    case "desde_reserva": {
      if (!enNucleo) return mal("solo_en_nucleo");
      if (g.cont.desdeReserva >= REGLAS.desdeReservaPorTurno) return mal("limite_desde_reserva");
      const inst = j.reserva.find((c) => c.uid === accion.uid);
      if (!inst) return mal("carta_no_esta");
      if (inst.entroReserva === g.turno) return mal("espera_un_turno_para_sacarla");
      const zona = accion.zona === "defensa" ? "defensa" : "batalla";
      const casilla = Math.floor(Number(accion.casilla));
      if (!(casilla >= 0 && casilla < j[zona].length)) return mal("casilla_invalida");
      if (j[zona][casilla]) return mal("casilla_ocupada");
      sacarDe(j.reserva, inst.uid);
      inst.pos = accion.pos === "def" ? "def" : "atk";
      inst.salioDeReserva = true;
      j[zona][casilla] = inst;
      g.cont.desdeReserva++;
      ev.push({ tipo: "desde_reserva", jugador: j.asiento, uid: inst.uid, carta: inst.carta, zona, casilla, pos: inst.pos });
      return { ok: true, eventos: ev };
    }

    // ---------- Pasar a la batalla (una sola vez) ----------
    case "ir_batalla": {
      if (e !== "nucleo1") return mal("solo_desde_nucleo1");
      g.etapa = "batalla";
      ev.push({ tipo: "etapa", etapa: g.etapa });
      return { ok: true, eventos: ev };
    }

    // ---------- Atacar ----------
    case "atacar": {
      if (e !== "batalla") return mal("solo_en_batalla");
      const lugarA = buscarEnCampo(g, accion.uid);
      if (!lugarA || lugarA.jug !== j) return mal("carta_no_esta");
      const atacante = lugarA.inst;
      if (atacante.pos !== "atk") return mal("debe_estar_en_ataque");
      if (atacante.noAtacaHasta !== undefined && g.turno <= atacante.noAtacaHasta) return mal("esta_carta_no_puede_atacar_este_turno");
      if (j.sinBatallaHasta !== undefined && g.turno <= j.sinBatallaHasta) return mal("tu_fase_de_batalla_fue_anulada");
      if (atacante.soloDefensa) return mal("esta_carta_solo_puede_defender");
      if (atacante.ataco) return mal("ya_ataco");
      if (estructuraInactiva(g, atacante)) return mal("una_estructura_inactiva_no_puede_atacar");
      const desdeAtras = lugarA.zona === "defensa" && carta(g, atacante).tipo === "unidad";
      if (desdeAtras && Array.isArray(accion.agrupar) && accion.agrupar.length) return mal("desde_la_zona_defensiva_no_se_agrupa");
      if (desdeAtras && accion.jugador !== undefined) return mal("desde_la_zona_defensiva_no_se_ataca_directo");

      // Agrupar: otras cartas tuyas con Agrupar se suman al ataque
      const grupo = [];
      for (const u of Array.isArray(accion.agrupar) ? accion.agrupar : []) {
        const lu = buscarEnCampo(g, Number(u));
        if (!lu || lu.jug !== j || lu.zona !== "batalla" || lu.inst === atacante || grupo.includes(lu.inst.uid)) return mal("carta_del_grupo_invalida");
        const x = lu.inst;
        if (!tieneAccion(g, x, "agrupar") || !tieneAccion(g, atacante, "agrupar")) return mal("solo_cartas_con_agrupar");
        if (x.sinAgrupar === g.turno || atacante.sinAgrupar === g.turno) return mal("no_puede_agruparse_en_este_ataque");
        if (![atacante.uid, ...grupo].every((y) => seAgrupan(g, buscarEnCampo(g, y).inst, x))) return mal("esas_cartas_no_se_agrupan_entre_si");
        if (estructuraInactiva(g, x)) return mal("una_estructura_inactiva_no_puede_atacar");
        if (x.pos !== "atk" || x.ataco || x.soloDefensa || (x.noAtacaHasta !== undefined && g.turno <= x.noAtacaHasta)) return mal("esa_carta_no_puede_atacar");
        grupo.push(x.uid);
      }
      if (grupo.length && g.jugadores.some((x) => cartasEnTablero(x).some((c) => (EF.cartas[c.carta] || {}).anulaAgrupar))) return mal("agrupar_esta_anulado");
      const demoledor = tieneAccion(g, atacante, "demoledor") && grupo.every((u) => tieneAccion(g, buscarEnCampo(g, u).inst, "demoledor"));
      const conEstructura = [atacante.uid, ...grupo].some((u) => esEstructura(g, buscarEnCampo(g, u).inst));
      let rival, ataque;
      if (accion.jugador !== undefined) {
        if (conEstructura) return mal("las_estructuras_solo_atacan_unidades");
        rival = g.jugadores[Number(accion.jugador)];
        if (!rival || rival.equipo === j.equipo || rival.eliminado) return mal("rival_invalido");
        if (!puedeAtacarDirecto(g, rival, demoledor)) {
          if (!demoledor && enCampo(g, rival, "unidad").length > 0) return mal("primero_derrota_sus_unidades");
          return mal("primero_derrota_sus_estructuras");
        }
        ataque = { atacante: atacante.uid, directo: rival.asiento, demoledor };
      } else {
        const lugarD = buscarEnCampo(g, accion.objetivo);
        if (!lugarD) return mal("objetivo_no_esta");
        rival = lugarD.jug;
        if (rival.equipo === j.equipo) return mal("no_puedes_atacar_a_tu_equipo");
        if (conEstructura && esEstructura(g, lugarD.inst)) return mal("las_estructuras_solo_atacan_unidades");
        if (conEstructura && lugarD.zona !== "batalla") return mal("las_estructuras_solo_atacan_a_la_zona_de_batalla");
        if (desdeAtras && lugarD.zona !== "batalla") return mal("desde_la_zona_defensiva_solo_se_ataca_a_la_zona_de_batalla");
        // Las estructuras solo se atacan cuando el rival ya no tiene unidades (salvo Demoledor)
        // Las estructuras solo se atacan cuando el rival ya no tiene unidades en su zona de batalla (salvo Demoledor)
        if (carta(g, lugarD.inst).tipo === "estructura" && !demoledor && unidadesEnBatalla(g, rival).length > 0) return mal("primero_derrota_sus_unidades");
        ataque = { atacante: atacante.uid, objetivo: lugarD.inst.uid };
      }
      // Defienden el atacado y, en 2v2, su compañero
      const defensores = g.jugadores.filter((o) => o.equipo === rival.equipo && !o.eliminado);
      ataque.defensores = defensores.map((o) => o.asiento);
      if (grupo.length) ataque.grupo = grupo;
      g.ataque = ataque;
      ev.push({ tipo: "ataque", jugador: j.asiento, ...ataque });
      if (!puedeResponder(g, defensores)) resolverAtaque(g, ev);
      else ev.push({ tipo: "esperando_respuesta", defensores: ataque.defensores });
      return { ok: true, eventos: ev };
    }

    // ---------- Núcleo 2 ----------
    case "ir_nucleo2": {
      if (e !== "batalla" && e !== "nucleo1") return mal("no_se_puede_ahora");
      g.etapa = "nucleo2"; // desde núcleo 1 = no quiso atacar
      ev.push({ tipo: "etapa", etapa: g.etapa });
      return { ok: true, eventos: ev };
    }

    // ---------- Descartar (para bajar a 10 cartas) ----------
    case "descartar": {
      if (e === "robo") return mal("no_se_puede_ahora");
      // Solo para bajar a 10 cartas al final del turno (los demás descartes los hacen los efectos)
      if (j.mano.length <= REGLAS.limiteMano) return mal("solo_si_tienes_mas_de_10");
      const inst = sacarDe(j.mano, accion.uid);
      if (!inst) return mal("carta_no_esta");
      j.mausoleo.push(inst);
      ev.push({ tipo: "descarte", jugador: j.asiento, uid: inst.uid, carta: inst.carta });
      return { ok: true, eventos: ev };
    }

    // ---------- Terminar turno ----------
    case "terminar_turno": {
      if (e === "robo") return mal("primero_roba");
      if (j.mano.length > REGLAS.limiteMano) return mal(`descarta_hasta_${REGLAS.limiteMano}`);
      ev.push({ tipo: "fin_turno", jugador: j.asiento });
      pasarTurno(g, ev);
      return { ok: true, eventos: ev };
    }
  }
  return mal("accion_desconocida");
}

// ------------------------------------------------------------------
// Lo que ve cada jugador (aquí se esconden las manos y los mazos)
// ------------------------------------------------------------------
function usos(g, inst, asiento) {
  const def = EF.cartas[inst.carta] || {}, out = {};
  const miTurno = g.fase === "jugando" && g.actual === asiento && g.etapa !== "robo";
  const j = g.jugadores[asiento];
  if (def.usar) out.efecto = miTurno && inst.usoTurno !== g.turno && (!def.usar.etapas || def.usar.etapas.includes(g.etapa)) ? 1 : 2;
  if (tieneAccion(g, inst, "hospitalidad")) out.hosp = miTurno && inst.hospTurno !== g.turno && cartasEnTablero(j).some((c) => (c.herida || 0) + (c.contusion || 0) > 0) ? 1 : 2;
  return out;
}
function portadores(g, asiento, idCarta, objetivo, menos) {
  if (!objetivo) return [];
  const sirve = filtro(objetivo), j = g.jugadores[asiento];
  return [...j.batalla, ...j.defensa].filter((c) => c && !menos.includes(c) && sirve(g, c) && !yaEquipada(g, c, idCarta)).map((c) => c.uid);
}
function vistaCarta(g, inst, asiento) {
  if (!inst) return null;
  const regla = reglaCuartel(carta(g, inst));
  const cuartel = regla ? { max: regla.max, especies: regla.especies, comun: regla.comun, espiritista: regla.espiritista, unidades: (inst.acuartelados || []).map((u) => ({ uid: u.uid, carta: u.carta, pos: u.pos, bono: bonoDe(inst, u), herida: u.herida || 0, contusion: u.contusion || 0, ...(asiento === undefined ? {} : usos(g, u, asiento)) })) } : undefined;
  const defEf = EF.cartas[inst.carta] || {};
  const nucleo = asiento !== undefined && g.actual === asiento && ["nucleo1", "nucleo2"].includes(g.etapa);
  const extra = asiento === undefined ? {} : usos(g, inst, asiento);
  if (asiento !== undefined) {
    const ag = agrupaCon(g, g.jugadores[asiento], inst);
    if (ag.length) extra.agrupa_con = ag;
    if (nucleo && carta(g, inst).movil !== false && !inst.ataco && inst.movioTurno !== g.turno) {
      const l = buscarEnCampo(g, inst.uid), mia = g.jugadores[asiento], esE = (c) => carta(g, c).tipo === "estructura";
      if (l) extra.cambia_con = ["batalla", "defensa"].flatMap((z) => mia[z].filter((c) => c && c !== inst && carta(g, c).movil !== false && !c.ataco && c.movioTurno !== g.turno && !(esE(inst) && z !== "defensa") && !(esE(c) && l.zona !== "defensa")).map((c) => c.uid));
    }
  }
  if (nucleo && defEf.equipable) extra.equipa_a = portadores(g, asiento, inst.carta, defEf.equipable.objetivo, [inst]);
  return {
    cuartel,
    uid: inst.uid, carta: inst.carta, pos: inst.pos,
    ataque: ataqueDe(g, inst), defensa: defensaDe(g, inst),
    herida: inst.herida, contusion: inst.contusion, ataco: inst.ataco,
    equipos: (inst.equipos || []).map((e) => {
      const o = { uid: e.uid, carta: e.carta };
      if (nucleo && carta(g, e).tipo === "objeto" && e.desequipoTurno !== g.turno) o.mover_a = portadores(g, asiento, e.carta, ((EF.cartas[e.carta] || {}).equipa || {}).objetivo || { tipo: "unidad" }, [inst]);
      return o;
    }),
    ...extra,
    no_ataca: inst.noAtacaHasta !== undefined && g.turno <= inst.noAtacaHasta, solo_defensa: !!inst.soloDefensa,
    base_ataque: carta(g, inst).ataque || 0, base_defensa: carta(g, inst).defensa || 0,
    bonos: bonos(g, inst).filter((b) => b.ataque || b.defensa),
  };
}
function noAlcanza(g, j, c) {
  if (!["suceso", "objeto"].includes(carta(g, c).tipo)) return {};
  const no = puedePagar(g, j, costoDe(g, c)) || (extraOk(g, j, c) ? null : "falta_costo_extra");
  return no ? { no } : {};
}
function noSirven(g, p) {
  const j = g.jugadores[p.jugador], zonas = new Set(p.opciones.filter((o) => o.jugador === p.jugador).map((o) => o.zona));
  const si = new Set(p.opciones.map((o) => o.uid)), out = new Set();
  for (const z of ["principal", "recursos", "sobrenatural", "mausoleo", "reciclaje", "mano"]) if (zonas.has(z)) for (const c of j[z]) if (!si.has(c.uid)) out.add(c.carta);
  return [...out];
}
function vistaPara(g, asiento) {
  return {
    modo: g.modo, fase: g.fase, turno: g.turno, actual: g.actual, etapa: g.etapa,
    yo: asiento, ganador: g.ganador, puntos: g.puntos, contadores: g.cont,
    ataque: g.ataque,
    equipos: g.equipos,
    // Pregunta de una carta: el que elige ve las opciones; los demás solo que está eligiendo
    pendiente: !g.pendiente ? null : g.pendiente.jugador === asiento
      ? { jugador: g.pendiente.jugador, tipo: g.pendiente.tipo, titulo: g.pendiente.titulo, carta: g.pendiente.carta, min: g.pendiente.min, max: g.pendiente.max, opciones: g.pendiente.opciones, otras: g.pendiente.tipo === "opcion" ? [] : noSirven(g, g.pendiente) }
      : { jugador: g.pendiente.jugador, tipo: g.pendiente.tipo, titulo: g.pendiente.titulo, carta: g.pendiente.carta },
    // Cartas que puedo jugar como respuesta al ataque (Emboscar / Reacción)
    jugables_defensa: !g.jugadores[asiento] ? [] : g.ventana ? (g.ventana.jugadores.includes(asiento) ? jugablesReaccion(g, g.jugadores[asiento]) : []) : jugablesDefensa(g, g.jugadores[asiento]),
    ventana: g.ventana ? { por: g.ventana.por, uid: g.ventana.uid, carta: g.ventana.carta, jugadores: g.ventana.jugadores, ronda: g.ventana.ronda, quedan: -1 } : null,
    limite_turnos: g.limiteTurnos || 0,
    respuestas_quedan: -1,
    del_mausoleo: g.jugadores[asiento] && g.actual === asiento && ["nucleo1", "nucleo2"].includes(g.etapa) ? g.jugadores[asiento].mausoleo.filter((c) => { const d = (EF.cartas[c.carta] || {}).enMausoleo; return d && d.puede(g, g.jugadores[asiento], c); }).map((c) => ({ uid: c.uid, carta: c.carta })) : [],
    anula_agrupar: g.jugadores.some((x) => cartasEnTablero(x).some((c) => (EF.cartas[c.carta] || {}).anulaAgrupar)),
    jugadores: g.jugadores.map((j) => {
      const mio = j.asiento === asiento;
      return {
        id: j.id, asiento: j.asiento, equipo: j.equipo, eliminado: j.eliminado, listo: j.listo,
        batalla: j.batalla.map((c) => vistaCarta(g, c, mio ? asiento : undefined)),
        defensa: j.defensa.map((c) => vistaCarta(g, c, mio ? asiento : undefined)),
        mausoleo: j.mausoleo.map((c) => c.carta),
        reciclaje: j.reciclaje.map((c) => c.carta),
        sobrenatural: mio ? j.sobrenatural.map((c) => ({ uid: c.uid, carta: c.carta })) : j.sobrenatural.length, // solo el dueño lo ve
        mano: mio ? j.mano.map((c) => ({ uid: c.uid, carta: c.carta, ...noAlcanza(g, j, c) })) : j.mano.length,
        reserva: j.reserva.map((c) => ({ uid: c.uid, carta: c.carta })), // la ven todos
        abismo: j.abismo.map((c) => c.carta),
        permanentes: j.permanentes.map((c) => (c ? { uid: c.uid, carta: c.carta, ...(mio ? usos(g, c, asiento) : {}) } : null)),
        principal: j.principal.length,
        recursos: j.recursos.length,
      };
    }),
  };
}
// Quita lo privado de los eventos para los que no son dueños
function eventosPara(eventos, asiento) {
  return eventos.map((e) => {
    if (!e.privado) return e;
    const { privado, ...resto } = e;
    return e.jugador === asiento ? { ...resto, ...privado } : resto;
  });
}

module.exports = { maxCopias, REGLAS, crearPartida, jugar, vistaPara, eventosPara, validarMazo, EF,
  // para los efectos de cartas y las pruebas
  _candidatos: (g, ctx, de, f) => candidatos(g, ctx, de, f ? filtro(f) : null),
  _h: { ataqueDe, defensaDe, herir, contusionar, curar, modificar, quitarMods, bonos, cartasEnTablero, ubicar, mover, equiparA, encolar, ejecutar, derrotar } };
