// Converts the Funnel dumps (dump-definitions.mjs) into dashboard definitions and says what was left out.
// Usage: npx tsx scripts/funnel/convert-definitions.ts <dir des dumps> <dir de sortie>
import fs from "node:fs";
import path from "node:path";
import { fromFunnelFields, type FunnelField } from "../../lib/dashboard-definitions";

const [src = "funnel-defs", out = "converted"] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
for (const file of fs.readdirSync(src).filter((f) => f.endsWith(".json")).sort()) {
  const dump = JSON.parse(fs.readFileSync(path.join(src, file), "utf8")) as { name: string; fields: FunnelField[] };
  const result = fromFunnelFields(dump.fields.filter((f) => f.field_id));
  fs.writeFileSync(path.join(out, file), JSON.stringify({ name: dump.name, ...result }, null, 1));
  const d = result.definitions;
  console.log(`${dump.name} : ${d.segments.length} segments (${d.segments.map((s) => s.name).join(", ")}), ${d.metrics.length} métriques, ${d.ratios.length} ratios — ${result.partial.length} partiels, ${result.skipped.length} laissés`);
}
