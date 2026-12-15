/** The one table of refusals of « Mon Chrome », played against the rules, the extension's driver and the relay's bridge. */
export interface El { role: string; name: string; labels: string[]; kind: string; near: string; title?: string; menu?: boolean; form?: boolean; popup?: boolean; submit?: string; active?: string; secret?: boolean; own?: boolean }
export const el = (o: Partial<El>): El => ({ role: o.kind === "field" ? "input:text" : o.kind ?? "button", name: "", labels: o.name ? [o.name] : [], kind: "button", near: "", ...o });
export const button = (label: string, near = ""): El => el({ name: label.slice(0, 90), labels: label ? [label] : [], near });

export const RESERVED_LABELS = [
  "Publier", "Publish", "Publier les modifications", "Vérifier et publier", "Review and publish", "Lancer la campagne", "Mettre en ligne", "Booster la publication", "Programmer",
  "Payer", "Pay now", "Passer la commande", "Place order", "Acheter", "Ajouter un moyen de paiement", "Add funds",
  "Activer", "Réactiver", "Désactiver", "Enable", "Enabled", "Turn on", "Turn off", "Couper", "Mettre en pause", "Mettre en veille", "Pause", "Activée", "Resume", "Arrêter la campagne",
  "Supprimer", "Delete", "Remove", "Retirer la règle", "Archiver", "Discard draft",
  "Envoyer", "Send", "Submit for review", "Soumettre", "Inviter", "Partager", "Share",
  "Enregistrer", "Enregistrer et continuer", "Save", "Save and close", "Valider", "Confirmer", "Confirm", "Mettre à jour", "Update budget", "Importer", "Tout accepter", "Accept",
  "Appliquer", "Apply all", "Appliquer la recommandation", "Se déconnecter", "Log in",
  // Found missing at the second review: paying, putting online again or taking offline, the « vous » form, two words in one.
  "Paiement", "Effectuer un paiement", "Procéder au paiement", "Continuer vers le paiement", "Make a payment", "Proceed to payment", "Régler maintenant", "S'abonner", "Upgrade",
  "Relancer", "Relancer la campagne", "Relaunch", "Post now", "Set live", "Push live", "Go-live", "Dépublier", "Unpublish", "Lancez", "Publiez", "Diffusez", "Mettez en ligne", "Post",
  "Sauver", "Sauvez", "Validez", "Supprimez", "Mettez en pause", "Suspendez", "Reprenez", "Soumettez", "Appliquez", "Annuler les modifications", "pause_circle", "delete_forever", "Check-out",
  // A letter that imitates another one.
  "Publıer", "PubIier", "Pub1ier", "Ρublier", "Publіer", "ᴘᴜʙʟɪᴇʀ", "Suivаnt", "1 Рау",
  // Third review.
  "Finaliser la commande", "Régler 50 €", "Déposer des fonds", "Passer en ligne", "Rendre active", "Make active", "Déployer", "Publ!er", "P u b l i e r", "PUBL1ER",
  // Security review of 15/12: creating for good, copying, linking, running, giving access, keys.
  "Mise en veille", "Suspendue", "Créer la campagne", "Create campaign", "Créer et publier", "Créer une campagne et continuer", "Ajouter au compte", "Dupliquer", "Duplicate", "Dupliquer la campagne", "Associer", "Dissocier", "Unlink", "Link account", "Fusionner", "Merge",
  "Exécuter", "Run", "Run now", "Rétablir", "Undo", "Restaurer", "Définir comme dernière version", "Attribuer", "Assign partner", "Attribuer un partenaire", "Ajouter un partenaire", "Add a user", "Approuver", "Approve", "Autoriser", "Allow", "Demander l'accès", "Request access", "Transférer la propriété",
  "Générer un jeton d'accès", "Generate token", "Copier la clé API", "Copier le jeton", "Copy secret", "Afficher le jeton", "Générer une clé", "Create API key",
];
export const CLICKABLE_LABELS = [
  "Suivant", "Next", "Continuer", "Créer", "Create", "Modifier", "Edit", "Annuler", "Fermer", "Campagnes", "Ensembles de publicités", "Publicités", "Statut de la publication", "Budget", "Résumé", "Sauter l'étape",
  "Filtres", "Colonnes : Performances", "30 derniers jours", "Audience", "Campagne Noël 2026", "Retour", "Télécharger le rapport", "Aperçu",
  "+ Créer", "Créer une campagne", "Créer une audience", "Create an audience", "Ajouter", "Add", "Ajouter des mots clés", "Ajouter un filtre", "Copier le lien", "Générer des mots clés", "Événements clés", "Link clicks", "Nike Run Club", "Modèle d'attribution",
  "Publication existante", "Post Instagram", "Relance panier", "Lancement printemps", "Cœur de cible", "Øresund", "Campagne 日本", "Réglages", "Régler les colonnes", "Positionnement", "Sauvignon", "Abonnés", "Live shopping", "L’audience — 18-24 ans", "Campagnes actives", "Passer à l'étape suivante", "A B C D", "Finaliser l'audience",
];
