
# auto-pieces-equipements-site

Site statique Auto Pièces Équipements. Le build de publication génère le catalogue
puis copie uniquement les fichiers autorisés dans `dist/`. Vite sert au développement
et à la prévisualisation locale (`npm run dev`, `npm run preview`). Aucun serveur
applicatif n'est utilisé.

## Versions et installation

- Node **24.21.0 LTS**, version de référence dans `.nvmrc`, utilisée aussi par les workflows.
- npm **12.0.2**, déclaré dans le manifeste et installé explicitement en CI.
- Vite **8.3.3** pour le site ; TypeScript **7.0.2** pour le contrôle de types.
- Types Node **24.13.4**, alignés sur la majeure du runtime Node 24.
- Dépendances de développement épinglées et `package-lock.json` conservé ; aucune dépendance d'exécution.

Sélectionner Node 24.21.0 avec son gestionnaire de versions, puis :

```sh
npm install --global npm@12.0.2
npm ci
npm test
npm run dev
```

Avec nvm sous Linux/macOS, `nvm install` et `nvm use` lisent `.nvmrc`. Sous Windows,
sélectionner explicitement `24.21.0` dans son gestionnaire de versions.
Le fichier `.npmrc` refuse les versions Node/npm hors des plages supportées.

## Appels HTTP

Axios est interdit dans ce dépôt. Utiliser `fetch` natif, sans dépendance HTTP
supplémentaire.

`npm run check:dependencies` vérifie les sources, les manifestes et les lockfiles
npm, y compris les dépendances indirectes. Ce contrôle est
exécuté par `preinstall` et par `npm test`, donc aussi dans la CI du site.
Les tests vérifient le refus des imports, CDN, alias npm et dépendances indirectes.

Ce contrôle vérifie aussi l'alignement du socle : `.nvmrc`, bornes Node/npm,
`packageManager`, TypeScript et majeure de `@types/node`. Le `.npmrc` doit
conserver `engine-strict=true` et `save-exact=true`. Les versions sources sont
`.nvmrc` et le manifeste. Les workflows lisent la version npm depuis `packageManager`.

Vite 8 utilise `vite.config.mjs`. Le scan des dépendances couvre les pages HTML
de la liste publique partagée avec le build statique.

Les scripts `render-catalog-pages.mjs`, `build-static.mjs` et `validate-site.mjs`
résolvent la racine depuis leur propre emplacement. Un lancement par chemin
absolu depuis un autre dossier génère, reconstruit et valide le même dépôt ;
le répertoire `dist` du dossier de lancement est préservé.

## Horaires du magasin

`data/store-hours.json` est la source des horaires : jours 1 (lundi) à 7
(dimanche), créneaux `HH:MM`, fuseau Europe/Paris. `npm run build` actualise
l'accueil, les pages du catalogue, leurs données structurées et la configuration
du bandeau. Ne pas modifier les horaires directement dans les pages générées.

`exceptions` contient des dates `AAAA-MM-JJ` : `[]` ferme la journée entière ;
une liste de créneaux remplace les horaires habituels de cette date. Une exception
peut aussi ouvrir un dimanche. Les périodes après minuit doivent être réparties
entre les deux dates. Aucune exception n'est configurée par défaut.

Les dates exceptionnelles sont affichées avec leurs horaires dans le bloc du
magasin et dans `specialOpeningHoursSpecification`. Renseigner uniquement des
horaires confirmés ; retirer les anciennes exceptions lorsqu'elles ne sont plus
utiles à l'affichage. La génération refuse dates impossibles, jours manquants,
créneaux inversés ou superposés. Le bandeau utilise la date et l'heure de Paris,
y compris après minuit, et n'annonce pas une ouverture si sa configuration manque.

## Vérification après publication

Le job `verify` du workflow Pages récupère l'archive `github-pages` du même run
après le déploiement. Il compare les SHA256 des 31 fichiers servis et vérifie
quatre chemins internes attendus en HTTP 404. Les requêtes utilisent `fetch`
natif, cinq au maximum simultanément, avec un délai de huit secondes couvrant
aussi le corps des réponses. Six tentatives au maximum, espacées de quinze secondes,
laissent le cache se mettre à jour. Le job est limité à dix minutes.

Un contenu incorrect persistant rend le workflow rouge. Le résultat JSON est
écrit dans le journal du job ; ce contrôle ne déclenche pas de retour arrière
automatique. Pour réutiliser le vérificateur :

```sh
node scripts/verify-publication.mjs /chemin/vers/artefact-extrait https://auto-pieces-equipements.fr/
```

Le dossier fourni doit être celui de l'artefact attendu, pas une reconstruction
locale pouvant différer du déploiement. Les tests utilisent un serveur HTTP local
pour simuler cache ancien, contenu incorrect, fichier absent, chemin privé exposé
et réponse bloquée. Références : [horaires exceptionnels Schema.org](https://schema.org/specialOpeningHoursSpecification)
et [horaires LocalBusiness Google](https://developers.google.com/search/docs/appearance/structured-data/local-business).

## Liens et ressources du site publié

La validation de `dist/` vérifie les attributs `href` et `src` locaux, y compris
les URL absolues du même domaine, ainsi que les ancres dans la page cible.
Une page ou ressource non publiée, une ancre absente ou un identifiant HTML
dupliqué fait échouer `npm test` et la CI. Le contrôle lit le HTML statique généré,
ignore commentaires et contenu textuel des scripts, et ne contacte aucun service
externe. Il ne remplace pas une vérification des liens externes ou du navigateur.
Les candidats de `srcset` et les références CSS des gabarits (`url()` et
`@import` entre guillemets) sont contrôlés dans les feuilles publiées, blocs
`style` et attributs `style`. Les chemins relatifs partent du fichier qui les
contient. Le lecteur reste limité à ces syntaxes statiques, sans interprétation
des échappements CSS complexes, des descripteurs ou des styles injectés en JavaScript.
Les références des contenus inertes de `template` sont ignorées.

Pour la recette des URL, `checkRoute` dans `scripts/check-route.mjs` accepte
une liste ordonnée `redirects` (URL et statut par saut) et une `destination`
(URL, statut 200, `mime` et `sha256` de l’artefact, ou URL et statut 404).
Une liste vide impose une réponse directe. Le contrôle refuse tout saut
imprévu avant de suivre sa destination. Il est limité à cinq redirections et
huit secondes par parcours. Il complète le vérificateur de publication, dont
le fonctionnement reste inchangé. Voir `tests/check-route.test.mjs`.

## Prototype Cloudflare local (étape 03)

Prototype d'hébergement exclusivement statique sur Cloudflare Workers Static
Assets, **local uniquement**. Il ne publie rien, ne crée aucun compte ni projet
et ne change ni GitHub Pages ni le domaine. La publication reste celle de
`deploy.yml`.

- `cloudflare/` isole Wrangler (version exacte, verrou propre, `ignore-scripts`).
  Le `npm ci` du site et la CI ne l'installent pas ; `npm run check:dependencies`
  contrôle aussi son manifeste, son `.npmrc` et son verrou.
- `cloudflare/wrangler.jsonc` : aucun `main` (aucun script exécuté à chaque
  visite), aucune route, aucun domaine, aucun compte, `workers_dev` et
  `preview_urls` à `false`, `html_handling` et `not_found_handling` à `none`.
  Avec le mode HTML par défaut, les URL en `.html` partent en redirection 307 :
  `none` est indispensable pour conserver les URL actuelles.
- `npm run package:cloudflare` construit `dist/` puis `dist-cloudflare/` par la
  liste `publicFiles`, octet pour octet, et y ajoute les seuls fichiers de
  contrôle versionnés de `cloudflare/controle/` (lus par Cloudflare, jamais servis) :
  `_redirects` réécrit en interne `/` et chaque page HTML sans extension vers
  son fichier (statut 200, aucune redirection, aucune règle générale), comme
  GitHub Pages ; `_headers` reproduit le type `application/octet-stream` de `/CNAME`.
- `npm run recette:locale` (après `npm ci --prefix cloudflare`) sert ce paquet
  sur `127.0.0.1` avec `wrangler dev`, rejoue `checkRoute` sur chaque fichier
  public, la racine, des paramètres, les pages sans extension et des chemins
  attendus en 404 (privés, de contrôle, inexistants, barre finale), puis le
  vérificateur de publication sur le même paquet. Télémétrie et récupération de
  `Request.cf` sont coupées ; un faux proxy local fait échouer la recette si
  Wrangler tente une sortie par le proxy.

Ce résultat local ne prouve pas le comportement du réseau Cloudflare (HTTPS,
variante www, cache) : cela relève d'une prévisualisation autorisée.

## Prévisualisation Cloudflare (étape 04)

Une prévisualisation sur une URL `workers.dev` est une publication externe :
elle n'a lieu que sur mandat explicite du titulaire, avec un compte Cloudflare
en offre Free sans moyen de paiement. Le domaine, le DNS et GitHub Pages ne
changent pas.

- `cloudflare/wrangler.previsualisation.jsonc` ne diffère de `wrangler.jsonc`
  que par son nom, `workers_dev: true` et son paquet. Toujours aucun `main`,
  route ni domaine.
- `npm run package:previsualisation` construit `dist-cloudflare-previsualisation/`
  avec les fichiers de `cloudflare/controle-previsualisation/` : mêmes
  réécritures, plus `X-Robots-Tag: noindex` sur toutes les réponses. La garde
  du paquet exige ce noindex en prévisualisation et le refuse en production.
  Un noindex ne protège aucune information : seul du contenu déjà public y figure.
- `npm run recette:previsualisation-locale` rejoue la matrice en local avec le
  noindex. Après publication, `node scripts/cloudflare-recette.mjs --previsualisation --url https://<nom>.<compte>.workers.dev/`
  rejoue la matrice et le vérificateur sur le même paquet ; l'URL du magasin est refusée.

## Publication de la prévisualisation par GitHub Actions (étape 05)

`.github/workflows/cloudflare-previsualisation.yml` publie la prévisualisation
`workers.dev`, uniquement à la main (`workflow_dispatch`) et depuis `main`.
Aucune PR et aucun push ne la déclenchent : GitHub Pages reste la seule
publication automatique de la vitrine.

- `build` : `npm test`, paquet de prévisualisation, puis manifeste
  (`scripts/cloudflare-manifest.mjs create`). Le manifeste relie le commit,
  l'exécution, la cible, l'empreinte de la configuration Wrangler et celles des
  31 fichiers publics et des fichiers de contrôle. Le paquet et le manifeste
  sont conservés comme artefact de l'exécution.
- `deploy` : environnement `cloudflare-previsualisation`, soumis à approbation.
  Le job vérifie l'artefact contre le manifeste et le commit de l'exécution, déploie
  avec le Wrangler verrouillé de `cloudflare/`, puis rattache la version Cloudflare
  au manifeste (`record`, lu dans la sortie `WRANGLER_OUTPUT_FILE_PATH`). C'est le
  seul job qui reçoit le secret `CLOUDFLARE_API_TOKEN_PREVISUALISATION`, un jeton
  limité à l'édition des Workers du compte, et la variable `CLOUDFLARE_ACCOUNT_ID`.
- `verify` : nouvelle vérification de l'artefact, puis recette distante
  (`cloudflare-recette.mjs --previsualisation --url …`). Un échec reste rouge.

Retour à une version saine : `wrangler rollback <version>` avec la configuration
de prévisualisation, ou relance du workflow sur un commit sain de `main`.

## Contrôle de types du JavaScript actif

`npm run typecheck` contrôle les fichiers JavaScript actifs sans les convertir
ni générer de fichiers supplémentaires. Il est exécuté par `npm test`, donc aussi
par les workflows qualité et publication.

- `tsconfig.browser.json` : `assets/site.js`, avec les API DOM et sans les
  variables globales Node.
- `tsconfig.server.json` : scripts Node du dépôt (politique HTTP, socle, liste publique, données du catalogue, génération, build, validation, paquet, manifeste et recette Cloudflare et
  configuration Vite, avec les types Node 24 et sans le DOM.

Les deux activent `strict`, `checkJs` et `noUncheckedIndexedAccess`, sans émission.
Les paramètres sont documentés en JSDoc ; les données JSON externes restent
`unknown` jusqu'aux contrôles de structure. Les anciens scripts non publiés et
les prototypes archivés ne font pas partie de ce contrôle.

## Prototypes archivés

Les anciens prototypes MCP et OBD sont conservés dans `docs/archives/`, sous forme
documentaire. Le serveur Express local et le Worker Cloudflare de démonstration
ont été retirés le 16 novembre 2026 : le site publié n'en dépendait pas.

Voir [le bilan de mise à niveau et la comparaison des projets](docs/MISE-A-NIVEAU-DEPENDANCES-20260912.md).

## Contrôles consolidés du 29 septembre 2026

Le [plan opérationnel SEO local](marketing/google-business/plan-optimisation.md#pilotage-courant--29-septembre-2026) pointe vers le rapport existant ; aucun nouveau tableau de bord ni service n'est ajouté.

Le validateur de `dist/` compare l'ensemble exact des URL du sitemap aux canonical de `seoPages` (accueil à la racine). Il rejette doublons, omissions et URL étrangères ou exclues. Format volontairement limité : XML 1.0 UTF-8 optionnel, `urlset` plat dans le namespace sitemap par défaut, un `loc` textuel par `url`, puis métadonnées simples `lastmod`, `changefreq`, `priority` facultatives. Ordre des URL, indentation et espaces autour des valeurs sont indifférents. Les attributs XML acceptent les guillemets simples ou doubles, avec une paire cohérente pour chaque attribut. DTD, CDATA, entités, namespaces préfixés, extensions et commentaires XML ne sont pas pris en charge : leur présence échoue explicitement. Ce contrôle ne certifie pas tout XML ni la validité calendaire des métadonnées. Aucun `lastmod` n'est actualisé au build.

Pour nos gabarits, un seul H1 principal est attendu. Le lecteur statique existant ignore commentaires, contenu de script/style/textarea/title et contenu des `template`, même imbriqués, pour ce comptage. Il ne s'agit ni d'un parseur HTML général, ni d'une preuve de visibilité CSS, ni d'une condition universelle d'indexation. L'identité et le numéro des entrées `AutoPartsStore` présentes dans `@graph` sont comparés aux valeurs du magasin ; seuls les formats national et international connus sont équivalents. La présence de toute la structure sémantique et le rendu restent des contrôles distincts.
