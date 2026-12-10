import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 5 acceptance in a real browser: a purchase order does not touch stock; a partial delivery
 * adds exactly what arrived and becomes a bill; paying it, recording an expense and a manual
 * journal keep every report balanced; a posted journal can only be reversed.
 *
 *  - supplier catalogue: milk Rp20.000/kotak (1 kotak = 1.000 ml)
 *  - PO-0001: 10 kotak × Rp20.000 = Rp200.000, approved on save by the owner
 *  - delivery: 4 kotak at Rp22.000 (+10%) on credit → stock 4 L, bill TGH-0001 Rp88.000
 *  - payment Rp50.000 from the bank → bill open Rp38.000
 *  - expense: electricity Rp150.000 cash → profit and loss −Rp150.000
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Dimas Arya', email: `dimas5.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Cikini ${stamp}` };

test('PO, partial receipt, bill payment, expense and journals stay balanced', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Cikini');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();

  // the ingredient comes from Phase 4's screens; create it directly
  const H = { Origin: new URL(page.url()).origin };
  expect(
    (await page.request.post('/api/v1/inventory/items', { data: { name: 'Susu segar', sku: 'SUSU', baseUnit: 'ml', standardCost: 20, units: [{ name: 'kotak', factor: 1000 }] }, headers: H })).status(),
  ).toBe(201);

  // 1. supplier with its catalogue price
  await page.getByRole('link', { name: 'Pembelian' }).first().click();
  await page.getByRole('link', { name: 'Pemasok' }).click();
  await page.waitForURL(/\/purchasing\/suppliers/);
  await page.getByRole('button', { name: 'Tambah pemasok' }).first().click();
  let dlg = page.getByRole('dialog');
  await dlg.getByLabel('Nama pemasok').fill('CV Susu Uji');
  await dlg.getByLabel('Tempo bayar (hari)').fill('14');
  await dlg.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByText('CV Susu Uji ditambahkan')).toBeVisible();
  const supplierPanel = page.getByRole('region', { name: 'Detail CV Susu Uji' });
  await supplierPanel.getByRole('button', { name: '+ Tambah bahan' }).click();
  await supplierPanel.getByLabel('Bahan').selectOption({ label: 'Susu segar (ml)' });
  await supplierPanel.getByLabel('Satuan beli').selectOption('kotak');
  await supplierPanel.getByLabel('Harga per satuan').fill('20000');
  await supplierPanel.getByRole('button', { name: 'Simpan' }).click();
  await expect(supplierPanel.getByText('Rp20.000/kotak')).toBeVisible();

  // 2. purchase order, approved on save; stock does not move
  await page.getByRole('link', { name: 'Pesanan pembelian' }).click();
  await page.waitForURL(/\/purchasing$/);
  await expect(page.getByRole('radiogroup', { name: 'Status PO' })).toBeVisible(); // the supplier panel has its own "Buat PO"
  await page.getByRole('button', { name: 'Buat PO' }).first().click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Pemasok').selectOption({ label: 'CV Susu Uji · tempo 14 hari' });
  await dlg.getByLabel('Bahan 1', { exact: true }).selectOption({ label: 'Susu segar (ml)' });
  await expect(dlg.getByLabel('Satuan bahan 1')).toHaveValue('kotak'); // from the supplier catalogue
  await dlg.getByLabel('Jumlah', { exact: true }).fill('10');
  await expect(dlg.getByText('Rp200.000')).toBeVisible();
  await shot(page, 'e5-01-po');
  await dlg.getByRole('button', { name: 'Simpan & setujui' }).click();
  await expect(page.getByText('PO-0001 disetujui, menunggu barang')).toBeVisible();
  const milkQty = async () => {
    const locs = await (await page.request.get('/api/v1/inventory/locations')).json();
    const stock = await (await page.request.get(`/api/v1/inventory/stock?locationId=${locs[0].id}`)).json();
    return stock.items.find((i: { name: string }) => i.name === 'Susu segar')?.qty ?? 0;
  };
  expect(await milkQty()).toBe(0);

  // 3. 4 of 10 arrive, 10% dearer, on credit
  await page.getByRole('row', { name: /PO-0001/ }).click();
  const poPanel = page.getByRole('region', { name: 'Detail PO-0001' });
  await poPanel.getByRole('button', { name: 'Terima barang' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Datang (kotak)').fill('4');
  await dlg.getByLabel('Harga faktur').fill('22000');
  await expect(dlg.getByText('Lebih mahal 10% dari PO')).toBeVisible();
  await expect(dlg.getByRole('radio', { name: 'Tempo (jadi tagihan)' })).toHaveAttribute('aria-checked', 'true');
  await dlg.getByRole('button', { name: 'Catat penerimaan' }).click();
  await expect(page.getByText(/Barang diterima · Rp88\.000 · TGH-0001/)).toBeVisible();
  await expect(page.getByText(/Harga naik: Susu segar \+10%/)).toBeVisible();
  await expect(poPanel.getByText('Diterima sebagian')).toBeVisible();
  await expect(poPanel.getByText('4/10 kotak')).toBeVisible();
  await shot(page, 'e5-02-po-sebagian');

  expect(await milkQty()).toBe(4000); // ml: exactly what arrived
  await page.getByRole('link', { name: 'Stok' }).first().click();
  await expect(page.getByRole('row', { name: /Susu segar/ })).toContainText('4 L');

  // 4. pay part of the bill from the bank
  await page.getByRole('link', { name: 'Pembelian' }).first().click();
  await page.getByRole('link', { name: 'Tagihan & hutang' }).click();
  await page.waitForURL(/\/purchasing\/bills/);
  await expect(page.getByRole('region', { name: 'Umur hutang' })).toContainText('Rp88.000');
  await page.getByRole('row', { name: /TGH-0001/ }).click();
  const billPanel = page.getByRole('region', { name: 'Detail TGH-0001' });
  await billPanel.getByRole('button', { name: 'Catat pembayaran' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Jumlah').fill('50000');
  await dlg.getByLabel('Dibayar dari').selectOption({ label: '1-1200 · Bank' });
  await dlg.getByRole('button', { name: /Catat pembayaran/ }).click();
  await expect(page.getByText('BYR-0001 tercatat')).toBeVisible();
  await expect(billPanel.getByText('Dibayar sebagian')).toBeVisible();
  await expect(billPanel).toContainText('Rp38.000');
  await shot(page, 'e5-03-tagihan');

  // 5. an expense paid in cash
  await page.getByRole('link', { name: 'Keuangan' }).first().click();
  await page.waitForURL(/\/finance$/);
  await page.getByRole('link', { name: 'Biaya' }).click();
  await page.waitForURL(/\/finance\/expenses/);
  const composer = page.getByRole('region', { name: 'Catat biaya' });
  await composer.getByLabel('Akun biaya').selectOption({ label: 'Listrik, air & internet' });
  await composer.getByLabel('Keterangan').fill('Token listrik');
  await composer.getByLabel('Jumlah').fill('150000');
  await composer.getByRole('button', { name: /Simpan biaya/ }).click();
  await expect(page.getByText('BYA-0001 tercatat')).toBeVisible();
  await expect(page.getByRole('button', { name: /Token listrik/ })).toBeVisible();

  // 6. reports: the loss is the expense; the balance sheet balances and agrees with stock and bills
  await page.getByRole('link', { name: 'Laba rugi' }).click();
  await page.waitForURL(/\/finance$/);
  const pl = page.getByRole('region', { name: 'Laporan laba rugi' });
  await expect(pl.getByRole('row', { name: /Listrik, air & internet/ })).toContainText('Rp150.000');
  await expect(pl.getByRole('row', { name: /Laba bersih/ })).toContainText('(Rp150.000)');
  await shot(page, 'e5-04-laba-rugi');
  await page.getByRole('link', { name: 'Neraca' }).click();
  await page.waitForURL(/\/finance\/balance-sheet/);
  await expect(page.getByText('Seimbang: aset = kewajiban + ekuitas')).toBeVisible();
  await expect(page.getByLabel('Cocok')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Neraca', exact: true })).toContainText('Rp38.000'); // hutang usaha
  await shot(page, 'e5-05-neraca');

  // 7. automatic journals are not reversed by hand; a manual one is, once
  await page.getByRole('link', { name: 'Jurnal' }).click();
  await page.waitForURL(/\/finance\/journals/);
  await page.getByRole('row', { name: /Bayar TGH-0001/ }).click();
  await expect(page.getByText('Jurnal otomatis tidak dibalik manual', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Jurnal manual' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Keterangan').fill('Setoran modal awal');
  await dlg.getByLabel('Akun baris 1').selectOption({ label: '1-1100 · Kas outlet' });
  await dlg.getByLabel('Debit baris 1').fill('1000000');
  await dlg.getByLabel('Akun baris 2').selectOption({ label: '3-1000 · Modal pemilik' });
  await dlg.getByLabel('Kredit baris 2').fill('900000');
  await expect(dlg.getByText('Selisih Rp100.000')).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Posting jurnal' })).toBeDisabled();
  await dlg.getByLabel('Kredit baris 2').fill('1000000');
  await expect(dlg.getByText('Seimbang', { exact: true })).toBeVisible();
  await dlg.getByRole('button', { name: 'Posting jurnal' }).click();
  await expect(page.getByText(/JU-\d{4} terposting/)).toBeVisible();
  const jPanel = page.getByRole('region', { name: /^Jurnal JU-/ });
  await jPanel.getByRole('button', { name: 'Balik jurnal' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Alasan').fill('Salah nominal');
  await dlg.getByRole('button', { name: 'Balik jurnal' }).click();
  await expect(page.getByText(/dibalik oleh JU-\d{4}/)).toBeVisible();
  await expect(page.getByRole('region', { name: /^Jurnal JU-/ }).getByText('Pembalik', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: /^Jurnal JU-/ }).getByRole('button', { name: 'Balik jurnal' })).toHaveCount(0);
  await shot(page, 'e5-06-jurnal');
});
