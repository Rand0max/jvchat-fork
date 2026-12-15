# **JVChat Premium** - Fork

### _Outil de discussion instantanée pour les forums de Jeuxvideo.com_

## Aperçu

![Preview1JvChat](img/preview1.png)

![Preview2JvChat](img/preview2.png)

## A propos

### Auteur du script : **Blaff**

### Mainteneur : **Rand0max**

### Dernière version : **0.4.0 - 14/12/2026**

## Changelog

### 0.4.0 — 14/12/2026
- Messages précédents : les pages antérieures se chargent en remontant le fil
- Actualisation : section dédiée dans la barre latérale, avec compte à rebours et bouton « Actualiser »
- Pastille « N nouveaux messages » quand le fil a été remonté
- Édition au clavier : flèche haut pour modifier son dernier message, Entrée pour valider, Échap pour annuler
- Bouton « Quitter JVChat » et option « Activation automatique »
- Barre latérale redimensionnable, à la souris ou au doigt
- Signalement : le formulaire de JVC s'ouvre directement dans JVChat
- Mentions et citations : les messages qui vous mentionnent ou vous citent sont mis en évidence, avec une pastille pour y aller et une icône d'onglet orange
- Zone de saisie : elle s'agrandit en douceur sans recouvrir les messages, et se réduit quand elle est vide
- Thème : JVChat suit le thème clair / sombre de JVC
- Pseudos des modérateurs et administrateurs en couleur, stickers animés au survol
- Affichage mobile corrigé : texte des messages et largeur du fil
- Corrections : citations imbriquées, suivi des nouveaux messages, topics verrouillés, vérification Cloudflare (erreur 403)

### 0.3.0 — 12/12/2026
- Support du nouveau header JVC (novembre 2026) : masquage du bandeau et de la barre de liens, détection du compte connecté et des compteurs MP / notifications (le formulaire de réponse est de nouveau affiché)
- Mode éco par défaut pour éviter les erreurs 429 : actualisation toutes les 10 s au plus vite, ralentie à 30 s quand l'onglet est en arrière-plan
- Gestion de l'erreur 429 : pause automatique puis reprise, désactivation du mode turbo
- Nouvelle option expérimentale « Requêtes rapides » (GM_xmlhttpRequest) pour retrouver le rythme d'origine, avec repli automatique en cas d'échec

### 0.2.9 — 09/07/2026
- Correction d'un crash lors de la détection des mosaïques d'images

### 0.2.8 — 25/06/2026
- Support du nouveau payload JVC
- Post, édition et vote au sondage reconstruits depuis le payload (fallback DOM conservé)
- Citation enrichie (gras, italique, listes, spoils, code, youtube, liens, stickers)

### 0.2.7 — 26/05/2026
- Correction de la recherche du formulaire pour le post

### 0.2.6 — 07/05/2026
- Correction affichage des images larges

### 0.2.5 — 05/05/2026
- Correction de la gestion des sondages
- Corrections de l'affichage

### 0.2.4 — 02/05/2026
- Réaffichage de la barre d'outils d'édition lors du focus

### 0.2.3 — 30/04/2026
- Détection automatique des blocs externes Deboucled/Décensured, RisiBank et du sondage natif du forum
- Nouveau toggle inline (chevron en haut à droite du bloc) pour replier/déplier chaque bloc, avec persistance dans la configuration
- Les 3 blocs sont masqués par défaut à l'activation de JVChat
- Le bouton de toggle s'adapte automatiquement au thème clair/sombre du forum

### 0.2.2 — 28/04/2026
- Correction erreur lors de l'activation et correction des citations

### 0.2.1 — 18/04/2026
- Correction des citations

### 0.2.0 — 17/04/2026
- Support complet de la refonte des forums JVC 2026

## TODO (Blaff)

- Smooth transition on append messages (slide-in plutôt que jump)
- Détection captcha
- Blacklist
- La leftbar ne se rétrécie pas si le titre du topic n'a pas d'espaces
