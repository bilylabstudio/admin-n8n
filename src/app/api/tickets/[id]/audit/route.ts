import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

const AUDIT_EVENTS_LIMIT = 12;

// Endpoint on-demand: antes el listado de /api/tickets traia 12 auditEvents
// (+ join a User) por cada uno de los 100-150 tickets en cada sondeo de 7s.
// Se saca de ahi y se deja aqui, para pedirlo solo cuando haga falta para un
// ticket concreto (p.ej. si en el futuro se reactiva el panel de auditoria).
export async function GET(_request: Request, { params }: { params: { id: string } }) {
const user = await currentUser();
if (!user) {
return NextResponse.json({ ok: false, error: 'No autorizado' }, { status: 401 });
}

const ticket = await db.ticket.findUnique({ where: { id: params.id }, select: { id: true } });
if (!ticket) {
return NextResponse.json({ ok: false, error: 'ticket_not_found' }, { status: 404 });
}

const events = await db.auditEvent.findMany({
where: { ticketId: ticket.id },
orderBy: { createdAt: 'desc' },
take: AUDIT_EVENTS_LIMIT,
include: { user: { select: { email: true } } }
});

return NextResponse.json({
ok: true,
auditEvents: events.map((event) => ({
id: event.id,
eventType: event.eventType,
beforeStatus: event.beforeStatus,
afterStatus: event.afterStatus,
createdAt: event.createdAt.toISOString(),
userEmail: event.user?.email || null
}))
});
}
