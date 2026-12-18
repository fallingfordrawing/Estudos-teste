// app.js — interface do aplicativo de estudos TJ. Funciona offline; os dados ficam só neste aparelho.
import * as DB from "./db.js";
import * as S from "./srs.js";
import * as X from "./data.js";
import * as SS from "./sessao.js";
import { criarQuiz, FS_OPCOES } from "./quiz.js";
import { viewInicio } from "./inicio.js";
import { viewPlano, ajustesHTML, bindAjustes, diaDeISO } from "./planoui.js";
import * as EU from "./estatui.js";

export const APP_VERSION = "1.2.0-rc1";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<mark>$1</mark>").replace(/\n/g, "<br>");
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const dataBR = iso => { try { return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); } catch (e) { return String(iso); } };
const diaBR = n => new Date(n * 86400000 + new Date().getTimezoneOffset() * 60000).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });

/* ================= estado em memória ================= */
const MATS = new Map();   // id -> matéria (com mapas derivados)
const PR = new Map();     // uid -> [s,p,due,ok,err]
let ACTIVE = new Map();   // matéria -> Set de uids ativos
const CARDS = new Map();  // matéria -> lista de cartões (carregada sob demanda)
const PREF = new Map();
const G2N = new Map();    // matéria -> nº de atividades da geração 2 (sistema novo)
let route = { v: "home" };
let SESSION = null;
let pendentes = new Map(); // respostas que ainda não conseguiram ser gravadas
let respostasDesdeBackup = 0;
let UPD = null; // service worker em espera
let SW_INFO = null;

function derive(M) {
  M._tipos = new Map((M.tipos || []).map(t => [t.id, t]));
  M._mods = new Map((M.modulos || []).map((x, i) => [x.id, Object.assign({ i }, x)]));
  M._ass = new Map((M.assuntos || []).map(x => [x.id, x]));
  M._arts = new Map((M.artigos || []).map(x => [x.id, x]));
  M._hasArt = !!(M.artigos && M.artigos.length);
  M._assOrd = (M.assuntos || []).slice().sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
  M._artOrd = (M.artigos || []).slice().sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
  return M;
}
async function loadAll() {
  const [mats, prog, keys0, meta, g2] = await Promise.all([DB.getAll("materias"), DB.getAll("progresso"), DB.getAllKeys("lacunas"), DB.getAll("meta"), DB.getAllKeys("lacunas", "geracao", 2)]);
  // 1.2.0-dev: as atividades da geração 2 (sistema novo) não entram nos mapas do sistema anterior; a resolução delas é do quiz.js (4.4)
  G2N.clear(); g2.forEach(u => { const m = u.slice(0, u.indexOf(":")); G2N.set(m, (G2N.get(m) || 0) + 1); });
  const G2 = new Set(g2); const keys = G2.size ? keys0.filter(u => !G2.has(u)) : keys0;
  MATS.clear(); mats.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")).forEach(m => MATS.set(m.id, derive(m)));
  PR.clear(); prog.forEach(r => PR.set(r.uid, [r.s, r.p, r.due, r.ok, r.err]));
  for (const [u, v] of pendentes) PR.set(u, v);
  ACTIVE = new Map(); keys.forEach(u => { const m = u.slice(0, u.indexOf(":")); if (!ACTIVE.has(m)) ACTIVE.set(m, new Set()); ACTIVE.get(m).add(u); });
  PREF.clear(); meta.forEach(x => PREF.set(x.k, x.v));
  respostasDesdeBackup = PREF.get("respostasDesdeBackup") || 0;
  CARDS.clear();
}
async function cardsOf(m) {
  if (CARDS.has(m)) return CARDS.get(m);
  const M = MATS.get(m); const L = (await DB.getAll("lacunas", "materia", m)).filter(l => l.geracao !== 2);
  const artOrd = new Map(M._artOrd.map((a, i) => [a.id, i]));
  const D = L.map(l => {
    const d = { uid: l.uid, m, id: l.id, t: l.assunto, ar: l.artigo, ref: l.ref, k: l.tipo, s: l.enunciado, a: l.resposta, o: l.opcoes, w: l.explicacao, img: l.imagem, ordem: l.ordem };
    if (M._hasArt && l.artigo !== undefined) { const P = S.partOf(l.ref, l.tipo, l.enunciado); d.pr = P[0]; d.pk = P[1]; }
    return d;
  });
  if (M._hasArt) D.sort((a, b) => ((artOrd.get(a.ar) ?? 1e9) - (artOrd.get(b.ar) ?? 1e9)) || ((a.pr ?? 0) - (b.pr ?? 0)) || (a.ordem - b.ordem));
  else D.sort((a, b) => a.ordem - b.ordem);
  CARDS.set(m, D); return D;
}
const modOf = d => { const M = MATS.get(d.m); const a = M._ass.get(d.t); return a ? a.modulo : ""; };
const modName = (M, id) => { const x = M._mods.get(id); return x ? `Módulo ${x.id} · ${x.nome}` : "Módulo"; };

/* ---- estatística de uma lista de uids (sem precisar carregar as lacunas) ---- */
function aggU(uids) {
  const t = S.today(); let n = 0, seen = 0, ok = 0, er = 0, due = 0, dom = 0;
  for (const u of uids) { n++; const s = PR.get(u); if (!s) continue; seen++; ok += s[3] || 0; er += s[4] || 0; if (s[0] === "d") dom++; else if (s[2] <= t) due++; }
  const tot = ok + er; return { n, seen, ok, er, due, dom, novas: n - seen, pct: tot ? Math.round(ok / tot * 100) : null, tot };
}
const agg = list => aggU(list.map(d => d.uid));

/* ---- gravação de uma resposta ---- */
function gravar(d, v) { PR.set(d.uid, v); pendentes.set(d.uid, v); respostasDesdeBackup++; return flushPend(); }
let gravando = null;
async function flushPend() {
  if (gravando) { await gravando.catch(() => {}); if (!pendentes.size) return; }
  const recs = [...pendentes].map(([u, val]) => { const i = u.indexOf(":"); return [val, X.fromArr(u.slice(0, i), u.slice(i + 1), val)]; });
  gravando = DB.run(["progresso", "meta"], t => { recs.forEach(([, r]) => t.put("progresso", r)); t.put("meta", { k: "respostasDesdeBackup", v: respostasDesdeBackup }); });
  try {
    await gravando;
    recs.forEach(([val, r]) => { if (pendentes.get(r.uid) === val) pendentes.delete(r.uid); });
    aviso(null);
  } catch (e) {
    aviso(`<b>Não consegui gravar ${plural(pendentes.size, "resposta", "respostas")} neste aparelho.</b>${esc(e.message || e)}. Elas estão guardadas na memória e vou tentar de novo na próxima resposta. Não feche o app; se continuar, faça um backup em Gerenciamento.`);
  } finally { gravando = null; }
}
function aviso(html) { const b = $("saveErr"); if (!b) return; if (!html) { b.hidden = true; return; } b.innerHTML = html; b.hidden = false; }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && pendentes.size) flushPend(); });

/* ================= sessão de estudo (lógica do template6) ================= */
function makeSession(ctx) {
  const st = { mode: null, Q: [], i: 0, hit: 0, done: false, missed: [], rest: [], streak: 0, best: 0, roundN: 0, retry: false, atmr: null };
  const sizeK = "pref:" + ctx.key + ":size", autoK = "pref:" + ctx.key + ":auto";
  let SIZE = PREF.has(sizeK) ? PREF.get(sizeK) : 15, AUTO = PREF.has(autoK) ? PREF.get(autoK) : true;
  const setP = (k, v) => { PREF.set(k, v); DB.setMeta(k, v).catch(() => {}); };
  const drawOpts = () => {
    $("opts").innerHTML = `<span>Rodada:</span>` + [10, 15, 25, 0].map(n => `<button class="${SIZE === n ? "on" : ""}" data-n="${n}">${n || "Tudo"}</button>`).join("") + `<span style="margin-left:8px">Acertou:</span><button class="${AUTO ? "on" : ""}" id="oAuto">${AUTO ? "avança sozinho" : "espera o toque"}</button>`;
    $("opts").querySelectorAll("[data-n]").forEach(b => b.onclick = () => { SIZE = +b.dataset.n; setP(sizeK, SIZE); drawOpts(); if (st.mode) start(st.mode); });
    $("oAuto").onclick = () => { AUTO = !AUTO; setP(autoK, AUTO); drawOpts(); };
  };
  const start = m => {
    st.mode = m; st.retry = false;
    ["mRev", "mNew", "mFree"].forEach(b => $(b) && $(b).classList.toggle("on", { rev: "mRev", new: "mNew", free: "mFree" }[m] === b));
    st.roundN = 1; begin(ctx.list(m));
  };
  const begin = L => { clearTimeout(st.atmr); const n = SIZE && L.length > SIZE ? SIZE : L.length; st.Q = L.slice(0, n); st.rest = L.slice(n); st.i = 0; st.hit = 0; st.missed = []; st.streak = 0; show(); };
  const parts = x => String(x).split(" | ");
  const clozeHTML = (d, fill, cls) => { const seg = d.s.split("___"); const f = fill ? parts(fill) : []; return seg.map((t, n) => esc(t).replace(/\n/g, "<br>") + (n < seg.length - 1 ? `<span class="blank ${cls || ""}">${f[n] !== undefined ? esc(f[n]) : "&nbsp;".repeat(12)}</span>` : "")).join(""); };
  const optHTML = o => parts(o).map(esc).join('<span class="sep">/</span>');
  const artLabel = d => {
    const M = MATS.get(d.m); if (d.ar === undefined || !M._hasArt) return ""; const A = M._arts.get(d.ar); if (!A) return ""; const r = String(d.ref || "");
    const where = d.pr >= 900 ? `${A.rotulo} · ${d.pk === "Anotações" ? "Anotação da apostila" : d.pk === "Súmulas" ? (/súmula/i.test(r) ? r : "Súmula") : d.pk === "Jurisprudência" ? "Jurisprudência (anotação da apostila)" : "Quadro resumido da apostila"}` : r === "lei" ? A.rotulo : `${A.rotulo}, ${r}`;
    return `<div class="artbox"><b>${esc(where)}</b> <span>· ${esc(A.titulo || "")}</span>${A.contexto ? `<small>Sobre o artigo: ${esc(A.contexto)}</small>` : ""}</div>`;
  };
  const pic = d => { const M = MATS.get(d.m); const src = d.img && M.imagens && M.imagens[d.img]; return src && /^data:image\//.test(src) ? `<figure class="pic"><img src="${esc(src)}" alt="Imagem da apostila"></figure>` : ""; };
  const label = d => { const M = MATS.get(d.m); const a = M._ass.get(d.t); const mo = M._mods.get(a ? a.modulo : ""); const tp = M._tipos.get(d.k) || { nomeCompleto: d.k };
    $("tTema").textContent = (ctx.multi ? M.nome + " · " : "") + `Mód. ${mo ? mo.id : "?"} · ${a ? a.nome : ""}`;
    $("tKind").innerHTML = `<span class="dot" style="background:${esc(tp.cor || "var(--ink)")}"></span>${esc(tp.nomeCompleto || tp.nome)}`; };
  const scoreTxt = () => `${st.hit} de ${Math.min(st.i + (st.done ? 1 : 0), st.Q.length)}` + (st.streak >= 3 ? ` · <span class="streak ${st.streak >= 5 ? "hot" : ""}">${st.streak} seguidas</span>` : "");
  const show = () => {
    clearTimeout(st.atmr); st.done = false; $("fb").hidden = true; $("bn").hidden = true; $("bank").hidden = true;
    $("meter").style.width = (st.Q.length ? st.i / st.Q.length * 100 : 0) + "%"; $("score").innerHTML = st.Q.length ? scoreTxt() : "";
    if (!st.Q.length) { $("tTema").textContent = ""; $("tKind").textContent = ""; $("count").textContent = "";
      const msg = st.mode === "rev" ? "Nenhuma revisão vence hoje neste filtro. Faça as lacunas novas ou um treino livre." : st.mode === "new" ? "Você já viu todas as lacunas deste filtro. Agora é seguir a revisão de cada dia." : "Nenhuma lacuna neste filtro.";
      $("body").innerHTML = `<p class="q">${msg}</p>`; return; }
    if (st.i >= st.Q.length) { end(); return; }
    const d = st.Q[st.i]; label(d);
    $("count").textContent = (st.retry ? "Repescagem · " : "") + `Lacuna ${st.i + 1} de ${st.Q.length}` + (st.rest.length ? ` · rodada ${st.roundN}` : "");
    const lvl = "Treino livre: não muda a agenda.";
    const two = d.s.split("___").length > 2;
    $("body").innerHTML = `${artLabel(d)}${pic(d)}<p class="q">${clozeHTML(d)}</p><p class="hintline">${two ? "Escolha o par que completa as duas lacunas, na ordem." : "Escolha a opção que completa a frase."} ${lvl}</p>`;
    const opts = S.shuffle([d.a].concat(d.o)); $("bank").innerHTML = opts.map((o, n) => `<button data-o="${esc(o)}"><b>${n + 1}.</b> ${optHTML(o)}</button>`).join(""); $("bank").hidden = false;
    $("bank").querySelectorAll("button").forEach(b => b.onclick = () => pick(b.dataset.o)); st.t0 = Date.now();
  };
  const pick = o => {
    if (st.done || st.i >= st.Q.length) return; st.done = true; const d = st.Q[st.i], good = o === d.a; const s = PR.get(d.uid);
    const r = { agenda: "Treino livre: sua agenda não muda." };
    if (good) { st.hit++; st.streak++; st.best = Math.max(st.best, st.streak); } else { st.streak = 0; st.missed.push(d); }
    registrarLivre(d, good, Date.now() - (st.t0 || Date.now()));
    $("bank").querySelectorAll("button").forEach(b => { b.disabled = true; if (b.dataset.o === d.a) b.classList.add("right"); else if (b.dataset.o === o) b.classList.add("wrong"); });
    $("body").innerHTML = `${artLabel(d)}${pic(d)}<p class="q">${clozeHTML(d, d.a, "good")}</p>` + (good ? "" : `<p class="hintline">Você marcou: <b>${parts(o).map(esc).join(" / ")}</b></p>`);
    $("v").textContent = good ? (st.streak >= 5 && st.streak % 5 === 0 ? `Acertou. ${st.streak} seguidas!` : "Acertou.") : "Errou."; $("v").className = "verdict " + (good ? "good" : "bad"); $("why").innerHTML = fmt(d.w);
    $("sched").innerHTML = esc(r.agenda) + (good && AUTO ? `<div class="auto" id="auto"><i></i></div>` : "");
    $("fb").hidden = false; $("bn").hidden = false; $("score").innerHTML = scoreTxt(); $("bn").focus({ preventScroll: true }); ctx.refresh();
    if (good && AUTO) { requestAnimationFrame(() => requestAnimationFrame(() => { const a = $("auto"); if (a) a.classList.add("run"); })); st.atmr = setTimeout(() => { if (st.done && st.Q[st.i] === d) next(); }, 1700); }
  };
  const next = () => { clearTimeout(st.atmr); st.i++; show(); };
  const end = () => {
    const pct = Math.round(st.hit / st.Q.length * 100);
    const rows = ctx.missedRows(st.missed);
    $("tTema").textContent = st.retry ? "Fim da repescagem" : "Fim da rodada"; $("tKind").textContent = ""; $("count").textContent = `${st.Q.length} de ${st.Q.length}`; $("meter").style.width = "100%"; $("bank").hidden = true;
    const btns = []; if (st.missed.length) btns.push(`<button id="eRetry">Refazer as ${st.missed.length} que errei</button>`);
    if (st.rest.length) btns.push(`<button class="main" id="eNext">Próxima rodada (faltam ${st.rest.length})</button>`);
    $("body").innerHTML = `<div class="sum"><p class="big">${st.hit}/${st.Q.length}</p><p class="q">${st.hit} de ${st.Q.length} certas${st.best >= 3 ? ` · melhor sequência: ${st.best}` : ""}.</p>${rows ? `<p class="why" style="margin-top:14px">${st.retry ? "Ainda errou (já estão marcadas para amanhã):" : "Onde você errou (já agendado para amanhã):"}</p>${rows}` : `<p class="why" style="margin-top:14px">Nenhum erro nesta rodada.</p>`}${btns.length ? `<div class="endb">${btns.join("")}</div>` : ""}</div>`;
    if ($("eRetry")) $("eRetry").onclick = () => { const L = S.shuffle(st.missed.slice()); const keep = st.rest; st.retry = true; clearTimeout(st.atmr); st.Q = L; st.rest = keep; st.i = 0; st.hit = 0; st.missed = []; st.streak = 0; show(); };
    if ($("eNext")) $("eNext").onclick = () => { st.retry = false; st.roundN++; const t = S.today(); const L = st.mode === "rev" ? st.rest.filter(d => { const s = PR.get(d.uid); return s && s[0] === "c" && s[2] <= t; }) : st.mode === "new" ? st.rest.filter(d => !PR.get(d.uid)) : st.rest; st.best = 0; begin(L); $("count").scrollIntoView({ behavior: "smooth", block: "start" }); };
  };
  $("bn").onclick = next;
  drawOpts();
  return { start, st, key: e => { if (!$("bank") || $("bank").hidden || st.done) return false; const b = $("bank").querySelectorAll("button")[+e - 1]; if (b) b.click(); return true; }, cancelAuto: () => clearTimeout(st.atmr), active: () => st.mode && st.Q.length && st.i < st.Q.length };
}
document.addEventListener("pointerdown", e => { if (SESSION && SESSION.st.atmr && !e.target.closest("#bn")) clearTimeout(SESSION.st.atmr); }, true);
document.addEventListener("keydown", e => { if (e.ctrlKey || e.metaKey || e.altKey || !SESSION) return; if (/^[1-4]$/.test(e.key)) SESSION.key(e.key); else if (e.key === "Enter" && $("bn") && !$("bn").hidden) { e.preventDefault(); $("bn").click(); } });

const STUDY_HTML = `
<div class="chips" id="kinds"></div>
<div class="opts" id="opts"></div>
<div class="bar"><span id="count"></span><span id="score"></span></div>
<div class="meter"><i id="meter"></i></div>
<div class="card" id="card">
<div class="tag"><span id="tTema"></span><span class="kind" id="tKind"></span></div>
<div id="body"></div>
<div class="fb" id="fb" hidden><p class="verdict" id="v"></p><p class="why" id="why"></p><p class="sched" id="sched"></p></div>
</div>
<div class="bank" id="bank" hidden></div>
<button class="nextbtn" id="bn" hidden>Continuar</button>
<p class="keys">Atalhos: 1 a 4 escolhem a opção, Enter continua. Ao acertar, a próxima lacuna vem sozinha (toque em qualquer lugar para segurar).</p>
<p class="foot">Treino livre do sistema anterior: as atividades antigas ficam pausadas. O que você faz aqui não altera memória, agenda nem progresso; as respostas só entram no registro de estudo.</p>`;
const STATS_HTML = `<p class="next">Treino livre: o que você fizer aqui não altera sua memória, sua agenda nem seu progresso.</p>`;
const MODES_HTML = `<div class="modes" style="grid-template-columns:1fr"><button id="mFree" class="on">Treino livre<small>todas, embaralhadas</small></button></div>`;
function fillStats() {}
const statLine = a => `<span><b>${a.n}</b> ${a.n === 1 ? "atividade" : "atividades"}</span>`;
const bar = a => "";

/* ================= tela de uma matéria ================= */
async function viewMateria(m) {
  const M = MATS.get(m); if (!M) return go({ v: "home" });
  const D = await cardsOf(m);
  const F = { kind: "all", mod: "all", tema: "all", art: "all", part: "all" };
  const SEQ = !!M.ordemSequencial;
  const agg = list => Object.assign(aggU(list.map(d => d.uid)), { er: 0, ok: 0, tot: 0, pct: null, due: 0 }); // treino livre: sem estatística de erros
  setTop(M.nome, true);
  $("view").innerHTML = `<div class="banner err" id="saveErr" hidden></div><div class="panel">${STATS_HTML}${MODES_HTML}</div><div class="panel"><div class="ph"><h2>Módulos</h2><span class="worst" id="worst" hidden></span></div><div class="mods" id="mods"></div></div>` + STUDY_HTML;
  const byKind = d => F.kind === "all" || d.k === F.kind;
  const inF = d => byKind(d) && (F.mod === "all" || modOf(d) === F.mod) && (F.tema === "all" || d.t === F.tema) && (F.art === "all" || d.ar === F.art) && (F.part === "all" || d.pk === F.part);
  const dueList = () => { const t = S.today(); return D.filter(d => { if (!inF(d)) return false; const s = PR.get(d.uid); return s && s[0] === "c" && s[2] <= t; }); };
  const newList = () => D.filter(d => inF(d) && !PR.get(d.uid));
  const kinds = [["all", "Todos", null]].concat((M.tipos || []).map(t => [t.id, t.nome, t.cor || "var(--ink)"]));
  const drawKinds = () => { $("kinds").innerHTML = kinds.map(k => `<button class="${k[0] === F.kind ? "on" : ""}" data-k="${esc(k[0])}">${k[2] ? `<span class="dot" style="background:${esc(k[2])}"></span>` : ""}${esc(k[1])}</button>`).join(""); $("kinds").querySelectorAll("button").forEach(b => b.onclick = () => { F.kind = b.dataset.k; drawKinds(); refresh(); if (sess.st.mode) sess.start(sess.st.mode); }); };
  const partsHTML = ai => { const L = D.filter(d => d.ar === ai && byKind(d)); const ks = []; L.forEach(d => { if (!ks.includes(d.pk)) ks.push(d.pk); }); if (ks.length < 2) return "";
    const A = M._arts.get(ai);
    return `<div class="parts"><p>Partes do ${esc(A.rotulo)}</p><button class="pt all ${F.part === "all" ? "on" : ""}" data-p="all">Artigo inteiro<small>${L.length} lacunas</small></button>` + ks.map(k => { const c = agg(L.filter(d => d.pk === k)); return `<button class="pt ${F.part === k ? "on" : ""}" data-p="${esc(k)}">${esc(k)}<small>${c.n}${c.due ? ` · ${c.due} hoje` : ""}</small></button>`; }).join("") + `</div>`; };
  const auto = () => sess.start("free");
  const drawMods = () => {
    const all = agg(D.filter(byKind));
    let h = `<button class="mod ${F.mod === "all" ? "on" : ""}" data-m="all"><span class="mn">Todos os módulos</span><span class="ms">${statLine(all)}</span>${bar(all)}</button>`;
    let worst = null;
    (M.modulos || []).forEach(Mo => {
      const L = D.filter(d => modOf(d) === Mo.id && byKind(d)); if (!L.length) return; const a = agg(L);
      if (a.tot >= 5 && (!worst || a.er / a.tot > worst.r)) worst = { m: Mo.id, r: a.er / a.tot };
      h += `<button class="mod ${Mo.id === F.mod ? "on" : ""}" data-m="${esc(Mo.id)}"><span class="mn">${esc(modName(M, Mo.id))}</span><span class="md">${esc(Mo.descricao || "")}</span><span class="ms">${statLine(a)}</span>${bar(a)}</button>`;
      if (Mo.id === F.mod) {
        const ts = M._assOrd.filter(T => T.modulo === Mo.id);
        h += `<div class="temas"><p>Matérias do ${esc("Módulo " + Mo.id)}</p><button class="tm ${F.tema === "all" ? "on" : ""}" data-t="all"><span>Todas as matérias do módulo</span><small>${a.n} lacunas</small></button>` +
          ts.map(T => { const b = agg(D.filter(d => d.t === T.id && byKind(d))); if (!b.n) return ""; let x = `<button class="tm ${T.id === F.tema ? "on" : ""}" data-t="${esc(T.id)}"><span>${esc(T.nome)}</span><small>${b.n} ${b.n === 1 ? "lacuna" : "lacunas"}${b.pct === null ? "" : ` · ${b.pct}%`}</small></button>`;
            const artsOf = M._artOrd.filter(A => A.assunto === T.id);
            if (M._hasArt && T.id === F.tema && artsOf.length === 1) x += partsHTML(artsOf[0].id);
            if (M._hasArt && T.id === F.tema && artsOf.length > 1) {
              x += `<div class="arts"><button class="ar ${F.art === "all" ? "on" : ""}" data-a="all"><span>Todos os artigos desta matéria</span><small>${b.n}</small></button>` + artsOf.map(A => { const c = agg(D.filter(d => d.ar === A.id && byKind(d))); if (!c.n) return ""; return `<button class="ar ${A.id === F.art ? "on" : ""}" data-a="${esc(A.id)}"><span><b>${esc(A.rotulo)}</b>${esc(A.titulo || "")}</span><small>${c.n}${c.due ? ` · ${c.due} hoje` : ""}</small></button>` + (A.id === F.art ? partsHTML(A.id) : ""); }).join("") + `</div>`;
            }
            return x; }).join("") + `</div>`;
      }
    });
    $("mods").innerHTML = h;
    $("worst").hidden = true;
    const jump = () => $("count").scrollIntoView({ behavior: "smooth", block: "start" });
    $("mods").querySelectorAll(".pt").forEach(b => b.onclick = () => { F.part = b.dataset.p; refresh(); auto(); jump(); });
    $("mods").querySelectorAll(".mod").forEach(b => b.onclick = () => { F.mod = b.dataset.m; F.tema = "all"; F.art = "all"; F.part = "all"; refresh(); auto(); });
    $("mods").querySelectorAll(".ar").forEach(b => b.onclick = () => { F.art = b.dataset.a; F.part = "all"; refresh(); auto(); jump(); });
    $("mods").querySelectorAll(".tm").forEach(b => b.onclick = () => { F.tema = b.dataset.t; F.art = "all"; F.part = "all"; refresh(); auto(); jump(); });
  };
  const refresh = () => {
    const where = F.mod === "all" ? "" : (F.tema === "all" ? ` (${modName(M, F.mod)})` : (F.art === "all" ? ` (${(M._ass.get(F.tema) || {}).nome})` : ` (${M._arts.get(F.art).rotulo} · ${M._arts.get(F.art).titulo || ""})`)) + (F.part === "all" ? "" : ` · ${F.part}`);
    fillStats(D.filter(inF), where); drawMods();
  };
  const missedRows = missed => { const byM = {}; missed.forEach(d => { const mo = modOf(d); (byM[mo] = byM[mo] || { n: 0, t: {} }).n++; byM[mo].t[d.t] = (byM[mo].t[d.t] || 0) + 1; });
    return Object.entries(byM).sort((a, b) => b[1].n - a[1].n).map(([mo, v]) => `<h3>${esc(modName(M, mo))}: ${v.n} ${v.n > 1 ? "erros" : "erro"}</h3><ul>` + Object.entries(v.t).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<li>${esc((M._ass.get(t) || {}).nome)}: ${n}</li>`).join("") + `</ul>`).join(""); };
  const sess = SESSION = makeSession({
    key: m, multi: false, refresh, missedRows,
    list: md => S.shuffle(D.filter(inF)),
  });
  const goM = md => { sess.start(md); $("count").scrollIntoView({ behavior: "smooth", block: "start" }); };
  $("mFree").onclick = () => goM("free");
  drawKinds(); refresh(); sess.start("free");
}

/* ================= revisão de várias matérias ================= */
async function viewMulti(ids, modo) {
  ids = ids.filter(m => MATS.has(m)); if (!ids.length) return go({ v: "home" });
  const all = (await Promise.all(ids.map(cardsOf))).flat();
  setTop(ids.length === MATS.size ? "Revisão geral" : `Revisão de ${plural(ids.length, "matéria", "matérias")}`, true);
  $("view").innerHTML = `<div class="banner err" id="saveErr" hidden></div><div class="panel">${STATS_HTML}${MODES_HTML}<p class="next">Matérias: ${ids.map(m => esc(MATS.get(m).nome)).join(" · ")}.</p></div>` + STUDY_HTML;
  $("kinds").hidden = true;
  const t0 = () => S.today();
  // cada matéria mantém o próprio critério de ordem (sequencial ou embaralhada); as matérias se alternam
  const perMat = (md) => ids.map(m => {
    const D = all.filter(d => d.m === m); const SEQ = !!MATS.get(m).ordemSequencial; const t = t0();
    if (md === "rev") { const L = D.filter(d => { const s = PR.get(d.uid); return s && s[0] === "c" && s[2] <= t; }); return SEQ ? L : S.shuffle(L); }
    const L = D.filter(d => !PR.get(d.uid)); return SEQ ? L : S.interleave(L);
  });
  const rr = lists => { const out = []; let any = true; const ls = lists.map(l => l.slice()); while (any) { any = false; for (const l of ls) if (l.length) { out.push(l.shift()); any = true; } } return out; };
  const refresh = () => fillStats(all, "");
  const missedRows = missed => { const byM = {}; missed.forEach(d => { (byM[d.m] = byM[d.m] || { n: 0, t: {} }).n++; byM[d.m].t[d.t] = (byM[d.m].t[d.t] || 0) + 1; });
    return Object.entries(byM).sort((a, b) => b[1].n - a[1].n).map(([m, v]) => `<h3>${esc(MATS.get(m).nome)}: ${v.n} ${v.n > 1 ? "erros" : "erro"}</h3><ul>` + Object.entries(v.t).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<li>${esc((MATS.get(m)._ass.get(t) || {}).nome)}: ${n}</li>`).join("") + `</ul>`).join(""); };
  const sess = SESSION = makeSession({ key: "multi", multi: true, refresh, missedRows, list: md => md === "free" ? S.shuffle(all.slice()) : rr(perMat(md)) });
  const goM = md => { sess.start(md); $("count").scrollIntoView({ behavior: "smooth", block: "start" }); };
  $("mFree").onclick = () => goM("free");
  refresh(); sess.start("free");
}

/* ================= início ================= */
const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
function banners(o = {}) {
  let h = "";
  if (UPD) h += `<div class="banner"><b>Atualização do aplicativo disponível${UPD.versao ? ` (versão ${esc(UPD.versao)})` : ""}.</b>${UPD.notas ? esc(UPD.notas) + " " : ""}Ela só entra quando você mandar. Seus dados não são apagados.<div class="hrow"><button id="updGo">Aplicar agora</button></div></div>`;
  if (isIOS() && !standalone()) h += `<div class="banner"><b>Instale na Tela de Início antes de importar.</b>No iPhone, o app instalado guarda os dados separados do Safari e fica protegido da limpeza automática do Safari (que apaga dados de sites sem uso por 7 dias). Toque em Compartilhar → “Adicionar à Tela de Início” e use sempre o ícone.</div>`;
  return o.backup === false ? h : h + bannerBackup();
}
function bannerBackup() {
  let h = "";
  const ult = PREF.get("ultimoBackup");
  const dias = ult ? Math.floor((Date.now() - new Date(ult).getTime()) / 86400000) : null;
  if (MATS.size && respostasDesdeBackup > 0 && (dias === null || dias >= 7)) h += `<div class="banner info"><b>Hora de fazer um backup.</b>${dias === null ? "Você ainda não fez nenhum backup." : `Último backup há ${dias} dias.`} ${plural(respostasDesdeBackup, "resposta nova", "respostas novas")} desde então. O progresso fica só neste aparelho.<div class="hrow"><button class="pri" id="bkGo">Fazer backup agora</button></div></div>`;
  return h;
}
function bindBanners() {
  if ($("updGo")) $("updGo").onclick = aplicarUpdate;
  if ($("bkGo")) $("bkGo").onclick = () => go({ v: "manage", open: "backup" });
}
function viewHome() { SESSION = null; setTop("Estudos TJ-SP", false); return viewInicio(H); }

/* ================= estatísticas ================= */
async function viewStats() {
  SESSION = null; setTop("Estatísticas", false);
  if (!MATS.size) { $("view").innerHTML = `<div class="box"><p>Importe as lacunas primeiro (Gerenciamento).</p></div>`; return; }
  const t = S.today();
  let rows = "", T = aggU([]);
  const totals = { n: 0, seen: 0, dom: 0, ok: 0, er: 0, due: 0 };
  for (const M of MATS.values()) { const a = aggU(ACTIVE.get(M.id) || []); ["n", "seen", "dom", "ok", "er", "due"].forEach(k => totals[k] += a[k]);
    rows += `<tr><td>${esc(M.nome)}</td><td class="n">${a.n}</td><td class="n">${a.seen}</td><td class="n">${a.dom}</td><td class="n">${a.pct === null ? "–" : a.pct + "%"}</td><td class="n">${a.due}</td></tr>`; }
  const tt = totals.ok + totals.er;
  rows += `<tr><th>Total</th><th class="n">${totals.n}</th><th class="n">${totals.seen}</th><th class="n">${totals.dom}</th><th class="n">${tt ? Math.round(totals.ok / tt * 100) + "%" : "–"}</th><th class="n">${totals.due}</th></tr>`;
  const fut = new Array(15).fill(0); let atras = 0;
  for (const set of ACTIVE.values()) for (const u of set) { const s = PR.get(u); if (!s || s[0] !== "c") continue; const k = s[2] - t; if (k < 0) atras++; else if (k < 15) fut[k]++; }
  const mx = Math.max(1, ...fut);
  const piores = [];
  for (const set of ACTIVE.values()) for (const u of set) { const s = PR.get(u); if (s && s[4] > 0) piores.push([u, s]); }
  piores.sort((a, b) => b[1][4] - a[1][4] || a[1][3] - b[1][3]);
  const top = piores.slice(0, 15);
  const txt = top.length ? await DB.getMany("lacunas", top.map(x => x[0])) : [];
  let novo = ""; let DD = null; try { DD = await EU.carregar(H); novo = await EU.viewEstat(H, DD); } catch (e) { novo = `<div class="box"><p>Não foi possível calcular as estatísticas novas.</p></div>`; }
  $("view").innerHTML = novo + `<div class="box"><h2>Sistema anterior (somente leitura)</h2><div class="cards">${[...MATS.values()].map(M => { const a = aggU(ACTIVE.get(M.id) || []); return `<p><b>${esc(M.nome)}</b><br>${a.n} lacunas · ${a.seen} vistas · ${a.dom} dominadas · acerto ${a.pct === null ? "–" : a.pct + "%"}</p>`; }).join("")}</div></div><div class="box" hidden><table class="rep"><tr><th>Matéria</th><th class="n">Lacunas</th><th class="n">Vistas</th><th class="n">Dominadas</th><th class="n">Acerto</th><th class="n">Hoje</th></tr>${rows}</table><p class="hint">Acerto = acertos ÷ (acertos + erros) de todas as respostas registradas.</p></div>
  <div class="box"><h2>Revisões dos próximos dias</h2><div class="bars">${fut.map((n, k) => `<div><span>${k === 0 ? "hoje" : k === 1 ? "amanhã" : diaBR(t + k)}</span><i style="width:${n / mx * 100}%"></i><b>${n + (k === 0 ? atras : 0)}</b></div>`).join("")}</div></div>
  <div class="box"><h2>Lacunas que você mais erra</h2>${top.length ? `<div class="list">${top.map((x, i) => { const L = txt[i]; return `<p><b class="er">${x[1][4]} ${x[1][4] === 1 ? "erro" : "erros"}</b> · ${x[1][3]} acertos · ${esc((MATS.get(x[0].split(":")[0]) || {}).nome)}<br>${L ? esc(L.enunciado.replace(/___/g, "____").slice(0, 180)) : esc(x[0])}</p>`; }).join("")}</div>` : `<p>Nenhum erro registrado.</p>`}</div>`;
  if (DD) EU.ligar(H, DD);
}

/* ================= gerenciamento ================= */
function pegarArquivos(multiple, cb) {
  const i = document.createElement("input"); i.type = "file"; i.accept = ".json,application/json,text/plain"; i.multiple = !!multiple; i.style.display = "none";
  i.onchange = async () => { const fs = [...(i.files || [])]; i.remove(); if (!fs.length) return; const out = [];
    for (const f of fs) { try { out.push({ nome: f.name, obj: X.parseJSON(await f.text()) }); } catch (e) { out.push({ nome: f.name, erro: e.message }); } }
    cb(out); };
  document.body.appendChild(i); i.click();
}
// Entrega um arquivo: Compartilhar (iPhone → Salvar em Arquivos) ou Baixar. Feito em dois toques porque o Safari exige toque direto para compartilhar.
function oferecer(el, nome, obj, depois) {
  const txt = JSON.stringify(obj);
  const file = new File([txt], nome, { type: "application/json" });
  const podeShare = navigator.canShare && navigator.canShare({ files: [file] });
  el.innerHTML = `<div class="banner info"><b>${esc(nome)}</b>${(txt.length / 1024).toFixed(0)} KB pronto. ${podeShare ? "No iPhone, toque em “Salvar / compartilhar” e escolha “Salvar em Arquivos” → iCloud Drive." : ""}<div class="hrow">${podeShare ? `<button class="pri" data-x="share">Salvar / compartilhar</button>` : ""}<button data-x="dl">Baixar</button></div><p class="hmsg" data-x="msg"></p></div>`;
  const msg = t => el.querySelector('[data-x="msg"]').textContent = t;
  const ok = () => { if (depois) depois(); };
  const s = el.querySelector('[data-x="share"]');
  if (s) s.onclick = async () => { try { await navigator.share({ files: [file], title: nome }); msg("Enviado. Confira se o arquivo apareceu na pasta escolhida."); ok(); } catch (e) { msg(e && e.name === "AbortError" ? "Cancelado." : "Não consegui compartilhar: use “Baixar”."); } };
  el.querySelector('[data-x="dl"]').onclick = () => { try { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = nome; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); msg("Download iniciado. No iPhone ele vai para Arquivos → Downloads."); ok(); } catch (e) { msg("Não consegui baixar aqui."); } };
}
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const listaCurta = (arr, f, max = 150) => arr.length ? `<div class="list">${arr.slice(0, max).map(f).join("")}${arr.length > max ? `<p>… e mais ${arr.length - max}.</p>` : ""}</div>` : "";
const vTxt = v => Array.isArray(v) ? `${v[0] === "d" ? "dominada" : `revisão, degrau ${v[1]}`}, próxima ${v[0] === "d" ? "–" : diaBR(v[2])}, ${v[3]} acertos / ${v[4]} erros` : esc(JSON.stringify(v)).slice(0, 80);
async function ocupado(btn, fn) { const box = btn && btn.closest(".box"); if (box) box.classList.add("busy"); try { return await fn(); } finally { if (box) box.classList.remove("busy"); } }
function erro(el, e) { el.innerHTML = `<div class="banner err"><b>Não foi possível concluir.</b>${esc(e && e.message || e).replace(/\n/g, "<br>")}</div>`; }

async function viewManage(open) {
  SESSION = null; setTop("Gerenciamento", false);
  const sec = (id, t, body) => `<details id="d_${id}" ${open === id ? "open" : ""}><summary>${t}</summary>${body}</details>`;
  const opts = [...MATS.values()].map(M => `<option value="${esc(M.id)}">${esc(M.nome)}</option>`).join("");
  queueMicrotask(() => { const r = $("d_ajustes"); if (r) bindAjustes(H, r, () => viewManage("ajustes")); });
  $("view").innerHTML = banners() + `<div class="box"><h2>Gerenciamento do sistema</h2><p class="hint">Tudo aqui acontece só neste aparelho. Antes de qualquer importação, correção ou restauração o app cria um ponto de recuperação automático.</p>
  ${sec("ajustes", "Aparência e estudo", ajustesHTML(H))}
  ${sec("armaz", "Armazenamento e funcionamento offline", `<div id="armazOut"><p>Verificando…</p></div><div class="hrow"><button id="btPersist">Pedir armazenamento persistente</button></div>`)}
  ${sec("lacunas", "Importar lacunas (banco JSON)", `<p>Escolha um ou mais arquivos do banco (por exemplo <span class="mono">penal.json</span>). Você vê um resumo antes de confirmar. Pode importar de novo o mesmo arquivo: nada é duplicado.</p><div class="hrow"><button class="pri" id="btLac">Escolher arquivos do banco</button></div><div id="lacOut"></div>`)}
  ${sec("hist", "Histórico de desempenho", `<p><b>Importar</b> históricos exportados dos artefatos antigos ou deste app (vários de uma vez). Progresso mais novo nunca é substituído por um mais antigo; quando não dá para saber qual vale, o app pergunta.</p><div class="hrow"><button class="pri" id="btHist">Escolher históricos</button></div><div id="histOut"></div>
    <p style="margin-top:14px"><b>Exportar</b> o histórico (só o progresso, sem as lacunas).</p><select id="selHist"><option value="">Todas as matérias</option>${opts}</select><div class="hrow"><button id="btHistEx">Preparar arquivo de histórico</button></div><div id="histExOut"></div>`)}
  ${sec("indice", "Índice das lacunas (para o Projeto do Claude)", `<p>Gera o <span class="mono">INDICE_LACUNAS.json</span> com o que existe hoje neste aparelho: matérias, módulos, assuntos, artigos, partes, contagens, próximos códigos livres e a lista resumida de cada lacuna (código, assunto, artigo, parte, tipo, resposta e frase). Serve para o Claude evitar lacunas repetidas sem abrir os bancos inteiros. Não contém seu progresso.</p><div class="hrow"><button class="pri" id="btIdx">Preparar índice</button></div><div id="idxOut"></div>`)}
  ${sec("backup", "Backup completo", `<p>O backup completo guarda matérias, atividades, atividades arquivadas, progresso, registros órfãos, preferências e os dados do sistema novo. Guarde no iCloud Drive e confira se o arquivo foi salvo.</p><div class="hrow"><button class="pri" id="btBk">Preparar backup completo</button></div><div id="bkOut"></div><p style="margin-top:14px"><b>Restaurar</b> um backup substitui todo o conteúdo atual (um ponto de recuperação é criado antes).</p><div class="hrow"><button id="btBkR">Escolher backup para restaurar</button></div><div id="bkROut"></div>`)}
  ${sec("corr", "Corrigir lacunas (JSON de correções)", `<p>Aplica um arquivo <span class="mono">tj-correcoes</span>: editar, adicionar, arquivar, restaurar ou excluir lacunas. O progresso de cada lacuna é preservado (na exclusão ele vai para os registros órfãos).</p><div class="hrow"><button class="pri" id="btCor">Escolher arquivo de correções</button></div><div id="corOut"></div>`)}
  ${sec("busca", "Procurar, arquivar ou excluir uma lacuna", `<select id="selBusca"><option value="">Todas as matérias</option>${opts}</select><input type="search" id="qBusca" placeholder="Texto ou código da lacuna"><div class="hrow"><button id="btBusca">Procurar</button><label style="display:flex;gap:6px;align-items:center;font-size:14px"><input type="checkbox" id="cbArq"> incluir arquivadas</label></div><div id="buscaOut"></div>`)}
  ${sec("rec", "Pontos de recuperação", `<p class="hint">Criados automaticamente antes de cada operação. Ficam os 5 mais recentes.</p><div id="recOut"></div>`)}
  ${sec("integ", "Verificar integridade", `<div class="hrow"><button class="pri" id="btInt">Verificar agora</button></div><div id="intOut"></div>`)}
  ${sec("orf", "Registros órfãos (histórico sem lacuna correspondente)", `<div id="orfOut"></div>`)}
  ${sec("upd", "Atualizações do aplicativo", `<div id="updOut"></div><div class="hrow"><button id="btUpd">Procurar atualização</button></div>`)}
  ${sec("log", "Registro de operações", `<div id="logOut"></div>`)}
  ${sec("reset", "Apagar o conteúdo deste aparelho", `<p>Remove matérias, lacunas, progresso, órfãos e os dados do sistema novo deste aparelho. Um ponto de recuperação é criado antes. Faça um backup completo primeiro.</p><input type="text" id="txReset" placeholder="Digite APAGAR para confirmar"><div class="hrow"><button class="dang" id="btReset">Apagar conteúdo</button></div><div id="resetOut"></div>`)}
  <p class="hint">Versão do app ${APP_VERSION} · banco local v${DB.DB_VERSION}</p></div>`;
  bindBanners();
  const lazy = { armaz: armazInfo, rec: recInfo, orf: orfInfo, upd: updInfo, log: logInfo };
  Object.entries(lazy).forEach(([k, f]) => { const d = $("d_" + k); d.addEventListener("toggle", () => { if (d.open) f(); }); if (d.open) f(); });
  $("btPersist").onclick = async () => { const r = navigator.storage && navigator.storage.persist ? await navigator.storage.persist().catch(() => false) : false; armazInfo(r); };
  $("btLac").onclick = () => pegarArquivos(true, fs => planLacunas(fs));
  $("btHist").onclick = () => pegarArquivos(true, fs => planHist(fs));
  $("btHistEx").onclick = e => ocupado(e.target, async () => { const m = $("selHist").value; const o = await X.exportarHistorico(m || null); const nome = `historico-${m || "todas"}-${stamp()}.json`; oferecer($("histExOut"), nome, o, m ? null : () => marcarBackup(false)); });
  $("btBk").onclick = e => ocupado(e.target, async () => { const o = await X.criarBackup(APP_VERSION); oferecer($("bkOut"), `backup-estudos-tj-${stamp()}.json`, o, () => marcarBackup(true)); });
  $("btIdx").onclick = e => ocupado(e.target, async () => { const o = await X.gerarIndice(APP_VERSION, S.partOf); oferecer($("idxOut"), "INDICE_LACUNAS.json", o); });
  $("btBkR").onclick = () => pegarArquivos(false, fs => planBackup(fs[0]));
  $("btCor").onclick = () => pegarArquivos(false, fs => planCor(fs[0]));
  $("btBusca").onclick = buscar; $("qBusca").onkeydown = e => { if (e.key === "Enter") buscar(); };
  $("btInt").onclick = e => ocupado(e.target, integ);
  $("btUpd").onclick = async () => { $("updOut").innerHTML = "<p>Procurando…</p>"; try { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); setTimeout(updInfo, 1500); } catch (e) { $("updOut").innerHTML = `<p>Não consegui procurar agora (sem internet?).</p>`; } };
  $("btReset").onclick = e => ocupado(e.target, async () => { if ($("txReset").value.trim() !== "APAGAR") { $("resetOut").innerHTML = `<p class="er">Digite APAGAR para confirmar.</p>`; return; } await X.apagarConteudo(); await loadAll(); $("resetOut").innerHTML = `<p class="ok">Conteúdo apagado. Se foi engano, use Pontos de recuperação.</p>`; });
}
async function marcarBackup(completo) { const v = new Date().toISOString(); respostasDesdeBackup = 0; PREF.set("ultimoBackup", v); await DB.run(["meta"], t => { t.put("meta", { k: "ultimoBackup", v }); t.put("meta", { k: "respostasDesdeBackup", v: 0 }); if (completo) t.put("meta", { k: "ultimoBackupCompleto", v }); }).catch(() => {}); }
async function armazInfo(pedido) {
  const el = $("armazOut"); if (!el) return;
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const per = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => null) : null;
  const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
  const mb = b => (b / 1048576).toFixed(1) + " MB";
  el.innerHTML = `<table class="rep"><tr><td>Modo</td><td>${standalone() ? '<span class="ok">App instalado na Tela de Início</span>' : isIOS() ? '<span class="er">Aberto no Safari (instale na Tela de Início)</span>' : "Navegador"}</td></tr>
  <tr><td>Funciona offline</td><td>${sw ? `<span class="ok">Sim</span>${SW_INFO ? ` · ${SW_INFO.arquivos} arquivos guardados (v${esc(SW_INFO.versao)})` : ""}` : '<span class="er">Ainda não (abra de novo com internet)</span>'}</td></tr>
  <tr><td>Armazenamento persistente</td><td>${per === true ? '<span class="ok">Concedido</span>' : per === false ? `Não concedido${pedido === false ? " (o navegador decide sozinho; no iPhone, usar o app instalado ajuda)" : ""}` : "Não informado por este navegador"}</td></tr>
  <tr><td>Espaço usado</td><td>${est ? `${mb(est.usage || 0)} de ${mb(est.quota || 0)} disponíveis` : "Não informado"}</td></tr>
  <tr><td>Último backup completo</td><td>${PREF.get("ultimoBackupCompleto") ? dataBR(PREF.get("ultimoBackupCompleto")) : "nunca"}</td></tr></table>`;
}
async function planLacunas(fs) {
  const out = $("lacOut"); out.innerHTML = "<p>Lendo…</p>";
  const planos = [];
  let h = "";
  for (const f of fs) {
    if (f.erro) { h += `<div class="banner err"><b>${esc(f.nome)}</b>${esc(f.erro)}</div>`; continue; }
    try { const p = await X.planejarLacunas(f.obj, f.nome); planos.push(p); } catch (e) { h += `<div class="banner err"><b>${esc(f.nome)}</b>${esc(e.message).replace(/\n/g, "<br>")}</div>`; }
  }
  planos.forEach((p, pi) => {
    h += `<h3>${esc(p.arquivo)}</h3>`;
    for (const P of Object.values(p.porMateria)) {
      h += `<table class="rep"><tr><th colspan="2">${esc(P.nome)} ${P.nova ? "(matéria nova)" : ""}</th></tr><tr><td>Lacunas novas</td><td class="n">${P.novas.length}</td></tr><tr><td>Já existentes e iguais</td><td class="n">${P.iguais}</td></tr><tr><td>Já existentes com conteúdo diferente</td><td class="n">${P.alteradas.length}</td></tr><tr><td>Arquivadas neste aparelho</td><td class="n">${P.arquivadasNoAparelho.length}</td></tr><tr><td>No aparelho mas não neste arquivo</td><td class="n">${P.ausentes.length}</td></tr><tr><td>Possíveis duplicatas (mesmo enunciado, código diferente)</td><td class="n">${P.possiveisDuplicatas.length}</td></tr></table>`;
      if (P.alteradas.length) h += `<p><b>Conteúdo diferente</b> (escolha por lacuna; padrão: usar a do arquivo):</p>` + listaCurta(P.alteradas, (a, i) => `<div class="cf">${esc(a.nova.enunciado.slice(0, 140))}<br><span class="hint">Muda: ${esc(a.campos.join(", "))}</span><div class="hrow"><button data-alt="${pi}|${esc(P.id)}|${i}|arquivo" class="${a.usar === "arquivo" ? "on" : ""}">Usar do arquivo</button><button data-alt="${pi}|${esc(P.id)}|${i}|aparelho" class="${a.usar === "aparelho" ? "on" : ""}">Manter a do aparelho</button></div></div>`, 60);
      if (P.arquivadasNoAparelho.length) h += `<p><label><input type="checkbox" data-rest="${pi}|${esc(P.id)}"> Restaurar as ${P.arquivadasNoAparelho.length} lacunas que você tinha arquivado</label></p>`;
      if (P.ausentes.length) h += `<p>Lacunas que estão no aparelho e não estão neste arquivo: <select data-aus="${pi}|${esc(P.id)}"><option value="manter">manter ativas</option><option value="arquivar">arquivar (progresso preservado)</option></select></p>`;
      if (P.possiveisDuplicatas.length) h += `<p class="hint">Possíveis duplicatas (serão importadas; arquive depois se for o caso):</p>` + listaCurta(P.possiveisDuplicatas, x => `<p>${esc(x.nova.enunciado.slice(0, 120))}<br>resposta nova: <b>${esc(x.nova.resposta)}</b> · existente: <b>${esc(x.existente.resposta)}</b></p>`, 40);
    }
    if (p.invalidas.length) h += `<div class="banner err"><b>${p.invalidas.length} lacunas com erro não serão importadas:</b></div>` + listaCurta(p.invalidas, x => `<p><span class="mono">${esc(x.materia)}:${esc(x.id)}</span> — ${esc(x.erros.join("; "))}</p>`);
    if (p.duplicadasNoArquivo.length) h += `<p class="er">${p.duplicadasNoArquivo.length} lacunas aparecem repetidas no arquivo; só a primeira será usada.</p>`;
    if (p.ops.length) h += `<p><b>Operações do arquivo</b> (${p.ops.length - p.opsComErro} de ${p.ops.length} válidas; aplicadas juntas com a importação):</p>` + listaCurta(p.ops, x => `<p class="${x.erros.length ? "er" : ""}"><b>${esc(x.op || "?")}</b> <span class="mono">${esc(x.materia || "")}:${esc(x.id || "")}</span> ${x.erros.length ? "— " + esc(x.erros.join("; ")) : x.op === "editar" ? "— muda " + esc(x.campos.join(", ") || "nada") : x.antes ? "— " + esc(String(x.antes.enunciado || "").slice(0, 120)) : ""}</p>`, 300);
    if (p.opsComErro) h += `<div class="banner err"><b>Há operações com erro: este arquivo não pode ser importado.</b>Nada será gravado até o arquivo ser corrigido.</div>`;
    if (X.exigeBackup(p) && !p.backupHoje) h += `<div class="banner err"><b>Faça um backup completo hoje antes desta importação.</b>Ela traz atividades do sistema novo ou arquiva atividades. Vá em Gerenciamento › Backup completo, salve o arquivo e confira se ele apareceu em Arquivos/iCloud. Depois escolha este arquivo de novo.</div>`;
  });
  const bloqueado = planos.some(p => p.opsComErro || (X.exigeBackup(p) && !p.backupHoje));
  if (planos.length && !bloqueado) h += `<div class="hrow"><button class="pri" id="lacGo">Confirmar importação</button><button id="lacNo">Cancelar</button></div>`;
  out.innerHTML = h || "<p>Nada a importar.</p>";
  out.querySelectorAll("[data-alt]").forEach(b => b.onclick = () => { const [pi, m, i, v] = b.dataset.alt.split("|"); planos[+pi].porMateria[m].alteradas[+i].usar = v; b.parentNode.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)); });
  out.querySelectorAll("[data-rest]").forEach(c => c.onchange = () => { const [pi, m] = c.dataset.rest.split("|"); planos[+pi].porMateria[m].arquivadasNoAparelho.forEach(a => a.restaurar = c.checked); });
  out.querySelectorAll("[data-aus]").forEach(s => s.onchange = () => { const [pi, m] = s.dataset.aus.split("|"); planos[+pi].porMateria[m].acaoAusentes = s.value; });
  if ($("lacNo")) $("lacNo").onclick = () => out.innerHTML = "";
  if ($("lacGo")) $("lacGo").onclick = e => ocupado(e.target, async () => {
    let r = "";
    for (const p of planos) { try { const x = await X.aplicarLacunas(p); r += `<p class="ok">${esc(p.arquivo)}: ${x.novas} novas, ${x.atualizadas} atualizadas, ${x.restauradas} restauradas, ${x.arquivadas} arquivadas${x.progressoAliases ? `, ${x.progressoAliases} progressos migrados de códigos antigos` : ""}${x.orfaosResolvidos ? `, ${x.orfaosResolvidos} registros órfãos reencontrados` : ""}${x.orfaosEmConflito ? `, <span class="er">${x.orfaosEmConflito} órfãos em conflito (resolva em Registros órfãos)</span>` : ""}${x.opEditadas + x.opArquivadas + x.opRestauradas ? `; operações: ${x.opEditadas} editadas, ${x.opArquivadas} arquivadas, ${x.opRestauradas} restauradas` : ""}.</p>`; } catch (e) { r += `<p class="er">${esc(p.arquivo)}: nada foi gravado — ${esc(e.message)}</p>`; } }
    await loadAll(); pedirPersist(); out.innerHTML = r;
  });
}
async function planHist(fs) {
  const out = $("histOut"); out.innerHTML = "<p>Lendo…</p>";
  const planos = []; let h = "";
  for (const f of fs) {
    if (f.erro) { h += `<div class="banner err"><b>${esc(f.nome)}</b>${esc(f.erro)}</div>`; continue; }
    try { planos.push(await X.planejarHistorico(f.obj, f.nome)); } catch (e) { h += `<div class="banner err"><b>${esc(f.nome)}</b>${esc(e.message)}</div>`; }
  }
  planos.forEach((p, pi) => p.grupos.forEach((g, gi) => {
    h += `<table class="rep"><tr><th colspan="2">${esc(p.arquivo)} → ${esc(g.nome || "?")}${g.exportado ? ` · exportado em ${esc(dataBR(g.exportado))}` : ""}</th></tr>
    ${g.semMateria ? `<tr><td colspan="2" class="er">Matéria não encontrada neste aparelho (importe o banco dessa matéria). Os registros ficam guardados como órfãos e são reaproveitados quando o banco for importado.</td></tr>` : ""}
    <tr><td>Novos (serão importados)</td><td class="n">${g.importar.length}</td></tr><tr><td>Mais novos que os do aparelho (substituem)</td><td class="n">${g.atualizar.length}</td></tr><tr><td>Já existentes e iguais</td><td class="n">${g.iguais}</td></tr><tr><td>Mais antigos que os do aparelho (mantido o do aparelho)</td><td class="n">${g.antigos.length}</td></tr><tr><td>Conflitos (você escolhe)</td><td class="n">${g.conflitos.length}</td></tr><tr><td>Sem correspondência (guardados como órfãos)</td><td class="n">${g.semCorrespondencia.length}</td></tr><tr><td>Inconsistentes (guardados como órfãos)</td><td class="n">${g.inconsistentes.length}</td></tr></table>`;
    if (g.conflitos.length) h += `<p><b>Conflitos:</b> o aparelho e o arquivo têm respostas que o outro não tem.</p><div class="hrow"><button data-call="${pi}|${gi}|aparelho">Todos: manter o do aparelho</button><button data-call="${pi}|${gi}|arquivo">Todos: usar o do arquivo</button></div>` + listaCurta(g.conflitos, (c, ci) => `<div class="cf"><span class="mono">${esc(c.id)}</span><br>Aparelho: ${vTxt(c.local)}<br>Arquivo: ${vTxt(c.v)}<div class="hrow"><button data-cf="${pi}|${gi}|${ci}|aparelho">Manter aparelho</button><button data-cf="${pi}|${gi}|${ci}|arquivo">Usar arquivo</button></div></div>`, 300);
  }));
  if (planos.length) h += `<div class="hrow"><button class="pri" id="hiGo">Confirmar importação</button><button id="hiNo">Cancelar</button></div><p class="hmsg" id="hiMsg"></p>`;
  out.innerHTML = h || "<p>Nada a importar.</p>";
  const mark = () => out.querySelectorAll("[data-cf]").forEach(b => { const [pi, gi, ci, v] = b.dataset.cf.split("|"); b.classList.toggle("on", planos[+pi].grupos[+gi].conflitos[+ci].escolha === v); });
  out.querySelectorAll("[data-cf]").forEach(b => b.onclick = () => { const [pi, gi, ci, v] = b.dataset.cf.split("|"); planos[+pi].grupos[+gi].conflitos[+ci].escolha = v; mark(); });
  out.querySelectorAll("[data-call]").forEach(b => b.onclick = () => { const [pi, gi, v] = b.dataset.call.split("|"); planos[+pi].grupos[+gi].conflitos.forEach(c => c.escolha = v); mark(); });
  if ($("hiNo")) $("hiNo").onclick = () => out.innerHTML = "";
  if ($("hiGo")) $("hiGo").onclick = e => ocupado(e.target, async () => {
    const pend = planos.reduce((n, p) => n + X.conflitosPendentes(p), 0);
    if (pend) { $("hiMsg").innerHTML = `<span class="er">Falta escolher ${plural(pend, "conflito", "conflitos")}.</span>`; return; }
    let r = "";
    for (const p of planos) { try { const x = await X.aplicarHistorico(p); r += `<p class="ok">${esc(p.arquivo)}: ${x.importados} importados, ${x.atualizados} atualizados, ${x.conflitosArquivo + x.conflitosAparelho} conflitos resolvidos, ${x.orfaos} órfãos e ${x.inconsistentes} inconsistentes guardados.</p>`; } catch (e) { r += `<p class="er">${esc(p.arquivo)}: nada foi gravado — ${esc(e.message)}</p>`; } }
    await loadAll(); out.innerHTML = r;
  });
}
async function planBackup(f) {
  const out = $("bkROut"); if (!f) return; if (f.erro) return erro(out, f.erro);
  let p; try { p = X.planejarBackup(f.obj); } catch (e) { return erro(out, e); }
  const c = p.contagem;
  const novos = p.versaoFormato === 2 ? null : await X.dadosNovosNoAparelho();
  const avisoV1 = novos && novos.total ? `<div class="banner err"><b>Este backup é do formato antigo e não tem os dados do sistema novo.</b>Restaurar apaga o que o sistema novo guardou neste aparelho (memória, respostas, datas de estudo, marcadas, sinalizações e preferências novas). Um ponto de recuperação é criado antes.<p><label><input type="checkbox" id="bkV1ok"> Entendi e quero substituir também os dados do sistema novo</label></p></div>` : "";
  out.innerHTML = `<table class="rep"><tr><th colspan="2">${esc(f.nome)} · criado em ${esc(dataBR(p.criadoEm))} (app ${esc(p.appVersao || "?")})</th></tr><tr><td>Matérias</td><td class="n">${c.materias}</td></tr><tr><td>Lacunas</td><td class="n">${c.lacunas}</td></tr><tr><td>Arquivadas</td><td class="n">${c.arquivadas}</td></tr><tr><td>Progresso</td><td class="n">${c.progresso}</td></tr><tr><td>Órfãos</td><td class="n">${c.orfaos}</td></tr></table>` +
    (p.erros.length ? `<div class="banner err"><b>O backup tem ${p.erros.length} registros inválidos. A restauração foi bloqueada.</b></div>` + listaCurta(p.erros, x => `<p>${esc(x)}</p>`) : `${avisoV1}<p>Restaurar substitui todo o conteúdo atual. Se quiser só juntar o progresso, use “Importar históricos” com este mesmo arquivo.</p><div class="hrow"><button class="dang" id="bkGoR">Restaurar este backup</button><button id="bkNoR">Cancelar</button></div>`);
  if ($("bkNoR")) $("bkNoR").onclick = () => out.innerHTML = "";
  if ($("bkGoR")) $("bkGoR").onclick = e => ocupado(e.target, async () => { try { if ($("bkV1ok") && !$("bkV1ok").checked) throw new Error("Marque a confirmação acima para substituir os dados do sistema novo."); await X.restaurarBackup(p, { substituirNovos: !!($("bkV1ok") && $("bkV1ok").checked) }); await loadAll(); out.innerHTML = `<p class="ok">Backup restaurado.</p>`; } catch (e) { erro(out, e); } });
}
async function planCor(f) {
  const out = $("corOut"); if (!f) return; if (f.erro) return erro(out, f.erro);
  let p; try { p = await X.planejarCorrecoes(f.obj, f.nome); } catch (e) { return erro(out, e); }
  const d = x => x ? esc(String(x).slice(0, 160)) : "";
  out.innerHTML = `<p><b>${esc(f.nome)}</b>${p.descricao ? " — " + esc(p.descricao) : ""}: ${p.validas} de ${p.ops.length} operações válidas.</p>` + listaCurta(p.ops, x => `<p class="${x.erros.length ? "er" : ""}"><b>${esc(x.op)}</b> ${esc(x.materia)}:${esc(x.id || "")} ${x.erros.length ? "— " + esc(x.erros.join("; ")) : x.op === "editar" ? `— muda ${esc(x.campos.join(", ") || "nada")}<br><span class="hint">antes:</span> ${d(x.antes.enunciado)}<br><span class="hint">depois:</span> ${d(x.depois.enunciado)}` : x.antes ? "— " + d(x.antes.enunciado) : x.depois && x.depois.enunciado ? "— " + d(x.depois.enunciado) : ""}</p>`, 300) +
    (p.validas ? `<div class="hrow"><button class="pri" id="coGo">Aplicar ${p.validas} operações válidas</button><button id="coNo">Cancelar</button></div>` : "");
  if ($("coNo")) $("coNo").onclick = () => out.innerHTML = "";
  if ($("coGo")) $("coGo").onclick = e => ocupado(e.target, async () => { try { const r = await X.aplicarCorrecoes(p); await loadAll(); out.innerHTML = `<p class="ok">Aplicado: ${r.editadas} editadas, ${r.adicionadas} adicionadas, ${r.arquivadas} arquivadas, ${r.restauradas} restauradas, ${r.excluidas} excluídas${r.progressoGuardado ? ` (${r.progressoGuardado} progressos guardados como órfãos)` : ""}${r.materias ? `, ${r.materias} matérias atualizadas` : ""}.</p>`; } catch (e) { erro(out, e); } });
}
async function buscar() {
  const out = $("buscaOut"); const q = $("qBusca").value.trim().toLowerCase(); const m = $("selBusca").value; if (q.length < 2) { out.innerHTML = `<p class="hint">Digite pelo menos 2 letras.</p>`; return; }
  const fonte = async st => m ? DB.getAll(st, "materia", m) : DB.getAll(st);
  const L = (await fonte("lacunas")).map(x => [x, "ativa"]).concat($("cbArq").checked ? (await fonte("arquivadas")).map(x => [x, "arquivada"]) : []);
  const R = L.filter(([x]) => x.id === q || x.enunciado.toLowerCase().includes(q) || x.resposta.toLowerCase().includes(q)).slice(0, 40);
  out.innerHTML = R.length ? R.map(([x, s]) => `<div class="cf"><span class="mono">${esc(x.materia)}:${esc(x.id)}</span> · ${s}${PR.get(x.uid) ? ` · ${vTxt(PR.get(x.uid))}` : ""}<br>${esc(x.enunciado.slice(0, 200))}<br>Resposta: <b>${esc(x.resposta)}</b><div class="hrow">${s === "ativa" ? `<button data-op="arquivar" data-u="${esc(x.uid)}">Arquivar</button>` : `<button data-op="restaurar" data-u="${esc(x.uid)}">Restaurar</button>`}<button class="dang" data-op="excluir" data-u="${esc(x.uid)}">Excluir</button></div></div>`).join("") : "<p>Nada encontrado.</p>";
  out.querySelectorAll("[data-op]").forEach(b => b.onclick = async () => {
    const [mm, id] = [b.dataset.u.split(":")[0], b.dataset.u.split(":")[1]];
    if (b.dataset.op === "excluir" && !confirm("Excluir esta lacuna? O progresso dela fica guardado nos registros órfãos e há ponto de recuperação.")) return;
    try { await X.acaoLacuna(b.dataset.op, mm, id); await loadAll(); buscar(); } catch (e) { erro(out, e); }
  });
}
async function recInfo() {
  const el = $("recOut"); const L = await X.listarRecuperacao();
  el.innerHTML = L.length ? L.map(r => `<div class="cf"><b>${esc(dataBR(r.criadoEm))}</b> — ${esc(r.motivo)}<br><span class="hint">${r.escopo === "tudo" ? "tudo" : esc((r.materias || []).join(", "))} · ${r.soProgresso ? "só progresso" : r.n_lac + " lacunas"} · ${r.n_prog} progressos</span><div class="hrow"><button data-rn="${r.n}">Voltar a este ponto</button></div></div>`).join("") : "<p>Nenhum ponto ainda.</p>";
  el.querySelectorAll("[data-rn]").forEach(b => b.onclick = () => ocupado(b, async () => { let av; try { av = await X.avaliarPonto(+b.dataset.rn); } catch (e) { return erro(el, e); } if (!confirm("Voltar a este ponto? O estado atual vira um novo ponto de recuperação." + (av.novos ? `\n\nAtenção: este ponto é anterior ao sistema novo. Voltar retira ${av.novos} registro(s) do sistema novo (memória, respostas, datas de estudo, marcadas ou sinalizações), que ficam guardados no novo ponto e voltam se você desfizer.` : ""))) return; try { await X.restaurarPonto(+b.dataset.rn, { substituirNovos: !!av.novos }); await loadAll(); recInfo(); } catch (e) { erro(el, e); } }));
}
async function integ() {
  const el = $("intOut"); const r = await X.verificarIntegridade(); const c = r.contagem;
  el.innerHTML = `<table class="rep"><tr><td>Matérias</td><td class="n">${c.materias}</td></tr><tr><td>Lacunas ativas</td><td class="n">${c.lacunas}</td></tr><tr><td>Arquivadas</td><td class="n">${c.arquivadas}</td></tr><tr><td>Progresso</td><td class="n">${c.progresso}</td></tr><tr><td>Órfãos</td><td class="n">${c.orfaos}</td></tr></table>` +
    (r.problemas.length ? `<p class="er">${plural(r.problemas.length, "problema encontrado", "problemas encontrados")}:</p>` + listaCurta(r.problemas, x => `<p>${esc(x.txt)}</p>`) + (r.semLacuna.length ? `<div class="hrow"><button id="btOrfz">Guardar os ${r.semLacuna.length} progressos sem lacuna como órfãos</button></div>` : "") : `<p class="ok">Nenhum problema encontrado.</p>`);
  if ($("btOrfz")) $("btOrfz").onclick = e => ocupado(e.target, async () => { await X.orfanizarSemLacuna(r.semLacuna); await loadAll(); integ(); });
}
async function orfInfo() {
  const el = $("orfOut"); const L = await DB.getAll("orfaos");
  const by = {}; L.forEach(o => { const k = (o.materia ? (MATS.get(o.materia) || {}).nome || o.materia : (o.app || "sem matéria")) + " — " + o.motivo; by[k] = (by[k] || 0) + 1; });
  const cf = L.filter(o => o.motivo === "conflito");
  el.innerHTML = `<p class="hint">Registros de histórico que não bateram com nenhuma lacuna (por exemplo, de uma versão antiga de um artefato, ou importados antes do banco). Nada é descartado: eles voltam sozinhos quando a lacuna aparecer.</p>` +
    (L.length ? `<table class="rep">${Object.entries(by).map(([k, n]) => `<tr><td>${esc(k)}</td><td class="n">${n}</td></tr>`).join("")}</table><div class="hrow"><button id="btRec">Tentar associar de novo</button></div>` : "<p>Nenhum registro órfão.</p>") +
    (cf.length ? `<p><b>Conflitos a resolver:</b></p>` + listaCurta(cf, o => `<div class="cf"><span class="mono">${esc(o.materia)}:${esc(o.idNovo || o.id)}</span><br>Aparelho: ${vTxt(PR.get(o.materia + ":" + (o.idNovo || o.id)))}<br>Arquivo: ${vTxt(o.v)}<div class="hrow"><button data-on="${o.n}" data-e="aparelho">Manter aparelho</button><button data-on="${o.n}" data-e="arquivo">Usar arquivo</button></div></div>`) : "") + `<p id="orfMsg"></p>`;
  if ($("btRec")) $("btRec").onclick = e => ocupado(e.target, async () => { const r = await X.reconciliarOrfaos(); await loadAll(); await orfInfo(); $("orfMsg").textContent = `${r.resolvidos} associados, ${r.conflitos} em conflito.`; });
  el.querySelectorAll("[data-on]").forEach(b => b.onclick = () => ocupado(b, async () => { await X.resolverOrfaoConflito(+b.dataset.on, b.dataset.e); await loadAll(); orfInfo(); }));
}
async function updInfo() {
  const el = $("updOut"); if (!el) return;
  el.innerHTML = `<p>Versão em uso: <b>${APP_VERSION}</b>${SW_INFO ? ` · arquivos offline v${esc(SW_INFO.versao)}` : ""}.</p>` + (UPD ? `<div class="banner"><b>Nova versão pronta${UPD.versao ? ` (${esc(UPD.versao)})` : ""}.</b>${esc(UPD.notas || "")}<div class="hrow"><button id="updGo2">Aplicar agora</button></div></div>` : `<p class="hint">Nenhuma atualização esperando. O app procura sozinho ao abrir com internet.</p>`);
  if ($("updGo2")) $("updGo2").onclick = aplicarUpdate;
}
async function logInfo() { const L = (await DB.getAll("registro")).slice(-40).reverse(); $("logOut").innerHTML = L.length ? listaCurta(L, r => `<p><b>${esc(dataBR(r.quando))}</b> · ${esc(r.tipo)}<br><span class="mono">${esc(JSON.stringify(r.resumo)).slice(0, 300)}</span></p>`) : "<p>Nenhuma operação ainda.</p>"; }
async function pedirPersist() { try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) {} }

/* ---- treino livre das atividades antigas: só registra no log (não altera progresso, memória nem agenda) ---- */
async function registrarLivre(d, good, ms) {
  const row = { u: d.uid, k: d.m + "#" + d.id, t: Date.now(), d: S.today(), r: good ? "acerto" : "erro", c: good ? 1 : 0, ms: Math.min(Math.max(ms, 0), 120000), msc: 0, md: "livre", s: "anterior" };
  respostasDesdeBackup++;
  try { await DB.run(["respostas", "meta"], t => { t.add("respostas", row); t.put("meta", { k: "respostasDesdeBackup", v: respostasDesdeBackup }); }); aviso(null); }
  catch (e) { aviso(`<b>Não consegui registrar a resposta neste aparelho.</b>${esc(e.message || e)}`); }
}

/* ---- aparência e preferências ---- */
function aplicarAparencia() {
  const r = document.documentElement, t = PREF.get("pref:tema");
  if (t === "claro" || t === "escuro") r.dataset.tema = t; else delete r.dataset.tema;
  r.style.setProperty("--fs", String(PREF.get("pref:fs") || 1));
}
function setPref(k, v) { PREF.set(k, v); DB.setMeta(k, v).catch(() => {}); if (k === "pref:tema" || k === "pref:fs") aplicarAparencia(); }

/* ---- ligação com os módulos da 4.4 (início, plano, quiz) ---- */
const H = {
  $, esc, fmt, MATS, PREF, G2N, FS: FS_OPCOES, get ACTIVE() { return ACTIVE; },
  go: r => go(r), banners: o => banners(o), bannerBackup: () => bannerBackup(), bindBanners: () => bindBanners(), setPref, aviso: h => aviso(h),
  limite: () => { const d = diaDeISO(PREF.get("pref:prova") || ""); return d == null ? null : d - 1; }, // véspera da prova
  nMateriasG2: () => [...G2N.values()].filter(n => n > 0).length || 1,
  respostaGravada: () => { respostasDesdeBackup++; DB.setMeta("respostasDesdeBackup", respostasDesdeBackup).catch(() => {}); },
  sair: () => go({ v: "home" }), sessaoEncerrada: () => {},
  iniciarSessao: cfg => QZ.iniciar(cfg), retomarSessao: snap => QZ.retomarSessao(snap)
};
const QZ = criarQuiz(H);

/* ================= navegação ================= */
function setTop(t, back) { $("ttl").textContent = t; $("back").hidden = !back; document.title = t === "Estudos TJ-SP" ? t : t + " · Estudos TJ"; }
async function go(r) {
  if (SESSION) SESSION.cancelAuto();
  if (QZ.ativa) QZ.fechar();
  route = r; window.scrollTo(0, 0);
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.v === (r.v === "mat" || r.v === "multi" ? "home" : r.v)));
  try {
    if (r.v === "home") await viewHome(); else if (r.v === "plano") { SESSION = null; setTop("Plano", false); await viewPlano(H); try { await EU.planoCobertura(H); } catch (e) {} } else if (r.v === "mat") await viewMateria(r.m); else if (r.v === "multi") await viewMulti(r.ids, r.modo);
    else if (r.v === "stats") await viewStats(); else if (r.v === "manage") await viewManage(r.open);
  } catch (e) { $("view").innerHTML = `<div class="banner err"><b>Erro ao abrir esta tela.</b>${esc(e && e.message || e)}</div>`; console.error(e); }
  if (route === r) window.scrollTo(0, 0);
}
function netInfo() { const n = $("net"); n.textContent = navigator.onLine ? "online" : "offline"; n.classList.toggle("off", !navigator.onLine); }

/* ================= atualização do app (service worker) ================= */
let aplicando = false;
async function aplicarUpdate() {
  if (!UPD || !UPD.w) return;
  if ((QZ.ativa || (SESSION && SESSION.active())) && !confirm("Você está no meio de uma sessão. As respostas dadas já estão salvas. Aplicar a atualização agora?")) return;
  aplicando = true; UPD.w.postMessage({ tipo: "aplicar" });
  setTimeout(() => { if (aplicando) location.reload(); }, 4000);
}
async function swSetup() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("sw.js");
    const espera = async w => { let v = {}; try { v = await (await fetch("version.json", { cache: "no-store" })).json(); } catch (e) {} UPD = { w, versao: v.versao, notas: v.notas }; if (route.v === "home" && !SESSION && !QZ.ativa) viewHome(); else if (route.v === "manage") updInfo(); };
    if (reg.waiting && navigator.serviceWorker.controller) espera(reg.waiting);
    reg.addEventListener("updatefound", () => { const w = reg.installing; if (!w) return; w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) espera(w); }); });
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (aplicando) location.reload(); });
    const ask = () => { const c = navigator.serviceWorker.controller; if (!c) return; const ch = new MessageChannel(); ch.port1.onmessage = e => { SW_INFO = e.data; }; c.postMessage({ tipo: "info" }, [ch.port2]); };
    navigator.serviceWorker.ready.then(ask);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && navigator.onLine) reg.update().catch(() => {}); });
  } catch (e) { console.warn("SW", e); }
}

/* ================= início do app ================= */
async function boot() {
  $("back").onclick = () => go({ v: "home" });
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => go({ v: b.dataset.v }));
  addEventListener("online", netInfo); addEventListener("offline", netInfo); netInfo();
  try { await loadAll(); aplicarAparencia(); } catch (e) {
    $("view").innerHTML = `<div class="banner err"><b>Não consegui abrir o armazenamento local.</b>${esc(e.message || e)}<br>Se estiver em navegação privada, saia dela. Feche outras abas deste app e abra de novo.</div>`; swSetup(); return;
  }
  go({ v: "home" });
  swSetup();
  if (MATS.size) pedirPersist();
}
boot();
window.__TJ = { DB, X, S, SS, QZ, H, G2N, loadAll, go, PR, MATS, version: APP_VERSION, get sess() { return SESSION; }, get route() { return route; } }; // usado pelos testes automáticos
