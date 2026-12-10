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

test('cash drawer session with a serial thermal printer: receipt, drawer pulse, count and difference', async ({ browser }) => {
  test.setTimeout(180_000);
  const o = { ...owner, email: `laci8.${stamp}@e2e.test`, business: `Laci Senja ${stamp}` };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(o.name);
  await page.getByLabel('Email').fill(o.email);
  await page.getByLabel('Password').fill(o.password);
  await page.getByLabel('Nama bisnis').fill(o.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  expect((await api.post('/api/v1/auth/pin', { data: { pin: PIN }, headers: H })).status()).toBe(200);
  const cat = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: cat.id }, headers: H })).status()).toBe(201);
  const me = await (await api.get('/api/v1/auth/me')).json();
  const dev = await (await api.post('/api/v1/devices', { data: { name: 'Kasir Depan', type: 'pos', outletId: me.tenant.outlets[0].id }, headers: H })).json();

  // a USB-serial thermal printer: the page writes ESC/POS bytes to the port, the test reads them back
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await c.addInitScript(() => {
    const w = window as unknown as { __printed: number[] };
    w.__printed = [];
    const port: Record<string, unknown> = {
      writable: null,
      getInfo: () => ({ usbVendorId: 0x0416, usbProductId: 0x5011 }),
      open: async () => {
        port.writable = new WritableStream<Uint8Array>({ write: (chunk) => void w.__printed.push(...Array.from(chunk)) });
      },
      close: async () => void (port.writable = null),
    };
    Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => port, getPorts: async () => [port] } });
  });
  const pos = await c.newPage();
  const printed = async () => pos.evaluate(() => String.fromCharCode(...(window as unknown as { __printed: number[] }).__printed));
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(dev.activationCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();

  // printer: Serial, pick the port, print the receipt by itself after payment, test print
  await pos.getByTestId('hw-nav').click();
  await pos.getByTestId('hw-serial').click();
  await pos.getByTestId('hw-pick').click();
  await expect(pos.getByTestId('hw-status')).toContainText('Tersambung');
  await pos.getByRole('switch', { name: /Cetak struk setelah pembayaran/ }).check();
  await pos.getByTestId('hw-test').click();
  await expect.poll(printed).toContain('Tes printer');
  expect(await printed()).toContain('\x1b@'); // ESC @ init
  await shot(pos, 'e8-06-printer-settings');
  await pos.keyboard.press('Escape');

  // drawer: open with a float of Rp200.000
  await pos.getByTestId('drawer-nav').click();
  await pos.getByTestId('drawer-float').fill('200000');
  await pos.getByTestId('drawer-open').click();
  await expect(pos.getByTestId('drawer-expected')).toHaveText('Rp200.000');
  await pos.keyboard.press('Escape');

  // a cash sale: the receipt prints by itself and the drawer pulses (ESC p 0 25 250)
  const before = (await printed()).length;
  await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
  await pos.locator('.pos .tile', { hasText: 'Kopi Susu' }).click();
  await pos.getByRole('button', { name: 'Bayar Rp22.000' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0');
  await expect.poll(async () => (await printed()).slice(before)).toContain('TOTAL');
  const slip = (await printed()).slice(before);
  expect(slip).toContain('\x1bp\x00\x19\xfa');
  expect(slip).toContain('1x Kopi Susu');
  expect(slip).toMatch(/\x1dVB/); // cut
  await pos.keyboard.press('Escape');

  // money out to the safe, then a count that is Rp2.000 short
  await pos.getByTestId('drawer-nav').click();
  await expect(pos.getByTestId('drawer-expected')).toHaveText('Rp222.000');
  await pos.getByLabel('Nominal').fill('100000');
  await pos.getByLabel('Alasan').fill('Setor siang ke brankas');
  await pos.getByRole('button', { name: 'Catat' }).click();
  await expect(pos.getByTestId('drawer-expected')).toHaveText('Rp122.000');
  await shot(pos, 'e8-07-drawer-open');
  await pos.getByTestId('drawer-tab-close').click();
  await pos.getByTestId('drawer-counted').fill('120000');
  await expect(pos.getByTestId('drawer-variance')).toContainText('Rp2.000');
  await expect(pos.getByTestId('drawer-close')).toBeDisabled();
  await pos.getByTestId('drawer-note').fill('Kembalian salah hitung');
  await shot(pos, 'e8-08-drawer-count');
  await pos.getByTestId('drawer-close').click();
  await expect(pos.getByTestId('drawer-closed-variance')).toContainText('Kurang');
  await expect.poll(printed).toContain('Laporan laci');

  // the office sees the session and the difference went to the journal
  await page.goto('/app/finance/cash');
  const sec = page.getByRole('region', { name: 'Sesi laci kasir' });
  await expect(sec).toContainText('Kasir Depan');
  await expect(sec).toContainText('−Rp2.000');
  await sec.getByText('Kasir Depan').click();
  await expect(sec).toContainText('Setor siang ke brankas');
  await shot(page, 'e8-09-bo-drawer');
  const j = await (await api.get('/api/v1/finance/journals?sourceType=cash_drawer')).json();
  expect(j.items.length).toBeGreaterThanOrEqual(1);

  // the owner is notified of the short drawer (Phase 8d notification centre): read, then mute
  const titles = async () => ((await (await api.get('/api/v1/notifications')).json()).items as { title: string }[]).map((i) => i.title);
  await expect.poll(titles, { timeout: 40_000, intervals: [2_000] }).toContain('Selisih laci kurang Rp2.000');
  await page.reload();
  await expect(page.getByTestId('notif-count')).toBeVisible();
  await page.getByTestId('notif-bell').click();
  const item = page.getByTestId('notif-item').filter({ hasText: 'Selisih laci kurang Rp2.000' });
  await expect(item).toContainText('Kembalian salah hitung');
  await shot(page, 'e8-10-notifications');
  await page.getByTestId('notif-read-all').click();
  await expect(page.getByTestId('notif-count')).toHaveCount(0);
  await page.getByTestId('notif-settings').click();
  await page.getByTestId('notif-kind-suspicious').click();
  await expect.poll(async () => (await (await api.get('/api/v1/notifications')).json()).mute).toEqual(['suspicious']);
  await page.keyboard.press('Escape');
  await page.getByTestId('notif-bell').click();
  await expect(page.getByTestId('notif-item').filter({ hasText: 'Selisih laci' })).toHaveCount(0);
});
