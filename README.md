# Ma Biblio

Bibliothèque personnelle pour noter tout ce qu'on a lu ou vu : livres, mangas, films, séries et animés.

Projet indépendant de Vincent. Aucun lien avec RL-Pompes / Les Trois Mousrockets ni avec penalites-hockey.

## Ce que fait l'appli

- Ajouter un livre, un manga, un film, une série ou un animé à la main.
- Prendre la couverture en photo : la photo sert d'image et l'appli essaie de lire le titre dessus.
- Bouton « Chercher » pour remplir la fiche automatiquement (auteur, année, couverture) :
  Open Library (livres), Jikan / MyAnimeList (mangas, animés), TVmaze (séries), iTunes (films).
- Statut : lu/vu, en cours, à lire/à voir, en attente d'une suite, abandonné.
- Progression (tome, épisode…), note sur 5, date, avis.
- Filtres par type et par statut, recherche.
- Export / import d'une sauvegarde (fichier JSON).

Les données restent dans le navigateur de l'appareil (localStorage).

## Fichiers

- `index.html` : la page
- `style.css` : l'apparence (pensée pour iPhone)
- `app.js` : tout le fonctionnement
