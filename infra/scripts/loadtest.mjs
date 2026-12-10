#!/usr/bin/env node
/**
 * TENANT OS load test (Phase 9). Creates its own throwaway business, so it never touches real data, then runs
 * several tills selling at once (create order + cash payment, with deliberate double submits) and back-office readers
 * (dashboard, order list, notifications). Reports latency per request type and checks that nothing was counted twice.
 *
 *   node infra/scripts/loadtest.mjs --api http://localhost:4000/api/v1 --origin http://localhost:3000 --tills 12 --seconds 60
 *
 * Run it against a staging copy or right after installing, not against a live shop at busy hours. It registers one
 * business (rate limit: 20 registrations per hour per IP). Delete that business afterwards from the platform admin,
 * or leave it: it is isolated like any other tenant.
 */
import { randomUUID } from 'node:crypto';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const API = arg('api', 'http://localhost:4000/api/v1').replace(/\/$/, '');
const ORIGIN = arg('origin', 'http://localhost:3000');
const TILLS = Number(arg('tills', 12));
const READERS = Number(arg('readers', 3));
const SECONDS = Number(arg('seconds', 60));
const RETRY_RATE = Number(arg('retry-rate', 0.1)); // share of sales submitted twice (lost-response retries)

class Session {
  cookie = '';
  async call(method, path, body, headers = {}) {
    const t0 = performance.now();
    let status = 0;
    let json = null;
    try {
      const r = await fetch(API + path, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const c of r.headers.getSetCookie()) this.cookie = mergeCookie(this.cookie, c.split(';')[0]);
      status = r.status;
      json = await r.json().catch(() => null);
    } catch (e) {
      json = { error: { code: 'NETWORK', message: String(e) } };
    }
    return { status, body: json, ms: performance.now() - t0 };
  }
}
function mergeCookie(jar, kv) {
  const name = kv.split('=')[0];
  const rest = jar.split('; ').filter((x) => x && !x.startsWith(name + '='));
  return [...rest, kv].join('; ');
}
const must = (r, what) => {
  if (r.status < 200 || r.status >= 300) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

// ---- stats
const stats = new Map();
function record(kind, r, ok = r.status >= 200 && r.status < 300) {
  let s = stats.get(kind);
  if (!s) stats.set(kind, (s = { ms: [], errors: 0, codes: {} }));
  s.ms.push(r.ms);
  if (!ok) {
    s.errors++;
    const c = r.body?.error?.code ?? r.status;
    s.codes[c] = (s.codes[c] ?? 0) + 1;
  }
}
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : 0);

// ---- setup: a throwaway business with a small menu and the plan's devices
async function setup() {
  const owner = new Session();
  const stamp = Date.now().toString(36);
  must(
    await owner.call('POST', '/auth/register', {
      name: 'Load Test',
      email: `loadtest-${stamp}@example.test`,
      password: `load-${randomUUID()}`,
      businessName: `Load Test ${stamp}`,
      outletName: 'Uji Beban',
    }),
    'register',
  );
  const me = must(await owner.call('GET', '/auth/me'), 'me');
  const outletId = me.tenant.outlets[0].id;
  const menu = [
    ['Kopi Susu', 22_000],
    ['Americano', 18_000],
    ['Croissant', 25_000],
    ['Teh Leci', 20_000],
  ];
  const products = [];
  for (const [i, [name, price]] of menu.entries()) products.push(must(await owner.call('POST', '/catalog/products', { name, sku: `LT-${i}`, basePrice: price }), 'product').id);
  const PIN = String(100000 + Math.floor(Math.random() * 899999));
  must(await owner.call('POST', '/auth/pin', { pin: PIN }), 'pin');

  const devices = [];
  for (let i = 0; i < TILLS; i++) {
    const d = await owner.call('POST', '/devices', { name: `Kasir ${i + 1}`, type: 'pos', outletId });
    if (d.status === 409) break; // the plan's device limit: the remaining tills share devices
    must(d, 'device');
    const pos = new Session();
    must(await pos.call('POST', '/pos/activate', { code: d.body.activationCode }), 'activate');
    const dev = must(await pos.call('GET', '/pos/device'), 'pos device');
    must(await pos.call('POST', '/pos/pin-login', { membershipId: dev.staff[0].membershipId, pin: PIN }), 'pin-login');
    devices.push(pos);
  }

  // a few carts; the server's total for each (the till shows the same total, computed by the shared pricing package)
  const carts = [
    [[0, 1]],
    [[0, 2], [2, 1]],
    [[1, 1], [3, 1]],
    [[2, 3]],
    [[0, 1], [1, 1], [2, 1], [3, 1]],
  ].map((c) => c.map(([p, qty]) => ({ productId: products[p], qty, optionIds: [] })));
  const totals = [];
  for (const lines of carts) {
    const r = await devices[0].call('POST', '/orders', { clientRef: randomUUID(), type: 'takeaway', lines, expectedTotal: 0 });
    if (r.body?.error?.code !== 'TOTAL_MISMATCH') throw new Error(`price probe: ${JSON.stringify(r.body)}`);
    totals.push(r.body.error.details.serverTotal);
  }
  return { owner, devices, carts, totals, today: me.tenant?.today };
}

// ---- workload
async function till(id, ctx, until, tally) {
  const pos = ctx.devices[id % ctx.devices.length];
  while (Date.now() < until) {
    const k = Math.floor(Math.random() * ctx.carts.length);
    const body = { clientRef: randomUUID(), type: 'takeaway', lines: ctx.carts[k], expectedTotal: ctx.totals[k] };
    const retry = Math.random() < RETRY_RATE;
    const o = await pos.call('POST', '/orders', body);
    record('order.create', o);
    if (o.status !== 201) continue;
    if (retry) {
      // the response "got lost": the till sends the same order again; it must come back as the same order
      const again = await pos.call('POST', '/orders', body);
      record('order.create (retry)', again, again.status < 300 && again.body?.id === o.body.id);
    }
    const key = randomUUID();
    const pay = () => pos.call('POST', `/orders/${o.body.id}/payments`, { method: 'cash', amount: ctx.totals[k] }, { 'Idempotency-Key': key });
    const p = await pay();
    record('payment.cash', p);
    if (p.status >= 300) continue;
    if (retry) {
      const p2 = await pay();
      record('payment.cash (retry)', p2, p2.status < 300 && p2.body?.payment?.id === p.body.payment.id);
      tally.retried.push(o.body.id);
    }
    tally.orders++;
    tally.amount += ctx.totals[k];
  }
}
async function reader(ctx, until) {
  const day = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
  while (Date.now() < until) {
    record('dashboard', await ctx.owner.call('GET', `/insight/overview?from=${from}&to=${day}`));
    record('orders.list', await ctx.owner.call('GET', '/orders?pageSize=30'));
    record('notifications', await ctx.owner.call('GET', '/notifications'));
    await new Promise((r) => setTimeout(r, 500));
  }
}

const t0 = Date.now();
console.log(`TENANT OS load test → ${API}\n  ${TILLS} tills, ${READERS} back-office readers, ${SECONDS}s, ${Math.round(RETRY_RATE * 100)}% double submits`);
const ctx = await setup();
console.log(`  setup ${((Date.now() - t0) / 1000).toFixed(1)}s: ${ctx.devices.length} paired devices (plan limit), ${ctx.carts.length} carts\n`);
const tally = { orders: 0, amount: 0, retried: [] };
const until = Date.now() + SECONDS * 1000;
const started = Date.now();
await Promise.all([...Array.from({ length: TILLS }, (_, i) => till(i, ctx, until, tally)), ...Array.from({ length: READERS }, () => reader(ctx, until))]);
const elapsed = (Date.now() - started) / 1000;

// ---- consistency: every sale exactly once, every payment exactly once
const all = must(await ctx.owner.call('GET', '/orders?pageSize=1'), 'orders').total;
const paid = must(await ctx.owner.call('GET', '/orders?pageSize=1&paymentStatus=paid'), 'orders').total;
let wrong = 0;
for (const id of tally.retried) {
  const o = must(await ctx.owner.call('GET', `/orders/${id}`), 'order');
  if (o.paymentStatus !== 'paid' || o.paidTotal !== o.total || (o.payments ?? []).filter((p) => p.status === 'succeeded').length !== 1) wrong++;
}

console.log('request               count   p50 ms   p95 ms   p99 ms   errors');
for (const [k, s] of [...stats.entries()].sort()) {
  s.ms.sort((a, b) => a - b);
  console.log(
    `${k.padEnd(21)} ${String(s.ms.length).padStart(5)} ${pct(s.ms, 50).toFixed(0).padStart(8)} ${pct(s.ms, 95).toFixed(0).padStart(8)} ${pct(s.ms, 99).toFixed(0).padStart(8)}   ${s.errors}${s.errors ? ' ' + JSON.stringify(s.codes) : ''}`,
  );
}
const sales = tally.orders;
console.log(`\nthroughput: ${sales} paid sales in ${elapsed.toFixed(0)}s = ${(sales / elapsed).toFixed(1)}/s (${Math.round((sales / elapsed) * 3600)}/hour), Rp${tally.amount.toLocaleString('id-ID')}`);
console.log(`consistency: orders on server ${all} (tills paid ${sales}), paid ${paid}, double-submitted ${tally.retried.length} checked, wrong ${wrong}`);
const ok = paid === sales && wrong === 0 && [...stats.values()].every((s) => s.errors === 0);
console.log(ok ? 'RESULT: PASS (no duplicates, no errors)' : 'RESULT: CHECK (see above)');
process.exit(ok ? 0 : 1);
