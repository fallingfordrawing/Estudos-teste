// data.js — importação, correções, histórico, backup, recuperação e integridade.
// Todo JSON recebido é tratado SOMENTE como dado: nada é executado, nada altera o código.
import * as DB from "./db.js";
import { mergeAlias, migrateV3, today, hash } from "./srs.js";

export const FORMATOS = { lacunas: "tj-lacunas", correcoes: "tj-correcoes", historico: "tj-historico", backup: "tj-backup" };
// Versão de cada formato que este app conhece (1.2.0: banco de lacunas e backup passam a ter a versão 2; v1 continua aceita)
export const VF = { lacunas: 2, correcoes: 1, historico: 1, backup: 2, indice: 1 };
export const VERSAO_FORMATO = 1; // formatos que continuam na versão 1 (histórico, correções, índice)
const MAX_TXT = 6000;
const RX_MAT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RX_ID = /^[a-z0-9]{1,16}$/;
const RX_SUB = /^[0-9A-Za-zÀ-ÿ_.§º°ª-]{1,40}$/;
const RX_COR = /^(#[0-9a-fA-F]{3,8}|var\(--(ink|pen|green|red|muted)\))$/;
const RX_IMG = /^data:image\/(webp|png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/;
const RX_NUC = /^[0-9A-Za-zÀ-ÿ_.§º°ª:#-]{1,60}$/;
const RELEV = ["alta", "media", "baixa"], CABEC = ["numero"], NATUREZA = ["dado", "inferencia"];
// Referências a letras ou posições das alternativas impedem o embaralhamento (especificação da Etapa 4, §8)
const RX_POS = [
  /(?:^|[^\p{L}])(?:[Aa]lternativas?|[Ll]etras?|[Ii]tens?|[Oo]p[çc](?:ão|ões|ao|oes))\s+["“(]?[A-E]["”)]?(?=$|[\s,.;:!?])/u,
  /\b(?:as|das|nas|às|todas as|nenhuma das)\s+(?:alternativas\s+|op[çc][õo]es\s+)?anteriores\b/i,
  /\b(?:alternativas?|op[çc](?:ão|ões))\s+(?:acima|abaixo|anteriores|seguintes)\b/i,
  /\(\s*[A-E]\s*\)\s*(?:e|ou|,)\s*\(\s*[A-E]\s*\)/,
  /\b(?:primeira|segunda|terceira|quarta|quinta|última)\s+(?:alternativa|opção)\b/i,
];
export const citaPosicao = L => [L.enunciado, L.resposta, L.explicacao, L.pegadinha].concat(Array.isArray(L.opcoes) ? L.opcoes : []).some(t => typeof t === "string" && RX_POS.some(r => r.test(t)));
// Ordem FIXA das alternativas (letras/posições citadas). A ordem pretendida precisa ser garantida: o arquivo declara `posicao`
// (1 a 5 = onde a resposta certa entra entre as 4 erradas, mantidas na ordem do arquivo). Sem isso a atividade é RECUSADA.
const RX_LETRA = /(?:[Aa]lternativas?|[Ll]etras?|[Ii]tens?|[Oo]p[çc](?:ão|ões|ao|oes))\s+["“(]?([A-E])["”)]?(?![\p{L}])/gu;
const RX_PAR = /\(\s*([A-E])\s*\)/g;
const RX_ANT = /\b(?:anteriores|acima)\b/i, RX_POST = /\b(?:abaixo|seguintes)\b/i;
export function listaFixa(L) {
  const op = Array.isArray(L.opcoes) ? L.opcoes : [], n = op.length + 1;
  if (!Number.isInteger(L.posicao) || L.posicao < 1 || L.posicao > n) return null;
  const l = op.slice(); l.splice(L.posicao - 1, 0, L.resposta); return l;
}
export function errosOrdemFixa(L) {
  const e = [], lista = listaFixa(L);
  if (!lista) return ['ordem fixa exige "posicao" inteira de 1 a ' + ((L.opcoes || []).length + 1) + " (onde a resposta certa fica)"];
  lista.forEach((t, i) => {
    const eu = "ABCDE"[i], txt = String(t);
    for (const r of [RX_LETRA, RX_PAR]) { r.lastIndex = 0; let m; while ((m = r.exec(txt))) if (m[1] === eu) e.push(`a alternativa ${eu} cita a si mesma`); }
    if (RX_ANT.test(txt) && i !== lista.length - 1) e.push(`a alternativa ${eu} cita as anteriores/acima e precisa ser a última`);
    if (RX_POST.test(txt) && i !== 0) e.push(`a alternativa ${eu} cita as seguintes/abaixo e precisa ser a primeira`);
  });
  return e;
}
/** A atividade da geração 2 pode ser apresentada? Se cita letras/posições, só com ordem fixa válida e garantida. */
export const ordemGarantida = L => !citaPosicao(L) || (L.embaralhar === false && errosOrdemFixa(L).length === 0);
export const apresentavel = L => !!L && L.geracao === 2 && ordemGarantida(L);
export const geracaoDe = L => (L && L.geracao === 2 ? 2 : 1);
// Identificação estável de uma alternativa (log de respostas): hash do TEXTO, nunca da letra ou da posição.
// Embaralhar não muda nada; editar o texto de uma alternativa gera um id novo só para ela (as confusões antigas não migram).
export const altId = t => hash(String(t || "").replace(/\s+/g, " ").trim());
const REPROC = ["sem correspondência", "lacuna excluída"]; // órfãos que podem voltar sozinhos quando a lacuna aparecer
export const uidOf = (m, id) => m + ":" + id;
const str = (v, max = MAX_TXT) => typeof v === "string" && v.length <= max;
const clone = o => JSON.parse(JSON.stringify(o));
// comparação exata (só espaços normalizados): acentos e maiúsculas fazem parte das pegadinhas de Português
const igualTxt = s => String(s || "").replace(/\s+/g, " ").trim();
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function parseJSON(txt) {
  const t = String(txt || "").replace(/^﻿/, "").trim();
  if (!t) throw new Error("O arquivo está vazio.");
  if (t.length > 80 * 1024 * 1024) throw new Error("Arquivo grande demais (mais de 80 MB).");
  try { return JSON.parse(t); } catch (e) { throw new Error("O arquivo não é um JSON válido (pode estar cortado ou ter sido editado com erro)."); }
}
export function detectar(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (o.formato && Object.values(FORMATOS).includes(o.formato)) return o.formato;
  if (o.it && typeof o.it === "object") return "historico-artefato"; // exportação dos artefatos antigos
  return null;
}

/* ---------------- validação de matéria e lacuna ---------------- */
export function validarMateria(M) {
  const e = [];
  if (!M || typeof M !== "object") return ["matéria sem dados"];
  if (!RX_MAT.test(M.id || "")) e.push("id da matéria inválido");
  if (!str(M.nome, 120) || !M.nome.trim()) e.push("nome da matéria ausente");
  const arr = (k, f) => { if (M[k] === undefined) return; if (!Array.isArray(M[k])) { e.push(`${k} não é lista`); return; } const seen = new Set(); M[k].forEach((x, i) => { const r = f(x); if (r) e.push(`${k}[${i}]: ${r}`); else if (seen.has(x.id)) e.push(`${k}: id repetido ${x.id}`); else seen.add(x.id); }); };
  if (!Array.isArray(M.tipos) || !M.tipos.length) e.push("tipos ausentes");
  if (!Array.isArray(M.modulos) || !M.modulos.length) e.push("módulos ausentes");
  if (!Array.isArray(M.assuntos) || !M.assuntos.length) e.push("assuntos ausentes");
  arr("tipos", x => !x || !RX_SUB.test(x.id || "") ? "id" : !str(x.nome, 80) ? "nome" : (x.cor && !RX_COR.test(x.cor)) ? "cor inválida" : null);
  const incOk = i => i === undefined || (i && typeof i === "object" && !Array.isArray(i) && NATUREZA.includes(i.natureza) && ((typeof i.nivel === "number" && isFinite(i.nivel)) || (str(i.nivel, 40) && i.nivel.trim())) && (i.fonte === undefined || str(i.fonte, 300)));
  arr("modulos", x => !x || !RX_SUB.test(x.id || "") ? "id" : !str(x.nome, 200) ? "nome" : (x.descricao !== undefined && !str(x.descricao, 600)) ? "descrição" : !incOk(x.incidencia) ? "incidencia inválida ({nivel, fonte?, natureza: dado|inferencia})" : null);
  const mods = new Set((M.modulos || []).map(x => x && x.id));
  arr("assuntos", x => !x || !RX_SUB.test(x.id || "") ? "id" : !str(x.nome, 300) ? "nome" : !mods.has(x.modulo) ? `módulo ${x.modulo} não existe` : null);
  const ass = new Set((M.assuntos || []).map(x => x && x.id));
  arr("artigos", x => !x || !RX_SUB.test(x.id || "") ? "id" : !ass.has(x.assunto) ? `assunto ${x.assunto} não existe` : !str(x.rotulo, 120) ? "rótulo" : null);
  if (M.aliases !== undefined && (typeof M.aliases !== "object" || Array.isArray(M.aliases) || Object.entries(M.aliases).some(([a, b]) => !RX_ID.test(a) || !RX_ID.test(String(b))))) e.push("aliases inválidos");
  if (M.legadoIndice !== undefined && (typeof M.legadoIndice !== "object" || Array.isArray(M.legadoIndice))) e.push("legadoIndice inválido");
  if (M.legado !== undefined && (typeof M.legado !== "object" || Array.isArray(M.legado) || Object.values(M.legado).some(v => !str(v, 120)))) e.push("legado inválido");
  return e;
}
export function validarLacuna(L, M, imgs) {
  const e = [];
  if (!L || typeof L !== "object") return ["sem dados"];
  // geração 1 = lacuna do sistema anterior (3 opções erradas, sempre com ___); geração 2 = quiz A–E (4 erradas), com ou sem ___
  if (L.geracao !== undefined && L.geracao !== 1 && L.geracao !== 2) e.push("geracao inválida (use 1 ou 2)");
  const g2 = L.geracao === 2, nOp = g2 ? 4 : 3;
  if (!RX_ID.test(L.id || "")) e.push("id inválido");
  if (g2) { if (!str(L.enunciado) || !L.enunciado.trim()) e.push("enunciado ausente"); }
  else if (!str(L.enunciado) || !L.enunciado.includes("___")) e.push("enunciado sem lacuna (___)");
  if (!str(L.resposta, 1000) || !L.resposta.trim()) e.push("resposta ausente");
  if (!Array.isArray(L.opcoes) || L.opcoes.length !== nOp || L.opcoes.some(x => !str(x, 1000) || !x.trim())) e.push(g2 ? "a geração 2 precisa de exatamente 4 alternativas erradas (5 com a resposta)" : Array.isArray(L.opcoes) && L.opcoes.length === 4 ? "precisa de exatamente 3 opções erradas (4 erradas só com \"geracao\": 2)" : "precisa de exatamente 3 opções erradas");
  else {
    if (new Set(L.opcoes.map(igualTxt)).size !== nOp) e.push("opções erradas repetidas");
    if (L.opcoes.some(x => igualTxt(x) === igualTxt(L.resposta))) e.push("uma opção errada é igual à resposta");
  }
  if (!str(L.explicacao)) e.push("explicação ausente");
  if (str(L.enunciado) && str(L.resposta, 1000)) {
    const n = L.enunciado.split("___").length - 1;
    if (n > 1) { if (L.resposta.split(" | ").length !== n) e.push(`enunciado tem ${n} lacunas mas a resposta não tem ${n} partes separadas por " | "`);
      if (Array.isArray(L.opcoes) && L.opcoes.some(x => String(x).split(" | ").length !== n)) e.push(`alguma opção não tem ${n} partes`); }
  }
  if (typeof L.ordem !== "number" || !isFinite(L.ordem)) e.push("ordem ausente");
  if (M) {
    if (!(M.assuntos || []).some(a => a.id === L.assunto)) e.push(`assunto ${L.assunto} não existe na matéria`);
    if (!(M.tipos || []).some(a => a.id === L.tipo)) e.push(`tipo ${L.tipo} não existe na matéria`);
    if (L.artigo !== undefined && !(M.artigos || []).some(a => a.id === L.artigo)) e.push(`artigo ${L.artigo} não existe na matéria`);
  }
  if (L.ref !== undefined && !str(L.ref, 120)) e.push("ref inválida");
  if (L.imagem !== undefined && (!RX_SUB.test(L.imagem) || (imgs && !imgs[L.imagem]))) e.push(`imagem ${L.imagem} não encontrada`);
  // campos opcionais do banco v2 (especificação da Etapa 4, §11.1)
  if (L.estrategia !== undefined && !(str(L.estrategia, 80) && L.estrategia.trim())) e.push("estrategia inválida");
  if (L.relevancia !== undefined && !RELEV.includes(L.relevancia)) e.push("relevancia inválida (alta, media ou baixa)");
  if (L.nucleo !== undefined && !RX_NUC.test(String(L.nucleo))) e.push("nucleo inválido");
  const pag = v => (Number.isInteger(v) && v > 0) || (str(v, 20) && v.trim());
  if (L.pagina !== undefined && !pag(L.pagina)) e.push("pagina inválida");
  if (L.pegadinha !== undefined && !str(L.pegadinha)) e.push("pegadinha inválida");
  if (L.embaralhar !== undefined && typeof L.embaralhar !== "boolean") e.push("embaralhar deve ser true ou false");
  if (L.cabecalho !== undefined && !CABEC.includes(L.cabecalho)) e.push('cabecalho inválido (use "numero")');
  if (L.confunde !== undefined && !((str(L.confunde, 1000) && L.confunde.trim()) || (Array.isArray(L.confunde) && L.confunde.length && L.confunde.length <= 8 && L.confunde.every(x => str(x, 1000) && x.trim())))) e.push("confunde inválido");
  if (L.refs !== undefined) {
    if (!Array.isArray(L.refs) || L.refs.length > 12 || L.refs.some(r => !r || typeof r !== "object" || Array.isArray(r) || !RX_SUB.test(r.modulo || "") || !str(r.rotulo, 160) || !r.rotulo.trim() || (r.pagina !== undefined && !pag(r.pagina)))) e.push("refs inválidas ([{modulo, pagina?, rotulo}])");
    else if (M) {
      const mods = new Set((M.modulos || []).map(x => x.id)); const fora = L.refs.filter(r => !mods.has(r.modulo)).map(r => r.modulo);
      if (fora.length) e.push(`refs: módulo ${fora.join(", ")} não existe na matéria`);
      const a = (M.assuntos || []).find(x => x.id === L.assunto);
      if (M.id === "atu" && a && L.refs.some(r => r.modulo !== a.modulo)) e.push("Atualidades: refs de outro módulo (não misturar acontecimentos de módulos diferentes)");
    }
  }
  if (L.posicao !== undefined && !(Number.isInteger(L.posicao) && L.posicao >= 1 && L.posicao <= 5)) e.push("posicao deve ser um inteiro de 1 a 5");
  if (g2 && L.posicao !== undefined && L.embaralhar !== false) e.push('"posicao" só vale com "embaralhar": false');
  if (g2 && citaPosicao(L)) {
    if (L.embaralhar !== false) e.push('cita letra ou posição de alternativa: use "embaralhar": false e "posicao" — atividade recusada');
    else e.push(...errosOrdemFixa(L).map(x => "ordem fixa: " + x));
  }
  return e;
}
const NOVOS = ["estrategia", "relevancia", "nucleo", "pagina", "refs", "pegadinha", "embaralhar", "posicao", "cabecalho", "confunde"];
const LAC_CAMPOS = ["id", "assunto", "tipo", "enunciado", "resposta", "opcoes", "explicacao", "ordem", "artigo", "ref", "imagem", "geracao"].concat(NOVOS);
const limpaLac = (L, m) => { const o = { materia: m }; LAC_CAMPOS.forEach(k => { if (L[k] !== undefined) o[k] = clone(L[k]); }); o.uid = uidOf(m, L.id); return o; };
// campos editáveis (correções e operações): a GERAÇÃO nunca muda por edição — o progresso não passa de uma geração para outra
const CONTEUDO = ["enunciado", "resposta", "opcoes", "explicacao", "assunto", "tipo", "artigo", "ref", "imagem", "ordem"].concat(NOVOS);
const OPS_V2 = ["editar", "arquivar", "restaurar"];
const diaDe = iso => { const d = new Date(iso); return isNaN(d) ? null : Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000); };
// Trava (especificação §12.2, decisão de 17/12/2026): importação v2 que arquive atividades ou traga a geração 2 exige um backup completo exportado HOJE
export async function backupCompletoHoje() { const v = await DB.getMeta("ultimoBackupCompleto", null); return !!v && diaDe(v) === today(); }
export const exigeBackup = plano => !!(plano && plano.v2 && (plano.exigeBackup || Object.values(plano.porMateria).some(P => P.acaoAusentes === "arquivar" && P.ausentes.length)));
const difLac = (a, b) => CONTEUDO.concat(["geracao"]).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
const MAT_CAMPOS = ["id", "nome", "ordemSequencial", "tipos", "modulos", "assuntos", "artigos", "legado", "aliases", "legadoIndice"];
const limpaMat = M => { const o = {}; MAT_CAMPOS.forEach(k => { if (M[k] !== undefined) o[k] = clone(M[k]); }); return o; };
// mescla metadados: o arquivo prevalece em itens com o mesmo id; itens só do aparelho são mantidos
function mesclarMat(atual, novo) {
  if (!atual) return novo;
  const r = Object.assign({}, atual, novo);
  for (const k of ["tipos", "modulos", "assuntos", "artigos"]) {
    if (!atual[k] && !novo[k]) continue;
    const map = new Map(); (atual[k] || []).forEach(x => map.set(x.id, x)); (novo[k] || []).forEach(x => map.set(x.id, x));
    r[k] = [...map.values()];
  }
  r.aliases = Object.assign({}, atual.aliases || {}, novo.aliases || {});
  r.legadoIndice = Object.assign({}, atual.legadoIndice || {}, novo.legadoIndice || {});
  r.legado = Object.assign({}, atual.legado || {}, novo.legado || {});
  r.imagens = Object.assign({}, atual.imagens || {}, novo.imagens || {});
  return r;
}

/* ---------------- leitura do estado atual ---------------- */
async function estadoMaterias(ids) {
  const out = {};
  for (const m of ids) {
    const [mat, lac, arq, prog, orf] = await Promise.all([DB.get("materias", m), DB.getAll("lacunas", "materia", m), DB.getAll("arquivadas", "materia", m), DB.getAll("progresso", "materia", m), DB.getAll("orfaos", "materia", m)]);
    out[m] = { mat, lac, arq, prog, orf };
  }
  return out;
}
function pontoRecuperacao(t, motivo, materias, snap) {
  t.add("recuperacao", { criadoEm: new Date().toISOString(), motivo, escopo: materias ? "materias" : "tudo", materias: materias || null, dados: snap });
}
async function podarRecuperacao(max = 5) {
  const ks = await DB.getAllKeys("recuperacao");
  if (ks.length > max) await DB.run(["recuperacao"], t => ks.slice(0, ks.length - max).forEach(k => t.del("recuperacao", k)));
}
const chavesDe = M => [M && M.legado && M.legado.chaveArtefato, M && M.legado && M.legado.chaveAntiga].filter(Boolean);
const snapDe = est => ({ materias: Object.values(est).map(x => x.mat).filter(Boolean), lacunas: Object.values(est).flatMap(x => x.lac), arquivadas: Object.values(est).flatMap(x => x.arq), progresso: Object.values(est).flatMap(x => x.prog), orfaos: Object.values(est).flatMap(x => x.orf) });
function registrar(t, tipo, resumo) { t.add("registro", { quando: new Date().toISOString(), tipo, resumo }); }

/* ---------------- 1. importar banco de lacunas ---------------- */
export async function planejarLacunas(o, nomeArquivo) {
  if (detectar(o) !== FORMATOS.lacunas) throw new Error("Este arquivo não é um banco de lacunas (formato tj-lacunas).");
  if ((o.versaoFormato || 0) > VF.lacunas) throw new Error(`Banco feito para uma versão mais nova do app (formato ${o.versaoFormato}). Atualize o app antes.`);
  if (!Array.isArray(o.materias) || !Array.isArray(o.lacunas)) throw new Error("Banco sem as listas “materias” e “lacunas”.");
  const v2 = o.versaoFormato === 2;
  if (!v2 && o.operacoes !== undefined) throw new Error("“operacoes” dentro do banco só existem no formato 2 (versaoFormato: 2).");
  if (v2 && o.operacoes !== undefined && !Array.isArray(o.operacoes)) throw new Error("“operacoes” precisa ser uma lista.");
  const imgs = o.imagens && typeof o.imagens === "object" ? o.imagens : {};
  const imgErr = Object.entries(imgs).filter(([k, v]) => !RX_SUB.test(k) || typeof v !== "string" || !RX_IMG.test(v)).map(([k]) => k);
  if (imgErr.length) throw new Error("Imagens inválidas no banco: " + imgErr.slice(0, 5).join(", "));
  const fatal = [];
  const mats = {};
  o.materias.forEach(M => { const e = validarMateria(M); if (e.length) fatal.push(`Matéria ${M && M.id}: ${e.join("; ")}`); else if (mats[M.id]) fatal.push(`Matéria ${M.id} repetida no arquivo`); else mats[M.id] = limpaMat(M); });
  if (fatal.length) throw new Error(fatal.join("\n"));
  const ids = Object.keys(mats);
  if (!ids.length) throw new Error("O banco não tem nenhuma matéria.");
  const est = await estadoMaterias(ids);
  const plano = { tipo: "lacunas", arquivo: nomeArquivo || "", v2, porMateria: {}, invalidas: [], duplicadasNoArquivo: [], ops: [] };
  const vistos = new Map();
  for (const m of ids) plano.porMateria[m] = { id: m, nome: mats[m].nome, nova: !est[m].mat, novas: [], iguais: 0, alteradas: [], arquivadasNoAparelho: [], ausentes: [], possiveisDuplicatas: [], orfaosResolviveis: 0, mat: null };
  o.lacunas.forEach((L, i) => {
    const m = L && L.materia;
    if (!mats[m]) { plano.invalidas.push({ i, id: L && L.id, materia: m, erros: [`matéria ${m} não está no arquivo`] }); return; }
    const e = validarLacuna(L, mats[m], imgs);
    if (!v2 && L.geracao !== undefined) e.push("“geracao” só existe no formato 2 (versaoFormato: 2)");
    if (e.length) { plano.invalidas.push({ i, id: L.id, materia: m, erros: e }); return; }
    const u = uidOf(m, L.id);
    if (vistos.has(u)) { plano.duplicadasNoArquivo.push({ id: L.id, materia: m, iguais: JSON.stringify(vistos.get(u)) === JSON.stringify(L) }); return; }
    vistos.set(u, L);
  });
  for (const m of ids) {
    const P = plano.porMateria[m], E = est[m];
    const imgsM = {};
    const atuais = new Map(E.lac.map(x => [x.id, x])), arq = new Map(E.arq.map(x => [x.id, x]));
    const porTexto = new Map(E.lac.map(x => [norm(x.enunciado), x]));
    const noArquivo = new Set();
    for (const [u, L] of vistos) {
      if (!u.startsWith(m + ":")) continue;
      noArquivo.add(L.id);
      if (L.imagem) imgsM[L.imagem] = imgs[L.imagem];
      const nova = limpaLac(L, m);
      const a = atuais.get(L.id) || arq.get(L.id);
      if (a && geracaoDe(a) !== geracaoDe(nova)) { plano.invalidas.push({ i: -1, id: L.id, materia: m, erros: ["mudaria a geração de uma atividade que já existe no aparelho (o progresso não passa de uma geração para outra)"] }); continue; }
      if (atuais.has(L.id)) { const d = difLac(a, nova); if (d.length) P.alteradas.push({ atual: a, nova, campos: d, usar: "arquivo" }); else P.iguais++; continue; }
      if (arq.has(L.id)) { P.arquivadasNoAparelho.push({ nova, restaurar: false }); continue; }
      const parecida = porTexto.get(norm(L.enunciado));
      if (parecida && parecida.id !== L.id) P.possiveisDuplicatas.push({ nova, existente: parecida });
      P.novas.push(nova);
    }
    P.ausentes = E.lac.filter(x => !noArquivo.has(x.id)).map(x => x.uid);
    P.acaoAusentes = "manter";
    P.mat = mesclarMat(E.mat, Object.assign(limpaMat(mats[m]), { imagens: imgsM }));
    P.orfaosResolviveis = E.orf.length;
    // proteção entre gerações: atividades da geração 2 nunca recebem progresso do sistema anterior (aliases/MIG2, órfãos)
    const ger = new Map(E.lac.concat(E.arq).map(x => [x.id, geracaoDe(x)]));
    for (const [u, L] of vistos) if (u.startsWith(m + ":") && !plano.invalidas.some(x => x.materia === m && x.id === L.id)) ger.set(L.id, geracaoDe(L));
    P.gen2 = new Set([...ger].filter(([, g]) => g === 2).map(([id]) => id));
    const cruzados = Object.entries(P.mat.aliases || {}).filter(([a, b]) => (ger.get(a) || 1) !== (ger.get(b) || 1));
    if (cruzados.length) fatal.push(`Matéria ${m}: aliases entre gerações diferentes (${cruzados.slice(0, 5).map(([a, b]) => a + " → " + b).join(", ")}): o progresso do sistema anterior não passa para atividades da geração 2.`);
  }
  if (fatal.length) throw new Error(fatal.join("\n"));
  // operações (só no formato 2): simuladas em ordem sobre o estado que a importação deixará, numa prévia, numa transação e num ponto
  if (v2 && Array.isArray(o.operacoes)) {
    const sim = {};
    for (const m of ids) {
      const P = plano.porMateria[m], E = est[m];
      const lac = new Map(E.lac.map(x => [x.id, x])); P.novas.forEach(x => lac.set(x.id, x)); P.alteradas.forEach(a => lac.set(a.nova.id, a.nova));
      sim[m] = { lac, arq: new Map(E.arq.map(x => [x.id, x])) };
    }
    for (const [i, op] of o.operacoes.entries()) {
      const X = { i, op: op && op.op, materia: op && op.materia, id: op && op.id, erros: [], antes: null, depois: null, campos: [] };
      plano.ops.push(X);
      if (!op || typeof op !== "object" || Array.isArray(op)) { X.erros.push("operação inválida"); continue; }
      if (op.op === "excluir") { X.erros.push("excluir não é permitido no banco (use arquivar: o progresso fica guardado)"); continue; }
      if (!OPS_V2.includes(op.op)) { X.erros.push(`operação ${op.op} não permitida no banco (só editar, arquivar e restaurar)`); continue; }
      if (!plano.porMateria[op.materia]) { X.erros.push(`matéria ${op.materia} não está neste arquivo`); continue; }
      if (!RX_ID.test(op.id || "")) { X.erros.push("id inválido"); continue; }
      const P = plano.porMateria[op.materia], S = sim[op.materia], atual = S.lac.get(op.id), arqv = S.arq.get(op.id);
      if (op.op === "editar") {
        if (!atual) { X.erros.push(arqv ? "atividade arquivada (restaure antes)" : "atividade não encontrada"); continue; }
        const c = op.campos && typeof op.campos === "object" && !Array.isArray(op.campos) ? op.campos : null;
        if (!c || !Object.keys(c).length) { X.erros.push("editar sem campos"); continue; }
        const bad = Object.keys(c).filter(k => !CONTEUDO.includes(k)); if (bad.length) { X.erros.push("campos não permitidos: " + bad.join(", ") + (bad.includes("geracao") ? " (a geração nunca muda por edição)" : "")); continue; }
        if (c.imagem !== undefined && imgs[c.imagem] && RX_IMG.test(imgs[c.imagem])) P.mat.imagens = Object.assign({}, P.mat.imagens, { [c.imagem]: imgs[c.imagem] });
        const nova = Object.assign(clone(atual), clone(c));
        const e = validarLacuna(nova, P.mat, P.mat.imagens); if (e.length) { X.erros.push(...e); continue; }
        X.antes = atual; X.depois = nova; X.campos = difLac(atual, nova); S.lac.set(op.id, nova); continue;
      }
      if (op.op === "arquivar") { if (!atual) { X.erros.push(arqv ? "já está arquivada" : "atividade não encontrada"); continue; } X.antes = atual; X.motivo = str(op.motivo, 300) && op.motivo.trim() ? op.motivo : "operação do banco"; S.lac.delete(op.id); S.arq.set(op.id, atual); continue; }
      if (op.op === "restaurar") { if (!arqv) { X.erros.push(atual ? "já está ativa" : "atividade arquivada não encontrada"); continue; } X.antes = arqv; S.arq.delete(op.id); S.lac.set(op.id, arqv); continue; }
    }
    const alvos = new Set(plano.ops.filter(x => x.materia && x.id).map(x => uidOf(x.materia, x.id)));
    for (const P of Object.values(plano.porMateria)) P.ausentes = P.ausentes.filter(u => !alvos.has(u));
  }
  plano.opsComErro = plano.ops.filter(x => x.erros.length).length;
  plano.exigeBackup = v2 && (plano.ops.some(x => !x.erros.length && x.op === "arquivar") || Object.values(plano.porMateria).some(P => P.novas.concat(P.alteradas.map(a => a.nova), P.arquivadasNoAparelho.map(a => a.nova)).some(x => geracaoDe(x) === 2)));
  plano.backupHoje = await backupCompletoHoje();
  return plano;
}
// Escolhas da prévia que contrariam as operações do arquivo (verificado de novo ao confirmar)
export function conflitosOperacoes(plano) {
  const out = [];
  for (const x of (plano.ops || []).filter(x => !x.erros.length)) {
    const P = plano.porMateria[x.materia];
    if (P.alteradas.some(a => a.nova.id === x.id && a.usar === "aparelho") && x.op !== "restaurar") out.push(`${x.op} ${x.materia}:${x.id} foi planejado sobre a versão do arquivo, mas a prévia escolheu manter a do aparelho`);
    if (x.op === "restaurar" && P.arquivadasNoAparelho.some(a => a.nova.id === x.id && a.restaurar)) out.push(`restaurar ${x.materia}:${x.id} também foi escolhido na prévia`);
  }
  return out;
}

export async function aplicarLacunas(plano) {
  if (plano.opsComErro) throw new Error(`O arquivo tem ${plano.opsComErro} operação(ões) com erro: nada foi gravado.`);
  const cf = conflitosOperacoes(plano); if (cf.length) throw new Error("Escolhas da prévia em conflito com as operações do arquivo: " + cf.slice(0, 3).join("; "));
  if (exigeBackup(plano) && !(await backupCompletoHoje())) throw new Error("Antes desta importação, faça hoje um backup completo (Gerenciamento › Backup completo) e confira se o arquivo foi salvo em Arquivos/iCloud. Nada foi gravado.");
  const ids = Object.keys(plano.porMateria);
  const est = await estadoMaterias(ids);
  // órfãos sem matéria vindos de históricos importados antes do banco: tenta reconhecer pela chave do artefato
  const soltos = (await DB.getAll("orfaos")).filter(x => !x.materia && x.app);
  // 1.1.1: os órfãos sem matéria que esta importação pode tocar entram no ponto de recuperação (antes ficavam de fora e se perdiam ao voltar)
  const chavesImport = new Set(ids.flatMap(m => chavesDe(plano.porMateria[m].mat)));
  const snap = snapDe(est); snap.orfaos = snap.orfaos.concat(soltos.filter(x => chavesImport.has(x.app))); snap.novas = await novasDe(ids);
  const res = { novas: 0, atualizadas: 0, arquivadas: 0, restauradas: 0, progressoAliases: 0, orfaosResolvidos: 0, orfaosEmConflito: 0, opEditadas: 0, opArquivadas: 0, opRestauradas: 0 };
  await DB.run(["materias", "lacunas", "arquivadas", "progresso", "orfaos", "recuperacao", "registro"], t => {
    pontoRecuperacao(t, `Antes de importar o banco ${plano.arquivo}`, ids, snap);
    for (const m of ids) {
      const P = plano.porMateria[m], E = est[m];
      const mat = Object.assign({}, P.mat, { atualizadoEm: new Date().toISOString() });
      t.put("materias", mat);
      const ativos = new Set(E.lac.map(x => x.id));
      P.novas.forEach(L => { t.put("lacunas", L); ativos.add(L.id); res.novas++; });
      P.alteradas.forEach(a => { if (a.usar === "arquivo") { t.put("lacunas", a.nova); res.atualizadas++; } });
      P.arquivadasNoAparelho.forEach(a => { if (a.restaurar) { t.del("arquivadas", a.nova.uid); t.put("lacunas", a.nova); ativos.add(a.nova.id); res.restauradas++; } });
      if (P.acaoAusentes === "arquivar") P.ausentes.forEach(u => { const L = E.lac.find(x => x.uid === u); if (L) { t.del("lacunas", u); t.put("arquivadas", Object.assign({}, L, { arquivadaEm: new Date().toISOString(), motivo: "ausente no banco importado" })); ativos.delete(L.id); res.arquivadas++; } });
      // progresso de IDs antigos (aliases) passa para o ID novo, com a regra de junção dos artefatos
      const al = mat.aliases || {};
      const prog = new Map(E.prog.map(x => [x.id, x]));
      for (const p of E.prog) {
        if (ativos.has(p.id) || !al[p.id] || !ativos.has(al[p.id])) continue;
        if (P.gen2 && (P.gen2.has(p.id) || P.gen2.has(al[p.id]))) continue; // nunca entre gerações
        const n = al[p.id], c = prog.get(n);
        const v = mergeAlias(c ? toArr(c) : null, toArr(p));
        const rec = fromArr(m, n, v); prog.set(n, rec); prog.delete(p.id);
        t.del("progresso", p.uid); t.put("progresso", rec); res.progressoAliases++;
      }
      // órfãos desta matéria (ou da chave do artefato dela) que agora têm lacuna correspondente
      const chaves = [mat.legado && mat.legado.chaveArtefato, mat.legado && mat.legado.chaveAntiga].filter(Boolean);
      const cand = E.orf.concat(soltos.filter(x => chaves.includes(x.app)));
      for (const o of cand) {
        if (!REPROC.includes(o.motivo)) continue;
        let id = o.id, v = o.v;
        if (o.app && mat.legado && o.app === mat.legado.chaveAntiga && !o.v4) { id = (mat.legadoIndice || {})[o.id]; v = id ? migrateV3({ it: { [o.id]: o.v } }, mat.legadoIndice)[id] : null; }
        if (id && !ativos.has(id) && al[id]) id = al[id];
        if (!id || !v || !ativos.has(id) || (P.gen2 && P.gen2.has(id))) { if (!o.materia) t.put("orfaos", Object.assign({}, o, { materia: m })); continue; }
        const c = prog.get(id);
        const cl = classificar(c ? toArr(c) : null, v);
        if (cl === "conflito") { res.orfaosEmConflito++; t.put("orfaos", Object.assign({}, o, { materia: m, motivo: "conflito", idNovo: id })); continue; }
        if (cl === "importar" || cl === "atualizar") { const rec = fromArr(m, id, v); prog.set(id, rec); t.put("progresso", rec); }
        t.del("orfaos", o.n); res.orfaosResolvidos++;
      }
    }
    const agora = new Date().toISOString();
    for (const x of (plano.ops || []).filter(x => !x.erros.length)) {
      const u = uidOf(x.materia, x.id);
      if (x.op === "editar") { t.put("lacunas", Object.assign({}, x.depois, { uid: u, materia: x.materia, corrigidaEm: agora })); res.opEditadas++; }
      else if (x.op === "arquivar") { t.del("lacunas", u); t.put("arquivadas", Object.assign({}, x.antes, { uid: u, materia: x.materia, arquivadaEm: agora, motivo: x.motivo })); res.opArquivadas++; }
      else if (x.op === "restaurar") { const y = Object.assign({}, x.antes, { uid: u, materia: x.materia }); delete y.arquivadaEm; delete y.motivo; t.del("arquivadas", u); t.put("lacunas", y); res.opRestauradas++; }
    }
    registrar(t, "importar-lacunas", Object.assign({ arquivo: plano.arquivo, materias: ids, formato: plano.v2 ? 2 : 1 }, res));
  });
  await podarRecuperacao();
  return res;
}

/* ---------------- 2. histórico ---------------- */
export const toArr = r => [r.s, r.p, r.due, r.ok, r.err];
export const fromArr = (m, id, v, u = Date.now()) => ({ uid: uidOf(m, id), materia: m, id, s: v[0], p: v[1], due: v[2], ok: v[3], err: v[4], u });
const valido = v => Array.isArray(v) && v.length >= 3 && (v[0] === "c" || v[0] === "d") && Number.isInteger(+v[1]) && +v[1] >= 0 && +v[1] <= 50 && Number.isInteger(+v[2]) && +v[2] > 7000 && +v[2] < 120000 && Number.isInteger(+(v[3] || 0)) && +(v[3] || 0) >= 0 && Number.isInteger(+(v[4] || 0)) && +(v[4] || 0) >= 0;
const normaliza = v => [v[0], +v[1], +v[2], +(v[3] || 0), +(v[4] || 0)];
const igual = (a, b) => a.every((x, i) => x === b[i]);
// Regra para não sobrescrever progresso mais novo: contagens só crescem com o tempo.
export function classificar(local, inc) {
  if (!local) return "importar";
  if (igual(local, inc)) return "igual";
  const okI = inc[3] >= local[3], erI = inc[4] >= local[4], okL = local[3] >= inc[3], erL = local[4] >= inc[4];
  if (okI && erI && (inc[3] + inc[4]) > (local[3] + local[4])) return "atualizar";
  if (okL && erL && (local[3] + local[4]) > (inc[3] + inc[4])) return "antigo";
  return "conflito";
}
// Lê um arquivo de histórico (artefato, app ou backup) e devolve entradas por matéria
async function lerHistorico(o) {
  const fmt = detectar(o);
  const mats = await DB.getAll("materias");
  const grupos = []; // {materia|null, app, exportado, it, v3:boolean}
  if (fmt === "historico-artefato") {
    if (typeof o.it !== "object" || Array.isArray(o.it)) throw new Error("Histórico sem a lista de lacunas (it).");
    let M = mats.find(x => x.legado && o.app && x.legado.chaveArtefato === o.app) || null;
    let v3 = false;
    if (!M && o.app) { M = mats.find(x => x.legado && x.legado.chaveAntiga === o.app) || null; v3 = !!M; }
    if (!M && !o.app) M = mats.find(x => Object.keys(o.it).some(k => (x.aliases || {})[k])) || null;
    grupos.push({ materia: M ? M.id : null, app: o.app || "", nome: o.materia || "", exportado: o.exportado || null, it: o.it, v3 });
  } else if (fmt === FORMATOS.historico) {
    if ((o.versaoFormato || 0) > VF.historico) throw new Error("Histórico de uma versão mais nova do app. Atualize o app antes.");
    if (!o.materias || typeof o.materias !== "object") throw new Error("Histórico sem matérias.");
    for (const [m, g] of Object.entries(o.materias)) { if (!g || typeof g.it !== "object") continue; grupos.push({ materia: mats.some(x => x.id === m) ? m : null, app: (g.legado && g.legado.chaveArtefato) || "", materiaArquivo: m, nome: g.nome || m, exportado: o.exportadoEm || null, it: g.it, v3: false }); }
  } else if (fmt === FORMATOS.backup) {
    const by = {}; (o.progresso || []).forEach(r => { if (r && r.materia && r.id) (by[r.materia] = by[r.materia] || {})[r.id] = [r.s, r.p, r.due, r.ok, r.err]; });
    for (const [m, it] of Object.entries(by)) grupos.push({ materia: mats.some(x => x.id === m) ? m : null, app: "", materiaArquivo: m, nome: m, exportado: o.criadoEm || null, it, v3: false });
  } else throw new Error("Este arquivo não é um histórico reconhecido.");
  return { grupos, mats };
}
export async function planejarHistorico(o, nomeArquivo) {
  const { grupos, mats } = await lerHistorico(o);
  const plano = { tipo: "historico", arquivo: nomeArquivo || "", grupos: [] };
  for (const g of grupos) {
    const G = { materia: g.materia, nome: g.materia ? (mats.find(x => x.id === g.materia) || {}).nome : (g.nome || g.app || "desconhecida"), app: g.app, exportado: g.exportado, importar: [], atualizar: [], iguais: 0, antigos: [], conflitos: [], semCorrespondencia: [], inconsistentes: [] };
    plano.grupos.push(G);
    if (!g.materia) { for (const [k, v] of Object.entries(g.it)) (valido(v) ? G.semCorrespondencia : G.inconsistentes).push({ id: k, v: valido(v) ? normaliza(v) : v }); G.semMateria = true; continue; }
    const M = mats.find(x => x.id === g.materia);
    const [lac, arq, prog, g2a, g2b] = await Promise.all([DB.getAllKeys("lacunas", "materia", g.materia), DB.getAllKeys("arquivadas", "materia", g.materia), DB.getAll("progresso", "materia", g.materia), DB.getAllKeys("lacunas", "geracao", 2), DB.getAllKeys("arquivadas", "geracao", 2)]);
    const g2 = new Set(g2a.concat(g2b)); // histórico do sistema anterior nunca vai para atividades da geração 2
    const existe = new Set(lac.concat(arq).filter(u => !g2.has(u)).map(u => u.slice(g.materia.length + 1)));
    const local = new Map(prog.map(r => [r.id, toArr(r)]));
    // 1) normaliza e converte IDs (v3 → índice; aliases → id novo), juntando entradas que caem na mesma lacuna
    const conv = new Map();
    for (const [k, v] of Object.entries(g.it)) {
      if (!valido(v)) { G.inconsistentes.push({ id: k, v }); continue; }
      let id = k, val = normaliza(v);
      if (g.v3) { id = (M.legadoIndice || {})[k]; if (!id) { G.semCorrespondencia.push({ id: k, v: val, v3: true }); continue; } val = migrateV3({ it: { [k]: val } }, M.legadoIndice)[id]; }
      if (!existe.has(id) && (M.aliases || {})[id]) id = M.aliases[id];
      if (!existe.has(id)) { G.semCorrespondencia.push({ id: k, v: val, v3: g.v3 }); continue; }
      conv.set(id, conv.has(id) ? mergeAlias(conv.get(id), val) : val);
    }
    // 2) compara com o aparelho
    for (const [id, v] of conv) {
      const c = classificar(local.get(id) || null, v);
      if (c === "importar") G.importar.push({ id, v });
      else if (c === "atualizar") G.atualizar.push({ id, v, local: local.get(id) });
      else if (c === "igual") G.iguais++;
      else if (c === "antigo") G.antigos.push({ id, v, local: local.get(id) });
      else G.conflitos.push({ id, v, local: local.get(id), escolha: null });
    }
  }
  return plano;
}
export const conflitosPendentes = plano => plano.grupos.reduce((n, g) => n + g.conflitos.filter(c => !c.escolha).length, 0);
export async function aplicarHistorico(plano) {
  if (conflitosPendentes(plano)) throw new Error("Escolha o que fazer em cada conflito antes de confirmar.");
  const mats = plano.grupos.filter(g => g.materia).map(g => g.materia);
  const snap = { progresso: [] };
  for (const m of new Set(mats)) snap.progresso.push(...await DB.getAll("progresso", "materia", m));
  const res = { importados: 0, atualizados: 0, conflitosArquivo: 0, conflitosAparelho: 0, orfaos: 0, inconsistentes: 0 };
  const agora = new Date().toISOString();
  await DB.run(["progresso", "orfaos", "recuperacao", "registro", "meta"], t => {
    pontoRecuperacao(t, `Antes de importar o histórico ${plano.arquivo}`, [...new Set(mats)], { materias: [], lacunas: [], arquivadas: [], progresso: snap.progresso, orfaos: [], soProgresso: true });
    for (const g of plano.grupos) {
      const m = g.materia;
      if (m) {
        g.importar.forEach(x => { t.put("progresso", fromArr(m, x.id, x.v)); res.importados++; });
        g.atualizar.forEach(x => { t.put("progresso", fromArr(m, x.id, x.v)); res.atualizados++; });
        g.conflitos.forEach(x => { if (x.escolha === "arquivo") { t.put("progresso", fromArr(m, x.id, x.v)); res.conflitosArquivo++; } else res.conflitosAparelho++; });
      }
      // nada é descartado: sem correspondência e inconsistentes ficam guardados como órfãos
      g.semCorrespondencia.forEach(x => { t.add("orfaos", { materia: m || null, app: g.app || "", id: x.id, v: x.v, v4: !x.v3, motivo: "sem correspondência", origem: plano.arquivo, quando: agora }); res.orfaos++; });
      g.inconsistentes.forEach(x => { t.add("orfaos", { materia: m || null, app: g.app || "", id: x.id, v: x.v, motivo: "inconsistente", origem: plano.arquivo, quando: agora }); res.inconsistentes++; });
    }
    registrar(t, "importar-historico", Object.assign({ arquivo: plano.arquivo }, res));
  });
  await podarRecuperacao();
  return res;
}
// Exportação: uma matéria (compatível com o artefato antigo, que lê app+it) ou todas
export async function exportarHistorico(materiaId) {
  const mats = await DB.getAll("materias");
  const sel = materiaId ? mats.filter(m => m.id === materiaId) : mats;
  const out = { formato: FORMATOS.historico, versaoFormato: VF.historico, exportadoEm: new Date().toISOString(), materias: {} };
  for (const M of sel) {
    const prog = await DB.getAll("progresso", "materia", M.id);
    const it = {}; prog.forEach(r => it[r.id] = toArr(r));
    out.materias[M.id] = { nome: M.nome, legado: M.legado || {}, it };
  }
  if (materiaId && sel[0]) { const M = sel[0]; Object.assign(out, { app: (M.legado || {}).chaveArtefato || "", doc: (M.legado || {}).docArtefato || "", materia: M.nome, exportado: out.exportadoEm, v: 4, u: Date.now(), it: out.materias[M.id].it }); }
  return out;
}

/* ---------------- 3. backup completo ---------------- */
// Backup v2 (1.2.0): todas as stores de dados, antigas e novas, e todo o `meta` persistente.
// Ficam de fora, como no v1: pontos de recuperação, registro de operações e as marcas de controle do próprio backup
// (restaurá-las liberaria a trava de backup sem um backup novo). Nada disso faz parte do estado de estudo.
const DADOS_V1 = ["materias", "lacunas", "arquivadas", "progresso", "orfaos"];
const CONTROLE_META = ["ultimoBackup", "ultimoBackupCompleto", "respostasDesdeBackup"];
const metaPersistente = x => !!x && typeof x.k === "string" && !CONTROLE_META.includes(x.k);
const TODAS = DADOS_V1.concat(DB.STORES_NOVAS);
export async function criarBackup(appVersao) {
  const all = await Promise.all(TODAS.concat(["meta"]).map(s => DB.getAll(s)));
  const o = { formato: FORMATOS.backup, versaoFormato: VF.backup, criadoEm: new Date().toISOString(), appVersao, dbVersao: DB.DB_VERSION };
  TODAS.forEach((s, i) => { o[s] = all[i]; });
  o.meta = all[TODAS.length].filter(metaPersistente);
  return o;
}
const snapTudo = a => ({ materias: a.materias, lacunas: a.lacunas, arquivadas: a.arquivadas, progresso: a.progresso, orfaos: a.orfaos, novas: Object.assign({ meta: a.meta }, ...DB.STORES_NOVAS.map(s => ({ [s]: a[s] }))) });
const VAL_NOVAS = { memoria: r => str(r.k, 200) && str(r.materia, 40), respostas: r => str(r.u, 80), estudos: r => str(r.k, 120) && str(r.materia, 40), marcadas: r => str(r.uid, 80) && str(r.materia, 40), sinalizacoes: r => str(r.u, 80) };
// Registros das stores novas ligados a estas matérias (pelo campo `materia` ou pelo prefixo "materia:" do uid)
const CHAVE_NOVA = { memoria: "k", respostas: "n", estudos: "k", marcadas: "uid", sinalizacoes: "n" };
async function novasDe(materias) {
  const o = {}; DB.STORES_NOVAS.forEach(s => { o[s] = []; });
  for (const m of materias || []) {
    const faixa = IDBKeyRange.bound(m + ":", m + ":\uffff");
    const [mem, est, mar, res, sin] = await Promise.all([DB.getAll("memoria", "materia", m), DB.getAll("estudos", "materia", m), DB.getAll("marcadas", "materia", m), DB.getAll("respostas", "u", faixa), DB.getAll("sinalizacoes", "u", faixa)]);
    o.memoria.push(...mem); o.estudos.push(...est); o.marcadas.push(...mar); o.respostas.push(...res); o.sinalizacoes.push(...sin);
  }
  return o;
}
const contarNovas = o => Object.values(o || {}).reduce((a, x) => a + (Array.isArray(x) ? x.length : 0), 0);
// Há dados do sistema novo neste aparelho? (restaurar um backup v1 os apagaria: exige confirmação explícita)
export async function dadosNovosNoAparelho() {
  const n = await Promise.all(DB.STORES_NOVAS.map(s => DB.count(s)));
  const meta = (await DB.getAll("meta")).filter(x => metaPersistente(x) && !/^pref:/.test(x.k));
  const out = {}; DB.STORES_NOVAS.forEach((s, i) => { out[s] = n[i]; }); out.meta = meta.length;
  out.total = n.reduce((a, b) => a + b, 0) + meta.length; return out;
}
export function planejarBackup(o) {
  if (detectar(o) !== FORMATOS.backup) throw new Error("Este arquivo não é um backup completo (formato tj-backup).");
  if ((o.versaoFormato || 0) > VF.backup) throw new Error("Backup de uma versão mais nova do app. Atualize o app antes.");
  const v2 = o.versaoFormato === 2;
  for (const k of ["materias", "lacunas", "progresso"]) if (!Array.isArray(o[k])) throw new Error(`Backup sem a lista ${k}.`);
  const erros = [];
  const mats = {};
  o.materias.forEach(M => { const e = validarMateria(M); if (e.length) erros.push(`Matéria ${M && M.id}: ${e.join("; ")}`); else mats[M.id] = M; });
  const val = (L, onde) => { const M = mats[L && L.materia]; const e = M ? validarLacuna(L, M, M.imagens) : ["matéria ausente"]; if (!e.length && L.uid !== uidOf(L.materia, L.id)) e.push("uid incoerente"); if (e.length) erros.push(`${onde} ${L && L.uid}: ${e.join("; ")}`); };
  o.lacunas.forEach(L => val(L, "Lacuna")); (o.arquivadas || []).forEach(L => val(L, "Arquivada"));
  o.progresso.forEach(r => { if (!r || !mats[r.materia] || r.uid !== uidOf(r.materia, r.id) || !valido(toArr(r))) erros.push(`Progresso ${r && r.uid} inválido`); });
  const contagem = { materias: o.materias.length, lacunas: o.lacunas.length, arquivadas: (o.arquivadas || []).length, progresso: o.progresso.length, orfaos: (o.orfaos || []).length };
  if (o.orfaos !== undefined && !Array.isArray(o.orfaos)) erros.push("orfaos não é lista");
  if (o.meta !== undefined && (!Array.isArray(o.meta) || o.meta.some(x => !x || typeof x.k !== "string"))) erros.push("meta inválido");
  if (v2) for (const s of DB.STORES_NOVAS) {
    if (o[s] === undefined) { contagem[s] = 0; continue; }
    if (!Array.isArray(o[s])) { erros.push(`${s} não é lista`); continue; }
    contagem[s] = o[s].length;
    o[s].forEach((r, i) => { if (!r || typeof r !== "object" || Array.isArray(r) || !VAL_NOVAS[s](r)) erros.push(`${s}[${i}] inválido`); });
  }
  return { tipo: "backup", versaoFormato: v2 ? 2 : 1, criadoEm: o.criadoEm, appVersao: o.appVersao, contagem, erros, dados: o };
}
// opcoes.substituirNovos: confirmação explícita exigida quando um backup v1 (sem os dados do sistema novo) vai substituir dados novos
export async function restaurarBackup(plano, opcoes = {}) {
  if (plano.erros.length) throw new Error("O backup tem registros inválidos; restauração cancelada para não misturar dados ruins.");
  if (plano.versaoFormato !== 2 && !opcoes.substituirNovos && (await dadosNovosNoAparelho()).total) throw new Error("Este backup é do formato antigo e não tem os dados do sistema novo deste aparelho. Confirme a substituição para continuar. Nada foi gravado.");
  const atual = await criarBackup("antes-da-restauracao");
  const o = plano.dados, v2 = plano.versaoFormato === 2;
  await DB.run(TODAS.concat(["recuperacao", "registro", "meta"]), t => {
    pontoRecuperacao(t, "Antes de restaurar um backup completo", null, snapTudo(atual));
    TODAS.forEach(s => t.clear(s));
    atual.meta.forEach(x => t.del("meta", x.k));
    o.materias.forEach(x => t.put("materias", x)); o.lacunas.forEach(x => t.put("lacunas", x)); (o.arquivadas || []).forEach(x => t.put("arquivadas", x));
    o.progresso.forEach(x => t.put("progresso", x)); (o.orfaos || []).forEach(x => { const y = Object.assign({}, x); delete y.n; t.add("orfaos", y); });
    if (v2) DB.STORES_NOVAS.forEach(s => (o[s] || []).forEach(x => t.put(s, x)));
    (o.meta || []).forEach(x => { if (v2 ? metaPersistente(x) : (x && /^pref:/.test(x.k))) t.put("meta", x); });
    registrar(t, "restaurar-backup", Object.assign({ formato: v2 ? 2 : 1 }, plano.contagem));
  });
  await podarRecuperacao();
  return plano.contagem;
}

/* ---------------- 4. pontos de recuperação ---------------- */
export async function listarRecuperacao() { return (await DB.getAll("recuperacao")).map(r => ({ n: r.n, criadoEm: r.criadoEm, motivo: r.motivo, escopo: r.escopo, materias: r.materias, n_lac: (r.dados.lacunas || []).length, n_prog: (r.dados.progresso || []).length, soProgresso: !!r.dados.soProgresso })).reverse(); }
// Pontos sem `dados.novas` foram criados antes do sistema novo (1.1.x) ou só guardam progresso. Voltar a um ponto antigo
// quando já existem dados do sistema novo (nas matérias do ponto, ou em qualquer lugar se o ponto é “tudo”) exige
// confirmação: esses dados são retirados (o estado volta a ser o do ponto) e ficam no ponto criado antes da volta.
export async function avaliarPonto(n) {
  const r = await DB.get("recuperacao", n);
  if (!r) throw new Error("Ponto de recuperação não encontrado.");
  const d = r.dados;
  if (d.soProgresso || d.novas) return { legado: false, novos: 0 };
  return { legado: true, novos: r.escopo === "tudo" ? (await dadosNovosNoAparelho()).total : contarNovas(await novasDe(r.materias)) };
}
export async function restaurarPonto(n, opcoes = {}) {
  const r = await DB.get("recuperacao", n);
  if (!r) throw new Error("Ponto de recuperação não encontrado.");
  const d = r.dados;
  const av = await avaliarPonto(n);
  if (av.novos && !opcoes.substituirNovos) throw new Error(`Este ponto é anterior ao sistema novo. Voltar a ele retira ${av.novos} registro(s) do sistema novo (memória, respostas, datas de estudo, marcadas ou sinalizações), que ficam guardados no ponto criado antes da volta. Confirme para continuar. Nada foi gravado.`);
  const novasAtual = r.escopo !== "tudo" && !d.soProgresso ? await novasDe(r.materias) : null;
  const atual = r.escopo === "tudo" ? await criarBackup("x") : snapDe(await estadoMaterias(r.materias));
  // 1.1.1: órfãos do ponto que hoje não estão ligados a estas matérias (ex.: órfãos sem matéria) também são capturados e substituídos,
  // para que a volta reponha exatamente o que havia e o novo ponto permita desfazê-la
  let ausentes = []; // órfãos que a volta vai recriar e que hoje não existem: o novo ponto os apaga se a volta for desfeita
  if (r.escopo !== "tudo" && !d.soProgresso) {
    const ja = new Set(atual.orfaos.map(x => x.n));
    const extra = (d.orfaos || []).map(x => x.n).filter(n => n !== undefined && !ja.has(n));
    const achados = extra.length ? await DB.getMany("orfaos", extra) : [];
    atual.orfaos = atual.orfaos.concat(achados.filter(Boolean));
    ausentes = extra.filter((n, i) => !achados[i]);
  }
  // 1.2.0: pontos “tudo” guardam também as stores novas e o meta persistente (`novas`); pontos antigos, sem `novas`, não as tocam
  await DB.run(TODAS.concat(["recuperacao", "registro", "meta"]), t => {
    pontoRecuperacao(t, `Antes de voltar ao ponto de ${new Date(r.criadoEm).toLocaleString("pt-BR")}`, r.escopo === "tudo" ? null : r.materias, d.soProgresso ? { materias: [], lacunas: [], arquivadas: [], progresso: atual.progresso, orfaos: [], soProgresso: true } : r.escopo === "tudo" ? snapTudo(atual) : { materias: atual.materias, lacunas: atual.lacunas, arquivadas: atual.arquivadas, progresso: atual.progresso, orfaos: atual.orfaos, orfaosAusentes: ausentes, novas: novasAtual });
    if (r.escopo === "tudo") {
      DADOS_V1.forEach(s => t.clear(s));
      if (d.novas) { DB.STORES_NOVAS.forEach(s => t.clear(s)); atual.meta.forEach(x => t.del("meta", x.k)); DB.STORES_NOVAS.forEach(s => (d.novas[s] || []).forEach(x => t.put(s, x))); (d.novas.meta || []).forEach(x => { if (metaPersistente(x)) t.put("meta", x); }); }
      else if (av.novos) { DB.STORES_NOVAS.forEach(s => t.clear(s)); atual.meta.forEach(x => { if (!/^pref:/.test(x.k)) t.del("meta", x.k); }); } // ponto antigo confirmado: estado anterior ao sistema novo
    }
    else {
      if (novasAtual) { // matérias: stores novas dessas matérias voltam ao que o ponto guardou (ponto antigo confirmado: ficam vazias)
        DB.STORES_NOVAS.forEach(s => novasAtual[s].forEach(x => t.del(s, x[CHAVE_NOVA[s]])));
        if (d.novas) DB.STORES_NOVAS.forEach(s => (d.novas[s] || []).forEach(x => t.put(s, x)));
      }
      const sets = d.soProgresso ? ["progresso"] : ["materias", "lacunas", "arquivadas", "progresso", "orfaos"];
      const cur = { materias: atual.materias.map(x => x.id), lacunas: atual.lacunas.map(x => x.uid), arquivadas: atual.arquivadas.map(x => x.uid), progresso: atual.progresso.map(x => x.uid), orfaos: atual.orfaos.map(x => x.n) };
      sets.forEach(s => cur[s].forEach(k => t.del(s, k)));
      if (!d.soProgresso) (d.orfaosAusentes || []).forEach(n => t.del("orfaos", n));
    }
    (d.materias || []).forEach(x => t.put("materias", x)); (d.lacunas || []).forEach(x => t.put("lacunas", x)); (d.arquivadas || []).forEach(x => t.put("arquivadas", x));
    (d.progresso || []).forEach(x => t.put("progresso", x)); (d.orfaos || []).forEach(x => t.put("orfaos", x));
    registrar(t, "voltar-ponto", { ponto: r.criadoEm, motivo: r.motivo });
  });
  await podarRecuperacao(6);
}

/* ---------------- 5. correções ---------------- */
const OPS = ["editar", "adicionar", "arquivar", "restaurar", "excluir", "editar-materia"];
export async function planejarCorrecoes(o, nomeArquivo) {
  if (detectar(o) !== FORMATOS.correcoes) throw new Error("Este arquivo não é um arquivo de correções (formato tj-correcoes).");
  if ((o.versaoFormato || 0) > VERSAO_FORMATO) throw new Error("Correções feitas para uma versão mais nova do app. Atualize o app antes.");
  if (!Array.isArray(o.operacoes) || !o.operacoes.length) throw new Error("Nenhuma operação no arquivo.");
  const mats = new Map((await DB.getAll("materias")).map(m => [m.id, m]));
  const cache = {};
  const L = async m => cache[m] || (cache[m] = { lac: new Map((await DB.getAll("lacunas", "materia", m)).map(x => [x.id, x])), arq: new Map((await DB.getAll("arquivadas", "materia", m)).map(x => [x.id, x])) });
  const plano = { tipo: "correcoes", arquivo: nomeArquivo || "", descricao: str(o.descricao, 500) ? o.descricao : "", ops: [] };
  const matsEdit = new Map();
  for (const [i, op] of o.operacoes.entries()) {
    const P = { i, op: op && op.op, materia: op && op.materia, id: op && (op.id || (op.lacuna && op.lacuna.id)), erros: [], antes: null, depois: null, campos: [] };
    plano.ops.push(P);
    if (!op || !OPS.includes(op.op)) { P.erros.push("operação desconhecida"); continue; }
    const M0 = matsEdit.get(op.materia) || mats.get(op.materia);
    if (!M0) { P.erros.push(`matéria ${op.materia} não existe no aparelho`); continue; }
    if (op.op === "editar-materia") {
      const c = op.campos || {}; const novo = mesclarMat(M0, limpaMat(Object.assign({}, c, { id: M0.id })));
      if (c.nome !== undefined) novo.nome = c.nome;
      const e = validarMateria(novo); if (e.length) { P.erros.push(...e); continue; }
      P.antes = { nome: M0.nome }; P.depois = { nome: novo.nome }; P.campos = Object.keys(c); P.mat = novo; matsEdit.set(M0.id, novo); continue;
    }
    const S = await L(op.materia);
    if (op.op === "adicionar") {
      const nova = limpaLac(op.lacuna || {}, op.materia); const e = validarLacuna(nova, M0, M0.imagens);
      if (S.lac.has(nova.id) || S.arq.has(nova.id)) e.push("já existe lacuna com esse id");
      if (nova.geracao !== undefined) e.push("atividades com “geracao” entram pelo banco no formato 2 (Importar lacunas), não por correções");
      if (e.length) { P.erros.push(...e); continue; }
      P.depois = nova; S.lac.set(nova.id, nova); continue;
    }
    const atual = S.lac.get(op.id), arq = S.arq.get(op.id);
    if (op.op === "editar") {
      if (!atual) { P.erros.push(arq ? "lacuna está arquivada (restaure antes)" : "lacuna não encontrada"); continue; }
      const c = op.campos || {};
      const bad = Object.keys(c).filter(k => !CONTEUDO.includes(k)); if (bad.length) { P.erros.push("campos não permitidos: " + bad.join(", ")); continue; }
      const nova = Object.assign(clone(atual), clone(c));
      const e = validarLacuna(nova, M0, M0.imagens); if (e.length) { P.erros.push(...e); continue; }
      P.antes = atual; P.depois = nova; P.campos = difLac(atual, nova); S.lac.set(op.id, nova); continue;
    }
    if (op.op === "arquivar") { if (!atual) { P.erros.push(arq ? "já está arquivada" : "lacuna não encontrada"); continue; } P.antes = atual; P.motivo = str(op.motivo, 300) ? op.motivo : ""; S.lac.delete(op.id); S.arq.set(op.id, atual); continue; }
    if (op.op === "restaurar") { if (!arq) { P.erros.push(atual ? "já está ativa" : "lacuna arquivada não encontrada"); continue; } P.antes = arq; S.arq.delete(op.id); S.lac.set(op.id, arq); continue; }
    if (op.op === "excluir") {
      if (op.confirmar !== true) { P.erros.push("exclusão exige \"confirmar\": true"); continue; }
      const alvo = atual || arq; if (!alvo) { P.erros.push("lacuna não encontrada"); continue; }
      if (geracaoDe(alvo) === 2) { P.erros.push("atividade da geração 2 não se exclui (use arquivar)"); continue; }
      P.antes = alvo; P.estava = atual ? "lacunas" : "arquivadas"; S.lac.delete(op.id); S.arq.delete(op.id); continue;
    }
  }
  plano.validas = plano.ops.filter(p => !p.erros.length).length;
  return plano;
}
export async function aplicarCorrecoes(plano) {
  const ops = plano.ops.filter(p => !p.erros.length);
  if (!ops.length) throw new Error("Nenhuma operação válida para aplicar.");
  const ids = [...new Set(ops.map(p => p.materia))];
  const est = await estadoMaterias(ids);
  const res = { editadas: 0, adicionadas: 0, arquivadas: 0, restauradas: 0, excluidas: 0, materias: 0, progressoGuardado: 0 };
  const snapC = snapDe(est); snapC.novas = await novasDe(ids);
  const agora = new Date().toISOString();
  await DB.run(["materias", "lacunas", "arquivadas", "progresso", "orfaos", "recuperacao", "registro"], t => {
    pontoRecuperacao(t, `Antes de aplicar as correções ${plano.arquivo}`, ids, snapC);
    for (const p of ops) {
      const u = uidOf(p.materia, p.id);
      if (p.op === "editar-materia") { t.put("materias", Object.assign({}, p.mat, { atualizadoEm: agora })); res.materias++; }
      else if (p.op === "editar") { t.put("lacunas", Object.assign({}, p.depois, { corrigidaEm: agora })); res.editadas++; }
      else if (p.op === "adicionar") { t.put("lacunas", p.depois); res.adicionadas++; }
      else if (p.op === "arquivar") { t.del("lacunas", u); t.put("arquivadas", Object.assign({}, p.antes, { arquivadaEm: agora, motivo: p.motivo || "correção" })); res.arquivadas++; }
      else if (p.op === "restaurar") { const x = Object.assign({}, p.antes); delete x.arquivadaEm; delete x.motivo; t.del("arquivadas", u); t.put("lacunas", x); res.restauradas++; }
      else if (p.op === "excluir") {
        t.del(p.estava, u);
        const pr = est[p.materia].prog.find(r => r.uid === u);
        if (pr) { t.del("progresso", u); t.add("orfaos", { materia: p.materia, id: p.id, v: toArr(pr), v4: true, motivo: "lacuna excluída", lacuna: p.antes, origem: plano.arquivo, quando: agora }); res.progressoGuardado++; }
        res.excluidas++;
      }
    }
    registrar(t, "aplicar-correcoes", Object.assign({ arquivo: plano.arquivo, descricao: plano.descricao }, res));
  });
  await podarRecuperacao();
  return res;
}
// Ações diretas pelo app (sem JSON): arquivar / restaurar / excluir uma lacuna
export async function acaoLacuna(op, materia, id) {
  const o = { formato: FORMATOS.correcoes, versaoFormato: 1, operacoes: [{ op, materia, id, confirmar: op === "excluir" ? true : undefined }] };
  const p = await planejarCorrecoes(o, `ação manual (${op})`);
  if (p.ops[0].erros.length) throw new Error(p.ops[0].erros.join("; "));
  return aplicarCorrecoes(p);
}

/* ---------------- 6. verificação de integridade ---------------- */
export async function verificarIntegridade() {
  const [mats, lac, arq, prog, orf] = await Promise.all(["materias", "lacunas", "arquivadas", "progresso", "orfaos"].map(s => DB.getAll(s)));
  const M = new Map(mats.map(m => [m.id, m]));
  const problemas = [];
  const add = (tipo, txt, reparo) => problemas.push({ tipo, txt, reparo });
  mats.forEach(m => { const e = validarMateria(m); if (e.length) add("materia", `Matéria ${m.id}: ${e.join("; ")}`); });
  const existe = new Set();
  for (const [lista, nome] of [[lac, "Lacuna"], [arq, "Arquivada"]]) for (const L of lista) {
    existe.add(L.uid);
    const m = M.get(L.materia);
    if (!m) { add("lacuna", `${nome} ${L.uid}: matéria inexistente`); continue; }
    if (L.uid !== uidOf(L.materia, L.id)) add("lacuna", `${nome} ${L.uid}: identificador incoerente`);
    const e = validarLacuna(L, m, m.imagens); if (e.length) add("lacuna", `${nome} ${L.uid}: ${e.join("; ")}`);
  }
  const ativos = new Set(lac.map(x => x.uid));
  arq.forEach(L => { if (ativos.has(L.uid)) add("lacuna", `${L.uid} está ativa e arquivada ao mesmo tempo`); });
  const semLacuna = [];
  prog.forEach(r => { if (!valido(toArr(r)) || r.uid !== uidOf(r.materia, r.id)) add("progresso", `Progresso ${r.uid}: valores inválidos`); if (!existe.has(r.uid)) semLacuna.push(r); });
  if (semLacuna.length) add("progresso", `${semLacuna.length} registros de progresso sem lacuna correspondente`, "orfanizar");
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const persist = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => null) : null;
  const novas = await Promise.all(DB.STORES_NOVAS.map(s => DB.count(s)));
  const contagem = { materias: mats.length, lacunas: lac.length, arquivadas: arq.length, progresso: prog.length, orfaos: orf.length }; DB.STORES_NOVAS.forEach((s, i) => { contagem[s] = novas[i]; });
  return { problemas, contagem, semLacuna, armazenamento: est, persistente: persist, verificadoEm: new Date().toISOString() };
}
export async function orfanizarSemLacuna(regs) {
  const agora = new Date().toISOString();
  await DB.run(["progresso", "orfaos", "registro"], t => {
    regs.forEach(r => { t.del("progresso", r.uid); t.add("orfaos", { materia: r.materia, id: r.id, v: toArr(r), v4: true, motivo: "sem correspondência", origem: "verificação de integridade", quando: agora }); });
    registrar(t, "integridade-orfanizar", { n: regs.length });
  });
}
export async function reconciliarOrfaos() {
  // reaproveita a lógica da importação: “planeja” um histórico com os órfãos válidos de cada matéria
  const orf = await DB.getAll("orfaos");
  const mats = await DB.getAll("materias");
  const g2 = new Set((await DB.getAllKeys("lacunas", "geracao", 2)).concat(await DB.getAllKeys("arquivadas", "geracao", 2)));
  let resolvidos = 0, conflitos = 0;
  const porMat = []; // 1.1.1: tudo numa transação só, com ponto de recuperação (antes apagava órfãos sem ponto)
  for (const M of mats) {
    const chaves = chavesDe(M);
    const meus = orf.filter(o => REPROC.includes(o.motivo) && (o.materia === M.id || (!o.materia && chaves.includes(o.app))));
    if (!meus.length) continue;
    const [lac, prog] = await Promise.all([DB.getAllKeys("lacunas", "materia", M.id), DB.getAll("progresso", "materia", M.id)]);
    const ativos = new Set(lac.map(u => u.slice(M.id.length + 1)));
    const local = new Map(prog.map(r => [r.id, toArr(r)]));
    const ops = [];
    for (const o of meus) {
      let id = o.id, v = o.v;
      if (!o.v4 && o.app && o.app === (M.legado || {}).chaveAntiga) { id = (M.legadoIndice || {})[o.id]; v = id ? migrateV3({ it: { [o.id]: o.v } }, M.legadoIndice)[id] : null; }
      if (id && !ativos.has(id) && (M.aliases || {})[id]) id = M.aliases[id];
      if (!id || !v || !ativos.has(id) || g2.has(uidOf(M.id, id))) continue;
      const c = classificar(local.get(id) || null, v);
      if (c === "conflito") { conflitos++; ops.push({ o, id, conflito: true }); continue; }
      ops.push({ o, id, v: (c === "importar" || c === "atualizar") ? v : null });
      if (c === "importar" || c === "atualizar") local.set(id, v);
      resolvidos++;
    }
    if (ops.length) porMat.push({ M, ops });
  }
  if (!porMat.length) return { resolvidos, conflitos };
  const ids = porMat.map(x => x.M.id);
  const snap = snapDe(await estadoMaterias(ids));
  const ja = new Set(snap.orfaos.map(x => x.n));
  snap.orfaos = snap.orfaos.concat(porMat.flatMap(x => x.ops.map(y => y.o)).filter(o => !ja.has(o.n))); snap.novas = await novasDe(ids);
  await DB.run(["progresso", "orfaos", "recuperacao", "registro"], t => {
    pontoRecuperacao(t, "Antes de reassociar órfãos", ids, snap);
    for (const { M, ops } of porMat) {
      ops.forEach(x => { if (x.conflito) { t.put("orfaos", Object.assign({}, x.o, { materia: M.id, motivo: "conflito", idNovo: x.id })); return; } if (x.v) t.put("progresso", fromArr(M.id, x.id, x.v)); t.del("orfaos", x.o.n); });
      registrar(t, "reconciliar-orfaos", { materia: M.id, n: ops.length });
    }
  });
  await podarRecuperacao();
  return { resolvidos, conflitos };
}
/* ---------------- 7. índice das lacunas (para o Claude consultar sem abrir os bancos) ---------------- */
export const CAMPOS_INDICE = ["id", "assunto", "artigo", "ref", "tipo", "resposta", "enunciado"];
const compacta = L => [L.id, L.assunto, L.artigo ?? null, L.ref ?? null, L.tipo, L.resposta, L.enunciado];
// 1.2.0: campos extras do índice, à parte das linhas de 7 campos (compatível com o conferir_indice.py); só para atividades fora do padrão
export const CAMPOS_EXTRAS = ["nOpcoes", "geracao", "relevancia", "nucleo"];
const extraDe = L => { const n = Array.isArray(L.opcoes) ? L.opcoes.length : 3, g = geracaoDe(L); return n === 3 && g === 1 && L.relevancia === undefined && L.nucleo === undefined ? null : [n, g, L.relevancia ?? null, L.nucleo ?? null]; };
export async function gerarIndice(appVersao, partOfFn) {
  const [mats, lac, arq] = await Promise.all(["materias", "lacunas", "arquivadas"].map(s => DB.getAll(s)));
  const out = { formato: "tj-indice", versaoFormato: 1, geradoEm: new Date().toISOString(), appVersao: appVersao || "", total: lac.length, totalArquivadas: arq.length, camposLacuna: CAMPOS_INDICE, materias: [] };
  for (const M of mats.slice().sort((a, b) => a.id.localeCompare(b.id))) {
    const L = lac.filter(x => x.materia === M.id).sort((a, b) => a.ordem - b.ordem);
    const A = arq.filter(x => x.materia === M.id).sort((a, b) => a.ordem - b.ordem);
    const conta = f => { const c = {}; L.forEach(x => { const k = f(x); if (k !== undefined && k !== null) c[k] = (c[k] || 0) + 1; }); return c; };
    const porTipo = conta(x => x.tipo), porAss = conta(x => x.assunto), porArt = conta(x => x.artigo);
    const assMod = new Map((M.assuntos || []).map(a => [a.id, a.modulo]));
    const porMod = conta(x => assMod.get(x.assunto));
    const partes = {};
    if (partOfFn) L.forEach(x => { if (x.artigo === undefined) return; const pk = partOfFn(x.ref, x.tipo, x.enunciado)[1]; (partes[x.artigo] = partes[x.artigo] || {})[pk] = ((partes[x.artigo] || {})[pk] || 0) + 1; });
    const nums = (M.assuntos || []).map(a => /^t(\d+)$/.exec(a.id)).filter(Boolean).map(m => +m[1]);
    const maxOrd = (arr, k = "ordem") => arr.reduce((m, x) => Math.max(m, typeof x[k] === "number" ? x[k] : -1), -1);
    out.materias.push({
      id: M.id, nome: M.nome, ordemSequencial: !!M.ordemSequencial, total: L.length, arquivadas: A.length,
      legado: { chaveArtefato: (M.legado || {}).chaveArtefato || "", chaveAntiga: (M.legado || {}).chaveAntiga || "" },
      aliasesQtd: Object.keys(M.aliases || {}).length, imagens: Object.keys(M.imagens || {}),
      tipos: (M.tipos || []).map(t => ({ id: t.id, nome: t.nome, nomeCompleto: t.nomeCompleto || t.nome, cor: t.cor || "", n: porTipo[t.id] || 0 })),
      modulos: (M.modulos || []).map(m => ({ id: m.id, nome: m.nome, descricao: m.descricao || "", n: porMod[m.id] || 0 })),
      assuntos: (M.assuntos || []).slice().sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0)).map(a => ({ id: a.id, modulo: a.modulo, nome: a.nome, ordem: a.ordem, n: porAss[a.id] || 0 })),
      artigos: (M.artigos || []).slice().sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0)).map(a => ({ id: a.id, assunto: a.assunto, rotulo: a.rotulo, titulo: a.titulo || "", contexto: a.contexto || "", ordem: a.ordem, n: porArt[a.id] || 0, partes: partes[a.id] || {} })),
      proximos: { idAssunto: nums.length ? "t" + String(Math.max(...nums) + 1).padStart(3, "0") : "t000", ordemAssunto: maxOrd(M.assuntos || []) + 1, ordemArtigo: maxOrd(M.artigos || []) + 1, ordemLacuna: Math.max(maxOrd(L), maxOrd(A)) + 1 },
      lacunas: L.map(compacta), lacunasArquivadas: A.map(compacta),
    });
    const ex = {}; L.concat(A).forEach(x => { const e = extraDe(x); if (e) ex[x.id] = e; });
    if (Object.keys(ex).length) { out.materias[out.materias.length - 1].extras = ex; out.camposExtras = CAMPOS_EXTRAS; }
  }
  return out;
}

export async function apagarConteudo() {
  const atual = await criarBackup("antes-de-apagar");
  await DB.run(TODAS.concat(["recuperacao", "registro", "meta"]), t => {
    pontoRecuperacao(t, "Antes de apagar o conteúdo do aparelho", null, snapTudo(atual));
    TODAS.forEach(s => t.clear(s));
    t.put("meta", { k: "respostasDesdeBackup", v: 0 });
    registrar(t, "apagar-conteudo", atual.lacunas.length + " lacunas");
  });
  await podarRecuperacao();
}
export { today };

// Conflitos guardados como órfãos (descobertos ao importar um banco depois do histórico): o usuário decide
export async function resolverOrfaoConflito(n, escolha) {
  const o = await DB.get("orfaos", n); if (!o || o.motivo !== "conflito") throw new Error("Conflito não encontrado.");
  await DB.run(["progresso", "orfaos", "registro"], t => {
    if (escolha === "arquivo") { t.put("progresso", fromArr(o.materia, o.idNovo || o.id, o.v)); t.del("orfaos", n); }
    else t.put("orfaos", Object.assign({}, o, { motivo: "mantido o do aparelho" }));
    registrar(t, "resolver-conflito-orfao", { materia: o.materia, id: o.idNovo || o.id, escolha });
  });
}
