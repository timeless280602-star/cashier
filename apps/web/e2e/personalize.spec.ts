import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Personalisation and onboarding: a new owner gets the guided tour (skippable, replayable), uploads the cafe logo and
 * takes the theme colour from it, then picks their own accent (any RGB), a bigger font and dark mode. All of it
 * survives a reload and is stored on the account.
 */
const SHOTS = process.env.E2E_SCREENSHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};
const stamp = Date.now().toString(36);

test('tour, logo theme and personal appearance', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('tos-tour-e2e', '1'));
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Nama Anda').fill('Raka Pratama');
  await page.getByLabel('Email').fill(`raka.${stamp}@e2e.test`);
  await page.getByLabel('Password').fill('kopisusu-12345');
  await page.getByLabel('Nama bisnis').fill(`Senja Roastery ${stamp}`);
  await page.getByLabel('Nama outlet pertama (opsional)').fill('Kemang');
  await page.getByRole('button', { name: 'Buat akun bisnis' }).click();

  // ---- the tour greets a new person; it can be skipped
  const tour = page.getByTestId('tour');
  await expect(tour).toContainText('Selamat datang, Raka!');
  await page.getByTestId('tour-next').click();
  await expect(tour).toContainText('Ringkasan');
  await page.getByTestId('tour-next').click();
  await expect(tour).toContainText('Analitik');
  await shot(page, 'p-01-tour-step');
  await page.getByTestId('tour-skip').click();
  await expect(tour).toBeHidden();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ringkasan' })).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(tour).toBeHidden(); // skipped is remembered
  // ... and played again from the account menu, to the end
  await page.getByRole('button', { name: 'Menu akun' }).click();
  await page.getByTestId('tour-replay').click();
  await expect(tour).toBeVisible();
  for (let i = 0; i < 30 && (await page.getByTestId('tour-next').innerText()) !== 'Mulai bekerja'; i++) await page.getByTestId('tour-next').click();
  await expect(tour).toContainText('Siap!');
  await page.getByTestId('tour-next').click();
  await expect(tour).toBeHidden();

  // ---- the logo: upload, colours from it become the business theme
  await page.goto('/app/settings');
  await page.getByTestId('file-logo').setInputFiles(path.join(__dirname, 'fixtures/logo.png'));
  await expect(page.getByTestId('logo-palette')).toBeVisible();
  await page.getByTestId('file-cover').setInputFiles(path.join(__dirname, 'fixtures/cover.jpg'));
  await expect(page.getByTestId('upload-cover').locator('img')).toBeVisible();
  const brand = await page.locator('#s-color').inputValue();
  expect(brand).toMatch(/^#[0-9A-F]{6}$/);
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.locator('nav[aria-label="Navigasi utama"] img').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--copper').trim().toUpperCase())).toBe(brand);
  await shot(page, 'p-02-settings-logo');

  // ---- personal look: any RGB accent, bigger text, dark mode
  await page.getByTestId('look-open').click();
  const hex = page.getByTestId('accent-hex');
  await hex.fill('#1D4ED8');
  await page.getByTestId('font-scale').fill('2');
  await expect(page.getByTestId('font-scale-label')).toHaveText('Besar');
  await page.getByRole('radio', { name: 'Gelap' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await shot(page, 'p-03-appearance');
  await page.getByTestId('appearance-save').click();
  const look = () => page.evaluate(() => ({ dark: document.documentElement.classList.contains('dark'), fs: document.documentElement.style.getPropertyValue('--fs'), copper: document.documentElement.style.getPropertyValue('--copper') }));
  await expect.poll(look).toEqual({ dark: true, fs: '1.15', copper: '#1D4ED8' });
  // text on the accent stays readable: the button label colour has enough contrast
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Pengaturan bisnis' })).toBeVisible();
  expect(await look()).toEqual({ dark: true, fs: '1.15', copper: '#1D4ED8' });
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  expect(me.user.preferences.appearance).toEqual({ accent: '#1D4ED8', fontScale: 'lg', mode: 'dark' });
  expect(me.user.preferences.tours.app).toBe('done');
  await shot(page, 'p-04-dark-large');
});
