import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 3 acceptance in a real browser: the owner sets up a Bar and a Kitchen station, a floor with
 * a table, a POS and a Bar screen. A waiter opens the table and sends a round; the Bar screen shows
 * only the drink, within 2 seconds, and marks it ready. The table pays everything and is closed.
 * A reservation is recorded for later.
 *
 * Dine-in round: Kopi Susu 20.000 + Nasi Goreng 30.000 = 50.000, service 5% = 2.500,
 * PBJT 10% of 52.500 = 5.250, total Rp57.750.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Sekar Ayu', email: `sekar3.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Warung Senja ${stamp}` };

async function product(page: Page, name: string, sku: string, category: string, price: string) {
  await page.getByRole('button', { name: 'Tambah menu' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama menu').fill(name);
  await dlg.getByLabel('SKU').fill(sku);
  await dlg.getByLabel('Kategori').selectOption({ label: category });
  await dlg.getByLabel('Harga dasar (Rp)').fill(price);
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: new RegExp(name) })).toBeVisible();
}

async function device(page: Page, name: string, type: 'pos' | 'kds') {
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill(name);
  await page.getByLabel('Jenis').selectOption(type);
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const code = (await page.locator('p.font-mono').innerText()).trim();
  await page.keyboard.press('Escape');
  return code;
}

test('stations, floor, table rounds to the Bar screen in real time, pay and close, reservation', async ({ browser }) => {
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

  // menu: a drink and a dish in two categories
  await page.getByRole('link', { name: 'Katalog' }).first().click();
  await page.getByRole('tab', { name: /Kategori/ }).click();
  for (const c of ['Kopi', 'Makanan']) {
    await page.getByRole('button', { name: 'Tambah kategori' }).first().click();
    await page.getByLabel('Nama', { exact: true }).fill(c);
    await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
    await expect(page.getByRole('cell', { name: c, exact: true })).toBeVisible();
  }
  await page.getByRole('tab', { name: /Menu/ }).click();
  await product(page, 'Kopi Susu', 'KP-01', 'Kopi', '20000');
  await product(page, 'Nasi Goreng', 'MK-01', 'Makanan', '30000');

  // send rounds to the kitchen as soon as they are created
  await page.getByRole('link', { name: 'Outlet' }).first().click();
  await page.getByRole('button', { name: 'Pajak & service' }).first().click();
  await page.getByLabel('Kirim ke dapur').selectOption('on_create');
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // stations: Bar makes Kopi, Dapur is the default
  await page.getByRole('link', { name: 'Dapur & stasiun' }).first().click();
  await page.getByRole('button', { name: 'Tambah stasiun' }).first().click();
  await page.getByLabel('Nama stasiun').fill('Dapur');
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Stasiun ditambahkan')).toBeVisible();
  await page.getByRole('button', { name: 'Tambah stasiun' }).first().click();
  await page.getByLabel('Nama stasiun').fill('Bar');
  await page.getByLabel('Jenis').selectOption('bar');
  await page.getByRole('dialog').getByLabel('Kopi').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText(/Kategori Makanan belum diarahkan, jadi masuk ke Dapur/)).toBeVisible();
  await shot(page, 'e3-01-stations');

  // floor: one area, one table renamed A1
  await page.getByRole('link', { name: 'Denah meja' }).first().click();
  await page.getByRole('button', { name: 'Tambah area' }).click();
  await page.getByLabel('Nama area').fill('Indoor');
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click();
  await page.getByRole('button', { name: 'Meja', exact: true }).click();
  await page.getByLabel('Nomor meja').fill('A1');
  await page.getByRole('button', { name: 'Simpan meja' }).click();
  await expect(page.getByRole('button', { name: /^Meja A1,/ })).toBeVisible();
  await shot(page, 'e3-02-floor');

  // devices: a POS and a Bar screen bound to the Bar station
  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  const posCode = await device(page, 'Kasir', 'pos');
  const kdsCode = await device(page, 'Layar Bar', 'kds');
  await page.getByLabel('Stasiun untuk Layar Bar').selectOption({ label: 'Bar' });
  await expect(page.getByText('Stasiun layar disimpan')).toBeVisible();

  const open = async (code: string) => {
    const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const p = await c.newPage();
    await p.goto('/pos');
    await p.getByLabel('Kode aktivasi').fill(code);
    await p.getByRole('button', { name: 'Aktifkan' }).click();
    await p.getByRole('button', { name: /Sekar Ayu/ }).click();
    for (const d of '135790') await p.getByRole('button', { name: d, exact: true }).click();
    return p;
  };
  const bar = await open(kdsCode);
  await expect(bar.getByRole('heading', { name: 'Bar', exact: true })).toBeVisible();
  await expect(bar.getByText('Live')).toBeVisible();
  const pos = await open(posCode);

  // the waiter opens A1 for two guests and sends a round
  await pos.getByRole('button', { name: 'Meja', exact: true }).click();
  await pos.getByRole('button', { name: /^Meja A1,/ }).click();
  await pos.getByRole('button', { name: 'Buka meja A1' }).click();
  await pos.getByRole('button', { name: 'Tambah pesanan' }).click();
  await pos.getByRole('button', { name: /^Kopi Susu/ }).click();
  await pos.getByRole('button', { name: /^Nasi Goreng/ }).click();
  await expect(pos.getByTestId('cart-total')).toHaveText('Rp57.750');
  await shot(pos, 'e3-03-round');
  const send = pos.getByRole('button', { name: 'Kirim ke dapur' });
  await expect(send).toBeEnabled();
  const t0 = Date.now();
  await send.click();
  const t1 = Date.now();
  const ticket = bar.locator('.tk', { hasText: 'Meja A1' });
  await expect(ticket).toBeVisible({ timeout: 2000 });
  console.log(`click ${t1 - t0} ms, on the Bar screen after ${Date.now() - t0} ms`);
  expect(Date.now() - t0).toBeLessThan(2000);
  await expect(ticket).toContainText('Kopi Susu');
  await expect(ticket).not.toContainText('Nasi Goreng');
  await shot(bar, 'e3-04-bar-screen');

  // the barista taps the drink twice: making, then ready
  await ticket.getByRole('button', { name: /Kopi Susu/ }).click();
  await expect(ticket.getByRole('button', { name: /Kopi Susu/ })).toContainText('Dibuat');
  await ticket.getByRole('button', { name: /Kopi Susu/ }).click();
  await expect(bar.locator('.krecall')).toContainText('Meja A1');

  // the table pays everything and closes
  await pos.getByRole('button', { name: /^Meja A1,/ }).click();
  await expect(pos.getByTestId('table-due')).toHaveText('Rp57.750');
  await expect(pos.locator('.ti .round')).toContainText('Siap');
  await shot(pos, 'e3-05-table');
  await pos.getByRole('button', { name: 'Bayar semua' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('receipt-change')).toHaveText('Rp0');
  // under two workers the receipt sometimes stayed open after one Escape: close it until no overlay is left
  await expect(async () => {
    await pos.keyboard.press('Escape');
    await expect(pos.locator('.ov')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await pos.getByRole('button', { name: /^Meja A1,/ }).click();
  await expect(pos.getByTestId('table-due')).toHaveText('Rp0');
  await pos.getByRole('button', { name: 'Tutup meja' }).click();
  await pos.getByRole('button', { name: 'Ya, tutup' }).click();
  await expect(pos.getByText('Meja A1 ditutup')).toBeVisible();
  await expect(pos.getByRole('button', { name: /^Meja A1, kosong/ })).toBeVisible();

  // a reservation for tonight on A1
  await page.getByRole('link', { name: 'Reservasi' }).first().click();
  await page.getByRole('button', { name: 'Reservasi baru' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama tamu').fill('Budi Santoso');
  await dlg.getByLabel('Jumlah orang').fill('2');
  await dlg.getByLabel('Jam datang').fill('23:45');
  await dlg.getByLabel('Meja').selectOption({ index: 1 });
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('Reservasi dicatat')).toBeVisible();
  await expect(page.locator('tbody tr', { hasText: 'Budi Santoso' })).toContainText('Meja A1');
  await shot(page, 'e3-06-reservation');
});
