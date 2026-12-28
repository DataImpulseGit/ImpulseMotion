/** /portfolio/budgets — monthly budgets of the clients and who gets the Slack message (staff, see app/portfolio/layout.tsx). */

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BudgetAlertList } from "@/components/portfolio/budget-alerts";
import { PageHeader } from "@/components/ui/surface";

export const metadata = { title: "Alertes budget" };

export default function BudgetAlertsPage() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <Link href="/portfolio" className="text-sm text-ui-fg2 hover:text-ui-fg inline-flex items-center gap-1"><ArrowLeft className="w-4 h-4" /> Clients</Link>
      <PageHeader title="Alertes budget" subtitle="Pour chaque client, choisissez qui reçoit un message privé Slack quand la dépense du mois dépasse le budget de la feuille de l'agence. Vérifié quatre fois par jour, un seul message par mois." />
      <BudgetAlertList />
    </div>
  );
}
