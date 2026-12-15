/** Figures as Mo prints them on its cards: French, with their unit. */
export const money = (v: number, cur: string | null) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: v >= 100 ? 0 : 2, minimumFractionDigits: 0 }).format(v)} ${cur === "EUR" || !cur ? "€" : cur}`;
export const pct = (v: number) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: v >= 10 ? 1 : 2 }).format(v)} %`;
export const int = (v: number) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(v);
export const times = (v: number) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(v)}×`;
