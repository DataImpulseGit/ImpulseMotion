# Mon Chrome

Une extension (`extension/`, sans bibliothèque) partage avec Mo **un** onglet du vrai Chrome de la personne.

- Image : extension → page Mo, sur le poste. Elle ne passe pas par le relais, sauf une capture demandée par Mo (la carte l'écrit).
- Actions : relais ↔ extension, WebSocket `/browser/bridge` (`server/bridge.mjs`), jeton de 60 s à usage unique.
- Règles (`extension/rules.mjs`) : un seul fichier, appliqué dans l'extension **et** dans le relais. Toute modification se fait là.
- Interrupteur : `MO_BROWSER=1` sur Vercel et sur le relais, comme avant.
- Écoute de la personne : chaque page et chaque cadre s'annonce dès son ouverture. Tant que l'extension n'a pas répondu, un clic ou une touche est gardé sur place ; il est ensuite signalé (page de la liste) ou oublié (hors liste). Mo n'agit que si la page affichée a confirmé qu'elle écoute. Ensuite, un mot part toutes les 2 s vers TOUS les cadres (hors liste, imbriqués, au-delà du 14e, présents avant le partage) : sans lui, un cadre se tait au bout de 7 s. La limite de 14 cadres ne vaut que pour la lecture et les actions ; d'un cadre hors liste ne sort que « il y a eu un clic ».
- Phrases pendant un partage : la page envoie `tab: true` avec le message, une phrase ordinaire va alors à l'onglet (`aboutSharedTab`, `lib/mo/belt-choice.ts`). Chiffres, créas, HQ et Drive gardent leurs outils. Une réponse (« Ventes », « plutôt conversions », « Confirme la publication ») reste avec le tour précédent (`isReply`), dont la ceinture est gardée avec le message ; et une conversation qui a manqué des échanges du tableau les reçoit avec le message suivant (`missedTurns`).

Après une modification de `extension/` : `node scripts/build-mon-chrome.mjs` (refait `public/mo/mon-chrome.zip`, un test compare les deux). Nouvelle version à faire installer : changer `version` dans le manifeste et `EXTENSION_VERSION` dans `lib/mo/my-chrome.ts`.
Essai complet dans un Chromium, sans rien ouvrir de plus dans l'extension : `node scripts/mon-chrome-e2e.mjs <dossier>`.

Si l'adresse du relais change : `extension/config.mjs`, `connect-src` du manifeste, puis nouvelle version.

## Permissions, une par une

| Clé du manifeste | Pourquoi |
|---|---|
| `debugger` | Voir l'onglet en direct, lire les éléments de la page, cliquer et taper à la demande de la personne. Chrome affiche un bandeau gris tant que c'est actif : on ne peut pas le masquer. |
| `activeTab` | Lire l'adresse de l'onglet sur lequel la personne vient de cliquer l'icône, pour lui dire ce qu'elle partage. |
| `externally_connectable` : `https://impulsemotion.ai/*` | Seule la page Mo peut parler à l'extension (`www` redirige, il n'est pas servi). |

Absentes volontairement : `cookies`, `tabs`, `scripting`, `storage`, `host_permissions`, `<all_urls>`.

## Publier en privé sur le Chrome Web Store

Aujourd'hui l'extension s'installe à la main (mode développeur), sans mise à jour automatique. Pour « Ajouter à Chrome » et les mises à jour automatiques, il faut :

1. **Un compte développeur Chrome Web Store de l'agence** (droits d'inscription à payer une fois, validation en deux étapes), de préférence sur une adresse du domaine Google Workspace de l'agence.
2. **Visibilité privée, réservée au domaine** Google Workspace : seules les adresses de l'agence voient l'extension. Sinon « non répertoriée » (lien) ou testeurs nommés.
3. **Domaine `impulsemotion.ai` validé** dans la Search Console du même compte.
4. **Fiche** : description en une finalité, icône 128 px (faite), au moins une capture d'écran, petite image promotionnelle.
5. **Justification de `debugger`**, la permission la plus surveillée : reprendre le tableau ci-dessus, dire qu'un seul onglet est visé, après un clic, sur une liste fermée de sites. Un examen plus long, voire un refus, est possible.
6. **Politique de confidentialité** en ligne : le texte visible de l'onglet partagé et les captures demandées partent vers le serveur de Mo et son IA ; pas de cookies, pas de mots de passe, pas d'historique, rien de vendu.
7. **Identifiant** : le Store en donne un nouveau. Retirer `key` du premier envoi, puis reporter la clé publique et l'identifiant donnés par le Store dans `manifest.json`, `lib/mo/my-chrome.ts` (`EXTENSION_ID`) et `server/bridge.mjs` (ou `BROWSER_EXTENSION_IDS` sur le relais le temps de la transition).

Les règles du Store changent : les relire au moment de l'envoi.
