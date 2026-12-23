// Servidor do "Minhas finanças": confere a senha e lê os dados no Pluggy.
// Não guarda nem registra saldos. As chaves ficam nos segredos do Worker:
//   PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET, PLUGGY_ITENS e SENHA_DO_APP
const PLUGGY = 'https://api.pluggy.ai';
const SESSION_DAYS = 60;
const MIN_PASSWORD = 12;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const enc = new TextEncoder();

class Fail extends Error {
  constructor(status, erro, extra) { super(erro); this.status = status; this.body = { erro, ...extra }; }
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});

/* ---------- configuração ---------- */
// "Santander: id, XP: id". O nome é opcional.
export function parseItems(text = '') {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(UUID)) {
    const label = text.slice(from, m.index).replace(/^[\s,;]+|[\s:=]+$/g, '').trim();
    from = m.index + m[0].length;
    if (!out.some(x => x.id === m[0].toLowerCase())) out.push({ id: m[0].toLowerCase(), label });
  }
  return out;
}

function missing(env) {
  const list = ['PLUGGY_CLIENT_ID', 'PLUGGY_CLIENT_SECRET', 'PLUGGY_ITENS', 'SENHA_DO_APP'].filter(k => !String(env[k] ?? '').trim());
  if (!list.includes('PLUGGY_ITENS') && !parseItems(env.PLUGGY_ITENS).length) list.push('PLUGGY_ITENS (não achei nenhum Item ID nele)');
  if (!list.includes('SENHA_DO_APP') && env.SENHA_DO_APP.length < MIN_PASSWORD) list.push(`SENHA_DO_APP (use pelo menos ${MIN_PASSWORD} caracteres)`);
  if (!env.LIMITE) list.push('LIMITE (publique com o wrangler.jsonc do projeto)');
  return list;
}

/* ---------- sessão ---------- */
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function sign(env, text) {
  // trocar a senha ou o segredo do Pluggy derruba as sessões abertas
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`sessao\n${env.SENHA_DO_APP}\n${env.PLUGGY_CLIENT_SECRET}`));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

async function same(a, b) { // compara sem revelar em que ponto difere
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const p = new Uint8Array(x), q = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i];
  return diff === 0;
}

const cookie = (value, age) => `__Host-sessao=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

async function logged(request, env) {
  const m = (request.headers.get('cookie') ?? '').match(/(?:^|;\s*)__Host-sessao=(\d+)\.([0-9a-f]{64})/);
  return !!m && Number(m[1]) > Date.now() && same(m[2], await sign(env, m[1]));
}

async function login(request, env) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'sem-ip';
  const checks = await Promise.all([env.LIMITE.limit({ key: `ip:${ip}` }), env.LIMITE_GERAL.limit({ key: 'login' })]);
  if (checks.some(c => !c.success)) throw new Fail(429, 'muitas_tentativas');
  const body = await request.json().catch(() => null);
  const senha = typeof body?.senha === 'string' ? body.senha.slice(0, 500) : '';
  if (!(await same(senha, env.SENHA_DO_APP))) throw new Fail(401, 'senha_errada');
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return json({ ok: true }, 200, { 'set-cookie': cookie(`${exp}.${await sign(env, exp)}`, SESSION_DAYS * 86400) });
}

/* ---------- Pluggy ---------- */
let cached = { key: '', until: 0, of: '' };

async function apiKey(env, renew = false) {
  const of = `${env.PLUGGY_CLIENT_ID}\n${env.PLUGGY_CLIENT_SECRET}`;
  if (!renew && cached.of === of && cached.until > Date.now()) return cached.key;
  const r = await fetch(`${PLUGGY}/auth`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: env.PLUGGY_CLIENT_ID.trim(), clientSecret: env.PLUGGY_CLIENT_SECRET.trim() }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.apiKey) throw new Fail(502, 'pluggy_chave', { detalhe: String(body.codeDescription ?? body.code ?? r.status).slice(0, 60) });
  cached = { key: body.apiKey, until: Date.now() + 100 * 60e3, of }; // a chave vale 2 horas
  return cached.key;
}

async function get(env, path) {
  for (const renew of [false, true]) {
    const r = await fetch(PLUGGY + path, { headers: { 'x-api-key': await apiKey(env, renew) } });
    if ((r.status === 401 || r.status === 403) && !renew) continue;
    if (!r.ok) throw new Fail(502, 'pluggy_leitura', { detalhe: String(r.status) });
    return r.json();
  }
}

async function pages(env, path) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const r = await get(env, `${path}&pageSize=500&page=${page}`);
    out.push(...(r.results ?? []));
    if (page >= (r.totalPages ?? 1)) return out;
  }
  throw new Fail(502, 'pluggy_leitura', { detalhe: 'muitas páginas' }); // lista incompleta pareceria venda
}

const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const brl = x => !x.currencyCode || x.currencyCode === 'BRL';
const cents = x => Math.round(x * 100) / 100;

export function mapClass(x) {
  const s = x.subtype;
  if (s === 'TREASURY') return 'Tesouro Direto';
  if (s === 'REAL_ESTATE_FUND') return 'Fundos imobiliários';
  if (s === 'BDR') return 'BDR';
  if (x.type === 'ETF' || s === 'ETF') return 'ETF';
  if (s === 'STOCK') return 'Ações';
  if (x.type === 'FIXED_INCOME') return 'Renda fixa';
  if (x.type === 'MUTUAL_FUND') return 'Fundos';
  return 'Outros';
}

export function mapInvestment(x) {
  const cls = mapClass(x), market = ['Ações', 'Fundos imobiliários', 'ETF', 'BDR'].includes(cls);
  const value = num(x.balance) ?? num(x.amount) ?? 0;
  if (x.status === 'TOTAL_WITHDRAWAL' || !(value > 0)) return null;
  // em ação e FII o valor original pode ser por cota, então só uso nos outros tipos e quando faz sentido
  const paid = num(x.amountOriginal);
  const cost = !market && paid > 0 && paid > value / 5 && paid < value * 5 ? paid : 0;
  const code = market ? String(x.code ?? '').trim().toUpperCase() : '';
  return { ext: x.id, name: String(code || x.name || 'Investimento').slice(0, 120), code, cls, cost: cents(cost), qty: market ? num(x.quantity) ?? 0 : 0, value: cents(value) };
}

export function mapAccount(x) {
  const name = String(x.marketingName || x.name || 'Conta').slice(0, 80);
  const last4 = String(x.number ?? '').replace(/\D/g, '').slice(-4);
  if (x.type === 'CREDIT') {
    const limit = num(x.creditData?.creditLimit), free = num(x.creditData?.availableCreditLimit);
    const used = limit !== null && free !== null ? limit - free : num(x.balance) ?? 0;
    return { card: true, ext: x.id, name, num: last4 || '0000', limit: cents(limit ?? 0), used: cents(used), semLimite: limit === null };
  }
  return { card: false, ext: x.id, name, num: last4, kind: x.subtype === 'SAVINGS_ACCOUNT' ? 'Poupança' : 'Conta corrente', value: cents(num(x.balance) ?? 0) };
}

/* ---------- entradas e gastos ---------- */
const MONTHS = 12; // o Pluggy entrega até 12 meses
const day = ms => new Date(ms - 3 * 36e5).toISOString().slice(0, 10); // dia no horário de Brasília

export function firstDay(now = Date.now()) {
  const [y, m] = day(now).split('-').map(Number);
  return new Date(Date.UTC(y, m - MONTHS, 1)).toISOString().slice(0, 10);
}

export function mapMove(x, card, today) {
  const raw = num(x.amountInAccountCurrency) ?? (brl(x) ? num(x.amount) : null);
  const at = Date.parse(x.date);
  if (!raw || Number.isNaN(at)) return null;
  // meia-noite exata em UTC é só a data; com hora, converto para Brasília
  const d = /T00:00:00(\.0+)?Z$|^\d{4}-\d\d-\d\d$/.test(x.date) ? x.date.slice(0, 10) : day(at);
  if (d > today) return null; // parcela futura ou pagamento agendado
  // no cartão o sinal vem invertido, então a direção sai do tipo
  const out = x.type === 'DEBIT' || (x.type !== 'CREDIT' && (card ? raw > 0 : raw < 0));
  const { payer, receiver } = x.paymentData ?? {};
  const doc = p => String(p?.documentNumber?.value ?? '').replace(/\D/g, '');
  const text = String(x.description || x.descriptionRaw || 'Sem descrição').replace(/\s+/g, ' ').trim();
  const who = String((out ? receiver : payer)?.name ?? '').trim();
  const full = who && !text.toLowerCase().includes(who.toLowerCase()) ? `${text} ${who}` : text;
  const shop = String(x.merchant?.name || x.merchant?.businessName || '').trim();
  const m = { id: String(x.id), d, v: cents(out ? -Math.abs(raw) : Math.abs(raw)), n: (shop || full).slice(0, 90), acc: x.accountId };
  if (shop) m.t = full.slice(0, 90);
  if (x.category) m.c = String(x.category).slice(0, 60);
  if (card) m.k = 1;
  if (doc(payer) && doc(payer) === doc(receiver)) m.eu = 1; // mesmo CPF dos dois lados; o CPF não sai daqui
  return m;
}

async function moves(env, accountId, card, from) {
  const out = [], today = day(Date.now());
  let query = `accountId=${accountId}&dateFrom=${from}`;
  for (let i = 0; i < 6; i++) {
    const r = await get(env, `/v2/transactions?${query}`);
    out.push(...(r.results ?? []).map(x => mapMove({ accountId, ...x }, card, today)).filter(Boolean));
    if (!r.next) return { list: out, cut: false };
    query = String(r.next).replace(/^[^?]*\?/, '');
  }
  return { list: out, cut: true };
}

async function readItem(env, { id, label }) {
  const base = { id, nome: label || 'Conexão', ok: false, contas: [], cartoes: [], ativos: [], movs: null, desde: firstDay(), aviso: '' };
  try {
    const item = await get(env, `/items/${id}`);
    base.nome = label || item.connector?.name || base.nome;
    base.atualizado = item.lastUpdatedAt ?? null;
    base.vence = item.consentExpiresAt ?? null;
    const expired = base.vence && Date.parse(base.vence) < Date.now();
    if (expired || item.status === 'LOGIN_ERROR') return { ...base, aviso: 'A autorização venceu ou foi recusada. Renove no Meu Pluggy.' };
    const [accounts, investments] = await Promise.all([pages(env, `/accounts?itemId=${id}`), pages(env, `/investments?itemId=${id}`)]);
    const acc = accounts.filter(brl).map(mapAccount);
    const foreign = accounts.length + investments.length - acc.length - investments.filter(brl).length;
    const notes = [];
    if (item.status === 'OUTDATED' || item.status === 'WAITING_USER_INPUT') notes.push('O banco não atualizou na última tentativa, então os valores podem estar atrasados.');
    if (foreign) notes.push('Contas ou investimentos em outra moeda ficaram de fora.');
    if (acc.some(a => a.card && a.semLimite)) notes.push('Um cartão veio sem limite. Preencha o limite à mão.');
    let movs = null;
    try {
      const read = await Promise.all(accounts.filter(brl).map(a => moves(env, a.id, a.type === 'CREDIT', base.desde)));
      movs = read.flatMap(r => r.list);
      if (read.some(r => r.cut)) notes.push('São muitos lançamentos, então os mais antigos podem ter ficado de fora.');
    } catch (e) {
      if (e instanceof Fail && e.body.erro === 'pluggy_chave') throw e;
      notes.push('Os saldos vieram, mas as entradas e os gastos não. Tente de novo mais tarde.');
    }
    return { ...base, ok: true, movs, aviso: notes.join(' '), contas: acc.filter(a => !a.card), cartoes: acc.filter(a => a.card), ativos: investments.filter(brl).map(mapInvestment).filter(Boolean) };
  } catch (e) {
    if (e instanceof Fail && e.body.erro === 'pluggy_chave') throw e;
    return { ...base, aviso: `Não consegui ler agora (${e instanceof Fail ? e.body.detalhe : 'rede'}).` };
  }
}

/* ---------- rotas ---------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!url.pathname.startsWith('/api/')) return new Response('Não encontrado', { status: 404 });
      const falta = missing(env);
      if (falta.length) throw new Fail(503, 'falta_configurar', { falta });
      const route = `${request.method} ${url.pathname}`;
      if (request.method === 'POST' && request.headers.get('origin') !== url.origin) throw new Fail(403, 'origem');
      if (route === 'POST /api/entrar') return await login(request, env);
      if (route === 'POST /api/sair') return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
      if (route === 'GET /api/dados') {
        if (!(await logged(request, env))) throw new Fail(401, 'entrar');
        await apiKey(env);
        return json({ em: new Date().toISOString(), conexoes: await Promise.all(parseItems(env.PLUGGY_ITENS).slice(0, 8).map(i => readItem(env, i))) });
      }
      throw new Fail(404, 'rota');
    } catch (e) {
      if (e instanceof Fail) return json(e.body, e.status);
      return json({ erro: 'interno' }, 500);
    }
  },
};
