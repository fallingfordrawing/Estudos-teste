// memoria.js — memória adaptativa (FSRS-6, parâmetros padrão) do app de estudos TJ-SP. Etapa 4.3.
// Funções puras: sem DOM, sem banco e sem relógio próprio (o dia é sempre passado por quem chama).
// Implementação própria das fórmulas do FSRS-6. Referência conferida nos testes: ts-fsrs 6.0.1
// (open-spaced-repetition, licença MIT), com o modo de curto prazo desligado e sem variação aleatória.
// Diferenças intencionais: só a 1ª resposta do dia altera a memória (sem passos de minutos); a nota 4 (Fácil) não é usada.

export const W = Object.freeze([0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
  1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]);
export const RET_PADRAO = 0.9;   // [EXPERIMENTAL] retenção-alvo
export const IVL_MAX = 365;      // intervalo máximo (dias)
const S_MIN = 0.001, S_MAX = 36500;
const rd = x => Math.round(x * 1e8) / 1e8;
const cl = (x, a, b) => Math.min(Math.max(x, a), b);
const DECAY = -W[20];
const FACTOR = rd(Math.exp(Math.log(0.9) / DECAY) - 1);

// Resposta declarada → nota da memória (E4-04): chute = esquecimento; dúvida = Hard; acerto = Good
export const NOTA = Object.freeze({ erro: 1, chute: 1, duvida: 2, acerto: 3 });
export const notaDe = r => NOTA[r] || 0;

// Chave da memória: uma por núcleo (versões alternativas compartilham); sem núcleo, a própria atividade
export const chave = (materia, atividade) => materia + "#" + (atividade.nucleo || atividade.id);

// Probabilidade de lembrar depois de t dias, com estabilidade S
export const recordacao = (t, S) => rd(Math.pow(1 + FACTOR * Math.max(t, 0) / S, DECAY));
// R de um estado num dia (null se nunca respondido)
export const rNoDia = (est, dia) => est ? recordacao(dia - est.ultima, est.S) : null;
// Intervalo (dias) que leva R até a retenção-alvo
export const intervaloBruto = (S, ret = RET_PADRAO) => Math.max(Math.round(S / FACTOR * (Math.pow(ret, 1 / DECAY) - 1)), 1);

const d0 = g => rd(W[4] - Math.exp((g - 1) * W[5]) + 1);
const D0_FACIL = d0(4);
function proxD(D, g) {
  const nd = D + rd(-W[6] * (g - 3) * (10 - D) / 9);
  return cl(rd(W[7] * D0_FACIL + (1 - W[7]) * nd), 1, 10);
}
function sAcerto(D, S, r, g) {
  const hp = g === 2 ? W[15] : 1;
  return rd(cl(S * (1 + Math.exp(W[8]) * (11 - D) * Math.pow(S, -W[9]) * (Math.exp((1 - r) * W[10]) - 1) * hp), S_MIN, S_MAX));
}
function sErro(D, S, r) {
  const sf = rd(cl(W[11] * Math.pow(D, -W[12]) * (Math.pow(S + 1, W[13]) - 1) * Math.exp((1 - r) * W[14]), S_MIN, S_MAX));
  return cl(rd(S), S_MIN, sf); // sem curto prazo: nunca acima da estabilidade anterior
}

// Estado {S, D} depois de uma nota g (1..3), t dias depois da última resposta
export function estadoApos(est, t, g) {
  if (!est) return { S: cl(W[g - 1], S_MIN, S_MAX), D: cl(d0(g), 1, 10) };
  const r = recordacao(t, est.S);
  return { S: g === 1 ? sErro(est.D, est.S, r) : sAcerto(est.D, est.S, r, g), D: proxD(est.D, g) };
}

// Intervalos em ordem crescente (Erro < Dúvida < Acerto), como a ts-fsrs
function intervaloOrdenado(est, t, g, ret, max) {
  let sd;
  for (let i = 1; i <= g; i++) {
    const iv = intervaloBruto(estadoApos(est, t, i).S, ret);
    sd = sd === undefined ? Math.min(iv, max) : Math.min(Math.max(iv, sd + 1), max);
  }
  return sd;
}

// Faixa da variação aleatória (mesma regra da ts-fsrs)
const FUZZ = [[2.5, 7, 0.15], [7, 20, 0.1], [20, Infinity, 0.05]];
export function faixaVariacao(ivl, decorridos = 0, max = IVL_MAX) {
  let delta = 1;
  for (const [a, b, f] of FUZZ) delta += f * Math.max(Math.min(ivl, b) - a, 0);
  ivl = Math.min(ivl, max);
  let lo = Math.max(2, Math.round(ivl - delta));
  const hi = Math.min(Math.round(ivl + delta), max);
  if (ivl > decorridos) lo = Math.max(lo, decorridos + 1);
  return [Math.min(lo, hi), hi];
}
// Sorteio repetível (mesma chave e dia → mesmo valor)
function sorteio(semente) {
  let h = 2166136261;
  for (let i = 0; i < semente.length; i++) { h ^= semente.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * Aplica uma resposta à memória. est: {S, D, ultima, prox, reps, lapsos, nota, ld} ou null (nunca respondida).
 * nota: 1 | 2 | 3; dia: dia local (inteiro). op: {ret, max, variar: semente (string) ou falso}.
 * Devolve o novo estado (sem chave/matéria: quem grava acrescenta).
 */
export function responder(est, nota, dia, op = {}) {
  if (![1, 2, 3].includes(nota)) throw new Error("nota inválida: " + nota);
  const ret = op.ret || RET_PADRAO, max = op.max || IVL_MAX;
  const t = est ? Math.max(dia - est.ultima, 0) : 0;
  const { S, D } = estadoApos(est, t, nota);
  let ivl = intervaloOrdenado(est, t, nota, ret, max);
  if (op.variar && ivl >= 2.5) {
    const [lo, hi] = faixaVariacao(ivl, t, max);
    const piso = nota > 1 ? intervaloOrdenado(est, t, nota - 1, ret, max) + 1 : 1;
    ivl = Math.max(Math.floor(sorteio(op.variar + "|" + dia) * (hi - lo + 1) + lo), Math.min(piso, hi));
  }
  const ld = (est && est.ld ? est.ld.filter(x => x > dia - 60) : []);
  if (nota === 1 && est && !ld.includes(dia)) ld.push(dia);
  return {
    S, D, ultima: dia, prox: dia + ivl, ivl, nota,
    reps: (est ? est.reps || 0 : 0) + 1,
    lapsos: (est ? est.lapsos || 0 : 0) + (nota === 1 && est ? 1 : 0),
    ld: ld.slice(-6)
  };
}

// Erros (lapsos) em dias diferentes dentro de uma janela
export const lapsosNaJanela = (est, dia, janela = 30) => est && est.ld ? est.ld.filter(x => x > dia - janela).length : 0;
// Dominada (conquista) [EXPERIMENTAL]: S ≥ 60 dias e última nota ≥ 2
export const dominada = (est, sMin = 60) => !!est && est.S >= sMin && est.nota >= 2;
