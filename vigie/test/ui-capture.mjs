// Captures de l'interface (serveur lancé séparément : npm start) → ../captures/vigie-*.png
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright'); // Playwright installé globalement
import { mkdirSync } from 'node:fs';
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const OUT = new URL('../../captures/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const errors = [];
async function shot(ctxOpts, name, fn) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/tile\.openstreetmap|ERR_|net::/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#store-rows tr');
  await fn(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}vigie-${name}.png`, fullPage: false });
  await ctx.close();
}
const desktop = { viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 };
await shot(desktop, 'carte-desktop', async (p) => { await p.click('[data-open-store]'); await p.waitForSelector('#store-panel:not([hidden])'); });
await shot(desktop, 'alertes-desktop', async (p) => { await p.click('[data-view=feed]'); await p.waitForSelector('#feed .alert'); });
await shot(desktop, 'mes-alertes-desktop', async (p) => { await p.click('[data-view=me]'); });
await shot({ ...devices['iPhone 13'] }, 'carte-mobile', async () => {});
await shot({ ...devices['iPhone 13'] }, 'alertes-mobile', async (p) => { await p.click('[data-view=feed]'); await p.waitForSelector('#feed .alert'); });
await browser.close();
console.log(errors.length ? `ERREURS :\n${errors.join('\n')}` : 'Aucune erreur JS.');
