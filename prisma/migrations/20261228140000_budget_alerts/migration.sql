-- Alerte Slack privée quand le budget du mois d'un client est dépassé (additif uniquement)
CREATE TABLE "BudgetAlert" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "sentMonth" TEXT,
    "sentBudget" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BudgetAlert_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BudgetAlert_userId_clientKey_key" ON "BudgetAlert"("userId", "clientKey");
CREATE INDEX "BudgetAlert_clientKey_idx" ON "BudgetAlert"("clientKey");
ALTER TABLE "BudgetAlert" ADD CONSTRAINT "BudgetAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
