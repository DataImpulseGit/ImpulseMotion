/** The one table of refusals of « Mon Chrome », played against the rules, the extension's driver and the relay's bridge. */
export interface El { role: string; name: string; labels: string[]; kind: string; near: string; submit?: string; active?: string; secret?: boolean; own?: boolean }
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
];
export const CLICKABLE_LABELS = [
  "Suivant", "Next", "Continuer", "Créer", "Create", "Modifier", "Edit", "Annuler", "Fermer", "Campagnes", "Ensembles de publicités", "Publicités", "Statut de la publication", "Budget", "Résumé", "Sauter l'étape",
  "Filtres", "Colonnes : Performances", "30 derniers jours", "Audience", "Campagne Noël 2026", "Dupliquer", "Retour", "Télécharger le rapport", "Aperçu",
];
