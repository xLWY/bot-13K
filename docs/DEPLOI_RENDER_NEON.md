# Déploiement gratuit : Render + Neon

Objectif : bot Discord **toujours actif**, **0 € dépensé**, **aucune carte bancaire**.
- **Neon** : base PostgreSQL gratuite (1 Go, 100 CU-h/mois). Elle se met en pause quand elle n'est pas utilisée, mais **se réveille toute seule** à la première requête.
- **Render** : Web Service gratuit (0,1 CPU / 512 Mo). Render met en veille après **15 min sans trafic entrant**. Le bot se ping donc lui-même toutes les **8 min** sur `/health` (mécanisme déjà intégré, voir `src/app.js` → `startKeepAlive()`).

> ⚠️ Un bot Discord garde une connexion **sortante** vers Discord : elle ne compte pas comme trafic entrant pour Render. Le self-ping est indispensable — ne le désactive pas.

---

## 1. Discord

1. Va sur <https://discord.com/developers/applications> → **New Application**.
2. Onglet **Bot** → **Reset Token** → copie le token (`DISCORD_TOKEN`).
3. Onglet **General Information** → copie l'**Application ID** (`CLIENT_ID`).
4. Active les 3 intents privilégiés dans **Bot → Privileged Gateway Intents** :
   - **Server Members Intent**
   - **Presence Intent**
   - **Message Content Intent**
5. Récupère ton ID utilisateur : active le *Developer Mode* dans Discord, clique droit sur ton pseudo → **Copy ID** (`OWNER_IDS`).

## 2. Neon (base de données)

1. Va sur <https://console.neon.tech> → inscription gratuite (**pas de carte requise**).
2. **New Project** : nom `xlwy-bot`, région **Frankfurt** (comme Render), version PostgreSQL par défaut.
3. Dans le dashboard du projet, copie la **Connection string** (le format `postgresql://...`).
   - Utilise de préférence l'URL **poolée** si Neon en propose une.
   - C'est la valeur de `DATABASE_URL`.
4. Rien d'autre à faire : les tables sont créées automatiquement au démarrage (`AUTO_MIGRATE=true`).

> Si tu avais une ancienne base Neon/Supabase avec des données, tu peux réutiliser son URL ici : le schéma et les migrations sont les mêmes. Sinon une base vierge fonctionne très bien.

## 3. GitHub

1. Crée un **nouveau dépôt** GitHub.
2. **Important** : pousse le contenu du dossier `bot-13K` **comme racine du dépôt** (`render.yaml`, `Dockerfile` et `package.json` doivent être à la racine, pas dans un sous-dossier).
3. Branche : `main`.
4. Vérifie que `.env` n'est **jamais** commité (il est dans `.gitignore`).

```powershell
cd "C:\Users\eazyt\Documents\Projet par défaut\bot-13K"
git init
git add .
git commit -m "Restart: clean bot for Render + Neon"
git remote add origin https://github.com/<TON_COMPTE>/<TON_REPO>.git
git push -u origin main
```

## 4. Render

1. Va sur <https://dashboard.render.com> → **New +** → **Blueprint**.
2. Connecte ton compte GitHub et sélectionne le dépôt. Render détecte automatiquement `render.yaml`.
3. Renseigne les variables demandées :

| Variable | Valeur |
| --- | --- |
| `DISCORD_TOKEN` | token du bot |
| `CLIENT_ID` | Application ID |
| `OWNER_IDS` | ton ID Discord (chiffres uniquement) |
| `DATABASE_URL` | connection string Neon |
| `GUILD_ID` | facultatif — laisser vide |

4. **Apply**. Le build Docker prend quelques minutes.

## 5. Vérifications

Dans les logs Render, tu dois voir :

```
✅ Web Server running on 0.0.0.0:10000
Keep-alive enabled: https://xxx.onrender.com/health every 8 min
ONLINE ✅
INVITE LINK: https://discord.com/oauth2/authorize?...
```

Teste ensuite :

| URL | Résultat attendu |
| --- | --- |
| `https://<ton-service>.onrender.com/health` | `200`, et `database.degraded: false` |
| `https://<ton-service>.onrender.com/ready` | `200` (`ready: true`) |

Puis dans Discord : invite le bot avec le lien des logs, et teste `/ping`, `/botinfo`, `/manage list` en DM.

⚠️ Si `database.degraded: true` : le bot tourne en mémoire seulement et **perd tout au redémarrage**. Vérifie `DATABASE_URL` (copie bien l'URL complète, avec le mot de passe).

## 6. Limites du gratuit (à connaître)

- Render : 512 Mo de RAM, redémarrage possible (~1 min) si le self-ping échoue ou lors d'un déploiement.
- Neon : 1 Go de stockage et 100 CU-h/mois — largement suffisant pour un bot communautaire.
- Les données sont dans Neon, pas dans Render : un redémarrage du bot ne perd rien.

## 7. Mises à jour

```powershell
git add .
git commit -m "maj du bot"
git push
```

Render redéploie automatiquement. Sauvegarde ponctuelle de la base avec `npm run backup:db` si tu veux garder une copie locale.
