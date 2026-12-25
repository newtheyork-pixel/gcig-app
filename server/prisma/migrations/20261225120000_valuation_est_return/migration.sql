-- A valuation can say what it expects to return, in percent a year:
-- the cases weighed together, and each case on its own.
ALTER TABLE "ResearchValuation" ADD COLUMN "estReturn" DOUBLE PRECISION;
ALTER TABLE "ResearchValuation" ADD COLUMN "estReturnBear" DOUBLE PRECISION;
ALTER TABLE "ResearchValuation" ADD COLUMN "estReturnBase" DOUBLE PRECISION;
ALTER TABLE "ResearchValuation" ADD COLUMN "estReturnBull" DOUBLE PRECISION;
