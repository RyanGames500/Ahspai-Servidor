const MAX_CARTAS = 6;
const MAX_ENVIADAS = 5;
const MAX_TEXTO = 90;
const ESPERA_MAX = 30 * 60000;

module.exports = function crearCambios({ CUENTAS, CARTAS, enLinea, ocupado, enviar, alCambiarMazo }) {
  const solicitudes = new Map();
  const abiertos = new Map();
  const nombres = new Map();
  const ritmo = new Map();
  let sig = 1;

  const nombreDe = (u) => nombres.get(u) || u;
  const cambioDe = (u) => { for (const c of abiertos.values()) if (c.quienes.includes(u)) return c; return null; };
  const otroDe = (c, u) => c.quienes[c.quienes[0] === u ? 1 : 0];

  function lista(x) {
    if (!Array.isArray(x)) throw new Error("cartas_invalidas");
    const l = x.map(String);
    if (l.length > MAX_CARTAS) throw new Error("maximo_6_cartas");
    if (l.some((id) => !Object.hasOwn(CARTAS, id))) throw new Error("carta_no_existe");
    return l;
  }
  function contar(l) {
    const n = {};
    for (const id of l) n[id] = (n[id] || 0) + 1;
    return n;
  }
  function revisarLibres(l, libres) {
    for (const [id, n] of Object.entries(contar(l))) if (n > (libres[id] || 0)) throw new Error("esa_carta_no_se_puede_cambiar");
  }
  function verSolicitudes(u) {
    const recibidas = [], enviadas = [];
    for (const s of solicitudes.values()) {
      if (s.para === u) recibidas.push({ id: s.id, usuario: s.de, nombre: nombreDe(s.de), da: s.da, busca: s.busca });
      if (s.de === u) enviadas.push({ id: s.id, usuario: s.para, nombre: nombreDe(s.para), da: s.da, busca: s.busca });
    }
    return { recibidas, enviadas };
  }
  const avisarSolicitudes = (...us) => { for (const u of us) enviar(u, "ahspai_cambio_solicitudes", verSolicitudes(u)); };
  function verCambio(c, u) {
    const o = otroDe(c, u);
    return { id: c.id, usuario: o, nombre: nombreDe(o), mias: c.ofertas[u], suyas: c.ofertas[o], yo_acepto: !!c.acepto[u], el_acepto: !!c.acepto[o], ver: c.ver };
  }
  const avisarCambio = (c) => { for (const u of c.quienes) enviar(u, "ahspai_cambio_estado", verCambio(c, u)); };
  function miCambio(u) {
    const c = cambioDe(u);
    if (!c) throw new Error("el_cambio_ya_termino");
    if (c.ejecutando) throw new Error("el_trato_se_esta_haciendo");
    return c;
  }
  function quitar(c) {
    clearTimeout(c.timer);
    abiertos.delete(c.id);
  }
  function terminar(c, motivo, por) {
    quitar(c);
    for (const u of c.quienes) enviar(u, "ahspai_cambio_fin", { ok: false, motivo, por: por ? nombreDe(por) : "", yo: por === u });
  }

  async function inicio(u) {
    const r = await CUENTAS.datosCambio(u);
    nombres.set(u, r.nombre);
    const am = await CUENTAS.listaAmigos(u);
    return {
      libres: r.libres, en_mazo: r.en_mazo, coleccion: r.coleccion,
      amigos: am.amigos.map((a) => ({ usuario: a.usuario, nombre: a.nombre, en_linea: enLinea(a.usuario) })),
      ...verSolicitudes(u),
    };
  }

  async function pedir(u, d) {
    const para = String(d?.usuario || "").trim().toLowerCase();
    if (!para) throw new Error("falta_para_quien");
    if (para === u) throw new Error("no_puedes_cambiar_contigo");
    const da = lista(d?.da), busca = lista(d?.busca);
    if (!da.length) throw new Error("elige_que_das");
    if (!busca.length) throw new Error("elige_que_buscas");
    const el = await CUENTAS.datosCambio(para, true);
    if (!el) throw new Error("ese_usuario_no_existe");
    if (!enLinea(para)) throw new Error("ese_jugador_no_esta_en_linea");
    const yo = await CUENTAS.datosCambio(u);
    revisarLibres(da, yo.libres);
    const mias = [...solicitudes.values()].filter((s) => s.de === u);
    if (mias.some((s) => s.para === para)) throw new Error("ya_le_enviaste_una_solicitud");
    if (mias.length >= MAX_ENVIADAS) throw new Error("tienes_muchas_solicitudes");
    if (!enLinea(u) || !enLinea(para)) throw new Error("ese_jugador_no_esta_en_linea");
    nombres.set(u, yo.nombre);
    nombres.set(para, el.nombre);
    const s = { id: sig++, de: u, para, da, busca };
    solicitudes.set(s.id, s);
    avisarSolicitudes(u, para);
    return { enviada: true, nombre: el.nombre };
  }

  function quitarSolicitud(u, id) {
    const s = solicitudes.get(Number(id));
    if (!s || (s.de !== u && s.para !== u)) throw new Error("esa_solicitud_ya_no_esta");
    solicitudes.delete(s.id);
    avisarSolicitudes(s.de, s.para);
    return { quitada: true };
  }

  async function abrir(u, id) {
    const s = solicitudes.get(Number(id));
    if (!s || s.para !== u) throw new Error("esa_solicitud_ya_no_esta");
    const revisar = () => {
      if (!solicitudes.has(s.id)) throw new Error("esa_solicitud_ya_no_esta");
      if (!enLinea(s.de)) throw new Error("ese_jugador_no_esta_en_linea");
      if (ocupado(s.de)) throw new Error("ese_jugador_esta_en_una_partida");
      if (ocupado(u)) throw new Error("estas_en_una_partida");
      if (cambioDe(s.de)) throw new Error("ese_jugador_esta_en_otro_cambio");
      if (cambioDe(u)) throw new Error("ya_tienes_un_cambio_abierto");
    };
    revisar();
    const [a, b] = [await CUENTAS.datosCambio(s.de), await CUENTAS.datosCambio(u)];
    revisar();
    const caben = (l, libres) => {
      const n = {};
      return l.filter((x) => (n[x] = (n[x] || 0) + 1) <= (libres[x] || 0));
    };
    solicitudes.delete(s.id);
    const c = { id: sig++, quienes: [s.de, u], ofertas: { [s.de]: caben(s.da, a.libres), [u]: caben(s.busca, b.libres) }, acepto: {}, ver: 1, ejecutando: false };
    c.timer = setTimeout(() => terminar(c, "tiempo"), ESPERA_MAX);
    if (c.timer.unref) c.timer.unref();
    abiertos.set(c.id, c);
    avisarSolicitudes(s.de, u);
    avisarCambio(c);
    return { abierto: true };
  }

  async function poner(u, cartas) {
    const l = lista(cartas);
    const c = miCambio(u);
    const d = await CUENTAS.datosCambio(u);
    if (miCambio(u) !== c) throw new Error("el_cambio_ya_termino");
    revisarLibres(l, d.libres);
    c.ofertas[u] = l;
    c.acepto = {};
    c.ver++;
    avisarCambio(c);
    return { ver: c.ver };
  }

  function escribir(u, texto) {
    const c = miCambio(u);
    const t = String(texto || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_TEXTO);
    if (!t) throw new Error("mensaje_vacio");
    const ahora = Date.now(), r = (ritmo.get(u) || []).filter((x) => ahora - x < 10000);
    if (r.length >= 8) throw new Error("escribes_muy_rapido");
    ritmo.set(u, [...r, ahora]);
    for (const q of c.quienes) enviar(q, "ahspai_cambio_chat", { yo: q === u, nombre: nombreDe(u), t });
    return { enviado: true };
  }

  async function trato(u, acepto, ver) {
    const c = miCambio(u);
    if (!acepto) {
      c.acepto[u] = false;
      avisarCambio(c);
      return { hecho: false };
    }
    if (Number(ver) !== c.ver) throw new Error("la_oferta_cambio");
    const o = otroDe(c, u);
    if (!c.ofertas[u].length || !c.ofertas[o].length) throw new Error("los_dos_tienen_que_poner_cartas");
    c.acepto[u] = true;
    if (!c.acepto[o]) {
      avisarCambio(c);
      return { hecho: false };
    }
    if (ocupado(u) || ocupado(o)) { c.acepto = {}; avisarCambio(c); throw new Error("ese_jugador_esta_en_una_partida"); }
    c.ejecutando = true;
    let r;
    try {
      r = await CUENTAS.intercambiar(u, o, c.ofertas[u], c.ofertas[o]);
    } catch (e) {
      c.ejecutando = false;
      c.acepto = {};
      c.ver++;
      if (c.salio) terminar(c, "se_fue", c.salio);
      else avisarCambio(c);
      throw e;
    }
    quitar(c);
    for (const q of c.quienes) {
      const x = otroDe(c, q);
      alCambiarMazo(q, r[q].mazo);
      enviar(q, "ahspai_cambio_fin", { ok: true, nombre: nombreDe(x), diste: c.ofertas[q], recibes: c.ofertas[x], mazos: r[q].mazos, perfil: r[q].perfil });
    }
    return { hecho: true };
  }

  function rechazar(u) {
    const c = miCambio(u);
    terminar(c, "rechazado", u);
    return { cerrado: true };
  }

  function cerrarCambio(u, motivo) {
    const c = cambioDe(u);
    if (!c) return;
    if (c.ejecutando) c.salio = u;
    else terminar(c, motivo, u);
  }

  function salio(u) {
    const avisar = new Set();
    for (const s of [...solicitudes.values()]) if (s.de === u || s.para === u) { solicitudes.delete(s.id); avisar.add(s.de === u ? s.para : s.de); }
    avisarSolicitudes(...avisar);
    cerrarCambio(u, "se_fue");
    ritmo.delete(u);
    nombres.delete(u);
  }

  return { inicio, pedir, quitarSolicitud, abrir, poner, escribir, trato, rechazar, salio, cerrarCambio, _solicitudes: solicitudes, _abiertos: abiertos };
};
