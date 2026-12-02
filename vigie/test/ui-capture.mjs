// Captures de l'interface → ../captures/vigie-*.png. BASE = serveur (npm start) ou site statique (dist).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const { chromium, devices } = createRequire(import.meta.url)('playwright'); // Playwright installé globalement
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const PREFIX = process.env.PREFIX || 'vigie';
const OUT = new URL('../../captures/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const errors = [];
const results = [];
async function shot(ctxOpts, name, fn, { full = false } = {}) {
  const ctx = await browser.newContext({ ...ctxOpts, geolocation: { latitude: 48.5734, longitude: 7.7521 }, permissions: ['geolocation'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/tile\.openstreetmap|ERR_|net::|Failed to load resource/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.store-item', { state: 'attached' });
  await fn(page);
  await page.waitForTimeout(700);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  results.push(`${name}: débordement horizontal ${overflow}px`);
  await page.screenshot({ path: `${OUT}${PREFIX}-${name}.png`, fullPage: full });
  await ctx.close();
}
const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const phone = devices['iPhone 13'];
const firstStore = (p) => p.evaluate(() => document.querySelector('.store-item')?.dataset.store);
await shot(desktop, 'carte-desktop', async (p) => { const id = await firstStore(p); await p.evaluate((i) => { location.hash = `#/magasin/${i}`; }, id); await p.waitForSelector('#sheet:not([hidden])'); });
await shot(desktop, 'alertes-desktop', async (p) => { await p.click('.nav a[data-view=feed]'); await p.waitForSelector('#feed .alert'); });
await shot(desktop, 'mes-alertes-desktop', async (p) => { await p.click('.nav a[data-view=me]'); await p.click('[data-preset=stras10]'); await p.click('#sub-save'); await p.waitForSelector('#sub-summary:not([hidden])'); });
await shot(phone, 'carte-mobile', async () => {});
await shot(phone, 'fiche-mobile', async (p) => { const id = await firstStore(p); await p.evaluate((i) => { location.hash = `#/magasin/${i}`; }, id); await p.waitForSelector('#sheet:not([hidden])'); });
await shot(phone, 'liste-mobile', async (p) => { await p.click('[data-mode=list]'); await p.click('#locate'); await p.waitForTimeout(500); });
await shot(phone, 'alertes-mobile', async (p) => { await p.click('.nav a[data-view=feed]'); await p.waitForSelector('#feed .alert'); });
await shot(phone, 'mes-alertes-mobile', async (p) => { await p.click('.nav a[data-view=me]'); await p.click('[data-preset=stras10]'); });
await browser.close();
console.log(results.join('\n'));
console.log(errors.length ? `ERREURS :\n${errors.join('\n')}` : 'Aucune erreur JS.');
