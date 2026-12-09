import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 7 acceptance in real browsers. A new owner sells two takeaway orders at the till, then:
 *  - Ringkasan shows the sales as a dashboard whose net sales match the journal once the sales are posted;
 *  - Analitik breaks the same sales down per menu, and a category filter narrows the table;
 *  - "Ekspor" downloads a CSV that follows that filter (only the Kopi row, with the filter in the file name).
 *
 * Sales: 2 Kopi Susu (40.000) and 1 Croissant (25.000), takeaway, PBJT 10% → net 65.000, 2 orders, AOV 32.500.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Dimas Arya', email: `dimas7.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Lembayung ${stamp}` };

test('dashboard matches the journal, and the analytics export follows the filter', async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Tebet');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  // no sales yet
  await expect(page.getByRole('region', { name: 'Penjualan bersih' })).toContainText('Rp0');
  await page.getByRole('link', { name: 'Keamanan akun' }).first().click();
  await page.getByLabel('PIN baru').fill('246810');
  await page.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(page.getByText('PIN disimpan')).toBeVisible();

  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  const kopi = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  const pastry = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Pastry' }, headers: H })).json();
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: kopi.id }, headers: H })).status()).toBe(201);
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: pastry.id }, headers: H })).status()).toBe(201);

  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill('Kasir');
  await page.getByLabel('Jenis').selectOption('pos');
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const posCode = (await page.locator('p.font-mono').innerText()).trim();
  await page.keyboard.press('Escape');

  // 1. two cash sales at the till
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pos = await c.newPage();
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(posCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Dimas Arya/ }).click();
  for (const d of '246810') await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  const sell = async (items: string[], total: string) => {
    await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
    for (const i of items) await pos.locator('.pos .tile', { hasText: i }).click();
    await expect(pos.getByTestId('cart-total')).toHaveText(total);
    await pos.getByRole('button', { name: `Bayar ${total}` }).click();
    await pos.getByRole('button', { name: /Uang pas/ }).click();
    await pos.getByTestId('confirm-pay').click();
    await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0');
    await pos.keyboard.press('Escape');
  };
  await sell(['Kopi Susu', 'Kopi Susu'], 'Rp44.000');
  await sell(['Croissant'], 'Rp27.500');

  // 2. Ringkasan: the same sales as a dashboard, matched to the journal once the poster has caught up
  await page.getByRole('link', { name: 'Ringkasan' }).first().click();
  const hero = page.getByRole('region', { name: 'Penjualan bersih' });
  await expect(hero).toContainText('Rp65.000');
  await expect(hero).toContainText('Pajak dipungut');
  await expect(hero).toContainText('Rp6.500');
  await expect(page.getByText('Cocok dengan jurnal')).toBeVisible({ timeout: 45_000 }); // the dashboard re-checks while posting
  await expect(page.getByText('Penjualan bersih dari pesanan Rp65.000 · di jurnal Rp65.000')).toBeVisible();
  const kpis = page.getByRole('definition');
  await expect(kpis.filter({ hasText: 'Rp32.500' }).first()).toBeVisible(); // average per order
  await shot(page, 'e7-01-ringkasan');

  // 3. Analitik: per menu, then narrowed to the Kopi category
  await page.getByRole('link', { name: 'Analitik' }).first().click();
  await page.waitForURL(/\/app\/insight$/);
  await page.getByLabel('Rincian per').selectOption('product');
  await expect(page.getByRole('row', { name: /Kopi Susu/ })).toContainText('Rp40.000');
  await expect(page.getByRole('row', { name: /Croissant/ })).toContainText('Rp25.000');
  await expect(page.getByRole('row', { name: /^Total/ })).toContainText('Rp65.000');
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByLabel('Kategori menu').selectOption({ label: 'Kopi' });
  await expect(page.getByRole('button', { name: 'Hapus filter Kategori menu' })).toBeVisible(); // the active filter stays visible as a chip
  await expect(page.getByRole('row', { name: /Croissant/ })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /Kopi Susu/ })).toContainText('100%'); // one row left, so no total row
  await shot(page, 'e7-02-analitik-filter');

  // 4. the export follows the filter
  await page.getByRole('button', { name: 'Ekspor' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /CSV/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.csv$/);
  const csv = await readFile((await dl.path())!, 'utf8');
  expect(csv).toContain('Kopi Susu');
  expect(csv).not.toContain('Croissant');
  expect(csv).toContain('40000');
  await expect(page.getByText(/diunduh/i)).toBeVisible();

  // 5. the other tabs open on the same period
  await page.getByRole('link', { name: 'Jam sibuk' }).click();
  await expect(page.getByText('Peta jam sibuk')).toBeVisible();
  await page.getByRole('link', { name: 'Prakiraan' }).click();
  await expect(page.getByText(/Asumsi/).first()).toBeVisible();
});
