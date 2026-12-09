-- Add Ticket.manualFolder: a free-text "carpeta de seguimiento" an agent can
-- set on a ticket by hand (e.g. "escalados", "pendientes"), independent of
-- the real `status` workflow. Nullable, no default: existing rows start
-- with no folder assigned. Allowed values are validated at the app layer
-- (see src/lib/ticket-folders.ts), not with a DB enum, so new folders can be
-- added later without another migration.
ALTER TABLE "Ticket" ADD COLUMN "manualFolder" TEXT;

CREATE INDEX "Ticket_manualFolder_receivedAt_idx"
  ON "Ticket"("manualFolder", "receivedAt");
