import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 2 acceptance in a real browser: the owner builds a menu in the back office, checks the
 * outlet's tax and service, sells it on a POS device (cash, exact change), and then sees the same
 * total in the order list and records a partial refund.
 *
 * Dine-in Rp20.000 × 2 with the default rules (service 5% dine-in, PBJT 10% on net + service):
 * 40.000 + 2.000 + 4.200 = Rp46.200.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Bima Pratama', email: `bima2.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Senja ${stamp}` };

test('catalog, tax settings, POS cash sale, order list and partial refund', async ({ browser }) => {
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

  // owner PIN for the POS
  await page.getByRole('link', { name: 'Keamanan akun' }).first().click();
  await page.getByLabel('PIN baru').fill('135790');
  await page.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(page.getByText('PIN disimpan')).toBeVisible();

  // catalog: one category, one product
  await page.getByRole('link', { name: 'Katalog' }).first().click();
  await page.getByRole('tab', { name: /Kategori/ }).click();
  await page.getByRole('button', { name: 'Tambah kategori' }).first().click();
  await page.getByLabel('Nama', { exact: true }).fill('Kopi');
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: 'Kopi', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /Menu/ }).click();
  await page.getByRole('button', { name: 'Tambah menu' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama menu').fill('Kopi Susu');
  await dlg.getByLabel('SKU').fill('KP-01');
  await dlg.getByLabel('Kategori').selectOption({ label: 'Kopi' });
  await dlg.getByLabel('Harga dasar (Rp)').fill('20000');
  await shot(page, 'e2-01-product');
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: /Kopi Susu/ })).toBeVisible();

  // outlet tax & service: defaults, with live example from the shared pricing engine
  await page.getByRole('link', { name: 'Outlet' }).first().click();
  await page.getByRole('button', { name: 'Pajak & service' }).first().click();
  await expect(page.getByRole('dialog').getByText('Total Rp115.500')).toBeVisible();
  await shot(page, 'e2-02-tax');
  await page.keyboard.press('Escape');

  // POS device
  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill('Kasir Depan');
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const code = (await page.locator('p.font-mono').innerText()).trim();
  await page.keyboard.press('Escape');

  const tabletCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const tablet = await tabletCtx.newPage();
  await tablet.goto('/pos');
  await tablet.getByLabel('Kode aktivasi').fill(code);
  await tablet.getByRole('button', { name: 'Aktifkan' }).click();
  await tablet.getByRole('button', { name: /Bima Pratama/ }).click();
  for (const d of '135790') await tablet.getByRole('button', { name: d, exact: true }).click();
  await tablet.getByRole('button', { name: /^Kopi Susu/ }).click();
  await tablet.getByRole('button', { name: /^Kopi Susu/ }).click();
  await tablet.getByRole('button', { name: 'Dine-in' }).click();
  await tablet.getByLabel('Meja').fill('3');
  await expect(tablet.getByTestId('cart-total')).toHaveText('Rp46.200');
  await shot(tablet, 'e2-03-pos-cart');
  await tablet.getByRole('button', { name: /^Bayar/ }).click();
  await tablet.getByRole('button', { name: /Uang pas/ }).click();
  await tablet.getByTestId('confirm-pay').click();
  await expect(tablet.getByTestId('receipt-change')).toHaveText('Rp0');
  await shot(tablet, 'e2-04-pos-receipt');

  // back office sees the same total, then a partial refund
  await page.getByRole('link', { name: 'Pesanan' }).first().click();
  const row = page.locator('tbody tr', { hasText: '#0001' });
  await expect(row).toContainText('Rp46.200');
  await expect(row).toContainText('Lunas');
  await row.click();
  await page.getByRole('button', { name: 'Refund' }).click();
  await page.getByLabel('Nominal refund').fill('10000');
  await page.getByLabel('Alasan').fill('Satu kopi tumpah');
  await page.getByRole('button', { name: 'Refund Rp10.000' }).click();
  await expect(page.getByText('Refund dicatat')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Refund sebagian')).toBeVisible();
  await shot(page, 'e2-05-refund');
  await page.keyboard.press('Escape');
  await expect(row).toContainText('Refund sebagian');
});
