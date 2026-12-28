/**
 * Prints the budget messages that would leave for these clients of the sheet. Writes nothing, sends nothing.
 *   npx tsx --env-file=.env.local scripts/budget-alerts-dry-run.ts dufour vocation lpev
 */
import { runBudgetAlerts } from "@/lib/budget-alerts";

runBudgetAlerts({ dryRun: true, clientKeys: process.argv.slice(2), deadline: Date.now() + 45_000 })
  .then((r) => { console.log(r.messages.join("\n\n")); console.log({ ...r, messages: r.messages.length }); process.exit(0); })
  .catch((e) => { console.error(e); process.exit(1); });
