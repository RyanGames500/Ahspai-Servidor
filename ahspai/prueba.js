// Pruebas del motor:  node prueba.js
"use strict";
const M = require("./motor.js");
const cartas = require("./cartas_prueba.js");

let pasaron = 0, fallaron = 0;
function prueba(nombre, fn) {
  try { fn(); pasaron++; console.log("  OK   " + nombre); }
  catch (e) { fallaron++; console.log("  FALLO " + nombre + "\n        " + e.message); }
}
function igual(a, b, msg) { if (a !== b) throw new Error(`${msg}: esperaba ${JSON.stringify(b)} y fue ${JSON.stringify(a)}`); }
function ok(r, msg) { if (!r.ok) throw new Error(`${msg}: ${r.error}`); return r; }

const rep = (id, n) => Array(n).fill(id);
const MAZO = () => ({
  principal: [...rep("P01", 4), ...rep("P02", 4), ...rep("P03", 4), ...rep("P04", 4), ...rep("P05", 3), ...rep("P06", 3), ...rep("P07", 4), "P08", ...rep("P09", 4)], // 31
  sobrenatural: ["S01", "S01", "S02"],
  recursos: [...rep("E01", 3), ...rep("E02", 3), ...rep("E03", 2), ...rep("E04", 2)], // 10
});

function nueva(modo, n) {
  const g = M.crearPartida({ modo, jugadores: Array.from({ length: n }, (_, i) => ({ id: 100 + i, mazo: MAZO() })) }, cartas);
  for (let i = 0; i < n; i++) ok(M.jugar(g, i, { tipo: "mano_inicial", de_recursos: 1 }), "mano inicial");
  return g;
}
// Pone una carta directo en el campo (para armar situaciones de prueba)
function poner(g, asiento, id, zona, casilla, pos) {
  const inst = { uid: g.sigUid++, carta: id, dueno: asiento, origen: "principal", pos, herida: 0, contusion: 0, ataco: false, salioDeReserva: false };
  g.jugadores[asiento][zona][casilla] = inst;
  return inst;
}
function irABatalla(g) {
  ok(M.jugar(g, g.actual, { tipo: "robar", mazo: "principal" }), "robar");
  ok(M.jugar(g, g.actual, { tipo: "ir_batalla" }), "ir a batalla");
}

console.log("\nValidación de mazos");
prueba("mazo de prueba es válido", () => igual(M.validarMazo(MAZO(), cartas), null, "error"));
prueba("rechaza 5 copias de un peón", () => {
  const m = MAZO(); m.principal.push("P01");
  if (!M.validarMazo(m, cartas).startsWith("demasiadas_copias")) throw new Error("no lo rechazó");
});
prueba("rechaza 2 líderes", () => {
  const m = MAZO(); m.principal.push("P08");
  if (!M.validarMazo(m, cartas)) throw new Error("no lo rechazó");
});
prueba("rechaza mazo principal de 29", () => {
  const m = MAZO(); m.principal = m.principal.slice(0, 29);
  if (!M.validarMazo(m, cartas)) throw new Error("no lo rechazó");
});

console.log("\nInicio");
prueba("todos empiezan con 5 y el primero roba la 6ta", () => {
  const g = nueva("1v1", 2);
  igual(g.jugadores[0].mano.length, 5, "mano j0");
  igual(g.jugadores[1].mano.length, 5, "mano j1");
  igual(g.etapa, "robo", "etapa");
  ok(M.jugar(g, 0, { tipo: "robar", mazo: "recursos" }), "robar");
  igual(g.jugadores[0].mano.length, 6, "mano j0 tras robar");
});
prueba("recursos iniciales 4/4/4", () => {
  const g = nueva("1v1", 2);
  igual(JSON.stringify(g.equipos[0].recursos), JSON.stringify({ alimento: 4, capital: 4, creencia: 4 }), "recursos");
});
prueba("no puedes jugar si no es tu turno", () => {
  const g = nueva("1v1", 2);
  igual(M.jugar(g, 1, { tipo: "robar" }).error, "no_es_tu_turno", "error");
});

console.log("\nBajar y recursos");
prueba("máximo 2 bajadas por turno", () => {
  const g = nueva("1v1", 2);
  const j = g.jugadores[0];
  j.mano = [];
  for (let i = 0; i < 3; i++) j.mano.push({ uid: g.sigUid++, carta: "P01", dueno: 0, origen: "principal", pos: "atk", herida: 0, contusion: 0 });
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: j.mano[0].uid, casilla: 0 }), "bajada 1");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: j.mano[0].uid, casilla: 1 }), "bajada 2");
  igual(M.jugar(g, 0, { tipo: "bajar", uid: j.mano[0].uid, casilla: 2 }).error, "limite_de_bajadas", "tercera");
});
prueba("cobra el costo y no deja bajar sin recursos", () => {
  const g = nueva("1v1", 2);
  const j = g.jugadores[0];
  const rey = { uid: g.sigUid++, carta: "P08", dueno: 0, origen: "principal", pos: "atk", herida: 0, contusion: 0 };
  const guerrero = { uid: g.sigUid++, carta: "P05", dueno: 0, origen: "principal", pos: "atk", herida: 0, contusion: 0 };
  j.mano.push(rey, guerrero);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: guerrero.uid, casilla: 0 }), "guerrero");
  igual(g.equipos[0].recursos.capital, 2, "capital tras pagar 2");
  igual(M.jugar(g, 0, { tipo: "bajar", uid: rey.uid, casilla: 1 }).error, "falta_capital", "rey");
});
prueba("unidad que genera suma al bajar", () => {
  const g = nueva("1v1", 2);
  const granjero = { uid: g.sigUid++, carta: "P03", dueno: 0, origen: "principal", pos: "atk", herida: 0, contusion: 0 };
  g.jugadores[0].mano.push(granjero);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: granjero.uid, casilla: 0 }), "bajar");
  igual(g.equipos[0].recursos.alimento, 5, "alimento");
});
prueba("estructura como recurso suma y va al reciclaje (sin límite)", () => {
  const g = nueva("1v1", 2);
  const j = g.jugadores[0];
  const a = { uid: g.sigUid++, carta: "E01", dueno: 0, origen: "recursos" }, b = { uid: g.sigUid++, carta: "E01", dueno: 0, origen: "recursos" }, c = { uid: g.sigUid++, carta: "E02", dueno: 0, origen: "recursos" };
  j.mano.push(a, b, c);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  for (const x of [a, b, c]) ok(M.jugar(g, 0, { tipo: "jugar_recurso", uid: x.uid }), "recurso");
  igual(g.equipos[0].recursos.capital, 8, "capital");
  igual(g.equipos[0].recursos.creencia, 6, "creencia");
  igual(j.reciclaje.length, 3, "reciclaje");
});
prueba("estructura bajada va a la zona defensiva y no genera", () => {
  const g = nueva("1v1", 2);
  const m = { uid: g.sigUid++, carta: "E01", dueno: 0, origen: "recursos" };
  g.jugadores[0].mano.push(m);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: m.uid, casilla: 1, pos: "def" }), "bajar");
  igual(g.jugadores[0].defensa[1].uid, m.uid, "en defensa");
  igual(g.equipos[0].recursos.capital, 4, "capital sin cambio");
});
prueba("sobrenatural se baja desde su mazo", () => {
  const g = nueva("1v1", 2);
  const s = g.jugadores[0].sobrenatural.find((c) => c.carta === "S02");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", desde: "sobrenatural", uid: s.uid, casilla: 0 }), "bajar");
  igual(g.equipos[0].recursos.creencia, 2, "creencia pagada");
});

console.log("\nCombate (tabla del libro)");
prueba("ataque > defensa: derrota y da sus puntos", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk"); // atk 4
  const d = poner(g, 1, "P09", "batalla", 0, "def"); // def 3, pv 1
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "atacar");
  igual(g.jugadores[1].batalla[0], null, "defensor fuera");
  igual(g.jugadores[1].mausoleo.length, 1, "al mausoleo");
  igual(g.equipos[0].pv, 1, "puntos");
});
prueba("ataque = defensa: unidad NO cae", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P02", "batalla", 0, "atk"); // atk 3
  const d = poner(g, 1, "P09", "batalla", 0, "def"); // def 3
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "atacar");
  if (!g.jugadores[1].batalla[0]) throw new Error("no debió caer");
});
prueba("ataque = defensa: estructura SÍ cae", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P02", "batalla", 0, "atk"); // atk 3
  const d = poner(g, 1, "E02", "defensa", 0, "def"); // def 3, pv 2
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "atacar");
  igual(g.jugadores[1].defensa[0], null, "estructura fuera");
  igual(g.equipos[0].pv, 2, "puntos");
});
prueba("ataque vs ataque igual: caen las dos y ambos ganan puntos", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P01", "batalla", 0, "atk");
  const d = poner(g, 1, "P07", "batalla", 0, "atk");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "atacar");
  igual(g.jugadores[0].batalla[0], null, "atacante fuera");
  igual(g.jugadores[1].batalla[0], null, "defensor fuera");
  igual(g.equipos[0].pv, 1, "pv j0");
  igual(g.equipos[1].pv, 1, "pv j1");
});
prueba("ataque menor al ataque rival: cae el atacante", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P01", "batalla", 0, "atk"); // 2
  poner(g, 1, "P05", "batalla", 0, "atk");           // 4
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: g.jugadores[1].batalla[0].uid }), "atacar");
  igual(g.jugadores[0].batalla[0], null, "atacante fuera");
  igual(g.equipos[1].pv, 1, "puntos del defensor");
});
prueba("no hay ataque directo si el rival tiene estructuras", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  poner(g, 1, "E01", "defensa", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }).error, "primero_derrota_sus_estructuras", "error");
});
prueba("ataque directo da 1 punto", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }), "atacar");
  igual(g.equipos[0].pv, 1, "pv");
});
prueba("cada carta ataca una vez y la batalla no se repite", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }), "atacar");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }).error, "ya_ataco", "segundo ataque");
  ok(M.jugar(g, 0, { tipo: "ir_nucleo2" }), "nucleo2");
  igual(M.jugar(g, 0, { tipo: "ir_batalla" }).error, "solo_desde_nucleo1", "volver a batalla");
  igual(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "def" }).error, "ya_ataco_este_turno", "cambiar tras atacar");
});
prueba("carta en defensa no puede atacar", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }).error, "debe_estar_en_ataque", "error");
});

console.log("\nReserva, mulligan, mano");
prueba("reserva: solo común humano/animal, y no la que atacó", () => {
  const g = nueva("1v1", 2);
  const comun = poner(g, 0, "P01", "batalla", 0, "atk");
  const especial = poner(g, 0, "P05", "batalla", 1, "atk");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  igual(M.jugar(g, 0, { tipo: "a_reserva", uid: especial.uid }).error, "solo_humano_o_animal_comun", "especial");
  ok(M.jugar(g, 0, { tipo: "a_reserva", uid: comun.uid }), "comun");
  igual(g.jugadores[0].reserva.length, 1, "en reserva");
  // Regla nueva (9 nov): no se puede sacar en el mismo turno que entró
  igual(M.jugar(g, 0, { tipo: "desde_reserva", uid: comun.uid, casilla: 2 }).error, "espera_un_turno_para_sacarla", "volver el mismo turno");
});
prueba("inmóvil no cambia de posición", () => {
  const g = nueva("1v1", 2);
  const guardia = poner(g, 0, "P04", "batalla", 0, "def");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  igual(M.jugar(g, 0, { tipo: "cambiar", uid: guardia.uid, pos: "atk" }).error, "carta_inmovil", "error");
});
prueba("mulligan da 1 punto a CADA rival (ffa de 4)", () => {
  const g = nueva("ffa", 4);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "mulligan", uid: g.jugadores[0].mano[0].uid }), "mulligan");
  igual(g.equipos[1].pv + g.equipos[2].pv + g.equipos[3].pv, 3, "puntos repartidos");
  igual(g.equipos[0].pv, 0, "yo no gano");
  igual(g.jugadores[0].mano.length, 6, "mano igual");
});
prueba("máximo 3 mulligans por turno", () => {
  const g = nueva("1v1", 2);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  for (let i = 0; i < 3; i++) ok(M.jugar(g, 0, { tipo: "mulligan", uid: g.jugadores[0].mano[0].uid }), "mulligan");
  igual(M.jugar(g, 0, { tipo: "mulligan", uid: g.jugadores[0].mano[0].uid }).error, "limite_de_mulligan", "cuarto");
});
prueba("con más de 10 en mano no puedes terminar el turno", () => {
  const g = nueva("1v1", 2);
  const j = g.jugadores[0];
  for (let i = 0; i < 6; i++) j.mano.push({ uid: g.sigUid++, carta: "P01", dueno: 0, origen: "principal" });
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar"); // 12
  igual(M.jugar(g, 0, { tipo: "terminar_turno" }).error, "descarta_hasta_10", "terminar");
  ok(M.jugar(g, 0, { tipo: "descartar", uid: j.mano[0].uid }), "descartar");
  ok(M.jugar(g, 0, { tipo: "descartar", uid: j.mano[0].uid }), "descartar");
  ok(M.jugar(g, 0, { tipo: "terminar_turno" }), "terminar");
  igual(g.actual, 1, "turno del otro");
});

console.log("\nModos y final");
prueba("llegar a 30 puntos gana", () => {
  const g = nueva("1v1", 2);
  g.equipos[0].pv = 29;
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  irABatalla(g);
  const r = ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }), "atacar");
  igual(g.fase, "terminada", "fase");
  igual(g.ganador, 0, "ganador");
  if (!r.eventos.some((e) => e.tipo === "fin")) throw new Error("falta evento fin");
});
prueba("2v2: compañeros comparten recursos y puntos, turnos alternan equipos", () => {
  const g = nueva("2v2", 4);
  igual(g.jugadores[0].equipo, g.jugadores[2].equipo, "0 y 2 juntos");
  igual(g.jugadores[1].equipo, g.jugadores[3].equipo, "1 y 3 juntos");
  igual(Object.keys(g.equipos).length, 2, "dos equipos");
  const granjero = { uid: g.sigUid++, carta: "P03", dueno: 0, origen: "principal" };
  g.jugadores[0].mano.push(granjero);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: granjero.uid, casilla: 0 }), "bajar");
  igual(g.equipos[g.jugadores[2].equipo].recursos.alimento, 5, "el compañero ve el alimento");
  ok(M.jugar(g, 0, { tipo: "terminar_turno" }), "fin");
  igual(g.jugadores[g.actual].equipo, 1, "le toca al otro equipo");
});
prueba("2v2: no puedes atacar a tu compañero", () => {
  const g = nueva("2v2", 4);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  const aliado = poner(g, 2, "P01", "batalla", 0, "atk");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: aliado.uid }).error, "no_puedes_atacar_a_tu_equipo", "error");
});
prueba("ffa: eliges a qué rival atacar", () => {
  const g = nueva("ffa", 3);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  poner(g, 1, "P01", "batalla", 0, "def");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 2 }), "directo al 2 que tiene el campo vacío");
  igual(g.equipos[0].pv, 1, "pv");
});
prueba("ffa: si uno se rinde, siguen los demás; el último gana", () => {
  const g = nueva("ffa", 3);
  ok(M.jugar(g, 1, { tipo: "rendirse" }), "rinde 1");
  igual(g.fase, "jugando", "sigue");
  ok(M.jugar(g, 2, { tipo: "rendirse" }), "rinde 2");
  igual(g.ganador, 0, "gana 0");
});

console.log("\nLo escondido");
prueba("no ves la mano ni los mazos del rival", () => {
  const g = nueva("1v1", 2);
  const v = M.vistaPara(g, 0);
  if (!Array.isArray(v.jugadores[0].mano)) throw new Error("mi mano debería verse");
  igual(typeof v.jugadores[1].mano, "number", "mano rival solo cantidad");
  igual(typeof v.jugadores[1].principal, "number", "mazo rival solo cantidad");
  const txt = JSON.stringify(v);
  for (const c of g.jugadores[1].mano) if (txt.includes(`"uid":${c.uid},`)) throw new Error("se filtró una carta del rival");
});
prueba("el robo solo le dice la carta a quien roba", () => {
  const g = nueva("1v1", 2);
  const r = ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  const paraMi = M.eventosPara(r.eventos, 0).find((e) => e.tipo === "robo");
  const paraEl = M.eventosPara(r.eventos, 1).find((e) => e.tipo === "robo");
  if (!paraMi.carta) throw new Error("yo debería ver la carta");
  if (paraEl.carta || paraEl.uid) throw new Error("el rival no debería verla");
});


console.log("\nCambios de Ryan (6 nov)");
prueba("estructuras: solo se atacan cuando el rival ya no tiene unidades", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  poner(g, 1, "P01", "batalla", 0, "def");
  const muro = poner(g, 1, "E02", "defensa", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: muro.uid }).error, "primero_derrota_sus_unidades", "error");
});
prueba("estructuras: sin unidades rivales sí se pueden atacar", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  const muro = poner(g, 1, "E02", "defensa", 0, "def");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: muro.uid }), "atacar estructura");
  igual(g.jugadores[1].defensa[0], null, "cayó");
});
prueba("Demoledor: ataca estructuras aunque haya unidades, y directo si no hay estructuras", () => {
  const g = nueva("1v1", 2);
  const d = poner(g, 0, "P10", "batalla", 0, "atk");
  const d2 = poner(g, 0, "P10", "batalla", 1, "atk");
  poner(g, 1, "P01", "batalla", 0, "def");
  const muro = poner(g, 1, "E04", "defensa", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: d.uid, jugador: 1 }).error, "primero_derrota_sus_estructuras", "directo con estructura");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: d.uid, objetivo: muro.uid }), "estructura");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: d2.uid, jugador: 1 }), "directo con unidades pero sin estructuras");
});
prueba("cambiar ATK/DEF sin límite por turno", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P01", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "def" }), "1er cambio");
  ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "atk" }), "2do cambio");
  ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, zona: "batalla", casilla: 3 }), "moverla de casilla sí se puede");
});
prueba("descartar solo si tienes más de 10", () => {
  const g = nueva("1v1", 2);
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  igual(M.jugar(g, 0, { tipo: "descartar", uid: g.jugadores[0].mano[0].uid }).error, "solo_si_tienes_mas_de_10", "error");
});
prueba("reserva la ven todos; sobrenatural solo el dueño", () => {
  const g = nueva("1v1", 2);
  g.jugadores[1].reserva.push({ uid: g.sigUid++, carta: "P01", dueno: 1, origen: "principal" });
  const v = M.vistaPara(g, 0);
  if (!Array.isArray(v.jugadores[1].reserva)) throw new Error("debería ver la reserva del rival");
  igual(typeof v.jugadores[1].sobrenatural, "number", "sobrenatural rival escondido");
  if (!Array.isArray(v.jugadores[0].sobrenatural)) throw new Error("mi sobrenatural debería verse");
});
console.log("\nCambios de Ryan (9 nov)");
prueba("no se ataca estructura si tiene unidades en su zona de batalla", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  poner(g, 1, "P01", "batalla", 0, "atk");
  const muro = poner(g, 1, "E01", "defensa", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: muro.uid }).error, "primero_derrota_sus_unidades", "estructura");
});
prueba("no se ataca directo si tiene unidades en su zona de batalla", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  poner(g, 1, "P01", "batalla", 2, "atk");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }).error, "primero_derrota_sus_unidades", "directo");
});
prueba("sin unidades en batalla ya se puede atacar la estructura", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  const muro = poner(g, 1, "E01", "defensa", 0, "def");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: muro.uid }), "estructura");
});
prueba("reserva: se puede sacar recién en el turno siguiente", () => {
  const g = nueva("1v1", 2);
  const comun = poner(g, 0, "P01", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar");
  ok(M.jugar(g, 0, { tipo: "a_reserva", uid: comun.uid }), "a reserva");
  ok(M.jugar(g, 0, { tipo: "terminar_turno" }), "fin turno 0");
  ok(M.jugar(g, 1, { tipo: "robar" }), "robar 1");
  ok(M.jugar(g, 1, { tipo: "terminar_turno" }), "fin turno 1");
  ok(M.jugar(g, 0, { tipo: "robar" }), "robar 0");
  ok(M.jugar(g, 0, { tipo: "desde_reserva", uid: comun.uid, casilla: 2 }), "sacar");
});
prueba("partida a 20 puntos: se gana al llegar a 20", () => {
  const g = M.crearPartida({ modo: "1v1", puntos: 20, jugadores: [0, 1].map((i) => ({ id: 100 + i, mazo: MAZO() })) }, cartas);
  for (let i = 0; i < 2; i++) ok(M.jugar(g, i, { tipo: "mano_inicial", de_recursos: 1 }), "mano inicial");
  igual(M.vistaPara(g, 0).puntos, 20, "puntos en la vista");
  g.equipos[0].pv = 19;
  const a = poner(g, 0, "P05", "batalla", 0, "atk");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }), "directo");
  igual(g.ganador, 0, "ganó con 20");
});
prueba("puntos raros quedan en 30", () => {
  const g = M.crearPartida({ modo: "1v1", puntos: 7, jugadores: [0, 1].map((i) => ({ id: 100 + i, mazo: MAZO() })) }, cartas);
  igual(g.puntos, 30, "por defecto");
});

console.log("\nPartida completa al azar (busca errores raros)");
prueba("500 partidas con jugadas al azar no se rompen", () => {
  for (let p = 0; p < 500; p++) {
    const modo = ["1v1", "ffa", "2v2"][p % 3];
    const g = nueva(modo, modo === "1v1" ? 2 : modo === "ffa" ? 3 + (p % 2) : 4);
    let pasos = 0;
    while (g.fase !== "terminada" && pasos++ < 4000) {
      const s = g.ataque ? g.ataque.defensores[0] : g.actual;
      const j = g.jugadores[s];
      const opciones = [
        { tipo: "robar", mazo: Math.random() < 0.3 ? "recursos" : "principal" },
        ...j.mano.map((c) => ({ tipo: "bajar", uid: c.uid, casilla: Math.floor(Math.random() * 5), pos: Math.random() < 0.6 ? "atk" : "def" })),
        ...j.mano.map((c) => ({ tipo: "jugar_recurso", uid: c.uid })),
        { tipo: "ir_batalla" },
        ...j.batalla.filter(Boolean).map((c) => {
          const rs = g.jugadores.filter((o) => o.equipo !== j.equipo && !o.eliminado);
          const r = rs[Math.floor(Math.random() * rs.length)];
          const objs = [...r.batalla, ...r.defensa].filter(Boolean);
          return objs.length ? { tipo: "atacar", uid: c.uid, objetivo: objs[0].uid } : { tipo: "atacar", uid: c.uid, jugador: r.asiento };
        }),
        { tipo: "ir_nucleo2" },
        { tipo: "terminar_turno" },
        ...(j.mano.length > 10 ? [{ tipo: "descartar", uid: j.mano[0].uid }] : []),
      ];
      M.jugar(g, s, opciones[Math.floor(Math.random() * opciones.length)]);
      // Nada se duplica ni se pierde: cada jugador sigue con todas sus cartas
      if (pasos % 50 === 0) for (const x of g.jugadores) {
        const total = x.principal.length + x.recursos.length + x.sobrenatural.length + x.mano.length + x.reserva.length + x.mausoleo.length + x.reciclaje.length
          + x.batalla.filter(Boolean).length + x.defensa.filter(Boolean).length
          + [...x.batalla, ...x.defensa].filter(Boolean).reduce((n, c) => n + (c.acuartelados || []).length, 0);
        if (total !== 44) throw new Error(`partida ${p}: el jugador ${x.asiento} tiene ${total} cartas en vez de 44`);
      }
    }
  }
});

console.log("\nEstructuras y acuartelar");
function enNucleo(g) { ok(M.jugar(g, g.actual, { tipo: "robar", mazo: "principal" }), "robar"); }
prueba("estructura se puede bajar en ATK o en DEF (siempre a la zona defensiva)", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const j = g.jugadores[0];
  const e1 = { uid: g.sigUid++, carta: "E01", dueno: 0, origen: "recursos" }; j.mano.push(e1);
  ok(M.jugar(g, 0, { tipo: "bajar", uid: e1.uid, zona: "batalla", casilla: 0, pos: "atk" }), "bajar en atk");
  igual(j.defensa[0].pos, "atk", "posición");
  igual(j.batalla[0], null, "no va a batalla");
});
prueba("acuartelar desde el campo y no la pueden atacar", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 0, "E05", "defensa", 1, "def");
  const sol = poner(g, 0, "P01", "batalla", 2, "atk");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: sol.uid, estructura: est.uid }), "acuartelar");
  igual(g.jugadores[0].batalla[2], null, "casilla vacía");
  igual(est.acuartelados.length, 1, "adentro");
  const v = M.vistaPara(g, 1);
  igual(v.jugadores[0].defensa[1].cuartel.unidades[0].uid, sol.uid, "se ve en la vista");
  igual(v.jugadores[0].defensa[1].cuartel.max, 2, "max");
});
prueba("acuartelar desde la mano ya no se puede", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 0, "E06", "defensa", 0, "def");
  const h = { uid: g.sigUid++, carta: "P05", dueno: 0, origen: "principal" }; g.jugadores[0].mano.push(h);
  igual(M.jugar(g, 0, { tipo: "acuartelar", uid: h.uid, estructura: est.uid }).error, "primero_bajala_al_tablero", "error");
  igual(g.jugadores[0].mano.includes(h), true, "sigue en la mano");
});
prueba("respeta el tipo y el máximo del cuartel", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 0, "E05", "defensa", 1, "def"); // 2 humanas comunes
  const lobo = poner(g, 0, "P02", "batalla", 0, "atk");
  const r = M.jugar(g, 0, { tipo: "acuartelar", uid: lobo.uid, estructura: est.uid });
  igual(r.error, "esa_unidad_no_cabe_aqui", "animal no");
  const guerr = poner(g, 0, "P05", "batalla", 1, "atk");
  igual(M.jugar(g, 0, { tipo: "acuartelar", uid: guerr.uid, estructura: est.uid }).error, "solo_unidades_comunes", "especial no");
  const a = poner(g, 0, "P01", "batalla", 2, "atk"), b = poner(g, 0, "P09", "batalla", 3, "atk"), c = poner(g, 0, "P03", "batalla", 4, "atk");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: a.uid, estructura: est.uid }), "1");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: b.uid, estructura: est.uid }), "2");
  igual(M.jugar(g, 0, { tipo: "acuartelar", uid: c.uid, estructura: est.uid }).error, "cuartel_lleno", "lleno");
});
prueba("desacuartelar a una casilla libre y atacar ese mismo turno", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 0, "E05", "defensa", 1, "def");
  const sol = poner(g, 0, "P01", "batalla", 2, "atk");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: sol.uid, estructura: est.uid }), "acuartelar");
  igual(M.jugar(g, 0, { tipo: "desacuartelar", uid: sol.uid, zona: "defensa", casilla: 1 }).error, "casilla_ocupada", "ocupada");
  ok(M.jugar(g, 0, { tipo: "desacuartelar", uid: sol.uid, zona: "batalla", casilla: 0, pos: "atk" }), "sacar");
  igual(g.jugadores[0].batalla[0].uid, sol.uid, "en batalla");
  igual(est.acuartelados.length, 0, "cuartel vacío");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: sol.uid, jugador: 1 }), "ataca directo");
});
prueba("si cae la estructura: vuelven a su casilla con herida/contusión y si no caben todas, eliges", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 1, "E05", "defensa", 0, "atk"); // en ataque, defiende con su ataque
  est.acuartelados = [
    { uid: g.sigUid++, carta: "P01", dueno: 1, pos: "atk", herida: 0, contusion: 0, bonoCuartel: "def" },
    { uid: g.sigUid++, carta: "P09", dueno: 1, pos: "def", herida: 0, contusion: 0, bonoCuartel: "def" },
  ];
  // Rival con todo lleno salvo la casilla de la estructura: solo cabe 1
  for (let i = 1; i < 3; i++) poner(g, 1, "E01", "defensa", i, "def");
  for (let i = 0; i < 5; i++) poner(g, 1, "E01", "batalla", i, "def");
  const yo = poner(g, 0, "P06", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  const p9 = est.acuartelados[1], p1 = est.acuartelados[0];
  ok(M.jugar(g, 0, { tipo: "atacar", uid: yo.uid, objetivo: est.uid }), "atacar estructura");
  igual(g.pendiente.jugador, 1, "elige el dueño"); igual(g.pendiente.max, 1, "cabe 1");
  ok(M.jugar(g, 1, { tipo: "elegir", uids: [p9.uid] }), "se queda la segunda");
  igual(g.jugadores[1].defensa[0], p9, "en la casilla de la estructura");
  igual(p9.contusion, 1, "estaba en DEF: 1 contusión");
  igual(g.jugadores[1].mausoleo.includes(p1), true, "la otra al mausoleo");
});
prueba("Catedral: si cae, las acuarteladas van a la reserva", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 1, "E06", "defensa", 0, "atk");
  est.acuartelados = [{ uid: g.sigUid++, carta: "P01", dueno: 1, pos: "atk", herida: 0, contusion: 0 }];
  const yo = poner(g, 0, "P05", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  const r = ok(M.jugar(g, 0, { tipo: "atacar", uid: yo.uid, objetivo: est.uid }), "atacar");
  igual(r.eventos.find((e) => e.tipo === "sale_del_cuartel").a, "reserva", "a la reserva");
  igual(g.jugadores[1].reserva.length, 1, "reserva");
});

console.log("\nHerida, contusión, daño, potenciar y honor");
const H = M._h;
prueba("herida baja ataque, contusión baja defensa, nunca menos de 0", () => {
  const g = nueva("1v1", 2);
  const c = poner(g, 0, "P05", "batalla", 0, "atk"); // 4/3
  H.herir(c, 2); H.contusionar(c, 5);
  igual(H.ataqueDe(g, c), 2, "ataque"); igual(H.defensaDe(g, c), 0, "defensa en 0");
  H.curar(c); igual(H.ataqueDe(g, c), 4, "hospitalidad cura");
});
prueba("daño del turno se borra al terminar el turno; potenciar permanente se queda", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const c = poner(g, 0, "P05", "batalla", 0, "atk");
  H.modificar(c, 3, 0, "turno", "Coca"); H.modificar(c, 0, 5, "siempre", "Guallcanga");
  igual(H.ataqueDe(g, c), 7, "con daño"); igual(H.defensaDe(g, c), 8, "con +5");
  ok(M.jugar(g, 0, { tipo: "terminar_turno" }), "fin");
  igual(H.ataqueDe(g, c), 4, "daño borrado"); igual(H.defensaDe(g, c), 8, "permanente sigue");
  const v = M.vistaPara(g, 1).jugadores[0].batalla[0];
  igual(v.bonos.length, 1, "la vista muestra el bono"); igual(v.base_defensa, 3, "base");
});
prueba("hasta atacar: se pierde al atacar", () => {
  const g = nueva("1v1", 2);
  const c = poner(g, 0, "P05", "batalla", 0, "atk");
  H.modificar(c, 2, 0, "hasta_atacar", "Hacha");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: c.uid, jugador: 1 }), "ataca");
  if (g.ataque) ok(M.jugar(g, 1, { tipo: "responder" }), "pasa");
  igual(H.ataqueDe(g, c), 4, "ya no tiene el +2");
});
prueba("al ir a la reserva se pierden heridas y bonos", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const c = poner(g, 0, "P01", "batalla", 0, "atk");
  H.herir(c); H.modificar(c, 2, 2, "siempre", "x");
  ok(M.jugar(g, 0, { tipo: "a_reserva", uid: c.uid }), "a reserva");
  igual(c.herida, 0, "sin herida"); igual(c.mods.length, 0, "sin bonos");
});
prueba("Honor (Hampatu) +1 con cartas reales", () => {
  const R = require("./cartas.js");
  const g = nueva("1v1", 2);
  g.cartas = { ...g.cartas, ...R };
  const pone = (as, id, z, k) => { const x = { uid: g.sigUid++, carta: id, dueno: as, pos: "atk", herida: 0, contusion: 0 }; g.jugadores[as][z][k] = x; return x; };
  const aclla = pone(0, "AHA-28", "batalla", 0);
  const base = R["AHA-28"].ataque;
  igual(H.ataqueDe(g, aclla), base + 1, "se da honor a sí misma");
  const rival = pone(1, "AHA-28", "batalla", 1);
  igual(H.ataqueDe(g, rival), base + 1, "el rival tiene su propio honor, no suma el mío");
});
prueba("acuartelar: tú eliges si sube ATK o DEF, y una vez por turno", () => {
  const g = nueva("1v1", 2); enNucleo(g);
  const est = poner(g, 0, "E05", "defensa", 1, "def");
  const a = poner(g, 0, "P01", "batalla", 0, "atk"), b = poner(g, 0, "P09", "batalla", 1, "atk");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: a.uid, estructura: est.uid, bono: "atk" }), "a con ATK");
  ok(M.jugar(g, 0, { tipo: "acuartelar", uid: b.uid, estructura: est.uid, bono: "def" }), "b con DEF");
  igual(H.defensaDe(g, est), 5, "+1 DEF"); igual(H.ataqueDe(g, est), 1, "+1 ATK");
  est.pos = "atk"; igual(H.defensaDe(g, est), 5, "no cambia con la posición"); est.pos = "def";
  ok(M.jugar(g, 0, { tipo: "desacuartelar", uid: a.uid, zona: "batalla", casilla: 0 }), "saca a");
  igual(H.ataqueDe(g, est), 0, "pierde el bono al salir");
  igual(M.jugar(g, 0, { tipo: "acuartelar", uid: a.uid, estructura: est.uid }).error, "ya_se_acuartelo_este_turno", "1 vez por turno");
});


console.log("\nEfectos de cartas (cartas reales)");
const R = require("./cartas.js");
function real() { const g = nueva("1v1", 2); g.cartas = { ...g.cartas, ...R }; enNucleo(g); return g; }
const darMano = (g, as, id) => { const x = { uid: g.sigUid++, carta: id, dueno: as, origen: "principal", pos: "atk", herida: 0, contusion: 0 }; g.jugadores[as].mano.push(x); return x; };
const ricos = (g, eq = 0) => { const r = g.equipos[eq].recursos; r.alimento = r.capital = r.creencia = 20; };
prueba("Yaguareté al bajar pide elegir y hiere 2", () => {
  const g = real(); ricos(g);
  const rival = poner(g, 1, "P01", "batalla", 0, "atk");
  const y = darMano(g, 0, "GL-08");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: y.uid, desde: "mano", casilla: 0 }), "bajar");
  if (!g.pendiente) throw new Error("no preguntó");
  igual(M.jugar(g, 0, { tipo: "pasar_turno" }).ok, false, "bloquea otras jugadas mientras pregunta");
  igual(M.jugar(g, 1, { tipo: "elegir", uids: [rival.uid] }).ok, false, "solo elige el dueño del efecto");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [rival.uid] }), "elige");
  igual(rival.herida, 2, "2 de herida"); igual(g.pendiente, null, "termina");
});
prueba("Mita: busca hasta 2 humanas comunes del mazo a la mano", () => {
  const g = real(); ricos(g);
  const j = g.jugadores[0];
  j.principal.unshift({ uid: g.sigUid++, carta: "AHA-01", dueno: 0, origen: "principal" });
  const m = darMano(g, 0, "AHA-17");
  const antes = j.mano.length;
  ok(M.jugar(g, 0, { tipo: "bajar", uid: m.uid, desde: "mano", casilla: 0 }), "bajar Mita");
  const ops = g.pendiente ? g.pendiente.opciones : [];
  if (g.pendiente) ok(M.jugar(g, 0, { tipo: "elegir", uids: ops.slice(0, 2).map((o) => o.uid) }), "elige");
  igual(j.mano.length, antes - 1 + Math.min(2, ops.length), "llegan a la mano");
});
prueba("Coca (suceso): un solo efecto, +2 ATK y +3 DEF a tus humanas este turno", () => {
  const g = real(); ricos(g);
  const h = poner(g, 0, "AHA-28", "batalla", 0, "atk"); const base = H.ataqueDe(g, h), dbase = H.defensaDe(g, h);
  const c = darMano(g, 0, "AHA-27");
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "activar");
  igual(g.pendiente, null, "no pregunta nada");
  igual(H.ataqueDe(g, h), base + 2, "+2");
  igual(H.defensaDe(g, h), dbase + 3, "+3");
  igual(g.jugadores[0].reciclaje.includes(c) || g.jugadores[0].mausoleo.includes(c), true, "se descarta");
});
prueba("ya no se ponen cartas boca abajo", () => {
  const g = real(); ricos(g);
  const c = darMano(g, 0, "AHA-27");
  igual(M.jugar(g, 0, { tipo: "colocar_boca_abajo", uid: c.uid }).ok, false, "rechazada");
  igual(g.jugadores[0].mano.includes(c), true, "sigue en la mano");
});
prueba("equipar objeto (Báculo) a espiritista: +2/+1 y se va con ella al morir", () => {
  const g = real(); ricos(g);
  const id = Object.keys(R).find((k) => R[k].tipo === "unidad" && R[k].especie === "humano" && R[k].alineamiento === "espiritista");
  const u = poner(g, 0, id, "batalla", 0, "atk"); const a0 = H.ataqueDe(g, u), d0 = H.defensaDe(g, u);
  const b = darMano(g, 0, "GL-10");
  ok(M.jugar(g, 0, { tipo: "activar", uid: b.uid }), "activar");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [u.uid] }), "elige portador");
  igual(H.ataqueDe(g, u), a0 + 2, "+2 atk"); igual(H.defensaDe(g, u), d0 + 1, "+1 def");
  igual(u.equipos.includes(b), true, "equipado");
  H.derrotar(g, u, []);
  igual(g.jugadores[0].mausoleo.includes(b), true, "el objeto se va al mausoleo");
});
prueba("Emboscar/Reacción: el defensor puede responder con 1 carta", () => {
  const g = real(); ricos(g); ricos(g, 1);
  const em = Object.keys(R).find((k) => R[k].tipo === "unidad" && (R[k].acciones || []).some((a) => /emboscar/i.test(a.tipo || a)));
  if (!em) throw new Error("no hay carta con emboscar");
  const atk = poner(g, 0, "P01", "batalla", 0, "atk");
  darMano(g, 1, em);
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: atk.uid, jugador: 1 }), "ataca");
  const jg = M.vistaPara(g, 1).jugables_defensa;
  igual(jg.length > 0, true, "le ofrece la emboscada");
  ok(M.jugar(g, 1, { tipo: "responder", uid: jg[0].uid }), "embosca");
  while (g.pendiente) ok(M.jugar(g, g.pendiente.jugador, g.pendiente.tipo === "opcion" ? { tipo: "elegir", opcion: 0 } : { tipo: "elegir", uids: g.pendiente.opciones.slice(0, g.pendiente.min).map((o) => o.uid) }), "resuelve");
  igual(g.ataque, null, "el ataque se resolvió");
});
prueba("Santa Cruz Divina: aura -1/-1 a sobrenaturales que no son LUZ", () => {
  const g = real(); ricos(g);
  const sid = Object.keys(R).find((k) => R[k].sobrenatural && R[k].tipo === "unidad" && !(R[k].elemento || []).includes("luz") && R[k].ataque > 1);
  const s = poner(g, 1, sid, "batalla", 0, "atk"); const a0 = H.ataqueDe(g, s);
  const c = darMano(g, 0, "ENC-040");
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "activar");
  while (g.pendiente) ok(M.jugar(g, 0, { tipo: "elegir", uids: [] }), "nada");
  igual(g.jugadores[0].permanentes.includes(c), true, "se queda en permanentes");
  igual(H.ataqueDe(g, s), a0 - 1, "-1 atk");
});

console.log("\nAcciones pasivas");
prueba("Agrupar: 2 cartas suman su ataque", () => {
  const g = real();
  const a = poner(g, 0, "ENC-02", "batalla", 0, "atk"), b = poner(g, 0, "ENC-01", "batalla", 1, "atk");
  const suma = H.ataqueDe(g, a) + H.ataqueDe(g, b);
  const d = poner(g, 1, "P01", "defensa", 0, "def"); d.mods = [{ ataque: 0, defensa: suma - 1 - H.defensaDe(g, d), dura: "siempre" }];
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid, agrupar: [b.uid] }), "ataque agrupado");
  igual(g.jugadores[1].defensa[0], null, "cae el defensor que ninguna sola podía");
  igual(a.ataco && b.ataco, true, "las dos atacaron");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1, agrupar: [poner(g, 0, "P01", "batalla", 2, "atk").uid] }).error, "ya_ataco", "no repite");
});
prueba("Agrupar: solo cartas con Agrupar", () => {
  const g = real();
  const a = poner(g, 0, "ENC-02", "batalla", 0, "atk"), b = poner(g, 0, "P01", "batalla", 1, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1, agrupar: [b.uid] }).error, "solo_cartas_con_agrupar", "rechaza");
});
prueba("Inbloqueable (Báculo): lo que sobra va directo si no hay estructuras", () => {
  const g = real();
  const a = poner(g, 0, "P01", "batalla", 0, "atk"); a.inbloqueable = true; a.mods = [{ ataque: 10, defensa: 0, dura: "siempre" }];
  const d = poner(g, 1, "P01", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  const pv = g.equipos[g.jugadores[0].equipo].pv;
  const r = ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "ataca");
  igual(r.eventos.some((e) => e.tipo === "penetracion" && e.directo), true, "penetra");
  igual(g.equipos[g.jugadores[0].equipo].pv > pv + 0, true, "suma puntos");
});
prueba("Inamovible anula la penetración", () => {
  const g = real();
  const a = poner(g, 0, "P01", "batalla", 0, "atk"); a.inbloqueable = true; a.mods = [{ ataque: 10, defensa: 0, dura: "siempre" }];
  const d = poner(g, 1, "GL-07", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  const r = ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "ataca");
  igual(r.eventos.some((e) => e.tipo === "penetracion_anulada"), true, "anulada");
});
prueba("Hospitalidad (San Muerte): cura 1 carta, 1 vez por turno", () => {
  const g = real();
  const s = poner(g, 0, "GL-07", "defensa", 0, "def"); const u = poner(g, 0, "P01", "batalla", 0, "atk"); H.herir(u, 2); H.contusionar(u, 1);
  ok(M.jugar(g, 0, { tipo: "hospitalidad", uid: s.uid }), "usar");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [u.uid] }), "elige");
  igual(u.herida + u.contusion, 0, "curada");
  H.herir(u);
  igual(M.jugar(g, 0, { tipo: "hospitalidad", uid: s.uid }).error, "ya_se_uso_este_turno", "1 vez");
});
prueba("Imparable: los sucesos simples no la pueden elegir", () => {
  const g = real(); ricos(g);
  const n = poner(g, 1, "ENC-05", "batalla", 0, "atk"); // Nuño, imparable
  const otro = poner(g, 1, "P01", "batalla", 1, "atk");
  const c = darMano(g, 0, "ENC-017"); // cualquier suceso con elegir sirve; probamos el filtro directo
  const ctx = { jugador: 0, carta: "ENC-017", fuente: 0, vars: {} };
  const H2 = M._h;
  igual(typeof H2.ubicar, "function", "ok");
  const cs = M._candidatos ? M._candidatos(g, ctx, [{ j: "rival", zona: "campo" }], null) : null;
  if (cs) { igual(cs.some((x) => x.inst === n), false, "Nuño no aparece"); igual(cs.some((x) => x.inst === otro), true, "la otra sí");
    igual(M._candidatos(g, { ...ctx, carta: "AHA-30" }, [{ j: "rival", zona: "campo" }], null).some((x) => x.inst === n), true, "un suceso maldito sí la elige"); }
});
prueba("mover un objeto equipado a otra carta (Guallcanga)", () => {
  const g = real(); ricos(g);
  const a = poner(g, 0, "AHA-28", "batalla", 0, "atk"), b = poner(g, 0, "AHA-28", "batalla", 1, "atk");
  const gu = darMano(g, 0, "AHA-22");
  ok(M.jugar(g, 0, { tipo: "activar", uid: gu.uid }), "activar");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [a.uid] }), "a la primera");
  igual(a.soloDefensa, true, "solo defiende");
  const d0 = H.defensaDe(g, b);
  ok(M.jugar(g, 0, { tipo: "desequipar", uid: gu.uid, objetivo: b.uid }), "mover");
  igual(a.soloDefensa, false, "la primera ya puede atacar"); igual(b.soloDefensa, true, "la segunda solo defiende");
  igual(H.defensaDe(g, b), d0 + 5, "+5 DEF pasa a la segunda"); igual(b.pos, "def", "queda en defensa");
  igual(M.jugar(g, 0, { tipo: "desequipar", uid: gu.uid }).error, "ya_se_desequipo_este_turno", "1 vez por turno");
});

console.log("\nCartas nuevas de los mazos de regalo");
prueba("mazos de regalo: listas exactas y mazo listo para jugar", () => {
  const Rg = require("./regalo.js"), K = require("./cuentas.js");
  for (const e of ["AHAHO", "ENCUENTRO"]) {
    const col = Rg.coleccion(e, R);
    igual(Object.keys(col).length, 40, e + " trae 40 cartas distintas");
    igual(Object.keys(col).every((id) => R[id].expansion === e), true, e + " solo trae cartas de su expansión");
    igual(K.mazoInicial(col).listo, true, e + " mazo listo");
  }
});
prueba("Lariku: manda al Mausoleo una Común/Especial de ATK 3 o menos", () => {
  const g = real(); ricos(g);
  const v = poner(g, 1, "ENC-01", "batalla", 0, "atk");
  const l = darMano(g, 0, "AHA-07");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: l.uid, desde: "mano", casilla: 0 }), "bajar");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [v.uid] }), "elige");
  igual(g.jugadores[1].mausoleo.includes(v), true, "al mausoleo");
});
prueba("Cerdos de Batalla: +3 ATK contra estructuras", () => {
  const g = real();
  const c = poner(g, 0, "ENC-08", "batalla", 0, "atk"); // ATK 3
  const e = poner(g, 1, "AHA-15", "defensa", 0, "def"); e.mods = [{ ataque: 0, defensa: 6 - H.defensaDe(g, e), dura: "siempre" }]; // DEF 6
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: c.uid, objetivo: e.uid }), "ataca");
  igual(g.jugadores[1].defensa[0], null, "3+3 tira la estructura de DEF 6");
});
prueba("Carlos I: al derrotar una Imperial gana 2 de Capital", () => {
  const g = real();
  const c = poner(g, 0, "ENC-09", "batalla", 0, "atk");
  const v = poner(g, 1, "AHA-06", "batalla", 0, "atk"); // Willak Uma, imperial
  const cap = g.equipos[g.jugadores[0].equipo].recursos.capital;
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: c.uid, objetivo: v.uid }), "ataca");
  igual(g.equipos[g.jugadores[0].equipo].recursos.capital, cap + 2, "+2 capital");
});
prueba("Viejo Camac: sus víctimas dan solo 1 PV y luego pasa a defensa", () => {
  const g = real();
  const c = poner(g, 0, "AHA-02", "batalla", 0, "atk");
  const v = poner(g, 1, "ENC-06", "batalla", 0, "atk"); v.mods = [{ ataque: -10, defensa: 0, dura: "siempre" }];
  const pv0 = g.equipos[g.jugadores[0].equipo].pv;
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: c.uid, objetivo: v.uid }), "ataca");
  igual(g.equipos[g.jugadores[0].equipo].pv, pv0 + 1, "solo 1 PV"); igual(c.pos, "def", "a defensa");
});
prueba("Lealtad (Carlos I): baja gratis cartas Conquistador de la mano", () => {
  const g = real(); ricos(g);
  const c = darMano(g, 0, "ENC-09"); const d = darMano(g, 0, "ENC-10"); const p2 = darMano(g, 0, "ENC-11");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: c.uid, desde: "mano", casilla: 0 }), "bajar Carlos");
  if (!g.pendiente) throw new Error("no ofreció lealtad");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [d.uid, p2.uid] }), "elige 2");
  igual(H.cartasEnTablero(g.jugadores[0]).length, 3, "3 en el tablero de una");
});
prueba("Mama Cocha: requiere una Espiritista en tu tablero", () => {
  const g = real(); ricos(g);
  const m = { uid: g.sigUid++, carta: "AHA-35", dueno: 0, origen: "sobrenatural", pos: "atk", herida: 0, contusion: 0 }; g.jugadores[0].sobrenatural.push(m);
  igual(M.jugar(g, 0, { tipo: "bajar", uid: m.uid, desde: "sobrenatural", casilla: 0 }).error, "falta_costo_extra", "sin espiritista no");
  poner(g, 0, "AHA-08", "batalla", 1, "atk"); // Aclla de Mama Cocha (espiritista)
  ok(M.jugar(g, 0, { tipo: "bajar", uid: m.uid, desde: "sobrenatural", casilla: 0 }), "con espiritista sí");
});
prueba("Trato con Mandinga: se paga sacrificando una Humana", () => {
  const g = real(); ricos(g);
  const sac = poner(g, 0, "ENC-06", "batalla", 0, "atk");
  const v = poner(g, 1, "ENC-01", "batalla", 0, "atk");
  const t = darMano(g, 0, "ENC-22");
  ok(M.jugar(g, 0, { tipo: "activar", uid: t.uid }), "activar");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [sac.uid] }), "sacrifica");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [v.uid] }), "objetivo");
  igual(g.jugadores[0].mausoleo.includes(sac) && g.jugadores[1].mausoleo.includes(v), true, "los dos al mausoleo");
});
console.log("\nReglas del reglamento (diciembre)");
const vaciar = (g) => { for (const j of g.jugadores) { j.mano = []; j.sobrenatural = []; } };
prueba("las 37 cartas nuevas usan sus datos buenos", () => {
  const ci = Object.values(R).find((c) => /^Carlos/.test(c.nombre));
  igual(ci.defensa + "/" + ci.ataque, "9/3", "Carlos I");
  igual(R["AHA-35"].inalcanzable, "V", "Mama Cocha"); igual(R["AHA-38"].inalcanzable, "F", "Vichama");
});
prueba("una estructura en ATK puede atacar", () => {
  const g = nueva("1v1", 2);
  const e = poner(g, 0, "E01", "defensa", 0, "atk"), r = poner(g, 1, "P01", "batalla", 0, "atk");
  irABatalla(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: e.uid, objetivo: r.uid }), "ataca");
  const e2 = poner(g, 0, "E01", "defensa", 1, "def");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: e2.uid, objetivo: r.uid }).ok, false, "en DEF no");
});
prueba("no hay ataque directo si queda una unidad en la zona defensiva", () => {
  const g = nueva("1v1", 2);
  const a = poner(g, 0, "P05", "batalla", 0, "atk"); poner(g, 1, "P01", "defensa", 0, "def");
  irABatalla(g);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, jugador: 1 }).error, "primero_derrota_sus_unidades", "error");
});
prueba("no se equipan dos cartas iguales y la carta no se gasta", () => {
  const g = real(); vaciar(g); ricos(g);
  const u = poner(g, 0, "AHA-28", "batalla", 0, "atk");
  const id = "ENC-25", a = darMano(g, 0, id), b = darMano(g, 0, id);
  ok(M.jugar(g, 0, { tipo: "activar", uid: a.uid }), "1ro"); ok(M.jugar(g, 0, { tipo: "elegir", uids: [u.uid] }), "equipa");
  igual(u.equipos.length, 1, "1 equipada");
  igual(M.jugar(g, 0, { tipo: "activar", uid: b.uid }).error, "no_hay_a_quien_equipar", "2do");
  igual(g.jugadores[0].mano.includes(b), true, "sigue en la mano");
});
prueba("al ir a la reserva sus objetos van al mausoleo", () => {
  const g = real(); vaciar(g); ricos(g);
  const hum = Object.keys(R).find((k) => R[k].especie === "humano" && R[k].clase === "comun" && R[k].movil !== false);
  const u = poner(g, 0, hum, "batalla", 0, "atk"), a = darMano(g, 0, "ENC-25");
  ok(M.jugar(g, 0, { tipo: "activar", uid: a.uid }), "activar"); ok(M.jugar(g, 0, { tipo: "elegir", uids: [u.uid] }), "equipa");
  ok(M.jugar(g, 0, { tipo: "a_reserva", uid: u.uid }), "reserva");
  igual(u.equipos.length, 0, "sin objetos"); igual(g.jugadores[0].mausoleo.includes(a), true, "mausoleo");
});
prueba("Reacción en Núcleo: Ama Sua anula un suceso simple", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  const h = poner(g, 0, "AHA-28", "batalla", 0, "atk"), base = H.ataqueDe(g, h);
  const c = darMano(g, 0, "AHA-27"), am = darMano(g, 1, "AHA-25");
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "Coca");
  igual(M.vistaPara(g, 1).jugables_defensa[0].uid, am.uid, "el rival la puede jugar");
  igual(M.vistaPara(g, 0).jugables_defensa.length, 0, "yo no");
  igual(M.jugar(g, 0, { tipo: "ir_batalla" }).error, "esperando_reaccion", "espera");
  ok(M.jugar(g, 1, { tipo: "responder", uid: am.uid }), "responde");
  igual(g.pendiente.jugador, 1, "elige el rival");
  ok(M.jugar(g, 1, { tipo: "elegir", opcion: 1 }), "anular");
  igual(g.pendiente, null, "Coca ya no pregunta"); igual(H.ataqueDe(g, h), base, "sin efecto");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "sigue el turno");
});
prueba("si el rival pasa, la carta hace su efecto normal", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  const c = darMano(g, 0, "AHA-27"); darMano(g, 1, "AHA-25");
  const h = poner(g, 0, "AHA-28", "batalla", 0, "atk"), base = H.ataqueDe(g, h);
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "Coca");
  igual(H.ataqueDe(g, h), base, "todavía no");
  ok(M.jugar(g, 1, { tipo: "responder" }), "pasa");
  igual(g.ventana, null, "cerrada"); igual(H.ataqueDe(g, h), base + 2, "hace su efecto");
});
prueba("el atacante responde a la reacción y la anula", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  const a = poner(g, 0, "AHA-28", "batalla", 0, "atk"), d = poner(g, 1, "AHA-28", "batalla", 0, "atk");
  const am = darMano(g, 0, "AHA-25"), c = darMano(g, 1, "AHA-27");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: d.uid }), "ataca");
  ok(M.jugar(g, 1, { tipo: "responder", uid: c.uid }), "Coca de respuesta");
  igual(g.ventana.jugadores[0], 0, "le toca al atacante");
  ok(M.jugar(g, 0, { tipo: "responder", uid: am.uid }), "Ama Sua");
  ok(M.jugar(g, 0, { tipo: "elegir", opcion: 1 }), "anula");
  igual(g.pendiente, null, "la Coca no pregunta"); igual(g.ataque, null, "el ataque se resolvió");
});
prueba("Imparable no se puede anular", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  g.cartas["XX"] = { ...g.cartas["AHA-27"], acciones: ["imparable"] };
  const c = darMano(g, 0, "XX"), am = darMano(g, 1, "AHA-25");
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "activar");
  ok(M.jugar(g, 1, { tipo: "responder", uid: am.uid }), "responde");
  const r = M.jugar(g, 1, { tipo: "elegir", opcion: 1 });
  igual(r.eventos.some((e) => e.tipo === "anulado"), false, "no se anula");
});
prueba("Sachayoj cae en lugar de una estructura TIERRA", () => {
  const g = real(); vaciar(g); ricos(g);
  const id = Object.keys(R).find((k) => R[k].tipo === "estructura" && (R[k].elemento || []).includes("tierra"));
  const e = poner(g, 1, id, "defensa", 0, "def"), s = poner(g, 1, "AHA-40", "batalla", 0, "atk");
  const ev = []; H.derrotar(g, e, ev, 0);
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "dispara la pregunta");
  igual(g.pendiente.jugador, 1, "pregunta al dueño");
  ok(M.jugar(g, 1, { tipo: "elegir", opcion: 0 }), "sí");
  igual(g.jugadores[1].defensa[0], e, "la estructura sigue"); igual(g.jugadores[1].batalla[0], null, "Sachayoj cayó");
  igual(g.equipos[0].pv, 3, "PV de Sachayoj");
});
prueba("Inalcanzable por letra", () => {
  const g = real();
  const m = poner(g, 1, "AHA-35", "batalla", 0, "atk");
  const ve = (el) => { g.cartas["ZZ"] = { nombre: "Z", tipo: "objeto", elemento: [el] }; return M._candidatos(g, { jugador: 0, carta: "ZZ", fuente: 0, vars: {} }, [{ j: "rival", zona: "campo" }], null).some((x) => x.inst === m); };
  igual(ve("fuego"), true, "fuego sí"); igual(ve("agua"), false, "agua no"); igual(ve("luz"), false, "luz no");
});
prueba("Walichu en el tablero anula Agrupar", () => {
  const g = real(); vaciar(g);
  const ag = Object.keys(R).find((k) => (R[k].acciones || []).includes("agrupar"));
  const a = poner(g, 0, ag, "batalla", 0, "atk"), b = poner(g, 0, ag, "batalla", 1, "atk"), w = poner(g, 1, "VP-14", "batalla", 0, "atk");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "batalla");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: w.uid, agrupar: [b.uid] }).error, "agrupar_esta_anulado", "error");
});
prueba("un juego sin las pantallas nuevas no se traba", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  for (const j of g.jugadores) j.pantallas = false;
  const c = darMano(g, 0, "AHA-27"); darMano(g, 1, "AHA-25");
  ok(M.jugar(g, 0, { tipo: "activar", uid: c.uid }), "activar");
  igual(g.ventana, null, "sin ventana"); igual(g.pendiente, null, "sin pregunta");
  ok(M.jugar(g, 0, { tipo: "ir_batalla" }), "sigue");
});
prueba("si tumban el Círculo del Hain antes de su efecto no se pierde la carta", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  const h = darMano(g, 0, "VP-16"); h.origen = "recursos";
  const s = { uid: g.sigUid++, carta: Object.keys(R).find((k) => R[k].sobrenatural && R[k].clase === "comun"), dueno: 0, origen: "sobrenatural" }; g.jugadores[0].sobrenatural.push(s);
  darMano(g, 1, "AHA-25");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: h.uid, desde: "mano", casilla: 0 }), "bajar");
  g.jugadores[0].defensa[0] = null; g.jugadores[0].mausoleo.push(h);
  ok(M.jugar(g, 1, { tipo: "responder" }), "pasa");
  if (g.pendiente) ok(M.jugar(g, 0, { tipo: "elegir", uids: [s.uid] }), "elige");
  igual(g.jugadores[0].sobrenatural.includes(s), true, "sigue en su mazo");
});
prueba("la vista dice qué efectos se pueden usar y a quién mover el objeto", () => {
  const g = real(); vaciar(g); ricos(g);
  const k = poner(g, 0, "AHA-05", "batalla", 0, "atk"), a = poner(g, 0, "AHA-28", "batalla", 1, "atk");
  const p = darMano(g, 0, "ENC-25");
  ok(M.jugar(g, 0, { tipo: "activar", uid: p.uid }), "activar"); ok(M.jugar(g, 0, { tipo: "elegir", uids: [k.uid] }), "equipa");
  const v = M.vistaPara(g, 0).jugadores[0].batalla;
  igual(v[0].efecto, 1, "Kalla puede"); igual(JSON.stringify(v[0].equipos[0].mover_a), JSON.stringify([a.uid]), "a quién");
  igual(M.vistaPara(g, 1).jugadores[0].batalla[0].efecto, undefined, "al rival no le sale");
});
const irYa = (g) => { g.etapa = "batalla"; };
prueba("Yaguareté se cura al derrotar", () => {
  const g = real(); vaciar(g);
  const y = poner(g, 0, "GL-08", "batalla", 0, "atk"), v = poner(g, 1, "ENC-01", "batalla", 0, "atk"); y.herida = 2;
  irYa(g); ok(M.jugar(g, 0, { tipo: "atacar", uid: y.uid, objetivo: v.uid }), "ataca");
  igual(g.pendiente.carta, "GL-08", "pregunta"); ok(M.jugar(g, 0, { tipo: "elegir", opcion: 0 }), "curar"); igual(y.herida, 0, "curado");
});
prueba("Pombero: al atacar directo manda una humana a su mazo, una sola vez", () => {
  const g = real(); vaciar(g);
  const p = poner(g, 0, "GL-16", "batalla", 0, "atk"), v = poner(g, 1, "ENC-01", "batalla", 0, "atk"), v2 = poner(g, 1, "ENC-01", "batalla", 1, "atk");
  irYa(g); ok(M.jugar(g, 0, { tipo: "atacar", uid: p.uid, jugador: 1 }), "directo");
  ok(M.jugar(g, 0, { tipo: "elegir", uids: [v.uid] }), "elige"); igual(g.jugadores[1].principal.includes(v), true, "a su mazo");
  p.ataco = false; ok(M.jugar(g, 0, { tipo: "atacar", uid: p.uid, jugador: 1 }), "otra vez"); igual(g.pendiente, null, "ya no pregunta"); igual(g.jugadores[1].batalla[1], v2, "v2 sigue");
});
prueba("Niña del Fuego: +1 al atacar a una de Viento", () => {
  const g = real(); vaciar(g);
  const n = poner(g, 0, "VP-02", "batalla", 0, "atk"), v = poner(g, 1, Object.keys(R).find((k) => R[k].tipo === "unidad" && (R[k].elemento || []).includes("viento")), "batalla", 0, "def");
  irYa(g); const r = M.jugar(g, 0, { tipo: "atacar", uid: n.uid, objetivo: v.uid });
  igual(r.eventos.find((e) => e.tipo === "combate").ataque, H.ataqueDe(g, n) + 1, "+1");
});
prueba("Cueva de las Manos vuelve del Mausoleo si no tienes Viento", () => {
  const g = real(); vaciar(g);
  const c = { uid: g.sigUid++, carta: "VP-18", dueno: 0, origen: "recursos" }; g.jugadores[0].mausoleo.push(c);
  igual(M.vistaPara(g, 0).del_mausoleo[0].uid, c.uid, "se ofrece"); ok(M.jugar(g, 0, { tipo: "desde_mausoleo", uid: c.uid }), "vuelve");
  igual(g.jugadores[0].mano.includes(c), true, "en la mano"); igual(M.vistaPara(g, 0).del_mausoleo.length, 0, "ya no");
});
prueba("Refuerzo en batalla: ataca otra vez pero sin agrupar", () => {
  const g = real(); vaciar(g); ricos(g);
  const a = poner(g, 0, "ENC-01", "batalla", 0, "atk"), b = poner(g, 0, "ENC-02", "batalla", 1, "atk"), v = poner(g, 1, "ENC-06", "batalla", 0, "def"); a.ataco = true;
  const r = darMano(g, 0, "ENC-019"); irYa(g);
  ok(M.jugar(g, 0, { tipo: "activar", uid: r.uid }), "Refuerzo"); igual(a.ataco, false, "puede atacar");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid, agrupar: [b.uid] }).ok, false, "sin agrupar"); ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid }), "solo sí");
});
prueba("Gran Rococó solo se agrupa con Animales Comunes", () => {
  const g = real(); vaciar(g);
  const a = poner(g, 0, "GL-06", "batalla", 0, "atk"), b = poner(g, 0, "ENC-02", "batalla", 1, "atk"), c = poner(g, 0, "GL-06", "batalla", 2, "atk"), v = poner(g, 1, "ENC-06", "batalla", 0, "def");
  irYa(g); igual(JSON.stringify(M.vistaPara(g, 0).jugadores[0].batalla[0].agrupa_con), JSON.stringify([c.uid]), "vista");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid, agrupar: [b.uid] }).ok, false, "con humana no"); ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid, agrupar: [c.uid] }), "con animal sí");
});
prueba("Monumento: un Peón cuenta como Bélico y puede llevar el Hacha", () => {
  const g = real(); vaciar(g); ricos(g);
  const p = poner(g, 0, "ENC-01", "batalla", 0, "atk"), h = darMano(g, 0, "AHA-23");
  igual(M.jugar(g, 0, { tipo: "activar", uid: h.uid }).error, "no_hay_a_quien_equipar", "sin Monumento no");
  poner(g, 0, "ENC-032", "defensa", 0, "def");
  ok(M.jugar(g, 0, { tipo: "activar", uid: h.uid }), "con Monumento"); ok(M.jugar(g, 0, { tipo: "elegir", uids: [p.uid] }), "equipa"); igual(p.equipos.length, 1, "lleva el Hacha");
});
prueba("San Jorge: las Humanas cuentan como Luz", () => {
  const g = real(); vaciar(g);
  const p = poner(g, 0, "AHA-05", "batalla", 0, "atk");
  const ve = () => M._candidatos(g, { jugador: 0, carta: "AHA-05", fuente: 0, vars: {} }, [{ j: "yo", zona: "campo" }], { elemento: "luz" }).some((x) => x.inst === p);
  igual(ve(), false, "sin San Jorge"); poner(g, 0, "ENC-33", "batalla", 1, "atk"); igual(ve(), true, "con San Jorge");
});
prueba("Curandero Chamán: tú decides si se sacrifica", () => {
  const g = real(); vaciar(g);
  const a = poner(g, 0, "GL-16", "batalla", 0, "atk"), v = poner(g, 1, "AHA-05", "batalla", 0, "atk"), c = poner(g, 1, "AHA-09", "batalla", 1, "def");
  irYa(g); ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid }), "ataca");
  igual(g.pendiente.jugador, 1, "pregunta al dueño"); ok(M.jugar(g, 1, { tipo: "elegir", opcion: 1 }), "no");
  igual(g.jugadores[1].batalla[0], null, "cae la humana"); igual(g.jugadores[1].batalla[1], c, "el Curandero sigue");
});
prueba("las reacciones no tienen límite al defender", () => {
  const g = real(); vaciar(g); ricos(g); ricos(g, 1);
  const a = poner(g, 0, "GL-16", "batalla", 0, "atk"), v = poner(g, 1, "AHA-05", "batalla", 0, "atk");
  const cs = [0, 1, 2, 3, 4].map(() => darMano(g, 1, "AHA-27")); irYa(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid }), "ataca");
  for (const c of cs) { g.equipos[1].recursos = { alimento: 9, capital: 9, creencia: 9 }; ok(M.jugar(g, 1, { tipo: "responder", uid: c.uid }), "coca"); }
  igual(g.jugadores[1].mano.length, 0, "jugó las 5"); igual(g.ataque, null, "se resuelve");
});
prueba("ataque agrupado: 1 emboscada por atacante y todo le pega a la primera", () => {
  const g = real(); vaciar(g); ricos(g, 1);
  const t = [0, 1, 2].map((k) => poner(g, 0, "ENC-01", "batalla", k, "atk")), v = poner(g, 1, "ENC-01", "batalla", 0, "atk");
  const e = [0, 1, 2, 3].map(() => darMano(g, 1, "ENC-06")); irYa(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: t[0].uid, objetivo: v.uid, agrupar: [t[1].uid, t[2].uid] }), "ataca");
  let r; for (let k = 0; k < 3; k++) { g.equipos[1].recursos = { alimento: 9, capital: 9, creencia: 9 }; r = M.jugar(g, 1, { tipo: "responder", uid: e[k].uid }); ok(r, "emboscada " + k); }
  const c = r.eventos.filter((x) => x.tipo === "combate");
  igual(c.length, 1, "un solo combate"); igual(JSON.stringify(c[0]).includes(String(e[0].uid)), true, "contra la primera emboscada");
  igual(g.jugadores[1].mano.length, 1, "la cuarta no cabe"); igual(g.jugadores[1].batalla[0], v, "el objetivo se salva"); igual(g.ataque, null, "se resolvió");
});
prueba("se puede emboscar en cada ataque del turno, sin tope por turno", () => {
  const g = real(); vaciar(g); ricos(g, 1);
  const t = [0, 1, 2].map((k) => poner(g, 0, "ENC-01", "batalla", k, "atk")), v = poner(g, 1, "ENC-01", "batalla", 0, "atk");
  const e = [0, 1, 2].map(() => darMano(g, 1, "ENC-06")); irYa(g);
  for (let k = 0; k < 3; k++) { g.equipos[1].recursos = { alimento: 9, capital: 9, creencia: 9 }; ok(M.jugar(g, 0, { tipo: "atacar", uid: t[k].uid, objetivo: v.uid }), "ataca " + k); ok(M.jugar(g, 1, { tipo: "responder", uid: e[k].uid }), "embosca " + k); }
  igual(g.jugadores[1].batalla[0], v, "el objetivo sigue");
});
prueba("un objeto con Emboscar no gasta la emboscada", () => {
  const g = real(); vaciar(g); ricos(g, 1);
  const a = poner(g, 0, "GL-16", "batalla", 0, "atk"), v = poner(g, 1, "ENC-01", "batalla", 0, "atk");
  const p = darMano(g, 1, "ENC-25"), e = darMano(g, 1, "ENC-06"); irYa(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid }), "ataca");
  ok(M.jugar(g, 1, { tipo: "responder", uid: p.uid }), "Peto"); ok(M.jugar(g, 1, { tipo: "elegir", uids: [v.uid] }), "equipa");
  ok(M.jugar(g, 1, { tipo: "responder", uid: e.uid }), "todavía puede emboscar");
});
prueba("cadena de reacciones: una por movimiento y se resuelve de la última a la primera", () => {
  const g = real(); vaciar(g);
  const c = [0, 1, 0, 1, 0].map((a) => darMano(g, a, "AHA-27"));
  const EF27 = M.EF.cartas["AHA-27"], pasos = EF27.alActivar, orden = [];
  EF27.alActivar = [{ op: "fn", f: (gg, ctx) => orden.push(ctx.fuente) }];
  const paga = () => { for (const q of [0, 1]) g.equipos[q].recursos = { alimento: 9, capital: 9, creencia: 9 }; };
  paga(); ok(M.jugar(g, 0, { tipo: "activar", uid: c[0].uid }), "1");
  for (let k = 1; k < 5; k++) {
    paga(); igual(g.ventana.jugadores.join(), String(k % 2), "le toca al otro");
    igual(M.jugar(g, (k + 1) % 2, { tipo: "responder" }).ok, false, "el que acaba de jugar espera");
    ok(M.jugar(g, k % 2, { tipo: "responder", uid: c[k].uid }), "reacción " + k);
  }
  EF27.alActivar = pasos;
  igual(orden.join(), c.map((x) => x.uid).reverse().join(), "de la última a la primera");
});
prueba("al buscar en el mazo se revuelve, y robar o hacer mulligan no lo revuelve", () => {
  const orden = (j, m = "principal") => j[m].map((x) => x.uid);
  const g = real(); vaciar(g); ricos(g); const j = g.jugadores[0];
  const c = darMano(g, 0, "AHA-17"), antes = orden(j), rec = orden(j, "recursos").join(), rival = orden(g.jugadores[1]).join();
  ok(M.jugar(g, 0, { tipo: "bajar", uid: c.uid, desde: "mano", zona: "defensa", casilla: 0, pos: "def" }), "Mita");
  const u = g.pendiente.opciones.slice(0, 2).map((o) => o.uid); ok(M.jugar(g, 0, { tipo: "elegir", uids: u }), "elige");
  const despues = orden(j), sin = antes.filter((x) => !u.includes(x));
  igual(j.mano.filter((x) => u.includes(x.uid)).length, 2, "las 2 a la mano");
  igual([...despues].sort().join(), [...sin].sort().join(), "están todas"); igual(despues.join() !== sin.join(), true, "cambió el orden");
  igual(orden(j, "recursos").join(), rec, "Recursos igual"); igual(orden(g.jugadores[1]).join(), rival, "el del rival igual");
  const m = darMano(g, 0, "AHA-27"), b = orden(j); ok(M.jugar(g, 0, { tipo: "mulligan", uid: m.uid, robar_de: "principal" }), "mulligan");
  igual(orden(j).join(), [...b.slice(1), m.uid].join(), "la devuelta queda al fondo");
});
prueba("Arcángel Uriel: después de revolver, la carta elegida queda arriba", () => {
  const g = real(); vaciar(g); ricos(g); const j = g.jugadores[0], id = "ENC-37", c = darMano(g, 0, id);
  g.equipos[0].recursos = { alimento: 20, capital: 20, creencia: 20 };
  const x = M.jugar(g, 0, { tipo: "bajar", uid: c.uid, desde: "mano", zona: "batalla", casilla: 0, pos: "atk" }); ok(x, "baja");
  if (!g.pendiente) return; ok(M.jugar(g, 0, { tipo: "elegir", opcion: 1 }), "opción 2");
  const p = g.pendiente.opciones[5].uid; ok(M.jugar(g, 0, { tipo: "elegir", uids: [p] }), "principal"); const r = g.pendiente.opciones[1].uid; ok(M.jugar(g, 0, { tipo: "elegir", uids: [r] }), "recursos");
  igual(j.principal[0].uid, p, "arriba del Principal"); igual(j.recursos[0].uid, r, "arriba de Recursos");
});
prueba("si tumban la Pirca antes de su efecto no se pierde ninguna unidad", () => {
  const g = real(); vaciar(g); ricos(g);
  const u = poner(g, 0, "AHA-28", "batalla", 0, "atk"), c = darMano(g, 0, "AHA-18");
  ok(M.jugar(g, 0, { tipo: "bajar", uid: c.uid, desde: "mano", zona: "defensa", casilla: 0, pos: "def" }), "Pirca");
  H.mover(g, c, "mausoleo", null, []); let k = 0;
  while (g.pendiente && k++ < 5) ok(M.jugar(g, 0, g.pendiente.tipo === "opcion" ? { tipo: "elegir", opcion: 0 } : { tipo: "elegir", uids: [u.uid] }), "elige");
  igual(g.jugadores[0].batalla[0], u, "la unidad sigue en el campo");
});
prueba("una carta se mueve de casilla 1 vez por turno; cambiar ATK/DEF no cuenta", () => {
  const g = real(); vaciar(g); const j = g.jugadores[0];
  const a = poner(g, 0, "ENC-01", "defensa", 0, "atk"), b = poner(g, 0, "ENC-01", "batalla", 0, "atk"), c = poner(g, 0, "ENC-01", "batalla", 1, "atk");
  const mv = (x, zona, casilla) => M.jugar(g, 0, { tipo: "cambiar", uid: x.uid, zona, casilla });
  ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "def" }), "a DEF"); ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "atk" }), "a ATK");
  ok(mv(a, "batalla", 2), "se mueve"); igual(mv(a, "defensa", 1).error, "esa_carta_ya_se_movio_este_turno", "2da vez no");
  ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, pos: "def" }), "la posición sí");
  ok(mv(b, "batalla", 1), "b y c se intercambian"); igual(j.batalla[0] === c && j.batalla[1] === b, true, "cambiadas");
  igual(mv(c, "batalla", 4).error, "esa_carta_ya_se_movio_este_turno", "c también gastó"); igual(!!M.vistaPara(g, 0).jugadores[0].batalla[0].cambia_con, false, "la vista ya no lo ofrece");
  g.turno++; ok(mv(a, "defensa", 1), "otro turno sí");
});
prueba("desde la zona defensiva: no agrupa, no ataca directo y solo pega a la zona de batalla", () => {
  const g = real(); vaciar(g);
  const a = poner(g, 0, "ENC-01", "defensa", 0, "atk"), b = poner(g, 0, "ENC-01", "batalla", 0, "atk"), d = poner(g, 0, "GL-16", "defensa", 1, "atk"), e = poner(g, 0, "AHA-17", "defensa", 2, "atk");
  const r1 = poner(g, 1, "ENC-01", "batalla", 0, "atk"), r2 = poner(g, 1, "ENC-01", "defensa", 0, "def"); irYa(g);
  igual(M.vistaPara(g, 0).jugadores[0].defensa[0].agrupa_con, undefined, "no ofrece agrupar");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: r1.uid, agrupar: [b.uid] }).error, "desde_la_zona_defensiva_no_se_agrupa", "agrupar");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: r2.uid }).error, "desde_la_zona_defensiva_solo_se_ataca_a_la_zona_de_batalla", "a la defensiva");
  igual(M.jugar(g, 0, { tipo: "atacar", uid: d.uid, jugador: 1 }).error, "desde_la_zona_defensiva_no_se_ataca_directo", "Demoledor directo");
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: r1.uid }), "a la de batalla sí");
  g.jugadores[1].batalla.fill(null); g.jugadores[1].defensa.fill(null);
  igual(M.jugar(g, 0, { tipo: "atacar", uid: d.uid, jugador: 1 }).error, "desde_la_zona_defensiva_no_se_ataca_directo", "directo no"); igual(M.jugar(g, 0, { tipo: "atacar", uid: e.uid, jugador: 1 }).error, "las_estructuras_solo_atacan_unidades", "una estructura tampoco");
});
prueba("una unidad inmóvil solo va a la zona de batalla", () => {
  const g = real(); vaciar(g); ricos(g); const s = darMano(g, 0, "GL-07"); g.jugadores[0].mausoleo.push({ uid: g.sigUid++, carta: Object.keys(g.cartas).find((k) => g.cartas[k].alineamiento === "espiritista" && g.cartas[k].tipo === "unidad"), dueno: 0 });
  const baja = (zona) => M.jugar(g, 0, { tipo: "bajar", uid: s.uid, desde: "mano", zona, casilla: 0, pos: "atk" });
  igual(baja("defensa").error, "unidad_inmovil_solo_en_la_zona_de_batalla", "defensiva no"); ok(baja("batalla"), "batalla sí");
  igual(M.jugar(g, 0, { tipo: "cambiar", uid: s.uid, zona: "batalla", casilla: 2 }).error, "carta_inmovil", "no se mueve");
});
prueba("San Jorge: queda solo LUZ y al irse recupera su elemento", () => {
  const g = real(); vaciar(g);
  const id = Object.keys(g.cartas).find((k) => g.cartas[k].tipo === "unidad" && g.cartas[k].especie === "humano" && (g.cartas[k].elemento || []).includes("fuego") && !(g.cartas[k].elemento || []).includes("oscuridad"));
  const p = poner(g, 0, id, "batalla", 0, "atk");
  const es = (x) => M._candidatos(g, { jugador: 0, carta: "AHA-05", fuente: 0, vars: {} }, [{ j: "yo", zona: "campo" }], { elemento: x }).some((q) => q.inst === p);
  igual(es("fuego") && !es("luz"), true, "antes FUEGO"); const s = poner(g, 0, "ENC-33", "batalla", 1, "atk");
  igual(es("luz") && !es("fuego"), true, "con San Jorge solo LUZ"); H.mover(g, s, "mausoleo", null, []);
  igual(es("fuego") && !es("luz"), true, "vuelve a FUEGO");
});
prueba("en un ataque normal solo cabe 1 emboscada", () => {
  const g = real(); vaciar(g); ricos(g, 1);
  const a = poner(g, 0, "GL-16", "batalla", 0, "atk"), v = poner(g, 1, "ENC-01", "batalla", 0, "atk"), e = [0, 1].map(() => darMano(g, 1, "ENC-06")); irYa(g);
  ok(M.jugar(g, 0, { tipo: "atacar", uid: a.uid, objetivo: v.uid }), "ataca"); ok(M.jugar(g, 1, { tipo: "responder", uid: e[0].uid }), "1"); igual(g.ataque, null, "se resuelve");
});
prueba("intercambiar dos cartas de lugar", () => {
  const g = real(); vaciar(g);
  const a = poner(g, 0, "ENC-01", "batalla", 0, "atk"), b = poner(g, 0, "ENC-02", "defensa", 1, "def");
  igual(M.vistaPara(g, 0).jugadores[0].batalla[0].cambia_con[0], b.uid, "vista"); ok(M.jugar(g, 0, { tipo: "cambiar", uid: a.uid, zona: "defensa", casilla: 1 }), "cambio");
  igual(g.jugadores[0].batalla[0], b, "b"); igual(g.jugadores[0].defensa[1], a, "a");
});
prueba("límite de turnos: gana el que tiene más puntos, o empate", () => {
  for (const [pv, gana] of [[5, 1], [0, null]]) {
    const g = real(); g.limiteTurnos = 1; g.equipos[1].pv = pv; ok(M.jugar(g, 0, { tipo: "terminar_turno" }), "t1"); igual(g.fase, "jugando", "falta el segundo");
    ok(M.jugar(g, 1, { tipo: "robar" }), "roba"); ok(M.jugar(g, 1, { tipo: "terminar_turno" }), "t2"); igual(g.fase, "terminada", "fin"); igual(g.ganador, gana, "ganador");
  }
});
prueba("las estructuras activas solo atacan unidades y las inactivas no atacan", () => {
  const g = real(); vaciar(g);
  const activas = Object.keys(g.cartas).filter((k) => g.cartas[k].tipo === "estructura" && /^activ/i.test(g.cartas[k].brio)), inactivas = Object.keys(g.cartas).filter((k) => g.cartas[k].tipo === "estructura" && /^inactiv/i.test(g.cartas[k].brio));
  igual(activas.length > 0 && inactivas.length > 0, true, "hay de las dos");
  for (const k of activas) {
    const h = real(); vaciar(h); const e = poner(h, 0, k, "defensa", 0, "atk"), muro = poner(h, 1, inactivas[0], "defensa", 0, "def"); irYa(h);
    igual(M.jugar(h, 0, { tipo: "atacar", uid: e.uid, objetivo: muro.uid }).error, "las_estructuras_solo_atacan_unidades", k + " a estructura");
    h.jugadores[1].defensa.fill(null);
    igual(M.jugar(h, 0, { tipo: "atacar", uid: e.uid, jugador: 1 }).error, "las_estructuras_solo_atacan_unidades", k + " directo");
    const u = poner(h, 1, "ENC-01", "batalla", 0, "atk"), atras = poner(h, 1, "ENC-01", "defensa", 0, "def");
    igual(M.jugar(h, 0, { tipo: "atacar", uid: e.uid, objetivo: atras.uid }).error, "las_estructuras_solo_atacan_a_la_zona_de_batalla", k + " a la defensiva");
    ok(M.jugar(h, 0, { tipo: "atacar", uid: e.uid, objetivo: u.uid }), k + " a unidad");
  }
  for (const k of inactivas) {
    const h = real(); vaciar(h); const e = poner(h, 0, k, "defensa", 0, "atk"), u = poner(h, 1, "ENC-01", "batalla", 0, "atk"); irYa(h);
    igual(M.jugar(h, 0, { tipo: "atacar", uid: e.uid, objetivo: u.uid }).error, "una_estructura_inactiva_no_puede_atacar", k);
  }
});
prueba("Xalpen: siempre pide 2 humanas de la mano, el tablero, el cuartel o la reserva", () => {
  for (const caso of ["batalla", "cuartel", "mano", "reserva", "mezcla", "una", "ninguna"]) {
    const g = real(); vaciar(g); ricos(g); const j = g.jugadores[0]; j.mano = []; j.reserva = [];
    const mk = (carta) => ({ uid: g.sigUid++, carta, dueno: 0, pos: "atk", herida: 0, contusion: 0, mods: [], origen: "principal" });
    const x = mk("AHA-39"); x.origen = "sobrenatural"; j.sobrenatural.push(x);
    const u = [mk("ENC-01"), mk("ENC-01")];
    if (caso === "batalla") { j.batalla[1] = u[0]; j.batalla[2] = u[1]; }
    if (caso === "cuartel") poner(g, 0, "AHA-17", "defensa", 1, "def").acuartelados = u;
    if (caso === "mano") j.mano.push(...u);
    if (caso === "reserva") j.reserva.push(...u);
    if (caso === "mezcla") { j.mano.push(u[0], mk("AHA-04"), mk("AHA-25")); j.reserva.push(u[1]); }
    if (caso === "una") j.mano.push(u[0]);
    const antes = g.equipos[0].recursos.creencia, r = M.jugar(g, 0, { tipo: "bajar", uid: x.uid, desde: "sobrenatural", zona: "batalla", casilla: 0, pos: "atk" });
    if (caso === "una" || caso === "ninguna") { igual(r.error, "falta_costo_extra", caso); igual(g.equipos[0].recursos.creencia, antes, "no cobra"); continue; }
    ok(r, caso);
    igual(!!g.pendiente && g.pendiente.min === 2 && g.pendiente.opciones.length === 2, true, caso + " pide 2");
    igual(M.jugar(g, 0, { tipo: "elegir", uids: [u[0].uid] }).ok, false, caso + " no acepta 1");
    ok(M.jugar(g, 0, { tipo: "elegir", uids: u.map((c) => c.uid) }), caso + " paga");
    igual(u.every((c) => j.mausoleo.includes(c)), true, caso + " al mausoleo");
    igual(j.batalla[0], x, caso + " Xalpen en la mesa");
  }
});
prueba("copias por mazo: 3 de cada carta, 4 solo de los peones sin efecto", () => {
  const de = (id) => M.maxCopias(R[id]);
  for (const id of ["AHA-12", "AHA-13", "ENC-01", "ENC-02"]) igual(de(id), 4, id);
  for (const id of ["VP-05", "VP-02", "AHA-27", "AHA-23", "AHA-17", "AHA-05"]) igual(de(id), 3, id);
  for (const id of Object.keys(R)) igual(de(id) === 4, ["AHA-12", "AHA-13", "ENC-01", "ENC-02"].includes(id), "solo esas 4: " + id);
  const g = real(), armar = (id, n) => { const ids = Object.keys(R).filter((k) => R[k].tipo !== "estructura" && !R[k].sobrenatural && k !== id), es = Object.keys(R).filter((k) => R[k].tipo === "estructura"), so = Object.keys(R).filter((k) => R[k].sobrenatural); return { principal: ids.slice(0, 40).concat(Array(n).fill(id)), sobrenatural: so.slice(0, 2), recursos: es.slice(0, 8) }; };
  igual(M.validarMazo(armar("AHA-27", 3), R), null, "3 Coca"); igual(M.validarMazo(armar("AHA-27", 4), R), "demasiadas_copias_AHA-27_4_max_3", "4 Coca");
  igual(M.validarMazo(armar("ENC-01", 4), R), null, "4 Aldeana"); igual(M.validarMazo(armar("ENC-01", 5), R), "demasiadas_copias_ENC-01_5_max_4", "5 Aldeana");
});
console.log(`\n${pasaron} pasaron, ${fallaron} fallaron\n`);
process.exit(fallaron ? 1 : 0);
