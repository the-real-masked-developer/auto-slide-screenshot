# 📸 Auto Slide Screenshot

Capture **automatiquement chaque diapo** de tes cours en visio (Teams, Zoom, Meet, BBB…) et exporte-les en **PDF** ou en **ZIP** (un dossier avec toutes les images).

**➡️ Ouvrir l'app : <https://the-real-masked-developer.github.io/auto-slide-screenshot/>**

Rien à installer, aucun compte : tout tourne dans ton navigateur et **aucune image n'est envoyée sur Internet**.

> Le lien ci-dessus marche une fois GitHub Pages activé : dans le dépôt, **Settings → Pages → Build and deployment → Source : « Deploy from a branch »**, branche `main`, dossier `/ (root)`, puis **Save**. Le site est en ligne une minute plus tard. Sans ça, voir [Utilisation hors ligne](#utilisation-hors-ligne).

---

## Utilisation

1. Ouvre l'app dans **Chrome**, **Edge** ou **Firefox** sur ordinateur.
2. Clique sur **« Partager un écran »** et choisis ton **écran de gauche** (onglet « Écran entier »). Tu peux aussi choisir directement la fenêtre de la visio.
3. Sur l'aperçu, **trace un rectangle autour de la zone des diapos**. Tu peux ensuite le déplacer ou tirer sur un coin. La zone est mémorisée pour les cours suivants.
4. Clique sur **« ▶ Démarrer »**. Chaque nouvelle diapo s'ajoute toute seule dans la galerie.
5. À la fin du cours, donne un nom au cours puis clique sur **« Exporter en PDF »** ou **« Exporter en ZIP »**.

> Laisse l'onglet de l'app ouvert pendant le cours : tu peux mettre la fenêtre sur ton autre écran, la réduire ou afficher un autre onglet. Les captures sont sauvegardées au fur et à mesure dans le navigateur : un rechargement ou une fermeture accidentelle ne les fait pas perdre.

## Ce que fait l'app

| Situation | Comportement |
|---|---|
| Nouvelle diapo | Capturée dès que l'image est stable (pas pendant la transition) |
| La souris bouge sur la diapo | Ignorée |
| Éléments qui apparaissent un par un (animations) | Une seule capture, mise à jour jusqu'à la diapo complète |
| Le prof revient sur une diapo déjà vue | Ignorée (pas de doublon) |
| Écran noir ou vide | Ignoré |
| La visio affiche d'abord une image floue puis nette | La version nette remplace la floue |
| Tu veux forcer une capture | Bouton **« Capturer maintenant »** ou touche <kbd>C</kbd> |

Autres possibilités : supprimer une capture (avec « Annuler »), visionneuse plein écran (flèches ← →), téléchargement d'une seule image, pause/reprise (<kbd>P</kbd>), petit son à chaque capture.

### Exports

- **PDF** : une page par diapo, dans l'ordre.
- **ZIP** : un dossier `NomDuCours_AAAA-MM-JJ_HHhMM/` avec `diapo_001.png`, `diapo_002.png`… (PNG pour la meilleure qualité ou JPEG pour un fichier plus léger).

## Conseils

- **Ne mets dans la zone que la diapo.** Si elle contient une vignette webcam, le chat ou une barre d'outils qui bouge, l'image n'est jamais stable : soit rien n'est capturé, soit des captures partent pour rien.
- Pendant le partage, Chrome affiche une barre « Vous partagez votre écran ». Si elle se trouve sur la zone des diapos, clique sur **« Masquer »**.
- La ligne sous le statut affiche en direct le **mouvement** et l'**écart avec la diapo affichée**. Une capture part quand l'écart dépasse le **seuil** (réglable dans ⚙️ Réglages) :
  - des diapos sont ratées (petits changements) : **baisse** le seuil ;
  - des captures partent pour rien : **monte** le seuil.
- Une vidéo dans une diapo bouge en permanence : l'app attend la fin de la vidéo pour capturer. Utilise <kbd>C</kbd> si tu veux une image pendant la vidéo.
- **macOS** : la première fois, autorise ton navigateur dans *Réglages Système → Confidentialité et sécurité → Enregistrement de l'écran*, puis relance-le.
- Pense à exporter avant de cliquer sur **« Tout effacer »**.

## Réglages

| Réglage | Par défaut | Rôle |
|---|---|---|
| Vérifier l'écran toutes les | 1 s | Fréquence d'analyse |
| Image stable pendant | 1,5 s | Temps sans mouvement avant de capturer |
| Seuil de changement | 0,8 % | Part de l'image qui doit changer pour parler de nouvelle diapo |
| Ignorer les diapos déjà capturées | oui | Pas de doublon quand le prof revient en arrière |
| Fusionner les animations | oui | Garde seulement l'état final d'une diapo qui se construit petit à petit |
| Ignorer les écrans vides | oui | Pas de capture d'un écran noir ou blanc |
| Petit son à chaque capture | non | |

## Utilisation hors ligne

Télécharge le dépôt (**Code → Download ZIP**), dézippe-le et double-clique sur `index.html`. L'app marche sans connexion.

## Comment ça marche

L'app utilise l'API de partage d'écran du navigateur (`getDisplayMedia`). Toutes les 1 s environ, elle réduit la zone choisie à 256 px de large en niveaux de gris et la compare :

- à l'image précédente, pour savoir si l'écran **bouge encore** ;
- à la diapo actuellement affichée, pour savoir s'il s'agit d'une **nouvelle diapo** (part des pixels qui ont changé, comparée au seuil).

Quand une nouvelle image reste stable assez longtemps, elle est enregistrée en **pleine résolution** (PNG) dans IndexedDB. Si le nouveau contenu ne fait qu'*ajouter* des éléments à la diapo précédente sans rien effacer, c'est une animation et la capture précédente est remplacée. Le ZIP et le PDF sont générés directement dans le navigateur, sans bibliothèque externe.

## Développement

Aucune étape de build : c'est du HTML, du CSS et du JavaScript.

```
index.html        page de l'app
css/style.css     styles (thème clair/sombre automatique)
js/detector.js    détection des changements (fonctions pures)
js/zip.js         création de ZIP
js/pdf.js         création de PDF
js/storage.js     sauvegarde IndexedDB
js/app.js         interface et boucle de capture
tests/            tests unitaires (Node) et de bout en bout (Playwright)
```

```bash
npm install
npx playwright install chromium
npm test            # tests unitaires
npm run test:e2e    # faux cours simulé dans Chromium (nécessite python3 avec pypdf et Pillow, et pdftoppm)
```

Le test de bout en bout remplace le partage d'écran par une fausse visio : diapos avec animations, retours en arrière, écran noir, vignettes vidéo qui bougent, curseur de souris. Il vérifie ensuite le contenu des fichiers ZIP et PDF exportés.

---

*Usage personnel : respecte les règles de ton établissement concernant les supports de cours.*
