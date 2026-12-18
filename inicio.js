// inicio.js — tela Início (acolhedora: sem erros, percentuais, atrasos ou cobranças) e montagem da sessão. Etapa 4.4.
import * as DB from "./db.js";
import * as SS from "./sessao.js";
import { today } from "./srs.js";

const MODOS = [["tempo", "Por tempo", "Padrão: o app escolhe o que estudar em cada matéria."], ["quantidade", "Por quantidade", "Uma rodada com o número de questões que você escolher."], ["sequencial", "Módulo em sequência", "Na ordem da apostila. Escolha abaixo: só as inéditas, ou todas as atividades do módulo (treino livre)."], ["livre", "Treino livre", "Tudo embaralhado. Não muda sua memória nem sua agenda."]];
const num = (v, d, a = 1, b = 999) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= a && n <= b ? n : d; };

export async function viewInicio(H) {
  const { $, esc, MATS, PREF, G2N } = H, plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
  const temG2 = [...G2N.values()].some(n => n > 0), mats2 = [...MATS.values()].filter(M => (G2N.get(M.id) || 0) > 0);
  let res = { minutos: 0, materias: 0, questoes: 0, ult: new Map() }, snap = null;
  try { [res, snap] = await Promise.all([SS.resumoInicio(), SS.lerSessao()]); } catch (e) { /* sem histórico ainda */ }
  const valida = SS.sessaoValida(snap, Date.now(), today());
  if (snap && !valida) SS.apagarSessao().catch(() => {});
  const meta = num(PREF.get("pref:meta"), SS.PADRAO_META, 10, 600), pct = Math.min(100, Math.round(res.minutos / meta * 100));
  const minDe = id => num(PREF.get("pref:min:" + id), SS.PADRAO_MIN, 5, 180);
  // sugestão facultativa: matérias estudadas há mais tempo (ou ainda não estudadas) primeiro; nunca impõe nada
  const ordem = mats2.slice().sort((a, b) => (res.ult.get(a.id) ?? -1e9) - (res.ult.get(b.id) ?? -1e9) || a.nome.localeCompare(b.nome, "pt-BR"));
  const hoje = ordem.slice(0, 4);
  let h = H.banners({ backup: false });
  if (!MATS.size) {
    h = H.banners();
    $("view").innerHTML = h + `<div class="box"><h2>Bem-vindo</h2><p>Nenhuma matéria importada ainda. O aplicativo não traz as atividades dentro dele: elas ficam nos arquivos do seu banco, guardados no seu iCloud.</p><div class="hrow"><button class="pri" id="goMan">Ir para o Gerenciamento</button></div></div>`;
    H.bindBanners(); $("goMan").onclick = () => H.go({ v: "manage", open: "lacunas" }); return;
  }
  h += `<section class="hoje"><p class="hl">Hoje</p><p class="hn"><b>${res.minutos}</b> min · ${plural(res.materias, "matéria", "matérias")}</p><div class="hbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Meta do dia"><i style="width:${pct}%"></i></div><p class="hs">${pct >= 100 ? "Meta do dia concluída. Bom trabalho!" : `Meta: ${meta} min`}</p>`;
  if (valida) {
    const feitas = snap.feitas.length, ms = [...new Set(snap.blocos.map(b => b.materia).filter(m => m !== "*"))].map(m => (MATS.get(m) || {}).nome).filter(Boolean);
    h += `<button class="qprim" id="hCont">Continuar sessão</button><p class="hs">${esc(ms.join(" · ") || "Treino livre")} · ${plural(feitas, "questão feita", "questões feitas")}</p>`;
  } else if (temG2) {
    h += `<button class="qprim" id="hGo">Estudar agora</button><button class="sec" id="hPick">Escolher matérias</button>`;
  }
  h += `</section>`;
  h += H.bannerBackup().replace('class="banner info"', 'class="banner info discreto"');  // aviso de backup: discreto, abaixo do cartão Hoje
  if (temG2 && !valida) h += `<div class="hjl"><p class="hl">Sugestão para hoje</p><div class="chipl">${hoje.map(M => `<span class="chip2">${esc(M.nome)} <em>${minDe(M.id)} min</em></span>`).join("")}</div><p class="hs">É só uma sugestão: você escolhe o que estudar.</p></div>`;
  if (!temG2) h += `<div class="box acolhe"><h2>Seu novo plano está a caminho</h2><p>As atividades reformuladas ainda não chegaram ao aplicativo. Enquanto isso, você pode praticar à vontade com as atividades do sistema anterior no treino livre: nada do que você fizer ali muda sua agenda.</p></div>`;
  h += `<div class="box" id="pk" hidden></div>`;
  const antigas = [...MATS.values()].map(M => [M, (H.ACTIVE.get(M.id) || new Set()).size]).filter(x => x[1] > 0);
  if (antigas.length) h += `<details class="box" id="dAnt" ${!temG2 ? "open" : ""}><summary>Treino livre · sistema anterior</summary><p class="hint">Atividades antigas ficam só aqui, sem memória nova e sem agenda.</p><div class="mats">${antigas.map(([M, n]) => `<button class="mat" data-m="${esc(M.id)}"><span class="mn">${esc(M.nome)}</span><span class="ms"><span><b>${n}</b> atividades</span></span></button>`).join("")}</div><div class="hrow"><button id="hAnt">Todas juntas, embaralhadas</button></div></details>`;
  $("view").innerHTML = h; H.bindBanners();
  const q = s => $("view").querySelector(s);
  if (q("#hCont")) q("#hCont").onclick = () => H.retomarSessao(snap);
  if (q("#hGo")) q("#hGo").onclick = () => H.iniciarSessao({ modo: "tempo", blocos: hoje.map(M => ({ materia: M.id, minutos: minDe(M.id) })) });
  if (q("#hPick")) q("#hPick").onclick = () => painel(H, ordem, minDe);
  $("view").querySelectorAll(".mat").forEach(b => b.onclick = () => H.go({ v: "mat", m: b.dataset.m }));
  if (q("#hAnt")) q("#hAnt").onclick = () => H.go({ v: "multi", ids: antigas.map(x => x[0].id), modo: "free" });
}

/** Painel "Escolher matérias": modo, matérias, minutos ou questões, módulos. Seleção sempre manual. */
function painel(H, ordem, minDe) {
  const { $, esc, PREF } = H, box = $("pk"); if (!box.hidden) { box.hidden = true; return; }
  let seqTodas = PREF.get("pref:seqTodas") === true, modo = PREF.get("pref:modoSessao") || "tempo"; if (!MODOS.some(m => m[0] === modo)) modo = "tempo";
  const desenhar = () => {
    box.innerHTML = `<h2>Escolher matérias</h2><div class="seg" role="group" aria-label="Forma de estudar">${MODOS.map(([v, n]) => `<button data-v="${v}" aria-pressed="${modo === v}" class="${modo === v ? "on" : ""}">${n}</button>`).join("")}</div><p class="hint">${esc(MODOS.find(m => m[0] === modo)[2])}</p>${modo === "sequencial" ? `<div class="seg" role="group" aria-label="Quais atividades"><button data-q="ineditas" aria-pressed="${!seqTodas}" class="${!seqTodas ? "on" : ""}">Só as inéditas</button><button data-q="todas" aria-pressed="${seqTodas}" class="${seqTodas ? "on" : ""}">Todas do módulo<br><small>treino livre: não muda memória nem agenda</small></button></div>` : ""}
    <div class="pkl">${ordem.map(M => `<div class="pkm" data-m="${esc(M.id)}"><label class="pkc"><input type="checkbox" class="pkx"> <span>${esc(M.nome)}</span></label>${modo === "tempo" || modo === "quantidade" ? `<span class="pkn"><input class="pkv" type="number" inputmode="numeric" min="1" max="${modo === "tempo" ? 180 : 200}" value="${modo === "tempo" ? minDe(M.id) : 10}" aria-label="${modo === "tempo" ? "Minutos" : "Questões"} em ${esc(M.nome)}"> ${modo === "tempo" ? "min" : "questões"}</span>` : ""}<button class="pkb" type="button">Módulos</button><div class="pkmods" hidden></div></div>`).join("")}</div>
    <p class="hint" id="pkErro" role="alert" hidden></p><div class="hrow"><button class="qprim" id="pkGo">Começar</button></div>`;
    box.querySelectorAll(".seg button").forEach(b => b.onclick = () => { modo = b.dataset.v; H.setPref("pref:modoSessao", modo); desenhar(); });
    box.querySelectorAll("[data-q]").forEach(b => b.onclick = () => { seqTodas = b.dataset.q === "todas"; H.setPref("pref:seqTodas", seqTodas); desenhar(); });
    box.querySelectorAll(".pkb").forEach(b => b.onclick = async () => {
      const row = b.closest(".pkm"), div = row.querySelector(".pkmods"), m = row.dataset.m;
      if (!div.hidden) { div.hidden = true; return; }
      if (!div.dataset.pronto) {
        const Mt = H.MATS.get(m), ids = new Set((await DB.getAll("lacunas", "materia", m)).filter(SS.apresentavel).map(l => (Mt._ass.get(l.assunto) || {}).modulo));
        div.innerHTML = (Mt.modulos || []).filter(x => ids.has(x.id)).map(x => `<label class="pkc"><input type="checkbox" class="pkmod" value="${esc(x.id)}" checked> <span>Módulo ${esc(x.id)} · ${esc(x.nome)}</span></label>`).join("") || "<p class='hint'>Sem módulos.</p>"; div.dataset.pronto = 1;
      }
      div.hidden = false;
    });
    box.querySelector("#pkGo").onclick = comecar;
  };
  async function comecar() {
    const erro = t => { const e = box.querySelector("#pkErro"); e.textContent = t; e.hidden = false; };
    const sel = [...box.querySelectorAll(".pkm")].filter(r => r.querySelector(".pkx").checked).map(r => {
      const mods = [...r.querySelectorAll(".pkmod")], marc = mods.filter(x => x.checked).map(x => x.value);
      return { materia: r.dataset.m, modulos: mods.length && marc.length < mods.length ? marc : null, vazio: mods.length > 0 && !marc.length, v: r.querySelector(".pkv") ? num(r.querySelector(".pkv").value, modo === "tempo" ? 15 : 10, 1, modo === "tempo" ? 180 : 200) : 0 };
    });
    if (!sel.length) return erro("Marque pelo menos uma matéria.");
    if (sel.some(x => x.vazio)) return erro("Marque pelo menos um módulo nas matérias com módulos abertos.");
    if (modo === "tempo") sel.forEach(x => H.setPref("pref:min:" + x.materia, x.v));
    if (modo === "livre") {
      const todas = []; for (const x of sel) { const Mt = H.MATS.get(x.materia), set = x.modulos && new Set(x.modulos); todas.push(...(await DB.getAll("lacunas", "materia", x.materia)).filter(l => SS.apresentavel(l) && (!set || set.has((Mt._ass.get(l.assunto) || {}).modulo)))); }
      if (!todas.length) return erro("Não há atividades nesta seleção.");
      return H.iniciarSessao({ modo: "livre", blocos: [{ materia: "*", fila: SS.listaLivre(todas, Date.now()) }] });
    }
    if (modo === "sequencial" && seqTodas) {
      const todas = []; for (const x of sel) { const Mt = H.MATS.get(x.materia), set = x.modulos && new Set(x.modulos); const L = (await DB.getAll("lacunas", "materia", x.materia)).filter(l => SS.apresentavel(l) && (!set || set.has((Mt._ass.get(l.assunto) || {}).modulo))); todas.push(...SS.listaOrdenada(L, Mt)); }
      if (!todas.length) return erro("Não há atividades nesta seleção.");
      return H.iniciarSessao({ modo: "livre", ordenado: true, blocos: [{ materia: "*", fila: todas }] });
    }
    H.iniciarSessao({ modo, blocos: sel.map(x => ({ materia: x.materia, modulos: x.modulos, minutos: modo === "tempo" ? x.v : null, qtd: modo === "quantidade" ? x.v : null })) });
  }
  desenhar(); box.hidden = false; box.scrollIntoView({ behavior: "smooth", block: "start" });
}
