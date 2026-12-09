import { expect, test } from '@playwright/test';

/**
 * Production build only (E2E_PROD=1, `next start`): the service worker lets a till that lost the network reload the
 * page and keep selling cash. Dev mode does not register the worker.
 */
test.skip(!process.env.E2E_PROD, 'needs the production build (next start) and E2E_PROD=1');
const PIN = '246810';
const stamp = Date.now().toString(36);

test('the till reloads offline from the service worker and still sells cash', async ({ browser }) => {
  test.setTimeout(150_000);
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill('Sekar Ayu');
  await page.getByLabel('Email').fill(`pwa.${stamp}@e2e.test`);
  await page.getByLabel('Password').fill('kopisusu-12345');
  await page.getByLabel('Nama bisnis').fill(`PWA Senja ${stamp}`);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  const api = page.request;
  const H = { Origin: new URL(page.url()).origin };
  expect((await api.post('/api/v1/auth/pin', { data: { pin: PIN }, headers: H })).status()).toBe(200);
  const cat = await (await api.post('/api/v1/catalog/categories', { data: { name: 'Kopi' }, headers: H })).json();
  await api.post('/api/v1/catalog/products', { data: { name: 'Kopi Susu', sku: 'KP-01', basePrice: 20_000, categoryId: cat.id }, headers: H });
  const me = await (await api.get('/api/v1/auth/me')).json();
  const dev = await (await api.post('/api/v1/devices', { data: { name: 'Kasir PWA', type: 'pos', outletId: me.tenant.outlets[0].id }, headers: H })).json();

  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const pos = await c.newPage();
  await pos.goto('/pos');
  await pos.getByLabel('Kode aktivasi').fill(dev.activationCode);
  await pos.getByRole('button', { name: 'Aktifkan' }).click();
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await pos.locator('.pos .tile').first().waitFor();
  await pos.waitForFunction(() => navigator.serviceWorker?.controller !== null || navigator.serviceWorker?.ready.then(() => true), null, { timeout: 30_000 });
  await pos.reload(); // the worker now controls the page and caches this load's chunks
  await pos.locator('.pos .tile').first().waitFor();
  await pos.waitForTimeout(1500);

  await c.setOffline(true);
  await pos.reload();
  // the page itself comes from the worker's cache; the server session cannot be checked, so the cashier signs in
  // offline with the PIN the till verified before (menu from the device copy)
  await expect(pos.getByRole('heading', { name: 'Siapa yang bertugas?' })).toBeVisible({ timeout: 20_000 });
  await pos.getByRole('button', { name: /Sekar Ayu/ }).click();
  for (const d of PIN) await pos.getByRole('button', { name: d, exact: true }).click();
  await expect(pos.getByTestId('net-chip')).toContainText('Offline');
  const tile = pos.locator('.pos .tile', { hasText: 'Kopi Susu' });
  await pos.getByRole('group', { name: 'Tipe pesanan' }).getByRole('button', { name: 'Takeaway' }).click();
  await tile.click();
  await pos.getByRole('button', { name: 'Bayar Rp22.000' }).click();
  await pos.getByRole('button', { name: /Uang pas/ }).click();
  await pos.getByTestId('confirm-pay').click();
  await expect(pos.getByTestId('offline-ref')).toBeVisible();
  await pos.keyboard.press('Escape');
  await c.setOffline(false);
  await expect(pos.getByTestId('net-chip')).toContainText('Online', { timeout: 30_000 });
  await expect.poll(async () => (await (await api.get('/api/v1/orders?pageSize=5')).json()).total, { timeout: 30_000 }).toBe(1);
});
