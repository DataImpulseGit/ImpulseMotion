/** /portfolio/[id]/acces — who gets into the client's space (staff, see app/portfolio/layout.tsx). */

import { ClientAccessPanel } from "@/components/portfolio/client-access";
import { ClientTabs } from "@/components/portfolio/client-tabs";

export const metadata = { title: "Accès client" };

export default async function ClientAccessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ClientTabs clientId={id} />
      <ClientAccessPanel clientId={id} />
    </div>
  );
}
