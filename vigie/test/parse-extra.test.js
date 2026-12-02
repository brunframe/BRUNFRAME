import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts, mainText, pageTitle, inspectHtml } from '../src/collectors/parse.js';

test('microdonnées schema.org (itemprop) : disponibilité, nom, prix', () => {
  const html = `<div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name" content="Coffret Dresseur d'Élite Pokémon 30 ans (FIXTURE)">x</h1>
    <meta itemprop="price" content="59.99"><meta itemprop="priceCurrency" content="EUR"><link itemprop="availability" href="https://schema.org/OutOfStock"></div>`;
  const [p] = extractProducts(html);
  assert.equal(p.availability, 'out_of_stock');
  assert.match(p.name, /30 ans/);
  assert.equal(p.price, '59.99 EUR');
});

test('disponibilité publiée dans le JSON de la page (JSON-LD invalide ou données d’application)', () => {
  const html = `<title>ETB Pokémon 30e anniversaire (FIXTURE) | Boutique</title><script>window.__DATA__={"product":{"availability":"https://schema.org/PreOrder"}}</script>`;
  const [p] = extractProducts(html);
  assert.equal(p.availability, 'preorder');
  assert.match(p.name, /ETB Pokémon 30e anniversaire/);
});

test('menus, en-têtes et pieds de page ignorés (faux positifs de navigation)', () => {
  const html = `<header><nav>Pokémon - Écarlate et Violet · Pokémon - 30 ans · Dragon Shield</nav></header>
    <main><p>Bienvenue dans notre boutique de jeux de société et de cartes à collectionner à Mundolsheim, ouverte du mardi au samedi.</p></main><footer>Pokémon 30 ans</footer>`;
  const t = mainText(html);
  assert.ok(!/30 ans/.test(t));
  assert.match(t, /Bienvenue/);
});

test('nom produit : titre nettoyé plutôt que le fil d’Ariane', () => {
  const html = `<title>Pokemon Boîte d'entraînement Elite 30e anniversaire pas cher - Auchan.fr</title>
    <nav><span itemprop="name" content="Accueil">Accueil</span></nav><link itemprop="availability" href="https://schema.org/InStock">`;
  const [p] = extractProducts(html);
  assert.equal(p.name, "Pokemon Boîte d'entraînement Elite 30e anniversaire");
  assert.equal(p.availability, 'in_stock');
});

test('flux RSS déclarés par une page', () => {
  const d = inspectHtml('<link rel="alternate" type="application/rss+xml" title="Flux" href="https://exemple.org/feed/">');
  assert.deepEqual(d.feeds, ['https://exemple.org/feed/']);
});

test('titre de page et diagnostic', () => {
  const html = '<meta property="og:title" content="Pokémon fête ses 30 ans : rendez-vous exclusif (FIXTURE)"><script type="application/ld+json">{"@type":"Product","name":"X","offers":{"availability":"InStock"}}</script>';
  assert.match(pageTitle(html), /fête ses 30 ans/);
  const d = inspectHtml(html);
  assert.equal(d.jsonLdBlocks, 1);
  assert.equal(d.products[0].availability, 'in_stock');
});
