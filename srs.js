// srs.js — regras de estudo herdadas dos artefatos (template6). NÃO ALTERAR sem autorização do usuário.
// Estado de uma lacuna: [s, p, due, ok, err]
//   s: "c" (em revisão) | "d" (dominada); ausente = nova
//   p: degrau atual (0..4); due: dia local (número) da próxima revisão; ok/err: contagens
export const STEPS = [1, 3, 7, 14];

// Dia local como número inteiro (igual aos artefatos)
export const today = () => { const d = new Date(); return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000); };

// ID das lacunas: FNV-1a 32 bits de `enunciado|resposta`, em base 36 (igual aos artefatos)
export const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

// Resultado de uma resposta. Devolve {novo, agenda, mudou}
// modo: "rev" | "new" | "free"; retry: repescagem
export function answer(s, good, modo, retry, t = today()) {
  const okN = (s && s[3]) || 0, erN = (s && s[4]) || 0;
  if (good) {
    if (retry) return { novo: s, agenda: "Repescagem: a agenda continua a mesma.", mudou: false };
    if (modo === "free") {
      if (s) { const n = s.slice(); n[3] = okN + 1; return { novo: n, agenda: s[0] === "d" ? "Continua dominada." : "Agenda mantida.", mudou: true }; }
      return { novo: s, agenda: "No treino livre o acerto não muda a agenda.", mudou: false };
    }
    const p = s ? s[1] + 1 : 1;
    if (p >= STEPS.length) return { novo: ["d", p, t, okN + 1, erN], agenda: "Dominada: passou pelas revisões de 3, 7 e 14 dias.", mudou: true };
    return { novo: ["c", p, t + STEPS[p], okN + 1, erN], agenda: `Próxima revisão ${fmtDays(STEPS[p])}.`, mudou: true };
  }
  if (retry) return { novo: s, agenda: "Continua marcada para amanhã.", mudou: false };
  return { novo: ["c", 0, t + 1, okN, erN + 1], agenda: "Volta amanhã.", mudou: true };
}
export const fmtDays = n => n === 1 ? "amanhã" : `daqui a ${n} dias`;

// Partes do artigo (template6). Atualidades não usa (não tem artigos).
const ROMV = { I: 1, V: 5, X: 10, L: 50 };
const rom = k => { let n = 0; for (let i = 0; i < k.length; i++) { const c = ROMV[k[i]], d = ROMV[k[i + 1]] || 0; n += c < d ? -c : c; } return n; };
export function partOf(ref, k, s) {
  const r = String(ref || "");
  if (k === "S" || /^súmula/i.test(r)) return [900, "Súmulas"];
  if (r === "quadro") return [930, "Quadro resumido"];
  if (r === "lei") return [0, "Lei seca"];
  if (r === "nota") return /\bST[FJ]\b/.test(s) && !/Súmula/.test(s) ? [910, "Jurisprudência"] : [920, "Anotações"];
  if (/^caput/.test(r)) return [0, "Caput"];
  if (r === "pena") return [50, "Pena"];
  let m = r.match(/^([IVX]+)\b(.*)$/);
  if (m) { const rest = m[2].trim(); return [rom(m[1]) || 40, rest && /^(a|e)\s/.test(rest) ? `Incisos ${r}` : `Inciso ${m[1]}`]; }
  if (/^par[aá]grafo único/i.test(r)) return [100, "Parágrafo único"];
  m = r.match(/^§§?\s*(\d+)º?(-[A-Z])?/);
  if (m) { const n = +m[1], x = m[2] || ""; return [100 + n + (x ? (x.charCodeAt(1) - 64) / 100 : 0), `§ ${n}${n < 10 ? "º" : ""}${x}`]; }
  return [800, r];
}

// Junção de duas entradas que viraram a mesma lacuna (MIG2 dos artefatos): pior status, menor degrau, menor data, soma das contagens
export function mergeAlias(c, v) {
  if (!c) return v.slice();
  const w = (c[0] === "d" && v[0] === "d") ? "d" : "c";
  const p = Math.min(c[1] || 0, v[1] || 0);
  const due = Math.min(c[0] === "d" ? Infinity : c[2], v[0] === "d" ? Infinity : v[2]);
  return [w, p, due === Infinity ? Math.max(c[2], v[2]) : due, (c[3] || 0) + (v[3] || 0), (c[4] || 0) + (v[4] || 0)];
}

// Migração da versão antiga v3 (MIG = índice antigo → id novo), igual aos artefatos
export function migrateV3(old, MIG) {
  const it = {}; if (!old || !old.it) return it;
  for (const k in old.it) { const n = MIG[k]; const v = old.it[k]; if (!n || !Array.isArray(v)) continue; const p = v[1] || 0; it[n] = [v[0], p, v[2], v[0] === "d" ? Math.max(p, 1) : p, p === 0 && v[0] === "c" ? 1 : 0]; }
  return it;
}

export const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
// Novas: mistura os assuntos (template6, quando a matéria não é sequencial)
export const interleave = (L, key = d => d.t) => { const g = {}; shuffle(L).forEach(d => { const k = key(d); (g[k] = g[k] || []).push(d); }); const ks = shuffle(Object.keys(g)); const out = []; let any = true; while (any) { any = false; for (const k of ks) { if (g[k].length) { out.push(g[k].shift()); any = true; } } } return out; };
