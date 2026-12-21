-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "callbackReceivedAt" TIMESTAMP(3),
ADD COLUMN     "checkoutRequestId" TEXT,
ADD COLUMN     "merchantRequestId" TEXT,
ADD COLUMN     "mpesaReceiptNumber" TEXT,
ADD COLUMN     "payerPhone" TEXT,
ADD COLUMN     "rawCallback" JSONB,
ADD COLUMN     "resultCode" INTEGER,
ADD COLUMN     "resultDesc" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Payment_checkoutRequestId_key" ON "Payment"("checkoutRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_mpesaReceiptNumber_key" ON "Payment"("mpesaReceiptNumber");
