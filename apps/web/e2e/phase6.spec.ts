import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6 acceptance in real browsers. The owner turns on points, adds a reward, a member-only promo,
 * a voucher-only promo with one single-use code, registers a member with consent and gives an opening
 * balance. At the till the cashier attaches the member, the promo applies by itself, the voucher and
 * the reward are added, and the server accepts the same total. The used-up code is then refused, and
 * the back office shows the new balance and the voucher as used up.
 *
 * Takeaway: 2 Kopi Susu (20.000) + 1 Croissant (25.000) = 65.000
 *   member promo 10% on Kopi           −4.000
 *   voucher HEMAT5 (order)             −5.000
 *   reward "Potongan Rp5.000" (10 pt)  −5.000
 *   net 51.000, PBJT 10% 5.100, total Rp56.100, points earned floor(51.000 / 10.000) = 5
 *   balance 20 − 10 + 5 = 15
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Laras Wening', email: `laras6.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Pelangi ${stamp}` };

test('member promo, voucher and points reward priced the same at the till and on the server', async ({ browser }) => {
  test.setTimeout(180_000);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Cikini');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  await page.getByRole('link', { name: 'Keamanan akun' }).first().click();
  await page.getByLabel('PIN baru').fill('135790');
  await page.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(page.getByText('PIN disimpan')).toBeVisible();

  // the menu comes from Phase 2's screens; create it directly
  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  const kopi = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  const pastry = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Pastry' }, headers: H })).json();
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: kopi.id }, headers: H })).status()).toBe(201);
  expect((await api.post('/api/v1/catalog/products', { data: { name: 'Croissant', sku: 'PS-01', basePrice: 25_000, categoryId: pastry.id }, headers: H })).status()).toBe(201);

  // 1. points: 1 point per Rp10.000, and a Rp5.000 reward for 10 points
  await page.getByRole('link', { name: 'Pelanggan & poin' }).first().click();
  await page.getByRole('link', { name: 'Program poin' }).click();
  await page.waitForURL(/\/customers\/loyalty/);
  await page.getByLabel('Program aktif').check();
  await expect(page.getByLabel('1 poin untuk setiap belanja bersih')).toHaveValue('10.000');
  await page.getByRole('button', { name: 'Simpan aturan' }).click();
  await expect(page.getByText('Aturan poin disimpan')).toBeVisible();
  await page.getByRole('button', { name: 'Tambah hadiah' }).click();
  let dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama hadiah').fill('Potongan Rp5.000');
  await dlg.getByLabel('Jenis').selectOption('amount');
  await dlg.getByLabel('Harga poin').fill('10');
  await dlg.getByLabel('Potongan', { exact: true }).fill('5000');
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Hadiah disimpan')).toBeVisible();
  await expect(page.getByRole('row', { name: /Potongan Rp5\.000/ })).toContainText('10');

  // 2. a member-only promo on the Kopi category, and a voucher-only promo
  await page.getByRole('link', { name: 'Promo & voucher' }).first().click();
  await page.waitForURL(/\/promotions$/);
  await page.getByRole('button', { name: 'Buat promo' }).first().click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama promo').fill('Member kopi 10%');
  await dlg.getByLabel('Jenis', { exact: true }).selectOption('item_percent');
  await dlg.getByLabel('Potongan (%)').fill('10');
  await dlg.getByRole('group', { name: 'Kategori' }).getByRole('button', { name: 'Kopi' }).click();
  await dlg.getByRole('radio', { name: 'Khusus member' }).click();
  await expect(dlg.getByText('Promo member hanya berlaku di kasir')).toBeVisible();
  await shot(page, 'e6-01-promo');
  await dlg.getByRole('button', { name: 'Buat promo' }).click();
  await expect(page.getByText('Promo "Member kopi 10%" dibuat')).toBeVisible();

  await page.getByRole('button', { name: 'Buat promo' }).first().click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama promo').fill('Voucher hemat Rp5.000');
  await dlg.getByLabel('Jenis', { exact: true }).selectOption('order_amount');
  await dlg.getByLabel('Potongan', { exact: true }).fill('5000');
  await dlg.getByText('Hanya dengan kode voucher.').click();
  await dlg.getByRole('button', { name: 'Buat promo' }).click();
  await expect(page.getByText('Promo "Voucher hemat Rp5.000" dibuat')).toBeVisible();

  // 3. one code, usable once in total
  await page.getByRole('link', { name: 'Kode voucher' }).click();
  await page.waitForURL(/\/promotions\/vouchers/);
  await page.getByRole('button', { name: 'Buat kode' }).first().click();
  dlg = page.getByRole('dialog');
  await expect(dlg.getByLabel('Promo')).toContainText('Voucher hemat Rp5.000');
  await dlg.getByLabel('Kode').fill('HEMAT5');
  await dlg.getByLabel('Kuota total (opsional)').fill('1');
  await dlg.getByRole('button', { name: 'Buat', exact: true }).click();
  await expect(page.getByText('Kode HEMAT5 dibuat')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('row', { name: /HEMAT5/ })).toContainText('0 / 1');

  // 4. a member, registered with consent, with an opening balance of 20 points
  await page.getByRole('link', { name: 'Pelanggan & poin' }).first().click();
  await page.waitForURL(/\/customers$/);
  await page.getByRole('button', { name: 'Tambah member' }).first().click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama', { exact: true }).fill('Wulan Sari');
  await dlg.getByLabel('Nomor HP', { exact: true }).fill('0812-7000-1234');
  await dlg.getByRole('button', { name: 'Daftarkan' }).click();
  await expect(dlg.getByText('Pelanggan harus setuju datanya disimpan')).toBeVisible(); // consent is required
  await dlg.getByText('Pelanggan setuju').click();
  await dlg.getByRole('button', { name: 'Daftarkan' }).click();
  await expect(page.getByText('Wulan Sari terdaftar sebagai member')).toBeVisible();
  const panel = page.getByRole('region', { name: 'Detail Wulan Sari' });
  await panel.getByRole('button', { name: /Koreksi poin/ }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Poin', { exact: true }).fill('20');
  await dlg.getByLabel('Alasan').fill('Saldo awal dari kartu stempel');
  await dlg.getByRole('button', { name: 'Simpan koreksi' }).click();
  await expect(page.getByText('Saldo poin Wulan Sari sekarang 20')).toBeVisible();

  // a POS for the counter
  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill('Kasir');
  await page.getByLabel('Jenis').selectOption('pos');
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const posCode = (await page.locator('p.font-mono').innerText()).trim();
  await page.keyboard.press('Escape');

  // 5. the till: member, automatic promo, voucher, reward
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pos = await c.newPage();
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(posCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Laras Wening/ }).click();
  for (const d of '135790') await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
  await pos.locator('.pos .tile', { hasText: 'Kopi Susu' }).click();
  await pos.locator('.pos .tile', { hasText: 'Kopi Susu' }).click();
  await pos.locator('.pos .tile', { hasText: 'Croissant' }).click();
  await expect(pos.getByTestId('cart-total')).toHaveText('Rp71.500'); // no member yet: no promo

  await pos.getByRole('button', { name: /^Member$/ }).click();
  await pos.getByLabel('Nomor HP atau nama member').fill('081270001234');
  await pos.locator('.mbm-list button', { hasText: 'Wulan Sari' }).click();
  const card = pos.getByLabel('Member Wulan Sari');
  await expect(card).toContainText('20');
  await expect(pos.getByText('Promo · Member kopi 10%')).toBeVisible();

  await pos.getByRole('button', { name: /^Voucher$/ }).click();
  await pos.getByLabel('Kode voucher').fill('hemat5');
  await pos.getByRole('button', { name: 'Pakai' }).click();
  await expect(pos.getByText('Voucher · Voucher hemat Rp5.000')).toBeVisible();

  await pos.getByRole('button', { name: /Tukar poin/ }).click();
  await pos.getByLabel('Hadiah poin').getByRole('button', { name: /Potongan Rp5\.000/ }).click();
  await expect(pos.getByText('Tukar poin · Potongan Rp5.000')).toBeVisible();
  await expect(pos.getByText('Wulan dapat poin setelah lunas')).toBeVisible();
  await shot(pos, 'e6-02-pos-member');

  await expect(pos.getByTestId('cart-total')).toHaveText('Rp56.100');
  await pos.getByRole('button', { name: 'Bayar Rp56.100' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0'); // the server accepted the same total
  const receipt = pos.getByRole('dialog');
  await expect(receipt).toContainText('Hemat promo, voucher & poin');
  await expect(receipt.getByLabel('Member Wulan Sari')).toContainText('15'); // 20 − 10 + 5
  await shot(pos, 'e6-03-pos-struk');
  await pos.keyboard.press('Escape');

  // 6. the single-use code is refused the second time
  await pos.locator('.pos .tile', { hasText: 'Kopi Susu' }).click();
  await pos.getByRole('button', { name: /^Voucher$/ }).click();
  await pos.getByLabel('Kode voucher').fill('HEMAT5');
  await pos.getByRole('button', { name: 'Pakai' }).click();
  await expect(pos.getByText('Kuota voucher sudah habis')).toBeVisible();

  // 7. the back office agrees: balance 15 in the ledger, the code used up, the promo used once
  await page.getByRole('link', { name: 'Pelanggan & poin' }).first().click();
  await page.getByRole('row', { name: /Wulan Sari/ }).click();
  await expect(panel).toContainText('15');
  await expect(panel).toContainText('Saldo awal dari kartu stempel');
  await shot(page, 'e6-04-member');
  await page.getByRole('link', { name: 'Promo & voucher' }).first().click();
  await expect(page.getByRole('row', { name: /Member kopi 10%/ })).toContainText('Rp4.000');
  await page.getByRole('link', { name: 'Kode voucher' }).click();
  await expect(page.getByRole('row', { name: /HEMAT5/ })).toContainText('1 / 1');
  await expect(page.getByRole('row', { name: /HEMAT5/ })).toContainText('Kuota habis');
});
