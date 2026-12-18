// estatui.js — Etapa 4.5: telas de Estatísticas (cartões) e resumo da cobertura no Plano. Só leitura; nada é calculado no Início.
import * as DB from "./db.js";
import * as M from "./memoria.js";
import * as E from "./estatisticas.js";
import { today } from "./srs.js";
import * as SS from "./sessao.js";
import * as P from "./plano.js";

const SIT = { nunca: "Ainda não apresentados", aprendendo: "Em aprendizagem", reforco: "Com reforço", dominado: "Dominados" };
const FAIXA = { firme: "Firme", estavel: "Estável", consolidando: "Em consolidação", reforcar: "Para reforçar" };
const IND = { inicial: "dificuldade inicial", esquecimento: "possível esquecimento", confusao: "possível confusão recorrente" };

export async function carregar(H) {
  const [rows, lacs, memL, sinal, marc] = await Promise.all([DB.getAll("respostas"), DB.getAll("lacunas", "geracao", 2), DB.getAll("memoria"), DB.getAll("sinalizacoes"), DB.getAllKeys("marcadas")]);
  const lac = new Map(), nuc = [];
  for (const l of lacs) {
    const Mt = H.MATS.get(l.materia), a = Mt && Mt._ass.get(l.assunto);
    lac.set(l.uid, { mod: a ? a.modulo : "", ass: a ? a.nome || l.assunto : l.assunto, ref: l.pagina != null ? "p. " + [].concat(l.pagina).join("–") : null, rel: l.relevancia });
    nuc.push({ k: M.chave(l.materia, l), materia: l.materia });
  }
  return { lacs, rows, lac, nuc, mem: new Map(memL.map(r => [r.k, r])), sinal, marc };
}
const num = n => String(n);
const barra = (v, t) => `<i style="display:block;height:8px;border-radius:8px;background:var(--pen);width:${t ? Math.max(2, Math.round(v / t * 100)) : 0}%"></i>`;
function cartaoResumo(titulo, s) {
  const t = s.resp || 1;
  return `<div class="box"><h2>${titulo}</h2><p><b>${num(s.dias)}</b> ${s.dias === 1 ? "dia" : "dias"} de estudo · <b>${Math.round(s.ms / 60000)}</b> min · <b>${num(s.resp)}</b> respostas</p>
  <div class="bars">${[["Acertos", s.normais], ["Com dúvida", s.duvidas], ["Chutes", s.chutes], ["Erros", s.erros]].map(([n, v]) => `<div><span>${n}</span>${barra(v, t)}<b>${num(v)}</b></div>`).join("")}</div>
  ${s.livre ? `<p class="hint">Treino livre e repescagem: ${num(s.livre)} (fora destes números).</p>` : ""}</div>`;
}

export async function viewEstat(H, D) {
  const hoje = today(), j = E.janela(hoje), esc = H.esc;
  const sem = E.resumo(D.rows, j), acu = E.resumo(D.rows), rec = E.recuperados(D.rows, j), cob = E.cobertura(D.nuc, D.mem, hoje), dg = E.diagnostico(D.rows, D.lac, hoje);
  const mesIni = hoje - 29, diasMes = new Set(D.rows.filter(r => E.REG(r.md) && r.d >= mesIni).map(r => r.d)).size;
  const domSem = [...D.mem.values()].filter(e => M.dominada(e) && e.ultima >= j.de).length;
  let h = `<div class="box"><h2>Constância</h2><p>Esta semana: <b>${sem.dias}</b> ${sem.dias === 1 ? "dia" : "dias"} · últimos 30 dias: <b>${diasMes}</b> · dominados na semana: <b>${domSem}</b></p></div>`;
  h += cartaoResumo("Desempenho · esta semana", sem) + cartaoResumo("Desempenho · acumulado", acu);
  h += `<div class="box"><h2>Conhecimentos recuperados</h2><p><b>${rec.length}</b> ${rec.length === 1 ? "núcleo recuperado" : "núcleos recuperados"} esta semana (erro anterior e acerto sem dúvida em outro dia). Recuperado não é o mesmo que dominado.</p></div>`;
  h += `<div class="box"><h2>Diagnóstico da semana</h2>${dg.length ? dg.map(x => { const [m, mod] = [x.id.slice(0, x.id.indexOf(":")), x.id.slice(x.id.indexOf(":") + 1)], Mt = H.MATS.get(m), nm = Mt ? Mt.nome : m;
    return `<h3>${esc(nm)} · módulo ${esc(mod)}</h3><p>${num(x.resp)} respostas em ${num(x.dias)} ${x.dias === 1 ? "dia" : "dias"}.${x.umDia ? " Houve bastante dificuldade logo no primeiro contato; a recorrência só pode ser avaliada com mais dias." : ""} ${x.assuntos.map(a => `${esc(a.ass)}${a.paginas.length ? " (" + esc(a.paginas.join(", ")) + ")" : ""}`).join("; ")}.</p>
    ${x.indicios.length ? `<p class="hint">Indício${x.indicios.length > 1 ? "s" : ""}: ${x.indicios.map(i => IND[i]).join(", ")}. ${x.indicios.map(i => E.ORIENTACAO[i]).join(" ")}</p>` : ""}<button class="dgRev" data-m="${esc(m)}" data-mod="${esc(mod)}">Revisar este módulo</button>`; }).join("") + `<p class="hint">São indícios para orientar a revisão, não conclusões.</p>`
    : `<p>Ainda não há respostas suficientes para indicar um módulo. Continue estudando normalmente.</p>`}</div>`;
  h += `<div class="box"><h2>Cobertura e memória estimada</h2><p class="hint">Núcleos únicos do sistema novo. A memória é uma estimativa, não uma previsão de nota.</p>${Object.entries(cob).map(([m, p]) => { const Mt = H.MATS.get(m);
    return `<details><summary>${esc(Mt ? Mt.nome : m)} · ${num(p.total - p.nunca)} de ${num(p.total)} apresentados</summary><p>${Object.entries(SIT).map(([k, n]) => `${n}: <b>${num(p[k])}</b>`).join(" · ")}</p><p class="hint">Revisões disponíveis hoje: ${num(p.hoje)}</p><p>Memória estimada (estimativa, não uma certeza): ${Object.entries(FAIXA).map(([k, n]) => `${n}: <b>${num(p.faixas[k])}</b>`).join(" · ")}</p>${modulosHTML(H, D, m)}</details>`; }).join("") || "<p>O sistema novo ainda não tem atividades neste aparelho.</p>"}</div>`;
  h += `<div class="box"><h2>Relatório para o Claude</h2><p class="hint">Gerado só neste aparelho, sem enunciados. Você decide se envia.</p><button id="btRelat">Gerar relatório</button></div>`;
  return h;
}
function modulosHTML(H, D, m) {
  const por = new Map();
  for (const r of D.rows) { if (!E.REG(r.md) || !r.u.startsWith(m + ":")) continue; const l = D.lac.get(r.u); if (!l) continue; if (!por.has(l.mod)) por.set(l.mod, { rows: [], ass: new Map() }); const o = por.get(l.mod); o.rows.push(r); o.ass.set(l.ass, (o.ass.get(l.ass) || 0) + 1); }
  return [...por].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([mod, o]) => { const s = E.resumo(o.rows);
    return `<details><summary>Módulo ${H.esc(mod)} · ${num(s.resp)} respostas</summary><p>Acertos <b>${s.normais}</b> · dúvidas <b>${s.duvidas}</b> · chutes <b>${s.chutes}</b> · erros <b>${s.erros}</b></p><p class="hint">Assuntos: ${[...o.ass].map(([a, n]) => `${H.esc(a)} (${n})`).join("; ")}</p></details>`; }).join("");
}
export function ligar(H, D) {
  document.querySelectorAll(".dgRev").forEach(b => b.onclick = () => H.iniciarSessao({ modo: "tempo", blocos: [{ materia: b.dataset.m, minutos: 15, modulos: [b.dataset.mod] }] }));
  const bt = document.getElementById("btRelat");
  if (bt) bt.onclick = () => {
    const rel = E.relatorio(D.rows, D.lac, D.sinal, D.marc, today()), blob = new Blob([JSON.stringify(rel)], { type: "application/json" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "relatorio-" + new Date().toISOString().slice(0, 10) + ".json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
}
/** Plano: cobertura sem cobrança + estimativa do planejador da 4.3 (detalhe opcional). */
export async function planoCobertura(H) {
  const D = await carregar(H), hoje = today(), cob = E.cobertura(D.nuc, D.mem, hoje), mats = Object.keys(cob), pend = E.semRevisao(D.rows, mats, E.janela(hoje));
  const lin = []; 
  for (const m of mats) {
    const Mt = H.MATS.get(m); let det = "";
    try {
      const lacs = D.lacs.filter(l => l.materia === m), base = await SS.carregarBase(m, { dia: hoje, lacs, resp: D.rows });
      const ctx = SS.montarCtx(base, { modulos: null, modDe: l => { const a = Mt._ass.get(l.assunto); return a ? a.modulo : ""; }, incDe: id => { const x = Mt._mods.get(id); return x && x.incidencia; }, limite: H.limite(), nMaterias: H.nMateriasG2(), minutos: 15 });
      const e = P.estimarCobertura(ctx), n = e.nunca.alta + e.nunca.media;
      if (e.cabem != null && n) det = `<p class="hint">Mantendo o ritmo atual, cerca de ${e.cabem >= n ? "todos os" : num(e.cabem) + " dos"} ${num(n)} núcleos importantes ainda não apresentados cabem até a prova. ${e.cabem >= n ? "" : "O restante pode ser priorizado depois, no seu tempo; a meta não muda sozinha."}</p>`;
    } catch (x) {}
    lin.push(`<details><summary>${H.esc(Mt ? Mt.nome : m)}: ${num(cob[m].total - cob[m].nunca)} de ${num(cob[m].total)} núcleos apresentados</summary>${det || '<p class="hint">Sem estimativa por enquanto.</p>'}</details>`);
  }
  const el = document.createElement("div"); el.className = "box";
  el.innerHTML = `<h2>Cobertura até a prova</h2>${lin.join("") || "<p>O sistema novo ainda não tem atividades neste aparelho.</p>"}${pend.length ? `<p class="hint">Sem revisão esta semana: ${pend.map(m => H.esc((H.MATS.get(m) || {}).nome || m)).join(", ")}. Quando quiser.</p>` : ""}<p class="hint">É uma estimativa para orientar, não uma previsão de nota.</p>`;
  H.$("view").appendChild(el);
}
