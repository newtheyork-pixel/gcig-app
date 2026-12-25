-- One whole document behind an owner-only research screen, loaded by
-- a script and replaced whole. The all-stocks screen is the first.
CREATE TABLE "ResearchSheet" (
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "updatedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchSheet_pkey" PRIMARY KEY ("key")
);
