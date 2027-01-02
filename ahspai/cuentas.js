// Cuentas de jugadores de Ahspai: usuario + contraseña, guardadas en Neon (Postgres).
// Cada cuenta es una fila con sus datos en JSON: colección, mazos, monedas, estadísticas, amigos...
//
// Dónde se conecta (variables de Render):
//   DATABASE_URL = la línea completa "postgresql://..."  o  solo la contraseña de Neon
//   (también sirve PGPASSWORD). El servidor, el usuario y la base de Neon ya vienen puestos abajo.
// Si no hay nada configurado (por ejemplo, en tu compu para probar), guarda en memoria y avisa.
"use strict";
const crypto = require("crypto");
const CARTAS = require("./cartas.js");
const RAREZAS = require("./rarezas.js");
const motor = require("./motor.js");

const NEON = {
  host: "ep-proud-mud-arbefpj4-pooler.c-4.us-west-2.aws.neon.tech",
  user: "neondb_owner",
  database: "neondb",
};

// Copias iniciales según la rareza.
// Cuentas viejas: recibieron AHAHO + Encuentro con 3/2/1/1 (se quedan así).
// Cuentas nuevas: eligen UN mazo (AHAHO o Encuentro) con 2/2/1/1, y se rellena con
// comunes del otro mazo hasta que alcance para un mazo jugable.
const COPIAS_INICIALES = { comun: 3, legendaria: 2, mitica: 1, divina: 1 };
const COPIAS_REGALO = { comun: 2, legendaria: 2, mitica: 1, divina: 1 };
const EXPANSIONES_INICIALES = ["AHAHO", "ENCUENTRO"];
const PREMIO = { ganada: 50, empatada: 25, perdida: 10 };
const SOBRE = { precio: 100, cartas: 5 };
const PROB_RAREZA = [["comun", 80], ["legendaria", 15], ["mitica", 4], ["divina", 1]]; // de 100
const SOBRES = { todas: null, AHAHO: "AHAHO", ENCUENTRO: "ENCUENTRO" }; // qué expansión trae cada sobre

// Logros: se calculan con los datos de la cuenta
const LOGROS = [
  { id: "primera_victoria", t: "Primera victoria", d: "Gana tu primera partida", ok: (d) => d.stats.ganadas >= 1 },
  { id: "veterano", t: "Veterano", d: "Juega 20 partidas", ok: (d) => d.stats.ganadas + d.stats.perdidas + d.stats.empatadas >= 20 },
  { id: "imparable", t: "Imparable", d: "Gana 5 partidas seguidas", ok: (d) => (d.mejorRacha || 0) >= 5 },
  { id: "campeon", t: "Campeon", d: "Gana 50 partidas", ok: (d) => d.stats.ganadas >= 50 },
  { id: "coleccionista", t: "Coleccionista", d: "Ten 50 cartas distintas", ok: (d) => Object.values(d.coleccion).filter((n) => n > 0).length >= 50 },
  { id: "completo", t: "Album completo", d: "Ten todas las cartas", ok: (d) => Object.keys(CARTAS).every((k) => (d.coleccion[k] || 0) > 0) },
  { id: "arquitecto", t: "Arquitecto", d: "Guarda 3 mazos", ok: (d) => d.mazos.filter(Boolean).length >= 3 },
  { id: "abre_sobres", t: "Abre-sobres", d: "Abre 10 sobres", ok: (d) => (d.sobres || 0) >= 10 },
  { id: "divino", t: "Divino", d: "Consigue una carta divina", ok: (d) => Object.keys(d.coleccion).some((k) => d.coleccion[k] > 0 && RAREZAS[k] === "divina") },
  { id: "rico", t: "Bolsillo lleno", d: "Junta 1000 monedas", ok: (d) => d.monedas >= 1000 },
  { id: "campeon_torneo", t: "Campeon de torneo", d: "Gana un torneo del Contador Ashpai", ok: (d) => (d.torneos_ganados || 0) >= 1 },
];

let pool = null;      // conexión a Neon
let memoria = null;   // si no hay base de datos: Map usuario -> fila
let memRank = null;
let memTorneos = null;
let memAjustes = null;
let memCodigos = null; // si no hay base de datos: Map codigo -> fila
let listo = null;     // promesa de inicio

function configPg() {
  const url = process.env.DATABASE_URL || "";
  if (url.includes("://")) {
    // Línea completa: se quita channel_binding (no hace falta y algunas versiones no lo entienden)
    const limpia = url.replace(/[?&]channel_binding=[^&]*/g, "").replace(/\?&/, "?").replace(/\?$/, "");
    return { connectionString: limpia, ssl: { rejectUnauthorized: true } };
  }
  const clave = url || process.env.PGPASSWORD || "";
  if (!clave) return null;
  return {
    host: process.env.PGHOST || NEON.host,
    user: process.env.PGUSER || NEON.user,
    database: process.env.PGDATABASE || NEON.database,
    password: clave,
    port: 5432,
    ssl: { rejectUnauthorized: true },
  };
}

function iniciar() {
  if (listo) return listo;
  listo = (async () => {
    const cfg = configPg();
    if (!cfg) {
      console.log("[Ahspai] Sin base de datos (DATABASE_URL vacía): las cuentas se guardan solo en memoria.");
      memoria = new Map();
      memCodigos = new Map(codigosBase().map((f) => [f.codigo, f]));
      memRank = new Map(rankingsBase().map((f) => [f.id, f]));
      memTorneos = new Map();
      memAjustes = new Map();
      return;
    }
    const { Pool } = require("pg");
    pool = new Pool({ ...cfg, max: 5, idleTimeoutMillis: 30000 });
    pool.on("error", (e) => console.log("[Ahspai] Error de la base de datos:", e.message));
    await pool.query(`CREATE TABLE IF NOT EXISTS ahspai_cuentas (
      usuario TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      hash TEXT NOT NULL,
      sal TEXT NOT NULL,
      token TEXT,
      datos JSONB NOT NULL,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    // Versión de cada cuenta: si dos aparatos guardan a la vez, el segundo se reintenta en vez de pisar al primero
    await pool.query("ALTER TABLE ahspai_cuentas ADD COLUMN IF NOT EXISTS ver INTEGER NOT NULL DEFAULT 0");
    // Códigos de regalo (los crea el admin desde el Contador Ashpai)
    await pool.query(`CREATE TABLE IF NOT EXISTS ahspai_codigos (
      codigo TEXT PRIMARY KEY,
      premio JSONB NOT NULL,
      usos_max INTEGER NOT NULL DEFAULT 1,
      usos INTEGER NOT NULL DEFAULT 0,
      canjes JSONB NOT NULL DEFAULT '[]',
      nota TEXT NOT NULL DEFAULT '',
      por TEXT NOT NULL,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await pool.query("ALTER TABLE ahspai_codigos ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true");
    await pool.query("ALTER TABLE ahspai_codigos ADD COLUMN IF NOT EXISTS vence TIMESTAMPTZ");
    for (const f of codigosBase()) await pool.query("INSERT INTO ahspai_codigos (codigo, premio, usos_max, nota, por) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (codigo) DO UPDATE SET premio = $2, usos_max = $3, activo = true, vence = NULL", [f.codigo, JSON.stringify(f.premio), f.usos_max, f.nota, f.por]);
    await pool.query(`CREATE TABLE IF NOT EXISTS ahspai_rankings (
      id TEXT PRIMARY KEY,
      titulo TEXT NOT NULL,
      filas JSONB NOT NULL DEFAULT '[]',
      ver INTEGER NOT NULL DEFAULT 0,
      borrado BOOLEAN NOT NULL DEFAULT false,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS ahspai_torneos (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      formato TEXT NOT NULL,
      por TEXT NOT NULL,
      jugadores JSONB NOT NULL,
      estado TEXT NOT NULL DEFAULT 'espera',
      sumado JSONB NOT NULL DEFAULT '[]',
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await pool.query("CREATE TABLE IF NOT EXISTS ahspai_ajustes (id TEXT PRIMARY KEY, datos JSONB NOT NULL)");
    for (const f of rankingsBase()) await pool.query("INSERT INTO ahspai_rankings (id, titulo, filas, creado) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING", [f.id, f.titulo, JSON.stringify(f.filas), f.creado]);
    console.log("[Ahspai] Base de datos Neon lista.");
  })().catch((e) => {
    console.log("[Ahspai] No se pudo conectar a la base de datos:", e.message);
    listo = null; // se reintenta en el próximo pedido
    throw new Error("base_de_datos_no_disponible");
  });
  return listo;
}

// ---------- Guardar y leer ----------
// En memoria se guardan copias (así se comporta igual que la base de datos)
const copia = (f) => (f ? JSON.parse(JSON.stringify(f)) : null);
async function leer(usuario) {
  await iniciar();
  if (memoria) return copia(memoria.get(usuario));
  const r = await pool.query("SELECT usuario, nombre, hash, sal, token, datos, ver FROM ahspai_cuentas WHERE usuario = $1", [usuario]);
  return r.rows[0] || null;
}
async function leerPorToken(tokenHash) {
  await iniciar();
  if (memoria) { for (const f of memoria.values()) if ((f.datos.tokens || []).includes(tokenHash)) return copia(f); return null; }
  const r = await pool.query("SELECT usuario, nombre, hash, sal, token, datos, ver FROM ahspai_cuentas WHERE datos->'tokens' ? $1", [tokenHash]);
  return r.rows[0] || null;
}
async function insertar(f) {
  await iniciar();
  if (memoria) { if (memoria.has(f.usuario)) return false; memoria.set(f.usuario, copia({ ...f, ver: 0 })); return true; }
  const r = await pool.query(
    "INSERT INTO ahspai_cuentas (usuario, nombre, hash, sal, token, datos) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (usuario) DO NOTHING",
    [f.usuario, f.nombre, f.hash, f.sal, f.token, JSON.stringify(f.datos)]);
  return r.rowCount === 1;
}
// Guarda solo si nadie más guardó esa cuenta desde que la leímos; si no, avisa "conflicto"
async function actualizar(f) {
  await iniciar();
  const ver = f.ver || 0;
  if (memoria) {
    const actual = memoria.get(f.usuario);
    if (!actual || (actual.ver || 0) !== ver) throw new Error("conflicto");
    memoria.set(f.usuario, copia({ ...f, ver: ver + 1 }));
    f.ver = ver + 1;
    return;
  }
  const r = await pool.query("UPDATE ahspai_cuentas SET token = $2, datos = $3, ver = ver + 1 WHERE usuario = $1 AND ver = $4",
    [f.usuario, f.token, JSON.stringify(f.datos), ver]);
  if (r.rowCount !== 1) throw new Error("conflicto");
  f.ver = ver + 1;
}
async function actualizarDos(f1, f2) {
  await iniciar();
  const dos = [f1, f2].sort((a, b) => (a.usuario < b.usuario ? -1 : 1));
  if (memoria) {
    for (const f of dos) { const x = memoria.get(f.usuario); if (!x || (x.ver || 0) !== (f.ver || 0)) throw new Error("conflicto"); }
    for (const f of dos) { f.ver = (f.ver || 0) + 1; memoria.set(f.usuario, copia(f)); }
    return;
  }
  const c = await pool.connect();
  let roto = false;
  try {
    await c.query("BEGIN");
    for (const f of dos) {
      const r = await c.query("UPDATE ahspai_cuentas SET datos = $2, ver = ver + 1 WHERE usuario = $1 AND ver = $3", [f.usuario, JSON.stringify(f.datos), f.ver || 0]);
      if (r.rowCount !== 1) throw new Error("conflicto");
    }
    await c.query("COMMIT");
  } catch (e) {
    try { await c.query("ROLLBACK"); } catch (x) { roto = true; }
    throw e;
  } finally { c.release(roto); }
  for (const f of dos) f.ver = (f.ver || 0) + 1;
}
// Repite la operación (leyendo de nuevo) si hubo conflicto
async function reintentar(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (e.message !== "conflicto" || i >= 4) throw e; await new Promise((r) => setTimeout(r, 30 + Math.random() * 70)); }
  }
}

// ---------- Contraseñas y tokens ----------
function hashClave(clave, sal) {
  return new Promise((res, rej) => crypto.scrypt(String(clave), sal, 32, (e, k) => (e ? rej(e) : res(k.toString("hex")))));
}
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
// Cada aparato con "Recordarme" tiene su token; se guardan los últimos 5
function nuevoToken(f) {
  const t = crypto.randomBytes(24).toString("hex");
  const h = hashToken(t);
  f.token = h;
  f.datos.tokens = [...(f.datos.tokens || []).filter((x) => x !== h), h].slice(-5);
  return t;
}

// ---------- Datos de una cuenta nueva ----------
function coleccionInicial() {
  const col = {};
  for (const [id, c] of Object.entries(CARTAS)) {
    if (!EXPANSIONES_INICIALES.includes(c.expansion)) continue;
    col[id] = COPIAS_INICIALES[RAREZAS[id] || "comun"] || 1;
  }
  return col;
}
// Colección de regalo de una cuenta nueva: el mazo elegido (2/2/1/1) + comunes del otro
// mazo, de a una copia, solo las que hagan falta para llegar al mínimo de un mazo jugable.
// Mazo de regalo: la lista EXACTA de cartas de regalo.js (AHAHO o ENCUENTRO)
function coleccionRegalo(exp) {
  return require("./regalo.js").coleccion(exp, CARTAS);
}
function datosNuevos() {
  return {
    creado: new Date().toISOString(),
    coleccion: {},
    elegir_mazo: true,                        // al entrar elige AHAHO o ENCUENTRO
    mazos: [null, null, null, null, null],    // 5 espacios para guardar mazos
    activo: -1,                               // qué mazo está activo
    monedas: 0,
    stats: { ganadas: 0, perdidas: 0, empatadas: 0 },
    logros: [],
    foto: "condor_andino",
    amigos: [],
    solicitudes: [],
  };
}

// ---------- Mazos ----------
const categoria = (id) => (CARTAS[id].tipo === "estructura" ? "recursos" : CARTAS[id].sobrenatural ? "sobrenatural" : "principal");

// Revisa un mazo: que tengas las copias, que cada carta vaya en su mazo, y si ya se puede jugar
function revisarMazo(col, m) {
  const cuenta = {};
  for (const lista of ["principal", "sobrenatural", "recursos"]) {
    if (!Array.isArray(m[lista])) return { error: "mazo_invalido" };
    for (const id of m[lista]) {
      if (!CARTAS[id]) return { error: "carta_no_existe" };
      if (categoria(id) !== lista) return { error: "carta_en_mazo_equivocado" };
      cuenta[id] = (cuenta[id] || 0) + 1;
    }
  }
  for (const [id, n] of Object.entries(cuenta)) if (n > (col[id] || 0)) return { error: "no_tienes_tantas_copias" };
  const problema = motor.validarMazo(m, CARTAS);
  return { listo: problema === null, problema };
}

// Arma un mazo jugable con la colección (para que una cuenta nueva pueda jugar de una)
function mazoInicial(col) {
  const m = { nombre: "Mazo inicial", principal: [], sobrenatural: [], recursos: [] };
  const meta = { principal: 40, sobrenatural: 6, recursos: 10 };
  const ids = Object.keys(col).sort();
  for (let ronda = 0; ronda < 4; ronda++) {
    for (const id of ids) {
      const l = categoria(id);
      if (m[l].length >= meta[l]) continue;
      const ya = m[l].filter((x) => x === id).length;
      if (ya >= col[id] || ya > ronda) continue;
      m[l].push(id);
      if (revisarMazo(col, m).error || (motor.validarMazo({ principal: [], sobrenatural: [], recursos: [], ...m }, CARTAS) || "").startsWith("demasiadas")) m[l].pop();
    }
  }
  const r = revisarMazo(col, m);
  m.listo = !!r.listo;
  return m;
}

// El mazo activo listo para la partida (o null si no hay)
function mazoParaJugar(d) {
  const m = d.activo >= 0 ? d.mazos[d.activo] : null;
  if (!m || !revisarMazo(d.coleccion, m).listo) return null;
  return { principal: [...m.principal], sobrenatural: [...m.sobrenatural], recursos: [...m.recursos] };
}

// Etiquetas especiales: las pone solo el servidor, según la cuenta (usuario en minúsculas)
const ETIQUETAS = { pixzero_x: "CREADOR", pixzero_z: "CREADOR" };
const etiquetaDe = (usuario) => (Object.hasOwn(ETIQUETAS, usuario) ? ETIQUETAS[usuario] : "");

// Lo que el juego necesita mostrar de la cuenta
function perfil(f) {
  const d = f.datos;
  const copias = Object.values(d.coleccion || {}).reduce((a, n) => a + n, 0);
  const mazo = d.activo >= 0 && d.mazos[d.activo] ? d.mazos[d.activo] : null;
  return {
    usuario: f.usuario,
    nombre: f.nombre,
    monedas: d.monedas,
    stats: d.stats,
    foto: d.foto,
    cartas_distintas: Object.keys(d.coleccion || {}).length,
    copias,
    mazos_guardados: d.mazos.filter(Boolean).length,
    mazo_activo: mazo ? mazo.nombre : "",
    amigos: (d.amigos || []).length,
    solicitudes: (d.solicitudes || []).length,
    logros: LOGROS.map((l) => ({ id: l.id, t: l.t, d: l.d, ok: !!l.ok(d) })),
    creado: d.creado || "",
    racha: d.racha || 0,
    sobres: d.sobres || 0,
    elegir_mazo: !!d.elegir_mazo,
    torneos_ganados: d.torneos_ganados || 0,
    es_admin: esAdmin(f.usuario),
    etiqueta: etiquetaDe(f.usuario),
    puede_codigos: puedeCodigos(f.usuario),
  };
}

// ---------- Lo que se usa desde scripts.js ----------
const USUARIO_OK = /^[a-zA-Z0-9_]{3,16}$/;

async function crear(usuario, clave) {
  usuario = String(usuario || "").trim();
  clave = String(clave || "");
  if (!USUARIO_OK.test(usuario)) throw new Error("usuario_invalido");
  if (clave.length < 4 || clave.length > 64) throw new Error("clave_muy_corta");
  const sal = crypto.randomBytes(16).toString("hex");
  const f = { usuario: usuario.toLowerCase(), nombre: usuario, sal, hash: await hashClave(clave, sal), token: null, datos: { ...datosNuevos(), tokens: [] } };
  const token = nuevoToken(f);
  if (!(await insertar(f))) throw new Error("usuario_ya_existe");
  return { token, perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}

// Cuentas creadas antes de los mazos: se les arma el mazo inicial
function completar(f) {
  const d = f.datos;
  if (!Array.isArray(d.mazos)) d.mazos = [null, null, null, null, null];
  if (!d.elegir_mazo && !d.mazos.some(Boolean)) { d.mazos[0] = mazoInicial(d.coleccion); d.activo = d.mazos[0].listo ? 0 : -1; }
  for (const m of d.mazos) if (m) m.listo = !!revisarMazo(d.coleccion, m).listo;
  if (d.activo >= 0 && !(d.mazos[d.activo] && d.mazos[d.activo].listo)) d.activo = -1;
  if (!d.creado) d.creado = new Date().toISOString();
}

async function _entrar(usuario, clave) {
  const f = await leer(String(usuario || "").trim().toLowerCase());
  if (!f) throw new Error("usuario_o_clave_incorrectos");
  const h = await hashClave(clave, f.sal);
  if (!crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(f.hash, "hex"))) throw new Error("usuario_o_clave_incorrectos");
  completar(f);
  const token = nuevoToken(f);
  await actualizar(f);
  return { token, perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}

async function _conToken(token) {
  if (!token) throw new Error("sesion_vencida");
  const f = await leerPorToken(hashToken(token));
  if (!f) throw new Error("sesion_vencida");
  const antes = JSON.stringify(f.datos.mazos);
  completar(f);
  if (JSON.stringify(f.datos.mazos) !== antes) await actualizar(f);
  return { token, perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}

// Cuenta nueva: elige su mazo de regalo (una sola vez)
async function _elegirMazo(usuario, exp) {
  exp = String(exp || "").toUpperCase();
  if (!EXPANSIONES_INICIALES.includes(exp)) throw new Error("mazo_no_existe");
  const f = await leer(usuario);
  if (!f) throw new Error("no_has_entrado");
  const d = f.datos;
  if (!d.elegir_mazo) throw new Error("ya_elegiste_mazo");
  d.coleccion = coleccionRegalo(exp);
  const m = mazoInicial(d.coleccion);
  m.nombre = exp === "AHAHO" ? "Mazo AHAHO" : "Mazo Encuentro";
  d.mazos[0] = m;
  d.activo = m.listo ? 0 : -1;
  delete d.elegir_mazo;
  await actualizar(f);
  return { perfil: perfil(f), mazo: mazoParaJugar(d) };
}

// Cerrar sesión en este aparato: su token deja de servir
async function _salir(usuario, token) {
  const f = await leer(usuario);
  if (!f) return;
  const h = hashToken(token);
  f.datos.tokens = (f.datos.tokens || []).filter((x) => x !== h);
  await actualizar(f);
}

// La colección completa: { idCarta: copias }
async function verColeccion(usuario) {
  const f = await leer(usuario);
  if (!f) throw new Error("cuenta_no_existe");
  return { coleccion: f.datos.coleccion || {} };
}

async function verPerfil(usuario) {
  const f = await leer(usuario);
  if (!f) throw new Error("cuenta_no_existe");
  return perfil(f);
}

// Al terminar una partida: monedas y estadísticas. resultado = "ganada" | "perdida" | "empatada"
async function _premiar(usuario, resultado) {
  const f = await leer(usuario);
  if (!f || !PREMIO[resultado]) return null;
  f.datos.monedas += PREMIO[resultado];
  const k = resultado === "ganada" ? "ganadas" : resultado === "perdida" ? "perdidas" : "empatadas";
  f.datos.stats[k] = (f.datos.stats[k] || 0) + 1;
  f.datos.racha = resultado === "ganada" ? (f.datos.racha || 0) + 1 : 0;
  f.datos.mejorRacha = Math.max(f.datos.mejorRacha || 0, f.datos.racha);
  await actualizar(f);
  return { monedas: PREMIO[resultado], perfil: perfil(f) };
}

async function cargar(usuario) {
  const f = await leer(usuario);
  if (!f) throw new Error("cuenta_no_existe");
  completar(f);
  return f;
}

// ---------- Mazos ----------
async function verMazos(usuario) {
  const f = await cargar(usuario);
  return { mazos: f.datos.mazos, activo: f.datos.activo, coleccion: f.datos.coleccion };
}
async function _guardarMazo(usuario, slot, m) {
  slot = Math.floor(Number(slot));
  if (!(slot >= 0 && slot < 5)) throw new Error("espacio_invalido");
  const f = await cargar(usuario);
  const mazo = {
    nombre: String(m?.nombre || "Mi mazo").trim().slice(0, 20) || "Mi mazo",
    principal: Array.isArray(m?.principal) ? m.principal.map(String).slice(0, 60) : [],
    sobrenatural: Array.isArray(m?.sobrenatural) ? m.sobrenatural.map(String).slice(0, 12) : [],
    recursos: Array.isArray(m?.recursos) ? m.recursos.map(String).slice(0, 12) : [],
  };
  const r = revisarMazo(f.datos.coleccion, mazo);
  if (r.error) throw new Error(r.error);
  mazo.listo = r.listo;
  f.datos.mazos[slot] = mazo;
  if (f.datos.activo === slot && !mazo.listo) f.datos.activo = -1;
  await actualizar(f);
  return { mazos: f.datos.mazos, activo: f.datos.activo, problema: r.problema || "", perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}
async function _borrarMazo(usuario, slot) {
  const f = await cargar(usuario);
  slot = Math.floor(Number(slot));
  if (!f.datos.mazos[slot]) throw new Error("espacio_vacio");
  f.datos.mazos[slot] = null;
  if (f.datos.activo === slot) f.datos.activo = -1;
  await actualizar(f);
  return { mazos: f.datos.mazos, activo: f.datos.activo, perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}
async function _activarMazo(usuario, slot) {
  const f = await cargar(usuario);
  slot = Math.floor(Number(slot));
  const m = f.datos.mazos[slot];
  if (!m) throw new Error("espacio_vacio");
  if (!revisarMazo(f.datos.coleccion, m).listo) throw new Error("mazo_incompleto");
  f.datos.activo = slot;
  await actualizar(f);
  return { mazos: f.datos.mazos, activo: f.datos.activo, perfil: perfil(f), mazo: mazoParaJugar(f.datos) };
}

// ---------- Tienda ----------
function sacarCarta(pool) {
  let tiro = crypto.randomInt(100), rareza = "comun";
  for (const [r, p] of PROB_RAREZA) { if (tiro < p) { rareza = r; break; } tiro -= p; }
  // Si en ese sobre no hay de esa rareza, baja a la siguiente más común
  const orden = ["divina", "mitica", "legendaria", "comun"];
  for (let i = orden.indexOf(rareza); i < orden.length; i++) {
    const opciones = pool.filter((id) => (RAREZAS[id] || "comun") === orden[i]);
    if (opciones.length) return opciones[crypto.randomInt(opciones.length)];
  }
  return pool[crypto.randomInt(pool.length)];
}
async function _comprarSobre(usuario, tipo) {
  if (!(tipo in SOBRES)) throw new Error("sobre_invalido");
  const f = await cargar(usuario);
  await prepararLibres(f);
  if (f.datos.monedas < SOBRE.precio) throw new Error("no_te_alcanzan_las_monedas");
  const pool = Object.keys(CARTAS).filter((id) => !SOBRES[tipo] || CARTAS[id].expansion === SOBRES[tipo]);
  const cartas = [], nuevas = [];
  for (let i = 0; i < SOBRE.cartas; i++) {
    const id = sacarCarta(pool);
    if (!(f.datos.coleccion[id] > 0) && !nuevas.includes(id)) nuevas.push(id);
    f.datos.coleccion[id] = (f.datos.coleccion[id] || 0) + 1;
    f.datos.libres[id] = (f.datos.libres[id] || 0) + 1;
    cartas.push(id);
  }
  f.datos.monedas -= SOBRE.precio;
  f.datos.sobres = (f.datos.sobres || 0) + 1;
  await actualizar(f);
  return { cartas, nuevas, perfil: perfil(f) };
}

// ---------- Perfil ----------
async function _cambiarFoto(usuario, carta) {
  const f = await cargar(usuario);
  const c = CARTAS[carta];
  if (!c || !(f.datos.coleccion[carta] > 0)) throw new Error("no_tienes_esa_carta");
  f.datos.foto = c.archivo;
  await actualizar(f);
  return perfil(f);
}
async function perfilPublico(usuario) {
  const f = await cargar(String(usuario || "").toLowerCase());
  const p = perfil(f);
  return { usuario: p.usuario, nombre: p.nombre, foto: p.foto, stats: p.stats, logros: p.logros, creado: p.creado, amigos: p.amigos, etiqueta: p.etiqueta };
}

// ---------- Amigos ----------
async function _solicitar(usuario, otro) {
  otro = String(otro || "").trim().toLowerCase();
  if (!otro) throw new Error("escribe_un_usuario");
  if (otro === usuario) throw new Error("no_puedes_agregarte");
  const yo = await cargar(usuario);
  const el = await leer(otro);
  if (!el) throw new Error("ese_usuario_no_existe");
  if ((yo.datos.amigos || []).includes(otro)) throw new Error("ya_son_amigos");
  // Si él ya me había mandado solicitud, quedan amigos de una
  if ((yo.datos.solicitudes || []).includes(otro)) return _responder(usuario, otro, true);
  el.datos.solicitudes = [...new Set([...(el.datos.solicitudes || []), usuario])].slice(-50);
  await actualizar(el);
  return { enviada: true, nombre: el.nombre };
}
async function _responder(usuario, otro, aceptar) {
  otro = String(otro || "").toLowerCase();
  const yo = await cargar(usuario);
  yo.datos.solicitudes = (yo.datos.solicitudes || []).filter((x) => x !== otro);
  if (aceptar) {
    const el = await leer(otro);
    if (el) {
      yo.datos.amigos = [...new Set([...(yo.datos.amigos || []), otro])];
      el.datos.amigos = [...new Set([...(el.datos.amigos || []), usuario])];
      el.datos.solicitudes = (el.datos.solicitudes || []).filter((x) => x !== usuario);
      await actualizar(el);
    }
  }
  await actualizar(yo);
  return { amigos: true, perfil: perfil(yo) };
}
async function _quitarAmigo(usuario, otro) {
  otro = String(otro || "").toLowerCase();
  const yo = await cargar(usuario);
  yo.datos.amigos = (yo.datos.amigos || []).filter((x) => x !== otro);
  await actualizar(yo);
  const el = await leer(otro);
  if (el) { el.datos.amigos = (el.datos.amigos || []).filter((x) => x !== usuario); await actualizar(el); }
  return { perfil: perfil(yo) };
}
// Lista con nombre y foto de cada uno (el estado "en línea" lo pone scripts.js)
async function listaAmigos(usuario) {
  const yo = await cargar(usuario);
  const datosDe = async (u) => { const f = await leer(u); return f ? { usuario: f.usuario, nombre: f.nombre, foto: f.datos.foto, etiqueta: etiquetaDe(f.usuario) } : null; };
  const amigos = (await Promise.all((yo.datos.amigos || []).map(datosDe))).filter(Boolean);
  const solicitudes = (await Promise.all((yo.datos.solicitudes || []).map(datosDe))).filter(Boolean);
  return { amigos, solicitudes };
}
async function premiosCanjeados(usuario) {
  if (memCodigos) return [...memCodigos.values()].filter((f) => f.canjes.includes(usuario)).map((f) => f.premio);
  return (await pool.query("SELECT premio FROM ahspai_codigos WHERE canjes ? $1", [usuario])).rows.map((x) => x.premio);
}
async function prepararLibres(f) {
  const d = f.datos;
  if (d.libres) return;
  d.libres = {};
  if (!(d.sobres > 0)) return;
  const premios = await premiosCanjeados(f.usuario);
  if (premios.some((p) => p.sobre !== undefined)) return;
  const fijas = {};
  for (const col of [coleccionInicial(), coleccionRegalo("AHAHO"), coleccionRegalo("ENCUENTRO")]) for (const [id, n] of Object.entries(col)) fijas[id] = Math.max(fijas[id] || 0, n);
  const sumar = (id, n) => { fijas[id] = (fijas[id] || 0) + n; };
  for (const p of premios) {
    if (p.mazo && MAZOS_CODIGO[p.mazo]) for (const [id, n] of Object.entries(cartasDeMazo(p.mazo))) sumar(id, n);
    if (p.carta) sumar(p.carta, p.copias || 1);
    for (const x of p.cartas || []) sumar(x.id, x.n);
  }
  for (const [id, n] of Object.entries(d.coleccion)) if (n > (fijas[id] || 0)) d.libres[id] = n - (fijas[id] || 0);
}
function usoEnMazos(d) {
  const max = {};
  for (const m of d.mazos) {
    if (!m) continue;
    const n = {};
    for (const l of ["principal", "sobrenatural", "recursos"]) for (const id of m[l]) n[id] = (n[id] || 0) + 1;
    for (const [id, x] of Object.entries(n)) max[id] = Math.max(max[id] || 0, x);
  }
  return max;
}
async function datosCambio(usuario, soloNombre) {
  const f = await leer(usuario);
  if (!f) { if (soloNombre) return null; throw new Error("cuenta_no_existe"); }
  if (soloNombre) return { nombre: f.nombre };
  completar(f);
  await prepararLibres(f);
  return { nombre: f.nombre, libres: f.datos.libres, en_mazo: usoEnMazos(f.datos), coleccion: f.datos.coleccion };
}
function recortarMazos(d) {
  const tocados = [];
  d.mazos.forEach((m, i) => {
    if (!m) return;
    const n = {};
    let quito = false;
    for (const l of ["principal", "sobrenatural", "recursos"]) m[l] = m[l].filter((id) => {
      n[id] = (n[id] || 0) + 1;
      if (n[id] <= (d.coleccion[id] || 0)) return true;
      quito = true;
      return false;
    });
    if (!quito) return;
    m.listo = !!revisarMazo(d.coleccion, m).listo;
    if (d.activo === i && !m.listo) d.activo = -1;
    tocados.push(m.nombre);
  });
  return tocados;
}
async function _intercambiar(u1, u2, da1, da2) {
  const f1 = await cargar(u1), f2 = await cargar(u2);
  await prepararLibres(f1);
  await prepararLibres(f2);
  const sacar = (d, l) => { for (const id of l) {
    if (!(d.libres[id] > 0) || !(d.coleccion[id] > 0)) throw new Error("ya_no_tienen_una_de_las_cartas");
    if (--d.libres[id] === 0) delete d.libres[id];
    if (--d.coleccion[id] === 0) delete d.coleccion[id];
  } };
  const meter = (d, l) => { for (const id of l) {
    d.libres[id] = (d.libres[id] || 0) + 1;
    d.coleccion[id] = (d.coleccion[id] || 0) + 1;
  } };
  sacar(f1.datos, da1); sacar(f2.datos, da2);
  meter(f1.datos, da2); meter(f2.datos, da1);
  const fecha = new Date().toISOString();
  const out = {};
  for (const [f, otro, dio, recibio] of [[f1, u2, da1, da2], [f2, u1, da2, da1]]) {
    f.datos.cambios = [...(f.datos.cambios || []), { con: otro, dio, recibio, fecha }].slice(-20);
    out[f.usuario] = { mazos: recortarMazos(f.datos) };
  }
  await actualizarDos(f1, f2);
  for (const f of [f1, f2]) Object.assign(out[f.usuario], { perfil: perfil(f), mazo: mazoParaJugar(f.datos) });
  return out;
}
async function sonAmigos(usuario, otro) {
  const yo = await cargar(usuario);
  return (yo.datos.amigos || []).includes(String(otro || "").toLowerCase());
}

// =====================================================================
// CÓDIGOS DE REGALO (Contador Ashpai)
// Solo el admin (AHSPAI_ADMIN, por defecto "ryangames") los crea.
// Premio: { monedas, sobre: "todas"|"AHAHO"|"ENCUENTRO", sobres: n, carta: id, copias: n }
// usos_max: 1 = lo canjea una sola cuenta; más = lo pueden canjear varias (cada cuenta una vez)
// =====================================================================
const ADMIN = () => String(process.env.AHSPAI_ADMIN || "ryangames").toLowerCase();
const esAdmin = (usuario) => String(usuario || "").toLowerCase() === ADMIN();
const LETRAS_CODIGO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O ni 1/I para que no se confundan
const limpiarCodigo = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function nuevoCodigo() {
  let c = "";
  const b = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) c += LETRAS_CODIGO[b[i] % LETRAS_CODIGO.length];
  return c;
}
const SIN_LIMITE = 1000000000;
const MAZOS_CODIGO = {
  AHAHO: { nombre: "Mazo AHAHO" },
  ENCUENTRO: { nombre: "Mazo Encuentro" },
  "GRAN LITORAL": { nombre: "Mazo Gran Litoral", copias: 2 },
  "VIEJA PATAGONIA": { nombre: "Mazo Vieja Patagonia", copias: 2 },
};
function codigosBase() {
  return [["AHA01", "AHAHO"], ["ENC02", "ENCUENTRO"], ["GL003", "GRAN LITORAL"], ["VP004", "VIEJA PATAGONIA"]]
    .map(([codigo, mazo]) => ({ codigo, premio: { mazo }, usos_max: SIN_LIMITE, usos: 0, canjes: [], nota: MAZOS_CODIGO[mazo].nombre, por: "ashpai", activo: true, vence: null, creado: new Date().toISOString() }));
}
function cartasDeMazo(exp) {
  const m = MAZOS_CODIGO[exp];
  if (!m.copias) return coleccionRegalo(exp);
  const col = {};
  for (const [id, c] of Object.entries(CARTAS)) if (c.expansion === exp) col[id] = m.copias;
  return col;
}
const CODIGOS_FIJOS = new Set(codigosBase().map((f) => f.codigo));
const puedeCodigos = (usuario) => esAdmin(usuario) || etiquetaDe(String(usuario || "")) === "CREADOR";
async function guardarCodigo(usuario, c) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  c = c || {};
  const codigo = limpiarCodigo(c.codigo);
  if (codigo.length < 4 || codigo.length > 16) throw new Error("el_codigo_debe_tener_de_4_a_16_letras_o_numeros");
  if (CODIGOS_FIJOS.has(codigo)) throw new Error("codigo_protegido");
  const premio = revisarPremio(c.premio), nota = String(c.nota || "").trim().slice(0, 60);
  const usosMax = Number(c.usos_max) > 0 ? Math.min(Math.floor(Number(c.usos_max)), SIN_LIMITE) : SIN_LIMITE;
  let vence = null;
  if (c.vence) { const d = new Date(c.vence); if (isNaN(d)) throw new Error("fecha_invalida"); vence = d.toISOString(); }
  if (memCodigos) {
    const f = memCodigos.get(codigo);
    if (f && !c.editar) throw new Error("ese_codigo_ya_existe");
    if (!f && c.editar) throw new Error("codigo_no_existe");
    memCodigos.set(codigo, f ? { ...f, premio, usos_max: usosMax, nota, vence } : { codigo, premio, usos_max: usosMax, usos: 0, canjes: [], nota, por: usuario, activo: true, vence, creado: new Date().toISOString() });
  } else if (c.editar) {
    const r = await pool.query("UPDATE ahspai_codigos SET premio = $2, usos_max = $3, nota = $4, vence = $5 WHERE codigo = $1", [codigo, JSON.stringify(premio), usosMax, nota, vence]);
    if (r.rowCount !== 1) throw new Error("codigo_no_existe");
  } else {
    const r = await pool.query("INSERT INTO ahspai_codigos (codigo, premio, usos_max, nota, por, vence) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (codigo) DO NOTHING", [codigo, JSON.stringify(premio), usosMax, nota, usuario, vence]);
    if (r.rowCount !== 1) throw new Error("ese_codigo_ya_existe");
  }
  return { codigo };
}
async function listaCodigos(usuario) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  const limpio = ({ codigo, premio, usos_max, usos, nota, por, activo, vence, creado }) => ({ codigo, fijo: CODIGOS_FIJOS.has(codigo), premio, usos_max, usos, nota, por, activo: activo !== false, vence: vence || null, creado });
  if (memCodigos) return { codigos: [...memCodigos.values()].reverse().map(limpio), sin_limite: SIN_LIMITE };
  const r = await pool.query("SELECT codigo, premio, usos_max, usos, nota, por, activo, vence, creado FROM ahspai_codigos ORDER BY creado DESC LIMIT 200");
  return { codigos: r.rows.map(limpio), sin_limite: SIN_LIMITE };
}
async function prenderCodigo(usuario, codigo, activo) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  codigo = limpiarCodigo(codigo);
  if (CODIGOS_FIJOS.has(codigo)) throw new Error("codigo_protegido");
  if (memCodigos) { const f = memCodigos.get(codigo); if (!f) throw new Error("codigo_no_existe"); f.activo = !!activo; }
  else { const r = await pool.query("UPDATE ahspai_codigos SET activo = $2 WHERE codigo = $1", [codigo, !!activo]); if (r.rowCount !== 1) throw new Error("codigo_no_existe"); }
  return { codigo, activo: !!activo };
}
function rankingsBase() {
  const lista = (t) => t.split(",").map((x) => { const [n, p] = x.split(":"); return { n, p: p === "" ? null : Number(p), u: "" }; });
  return [
    { ...periodo("2027-01-01T12:00:00Z")[0], filas: [] },
    { ...periodo("2027-01-01T12:00:00Z")[1], filas: [] },
    { id: "2026", titulo: "TODO 2026", creado: "2026-12-26T18:00:00.000Z", filas: lista("Hippo:62,Exquil:31,Ramiro:29,King David:27,Scarlett:26,Kike:24,Leo:22,Yuji:21,Hassan:,Lila:17,Uriel:10,Pixzero:8,Flor:6,Vick:5,Lautaro:4,Tibau:3,Julieta:2,Emanuel:1") },
    { id: "2026-jul-sep", titulo: "JUL - SEP", creado: "2026-09-30T18:00:00.000Z", filas: lista("Hippo:19,Exquil:16,Kike:7,Lila:5,Ramiro:5,King David:5,Uriel:4,Scarlett:3,Yuji:3,Lautaro:2,Pixzero:2") },
  ].map((f) => ({ ...f, ver: 0, borrado: false }));
}
async function leerRankings() {
  await iniciar();
  if (memRank) return [...memRank.values()].filter((f) => !f.borrado).sort((a, b) => (a.creado < b.creado ? 1 : -1)).map(copia);
  return (await pool.query("SELECT id, titulo, filas, ver FROM ahspai_rankings WHERE NOT borrado ORDER BY creado DESC LIMIT 60")).rows;
}
async function verRanking(usuario) {
  const r = await leerRankings();
  return { puntos: await leerPuntos(), rankings: r.map((x) => ({ id: x.id, t: x.titulo, f: x.filas.map((f) => ({ n: f.n, p: f.p === null ? -1 : f.p, yo: !!usuario && f.u === usuario })) })) };
}
async function rankingsCreador(usuario) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  return { puntos: await leerPuntos(), torneos: await leerTorneos(), rankings: (await leerRankings()).map(({ id, titulo, filas, ver }) => ({ id, titulo, filas, ver })) };
}
async function guardarRanking(usuario, r) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  r = r || {};
  const titulo = String(r.titulo || "").trim().slice(0, 20);
  if (!titulo) throw new Error("ponle_un_nombre_al_ranking");
  if (!Array.isArray(r.filas) || r.filas.length > 200) throw new Error("maximo_200_jugadores");
  const filas = [], nombres = new Set(), cuentas = new Set();
  for (const f of r.filas) {
    const n = String(f?.n || "").trim().slice(0, 20), u = String(f?.u || "").trim().toLowerCase();
    if (!n) continue;
    if (nombres.has(n.toLowerCase())) throw new Error(n + "_esta_repetido");
    nombres.add(n.toLowerCase());
    if (u) {
      if (cuentas.has(u)) throw new Error("la_cuenta_" + u + "_esta_repetida");
      if (!(await leer(u))) throw new Error("no_existe_la_cuenta_" + u);
      cuentas.add(u);
    }
    const p = f.p === null || f.p === undefined || f.p === "" ? null : Math.floor(Number(f.p));
    if (p !== null && !(p >= 0 && p <= 99999)) throw new Error("puntos_invalidos_en_" + n);
    filas.push({ n, p, u });
  }
  const orden = ordenarFilas(filas);
  if (!r.id) {
    const id = "r" + crypto.randomBytes(6).toString("hex");
    if (memRank) memRank.set(id, { id, titulo, filas: orden, ver: 0, borrado: false, creado: new Date().toISOString() });
    else await pool.query("INSERT INTO ahspai_rankings (id, titulo, filas) VALUES ($1,$2,$3)", [id, titulo, JSON.stringify(orden)]);
    return { id };
  }
  const id = String(r.id), ver = Number(r.ver) || 0;
  if (memRank) {
    const f = memRank.get(id);
    if (!f || f.borrado || f.ver !== ver) throw new Error("ranking_cambiado");
    Object.assign(f, { titulo, filas: orden, ver: ver + 1 });
  } else {
    const q = await pool.query("UPDATE ahspai_rankings SET titulo = $3, filas = $4, ver = ver + 1 WHERE id = $1 AND ver = $2 AND NOT borrado", [id, ver, titulo, JSON.stringify(orden)]);
    if (q.rowCount !== 1) throw new Error("ranking_cambiado");
  }
  return { id };
}
function ordenarFilas(filas) {
  let antes = Infinity;
  return filas.map((f) => { antes = f.p === null ? antes : f.p; return { f, k: antes }; }).sort((a, b) => (a.k === b.k ? 0 : b.k - a.k)).map((x) => x.f);
}
const PUNTOS = { p1: 4, p2: 3, p3: 2, ganar: 1, participar: 1 };
async function leerPuntos() {
  await iniciar();
  const d = memAjustes ? memAjustes.get("puntos") : (await pool.query("SELECT datos FROM ahspai_ajustes WHERE id = 'puntos'")).rows[0]?.datos;
  return { ...PUNTOS, ...(d || {}) };
}
async function guardarPuntos(usuario, p) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  const d = {};
  for (const k of Object.keys(PUNTOS)) { const v = Number(p?.[k]); if (!Number.isInteger(v) || v < 0 || v > 1000) throw new Error("puntos_invalidos"); d[k] = v; }
  if (memAjustes) memAjustes.set("puntos", d);
  else await pool.query("INSERT INTO ahspai_ajustes (id, datos) VALUES ('puntos', $1) ON CONFLICT (id) DO UPDATE SET datos = $1", [JSON.stringify(d)]);
  return d;
}
const INICIO_PUNTOS = Date.parse("2027-01-01T06:00:00Z");
function periodo(fecha) {
  const d = new Date(Math.max(new Date(fecha).getTime(), INICIO_PUNTOS) - 6 * 3600000), y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3);
  return [
    { id: String(y), titulo: "TODO " + y, creado: y + "-12-31T23:00:00.000Z" },
    { id: y + "-t" + (q + 1), titulo: ["ENE - MAR", "ABR - JUN", "JUL - SEP", "OCT - DIC"][q] + " " + y, creado: y + "-" + String(q * 3 + 1).padStart(2, "0") + "-01T06:00:00.000Z" },
  ];
}
const puntosDe = (j, p) => (j.puesto === 1 ? p.p1 : j.puesto === 2 ? p.p2 : j.puesto === 3 ? p.p3 : 0) + j.g * p.ganar + p.participar;
async function leerTorneos() {
  await iniciar();
  const f = ({ id, nombre, formato, por, jugadores, estado, creado }) => ({ id, nombre, formato, por, jugadores, estado, creado });
  if (memTorneos) return [...memTorneos.values()].reverse().map(copia).map(f).slice(0, 40);
  return (await pool.query("SELECT id, nombre, formato, por, jugadores, estado, creado FROM ahspai_torneos ORDER BY (estado = 'espera') DESC, creado DESC LIMIT 40")).rows.map(f);
}
async function enviarTorneo(usuario, t) {
  await iniciar();
  t = t || {};
  const clave = String(t.clave || "").replace(/[^a-z0-9]/gi, "").slice(0, 24);
  if (clave.length < 6) throw new Error("torneo_invalido");
  const lista = Array.isArray(t.jugadores) ? t.jugadores : [], n = lista.length;
  if (n < 4) throw new Error("torneo_muy_chico");
  if (n > 32) throw new Error("torneo_invalido");
  const jugadores = [], nombres = new Set(), cuentas = new Set();
  let ganadas = 0;
  for (const j of lista) {
    const nombre = String(j?.n || "").trim().slice(0, 20), u = String(j?.u || "").trim().toLowerCase(), g = Number(j?.g), puesto = Number(j?.puesto);
    if (!nombre || nombres.has(nombre.toLowerCase()) || (u && cuentas.has(u))) throw new Error("torneo_invalido");
    if (!Number.isInteger(g) || g < 0 || g > n - 1 || ![0, 1, 2, 3].includes(puesto)) throw new Error("torneo_invalido");
    if (u && !(await leer(u))) throw new Error("no_existe_la_cuenta_" + u);
    nombres.add(nombre.toLowerCase());
    if (u) cuentas.add(u);
    ganadas += g;
    jugadores.push({ n: nombre, u, g, puesto });
  }
  if (ganadas > (n * (n - 1)) / 2 || !jugadores.some((j) => j.puesto === 1)) throw new Error("torneo_invalido");
  const id = usuario + "." + clave, nombre = String(t.nombre || "Torneo").trim().slice(0, 30) || "Torneo", formato = t.formato === "liga" ? "liga" : "elim";
  if (memTorneos) {
    const f = memTorneos.get(id);
    if (f && f.estado !== "espera") throw new Error("torneo_ya_revisado");
    if (!f && [...memTorneos.values()].filter((x) => x.por === usuario && x.estado === "espera").length >= 10) throw new Error("tienes_muchos_torneos_en_espera");
    memTorneos.set(id, { id, nombre, formato, por: usuario, jugadores, estado: "espera", sumado: [], creado: f ? f.creado : new Date().toISOString() });
    return { id };
  }
  const q = await pool.query("SELECT count(*)::int AS c FROM ahspai_torneos WHERE por = $1 AND estado = 'espera' AND id <> $2", [usuario, id]);
  if (q.rows[0].c >= 10) throw new Error("tienes_muchos_torneos_en_espera");
  const r = await pool.query("INSERT INTO ahspai_torneos (id, nombre, formato, por, jugadores) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET nombre = $2, formato = $3, jugadores = $5 WHERE ahspai_torneos.estado = 'espera'", [id, nombre, formato, usuario, JSON.stringify(jugadores)]);
  if (r.rowCount !== 1) throw new Error("torneo_ya_revisado");
  return { id };
}
const igualNombre = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
function buscarFila(filas, j) {
  const porCuenta = j.u ? filas.find((f) => f.u === j.u) : null;
  return porCuenta || filas.find((f) => igualNombre(f.n) === igualNombre(j.n) && (!j.u || !f.u));
}
function sumarFila(filas, j, puntos) {
  let f = buscarFila(filas, j), nuevo = false;
  if (!f) {
    let n = j.n;
    for (let i = 2; filas.some((x) => igualNombre(x.n) === igualNombre(n)); i++) n = j.n.slice(0, 17) + " " + i;
    f = { n, p: 0, u: j.u };
    filas.push(f);
    nuevo = true;
  }
  f.p = (f.p || 0) + puntos;
  if (j.u && !f.u) f.u = j.u;
  return { n: f.n, u: f.u, p: puntos, nuevo };
}
let filaRank = Promise.resolve();
function enFila(fn) { const r = filaRank.then(fn, fn); filaRank = r.catch(() => {}); return r; }
function revisarTorneo(usuario, id, accion) {
  if (!puedeCodigos(usuario)) return Promise.reject(new Error("solo_el_creador"));
  if (!["aprobar", "rechazar", "deshacer"].includes(accion)) return Promise.reject(new Error("accion_invalida"));
  return enFila(async () => {
    const puntos = await leerPuntos();
    const c = memTorneos ? null : await pool.connect();
    try {
      if (c) await c.query("BEGIN");
      const t = c ? (await c.query("SELECT * FROM ahspai_torneos WHERE id = $1 FOR UPDATE", [id])).rows[0] : copia(memTorneos.get(id));
      if (!t) throw new Error("no_existe_ese_torneo");
      if (accion === "deshacer" ? t.estado === "espera" : t.estado !== "espera") throw new Error("torneo_ya_revisado");
      const tocar = async (base, fn) => {
        let r = c ? (await c.query("SELECT * FROM ahspai_rankings WHERE id = $1 FOR UPDATE", [base.id])).rows[0] : copia(memRank.get(base.id));
        if (!r || r.borrado) {
          if (accion === "deshacer") return;
          if (c) await c.query("INSERT INTO ahspai_rankings (id, titulo, creado) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET borrado = false, filas = '[]', titulo = $2", [base.id, base.titulo, base.creado]);
          r = { ver: 0, ...(r || {}), ...base, filas: [], borrado: false };
        }
        fn(r.filas);
        const filas = ordenarFilas(r.filas);
        if (c) await c.query("UPDATE ahspai_rankings SET filas = $2, ver = ver + 1 WHERE id = $1", [base.id, JSON.stringify(filas)]);
        else memRank.set(base.id, { ...r, filas, ver: r.ver + 1 });
      };
      let sumado = [];
      if (accion === "aprobar") {
        for (const base of periodo(t.creado)) await tocar(base, (filas) => { for (const j of t.jugadores) { const p = puntosDe(j, puntos); if (p > 0) sumado.push({ r: base.id, ...sumarFila(filas, j, p) }); } });
      } else if (accion === "deshacer") {
        for (const r of new Set((t.sumado || []).map((s) => s.r))) await tocar({ id: r }, (filas) => {
          for (const s of t.sumado.filter((x) => x.r === r)) {
            const f = buscarFila(filas, s);
            if (!f) continue;
            f.p = Math.max(0, (f.p || 0) - s.p);
            if (f.p === 0) filas.splice(filas.indexOf(f), 1);
          }
        });
      }
      const estado = accion === "aprobar" ? "aprobado" : accion === "rechazar" ? "rechazado" : "espera";
      if (c) { await c.query("UPDATE ahspai_torneos SET estado = $2, sumado = $3 WHERE id = $1", [id, estado, JSON.stringify(sumado)]); await c.query("COMMIT"); }
      else memTorneos.set(id, { ...t, estado, sumado });
      return { id, estado };
    } catch (e) {
      if (c) await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { if (c) c.release(); }
  });
}
async function borrarRanking(usuario, id) {
  if (!puedeCodigos(usuario)) throw new Error("solo_el_creador");
  await iniciar();
  if (memRank) { const f = memRank.get(String(id)); if (f) f.borrado = true; }
  else await pool.query("UPDATE ahspai_rankings SET borrado = true WHERE id = $1", [String(id)]);
  return { id };
}
function revisarPremio(p) {
  p = p || {};
  const out = {};
  const monedas = Math.floor(Number(p.monedas) || 0);
  if (monedas > 0) out.monedas = Math.min(monedas, 100000);
  if (p.sobre !== undefined && p.sobre !== "") {
    if (!(p.sobre in SOBRES)) throw new Error("sobre_invalido");
    out.sobre = p.sobre;
    out.sobres = Math.min(Math.max(1, Math.floor(Number(p.sobres) || 1)), 20);
  }
  if (p.carta) {
    if (!CARTAS[p.carta]) throw new Error("carta_no_existe");
    out.carta = p.carta;
    out.copias = Math.min(Math.max(1, Math.floor(Number(p.copias) || 1)), 10);
  }
  if (p.mazo) {
    if (!Object.hasOwn(MAZOS_CODIGO, p.mazo)) throw new Error("mazo_no_existe");
    out.mazo = p.mazo;
  }
  if (Array.isArray(p.cartas) && p.cartas.length) {
    if (p.cartas.length > 30) throw new Error("maximo_30_cartas_distintas");
    const vistas = {};
    for (const x of p.cartas) {
      const id = String((x && x.id) || "");
      if (!Object.hasOwn(CARTAS, id)) throw new Error("carta_no_existe");
      vistas[id] = Math.min(10, (vistas[id] || 0) + Math.max(1, Math.floor(Number(x.n) || 1)));
    }
    out.cartas = Object.entries(vistas).map(([id, n]) => ({ id, n }));
  }
  if (!Object.keys(out).length) throw new Error("elige_un_premio");
  return out;
}
async function crearCodigos(usuario, premio, cantidad, usosMax, nota) {
  if (!esAdmin(usuario)) throw new Error("solo_el_admin");
  await iniciar();
  const pr = revisarPremio(premio);
  cantidad = Math.min(Math.max(1, Math.floor(Number(cantidad) || 1)), 200);
  usosMax = Math.min(Math.max(1, Math.floor(Number(usosMax) || 1)), 10000);
  nota = String(nota || "").slice(0, 60);
  const codigos = [];
  while (codigos.length < cantidad) {
    const c = nuevoCodigo();
    const fila = { codigo: c, premio: pr, usos_max: usosMax, usos: 0, canjes: [], nota, por: ADMIN(), creado: new Date().toISOString() };
    if (memCodigos) { if (memCodigos.has(c)) continue; memCodigos.set(c, fila); codigos.push(c); continue; }
    const r = await pool.query("INSERT INTO ahspai_codigos (codigo, premio, usos_max, nota, por) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (codigo) DO NOTHING",
      [c, JSON.stringify(pr), usosMax, nota, fila.por]);
    if (r.rowCount === 1) codigos.push(c);
  }
  return { codigos, premio: pr, usos_max: usosMax, nota };
}
async function verCodigos(usuario) {
  if (!esAdmin(usuario)) throw new Error("solo_el_admin");
  await iniciar();
  if (memCodigos) return { codigos: [...memCodigos.values()].slice(-50).reverse().map(({ canjes, ...r }) => r) };
  const r = await pool.query("SELECT codigo, premio, usos_max, usos, nota, creado FROM ahspai_codigos ORDER BY creado DESC LIMIT 50");
  return { codigos: r.rows };
}
// Reserva un uso del código para esta cuenta (de una sola vez, sin que dos lo gasten a la vez)
async function tomarCodigo(codigo, usuario) {
  if (memCodigos) {
    const f = memCodigos.get(codigo);
    if (!f) throw new Error("codigo_no_existe");
    if (f.canjes.includes(usuario)) throw new Error("ya_canjeaste_este_codigo");
    if (f.activo === false) throw new Error("codigo_apagado");
    if (f.vence && new Date(f.vence) <= new Date()) throw new Error("codigo_vencido");
    if (f.usos >= f.usos_max) throw new Error("codigo_ya_usado");
    f.usos++; f.canjes.push(usuario);
    return copia(f.premio);
  }
  const r = await pool.query(
    `UPDATE ahspai_codigos SET usos = usos + 1, canjes = canjes || to_jsonb($2::text)
     WHERE codigo = $1 AND usos < usos_max AND activo AND (vence IS NULL OR vence > now()) AND NOT (canjes ? $2) RETURNING premio`, [codigo, usuario]);
  if (r.rowCount === 1) return r.rows[0].premio;
  const e = await pool.query("SELECT usos, usos_max, canjes, activo, vence FROM ahspai_codigos WHERE codigo = $1", [codigo]);
  if (!e.rows[0]) throw new Error("codigo_no_existe");
  if ((e.rows[0].canjes || []).includes(usuario)) throw new Error("ya_canjeaste_este_codigo");
  if (!e.rows[0].activo) throw new Error("codigo_apagado");
  if (e.rows[0].vence && new Date(e.rows[0].vence) <= new Date()) throw new Error("codigo_vencido");
  throw new Error("codigo_ya_usado");
}
async function devolverCodigo(codigo, usuario) {
  try {
    if (memCodigos) { const f = memCodigos.get(codigo); if (f) { f.usos--; f.canjes = f.canjes.filter((u) => u !== usuario); } return; }
    await pool.query("UPDATE ahspai_codigos SET usos = usos - 1, canjes = canjes - $2 WHERE codigo = $1", [codigo, usuario]);
  } catch (e) { console.log("[Ahspai] No se pudo devolver el código", codigo, e.message); }
}
// Abre sobres o da cartas/monedas a una cuenta (se usa en canjes y premios)
function darPremio(d, pr) {
  const res = { monedas: 0, cartas: [], nuevas: [] };
  if (pr.monedas) { d.monedas += pr.monedas; res.monedas = pr.monedas; }
  const sumar = (id) => {
    if (!(d.coleccion[id] > 0) && !res.nuevas.includes(id)) res.nuevas.push(id);
    d.coleccion[id] = (d.coleccion[id] || 0) + 1;
    res.cartas.push(id);
  };
  if (pr.sobre !== undefined) {
    const pool = Object.keys(CARTAS).filter((id) => !SOBRES[pr.sobre] || CARTAS[id].expansion === SOBRES[pr.sobre]);
    for (let s = 0; s < (pr.sobres || 1); s++) for (let i = 0; i < SOBRE.cartas; i++) sumar(sacarCarta(pool));
    d.sobres = (d.sobres || 0) + (pr.sobres || 1);
  }
  if (pr.carta) for (let i = 0; i < (pr.copias || 1); i++) sumar(pr.carta);
  for (const x of pr.cartas || []) if (CARTAS[x.id]) for (let i = 0; i < x.n; i++) sumar(x.id);
  if (pr.mazo) {
    const col = cartasDeMazo(pr.mazo);
    for (const [id, n] of Object.entries(col)) for (let i = 0; i < n; i++) sumar(id);
    const armado = mazoInicial(col), hueco = d.mazos.findIndex((x) => !x);
    res.titulo = MAZOS_CODIGO[pr.mazo].nombre;
    res.mazo_guardado = false;
    if (armado.listo && hueco >= 0) { armado.nombre = res.titulo; d.mazos[hueco] = armado; res.mazo_guardado = true; if (!(d.activo >= 0)) d.activo = hueco; }
  }
  const cuantas = {};
  for (const id of res.cartas) cuantas[id] = (cuantas[id] || 0) + 1;
  res.lista = Object.entries(cuantas).map(([id, n]) => ({ id, n, nueva: res.nuevas.includes(id) }));
  res.total = res.cartas.length;
  return res;
}
async function canjearCodigo(usuario, codigo) {
  await iniciar();
  codigo = limpiarCodigo(codigo);
  if (codigo.length < 4 || codigo.length > 16) throw new Error("codigo_invalido");
  const cuenta = await cargar(usuario);
  if (cuenta.datos.elegir_mazo) throw new Error("primero_elige_tu_mazo_inicial_en_el_juego");
  const pr = await tomarCodigo(codigo, usuario);
  if (pr.mazo && !MAZOS_CODIGO[pr.mazo]) { await devolverCodigo(codigo, usuario); throw new Error("premio_no_disponible"); }
  try {
    return await reintentar(async () => {
      const f = await cargar(usuario);
      const res = darPremio(f.datos, pr);
      await actualizar(f);
      const nombres = res.lista.map((x) => ({ id: x.id, nombre: CARTAS[x.id].nombre + (x.n > 1 ? " x" + x.n : ""), rareza: RAREZAS[x.id] || "comun" }));
      return { premio: pr, ...res, nombres, perfil: perfil(f) };
    });
  } catch (e) {
    await devolverCodigo(codigo, usuario); // si no se pudo dar el premio, el código sigue sirviendo
    throw e;
  }
}

// =====================================================================
// TORNEOS (Contador Ashpai): premio al campeón
// Para que no se abuse: mínimo 4 jugadores, 2 con cuenta, y cada cuenta gana premio 1 vez por día.
// =====================================================================
const PREMIO_TORNEO = 100;
async function _torneoCampeon(organizador, campeon, jugadores, nombre) {
  campeon = String(campeon || "").toLowerCase();
  const lista = Array.isArray(jugadores) ? jugadores.map((j) => String(j || "")).slice(0, 64) : [];
  if (lista.length < 4) throw new Error("torneo_muy_chico");
  const conCuenta = [];
  for (const u of new Set(lista.map((x) => x.toLowerCase()))) if (await leer(u)) conCuenta.push(u);
  if (conCuenta.length < 2) throw new Error("faltan_jugadores_con_cuenta");
  if (!conCuenta.includes(campeon)) throw new Error("el_campeon_no_tiene_cuenta");
  const f = await cargar(campeon);
  const hoy = new Date().toISOString().slice(0, 10);
  const d = f.datos;
  d.torneos_ganados = (d.torneos_ganados || 0) + 1;
  let monedas = 0;
  if (d.ultimo_premio_torneo !== hoy) { d.monedas += PREMIO_TORNEO; monedas = PREMIO_TORNEO; d.ultimo_premio_torneo = hoy; }
  d.historial_torneos = [...(d.historial_torneos || []), { nombre: String(nombre || "Torneo").slice(0, 40), fecha: hoy, por: organizador, jugadores: lista.length }].slice(-20);
  await actualizar(f);
  return { campeon, monedas, torneos_ganados: d.torneos_ganados };
}
const torneoCampeon = (...a) => reintentar(() => _torneoCampeon(...a));


const entrar = (...a) => reintentar(() => _entrar(...a));
const conToken = (...a) => reintentar(() => _conToken(...a));
const salir = (...a) => reintentar(() => _salir(...a));
const elegirMazo = (...a) => reintentar(() => _elegirMazo(...a));
const premiar = (...a) => reintentar(() => _premiar(...a));
const guardarMazo = (...a) => reintentar(() => _guardarMazo(...a));
const borrarMazo = (...a) => reintentar(() => _borrarMazo(...a));
const activarMazo = (...a) => reintentar(() => _activarMazo(...a));
const comprarSobre = (...a) => reintentar(() => _comprarSobre(...a));
const intercambiar = (...a) => reintentar(() => _intercambiar(...a));
const cambiarFoto = (...a) => reintentar(() => _cambiarFoto(...a));
const solicitar = (...a) => reintentar(() => _solicitar(...a));
const responder = (...a) => reintentar(() => _responder(...a));
const quitarAmigo = (...a) => reintentar(() => _quitarAmigo(...a));

module.exports = {
  enviarTorneo, revisarTorneo, guardarPuntos, verRanking, rankingsCreador, guardarRanking, borrarRanking,
  crearCodigos, verCodigos, canjearCodigo, guardarCodigo, listaCodigos, prenderCodigo, puedeCodigos, torneoCampeon, esAdmin,
  verMazos, guardarMazo, borrarMazo, activarMazo, mazoInicial, revisarMazo, elegirMazo, coleccionRegalo,
  comprarSobre, cambiarFoto, perfilPublico, datosCambio, intercambiar,
  solicitar, responder, quitarAmigo, listaAmigos, sonAmigos, SOBRE, iniciar, crear, entrar, conToken, salir, verPerfil, verColeccion, premiar, coleccionInicial, PREMIO, _usarMemoria: () => { memoria = new Map(); memRank = new Map(rankingsBase().map((f) => [f.id, f])); memTorneos = new Map(); memAjustes = new Map(); memCodigos = new Map(codigosBase().map((f) => [f.codigo, f])); listo = Promise.resolve(); } };
