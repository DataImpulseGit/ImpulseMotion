/**
 * « Active les mains », « éteins la caméra », « refais le tuto » : the orders
 * about the hands themselves, typed or spoken, understood here without a model
 * (spec v3 F3). The whole sentence must be the order: « la caméra du client est
 * coupée sur la créa » goes to Mo. Pure, unit-tested.
 */

import { fold } from "@/lib/mo/intents";

export type HandsOrder = "on" | "off" | "tutorial";

const MO = "(?:mo|mot|mots|maux)";
const BEFORE = `(?:(?:ok|bon|allez|alors|hey|et|${MO}|vas y|s il te plait|tu peux|est ce que tu peux|je veux que tu|on va|je veux|je voudrais|j aimerais) )*`;
const AFTER = `(?: (?:${MO}|s il te plait|stp|merci|maintenant|de nouveau|a nouveau))*`;
// « main », « mains », « mets », « maints »… : what the transcription writes for the same sound.
const HANDS = "(?:les?|mes|la|des|aux)? ?(?:mains?|maints?|mins|gestes?)";
const CAMERA = "(?:la|ma) (?:camera|webcam|cam)";
const MODE = "(?:le )?(?:mode|controle|pilotage)(?: (?:avec|par|a))? ";
const whole = (body: string) => new RegExp(`^${BEFORE}(?:${body})${AFTER}$`);
const form = (...stems: string[]) => `(?:${stems.join("|")})`;

const ON = whole([
  `${form("activ(?:e[rsz]?|ez)", "reactiv(?:e[rsz]?|ez)", "allum(?:e[rsz]?|ez)", "rallum(?:e[rsz]?|ez)", "demarre[rsz]?", "lance[rsz]?", "met[st]?", "mettre", "ouvre[sz]?", "ouvrir", "branche[rsz]?")} (?:${CAMERA}|(?:${MODE})?${HANDS})`,
  `(?:pilote[rsz]?|controle[rsz]?|bouge[rsz]?|utilise[rsz]?|prend(?:s|re)?)(?: (?:le tableau|ca|tout))? (?:avec )?(?:les|mes) (?:mains?|maints?)`,
  `mode ${HANDS}`,
].join("|"));
const OFF = whole([
  `${form("desactiv(?:e[rsz]?|ez)", "coupe[rsz]?", "etein[sdt]?", "eteindre", "arrete[rsz]?", "ferme[rsz]?", "stoppe[rsz]?", "stop", "enleve[rsz]?", "quitte[rsz]?")} (?:${CAMERA}|(?:${MODE})?${HANDS})`,
  "(?:on )?(?:repasse|reviens|retourne) (?:a|sur) la souris",
].join("|"));
const TUTORIAL = whole([
  `(?:refai[st]?|refaire|relance[rsz]?|lance[rsz]?|remontre[rsz]?|montre[rsz]?|ouvre[sz]?|revoi[rst]|reprends?)(?: moi)? (?:le|un) (?:tuto|tutos|tutoriel|tutorial)(?: ${form("des", "pour les", "avec les", "sur les", "de la")} (?:mains?|maints?|gestes?|camera))?`,
  `(?:apprends|explique|montre)(?: moi)? (?:a piloter avec les|comment (?:on )?(?:utiliser?|marchent|piloter? avec|se servir des?)(?: les)?|les gestes des) ?(?:mains?|maints?)`,
].join("|"));

export function parseHandsOrder(text: string): HandsOrder | null {
  const t = fold(text);
  if (!t || t.length > 90) return null;
  return TUTORIAL.test(t) ? "tutorial" : OFF.test(t) ? "off" : ON.test(t) ? "on" : null;
}
