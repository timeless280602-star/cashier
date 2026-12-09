import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Phase 8 acceptance: "Transaksi tunai offline tersinkron tanpa duplikat setelah 3 kali putus-sambung".
 *
 * The till sells cash while the network is gone, keeps each sale on the device, and sends the queue when the server
 * answers again. The three cuts: (1) offline sale then reconnect; (2) a sync whose answer is lost on the way back,
 * so the till sends the same sales again; (3) the line drops in the middle of an online payment, and the till also
 * signs the cashier in offline after a lock. At the end every sale exists exactly once on the server.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Sekar Ayu', email: `sekar8.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Senja ${stamp}` };
const PIN = '246810';

async function cut(c: BrowserContext, pos: Page) {
  await c.setOffline(true);
  await expect(pos.getByTestId('net-chip')).toContainText('Offline');
}
async function reconnect(c: BrowserContext, pos: Page) {
  await c.setOffline(false);
  await expect(pos.getByTestId('net-chip')).toContainText('Online', { timeout: 20_000 });
}

test('offline cash sales sync exactly once after three disconnects', async ({ browser }) => {
  test.setTimeout(240_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();

  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  expect((await api.post('/api/v1/auth/pin', { data: { pin: PIN }, headers: H })).status()).toBe(200);
  const kopi = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: kopi.id }, headers: H })).status()).toBe(201);
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: kopi.id }, headers: H })).status()).toBe(201);
  const teh = await (await api.post('/api/v1/catalog/products', { data: { name: 'Es Teh', sku: 'TH-01', basePrice: 10_000, categoryId: kopi.id }, headers: H })).json();
  const me = await (await api.get('/api/v1/auth/me')).json();
  const dev = await (await api.post('/api/v1/devices', { data: { name: 'Kasir Depan', type: 'pos', outletId: me.tenant.outlets[0].id }, headers: H })).json();

  // the till, signed in online once: it keeps the menu and an offline check of the PIN
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pos = await c.newPage();
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(dev.activationCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  await expect(pos.getByTestId('net-chip')).toContainText('Online');
  // let the PIN verifier be written (PBKDF2 runs after sign-in)
  await pos.waitForTimeout(1500);

  const refs: string[] = [];
  const sell = async (items: string[], total: string, offline: boolean) => {
    await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
    for (const i of items) await pos.locator('.pos .tile', { hasText: i }).click();
    await expect(pos.getByTestId('cart-total')).toHaveText(total);
    await pos.getByRole('button', { name: `Bayar ${total}` }).click();
    await pos.getByRole('button', { name: /Uang pas/ }).click();
    await pos.getByTestId('confirm-pay').click();
    await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0');
    if (offline) {
      const ref = (await pos.getByTestId('offline-ref').innerText()).trim();
      expect(ref).toMatch(/^[A-Z0-9]{4}-\d{4}$/);
      refs.push(ref);
    }
    await pos.keyboard.press('Escape');
  };

  // ---- cut 1: two sales offline, then the line comes back and the queue goes out. Meanwhile the office raised the
  // price of Es Teh: the till sold it at the price it knew, and the server flags it for review
  await cut(c, pos);
  await expect(pos.getByTestId('offline-banner')).toBeVisible();
  expect((await api.patch(`/api/v1/catalog/products/${teh.id}`, { data: { basePrice: 12_000 }, headers: H })).status()).toBe(200);
  await sell(['Es Teh'], 'Rp11.000', true);
  await shot(pos, 'e8-01-offline-cart');
  await sell(['Croissant', 'Kopi Susu'], 'Rp49.500', true);
  await expect(pos.getByTestId('sync-nav')).toContainText('2');
  await pos.getByTestId('sync-nav').click();
  await expect(pos.getByTestId('sync-list')).toContainText(refs[0]!);
  await shot(pos, 'e8-02-sync-panel-offline');
  await pos.keyboard.press('Escape');
  await reconnect(c, pos);
  await expect(pos.getByTestId('sync-nav')).toBeHidden({ timeout: 20_000 });

  // ---- cut 2: offline again; when it reconnects, the first sync reaches the server but its answer is lost
  await cut(c, pos);
  await sell(['Kopi Susu', 'Kopi Susu'], 'Rp44.000', true);
  let dropped = 0;
  await pos.route('**/api/v1/pos/sync', async (route) => {
    if (dropped++ === 0) {
      await route.fetch(); // the server records the sale ...
      return route.abort('connectionreset'); // ... and the till never hears back
    }
    return route.continue();
  });
  await reconnect(c, pos);
  await expect(pos.getByTestId('sync-nav')).toBeHidden({ timeout: 30_000 });
  expect(dropped).toBeGreaterThanOrEqual(2);
  await pos.unroute('**/api/v1/pos/sync');

  // ---- cut 3: the line drops in the middle of an online payment, then the cashier locks the till and signs in
  // again offline with the PIN; back online, the same sales are recorded once and the cashier confirms the PIN
  await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
  await pos.locator('.pos .tile', { hasText: 'Croissant' }).click();
  await pos.getByRole('button', { name: 'Bayar Rp27.500' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  // the server takes the payment, the answer never arrives: the till prints an offline receipt for the same cart
  await pos.route('**/api/v1/orders/*/payments', async (route) => {
    await route.fetch();
    return route.abort('connectionreset');
  });
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('offline-ref')).toBeVisible();
  refs.push((await pos.getByTestId('offline-ref').innerText()).trim());
  await pos.keyboard.press('Escape');
  await pos.unroute('**/api/v1/orders/*/payments');
  await cut(c, pos);
  await pos.getByRole('button', { name: 'Kunci layar' }).click();
  await expect(pos.getByText('Server tidak dapat dihubungi')).toBeVisible();
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  await expect(pos.getByText('Masuk offline: PIN diperiksa di perangkat ini')).toBeVisible();
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  await sell(['Kopi Susu'], 'Rp22.000', true);
  await shot(pos, 'e8-03-offline-receipt');
  await c.setOffline(false);
  await expect(pos.getByText(/Koneksi kembali/)).toBeVisible({ timeout: 20_000 });
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  await expect(pos.getByTestId('net-chip')).toContainText('Online');
  await expect(pos.getByTestId('sync-nav')).toBeHidden({ timeout: 30_000 });

  // every offline receipt is one order with one cash payment, numbered on the server
  expect(new Set(refs).size).toBe(refs.length);
  expect(refs).toHaveLength(5);
  const list = await (await api.get('/api/v1/orders?offline=synced&pageSize=50')).json();
  expect(list.total).toBe(refs.length);
  expect(list.items.map((o: { offlineRef: string }) => o.offlineRef).sort()).toEqual([...refs].sort());
  for (const o of list.items) {
    const d = await (await api.get(`/api/v1/orders/${o.id}`)).json();
    expect(d.payments.filter((p: { status: string }) => p.status === 'succeeded')).toHaveLength(1);
    expect(d.paymentStatus).toBe('paid');
  }
  const all = await (await api.get('/api/v1/orders?pageSize=50')).json();
  expect(all.total).toBe(refs.length);

  // the back office shows where they came from, and asks a manager to look at the flagged one
  await page.getByRole('link', { name: 'Pesanan' }).first().click();
  await expect(page.locator('tbody tr', { hasText: refs[1]! })).toBeVisible();
  await expect(page.getByText('1 transaksi offline perlu ditinjau.')).toBeVisible();
  await shot(page, 'e8-04-backoffice-orders');
  await page.getByRole('button', { name: 'Tampilkan' }).click();
  const flagged = page.locator('tbody tr', { hasText: refs[0]! });
  await expect(flagged).toContainText('Perlu ditinjau');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await flagged.click();
  const panel = page.getByRole('region', { name: 'Transaksi offline' });
  await expect(panel).toContainText('Harga berubah');
  await page.getByLabel('Catatan tinjauan (opsional)').fill('Harga lama di kasir, selisih Rp2.000 diterima');
  await shot(page, 'e8-05-review');
  await page.getByRole('button', { name: 'Tandai sudah ditinjau' }).click();
  await expect(panel).toContainText('Ditinjau');
  await page.keyboard.press('Escape');
  await expect(page.getByText('1 transaksi offline perlu ditinjau.')).toBeHidden();
});
