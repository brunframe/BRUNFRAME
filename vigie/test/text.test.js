import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchEvent, classifyProduct, inferAlertType, normalize } from '../src/text.js';

const events = JSON.parse(readFileSync(new URL('../config/events.json', import.meta.url))).events;

test('les 4 appellations renvoient au même événement', () => {
  for (const t of ['Pokémon 30 ans', 'Pokémon 30th Anniversary', 'Pokémon 30e anniversaire', 'Pokémon 30th',
    'ETB POKEMON 30TH ANNIVERSARY', 'Coffret 30ème anniversaire Pokémon', 'Display — Pokémon : 30ᵉ anniversaire']) {
    assert.equal(matchEvent(t, events)?.slug, 'pokemon-30-ans', t);
  }
});

test('pas de faux positif sans « Pokémon » ni sur une autre extension', () => {
  assert.equal(matchEvent('Perceuse — 30 ans de garantie', events), null);
  assert.equal(matchEvent('Pokémon Écarlate et Violet — Flammes Obsidiennes', events), null);
});

test('extensions futures prêtes mais inactives par défaut', () => {
  assert.equal(matchEvent('Display Évolutions Prismatiques', events), null);
  assert.equal(matchEvent('Display Évolutions Prismatiques', events, { includeInactive: true })?.slug, 'evolutions-prismatiques');
  assert.equal(matchEvent('Paldean Fates ETB', events, { includeInactive: true })?.slug, 'destinees-de-paldea');
});

test('normalisation : ligatures et accents (Hœnheim)', () => {
  assert.equal(normalize('Hœnheim'), 'hoenheim');
  assert.equal(normalize("Coffret Dresseur d'Élite"), 'coffret dresseur d elite');
});

test('classification produit', () => {
  assert.equal(classifyProduct('Coffret Dresseur d’Élite Pokémon 30 ans').category, 'etb');
  assert.equal(classifyProduct('Display 36 boosters Pokémon 30th').category, 'display');
  assert.equal(classifyProduct('Bundle 6 boosters').category, 'bundle');
  assert.equal(classifyProduct('Booster Pokémon 30 ans').category, 'booster');
  assert.equal(classifyProduct('Carte promo exclusive').category, 'promo');
  const f = classifyProduct('Précommande — Coffret édition limitée exclusif');
  assert.deepEqual(f.flags.sort(), ['edition_limitee', 'exclusif', 'precommande']);
});

test('type déduit du texte, prudent par défaut', () => {
  assert.equal(inferAlertType('Réassort ETB Pokémon 30 ans samedi'), 'REASSORT');
  assert.equal(inferAlertType('Sortie le 27 février : précommande ouverte'), 'SORTIE');
  assert.equal(inferAlertType('Arrivage en rayon ce matin'), 'ARRIVAGE');
  assert.equal(inferAlertType('Pokémon fête ses 30 ans'), 'INFORMATION');
});
