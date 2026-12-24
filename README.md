# Ma Biblio

**Adresse : https://ma-biblio.pages.dev/** (Cloudflare Pages, projet `ma-biblio`, même compte que penalites-hockey ; chaque commit sur `main` est mis en ligne automatiquement)

Bibliothèque personnelle pour noter tout ce qu'on a lu ou vu : livres, mangas, films, séries, animés et jeux vidéo.

Projet indépendant de Vincent. Aucun lien avec RL-Pompes / Les Trois Mousrockets ni avec penalites-hockey.

## Ce que fait l'appli

- Ajouter un livre, un manga, un film, une série ou un animé à la main.
- Prendre la couverture en photo : la photo sert d'image et l'IA de Cloudflare (gratuite) lit le type, le titre, l'auteur et le tome, puis l'appli propose la bonne fiche. Si l'IA n'est pas disponible, lecture simple sur le téléphone.
- Scanner le code-barres (livres, mangas) : la fiche est remplie avec l'ISBN.
- 🆕 Nouvelles sorties : une fois par jour, les animés (AniList) et séries (TVmaze) « En attente d'une suite » sont vérifiés ; s'il est sorti un épisode ou une saison, ils passent en « 🆕 Suite dispo ». Bouton « Vérifier maintenant » dans le menu ☰.
- Bouton « Chercher » pour remplir la fiche automatiquement (auteur, année, couverture) :
  Open Library (livres), AniList (mangas, animés), TVmaze (séries), Wikipédia (films), Wikipédia en anglais (jeux vidéo).
- Statut : lu/vu, en cours, à lire/à voir, en attente d'une suite, abandonné.
- Progression (tome, épisode…), note sur 5, date, avis.
- 📊 Stats (bouton en haut) : total, lus/vus, note moyenne, détail par catégorie, titres terminés dans l'année, meilleures notes. Marche aussi sur la bibliothèque d'un ami, sauf s'il a coché « Garder mes stats pour moi » (menu ☰, partage ; réglage gardé dans Workers KV).
- Filtres par type et par statut, recherche, tri par date d'ajout, par note ou par nom (le choix est gardé sur le téléphone).
- 📋 Coller une liste (menu ☰) : un titre par ligne, avec type / statut / tome en option (« One Piece – manga – tome 45 »), rubriques « Mangas : », vérification avant ajout, doublons ignorés. Aucune autre appli nécessaire. Le bouton est aussi sur l'accueil tant que la bibliothèque est vide ; après l'ajout, l'appli propose de partager sa bibliothèque si ce n'est pas déjà fait.
- Export / import d'une sauvegarde (fichier JSON).
- Entre amis : bouton « Je l'ajoute aussi », réactions (emoji + petit mot), fil 👥 « Quoi de neuf chez mes amis » et réactions reçues, filtre « En commun ».
- 👀 Visites : chaque personne qui ouvre ton lien de partage est comptée (une fois par jour) ; le nombre s'affiche dans 📊 Stats.
- 🔔 Notifications (menu ☰) : prévenu sur le téléphone quand un ami que tu suis ajoute ou termine quelque chose. Sur iPhone, il faut d'abord ajouter l'appli à l'écran d'accueil.
- Installable comme une appli (iPhone, Android, ordinateur) : icône et manifeste.

## Comptes et partage

- Connexion avec Google ou e-mail + mot de passe (Firebase Authentication, projet `ma-biblio-575fe`).
- Chaque bibliothèque est enregistrée en ligne (Cloud Firestore, Europe) : `users/{uid}` et `users/{uid}/items/{id}`.
- Menu ☰ → « Partager ma bibliothèque » : crée un lien `?biblio=<id>` lisible sans compte, en lecture seule.
- « 💌 Inviter un ami » (menu ☰ et fil 👥) : envoie l'adresse de l'appli pour que l'ami crée sa propre bibliothèque (ne partage pas la tienne).
- Sur la bibliothèque d'un ami : « Ajouter à mes amis » pour la retrouver dans le menu.
- Règles de sécurité : `firestore.rules` (à recopier dans la console Firebase si on les modifie).
- La liste enregistrée sur le téléphone avant les comptes est reprise automatiquement à la première connexion.

## Fichiers

- `index.html` : la page
- `style.css` : l'apparence (pensée pour iPhone)
- `app.js` : tout le fonctionnement
- `cloud.js` : connexion et base de données (Firebase)
- `firestore.rules` : qui a le droit de lire et d'écrire
- `functions/api/couverture.js` : lecture des photos par l'IA de Cloudflare (Workers AI)
- `functions/api/s/[[route]].js` : visites et notifications (Web Push), stockage Workers KV (binding `KV`)
- `sw.js` : affiche les notifications sur le téléphone
- `wrangler.toml` : réglages Cloudflare Pages (branche l'IA, binding `AI`) ; compte gratuit = arrêt automatique au quota du jour, jamais de facture
