import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractProducts, parseFeed } from '../src/collectors/parse.js';
import { parseRobots, assertPublicUrl } from '../src/collectors/http.js';
import { transitionType } from '../src/collectors/run.js';

const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('JSON-LD : nom, disponibilité, prix', () => {
  const [p] = extractProducts(fx('product-preorder.html'));
  assert.equal(p.availability, 'preorder');
  assert.match(p.name, /30th Anniversary/);
  assert.equal(p.price, '59.99 EUR');
  const [q] = extractProducts(fx('product-instock-graph.html'));
  assert.equal(q.availability, 'in_stock');
});

test('transitions de disponibilité → type d’alerte', () => {
  assert.equal(transitionType(null, 'preorder'), 'SORTIE');
  assert.equal(transitionType('preorder', 'in_stock'), 'STOCK_CONFIRME');
  assert.equal(transitionType('out_of_stock', 'in_stock'), 'REASSORT');
  assert.equal(transitionType('in_stock', 'out_of_stock'), 'RUPTURE');
  assert.equal(transitionType('in_stock', 'in_stock'), null);
  assert.equal(transitionType(null, 'out_of_stock'), null);
});

test('flux RSS et Atom', () => {
  const items = parseFeed(fx('feed.xml'));
  assert.equal(items.length, 2);
  assert.match(items[0].title, /Pokémon 30 ans/);
  assert.ok(items[0].published_at);
  const atom = parseFeed('<feed><entry><title>Réassort ETB</title><link href="https://ex.fr/a"/><id>x1</id><updated>2026-12-01T10:00:00Z</updated></entry></feed>');
  assert.equal(atom[0].link, 'https://ex.fr/a');
});

test('robots.txt respecté', () => {
  const allow = parseRobots('User-agent: *\nDisallow: /panier\nDisallow: /api/\nAllow: /api/public\n\nUser-agent: VigieTCG\nDisallow: /prive', 'VigieTCG/0.1');
  assert.equal(allow('/prive/x'), false);
  assert.equal(allow('/panier'), true, 'groupe spécifique prioritaire sur *');
  const star = parseRobots('User-agent: *\nDisallow: /api/\nAllow: /api/public', 'Autre');
  assert.equal(star('/api/stock'), false);
  assert.equal(star('/api/public/x'), true);
  assert.equal(parseRobots('User-agent: *\nDisallow:', 'x')('/tout'), true);
});

test('adresses internes refusées', async () => {
  await assert.rejects(assertPublicUrl('http://127.0.0.1/admin'));
  await assert.rejects(assertPublicUrl('http://localhost:8787/'));
  await assert.rejects(assertPublicUrl('file:///etc/passwd'));
  await assert.rejects(assertPublicUrl('http://192.168.1.1/'));
});
