import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 3b acceptance in real browsers: the owner turns on self-order and creates the QR for a
 * table. A guest on a phone scans it, orders a Kopi Susu and gets a code. The cashier's barcode
 * scanner "types" that code on the POS, the order opens, cash is taken, and the guest's page moves
 * from "Bayar di kasir" to "Lunas" on its own.
 *
 * Dine-in Kopi Susu 20.000, service 5% = 1.000, PBJT 10% of 21.000 = 2.100, total Rp23.100.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Sekar Ayu', email: `sekar3b.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Teras ${stamp}` };

test('guest orders from a table QR, the cashier scans the code and takes cash, the guest page follows', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  await page.getByRole('link', { name: 'Keamanan akun' }).first().click();
  await page.getByLabel('PIN baru').fill('135790');
  await page.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(page.getByText('PIN disimpan')).toBeVisible();

  // setup that earlier phases already cover in the UI: a product, an area and a table
  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  const me = await (await api.get('/api/v1/auth/me')).json();
  const outletId = me.tenant.outlets[0].id as string;
  const cat = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: cat.id }, headers: H })).status()).toBe(201);
  const area = await (await api.post('/api/v1/floor/areas', { data: { outletId, name: 'Indoor' }, headers: H })).json();
  expect((await api.post('/api/v1/floor/tables', { data: { areaId: area.id, label: 'A1', seats: 4, x: 0, y: 0, w: 2, h: 2 }, headers: H })).status()).toBe(201);

  // QR page: turn self-order on, make the QR for table A1
  await page.getByRole('link', { name: 'QR self-order' }).first().click();
  await expect(page.getByText(/Self-order belum aktif/)).toBeVisible();
  await page.getByRole('button', { name: 'Aktifkan' }).click();
  await page.getByText('Self-order lewat QR').click();
  await expect(page.getByLabel('Batas bayar (menit)')).toHaveValue('15');
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText(/Self-order belum aktif/)).toBeHidden();
  const card = page.locator('div.rounded-lg', { hasText: 'Meja A1' }).first();
  await card.getByRole('button', { name: 'Buat QR' }).click();
  await expect(page.getByRole('img', { name: 'QR pesan Meja A1' })).toBeVisible();
  const url = await page.getByRole('link', { name: 'Buka menu Meja A1' }).getAttribute('href');
  expect(url).toMatch(/\/o\/[A-Za-z0-9_-]{20,}$/);
  await shot(page, 'e3b-01-qr');

  // a POS for the counter
  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill('Kasir');
  await page.getByLabel('Jenis').selectOption('pos');
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const posCode = (await page.locator('p.font-mono').innerText()).trim();
  await page.keyboard.press('Escape');

  // the guest's phone
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const g = await phone.newPage();
  await g.goto(new URL(url!).pathname);
  await expect(g.getByRole('heading', { name: owner.business })).toBeVisible();
  await expect(g.getByText('Meja A1')).toBeVisible();
  await g.getByRole('button', { name: /^Kopi Susu, Rp20\.000/ }).click();
  await g.getByRole('button', { name: /Lihat pesanan/ }).click();
  await g.getByLabel(/^Nama/).fill('Nadia');
  await expect(g.getByRole('button', { name: /Kirim pesanan/ })).toContainText('Rp23.100');
  await shot(g, 'e3b-02-checkout');
  await g.getByRole('button', { name: /Kirim pesanan/ }).click();
  await expect(g).toHaveURL(/\/t\/[A-Za-z0-9_-]{32}$/);
  await expect(g.getByText('Tunjukkan ke kasir')).toBeVisible();
  await expect(g.getByRole('img', { name: /QR kode pesanan/ })).toBeVisible();
  const code = (await g.locator('.ticket .code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{6}$/);
  await shot(g, 'e3b-03-track');

  // the cashier: the queue badge shows the order; a scanner types the code and Enter
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pos = await c.newPage();
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(posCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  for (const d of '135790') await pos.getByRole('button', { name: d, exact: true }).click();
  await expect(pos.getByRole('button', { name: 'Self-order, 1 menunggu bayar' })).toBeVisible();
  await pos.locator('.pos .tile').first().waitFor();
  for (const ch of code) await pos.keyboard.press(ch);
  await pos.keyboard.press('Enter');
  const so = pos.locator('.so-card');
  await expect(so).toContainText('Nadia');
  await expect(so).toContainText('Meja A1');
  await shot(pos, 'e3b-04-pos-order');
  await pos.getByRole('button', { name: 'Bayar Rp23.100' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0');
  await pos.keyboard.press('Escape');
  await expect(pos.getByRole('button', { name: /^Self-order, 0 menunggu bayar/ })).toBeVisible();

  // the guest's page updates by itself (polling): paid, now in the kitchen queue
  await expect(g.getByText('Tunjukkan ke kasir')).toBeHidden({ timeout: 15_000 });
  await expect(g.getByText('Lunas')).toBeVisible();
  await shot(g, 'e3b-05-track-paid');
});
