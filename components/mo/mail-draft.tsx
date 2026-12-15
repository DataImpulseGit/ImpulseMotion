"use client";

/** A mail Mo wrote, on its card: what it says, and the button that opens it in the Gmail of the person connected (lib/mo/mail.ts). Only they send it. */

import { useState } from "react";
import { useSession } from "next-auth/react";
import { Check, Copy, Mail } from "lucide-react";
import { composeUrl, isEmptyMail, mailText, mailboxUrl, type MoMailDraft } from "@/lib/mo/mail";

export function MailDraftBody({ mail }: { mail: MoMailDraft }) {
  const email = useSession().data?.user?.email ?? null;
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const empty = isEmptyMail(mail);
  const { url, pasteBody } = empty ? { url: mailboxUrl(email), pasteBody: false } : composeUrl(mail, email);
  const copy = (text: string) => { void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied("ok"), () => setCopied("failed")); };
  const rows: Array<[string, string]> = empty ? [] : [["À", mail.to.join(", ") || "à compléter dans Gmail"], ...(mail.cc.length ? [["Cc", mail.cc.join(", ")] as [string, string]] : []), ["Objet", mail.subject || "sans objet"]];
  return (
    <div className="flex flex-col gap-2.5 text-[12px]" onPointerDown={(e) => e.stopPropagation()}>
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
          {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-ui-muted">{k}</dt><dd className="min-w-0 break-words text-ui-fg">{v}</dd></div>)}
        </dl>
      )}
      {mail.body && <div className="mo-scroll max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-ui-line bg-ui-raised px-2.5 py-1.5 text-ui-fg">{mail.body}</div>}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <a href={url} target="_blank" rel="noopener noreferrer" onClick={() => { if (pasteBody) copy(mail.body); }} className="inline-flex items-center gap-1.5 rounded-full bg-ui-accent px-3.5 py-1.5 text-[12px] font-medium text-ui-on-accent hover:brightness-110">
          <Mail className="h-3.5 w-3.5" /> {empty ? "Ouvrir ma boîte Gmail" : "Ouvrir dans mon Gmail"}
        </a>
        {!empty && (
          <button type="button" onClick={() => copy(mailText(mail))} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line px-3 py-1.5 text-[12px] text-ui-fg2 hover:bg-ui-raised">
            {copied === "ok" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied === "ok" ? "Copié" : "Copier"}
          </button>
        )}
      </div>
      <div className="text-[11px] text-ui-muted">
        {copied === "failed" && <span className="text-rose-300">La copie a échoué : sélectionne le texte à la main. </span>}
        {pasteBody && "Texte trop long pour s'ouvrir tout seul : le bouton le copie, colle-le dans Gmail. "}
        {email ? `Boîte : ${email}. ` : ""}{empty ? "" : "Rien ne part avant ton clic sur Envoyer dans Gmail."}
      </div>
    </div>
  );
}
