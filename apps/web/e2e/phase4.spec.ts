import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 4 acceptance in a real browser: a new owner adds an ingredient, writes the recipe of a menu,
 * receives goods, sells, and the stock and cost of goods follow the recipe; then a stock take with
 * a variance is posted.
 *
 * Recipe of Kopi Susu: 18 g coffee + 150 ml milk.
 *  - standard costs before any delivery: coffee Rp250.000/kg → 18 g = Rp4.500; milk Rp20/ml → 150 ml = Rp3.000; HPP Rp7.500
 *  - delivery: 1 kg coffee at Rp240.000/kg (Rp240/g), 2 L milk at Rp22.000/L (Rp22/ml)
 *  - 2 × Kopi Susu sold: coffee 1000 − 36 = 964 g, milk 2000 − 300 = 1.700 ml
 *  - cost of goods 2 × (18 × 240 + 150 × 22) = 2 × 7.620 = Rp15.240
 *  - stock take counts 950 g coffee: variance −14 g × Rp240 = −Rp3.360
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Laras Putri', email: `laras4.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Lumbung ${stamp}` };

test('recipe drives stock and cost of goods; a stock take posts its variance', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();

  // setup the earlier phases already cover in the UI: a menu item and the milk ingredient
  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  const me = await (await api.get('/api/v1/auth/me')).json();
  const outletId = me.tenant.outlets[0].id as string;
  const cat = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  const product = await (await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KS-01', basePrice: 20_000, categoryId: cat.id }, headers: H })).json();
  expect((await api.post('/api/v1/inventory/items', { data: { name: 'Susu segar', sku: 'SUSU', baseUnit: 'ml', standardCost: 20 }, headers: H })).status()).toBe(201);

  // 1. Stok → Bahan: add the coffee, priced per kg
  await page.getByRole('link', { name: 'Stok' }).first().click();
  await page.getByRole('link', { name: 'Bahan' }).click();
  await page.getByRole('button', { name: 'Tambah bahan' }).first().click();
  const editor = page.getByRole('complementary', { name: 'Bahan baru' });
  await editor.getByLabel('Nama').fill('Biji kopi');
  await editor.getByLabel('SKU / kode').fill('kopi-hb');
  await editor.getByLabel('Satuan dasar').selectOption('g');
  await editor.getByLabel('HPP standar').fill('250000');
  await expect(editor.getByLabel('Satuan harga')).toHaveValue('kg');
  await expect(editor.getByText('Rp 250/g')).toBeVisible();
  await editor.getByRole('button', { name: 'Tambah bahan' }).click();
  await expect(page.getByText('Biji kopi ditambahkan')).toBeVisible();
  await expect(page.getByRole('cell', { name: /KOPI-HB/ })).toBeVisible();

  // 2. Resep & HPP: 18 g coffee + 150 ml milk
  await page.getByRole('link', { name: 'Resep & HPP' }).first().click();
  await expect(page.getByText('Belum ada resep').first()).toBeVisible();
  await page.getByRole('button', { name: 'Kopi Susu' }).click();
  const panel = page.getByRole('complementary', { name: 'Resep Kopi Susu' });
  await panel.getByLabel('Bahan baris 1').selectOption({ label: 'Biji kopi (g)' });
  await panel.getByLabel('Takaran baris 1').fill('18');
  await panel.getByRole('button', { name: 'Tambah bahan' }).click();
  await panel.getByLabel('Bahan baris 2').selectOption({ label: 'Susu segar (ml)' });
  await panel.getByLabel('Takaran baris 2').fill('150');
  await expect(panel.getByText('Rp7.500')).toBeVisible(); // HPP dasar at standard cost
  await shot(page, 'e4-01-resep');
  await panel.getByRole('button', { name: 'Simpan versi baru' }).click();
  await expect(page.getByText('Resep v1 berlaku sekarang')).toBeVisible();
  const row = page.getByRole('row', { name: /Kopi Susu/ });
  await expect(row).toContainText('Rp7.500');
  await expect(row).toContainText('37,5%'); // 7.500 / 20.000

  // 3. Terima barang: 1 kg coffee, 2 L milk
  await page.getByRole('link', { name: 'Stok' }).first().click();
  await page.getByRole('button', { name: 'Terima barang' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama toko (opsional)').fill('Roastery Puntang');
  await dlg.getByLabel('Bahan 1', { exact: true }).selectOption({ label: 'Biji kopi (g)' });
  await dlg.getByLabel('Jumlah', { exact: true }).fill('1');
  await dlg.getByLabel('Satuan bahan 1').selectOption('kg');
  await dlg.getByLabel('Harga per kg').fill('240000');
  await dlg.getByRole('button', { name: 'Tambah baris' }).click();
  await dlg.getByLabel('Bahan 2', { exact: true }).selectOption({ label: 'Susu segar (ml)' });
  await dlg.getByLabel('Jumlah', { exact: true }).nth(1).fill('2');
  await dlg.getByLabel('Satuan bahan 2').selectOption('L');
  await dlg.getByLabel('Harga per L').fill('22000');
  await expect(dlg.getByText('Rp284.000')).toBeVisible();
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Penerimaan barang tercatat')).toBeVisible();
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('1 kg');

  // 4. two Kopi Susu sold and paid at the till (the POS flow itself is Phase 2's e2e)
  const body = { clientRef: crypto.randomUUID(), outletId, type: 'dine_in', lines: [{ productId: product.id, qty: 2, optionIds: [] }], expectedTotal: 0 };
  let res = await api.post('/api/v1/orders', { data: body, headers: H });
  if (res.status() === 409) {
    const e = await res.json();
    res = await api.post('/api/v1/orders', { data: { ...body, clientRef: crypto.randomUUID(), expectedTotal: e.error.details.serverTotal }, headers: H });
  }
  expect(res.status()).toBe(201);
  const order = await res.json();
  expect((await api.post(`/api/v1/orders/${order.id}/payments`, { data: { method: 'cash', amount: order.total }, headers: { ...H, 'Idempotency-Key': crypto.randomUUID() } })).status()).toBe(201);
  await page.reload();
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('964 g');
  await expect(page.getByRole('row', { name: /Susu segar/ })).toContainText('1,7 L');
  await page.getByRole('row', { name: /Biji kopi/ }).click();
  const inspector = page.getByRole('complementary', { name: 'Rincian Biji kopi' });
  await expect(inspector.getByText(/#0001 · 2× Kopi Susu/)).toBeVisible();
  await shot(page, 'e4-02-stok');

  // 5. the order shows its cost of goods in the back office
  await page.getByRole('link', { name: 'Pesanan' }).first().click();
  await page.getByRole('row', { name: /#0001/ }).click();
  await expect(page.getByText('HPP & margin (hanya back office)')).toBeVisible();
  await expect(page.getByText('HPP aktual')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Rp15.240');
  await page.keyboard.press('Escape');

  // 6. stock take: 950 g of coffee on the shelf → −14 g
  await page.getByRole('link', { name: 'Stok' }).first().click();
  await page.getByRole('link', { name: 'Opname' }).click();
  await page.getByRole('button', { name: 'Mulai opname' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mulai' }).click();
  await expect(page.getByText(/Opname #1 dimulai/)).toBeVisible();
  const coffee = page.getByLabel('Hasil hitung Biji kopi');
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('•••'); // blind count
  await coffee.fill('950');
  await coffee.press('Enter');
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('−14 g');
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('−Rp3.360');
  await shot(page, 'e4-03-opname');
  await page.getByRole('button', { name: 'Posting opname' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Posting' }).click();
  await expect(page.getByText(/Opname #1 diposting/)).toBeVisible();
  await expect(page.getByText('Diposting', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Stok' }).nth(1).click();
  await expect(page.getByRole('row', { name: /Biji kopi/ })).toContainText('950 g');
});
