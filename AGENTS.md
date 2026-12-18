# Règles du projet

- Axios est interdit : ne pas l'ajouter aux dépendances, aux lockfiles, aux sources
  ou aux exemples de code. Utiliser `fetch` natif de Node et des navigateurs.
- Pour tout appel HTTP en Node, contrôler `response.ok`, décoder explicitement
  la réponse et imposer un délai avec `AbortSignal.timeout`.
- Exécuter `npm run check:dependencies` après toute modification des dépendances
  ou du transport HTTP. Ce contrôle fait aussi partie de `npm test` et de la CI.
- Conserver la configuration ESM de Vite 8 et sa liste d'entrées publiques issue
  de `scripts/site-config.mjs`. La publication utilise le build statique dédié.
- Le dépôt ne contient aucun serveur applicatif : le site est statique et la
  prévisualisation locale passe par Vite. Les prototypes de `docs/archives/` sont
  documentaires, sans fonctions actives ni avis fictifs de secours.
- Publier uniquement les fichiers de `publicFiles`. Rendre les données externes
  avec les API DOM/textContent.
- Maintenir `npm run typecheck` vert : JavaScript actif vérifié en mode strict,
  environnements DOM et Node séparés, types Node alignés sur le runtime 24.
  Contrôler les JSON externes comme `unknown` ; ne pas masquer les erreurs avec
  `@ts-ignore`, `@ts-nocheck` ou un type `any` ajouté pour contourner le contrôle.
- Les scripts de publication résolvent leur racine depuis `import.meta.url`.
  Ne pas utiliser le dossier de lancement pour choisir le `dist` à reconstruire.
  Maintenir le catalogue et les scripts de publication dans le typage strict.
- Les horaires proviennent de `data/store-hours.json` ; générer les pages après
  modification et conserver bandeau, affichage et données structurées cohérents.
  Ne pas inventer de fermeture exceptionnelle. Les exceptions remplacent les
  horaires habituels de la date concernée, dans le fuseau Europe/Paris.
- Le contrôle après publication compare le site à l'artefact du même déploiement.
  Conserver délais, nombre de tentatives et concurrence bornés ; ne pas ignorer
  les différences de contenu ni les erreurs finales du contrôle.
- Une mise à niveau du socle doit garder `.nvmrc`, les bornes Node/npm du
  manifeste, `packageManager`, TypeScript et les types Node cohérents.
  Les workflows lisent npm depuis `packageManager`, sans recopier sa version.
- Vérifier les liens et ressources sur le HTML de `dist/`, avec les ancres des
  pages cibles. Préserver les tests de références cassées dans le seul artefact.
- Le prototype Cloudflare de `cloudflare/` reste local : aucun `main`, route,
  domaine, compte ni URL `workers.dev` ; `html_handling` et `not_found_handling`
  à `none`. Ne pas lancer `wrangler deploy`, `versions upload` ni de commande
  Cloudflare Pages sans mandat explicite ; la seule publication prévue est la
  prévisualisation `wrangler.previsualisation.jsonc`, avec son paquet noindex. Le paquet `dist-cloudflare/` se construit
  uniquement par `scripts/cloudflare-package.mjs` depuis `dist/`.
