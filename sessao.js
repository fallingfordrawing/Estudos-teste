// sessao.js — sessões de estudo da Etapa 4.4: contexto do planejador, cronômetro, retomada e gravação atômica.
// A lógica é pura (sem DOM); só carregarBase/gravar* tocam o banco. Os mesmos módulos memoria.js e plano.js da 4.3.
import * as M from "./memoria.js";
import * as P from "./plano.js";
import * as DB from "./db.js";
import { hash, today } from "./srs.js";
import { listaFixa, apresentavel, ordemGarantida } from "./data.js";
export { apresentavel };

export const CHAVE = "sessao:atual";
export const EXPIRA_MS = 12 * 3600 * 1000;   // sessão aberta há mais de 12 h é encerrada sem prejuízo
export const JANELA = 28;                    // dias de respostas lidos: cobre 7 dias (limites e cotas), 28 dias (frequência e tempo)
export const JURIDICAS = ["ncgj", "penal", "pp", "adm", "pc", "dc"];
const CAP_AMOSTRA = 10000;                   // um intervalo sem eventos nunca soma mais de 10 s de uma vez
export const PADRAO_MIN = 15, PADRAO_META = 60;

/* ---------- utilidades ---------- */
const h32 = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
export const altId = t => hash(String(t || "").replace(/\s+/g, " ").trim());
export function rng(semente) {
  let a = h32(String(semente));
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function embaralharDet(arr, semente) {
  const r = rng(semente), a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export const inicioDoDiaMs = dia => dia * 86400000 + new Date(dia * 86400000 + 43200000).getTimezoneOffset() * 60000;
export const materiaDe = u => u.slice(0, u.indexOf(":"));

/**
 * Alternativas de uma atividade da geração 2 (resposta + 4 erradas).
 * embaralhar !== false: ordem sorteada pela semente (guardada na sessão, para a retomada).
 * embaralhar === false: ordem fixa do arquivo; a resposta entra numa posição estável (hash do id) e
 * "Nenhuma das…"/"Todas as…" ficam por último. [DECISÃO PENDENTE: a especificação não define a posição da resposta.]
 */
export function alternativas(L, semente) {
  const certa = { id: altId(L.resposta), texto: L.resposta, correta: true };
  const outras = (L.opcoes || []).map(t => ({ id: altId(t), texto: t, correta: false }));
  if (!ordemGarantida(L)) return null; // cita letras/posições sem ordem fixa garantida: nunca apresentar
  const fixa = L.embaralhar === false ? listaFixa(L) : null;
  if (fixa) return fixa.map(t => t === L.resposta ? certa : outras.find(o => o.texto === t)); // ordem exatamente a do arquivo
  if (L.embaralhar !== false) return embaralharDet([certa].concat(outras), semente);
  const fim = outras.filter(o => /^(nenhuma|todas)\b/i.test(o.texto)), meio = outras.filter(o => !fim.includes(o));
  meio.splice(h32(String(L.id)) % (meio.length + 1), 0, certa);
  return meio.concat(fim);
}

/* ---------- cronômetro (relógio injetado: testável) ---------- */
export function amostrar(s, agora) {
  if (!s.rodando || s.ult == null) { s.ult = s.rodando ? agora : null; return 0; }
  const dt = Math.max(0, Math.min(agora - s.ult, CAP_AMOSTRA)); s.ult = agora;
  const a = s.atual;
  if (a && dt) { const b = s.blocos[a.bi]; if (b) b.gastoMs += dt; if (a.fase === "c") a.tc += dt; else a.tq += dt; s.totalMs += dt; }
  return dt;
}
export function pausar(s, agora) { amostrar(s, agora); s.rodando = false; s.ult = null; }
export function retomar(s, agora) { if (!s.rodando) { s.rodando = true; s.ult = agora; } }
export const restanteMs = (s, bi) => { const b = s.blocos[bi]; return b && b.orcMs != null ? Math.max(0, b.orcMs - b.gastoMs) : null; };
export const fmtTempo = ms => { const t = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

/* ---------- contexto do planejador (idêntico ao do simulador da 4.3) ---------- */
const REL = ["alta", "media", "baixa"];
export async function carregarBase(materia, o = {}) {
  const dia = o.dia ?? today(), desde = Date.now() - JANELA * 86400000;
  const [lacs, mem, resp, est] = await Promise.all([
    o.lacs ? Promise.resolve(o.lacs) : DB.getAll("lacunas", "materia", materia).then(L => L.filter(apresentavel)),
    DB.getAll("memoria", "materia", materia),
    o.resp ? Promise.resolve(o.resp.filter(r => r.t >= desde)) : DB.getAll("respostas", "t", IDBKeyRange.lowerBound(desde)), // o.resp: linhas já lidas (evita reler o log inteiro por matéria)
    DB.getAll("estudos", "materia", materia)]);
  return { materia, dia, lacs, mem: new Map(mem.map(r => [r.k, r])), resp: resp.filter(r => r.u && materiaDe(r.u) === materia), teoria: new Map(est.map(r => [r.k, r.teoria == null ? null : r.teoria])) };
}
const eRev = r => r.md === "rev" || r.md === "nova";

/** o: {minutos, limite, modulos:Set|null, modDe(l), incDe(mod), nMaterias, diasSemana, params} */
export function montarCtx(base, o) {
  const { materia, dia } = base, jur = JURIDICAS.includes(materia), porK = new Map(), tamU = new Map(), ULT = new Map();
  for (const r of base.resp) if (r.d != null && (ULT.get(r.u) ?? -1e9) < r.d) ULT.set(r.u, r.d);
  for (const l of base.lacs) {
    const mod = o.modDe ? o.modDe(l) : null;
    if (o.modulos && !o.modulos.has(mod)) continue;
    const k = M.chave(materia, l), tam = (l.enunciado || "").length + (l.resposta || "").length + (l.opcoes || []).join("").length;
    tamU.set(l.uid, tam);
    let n = porK.get(k);
    if (!n) {
      const inc = (o.incDe && o.incDe(mod)) || {};
      n = { k, rel: l.relevancia, inc: inc.nivel, incNat: inc.natureza, mod, ordem: l.ordem ?? 0, teoria: base.teoria.get(materia + ":" + mod) ?? null, est: base.mem.get(k) || null, ultDia: null, dias7: 0, tam: 0, versoes: [], atu: materia === "atu", _v: 0 };
      porK.set(k, n);
    }
    if (!n.rel && l.relevancia) n.rel = l.relevancia;
    n.versoes.push({ u: l.uid, ultDia: ULT.get(l.uid) ?? null, ordem: l.ordem ?? 0 });
    n.ordem = Math.min(n.ordem, l.ordem ?? 0); n.tam += tam; n._v++;
  }
  const nucleos = [...porK.values()];
  for (const n of nucleos) { n.tam = Math.round(n.tam / n._v); delete n._v; n.ultDia = n.est ? n.est.ultima : null; } // só respostas que alteram a memória contam (treino livre e repescagem não)
  const tams = nucleos.map(n => n.tam).sort((a, b) => a - b), tamRef = tams[tams.length >> 1] || 350;
  const d7 = new Map(), diasEstudo = new Set(), nov = { alta: 0, media: 0 }, uso = { rec: 0, man: 0, dif: 0 };
  for (const r of base.resp) {
    if (!eRev(r)) continue;
    diasEstudo.add(r.d);
    if (r.d > dia - 7) {
      if (!d7.has(r.k)) d7.set(r.k, new Set()); d7.get(r.k).add(r.d);
      const pp = r.pl === "gar" || r.pl === "adi" ? "man" : r.pl; if (uso[pp] != null) uso[pp] += ((r.ms || 0) + (r.msc || 0)) / 1000;
      if (r.md === "nova") { const n = porK.get(r.k); if (n) { const rel = REL.includes(n.rel) ? n.rel : "media"; if (nov[rel] != null) nov[rel]++; } }
    }
  }
  for (const [k, ds] of d7) { const n = porK.get(k); if (n) n.dias7 = ds.size; }
  const tempos = base.resp.filter(r => eRev(r) && r.ms != null).slice(-80).map(r => { const t = tamU.get(r.u); const fat = t ? Math.min(Math.max(t / tamRef, 0.75), 1.6) : 1; return ((r.ms || 0) + (r.msc || 0)) / 1000 / fat; }).sort((a, b) => a - b);
  const segResp = tempos.length < 10 ? (jur ? 45 : 30) : tempos[Math.floor(tempos.length * 0.75)], segMedio = tempos.length < 10 ? null : tempos[tempos.length >> 1];
  const dias = [...diasEstudo], jan = dias.length ? Math.min(JANELA, dia - Math.min(...dias) + 1) : 0;
  const f = jan ? dias.filter(d => d > dia - jan).length * 7 / jan : 0, nMat = Math.max(o.nMaterias || 1, 1);
  const sessoesSemana = dias.length >= 6 ? Math.max(f, 0.5) : Math.max(0.5, (o.diasSemana || 6) * Math.min(4, nMat) / nMat);
  return { dia, novasSemana: nov, minutos: o.minutos, segResp, segMedio, sessoesSemana, limite: o.limite ?? null, usoSemana: uso, params: Object.assign({}, o.params || {}, { tamRef }), nucleos };
}
export function planejar(base, o) { const ctx = montarCtx(base, o); return { ctx, plano: P.planejarSessao(ctx) }; }
const primeiraVersao = n => n.versoes.slice().sort((a, b) => (a.ultDia ?? -1e9) - (b.ultDia ?? -1e9) || a.ordem - b.ordem)[0].u;
/** Estudo sequencial: núcleos ainda não vistos do(s) módulo(s), em ordem pedagógica. */
export function listaSequencial(base, o) {
  return montarCtx(base, o).nucleos.filter(n => !n.est && !P.bloqueado(n, base.dia)).sort((a, b) => a.ordem - b.ordem || (a.k < b.k ? -1 : 1)).map(n => ({ u: primeiraVersao(n), k: n.k, pool: "man", tipo: "nova" }));
}
export const listaLivre = (lacs, semente) => embaralharDet(lacs.map(l => ({ u: l.uid, k: M.chave(materiaDe(l.uid), l), pool: "man", tipo: "livre" })), semente);

/** Todas as atividades do(s) módulo(s) na ordem pedagógica (módulo → assunto → ordem); entram como treino livre (sem memória nem agenda). */
export function listaOrdenada(lacs, Mt) {
  const mi = new Map((Mt.modulos || []).map((m, i) => [m.id, i])), ass = id => (Mt._ass && Mt._ass.get(id)) || {};
  const chave = l => { const x = ass(l.assunto); return [mi.get(x.modulo) ?? 1e6, x.ordem ?? 1e6, l.ordem ?? 0]; };
  return lacs.slice().sort((p, q) => { const a = chave(p), b = chave(q); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return p.id < q.id ? -1 : 1; })
    .map(l => ({ u: l.uid, k: M.chave(materiaDe(l.uid), l), pool: "man", tipo: "livre" }));
}
/** "Mais 15 minutos" (opcional): 15 min no total, divididos entre as matérias da sessão (no máximo 3; mínimo de 5 min cada). Não muda a meta. */
export const EXTRA_MIN = 15;
export function blocosExtra(blocos) {
  const bs = blocos.length > 3 ? blocos.slice(0, 3) : blocos, per = EXTRA_MIN / bs.length;
  return bs.map(b => ({ materia: b.materia, modulos: b.modulos || null, minutos: per }));
}

/* ---------- estado da sessão ---------- */
/** cfg: {modo: tempo|quantidade|sequencial|livre|repescagem, blocos:[{materia, minutos?, qtd?, modulos?:[ids], fila?:[itens]}]} */
export function novaSessao(cfg, agora, dia) {
  return {
    v: 1, id: "s" + agora.toString(36), iniciada: agora, atualizada: agora, dia, modo: cfg.modo, cfg,
    blocos: cfg.blocos.map(b => ({ materia: b.materia, modulos: b.modulos || null, orcMs: b.minutos ? Math.round(b.minutos * 60000) : null, qtd: b.qtd || null, gastoMs: 0, fila: b.fila ? b.fila.slice() : [], feitas: 0, desdePlano: 0, tempoDesdePlano: 0, replans: 0, segRef: null, planejado: !!b.fila, replanejar: false, fim: false })),
    rr: 0, pos: 0, atual: null, feitas: [], totalMs: 0, rodando: false, ult: null
  };
}
export const sessaoValida = (s, agora, dia) => !!s && s.v === 1 && agora - s.atualizada < EXPIRA_MS && s.dia === dia && Array.isArray(s.blocos);
export function proximoBloco(s) {
  const n = s.blocos.length;
  for (let i = 0; i < n; i++) { const bi = (s.rr + i) % n; if (!s.blocos[bi].fim) return bi; }
  return -1;
}
export const modoDoItem = (s, it) => s.modo === "livre" || s.modo === "repescagem" ? s.modo : it.tipo === "nova" ? "nova" : "rev";
/** Depois de cada resposta: replanejar a cada 5 respostas ou quando o ritmo real divergir mais de 25% do tempo típico. */
export function precisaReplanejar(b) {
  if (b.desdePlano >= 5) return true;
  if (b.desdePlano >= 2 && b.segRef) { const med = b.tempoDesdePlano / b.desdePlano / 1000; return Math.abs(med / b.segRef - 1) > 0.25; }
  return false;
}

/* ---------- respostas e memória ---------- */
export const notaDeResposta = r => M.notaDe(r);
const retDe = rel => P.PADRAO.ret[REL.includes(rel) ? rel : "media"];
/** Aplica a resposta declarada ao estado de memória de ANTES da resposta (sem contar duas vezes ao trocar dúvida/chute). */
export function memoriaApos(a, r, dia) {
  if (!a.aplicou) return null;
  return Object.assign({ k: a.k, materia: materiaDe(a.u) }, M.responder(a.estAntes || null, M.notaDe(r), dia, { ret: retDe(a.rel), variar: a.k }));
}
/** Confirmação: define o acerto e prepara a linha do log e o novo estado da memória. Idempotente: a 2ª chamada não faz nada. */
export function confirmar(s, correta, agora, dia) {
  const a = s.atual; if (!a || a.fase !== "q" || !a.sel) return false;
  a.fase = "c"; a.c = correta ? 1 : 0; a.r = correta ? "acerto" : "erro";
  a.aplicou = (a.md === "rev" || a.md === "nova") && !(a.estAntes && a.estAntes.ultima === dia);
  a.memRow = memoriaApos(a, a.r, dia);
  a.row = { u: a.u, k: a.k, t: agora, d: dia, r: a.r, c: a.c, ms: a.tq, msc: 0, a: a.sel, md: a.md, s: s.id, pos: a.pos, pl: a.pool, tp: a.tipo };
  if (a.memRow) a.row.nt = M.notaDe(a.r);
  return true;
}
/** Dúvida/chute só depois de um acerto; troca a nota sobre o estado de ANTES, na mesma linha do log. */
export function marcar(s, r) {
  const a = s.atual; if (!a || a.fase !== "c" || a.c !== 1 || !["acerto", "duvida", "chute"].includes(r)) return false;
  a.r = r; a.row.r = r; a.memRow = memoriaApos(a, r, a.row.d);
  if (a.memRow) a.row.nt = M.notaDe(r); else delete a.row.nt;
  return true;
}
/** Fecha a questão: tempo lendo a correção; registra no histórico curto da sessão. */
export function concluirQuestao(s) {
  const a = s.atual; if (!a || a.fase !== "c") return null;
  a.row.msc = a.tc; const b = s.blocos[a.bi];
  b.feitas++; b.desdePlano++; b.tempoDesdePlano += a.tq + a.tc;
  s.feitas.push({ u: a.u, k: a.k, r: a.r, c: a.c, pos: a.pos, bi: a.bi, md: a.md });
  if (b.qtd && b.feitas >= b.qtd) b.fim = true;
  if (s.modo === "tempo" && precisaReplanejar(b)) b.replanejar = true;
  s.atual = null; s.rr = (a.bi + 1) % s.blocos.length;
  return a; // quem chama grava a linha (com o tempo de leitura) e a sessão já sem questão atual, na mesma transação
}

/* ---------- gravação (uma transação por operação) ---------- */
let fila = Promise.resolve();
const enfileirar = fn => (fila = fila.catch(() => {}).then(fn));
const copia = o => JSON.parse(JSON.stringify(o));
export const aguardarGravacoes = () => fila.catch(() => {});
export function salvarSessao(s) {
  s.atualizada = Date.now(); const c = copia(s);
  return enfileirar(() => DB.run(["meta"], t => t.put("meta", { k: CHAVE, v: c })));
}
/** Grava a linha da resposta (inclusão ou atualização), a memória e a sessão na MESMA transação. */
export function gravarResposta(s, a = s.atual) {
  s.atualizada = Date.now();
  return enfileirar(() => DB.run(["respostas", "memoria", "meta"], t => {
    const rq = a.row.n == null ? t.add("respostas", a.row) : t.put("respostas", a.row);
    if (a.memRow) t.put("memoria", a.memRow);
    rq.onsuccess = () => { a.row.n = rq.result; t.put("meta", { k: CHAVE, v: copia(s) }); };
  }));
}
export const apagarSessao = () => enfileirar(() => DB.run(["meta"], t => t.del("meta", CHAVE)));
export const lerSessao = () => DB.getMeta(CHAVE, null);
/** Respostas sem memória (treino livre e repescagem não passam por aqui para a memória): um registro simples no log. */
export const registrarLivre = row => DB.run(["respostas", "meta"], t => t.add("respostas", row));

/* ---------- resumo do dia (só tempo e matérias: nada de erros ou percentuais) ---------- */
export async function resumoDoDia(dia = today()) {
  const rows = await DB.getAll("respostas", "t", IDBKeyRange.lowerBound(inicioDoDiaMs(dia)));
  const mats = new Set(); let ms = 0, n = 0;
  for (const r of rows) { if (r.d !== dia || !r.u) continue; mats.add(materiaDe(r.u)); ms += (r.ms || 0) + (r.msc || 0); n++; }
  return { minutos: Math.round(ms / 60000), materias: mats.size, questoes: n };
}

/** Início: resumo do dia e último dia de estudo por matéria (uma única leitura de 28 dias). */
export async function resumoInicio(dia = today()) {
  const rows = await DB.getAll("respostas", "t", IDBKeyRange.lowerBound(Date.now() - JANELA * 86400000));
  const ult = new Map(), mats = new Set(); let ms = 0, n = 0;
  for (const r of rows) {
    if (!r.u || r.d == null) continue; const m = materiaDe(r.u);
    if (r.md === "rev" || r.md === "nova") ult.set(m, Math.max(ult.get(m) ?? -1e9, r.d));
    if (r.d === dia) { mats.add(m); ms += (r.ms || 0) + (r.msc || 0); n++; }
  }
  return { minutos: Math.round(ms / 60000), materias: mats.size, questoes: n, ult };
}
