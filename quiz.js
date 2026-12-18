// quiz.js — tela de resolução (quiz A–E) e condução da sessão. Etapa 4.4.
// O gabarito só existe em variáveis do JavaScript: nada do DOM (atributos, classes, texto) o revela antes de "Confirmar resposta".
import * as DB from "./db.js";
import * as SS from "./sessao.js";
import { today } from "./srs.js";

const LETRAS = "ABCDE";
export const AUTO_OPCOES = [0, 5, 8, 12];          // avanço automático (s) após acerto; 0 = desligado (padrão)
export const FS_OPCOES = [0.9, 1, 1.15, 1.3];      // tamanho da letra
export const TIPOS_PROBLEMA = [["ambiguidade", "Mais de uma resposta possível"], ["erro", "Erro na questão"], ["divergencia", "Diverge da apostila"], ["redundancia", "Repetida"], ["pista", "Entrega a resposta"], ["explicacao", "Explicação fraca"], ["confundi", "Confundi com outro conceito"], ["duas", "As duas alternativas parecem corretas"], ["nao-entendi", "Ainda não entendi a explicação"], ["certeza", "Eu tinha certeza da resposta errada"], ["outro", "Outro"]];

/** Compara duas alternativas: destaca as palavras diferentes só quando é confiável e útil (≥ 60% em comum e ≤ 6 palavras de diferença de cada lado). */
export function compararAlternativas(a, b, esc) {
  const wa = String(a).split(/\s+/).filter(Boolean), wb = String(b).split(/\s+/).filter(Boolean);
  const cont = arr => { const m = new Map(); arr.forEach(w => m.set(w, (m.get(w) || 0) + 1)); return m; };
  const ma = cont(wa), mb = cont(wb); let comum = 0; for (const [w, n] of ma) comum += Math.min(n, mb.get(w) || 0);
  const mx = Math.max(wa.length, wb.length);
  if (!mx || comum / mx < 0.6 || wa.length - comum > 6 || wb.length - comum > 6 || comum === wa.length && comum === wb.length) return { destaque: false, a: esc(a), b: esc(b) };
  const marca = (arr, outro) => { const mo = cont(outro); return arr.map(w => { if ((mo.get(w) || 0) > 0) { mo.set(w, mo.get(w) - 1); return esc(w); } return `<mark class="df">${esc(w)}</mark>`; }).join(" "); };
  return { destaque: true, a: marca(wa, wb), b: marca(wb, wa) };
}

export function criarQuiz(H) {
  const { $, esc, fmt, MATS } = H;
  let s = null, L = null, alts = [], certaId = "", tick = null, nTick = 0, pausado = false, autoTmr = null, ocupado = false, ativa = false;
  let lp = null, suprime = null, pend = [], fimSessao = null;
  const lacs = new Map(), g2 = new Map();
  const pref = (k, d) => (H.PREF.has(k) ? H.PREF.get(k) : d);
  const A = () => s && s.atual;

  /* ---------- dados ---------- */
  const lacunasG2 = async m => { if (!g2.has(m)) g2.set(m, (await DB.getAll("lacunas", "materia", m)).filter(SS.apresentavel)); return g2.get(m); };
  const lacuna = async u => { if (!lacs.has(u)) lacs.set(u, (await DB.get("lacunas", u)) || null); return lacs.get(u); };
  const modDe = (Mt, l) => { const x = Mt._ass.get(l.assunto); return x ? x.modulo : null; };
  const aviso = h => H.aviso(h);
  const salvar = () => SS.salvarSessao(s).catch(e => aviso(`<b>Não consegui salvar a sessão.</b>${esc(e.message || e)}`));
  async function gravar(a) {
    try { for (const p of pend.slice()) { await SS.gravarResposta(s, p); pend = pend.filter(x => x !== p); } await SS.gravarResposta(s, a); aviso(null); }
    catch (e) { if (!pend.includes(a)) pend.push(a); aviso(`<b>Não consegui gravar uma resposta neste aparelho.</b>${esc(e.message || e)}. Ela está guardada na memória e tento de novo na próxima. Não feche o app; se continuar, faça um backup em Ajustes.`); }
  }

  /* ---------- planejamento de cada bloco (matéria) ---------- */
  async function planejarBloco(bi) {
    const b = s.blocos[bi], mat = b.materia;
    b.replanejar = false; b.desdePlano = 0; b.tempoDesdePlano = 0;
    if (mat === "*") { b.planejado = true; if (!b.fila.length) b.fim = true; return; }
    const Mt = MATS.get(mat), base = await SS.carregarBase(mat, { dia: today(), lacs: await lacunasG2(mat) });
    const o = { modulos: b.modulos ? new Set(b.modulos) : null, modDe: l => modDe(Mt, l), incDe: id => { const x = Mt._mods.get(id); return x && x.incidencia; }, limite: H.limite(), nMaterias: H.nMateriasG2(), minutos: 1 };
    b.planejado = true;
    if (s.modo === "sequencial") { b.fila = SS.listaSequencial(base, o); if (!b.fila.length) b.fim = true; return; }
    if (s.modo === "quantidade") {
      const falta = b.qtd - b.feitas; if (falta <= 0) { b.fim = true; return; }
      const seg = SS.montarCtx(base, o).segResp, { plano } = SS.planejar(base, Object.assign({}, o, { minutos: Math.ceil(falta * seg * 1.25 / 60) }));
      b.fila = plano.itens.slice(0, falta); if (!b.fila.length) b.fim = true; return;
    }
    const rest = (b.orcMs - b.gastoMs) / 60000;
    if (rest < 0.25) { b.fim = true; return; }
    const { ctx, plano } = SS.planejar(base, Object.assign({}, o, { minutos: rest }));
    b.segRef = ctx.segMedio || ctx.segResp; b.replans++;
    b.fila = plano.itens;
    if (!b.fila.length) b.fim = true;
  }

  /* ---------- apresentar a próxima questão ---------- */
  async function proxima() {
    for (;;) {
      const bi = SS.proximoBloco(s); if (bi < 0) return encerrar();
      const b = s.blocos[bi];
      if (b.orcMs != null && b.gastoMs >= b.orcMs) { b.fim = true; continue; }
      if (b.qtd && b.feitas >= b.qtd) { b.fim = true; continue; }
      if (!b.planejado || b.replanejar || !b.fila.length) { try { await planejarBloco(bi); } catch (e) { aviso(`<b>Não consegui montar a sessão.</b>${esc(e.message || e)}`); b.fim = true; } }
      if (b.fim || !b.fila.length) { b.fim = true; continue; }
      const it = b.fila.shift(), lac = await lacuna(it.u); if (!lac) continue;
      const md = SS.modoDoItem(s, it), estAntes = md === "rev" || md === "nova" ? (await DB.get("memoria", it.k)) || null : null;
      s.pos++;
      s.atual = { bi, u: it.u, k: it.k, pool: it.pool, tipo: it.tipo, md, pos: s.pos, rel: lac.relevancia || null, mat: SS.materiaDe(it.u), seed: s.id + ":" + s.pos, ordem: null, riscadas: [], sel: null, fase: "q", tq: 0, tc: 0, c: null, r: null, aplicou: false, estAntes };
      prepararAlts(lac); s.atual.ordem = alts.map(x => x.id);
      salvar(); SS.retomar(s, Date.now()); pausado = false; desenhar(); return;
    }
  }
  function prepararAlts(lac) {
    L = lac; const a = s.atual, todas = SS.alternativas(L, a.seed) || []; certaId = SS.altId(L.resposta);
    if (a.ordem) { const m = new Map(todas.map(x => [x.id, x])); alts = a.ordem.map(id => m.get(id)).filter(Boolean); if (alts.length !== todas.length) alts = todas; } else alts = todas;
  }

  /* ---------- desenho ---------- */
  const optHTML = t => String(t).split(" | ").map(esc).join('<span class="sep">/</span>');
  const pic = (Mt, l) => { const src = l.imagem && Mt.imagens && Mt.imagens[l.imagem]; return src && /^data:image\//.test(src) ? `<figure class="pic"><img src="${esc(src)}" alt="Imagem da apostila"></figure>` : ""; };
  const enunciado = (preencher) => {
    let i = 0; const partes = String(L.resposta).split(" | ");
    return fmt(L.enunciado).replace(/___/g, () => preencher ? `<span class="blank good">${esc(partes[i++] ?? partes[partes.length - 1])}</span>` : '<span class="blank">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>');
  };
  function cabecalho() {
    const a = A(), Mt = MATS.get(a.mat), mo = Mt._mods.get(modDe(Mt, L) || "");
    const txt = !mo ? "" : L.cabecalho === "numero" ? `Módulo ${mo.id}` : `Módulo ${mo.id} · ${mo.nome}`;
    $("qMat").textContent = Mt.nome; $("qMod").textContent = txt;
  }
  function desenhar() {
    if (!ativa) return;
    const a = A(), Mt = MATS.get(a.mat); cabecalho();
    $("qConteudo").innerHTML = `${pic(Mt, L)}<p class="qe" id="qE">${enunciado(false)}</p><div class="qalts" id="qAlts" role="group" aria-label="Alternativas">${alts.map((x, i) =>
      `<div class="qalt" data-id="${x.id}"><button class="qa" data-id="${x.id}" aria-pressed="false"><span class="ql">${LETRAS[i]}</span><span class="qt">${optHTML(x.texto)}</span></button><button class="qx" data-x="${x.id}" aria-pressed="false"></button></div>`).join("")}</div><div id="qCorr" hidden></div>`;
    $("qSc").hidden = false; $("qFim").hidden = true; $("qFix").hidden = false;
    if (a.fase === "c") desenharCorrecao(); else { pintarAlts(); botao(); }
    tempo();
  }
  function pintarAlts() {
    const a = A(), conf = a.fase === "c";
    alts.forEach((x, i) => {
      const el = document.querySelector(`.qalt[data-id="${x.id}"]`); if (!el) return;
      const rs = a.riscadas.includes(x.id) && !(conf && x.id === certaId), sel = a.sel === x.id;
      el.classList.toggle("rs", rs); el.classList.toggle("ok", conf && x.id === certaId); el.classList.toggle("no", conf && sel && x.id !== certaId); el.classList.toggle("dim", conf && x.id !== certaId && !(sel));
      const b = el.querySelector(".qa"), xb = el.querySelector(".qx");
      b.classList.toggle("sel", sel && !conf); b.setAttribute("aria-pressed", String(sel)); b.disabled = conf;
      b.setAttribute("aria-label", `Alternativa ${LETRAS[i]}${rs ? ", riscada" : ""}${conf && x.id === certaId ? ", correta" : ""}${conf && sel && x.id !== certaId ? ", sua resposta" : ""}`);
      xb.textContent = rs ? "↺" : "✕"; xb.setAttribute("aria-pressed", String(rs)); xb.setAttribute("aria-label", `${rs ? "Restaurar" : "Riscar"} a alternativa ${LETRAS[i]}`); xb.hidden = conf;
    });
  }
  function botao() {
    const a = A(), b = $("qOk"); if (!a) return;
    if (a.fase === "q") { b.textContent = "Confirmar resposta"; b.disabled = !a.sel; b.className = "qprim"; b.onclick = aoConfirmar; }
    else { b.textContent = "Continuar"; b.disabled = false; b.className = "qprim"; b.onclick = aoContinuar; }
  }
  function refsHTML() {
    const a = A(), Mt = MATS.get(a.mat), as = Mt._ass.get(L.assunto), mo = as ? Mt._mods.get(as.modulo) : null, art = L.artigo !== undefined ? Mt._arts.get(L.artigo) : null, ln = [];
    if (mo) ln.push(`Módulo ${mo.id} · ${mo.nome}`);
    if (as) ln.push(as.nome);
    if (art) ln.push(`${art.rotulo}${L.ref && L.ref !== "lei" ? ", " + L.ref : ""}${art.titulo ? " · " + art.titulo : ""}`); else if (L.ref) ln.push(L.ref);
    if (L.pagina) ln.push(`Apostila, p. ${L.pagina}`);
    const rs = (L.refs || []).map(r => { const m = Mt._mods.get(r.modulo); return `${r.rotulo || "Veja também"}${m ? " — Módulo " + m.id : ""}${r.pagina ? ", p. " + r.pagina : ""}`; });
    return `<div class="qref"><b>Onde está na apostila</b>${ln.map(x => `<span>${esc(x)}</span>`).join("")}${rs.length ? `<b>Veja também</b>${rs.map(x => `<span>${esc(x)}</span>`).join("")}` : ""}</div>`;
  }
  async function desenharCorrecao() {
    const a = A(), box = $("qCorr"); pintarAlts(); $("qE").innerHTML = enunciado(true);
    const dado = alts.find(x => x.id === a.sel), certa = alts.find(x => x.id === certaId), erro = a.c === 0;
    const toTxt = x => String(x.texto).split(" | ").join(" / ");
    let h = `<p class="qv ${erro ? "bad" : "good"}" role="status">${erro ? "Resposta incorreta" : a.r === "acerto" ? "Correto" : a.r === "duvida" ? "Correto, com dúvida" : "Correto, mas foi chute"}</p>`;
    if (erro) { const d = compararAlternativas(toTxt(dado), toTxt(certa), esc); h += `<div class="qcmp"><div class="qc no"><small>Sua resposta</small><p>${d.a}</p></div><div class="qc ok"><small>Correta</small><p>${d.b}</p></div></div><div class="qlem"><b>Para lembrar</b><p>${fmt(L.explicacao)}</p></div>`; }
    else h += `<div class="qc ok"><small>Correta</small><p>${esc(toTxt(certa))}</p></div><div class="qlem"><p>${fmt(L.explicacao)}</p></div><div class="qmk" role="group" aria-label="Como foi">${["duvida", "chute"].map(r => `<button data-m="${r}" aria-pressed="${a.r === r}" class="${a.r === r ? "on" : ""}">${r === "duvida" ? "Tive dúvida" : "Chutei"}</button>`).join("")}</div>`;
    h += refsHTML() + `<div class="qac"><button id="qMarca" aria-pressed="false">☆ Marcar para revisar</button><button id="qSinal">⚑ Sinalizar problema</button><button id="qTodas" aria-expanded="false">Ver todas as alternativas</button></div>`;
    box.innerHTML = h; box.hidden = false; $("qAlts").hidden = true;
    box.querySelectorAll("[data-m]").forEach(b => b.onclick = () => aoMarcar(b.dataset.m));
    $("qTodas").onclick = () => { const v = $("qAlts").hidden; $("qAlts").hidden = !v; $("qTodas").setAttribute("aria-expanded", String(v)); $("qTodas").textContent = v ? "Ocultar alternativas" : "Ver todas as alternativas"; };
    $("qSinal").onclick = abrirSinal;
    DB.get("marcadas", a.u).then(r => marcaUI(!!r)).catch(() => {});
    $("qMarca").onclick = async () => { const on = $("qMarca").getAttribute("aria-pressed") !== "true"; try { await DB.run(["marcadas"], t => on ? t.put("marcadas", { uid: a.u, materia: a.mat, quando: Date.now(), dia: today() }) : t.del("marcadas", a.u)); marcaUI(on); } catch (e) { aviso(esc(e.message || e)); } };
    botao(); iniciarAuto();
  }
  const marcaUI = on => { const b = $("qMarca"); if (b) { b.setAttribute("aria-pressed", String(on)); b.textContent = on ? "★ Marcada para revisar" : "☆ Marcar para revisar"; } };

  /* ---------- ações ---------- */
  function selecionar(id) {
    const a = A(); if (!a || a.fase !== "q" || pausado || a.riscadas.includes(id)) return;
    a.sel = id; pintarAlts(); botao(); salvar();
  }
  function alternarRisco(id) {
    const a = A(); if (!a || a.fase !== "q" || pausado) return;
    const i = a.riscadas.indexOf(id); if (i >= 0) a.riscadas.splice(i, 1); else { a.riscadas.push(id); if (a.sel === id) a.sel = null; }
    pintarAlts(); botao(); salvar();
  }
  function aoConfirmar() {
    const a = A(); if (!a || a.fase !== "q" || !a.sel || pausado) return;
    const agora = Date.now(); SS.amostrar(s, agora);
    if (!SS.confirmar(s, a.sel === certaId, agora, today())) return;
    H.respostaGravada(); gravar(a); desenharCorrecao();
    // segundo toque do mesmo dedo cairia em "Continuar": o botão só vale depois de 0,7 s
    const b = $("qOk"); if (b) { b.disabled = true; setTimeout(() => { const x = $("qOk"); if (x && A() === a && a.fase === "c") x.disabled = false; }, 700); }
  }
  function aoMarcar(r) {
    const a = A(); if (!a || a.fase !== "c" || a.c !== 1) return;
    cancelarAuto(); SS.marcar(s, a.r === r ? "acerto" : r); gravar(a); desenharCorrecao();
  }
  async function aoContinuar() {
    const a0 = A(); if (!a0 || a0.fase !== "c" || ocupado || pausado) return;
    ocupado = true; cancelarAuto();
    try { SS.amostrar(s, Date.now()); const a = SS.concluirQuestao(s); if (a) await gravar(a); await proxima(); } finally { ocupado = false; }
  }
  /* avanço automático: opcional, só depois de acerto, qualquer toque cancela, nunca depois de erro, dúvida ou chute */
  function iniciarAuto() {
    cancelarAuto(); const a = A(), seg = pref("pref:autoAv", 0);
    const bar = $("qAuto"); if (bar) bar.hidden = true;
    if (!seg || !a || a.fase !== "c" || a.r !== "acerto" || pausado) return;
    $("qAuto").hidden = false; const i = $("qAuto").firstElementChild; i.style.transition = "none"; i.style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => { i.style.transition = `width ${seg}s linear`; i.style.width = "100%"; }));
    autoTmr = setTimeout(() => { if (A() === a && a.r === "acerto") aoContinuar(); }, seg * 1000);
  }
  function cancelarAuto() { clearTimeout(autoTmr); autoTmr = null; const b = $("qAuto"); if (b) b.hidden = true; }

  /* ---------- tempo e pausa ---------- */
  function tempo() {
    if (!s) return; const a = A(), b = a && s.blocos[a.bi];
    const t = $("qTimer"); t.hidden = !pref("pref:cron", false);
    if (b) {
      const rest = SS.restanteMs(s, a.bi);
      t.textContent = rest == null ? SS.fmtTempo(s.totalMs) : SS.fmtTempo(rest);
      $("qBar").style.width = (b.orcMs ? Math.min(100, b.gastoMs / b.orcMs * 100) : b.qtd ? Math.min(100, b.feitas / b.qtd * 100) : 0) + "%";
      $("qFimT").hidden = !(rest === 0 && a.fase === "q");
    }
  }
  function pausar(mostrar = true) {
    if (!s) return; SS.pausar(s, Date.now()); pausado = true; cancelarAuto();
    if (mostrar && ativa && A()) { $("qSc").hidden = true; $("qFix").hidden = true; $("qOv").hidden = false; $("qOv").innerHTML = `<div class="qfolha"><h2>Sessão pausada</h2><p>O tempo está parado.</p><button class="qprim" id="qRet">Retomar</button></div>`; $("qRet").onclick = retomar; }
    salvar();
  }
  function retomar() { if (!s) return; SS.retomar(s, Date.now()); pausado = false; $("qOv").hidden = true; $("qOv").innerHTML = ""; $("qSc").hidden = false; $("qFix").hidden = false; tempo(); }
  const aoSair = () => { if (ativa && s && !s.fimFeito) pausar(); };
  function folha(html, ligar) { $("qOv").hidden = false; $("qOv").innerHTML = `<div class="qfolha">${html}</div>`; $("qSc").hidden = true; $("qFix").hidden = true; ligar($("qOv")); }
  function fecharFolha() { $("qOv").hidden = true; $("qOv").innerHTML = ""; if (!s || s.fimFeito) return; $("qSc").hidden = false; $("qFix").hidden = false; retomar(); }
  function menu() {
    if (!A()) return; SS.pausar(s, Date.now()); pausado = true; cancelarAuto();
    folha(`<h2>Sessão</h2><button class="qprim" id="mCont">Continuar</button><button id="mSai">Sair e retomar depois</button><button id="mEnc">Encerrar sessão</button><button id="mCron">${pref("pref:cron", false) ? "Ocultar" : "Mostrar"} cronômetro</button>`, o => {
      o.querySelector("#mCont").onclick = fecharFolha;
      o.querySelector("#mSai").onclick = () => { salvar(); fechar(); H.sair(); };
      o.querySelector("#mEnc").onclick = async () => { $("qOv").hidden = true; await encerrarAgora(); };
      o.querySelector("#mCron").onclick = () => { H.setPref("pref:cron", !pref("pref:cron", false)); fecharFolha(); };
    });
  }
  function abrirSinal() {
    const a = A(); if (!a) return; SS.pausar(s, Date.now()); pausado = true; cancelarAuto();
    folha(`<h2>Sinalizar problema</h2><div class="qtp">${TIPOS_PROBLEMA.map(([k, n], i) => `<label><input type="radio" name="qtp" value="${k}" ${i === 0 ? "checked" : ""}> ${esc(n)}</label>`).join("")}</div><textarea id="qNota" rows="3" placeholder="Observação (opcional)" maxlength="500"></textarea><button class="qprim" id="qEnv">Enviar</button><button id="qCan">Cancelar</button>`, o => {
      o.querySelector("#qCan").onclick = fecharFolha;
      o.querySelector("#qEnv").onclick = async () => {
        const tipo = (o.querySelector("input[name=qtp]:checked") || {}).value || "outro";
        try { await DB.run(["sinalizacoes"], t => t.add("sinalizacoes", { u: a.u, tipo, nota: o.querySelector("#qNota").value.trim().slice(0, 500), dia: today(), t: Date.now() })); } catch (e) { aviso(esc(e.message || e)); }
        fecharFolha();
      };
    });
  }

  /* ---------- encerramento positivo ---------- */
  async function encerrarAgora() {
    cancelarAuto(); const a = A();
    if (a && a.fase === "c") { SS.amostrar(s, Date.now()); const x = SS.concluirQuestao(s); if (x) await gravar(x); } else if (a) { s.atual = null; }
    await encerrar();
  }
  async function encerrar() {
    SS.pausar(s, Date.now()); pausado = true; s.fimFeito = true; clearInterval(tick); tick = null; fimSessao = s;
    try { await SS.apagarSessao(); } catch (e) { /* a sessão expira sozinha */ }
    let dia = { minutos: 0, materias: 0, questoes: 0 }; try { dia = await SS.resumoDoDia(); } catch (e) {}
    const minSess = Math.round(s.totalMs / 60000), n = s.feitas.length, rep = s.feitas.filter(x => x.r === "erro" || x.r === "chute"), meta = pref("pref:meta", SS.PADRAO_META), bateu = dia.minutos >= meta;
    $("qSc").hidden = true; $("qFix").hidden = true; $("qOv").hidden = true; $("qFim").hidden = false; $("qTimer").hidden = true; $("qBar").style.width = "100%";
    const plural = (k, a, b) => `${k} ${k === 1 ? a : b}`;
    const fe = new Set(s.feitas.map(x => x.u)), sobra = !(s.cfg.ordenado) || s.cfg.blocos[0].fila.some(i => !fe.has(i.u));
    $("qFim").innerHTML = `<div class="qfimc"><h2>${bateu ? "Meta do dia concluída. Parabéns!" : "Bom trabalho!"}</h2><p class="qhoje">Hoje: ${dia.minutos} min, ${plural(dia.materias, "matéria", "matérias")}</p><p>Nesta sessão: ${plural(n, "questão", "questões")}${minSess ? ` em ${minSess} min` : ""}.</p>
      <div class="qfb"><button class="qprim" id="fEnc">Encerrar por hoje</button>${s.modo === "repescagem" || !sobra ? "" : `<button id="fCont">${s.modo === "tempo" ? `Mais ${SS.EXTRA_MIN} minutos (opcional)<small>não muda sua meta do dia</small>` : "Continuar estudando"}</button>`}${rep.length && s.modo !== "repescagem" ? `<button id="fRep">Repescagem opcional (${rep.length})<small>não altera sua agenda</small></button>` : ""}</div></div>`;
    $("fEnc").onclick = () => { fechar(); H.sair(); };
    if ($("fCont")) $("fCont").onclick = () => {
      let cfg = s.cfg;
      if (cfg.modo === "livre") cfg = cfg.ordenado ? Object.assign({}, cfg, { blocos: [{ materia: "*", fila: cfg.blocos[0].fila.filter(i => !fe.has(i.u)) }] }) : Object.assign({}, cfg, { blocos: [{ materia: "*", fila: SS.embaralharDet(cfg.blocos[0].fila, Date.now()) }] });
      else if (cfg.modo === "tempo") cfg = Object.assign({}, cfg, { extra: true, blocos: SS.blocosExtra(cfg.blocos) });
      fechar(); iniciar(cfg);
    };
    if ($("fRep")) $("fRep").onclick = () => { const fila = rep.map(x => ({ u: x.u, k: x.k, pool: "man", tipo: "livre" })); fechar(); iniciar({ modo: "repescagem", blocos: [{ materia: "*", fila: SS.embaralharDet(fila, Date.now()) }] }); };
    H.sessaoEncerrada();
  }

  /* ---------- montagem da tela ---------- */
  function montar() {
    document.body.classList.add("emsessao");
    $("view").innerHTML = `<div class="banner err" id="saveErr" hidden></div><div class="qz" id="qz">
      <div class="qh"><button class="qb" id="qMenu" aria-label="Menu da sessão">⋯</button><div class="qmeta"><b id="qMat"></b><span id="qMod"></span></div><span class="qtimer" id="qTimer" hidden></span><button class="qb" id="qAa" aria-label="Tamanho da letra">Aa</button><button class="qb" id="qPausa" aria-label="Pausar">❚❚</button></div>
      <div class="qprog"><i id="qBar"></i></div><p class="qfimt" id="qFimT" hidden>Tempo desta matéria concluído: termine esta questão.</p>
      <div class="qsc" id="qSc"><div id="qConteudo" class="qcont"></div></div><div class="qfim" id="qFim" hidden></div>
      <div class="qfix" id="qFix"><div class="qauto" id="qAuto" hidden><i></i></div><button class="qprim" id="qOk"></button></div><div class="qov" id="qOv" hidden></div></div>`;
    $("qMenu").onclick = menu; $("qPausa").onclick = () => pausado ? retomar() : pausar();
    $("qAa").onclick = () => { const i = FS_OPCOES.indexOf(pref("pref:fs", 1)); H.setPref("pref:fs", FS_OPCOES[(i + 1) % FS_OPCOES.length]); };
    const c = $("qConteudo");
    c.addEventListener("click", e => {
      if (suprime && e.target.closest(".qalt") && e.target.closest(".qalt").dataset.id === suprime) { e.preventDefault(); return; }
      const x = e.target.closest(".qx"), b = e.target.closest(".qa");
      if (x) alternarRisco(x.dataset.x); else if (b) selecionar(b.dataset.id);
    });
    c.addEventListener("pointerdown", e => {
      const b = e.target.closest(".qa"); if (!b || !A() || A().fase !== "q") return;
      lp = { id: b.dataset.id, x: e.clientX, y: e.clientY, fired: false }; lp.tm = setTimeout(() => { if (lp) { lp.fired = true; alternarRisco(lp.id); } }, 450);
    });
    c.addEventListener("pointermove", e => { if (lp && !lp.fired && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 8) { clearTimeout(lp.tm); lp = null; } });
    const solta = () => { if (!lp) return; clearTimeout(lp.tm); if (lp.fired) { suprime = lp.id; setTimeout(() => { suprime = null; }, 500); } lp = null; };
    c.addEventListener("pointerup", solta); c.addEventListener("pointercancel", () => { if (lp) { clearTimeout(lp.tm); lp = null; } });
    c.addEventListener("contextmenu", e => e.preventDefault());
    tick = setInterval(() => { if (!s || pausado || !s.rodando) return; SS.amostrar(s, Date.now()); tempo(); if (++nTick % 10 === 0) salvar(); }, 1000);
  }
  document.addEventListener("pointerdown", e => { if (autoTmr && !e.target.closest("#qOk")) cancelarAuto(); }, true);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") aoSair(); });
  addEventListener("pagehide", aoSair);
  document.addEventListener("keydown", e => {
    if (!ativa || e.ctrlKey || e.metaKey || e.altKey || !A() || pausado || (e.target && /TEXTAREA|INPUT/.test(e.target.tagName))) return;
    if (/^[1-5]$/.test(e.key) && A().fase === "q" && alts[+e.key - 1]) selecionar(alts[+e.key - 1].id);
    else if (e.key === "Enter" && $("qOk") && !$("qOk").disabled) { e.preventDefault(); $("qOk").click(); }
  });

  /* ---------- API ---------- */
  async function abrir() {
    ativa = true; montar(); fimSessao = null; pend = [];
    if (A()) { L = await lacuna(A().u); if (!L) { s.atual = null; await proxima(); } else { prepararAlts(L); SS.retomar(s, Date.now()); pausado = false; desenhar(); } } else { SS.retomar(s, Date.now()); await proxima(); }
  }
  function iniciar(cfg) {
    fechar(true); lacs.clear(); g2.clear(); s = SS.novaSessao(cfg, Date.now(), today()); salvar(); return abrir();
  }
  function retomarSessao(snap) { fechar(true); lacs.clear(); g2.clear(); s = snap; s.rodando = false; s.ult = null; s.fimFeito = false; return abrir(); }
  function fechar(silencioso) {
    if (s && ativa && !s.fimFeito && !silencioso) { SS.pausar(s, Date.now()); salvar(); }
    clearInterval(tick); tick = null; cancelarAuto(); ativa = false; pausado = false; document.body.classList.remove("emsessao");
  }
  return { iniciar, retomarSessao, fechar, get ativa() { return ativa; }, get sessao() { return s; }, _estado: () => ({ s, L, alts, certaId }) };
}
