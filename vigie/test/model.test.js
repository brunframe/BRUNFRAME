import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessReliability, coherentType, storeStatus } from '../src/model.js';
import { haversineKm, zoneForCommune } from '../src/geo.js';
import { matchSubscription } from '../src/matcher.js';
import { readFileSync } from 'node:fs';

const communes = new Map(JSON.parse(readFileSync(new URL('../data/communes-67.json', import.meta.url))).communes
  .map((c) => [c.code, { ...c, name: c.nom }]));
const STRASBOURG = '67482', ILLKIRCH = '67218', GEISPOLSHEIM = '67152', HAGUENAU = '67180', SELESTAT = '67462';

test('fiabilité : jamais CONFIRMÉ sans source officielle ou validation', () => {
  assert.equal(assessReliability([{ kind: 'community', url: 'https://a.fr/1' }]).level, 'RUMEUR');
  assert.equal(assessReliability([{ kind: 'community', url: 'https://a.fr/1' }, { kind: 'community', url: 'https://b.fr/2' }]).level, 'PROBABLE');
  assert.equal(assessReliability([{ kind: 'community', url: 'https://a.fr/1' }, { kind: 'community', url: 'https://a.fr/2' }]).level, 'RUMEUR', 'même site ≠ indépendant');
  assert.equal(assessReliability(Array.from({ length: 5 }, (_, i) => ({ kind: 'press', url: `https://s${i}.fr` }))).level, 'PROBABLE');
  assert.equal(assessReliability([{ kind: 'official_structured', url: 'https://x.fr' }]).level, 'CONFIRME');
  assert.equal(assessReliability([{ kind: 'community' }], { verified: true }).level, 'CONFIRME');
});

test('« stock confirmé » exige CONFIRMÉ', () => {
  assert.equal(coherentType('STOCK_CONFIRME', 'PROBABLE'), 'ARRIVAGE');
  assert.equal(coherentType('STOCK_CONFIRME', 'CONFIRME'), 'STOCK_CONFIRME');
});

test('statut carte', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const at = '2026-12-01T12:00:00Z';
  assert.equal(storeStatus(null), 'none');
  assert.equal(storeStatus({ detected_at: at, stock_status: 'in_stock', reliability: 'CONFIRME' }, { now }), 'confirmed');
  assert.equal(storeStatus({ detected_at: at, stock_status: 'in_stock', reliability: 'RUMEUR' }, { now }), 'check');
  assert.equal(storeStatus({ detected_at: at, stock_status: 'out_of_stock', reliability: 'PROBABLE' }, { now }), 'out');
  assert.equal(storeStatus({ detected_at: '2026-11-01T12:00:00Z', stock_status: 'in_stock', reliability: 'CONFIRME' }, { now }), 'none');
});

test('distances réelles entre communes (centres officiels)', () => {
  const d = haversineKm(communes.get(STRASBOURG), communes.get(HAGUENAU));
  assert.ok(d > 20 && d < 35, `Strasbourg–Haguenau ${d}`);
  assert.ok(haversineKm(communes.get(STRASBOURG), communes.get(ILLKIRCH)) < 10);
  assert.ok(haversineKm(communes.get(STRASBOURG), communes.get(SELESTAT)) > 30);
});

test('zone Discord : rattachement explicite puis repli géographique', () => {
  const zones = [{ slug: 'strasbourg', channel: '📍-strasbourg', hub_code: STRASBOURG, fallback_radius_km: 6 }];
  const cm = new Map(communes); cm.set(STRASBOURG, { ...cm.get(STRASBOURG), zone: 'strasbourg' });
  assert.equal(zoneForCommune(STRASBOURG, { communesByCode: cm, zones })?.slug, 'strasbourg');
  assert.equal(zoneForCommune(SELESTAT, { communesByCode: cm, zones }), null);
});

const sig = (store_id, extra = {}) => ({ status: 'published', scope: 'physical', store_id, event_slug: 'pokemon-30-ans', alert_type: 'ARRIVAGE', reliability: 'PROBABLE', ...extra });
const store = (insee) => ({ id: 1, insee, lat: null, lon: null });
const paul = { active: true, cities: [STRASBOURG, ILLKIRCH, GEISPOLSHEIM, '67267'], events: [], types: [], min_reliability: 'A_SURVEILLER', online: false };

test('Paul : seulement ses villes', () => {
  assert.ok(matchSubscription(paul, sig(1), store(ILLKIRCH), communes).ok);
  assert.ok(!matchSubscription(paul, sig(1), store(HAGUENAU), communes).ok);
});

test('Tout le Bas-Rhin', () => {
  assert.ok(matchSubscription({ ...paul, cities: [], all_department: true }, sig(1), store(SELESTAT), communes).ok);
});

test('Rayon 20 km autour de Strasbourg', () => {
  const sub = { ...paul, cities: [], radius_km: 20, center_code: STRASBOURG };
  assert.ok(matchSubscription(sub, sig(1), store(ILLKIRCH), communes).ok);
  assert.ok(!matchSubscription(sub, sig(1), store(SELESTAT), communes).ok);
  const exact = { id: 1, insee: HAGUENAU, lat: 48.58, lon: 7.75 }; // point fictif proche de Strasbourg
  assert.ok(matchSubscription(sub, sig(1), exact, communes).ok, 'coordonnées exactes prioritaires sur le centre de commune');
});

test('filtres événement, type, fiabilité minimale', () => {
  assert.ok(!matchSubscription({ ...paul, events: ['mega-evolution'] }, sig(1), store(ILLKIRCH), communes).ok);
  assert.ok(!matchSubscription({ ...paul, types: ['REASSORT'] }, sig(1), store(ILLKIRCH), communes).ok);
  assert.ok(!matchSubscription({ ...paul, min_reliability: 'CONFIRME' }, sig(1), store(ILLKIRCH), communes).ok);
  assert.ok(!matchSubscription(paul, sig(1, { alert_type: 'RUPTURE' }), store(ILLKIRCH), communes).ok, 'rupture jamais envoyée');
});
