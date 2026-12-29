-- Go / No go : URL de destination de la créa (additif uniquement)
ALTER TABLE "CreaReviewItem" ADD COLUMN "destinationUrl" TEXT NOT NULL DEFAULT '';
