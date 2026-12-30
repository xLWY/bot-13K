# Système de tickets v2 — guide de configuration

Le nouveau système est **entièrement configurable depuis Discord** avec la commande
`/ticketconfig` (permission **Gérer le serveur**). Aucun fichier à modifier, aucun redéploiement
nécessaire pour changer un réglage.

> Il n'existe qu'**une seule commande** pour les tickets : `/ticketconfig` (ou `!ticketconfig`).
> Les anciennes commandes `/ticket`, `/claim` et `/close` ont été retirées : tout se fait depuis le
> dashboard et les boutons du panneau / des tickets.

Version préfixée : `!ticketconfig` (selon le préfixe du serveur). Les fautes de frappe sont
corrigées automatiquement : `!configticket`, `!tiketconfig`, `!TICKET_CONFIG` ouvrent aussi le
dashboard. Aucune correction n'est appliquée si deux commandes sont trop proches ou si la saisie
est trop courte.

## Démarrage en 3 étapes

1. `/ticketconfig` → **Types & boutons** → **Ajouter un type** (ou garder le type `Support` par défaut).
2. Retour à l'accueil → **Envoyer / rafraîchir le panneau** → choisis le salon.
3. Le message du panneau apparaît avec un bouton par type. C'est prêt.

Le panneau peut être renvoyé/modifié à tout moment par la même commande : le bot retrouve son
message et le met à jour au lieu d'en créer un nouveau.

## Tout ce qui est configurable

### 🎨 Panneau
- **Mode** : embed ou texte simple.
- **Embed** : titre, description, couleur (`#5865F2` ou `info`, `success`, `warning`, `error`),
  pied de page, image, miniature, auteur (+ icône), champs personnalisés.
- **Texte** : contenu libre quand le mode texte est actif.
- Variables disponibles : `{guild}`, `{count}`.

### 🔘 Types & boutons
Un type = un bouton sur le panneau. Pour chaque type :
- identifiant, emoji, nom affiché, description, style du bouton
  (`Primary`, `Secondary`, `Success`, `Danger`) ;
- **demander un motif** à l'ouverture (formulaire Discord) ;
- **catégorie dédiée** et **rôles staff dédiés** (si vide → réglages globaux) ;
- **message d'ouverture** : embed ou texte, avec titre, description, couleur, pied de page,
  image, miniature, auteur, champs, et mentions activables.

Variables disponibles dans le message d'ouverture : `{number}`, `{user}`, `{username}`,
`{type}`, `{reason}`, `{guild}`, `{channel}`, `{staff}`, `{date}`.

Jusqu'à **25 types** (limite Discord : 25 boutons maximum, 5 par ligne).

### 📁 Catégories & rôles staff
- catégorie des tickets ouverts (création automatique si non définie) ;
- catégorie des tickets fermés (déplacement à la fermeture) ;
- rôles staff globaux (un ou plusieurs) ;
- limite de tickets ouverts par utilisateur (1 à 25).

### 💬 Messages du bot
- ping à l'ouverture ;
- message envoyé en MP au créateur à la fermeture (activable) ;
- motif de fermeture par défaut ;
- question de feedback et message de remerciement (activable).

Le feedback est un menu ⭐ envoyé dans le ticket fermé. Seul le créateur peut répondre, une seule fois.

### 📜 Logs & transcript
- salon des logs et activation globale ;
- événements journalisés : ouverture, prise en charge, fermeture, réouverture, suppression, avis ;
- mention des rôles staff dans les logs (activable) ;
- transcript HTML envoyé à la suppression du ticket (activable) ;
- transcript également à la fermeture (activable) ;
- salon des transcripts dédié (sinon le salon des logs est utilisé).

### ⚙️ Comportement
- activation/désactivation globale du système ;
- limite de tickets par utilisateur ;
- délai avant suppression du salon (0 à 60 secondes) ;
- **auto-fermeture** après N heures d'inactivité (0 = désactivé, vérification toutes les 5 minutes) ;
- formulaire de motif à la fermeture (activable).

## Cycle de vie d'un ticket

1. Un membre clique sur un bouton du panneau → un salon est créé dans la catégorie configurée.
2. Message d'ouverture personnalisé, avec boutons **Prendre en charge** et **Fermer**.
3. Un staff clique sur **Prendre en charge** → bouton **Libérer** ajouté.
4. **Fermer** (créateur ou staff) → le créateur perd l'accès au salon, message de fermeture,
   boutons **Rouvrir** et **Supprimer**, MP et feedback si activés.
5. **Supprimer** (staff) → transcript si activé, puis suppression du salon après le délai choisi.

## Variables de remplacement

| Variable | Signification |
|---|---|
| `{number}` | Numéro du ticket (ex. `012`) |
| `{user}` | Mention du créateur |
| `{username}` | Pseudo du créateur |
| `{type}` | Nom du type de ticket |
| `{reason}` | Motif indiqué |
| `{guild}` | Nom du serveur |
| `{channel}` | Mention du salon du ticket |
| `{staff}` | Mentions des rôles staff |
| `{closer}` / `{claimer}` | Membre ayant fermé / pris le ticket |
| `{date}` | Date actuelle (fr-FR) |
| `{status}` | `Ouvert` ou `Fermé` |

## Champs d'embed personnalisés

Dans le champ « Champs », écris une ligne par champ :

```
Type::Support::true
Motif::Bug rencontré::false
```

Format : `Nom::Valeur::true|false` (le dernier paramètre = champ sur la même ligne).
L'outil gère automatiquement la limite de 25 champs : 23 champs personnalisés maximum dans le
message d'ouverture (2 champs réservés au type et au statut).

## Dépannage

| Symptôme | Solution |
|---|---|
| `/ticketconfig` n'apparaît pas | Commandes globales : jusqu'à 1 h de délai. Mets `GUILD_ID` dans Render pour un enregistrement immédiat, puis redéploie. |
| Le panneau n'affiche qu'un bouton | C'est le type par défaut. Ajoute d'autres types dans **Types & boutons**, puis **Envoyer / rafraîchir le panneau**. |
| `Missing Permissions` à l'ouverture | Le bot doit pouvoir « Gérer les salons » et créer des salons dans la catégorie. |
| Aucun log | Vérifie que les logs sont activés **et** qu'un salon est sélectionné. |
| Ticket non supprimé | Vérifie le délai de suppression et que le bot a « Gérer les salons ». |
