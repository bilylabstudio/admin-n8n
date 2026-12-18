import type { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { inboxGroups, isInboxGroup, statusesForGroup } from '@/lib/status';
import { getTicketTags } from '@/lib/ticket-tags';
import { routeSourceLabel, templateLabelFor } from '@/lib/template-labels';
import { isManualFolderId, manualFolderDefinitions } from '@/lib/ticket-folders';
import {
  ORDER_SEARCH_DIRECTION,
  clampPageSize,
  parseOrderRange,
  sortDirectionForGroup,
  type SortDirection
} from '@/lib/ticket-pagination';

export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 150;
const ORDER_SEARCH_CUSTOMER_LIMIT = 500;

type MatchedOrderRow = { customerEmail: string; orderNumber: string | null; externalOrderId: string };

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
  const limit = clampPageSize(url.searchParams.get('limit'));
  const cursor = url.searchParams.get('cursor') || null;
  const anchorDateRaw = url.searchParams.get('anchorDate');
  const anchorDate = anchorDateRaw ? new Date(anchorDateRaw) : null;
  const orderRange = parseOrderRange(
    url.searchParams.get('orderFrom'),
    url.searchParams.get('orderTo')
  );

  const searchWhere: Prisma.TicketWhereInput = q
    ? {
        OR: [
          { customerEmail: { contains: q, mode: 'insensitive' } },
          { customerName: { contains: q, mode: 'insensitive' } },
          { subject: { contains: q, mode: 'insensitive' } }
        ]
      }
    : {};

  // --- Modo busqueda por numero de pedido -----------------------------
  // Un rango de pedido ya NO filtra solo los tickets de la pagina actual
  // (como antes, en el cliente): resuelve a que cliente(s) pertenece ese
  // pedido y trae TODOS sus tickets, en cualquier bandeja/estado, para
  // responder "que tickets estan relacionados con este pedido".
  if (orderRange) {
    return handleOrderSearch({ orderRange, limit, cursor });
  }

  const direction: SortDirection = sortDirectionForGroup(group, Boolean(folder));
  const statuses = statusesForGroup(group);

  const where: Prisma.TicketWhereInput = folder
    ? { manualFolder: folder, ...searchWhere }
    : { status: { in: statuses }, ...searchWhere };

  if (anchorDate && !Number.isNaN(anchorDate.getTime())) {
    where.receivedAt = direction === 'asc' ? { gte: anchorDate } : { lte: anchorDate };
  }

  const [tickets, counts, folderCounts] = await Promise.all([
    db.ticket.findMany({
      where,
      orderBy: [{ receivedAt: direction }, { id: direction }],
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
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

  const ordersByEmail = await loadMatchedOrdersByEmail(
    tickets.map((t) => t.customerEmail)
  );

  return NextResponse.json({
    ok: true,
    tickets: tickets.map((ticket) => serializeTicket(ticket, ordersByEmail)),
    counts: Object.fromEntries(counts),
    folderCounts: Object.fromEntries(folderCounts),
    selectedTicketId: tickets[0]?.id || null,
    serverTime: new Date().toISOString(),
    pagination: {
      direction,
      nextCursor: tickets.length === limit ? tickets[tickets.length - 1].id : null
    }
  });
}

async function handleOrderSearch({
  orderRange,
  limit,
  cursor
}: {
  orderRange: { from: number; to: number };
  limit: number;
  cursor: string | null;
}) {
  const matches = await db.$queryRaw<MatchedOrderRow[]>`
    SELECT DISTINCT "customerEmail", "orderNumber", "externalOrderId"
    FROM "PlatformOrder"
    WHERE "customerEmail" IS NOT NULL
      AND regexp_replace(COALESCE("orderNumber", "externalOrderId"), '\D', '', 'g') ~ '^[0-9]+$'
      AND CAST(regexp_replace(COALESCE("orderNumber", "externalOrderId"), '\D', '', 'g') AS BIGINT)
          BETWEEN ${orderRange.from} AND ${orderRange.to}
    LIMIT ${ORDER_SEARCH_CUSTOMER_LIMIT}
  `;

  const emails = Array.from(new Set(matches.map((m) => m.customerEmail).filter(Boolean)));

  if (!emails.length) {
    return NextResponse.json({
      ok: true,
      tickets: [],
      counts: {},
      folderCounts: {},
      selectedTicketId: null,
      serverTime: new Date().toISOString(),
      pagination: { direction: ORDER_SEARCH_DIRECTION, nextCursor: null },
      orderSearch: { from: orderRange.from, to: orderRange.to, customerCount: 0, matchedOrders: [] }
    });
  }

  const tickets = await db.ticket.findMany({
    where: { customerEmail: { in: emails } },
    orderBy: [{ receivedAt: ORDER_SEARCH_DIRECTION }, { id: ORDER_SEARCH_DIRECTION }],
    take: limit,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: {
      auditEvents: {
        orderBy: { createdAt: 'desc' },
        take: 12,
        include: { user: { select: { email: true } } }
      }
    }
  });

  const ordersByEmail = await loadMatchedOrdersByEmail(emails);

  return NextResponse.json({
    ok: true,
    tickets: tickets.map((ticket) => serializeTicket(ticket, ordersByEmail)),
    counts: {},
    folderCounts: {},
    selectedTicketId: tickets[0]?.id || null,
    serverTime: new Date().toISOString(),
    pagination: {
      direction: ORDER_SEARCH_DIRECTION,
      nextCursor: tickets.length === limit ? tickets[tickets.length - 1].id : null
    },
    orderSearch: {
      from: orderRange.from,
      to: orderRange.to,
      customerCount: emails.length,
      matchedOrders: matches.map((m) => ({
        customerEmail: m.customerEmail,
        orderNumber: (m.orderNumber || m.externalOrderId || '').replace(/\D/g, '')
      }))
    }
  });
}

async function loadMatchedOrdersByEmail(customerEmails: Array<string | null>) {
  const emails = Array.from(new Set(customerEmails.filter(Boolean))) as string[];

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

  return orders.reduce((acc, order) => {
    if (!order.customerEmail) return acc;
    if (!acc[order.customerEmail]) acc[order.customerEmail] = [];

    const raw = order.orderNumber || order.externalOrderId || '';
    const cleanNumber = String(raw).replace(/\D/g, ''); // Elimina '#' o cualquier letra/simbolo

    if (cleanNumber) {
      acc[order.customerEmail].push({
        id: order.id,
        orderNumber: cleanNumber
      });
    }

    return acc;
  }, {} as Record<string, Array<{ id: string; orderNumber: string }>>);
}

function serializeTicket(
  ticket: Prisma.TicketGetPayload<{
    include: {
      auditEvents: { include: { user: { select: { email: true } } } };
    };
  }>,
  ordersByEmail: Record<string, Array<{ id: string; orderNumber: string }>>
) {
  return {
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
  };
}
