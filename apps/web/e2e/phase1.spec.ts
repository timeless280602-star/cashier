import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 1 acceptance in a real browser: an owner registers, sees their outlet, invites a cashier
 * to that outlet, the cashier joins and sees only that outlet, then a POS device is activated
 * and the cashier signs in on it with a PIN.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);
const owner = { name: 'Bima Pratama', email: `bima.${stamp}@e2e.test`, password: 'kopisusu-12345', business: `Kopi Senja ${stamp}`, outlet: 'Kemang' };
const cashier = { name: 'Rina Kasir', email: `rina.${stamp}@e2e.test`, password: 'kasir-pass-123' };

test('owner onboarding, staff invitation, device PIN login', async ({ browser }) => {
  const ownerCtx = await browser.newContext();
  const page = await ownerCtx.newPage();

  await page.goto('/register');
  await shot(page, '01-register');
  await page.getByLabel('Nama Anda').fill(owner.name);
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByLabel('Nama bisnis').fill(owner.business);
  await page.getByLabel('Nama outlet pertama (opsional)').fill(owner.outlet);
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  // since Phase 7 Ringkasan is the sales dashboard; the setup steps stay on top until they are done
  await expect(page.getByText(/Penyiapan \d dari \d selesai/)).toBeVisible();
  await shot(page, '02-overview');

  await page.getByRole('link', { name: 'Outlet' }).first().click();
  await expect(page.getByRole('cell', { name: /Kemang/ })).toBeVisible();
  await shot(page, '03-outlets');

  // invite the cashier
  await page.getByRole('link', { name: 'Staf' }).first().click();
  await page.getByRole('button', { name: 'Undang staf' }).click();
  await page.getByLabel('Email staf').fill(cashier.email);
  await page.getByLabel('Role').selectOption({ label: 'Cashier' });
  await shot(page, '04-invite-dialog');
  await page.getByRole('button', { name: 'Buat undangan' }).click();
  const link = await page.getByLabel('Tautan undangan').inputValue();
  expect(link).toContain('/invite/');
  await page.keyboard.press('Escape');
  await expect(page.getByText(cashier.email)).toBeVisible();

  // cashier accepts in a separate browser
  const cashierCtx = await browser.newContext();
  const cpage = await cashierCtx.newPage();
  await cpage.goto(new URL(link).pathname);
  await expect(cpage.getByRole('heading', { name: new RegExp(`Bergabung ke ${owner.business}`) })).toBeVisible();
  await cpage.getByLabel('Nama Anda').fill(cashier.name);
  await cpage.getByLabel('Buat password').fill(cashier.password);
  await shot(cpage, '05-invite-accept');
  await cpage.getByRole('button', { name: 'Buat akun dan bergabung' }).click();
  await expect(cpage.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  await expect(cpage.getByText(/Masuk sebagai Rina/)).toBeVisible();
  // cashier has no staff/devices/audit menu
  await expect(cpage.getByRole('link', { name: 'Staf' })).toHaveCount(0);
  await cpage.getByRole('link', { name: 'Keamanan akun' }).first().click();
  await cpage.getByLabel('PIN baru').fill('246810');
  await cpage.getByRole('button', { name: 'Simpan PIN' }).click();
  await expect(cpage.getByText('PIN disimpan')).toBeVisible();

  // owner registers a POS device
  await page.getByRole('link', { name: 'Perangkat' }).first().click();
  await page.getByRole('button', { name: 'Daftarkan perangkat' }).first().click();
  await page.getByLabel('Nama perangkat').fill('Kasir Depan');
  await page.getByRole('button', { name: 'Buat kode aktivasi' }).click();
  const code = (await page.locator('p.font-mono').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{8}$/);
  await shot(page, '06-device-code');

  // the tablet: activate, pick staff, PIN
  const tabletCtx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  const tablet = await tabletCtx.newPage();
  await tablet.goto('/pos');
  await tablet.getByLabel('Kode aktivasi').fill(code);
  await tablet.getByRole('button', { name: 'Aktifkan' }).click();
  await expect(tablet.getByRole('heading', { name: 'Siapa yang bertugas?' })).toBeVisible();
  await shot(tablet, '07-pos-staff-picker');
  await tablet.getByRole('button', { name: /Rina Kasir/ }).click();
  for (const d of '246810') await tablet.getByRole('button', { name: d, exact: true }).click();
  // signed in: the POS workstation opens (empty menu until Phase 2 catalog is filled)
  await expect(tablet.getByText('Belum ada menu untuk outlet ini')).toBeVisible();
  await expect(tablet.getByTitle(cashier.name)).toBeVisible();
  await shot(tablet, '08-pos-signed-in');

  // owner sees the trail in the audit log
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Audit log' }).first().click();
  await expect(page.getByRole('cell', { name: 'Masuk dengan PIN' }).first()).toBeVisible();
  await shot(page, '09-audit-log');

  // dark mode works too (light porcelain is the default)
  await page.getByTestId('look-open').click();
  await page.getByRole('radio', { name: 'Gelap' }).click();
  await page.getByTestId('appearance-save').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('link', { name: 'Staf' }).first().click();
  await expect(page).toHaveURL(/\/app\/staff$/);
  await expect(page.locator('td', { hasText: cashier.email })).toBeVisible();
  await expect(page.locator('td', { hasText: cashier.email })).toContainText(cashier.name);
  await shot(page, '10-staff-dark');
});
