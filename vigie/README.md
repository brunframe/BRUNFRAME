# VIGIE — alertes Pokémon TCG (en ligne + Bas-Rhin 67)

Plateforme d'alertes : arrivages, sorties, réassorts et stocks, avec la **source, la date et le niveau de fiabilité** sur chaque alerte.
Premier événement surveillé : **Pokémon 30th Anniversary**. Non affilié à The Pokémon Company, Nintendo ni aux enseignes.

## Démarrer

```bash
cd vigie
npm install
cp .env.example .env            # puis définir ADMIN_TOKEN (≥ 16 caractères)
npm run import:communes         # 514 communes officielles du 67 (geo.api.gouv.fr)
npm run import:stores           # magasins publics OpenStreetMap (Overpass)
npm start                       # http://127.0.0.1:8787  — admin : /admin
npm test                        # 26 tests (reconnaissance, fiabilité, distances, Discord, parcours complet)
```

Démo sans données réelles : `npm run seed:demo` (magasins et signaux **fictifs marqués DÉMO**, jamais envoyés sur Discord), `npm run clear-demo` pour les retirer.

## Ce que fait le système

| Besoin | Où |
|---|---|
| 4 appellations → un seul événement (30 ans / 30th Anniversary / 30e anniversaire / 30th) | `config/events.json`, `src/text.js` |
| Catégories produit (ETB, display, bundle, booster, coffret, promo, collection, dérivé) + drapeaux précommande / réassort / édition limitée / exclusif | `src/text.js` |
| Base magasins (nom, enseigne, adresse, CP, GPS, téléphone, horaires, lien, type, produits potentiels) | `data/stores-67.json` → SQLite, éditable dans /admin |
| Communes prioritaires + Eurométropole, modifiables | `config/zones.json`, /admin → Communes |
| Alertes par ville, « Tout le Bas-Rhin », rayon 5/10/20/30/50 km | onglet « Mes alertes », `src/matcher.js` |
| Types 🔴 Arrivage · 🟠 Sortie · 🟡 Réassort · 🟢 Stock confirmé · 🔵 Information | `src/model.js` |
| Fiabilité 🟢 Confirmé · 🟡 Probable · 🟠 À surveiller · 🔴 Rumeur | `src/model.js` |
| Salons Discord `🗺️-bas-rhin-67`, `📍-strasbourg`, `📍-illkirch`, `📍-geispolsheim`, `📍-haguenau`, `📍-selestat`, `📍-molsheim`, `🌐-en-ligne` | `src/notify/discord.js`, `npm run discord:setup` |
| Carte du 67 (🟢 stock confirmé · 🟡 à vérifier · 🔴 rupture · ⚪ aucun signal récent) + fiche magasin | `public/` |
| Surveillance automatique : pages produit (schema.org), flux RSS/Atom, pages publiques | `src/collectors/` |

## Règles de fiabilité (jamais de rumeur présentée comme certaine)

- **Confirmé** : données produit publiées par l'enseigne elle-même, ou validation d'un modérateur.
- **Probable** : au moins 2 sources **indépendantes** (sites différents) concordantes sur 48 h. La concordance ne donne jamais « Confirmé ».
- **À surveiller** : média, page officielle détectée automatiquement (à valider).
- **Rumeur** : signalement communautaire → file de modération, jamais diffusé sans relecture.
- « Stock confirmé » est refusé sans niveau Confirmé (rétrogradé en « Arrivage »).
- Quantité, heure, prix : affichés **uniquement** si la source les donne ; sinon « Information non confirmée » / « Non communiquée ».
- Retrait d'une info déjà diffusée → message « ❌ INFORMATION RETIRÉE » dans les mêmes salons.

Seuils réglables dans `.env` : `AUTO_PUBLISH_MIN_RELIABILITY`, `CHANNEL_MIN_RELIABILITY`.

## Sources autorisées

Pages officielles, pages produit, flux RSS publics, communications publiques. Le collecteur respecte `robots.txt`, s'identifie (`CRAWLER_USER_AGENT`), limite la cadence par site, refuse les adresses internes, et **suspend la source** en cas de captcha / anti-robot (aucun contournement). Pas d'accès à des bases internes, pas d'achat automatisé.
Réseaux sociaux : flux RSS officiel si disponible, sinon saisie manuelle dans /admin avec le lien du post.

## Discord

1. Créer un bot (permissions « Gérer les salons » + « Gérer les webhooks »), l'inviter sur le serveur.
2. Renseigner `DISCORD_BOT_TOKEN` et `DISCORD_GUILD_ID` dans `.env`.
3. `npm run discord:setup` (simulation) puis `npm run discord:setup -- --apply` → copie les lignes `DISCORD_WEBHOOK_…` dans `.env`.
Sans webhook, les messages sont écrits dans `var/outbox.jsonl` (mode test).

## Ajouter une extension (Règne Delta, Méga-Évolution, Évolutions Prismatiques, Destinées de Paldea…)

Déjà présentes, **inactives** : /admin → Événements → cocher « Actif », compléter les appellations, tester avec le champ « Tester la reconnaissance ». Une nouvelle collection = un nouveau bloc (nom, appellations, motifs).

## Sources des données

Communes : geo.api.gouv.fr (Etalab, Licence Ouverte 2.0). Magasins : © contributeurs OpenStreetMap (ODbL). Fonds de carte : OpenStreetMap.
