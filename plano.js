// plano.js — planejador das sessões (Etapa 4.3). Decide o que entra em cada sessão de uma matéria.
// Funções puras: sem DOM, sem banco e sem relógio próprio. As mesmas funções rodam no app e no simulador.
// Todos os números de PADRAO são [EXPERIMENTAL] até a aprovação dos resultados da 4.3.
import * as M from "./memoria.js";

export const PADRAO = Object.freeze({
  ret: { alta: 0.9, media: 0.85, baixa: 0.8 },         // retenção-alvo por relevância (aprovada como inicial em 18/12/2026)
  pesoRel: { alta: 1, media: 0.7, baixa: 0.35 },
  pesoInc: { alta: 1.15, media: 1, baixa: 0.9 },       // inferência usa metade do efeito; sem dado = 1
  garantia: { alta: 21, media: 35, baixa: 60 },        // dias de atraso DEPOIS do vencimento (decisão A)
  fracGarantia: 0.3,                                   // teto de tempo para garantias na sessão
  cotas: { normal: [0.5, 0.3, 0.2], d30: [0.3, 0.4, 0.3], d7: [0.1, 0.4, 0.5] }, // recentes, manutenção, dificuldades
  diasRecente: 7, horizonteNec: 45, janelaAlfa: 30, alfaMin: 0.5, formaNecessidade: "mista",
  dLim: 8, janelaLapsos: 30,                           // pool de dificuldades
  limiteSemana: 3, baixaErros: 3, baixaIntervaloMin: 7, // limites de frequência (por núcleo)
  fracCapacidade: 0.8, semanasPrevisao: 4, pFalhaNova: 0.3, // porta de entrada das novas
  fracFolga: 1.0,                                      // sessão que acabaria cedo: novas extras até 100% da capacidade prevista
  pisoNovasRecentes: 0.35,                             // reserva flexível às novas da semana (sobra redistribuída)
  fracCobertura: 0.3,                                  // parte das novas reservada a núcleos antigos nunca vistos
  fimNovasAntes: 14, pNova: 0.3, adiantarDias: 2, tamRef: 0,
  fracNovasMedia: 0.2,                                 // parte das novas reservada à relevância média (aprovado: 20%), medida na semana
  novasFolgaReta: true,                                // reta final: sobra de tempo também para novas de relevância alta (aprovado)
  diasConsolidacao: 1                                  // na véspera: nenhuma nova, só consolidação
});
const REL = ["alta", "media", "baixa"];
const rank = r => Math.max(REL.indexOf(r || "media"), 0);
const relDe = n => REL.includes(n.rel) ? n.rel : "media";
export const retencaoDe = (n, P = PADRAO) => P.ret[relDe(n)];

// Período das cotas pela distância até a data-limite (véspera da prova)
export function periodo(dia, limite) {
  if (limite == null) return "normal";
  const d = limite - dia;
  return d < 7 ? "d7" : d < 30 ? "d30" : "normal";
}
const pesoInc = (n, P) => {
  const w = n.inc ? P.pesoInc[n.inc] ?? 1 : 1;
  return n.incNat === "inferencia" ? 1 + (w - 1) / 2 : w;
};
// Urgência: combina R de hoje com R num alvo (véspera, limitada ao horizonte). Atraso maior → R menor → urgência maior.
export function necessidade(n, dia, limite, P = PADRAO) {
  const est = n.est; if (!est) return 0;
  const rh = M.rNoDia(est, dia);
  const alvo = limite != null && limite > dia ? Math.min(limite, dia + P.horizonteNec) : dia + P.horizonteNec;
  const ra = M.rNoDia(est, alvo);
  if (P.formaNecessidade === "horizonte") return limite != null ? 1 - ra : 1 - rh;
  let a = 1;
  if (limite != null) { const d = limite - dia; if (d < P.janelaAlfa) a = P.alfaMin + (1 - P.alfaMin) * Math.max(d, 0) / P.janelaAlfa; }
  return a * (1 - rh) + (1 - a) * (1 - ra);
}
export const prioridade = (n, dia, limite, P = PADRAO) =>
  (n.est ? necessidade(n, dia, limite, P) : P.pNova) * P.pesoRel[relDe(n)] * pesoInc(n, P);

const recente = (n, dia, P) => n.teoria != null && dia - n.teoria >= 0 && dia - n.teoria <= P.diasRecente;
function dificil(n, dia, P) {
  const e = n.est; if (!e) return false;
  return M.lapsosNaJanela(e, dia, P.janelaLapsos) >= 2 || e.nota === 1 || e.D >= P.dLim;
}
// Limites de frequência por núcleo (valem para todas as versões juntas)
export function bloqueado(n, dia, P = PADRAO) {
  if (n.ultDia === dia) return "hoje";
  if ((n.dias7 || 0) >= P.limiteSemana) return "semana";
  if (relDe(n) === "baixa" && n.est && M.lapsosNaJanela(n.est, dia, 60) >= P.baixaErros && dia - n.ultDia < P.baixaIntervaloMin) return "baixa";
  return null;
}

// Respostas esperadas por semana de uma atividade nova (inclui a 1ª apresentação), por retenção
const cachePerfil = new Map();
export function perfilNova(ret, P = PADRAO, espera = 0) {
  const ch = ret + "|" + P.semanasPrevisao + "|" + P.pFalhaNova + "|" + espera;
  if (cachePerfil.has(ch)) return cachePerfil.get(ch);
  const sem = P.semanasPrevisao, out = new Array(sem).fill(0), H = sem * 7;
  const rec = (est, d, w, prof) => {
    if (d >= H || w < 1e-3 || prof > 10) return;
    out[Math.floor(d / 7)] += w;
    const pf = est ? 1 - M.rNoDia(est, d) : P.pFalhaNova;
    const ok = M.responder(est, 3, d, { ret }), er = M.responder(est, 1, d, { ret });
    rec(ok, ok.prox + espera, w * (1 - pf), prof + 1); rec(er, er.prox + espera, w * pf, prof + 1);
  };
  rec(null, 0, 1, 0);
  cachePerfil.set(ch, out);
  return out;
}
// Respostas esperadas por semana dos núcleos já vistos (caminho de acertos + custo médio dos erros)
// espera: dias médios entre o vencimento e a próxima sessão da matéria (matérias escolhidas poucas vezes por semana revisam com atraso)
export function previsaoCarga(nucleos, dia, P = PADRAO, semanas = P.semanasPrevisao, espera = 0) {
  const out = new Array(semanas).fill(0), H = semanas * 7;
  for (const n of nucleos) {
    let est = n.est; if (!est) continue;
    const ret = retencaoDe(n, P);
    let d = Math.max(est.prox + espera, dia), passos = 0;
    while (d < dia + H && passos++ < 8) {
      const w = Math.floor((d - dia) / 7);
      out[w] += 1;
      const pf = 1 - M.rNoDia(est, d);
      out[w] += pf * 0.4; if (w + 1 < semanas) out[w + 1] += pf * 0.3; // reaprendizagem depois de um erro
      est = M.responder(est, 3, d, { ret }); d = est.prox + espera;
    }
  }
  return out;
}
// Porta de entrada: quantas novas cabem por semana sem passar de fracCapacidade da capacidade real
export function portaNovas(ctx, ativos, P, frac = P.fracCapacidade) {
  const cap = ctx.minutos * 60 * Math.max(ctx.sessoesSemana, 0.25);
  let sem = P.semanasPrevisao;
  if (ctx.limite != null) sem = Math.max(1, Math.min(sem, Math.ceil((ctx.limite - ctx.dia + 1) / 7)));
  const espera = Math.round(Math.max(0, 7 / Math.max(ctx.sessoesSemana, 0.25) - 1) / 2);
  const carga = previsaoCarga(ativos, ctx.dia, P, sem, espera);
  const ret = ativos.length ? ativos.reduce((s, n) => s + retencaoDe(n, P), 0) / ativos.length : P.ret.media;
  const perf = perfilNova(Math.round(ret * 100) / 100, P, espera);
  // pico (1ª semana) e média (semanas acumuladas): Σ carga + N·Σ perfil ≤ fração da capacidade acumulada
  // na previsão semanal usa o tempo típico (mediana); o percentil conservador fica para montar a sessão
  const sr = ctx.segMedio || ctx.segResp;
  let novas = Infinity, sc = 0, sp = 0;
  for (let w = 0; w < sem; w++) { sc += carga[w]; sp += perf[w]; novas = Math.min(novas, (frac * cap * (w + 1) - sc * sr) / (sp * sr)); }
  const novasSemana = Math.max(0, Math.floor(novas));
  return { novasSemana, novasSessao: Math.round(novasSemana / Math.max(ctx.sessoesSemana, 1)), carga, cap };
}

// Reserva uma fração das novas para a relevância média, contada na semana (não só na sessão) e arredondada ao mais próximo:
// com 10%, a 1ª nova de média entra por volta da 5ª nova da semana e depois a cada ~10. Sem alta disponível, a média segue normalmente.
function intercalar(lista, frac, feitas = { alta: 0, media: 0 }) {
  const alta = lista.filter(x => relDe(x.n) === "alta"), media = lista.filter(x => relDe(x.n) === "media"), resto = lista.filter(x => relDe(x.n) === "baixa");
  const out = []; let a = 0, m = 0;
  const tot0 = (feitas.alta || 0) + (feitas.media || 0), m0 = feitas.media || 0;
  while (a < alta.length || m < media.length) {
    const vez = m0 + m + 1 <= Math.floor(frac * (tot0 + out.length + 1) + 0.5);
    if (m < media.length && (a >= alta.length || vez)) out.push(media[m++]); else out.push(alta[a++]);
  }
  return out.concat(resto);
}

/**
 * Monta uma sessão de uma matéria.
 * ctx = { dia, minutos, segResp (percentil 75), segMedio (mediana; opcional), sessoesSemana, novasSemana: {alta, media} (opcional), limite (véspera ou null), usoSemana: {rec, man, dif} (segundos nos últimos 6 dias),
 *         params, nucleos: [{k, rel, inc, incNat, mod, ordem, teoria, est, ultDia, dias7, tam, versoes: [{u, ultDia, ordem}], atu}] }
 * Devolve { itens: [{u, k, pool, tipo}], seg, porta, info }.
 */
export function planejarSessao(ctx) {
  const P = { ...PADRAO, ...(ctx.params || {}) };
  const { dia, limite } = ctx, B = ctx.minutos * 60, seg = ctx.segResp;
  const custo = n => seg * (P.tamRef && n.tam ? Math.min(Math.max(n.tam / P.tamRef, 0.75), 1.6) : 1);
  const per = periodo(dia, limite), q = P.cotas[per];
  const ativos = ctx.nucleos.filter(n => n.ativo !== false);
  const porta = portaNovas(ctx, ativos, P);
  const fimNovas = limite != null && dia > limite - P.fimNovasAntes;
  const consolidacao = limite != null && limite - dia < P.diasConsolidacao;
  const c = { rec: [], man: [], dif: [], gar: [], adi: [], novRec: [], novCob: [] };
  let bloq = 0, nunca = 0;
  for (const n of ativos) {
    if (!n.est) nunca++;
    if (bloqueado(n, dia, P)) { bloq++; continue; }
    const rel = relDe(n), pr = prioridade(n, dia, limite, P);
    if (!n.est) {
      if (consolidacao) continue;
      if (recente(n, dia, P)) { if (!fimNovas || rel !== "baixa" || n.atu) c.novRec.push({ n, pr }); }
      else if (!fimNovas) c.novCob.push({ n, pr });
      continue;
    }
    if (dia < n.est.prox) {
      // adiantar: revisões próximas; na reta final (30 dias), também o que chegaria à véspera abaixo da retenção-alvo
      const reta = limite != null && limite - dia < P.janelaAlfa && n.ultDia != null && dia - n.ultDia >= 3 && M.rNoDia(n.est, limite) < retencaoDe(n, P);
      if (n.est.prox - dia <= P.adiantarDias || reta) c.adi.push({ n, pr: reta ? necessidade(n, limite, limite, P) * P.pesoRel[rel] * pesoInc(n, P) : pr });
      continue;
    }
    if (dia - n.est.prox > P.garantia[rel]) { c.gar.push({ n, pr }); continue; }
    if (recente(n, dia, P)) c.rec.push({ n, pr });
    else if (dificil(n, dia, P) && !(per === "d7" && rel === "baixa")) c.dif.push({ n, pr });
    else c.man.push({ n, pr });
  }
  const porPr = (a, b) => b.pr - a.pr || rank(a.n.rel) - rank(b.n.rel) || M.rNoDia(a.n.est, dia) - M.rNoDia(b.n.est, dia)
    || (a.n.ultDia ?? -1e9) - (b.n.ultDia ?? -1e9) || (a.n.ordem ?? 0) - (b.n.ordem ?? 0) || (a.n.k < b.n.k ? -1 : 1);
  // novas (decisão C): relevância → teoria mais recente → ordem pedagógica
  const porNova = (a, b) => rank(a.n.rel) - rank(b.n.rel) || (b.n.teoria ?? -1e9) - (a.n.teoria ?? -1e9) || (a.n.ordem ?? 0) - (b.n.ordem ?? 0) || (a.n.k < b.n.k ? -1 : 1);
  for (const l of ["rec", "man", "dif", "gar", "adi"]) { c[l].sort(porPr); for (const x of c[l]) x.pool = l; }
  for (const x of c.novRec) x.pool = "rec"; for (const x of c.novCob) x.pool = "man";
  c.novRec.sort(porNova); c.novCob.sort(porNova);
  if (P.fracNovasMedia > 0) {
    const fs = ctx.novasSemana || { alta: 0, media: 0 }; // novas já apresentadas na matéria nos últimos 6 dias
    c.novRec = intercalar(c.novRec, P.fracNovasMedia, fs); c.novCob = intercalar(c.novCob, P.fracNovasMedia, fs);
  }
  // quantas novas: porta (repartida entre recentes e cobertura) + piso para as da semana
  let nCob = Math.min(c.novCob.length, Math.ceil(porta.novasSessao * P.fracCobertura));
  let nRec = Math.min(c.novRec.length, porta.novasSessao - nCob);
  nCob = Math.min(c.novCob.length, porta.novasSessao - nRec);
  const piso = Math.floor(P.pisoNovasRecentes * B / seg);
  nRec = Math.max(nRec, Math.min(piso, c.novRec.length));
  const escolhidos = [], usados = new Set(); let t = 0;
  const pega = (x, pool, tipo, teto) => {
    if (usados.has(x.n.k)) return false; const cs = custo(x.n);
    if (t + cs > teto + 1e-9) return false;
    usados.add(x.n.k); t += cs; escolhidos.push({ n: x.n, pool, tipo }); return true;
  };
  // (1) garantias de retorno, com teto
  for (const x of c.gar) pega(x, "gar", "rev", B * P.fracGarantia);
  // (2) cotas por tempo, medidas na semana (usoSemana) e não só nesta sessão
  const u = ctx.usoSemana || { rec: 0, man: 0, dif: 0 }, tot = B + u.rec + u.man + u.dif;
  const alvo = { rec: Math.max(0, q[0] * tot - u.rec), man: Math.max(0, q[1] * tot - u.man), dif: Math.max(0, q[2] * tot - u.dif) };
  const somaAlvo = alvo.rec + alvo.man + alvo.dif || 1;
  const filas = {
    rec: [...c.rec, ...c.novRec.slice(0, nRec).map(x => (x.nova = 1, x))].sort((a, b) => b.pr - a.pr),
    man: [...c.man, ...c.novCob.slice(0, nCob).map(x => (x.nova = 1, x))].sort((a, b) => b.pr - a.pr),
    dif: c.dif
  };
  // as novas da semana dentro do piso vêm antes das revisões menos urgentes do pool de recentes
  const tetoPiso = t + B * P.pisoNovasRecentes;
  for (const x of c.novRec.slice(0, Math.min(piso, c.novRec.length))) pega(x, "rec", "nova", tetoPiso);
  const livre = B - t;
  for (const pool of ["rec", "dif", "man"]) {
    const teto = Math.min(B, t + livre * alvo[pool] / somaAlvo);
    for (const x of filas[pool]) { if (t >= teto) break; pega(x, pool, x.nova ? "nova" : "rev", teto); }
  }
  // (3) sobra: o que restou de todos os pools por prioridade; depois, adiantar revisões próximas
  const resto = [...filas.rec, ...filas.man, ...filas.dif, ...c.gar].filter(x => !usados.has(x.n.k)).sort((a, b) => b.pr - a.pr);
  for (const x of resto) pega(x, x.pool, x.nova ? "nova" : "rev", B);
  // (4) folga: se a sessão acabaria cedo, mais novas, desde que a carga prevista não passe de fracFolga da capacidade
  const nNovas = () => escolhidos.filter(e => e.tipo === "nova").length;
  if (B - t > seg && !consolidacao && (!fimNovas || P.novasFolgaReta)) {
    const extra = Math.max(0, portaNovas(ctx, ativos, P, P.fracFolga).novasSemana - nNovas());
    let k = 0;
    const cand = fimNovas ? ativos.filter(n => !n.est && relDe(n) === "alta" && !usados.has(n.k) && !bloqueado(n, dia, P)).map(n => ({ n, pool: "man" }))
      : [...c.novRec, ...c.novCob].filter(x => !usados.has(x.n.k));
    for (const x of cand.sort(porNova)) { if (k >= extra) break; if (pega(x, x.pool, "nova", B)) k++; }
  }
  for (const x of c.adi) pega(x, "adi", "rev", B);
  // ordem na sessão: novas espalhadas entre as revisões; uma versão por núcleo (a mostrada há mais tempo)
  const rev = escolhidos.filter(e => e.tipo !== "nova"), nov = escolhidos.filter(e => e.tipo === "nova");
  const seq = []; const passo = nov.length ? (rev.length + nov.length) / nov.length : 1;
  let iN = 0, iR = 0;
  for (let i = 0; i < escolhidos.length; i++) {
    if (iN < nov.length && (iR >= rev.length || i >= Math.floor(iN * passo + passo / 2))) seq.push(nov[iN++]); else seq.push(rev[iR++]);
  }
  const itens = seq.map(e => {
    const v = (e.n.versoes || [{ u: e.n.k }]).slice().sort((a, b) => (a.ultDia ?? -1e9) - (b.ultDia ?? -1e9) || (a.ordem ?? 0) - (b.ordem ?? 0))[0];
    return { u: v.u, k: e.n.k, pool: e.pool, tipo: e.tipo };
  });
  const garFora = c.gar.filter(x => !usados.has(x.n.k)).length;
  return { itens, seg: t, porta, info: { periodo: per, bloqueados: bloq, nuncaVistos: nunca, garantiasForaDaSessao: garFora,
    vencidosForaDaSessao: [...c.rec, ...c.man, ...c.dif].filter(x => !usados.has(x.n.k)).length, fimNovas, consolidacao } };
}

/**
 * Estimativa de cobertura até a data-limite (para o Plano): quantos núcleos nunca vistos cabem, por relevância.
 * Devolve { cabem, nunca: {alta, media, baixa}, cobertura: fração estimada (0–1) dos de relevância alta+média }.
 */
export function estimarCobertura(ctx) {
  const P = { ...PADRAO, ...(ctx.params || {}) };
  const ativos = ctx.nucleos.filter(n => n.ativo !== false);
  const nunca = { alta: 0, media: 0, baixa: 0 }; for (const n of ativos) if (!n.est) nunca[relDe(n)]++;
  if (ctx.limite == null) return { cabem: null, nunca, cobertura: null };
  const semanas = Math.max(0, (ctx.limite - P.fimNovasAntes - ctx.dia) / 7);
  const porta = portaNovas(ctx, ativos, P);
  const cabem = Math.floor(porta.novasSemana * semanas);
  const rel = nunca.alta + nunca.media;
  return { cabem, nunca, cobertura: rel ? Math.min(1, cabem / rel) : 1 };
}
