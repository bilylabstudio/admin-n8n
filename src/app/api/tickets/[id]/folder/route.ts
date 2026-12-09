import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { isManualFolderId } from '@/lib/ticket-folders';

export const dynamic = 'force-dynamic';

// Mueve un ticket a una carpeta de seguimiento manual (o lo saca de ella),
// sin tocar su `status`. Cualquier ticket es movible, independientemente de
// su estado: la idea es poder encontrar luego algo que sigue "abierto" en la
// practica (p. ej. esperando a Tipsa) aunque ya este tecnicamente enviado.
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const user = await requireUser();
  const ticket = await db.ticket.findUnique({ where: { id: params.id } });

  if (!ticket) {
    return NextResponse.json({ ok: false, error: 'ticket_not_found' }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as { folder?: string | null } | null;
  const requestedFolder = body?.folder ?? null;

  if (requestedFolder !== null && !isManualFolderId(requestedFolder)) {
    return NextResponse.json({ ok: false, error: 'invalid_folder' }, { status: 400 });
  }

  if (requestedFolder === ticket.manualFolder) {
    return NextResponse.json({ ok: true, manualFolder: ticket.manualFolder });
  }

  await db.$transaction([
    db.ticket.update({
      where: { id: ticket.id },
      data: { manualFolder: requestedFolder }
    }),
    db.auditEvent.create({
      data: {
        ticketId: ticket.id,
        userId: user.id,
        eventType: 'ticket_updated',
        beforeStatus: ticket.status,
        afterStatus: ticket.status,
        metadataJson: {
          action: 'manual_folder_changed',
          from: ticket.manualFolder,
          to: requestedFolder
        }
      }
    })
  ]);

  return NextResponse.json({ ok: true, manualFolder: requestedFolder });
}
