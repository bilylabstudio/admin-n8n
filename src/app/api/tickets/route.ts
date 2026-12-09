import type { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { inboxGroups, isInboxGroup, statusesForGroup } from '@/lib/status';
import { getTicketTags } from '@/lib/ticket-tags';
import { routeSourceLabel, templateLabelFor } from '@/lib/template-labels';
import { isManualFolderId, manualFolderDefinitions } from '@/lib/ticket-folders';

export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 150;
const MAX_LIMIT = 200;

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'No autorizado' }, { status: 401 });
  }

  const url = new URL(request.url);
  const requestedGroup = url.searchParams.get('status') || 'pending_review';
  const group = isInboxGroup(requestedGroup) ? requestedGroup : 'pending_review';
  // Carpeta de seguimiento manual (ver src/lib/ticket-folders.ts): cuando se
  // pide una carpeta valida, sustituye por completo el filtro por `status` -
  // se listan los tickets con esa carpeta sea cual sea su estado real.
  const requestedFolder = url.searchParams.get('folder');
  const folder = requestedFolder && isManualFolderId(requestedFolder) ? requestedFolder : null;
  const q = String(url.searchParams.get('q') || '').trim();
  const limit = clampLimit(Number(url.searchParams.get('limit') || DEFAULT_LIMIT));
  const statuses = statusesForGroup(group);
  const searchWhere: Prisma.TicketWhereInput = q
    ? {
        OR: [
          { customerEmail: { contains: q, mode: 'insensitive' } },
          { customerName: { contains: q, mode: 'insensitive' } },
          { subject: { contains: q, mode: 'insensitive' } }
        ]
      }
    : {};

  const where: Prisma.TicketWhereInput = folder
    ? { manualFolder: folder, ...searchWhere }
    : { status: { in: statuses }, ...searchWhere };

  const [tickets, counts, folderCounts] = await Promise.all([
    db.ticket.findMany({
      where,
      orderBy: { receivedAt: 'asc' },
      take: limit,
      include: {
        auditEvents: {
          orderBy: { createdAt: 'desc' },
          take: 12,
          include: {
            user: {
              select: { email: true }
            }
          }
        }
      }
    }),
    Promise.all(
      inboxGroups.map(async (item) => {
        const count = await db.ticket.count({
          where: {
            status: { in: item.statuses },
            ...searchWhere
          }
        });
        return [item.id, count] as const;
      })
    ),
    Promise.all(
      manualFolderDefinitions.map(async (item) => {
        const count = await db.ticket.count({
          where: {
            manualFolder: item.id,
            ...searchWhere
          }
        });
        return [item.id, count] as const;
      })
    )
  ]);
const emails = Array.from(
    new Set(tickets.map((t) => t.customerEmail).filter(Boolean))
  );

  const orders = emails.length > 0
    ? await db.platformOrder.findMany({
        where: { customerEmail: { in: emails } },
        select: {
          customerEmail: true,
          orderNumber: true,
          externalOrderId: true,
          id: true
        }
      })
    : [];

  const ordersByEmail = orders.reduce((acc, order) => {
    if (!order.customerEmail) return acc;
    if (!acc[order.customerEmail]) acc[order.customerEmail] = [];

    const raw = order.orderNumber || order.externalOrderId || '';
    const cleanNumber = String(raw).replace(/\D/g, ''); // Elimina '#' o cualquier letra/símbolo

    if (cleanNumber) {
      acc[order.customerEmail].push({
        id: order.id,
        orderNumber: cleanNumber
      });
    }

    return acc;
  }, {} as Record<string, Array<{ id: string; orderNumber: string }>>);
  return NextResponse.json({
    ok: true,
    tickets: tickets.map((ticket) => ({
      id: ticket.id,
      externalMessageId: ticket.externalMessageId,
      customerEmail: ticket.customerEmail,
      customerName: ticket.customerName,
      subject: ticket.subject,
      receivedAt: ticket.receivedAt.toISOString(),
      source: ticket.source,
      originalText: ticket.originalText,
      aiReply: ticket.aiReply,
      finalReply: ticket.finalReply,
      routedTemplateId: ticket.routedTemplateId,
      routeSource: ticket.routeSource,
      templateLabel: ticket.routedTemplateId ? templateLabelFor(ticket.routedTemplateId) : null,
      routeSourceLabel: ticket.routeSource ? routeSourceLabel(ticket.routeSource) : null,
      category: ticket.category,
      intent: ticket.intent,
      riskFlags: ticket.riskFlags,
      tags: getTicketTags(ticket),
      escalationRecommended: ticket.escalationRecommended,
      aiConfidence: ticket.aiConfidence,
      confidenceLabel: ticket.confidenceLabel,
      requiresReview: ticket.requiresReview,
      caseReasoning: ticket.caseReasoningJson,
      critic: ticket.criticJson,
      status: ticket.status,
      manualFolder: ticket.manualFolder,
      sendError: ticket.sendError,
      sentAt: ticket.sentAt?.toISOString() || null,
      imapUid: ticket.imapUid,
      imapMailbox: ticket.imapMailbox,
      seenSyncedAt: ticket.seenSyncedAt?.toISOString() || null,
      answeredSyncedAt: ticket.answeredSyncedAt?.toISOString() || null,
      sentFolderSyncedAt: ticket.sentFolderSyncedAt?.toISOString() || null,
      webmailSyncError: ticket.webmailSyncError,
      updatedAt: ticket.updatedAt.toISOString(),
      matchedOrders: ordersByEmail[ticket.customerEmail] || [],
      auditEvents: ticket.auditEvents.map((event) => ({
        id: event.id,
        eventType: event.eventType,
        beforeStatus: event.beforeStatus,
        afterStatus: event.afterStatus,
        createdAt: event.createdAt.toISOString(),
        userEmail: event.user?.email || null
      }))
    })),
    counts: Object.fromEntries(counts),
    folderCounts: Object.fromEntries(folderCounts),
    selectedTicketId: tickets[0]?.id || null,
    serverTime: new Date().toISOString()
  });
}

function clampLimit(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(value), 1), MAX_LIMIT);
}
