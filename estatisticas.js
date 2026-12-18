// estatisticas.js — Etapa 4.5: indicadores puros (sem DOM e sem banco). Usa só respostas, memoria e lacunas já existentes.
// Revisão inteligente = md "rev"/"nova". Treino livre e repescagem entram só em "livre" e nunca em aprendizagem, recuperação, cobertura ou memória.
import * as M from "./memoria.js";

export const REG = md => md === "rev" || md === "nova";
export const MIN_RESP = 10, MIN_ATIV = 5, MIN_DIAS = 2;
export const classe = r => r.r === "chute" ? "chute" : r.r === "duvida" ? "duvida" : r.r === "erro" || r.c === 0 ? "erro" : "normal";
export const janela = (hoje, n = 7) => ({ de: hoje - n + 1, ate: hoje });          // semana = últimos 7 dias (incluindo hoje)
const dentro = (r, j) => r.d >= j.de && r.d <= j.ate;

/** Resumo de um conjunto de respostas: constância (dias, tempo) separada de desempenho (classes). */
export function resumo(rows, j) {
  const R = j ? rows.filter(r => dentro(r, j)) : rows, reg = R.filter(r => REG(r.md)), liv = R.filter(r => !REG(r.md));
  const o = { resp: reg.length, normais: 0, duvidas: 0, chutes: 0, erros: 0, dias: new Set(reg.map(r => r.d)).size, ativ: new Set(reg.map(r => r.u)).size, nucleos: new Set(reg.map(r => r.k)).size, ms: 0, livre: liv.length };
  for (const r of reg) { o[{ normal: "normais", duvida: "duvidas", chute: "chutes", erro: "erros" }[classe(r)]]++; o.ms += (r.ms || 0) + (r.msc || 0); }
  return o;
}

/** Conhecimento recuperado: erro anterior (regular) seguido de acerto normal (sem dúvida/chute, regular) em OUTRO dia.
 *  Cada erro só pode ser "consumido" uma vez; cada núcleo conta no máximo uma vez por janela. Não significa dominado. */
export function recuperados(rows, j) {
  const por = new Map();
  for (const r of rows) if (REG(r.md)) { if (!por.has(r.k)) por.set(r.k, []); por.get(r.k).push(r); }
  const out = [];
  for (const [k, L] of por) {
    L.sort((a, b) => a.t - b.t);
    let erroDia = null, achou = null;
    for (const r of L) {
      const c = classe(r);
      if (c === "erro") erroDia = r.d;
      else if (c === "normal" && erroDia != null && r.d > erroDia) { if (dentro(r, j) && achou == null) achou = r.d; erroDia = null; }
    }
    if (achou != null) out.push({ k, dia: achou });
  }
  return out;
}

/** Indícios (nunca conclusões) por núcleo: inicial = 1ª resposta regular foi erro; esquecimento = erro depois de acerto normal em dia anterior;
 *  confusao = a mesma alternativa errada em ≥3 dias diferentes. */
export function indicios(rowsK) {
  const L = rowsK.filter(r => REG(r.md)).sort((a, b) => a.t - b.t), s = new Set();
  if (L.length && classe(L[0]) === "erro") s.add("inicial");
  let acertoDia = null; const alt = new Map();
  for (const r of L) {
    const c = classe(r);
    if (c === "normal") acertoDia = acertoDia == null ? r.d : Math.min(acertoDia, r.d);
    if (c === "erro") { if (acertoDia != null && r.d > acertoDia) s.add("esquecimento"); if (r.a) { if (!alt.has(r.a)) alt.set(r.a, new Set()); alt.get(r.a).add(r.d); } }
  }
  for (const d of alt.values()) if (d.size >= 3) s.add("confusao");
  return [...s];
}
export const ORIENTACAO = { inicial: "Retomar a apostila deste módulo antes de novas questões.", esquecimento: "Reforçar a informação que já tinha sido acertada.", confusao: "Comparar os conceitos semelhantes na apostila." };

const PESO = { erro: 1, chute: 0.6, duvida: 0.3, normal: 0 }, RELP = { alta: 1.2, media: 1, baixa: 0.8 };
/** Diagnóstico semanal: até 2 módulos com resp ≥ 10, ≥ 5 núcleos distintos (versões do mesmo núcleo contam uma vez). Em um único dia só aparece dificuldade inicial; recorrência exige dias diferentes.
 *  lac: Map u -> {mod, ass, ref, rel}. Sem dados suficientes: lista vazia (a tela informa de forma neutra). */
export function diagnostico(rows, lac, hoje, n = 2) {
  const j = janela(hoje), W = rows.filter(r => REG(r.md) && dentro(r, j)), por = new Map();
  for (const r of W) { const l = lac.get(r.u); if (!l) continue; const id = r.u.split(":")[0] + ":" + l.mod; if (!por.has(id)) por.set(id, []); por.get(id).push(r); }
  const res = [];
  for (const [id, L] of por) {
    const nuc = new Set(L.map(r => r.k)), dias = new Set(L.map(r => r.d));
    if (L.length < MIN_RESP || nuc.size < MIN_ATIV) continue;
    let soma = 0, rel = 0; const kd = new Map();
    for (const r of L) { soma += PESO[classe(r)]; rel += RELP[(lac.get(r.u) || {}).rel] || 1; if (classe(r) === "erro") { if (!kd.has(r.k)) kd.set(r.k, new Set()); kd.get(r.k).add(r.d); } }
    const recor = [...kd.values()].filter(d => d.size >= 2).length;
    const taxa = (soma + 1) / (L.length + 4), score = (taxa + 0.1 * recor / nuc.size) * (rel / L.length);
    const ind = new Set(), ass = new Map();
    for (const k of nuc) for (const x of indicios(L.filter(r => r.k === k))) ind.add(x);
    for (const r of L) if (classe(r) !== "normal") { const l = lac.get(r.u); const a = l.ass || "—"; if (!ass.has(a)) ass.set(a, { n: 0, refs: new Set() }); const e = ass.get(a); e.n++; if (l.ref) e.refs.add(l.ref); }
    res.push({ id, umDia: dias.size < MIN_DIAS, score, resp: L.length, nucleos: nuc.size, dias: dias.size, indicios: [...ind], assuntos: [...ass].sort((a, b) => b[1].n - a[1].n).slice(0, 3).map(([a, e]) => ({ ass: a, paginas: [...e.refs].slice(0, 3) })) });
  }
  return res.filter(x => x.score >= 0.2).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, n);
}

/** Situação por núcleo único: nunca | aprendendo | reforco | dominado (memoria). Memória estimada em faixas, sem percentuais. */
export function situacao(est, hoje) {
  if (!est) return "nunca";
  if (M.dominada(est)) return "dominado";
  return M.lapsosNaJanela(est, hoje, 30) > 0 ? "reforco" : "aprendendo";
}
export function faixa(est, hoje) {
  const r = M.rNoDia(est, hoje); if (r == null) return null;
  return r >= 0.9 ? "firme" : r >= 0.75 ? "estavel" : r >= 0.6 ? "consolidando" : "reforcar";
}
/** Cobertura por núcleos únicos: nucleos = [{k, materia}], mem = Map k -> estado. */
export function cobertura(nucleos, mem, hoje) {
  const seen = new Set(), por = {};
  for (const n of nucleos) { if (seen.has(n.k)) continue; seen.add(n.k); const e = mem.get(n.k), p = por[n.materia] || (por[n.materia] = { total: 0, nunca: 0, aprendendo: 0, reforco: 0, dominado: 0, faixas: { firme: 0, estavel: 0, consolidando: 0, reforcar: 0 } });
    p.total++; p[situacao(e, hoje)]++; if (e && e.prox != null && e.prox <= hoje) p.hoje++; const f = faixa(e, hoje); if (f) p.faixas[f]++; }
  return por;
}
/** Matérias sem revisão inteligente na janela (falta de oportunidade, nunca dificuldade). */
export const semRevisao = (rows, materias, j) => materias.filter(m => !rows.some(r => REG(r.md) && dentro(r, j) && r.u.startsWith(m + ":")));

/** Sinalizações: "pessoal" = dificuldade de quem estuda; "analise" = precisa ser examinada (não presume defeito da atividade). */
export const GRUPO = { confundi: "pessoal", certeza: "pessoal", duas: "analise", "nao-entendi": "analise", ambiguidade: "analise", erro: "analise", divergencia: "analise", redundancia: "analise", pista: "analise", explicacao: "analise", outro: "analise" };

/** Relatório compacto para o Claude (tj-relatorio v1): sem enunciados nem alternativas; só ids, contagens e indícios. */
export function relatorio(rows, lac, sinal, marcadas, hoje, dias = 28, agora = new Date().toISOString()) {
  const j = janela(hoje, dias), W = rows.filter(r => REG(r.md) && dentro(r, j)), por = new Map();
  for (const r of W) { const l = lac.get(r.u); if (!l) continue; const id = r.u.split(":")[0] + ":" + l.mod; if (!por.has(id)) por.set(id, []); por.get(id).push(r); }
  const modulos = [];
  for (const [id, L] of por) {
    const [materia, modulo] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)], s = resumo(L), ind = new Set(), dif = [];
    for (const k of new Set(L.map(r => r.k))) for (const x of indicios(L.filter(r => r.k === k))) ind.add(x);
    const pu = new Map(); for (const r of L) { if (!pu.has(r.u)) pu.set(r.u, []); pu.get(r.u).push(r); }
    for (const [u, X] of pu) {
      const er = X.filter(r => classe(r) === "erro"), dv = X.filter(r => classe(r) === "duvida").length, ch = X.filter(r => classe(r) === "chute").length, dd = new Set(er.map(r => r.d)).size;
      if (dd < 2 && dv + ch < 2) continue;
      const cont = {}; for (const r of er) if (r.a) cont[r.a] = (cont[r.a] || 0) + 1;
      const rep = Object.entries(cont).sort((a, b) => b[1] - a[1])[0];
      const o = { u, erros: er.length, dias: dd, duvidas: dv, chutes: ch }; if (rep && rep[1] >= 2) o.altRep = rep[0]; dif.push(o);
    }
    modulos.push({ materia, modulo, resp: s.resp, dias: s.dias, normais: s.normais, duvidas: s.duvidas, chutes: s.chutes, erros: s.erros, indicios: [...ind], dificuldades: dif.sort((a, b) => b.erros - a.erros).slice(0, 10) });
  }
  return { formato: "tj-relatorio", versaoFormato: 1, geradoEm: agora, periodo: { de: String(j.de), ate: String(j.ate) },
    modulos: modulos.sort((a, b) => (a.materia + a.modulo < b.materia + b.modulo ? -1 : 1)),
    sinalizacoes: sinal.map(x => ({ u: x.u, tipo: x.tipo, grupo: GRUPO[x.tipo] || "analise", nota: (x.nota || "").slice(0, 200), dia: x.dia })), marcadas: marcadas.slice(0, 200), reforcos: [] };
}
