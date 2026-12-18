'use client';

import type { TicketStatus } from '@prisma/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCustomerOrderLine,
  formatOrderCountLabel,
  type CustomerProfileView
} from '@/lib/customer-profile-view';
import {
  type InboxGroup,
  inboxGroups,
  isReplyEdited,
  labelForStatus,
  statusTone
} from '@/lib/status';
import {
  type ManualFolderId,
  labelForManualFolder,
  manualFolderDefinitions
} from '@/lib/ticket-folders';
import { ReplyDiffView } from './reply-diff-view';

type TicketEvent = {
  id: string;
  eventType: string;
  beforeStatus: TicketStatus | null;
  afterStatus: TicketStatus | null;
  createdAt: string;
  userEmail: string | null;
};

type TicketTag = {
  id: 'warehouse' | 'office_3x2' | 'carrier_incident' | 'escalate' | 'refund' | 'shipping' | 'product' | 'p1_urgent' | 'p2_returns' | 'p3_shipping' | 'p4_product';
  label: string;
  tone: 'danger' | 'warning' | 'info' | 'neutral';
};

type ActiveTagFilter = 'all' | TicketTag['id'];

type TicketTemplateLabel = {
  label: string;
  family: string;
};

type Ticket = {
  id: string;
  customerEmail: string;
  customerName: string | null;
  subject: string;
  receivedAt: string;
  sentAt: string | null;
  originalText: string;
  aiReply: string;
  finalReply: string | null;
  routedTemplateId: string | null;
  routeSource: string | null;
  templateLabel: TicketTemplateLabel | null;
  routeSourceLabel: string | null;
  category: string | null;
  intent: string | null;
  riskFlags: string | null;
  tags: TicketTag[];
  escalationRecommended: boolean;
  status: TicketStatus;
  sendError: string | null;
  imapUid: string | null;
  imapMailbox: string | null;
  seenSyncedAt: string | null;
  answeredSyncedAt: string | null;
  sentFolderSyncedAt: string | null;
  webmailSyncError: string | null;
  updatedAt: string;
  auditEvents: TicketEvent[];
  manualFolder: string | null;
  matchedOrders: Array<{ id: string; orderNumber: string }>;
};

type SortDirection = 'asc' | 'desc';

type OrderSearchInfo = {
  from: number;
  to: number;
  customerCount: number;
  matchedOrders: Array<{ customerEmail: string; orderNumber: string }>;
};

type InboxResponse = {
  ok: boolean;
  tickets: Ticket[];
  counts: Record<InboxGroup, number>;
  folderCounts: Record<string, number>;
  selectedTicketId: string | null;
  serverTime: string;
  pagination?: { direction: SortDirection; nextCursor: string | null };
  orderSearch?: OrderSearchInfo;
  error?: string;
};

type SentExportPayload = {
  exportedAt: string;
  scope: 'all_sent';
  count: number;
  messages: Array<{
    originalMessage: string;
    sentMessage: string;
  }>;
};

type CustomerEntry = {
  email: string;
  name: string | null;
  pendingCount: number;
  lastAt: string;
  lastText: string;
};

type ThreadMessageAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

type StagedAttachment = {
  id: string;
  filename: string;
  sizeBytes: number;
  status: 'uploading' | 'ready' | 'error';
};

type ThreadMessage = {
  id: string;
  ticketId: string | null;
  direction: 'inbound' | 'outbound';
  source: 'admin' | 'webmail';
  subject: string;
  text: string;
  at: string;
  status: TicketStatus | null;
  customerName: string | null;
  tags: TicketTag[];
  attachments: ThreadMessageAttachment[];
};

type ThreadResponse = {
  ok: boolean;
  customerEmail: string;
  customerName: string | null;
  customerProfile?: CustomerProfileView;
  subject: string;
  anchorTicketId: string | null;
  pendingTicketId: string | null;
  composerMode: 'review_ticket' | 'follow_up';
  draft: string;
  messages: ThreadMessage[];
  error?: string;
};

type LoadReason = 'initial' | 'poll' | 'manual' | 'action';
type ViewMode = 'tickets' | 'conversations';
type SubmitAction = 'send' | 'discard';

const EMPTY_CUSTOMER_PROFILE: CustomerProfileView = {
  email: '',
  orderCount: 0,
  recentOrders: []
};

const POLL_MS = 7000;
const REVIEWABLE: TicketStatus[] = ['new', 'ai_generated', 'pending_review', 'send_failed'];
const tagFilterOptions: { id: ActiveTagFilter; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'p1_urgent', label: '🚨 P1 - URGENTE / ESCALAR' },
  { id: 'p2_returns', label: '🔄 P2 - DEVOLUCIONES Y REEMBOLSOS' },
  { id: 'p3_shipping', label: '📦 P3 - ENVÍOS E INCIDENCIAS' },
  { id: 'p4_product', label: '💬 P4 - PRODUCTO Y CONSULTAS' }
];

export function InboxClient({ userEmail }: { userEmail: string }) {
  const [activeGroup, setActiveGroup] = useState<InboxGroup>('pending_review');
  const [activeFolder, setActiveFolder] = useState<ManualFolderId | null>(null);
  const [folderCounts, setFolderCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [orderMin, setOrderMin] = useState<string>('');
  const [orderMax, setOrderMax] = useState<string>('');
  // "Aplicado" = lo que realmente se envia al servidor; separado de los
  // inputs (orderMin/orderMax) para no lanzar una busqueda en cada tecla.
  const [appliedOrderFrom, setAppliedOrderFrom] = useState<string>('');
  const [appliedOrderTo, setAppliedOrderTo] = useState<string>('');
  const [orderSearchInfo, setOrderSearchInfo] = useState<OrderSearchInfo | null>(null);
  const [anchorDateInput, setAnchorDateInput] = useState<string>('');
  const [appliedAnchorDate, setAppliedAnchorDate] = useState<string>('');
  const [listDirection, setListDirection] = useState<SortDirection>('asc');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Una vez el agente ha pedido mas paginas, el refresco automatico (cada
  // 7s) deja de reemplazar la lista entera: lo contrario tiraria el
  // progreso de paginacion cada pocos segundos. Vuelve a false en cuanto
  // se recarga la pagina 1 (cambio de bandeja/carpeta/busqueda/fecha).
  const [beyondFirstPage, setBeyondFirstPage] = useState(false);
  const [activeTagFilter, setActiveTagFilter] = useState<ActiveTagFilter>('all');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [stagedAttachments, setStagedAttachments] = useState<StagedAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const knownIds = useRef<Set<string>>(new Set());

  const [viewMode, setViewMode] = useState<ViewMode>('tickets');
  const [selectedCustomerEmail, setSelectedCustomerEmail] = useState<string | null>(null);
  const [threadMessages, setThreadMessages] = useState<ThreadMessage[]>([]);
  const [threadCustomerName, setThreadCustomerName] = useState<string | null>(null);
  const [customerProfile, setCustomerProfile] = useState<CustomerProfileView>(
    EMPTY_CUSTOMER_PROFILE
  );
  const [threadSubject, setThreadSubject] = useState('(sin asunto)');
  const [threadComposerMode, setThreadComposerMode] =
    useState<ThreadResponse['composerMode']>('follow_up');
  const [threadPendingTicketId, setThreadPendingTicketId] = useState<string | null>(null);
  const [threadAnchorTicketId, setThreadAnchorTicketId] = useState<string | null>(null);
  const [mobilePanel, setMobilePanel] = useState<'list' | 'detail'>('list');
  const [conversationLoading, setConversationLoading] = useState(false);
  const [statusRailCollapsed, setStatusRailCollapsed] = useState(false);
  const [ticketListCollapsed, setTicketListCollapsed] = useState(false);
  const [exportSelection, setExportSelection] = useState<Set<string>>(() => new Set());
  const [exportingAllSent, setExportingAllSent] = useState(false);

const isOrderSearchActive = Boolean(appliedOrderFrom || appliedOrderTo);

const visibleTickets = useMemo(() => {
  // 🔎 BUSQUEDA POR PEDIDO: el servidor ya ha resuelto que clientes
  // corresponden a ese pedido y ha traido TODOS sus tickets (cualquier
  // bandeja/estado), ya ordenados. No se reaplican aqui los filtros de
  // bandeja/etiqueta: es una vista distinta, de "historial del cliente".
  if (isOrderSearchActive) return tickets;

  return tickets.filter((ticket) => {
    // 💡 HILO RESUELTO: Ocultar si la última palabra la dijimos nosotros
    // (no aplica dentro de una carpeta manual: ahi queremos ver el ticket
    // pase lo que pase con su status real).
    if (!activeFolder && activeGroup === 'pending_review') {
      const isAlreadyHandled = ['sent', 'edited_sent', 'approved_sent', 'discarded'].includes(ticket.status);
      const hasSentReply = Boolean(ticket.finalReply || ticket.sentAt);

      // Si ya fue gestionado por estado O tiene una respuesta guardada/enviada, se oculta
      if (isAlreadyHandled || hasSentReply) {
        return false;
      }
    }
    // Si el filtro de pestaña es 'all', mostramos el ticket pendiente
    if (activeTagFilter === 'all') return true;

    // Recogemos todos los IDs de etiquetas y la plantilla asociada al ticket
    const tagIds: string[] = ticket.tags?.map((t) => t.id) || [];
    if (ticket.routedTemplateId) tagIds.push(ticket.routedTemplateId);
      // 🚨 P1: URGENTE / ESCALAR / DENUNCIAS
      if (activeTagFilter === 'p1_urgent') {
        return (
          ticket.escalationRecommended ||
          tagIds.some((id) =>
            [
              'escalate',
              'sub_amenaza_denuncia',
              'sub_clienta_pesada',
              'envio_recontactar_urgente',
              'dev_3x2_condiciones_disputa'
            ].includes(id)
          )
        );
      }

      // 🔄 P2: DEVOLUCIONES Y REEMBOLSOS
      if (activeTagFilter === 'p2_returns') {
        return tagIds.some(
          (id) =>
            id === 'refund' ||
            id.startsWith('dev_') ||
            id.startsWith('reembolso_') ||
            id === 'sub_reclama_devolucion_suscripcion' ||
            id === 'sub_pedido_recibido_devolucion'
        );
      }

      // 📦 P3: ENVÍOS E INCIDENCIAS DE TRANSPORTE
      if (activeTagFilter === 'p3_shipping') {
        return tagIds.some(
          (id) =>
            ['shipping', 'carrier_incident', 'warehouse'].includes(id) ||
            id.startsWith('envio_')
        );
      }

      // 💬 P4: PRODUCTO, DUDAS Y OTROS
      if (activeTagFilter === 'p4_product') {
        return tagIds.some(
          (id) =>
            ['product', 'office_3x2'].includes(id) ||
            id.startsWith('prod_') ||
            id.startsWith('promo_') ||
            id.startsWith('comm_') ||
            id.startsWith('sub_')
        );
      }

      return tagIds.includes(activeTagFilter);
  });
  // El orden (mas antiguo primero para las bandejas de trabajo, mas
  // reciente primero para "Enviados") ya lo decide el servidor - ver
  // sortDirectionForGroup en src/lib/ticket-pagination.ts - asi que aqui
  // no se reordena.
}, [activeTagFilter, activeGroup, activeFolder, tickets, isOrderSearchActive]);

  const selectedTicket = useMemo(
    () => visibleTickets.find((t) => t.id === selectedId) || visibleTickets[0] || null,
    [selectedId, visibleTickets]
  );

  // Estas tres banderas controlan los toolbars/acciones de bandeja (descartar
  // en bloque, restaurar, exportar enviados); dentro de una carpeta manual
  // ninguna aplica, porque la carpeta mezcla tickets de cualquier status.
  // Tampoco aplican durante una busqueda por pedido: ahi "visibleTickets" es
  // el historial completo de un cliente (cualquier bandeja/estado), asi que
  // una accion en bloque pensada para una bandeja concreta actuaria sobre
  // tickets que no son realmente de esa bandeja.
  const isSentGroup = !activeFolder && !isOrderSearchActive && activeGroup === 'sent';
  const isPendingReviewGroup = !activeFolder && !isOrderSearchActive && activeGroup === 'pending_review';
  const isDiscardedGroup = !activeFolder && !isOrderSearchActive && activeGroup === 'discarded';
  const canSelectRows = isSentGroup || isPendingReviewGroup;
  const hasRowActions = canSelectRows || isDiscardedGroup;

  const selectedExportTickets = useMemo(
    () => visibleTickets.filter((ticket) => exportSelection.has(ticket.id)),
    [exportSelection, visibleTickets]
  );

  const selectedPendingTickets = useMemo(
    () => visibleTickets.filter((ticket) => exportSelection.has(ticket.id) && REVIEWABLE.includes(ticket.status)),
    [exportSelection, visibleTickets]
  );

  const customers = useMemo<CustomerEntry[]>(() => {
    const map = new Map<string, CustomerEntry>();
    for (const t of visibleTickets) {
      // Solo es pendiente si el estado está en REVIEWABLE y NO ha sido ya enviado/respondido
      const isPending = REVIEWABLE.includes(t.status) && !['sent', 'edited_sent', 'approved_sent', 'discarded'].includes(t.status);

      const existing = map.get(t.customerEmail);
      if (!existing) {
        map.set(t.customerEmail, {
          email: t.customerEmail,
          name: t.customerName,
          pendingCount: isPending ? 1 : 0,
          lastAt: t.receivedAt,
          lastText: t.originalText
        });
      } else {
        // Actualizamos al mensaje más reciente
        if (t.receivedAt > existing.lastAt) {
          existing.pendingCount = isPending ? 1 : 0;
          existing.lastAt = t.receivedAt;
          existing.lastText = t.originalText;
        }
      }
    }

    const list = Array.from(map.values()).sort((a, b) => b.lastAt.localeCompare(a.lastAt));

    // Si estamos en "Por revisar", ocultamos los clientes que ya están contestados (0 pendientes)
    return activeGroup === 'pending_review'
      ? list.filter((c) => c.pendingCount > 0)
      : list;
  }, [visibleTickets, activeGroup]);

  const loadTickets = useCallback(
    async (reason: LoadReason = 'manual', options: { cursor?: string | null; append?: boolean } = {}) => {
      const orderFrom = appliedOrderFrom.trim();
      const orderTo = appliedOrderTo.trim();
      const isOrderSearch = Boolean(orderFrom || orderTo);

      // En modo busqueda por pedido, el pedido manda: ignora bandeja,
      // carpeta, texto de busqueda y fecha ancla (ver /api/tickets).
      const params = isOrderSearch
        ? new URLSearchParams({ limit: '100' })
        : activeFolder
          ? new URLSearchParams({ folder: activeFolder, limit: '100' })
          : new URLSearchParams({ status: activeGroup, limit: '100' });

      if (isOrderSearch) {
        if (orderFrom) params.set('orderFrom', orderFrom);
        if (orderTo) params.set('orderTo', orderTo);
      } else {
        if (query.trim()) params.set('q', query.trim());
        if (appliedAnchorDate) params.set('anchorDate', appliedAnchorDate);
      }
      if (options.cursor) params.set('cursor', options.cursor);

      try {
        if (reason === 'initial' || (!options.append && reason === 'manual')) setLoading(true);
        if (options.append) setLoadingMore(true);
        setError('');

        const response = await fetch(`/api/tickets?${params.toString()}`, { cache: 'no-store' });
        const data = (await response.json()) as InboxResponse;
        if (!response.ok || !data.ok) {
          throw new Error(data.error || 'No se pudo actualizar la bandeja.');
        }

        const incoming = data.tickets.map(fixTicket);

        if (options.append) {
          setTickets((prev) => {
            const seen = new Set(prev.map((t) => t.id));
            return [...prev, ...incoming.filter((t) => !seen.has(t.id))];
          });
        } else {
          const previousIds = knownIds.current;
          const incomingIds = new Set(incoming.map((t) => t.id));
          const hasNewTickets =
            previousIds.size > 0 && incoming.some((t) => !previousIds.has(t.id));

          knownIds.current = incomingIds;
          setTickets(incoming);

          setSelectedId((current) => {
            if (current && incomingIds.has(current)) return current;
            return data.selectedTicketId;
          });

          if (hasNewTickets && reason === 'poll') setNotice('Nuevo correo recibido');
        }

        // En busqueda por pedido el servidor no recalcula los contadores de
        // bandeja/carpeta (serian irrelevantes); se dejan los que ya habia.
        if (!data.orderSearch) {
          setCounts(data.counts || {});
          setFolderCounts(data.folderCounts || {});
        }
        setOrderSearchInfo(data.orderSearch || null);
        setListDirection(data.pagination?.direction || 'asc');
        setNextCursor(data.pagination?.nextCursor ?? null);
        setUpdatedAt(new Date(data.serverTime));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo actualizar la bandeja.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [activeGroup, activeFolder, query, appliedOrderFrom, appliedOrderTo, appliedAnchorDate]
  );

  // Pide la siguiente pagina en el mismo orden/direccion que ya se esta
  // mostrando (ver "nextCursor"/"listDirection" en la respuesta del API).
  const loadMoreTickets = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    setBeyondFirstPage(true);
    void loadTickets('manual', { cursor: nextCursor, append: true });
  }, [nextCursor, loadingMore, loadTickets]);

  // "Nº Pedido" ya no filtra solo lo cargado en pantalla: al pulsar Buscar
  // se lanza una busqueda en servidor que resuelve el pedido a su/sus
  // cliente(s) y trae TODO su historial de tickets (cualquier bandeja).
  const runOrderSearch = useCallback(() => {
    if (!orderMin && !orderMax) return;
    knownIds.current = new Set();
    setSelectedId(null);
    setNotice('');
    setAppliedOrderFrom(orderMin);
    setAppliedOrderTo(orderMax);
  }, [orderMin, orderMax]);

  const clearOrderSearch = useCallback(() => {
    setOrderMin('');
    setOrderMax('');
    setAppliedOrderFrom('');
    setAppliedOrderTo('');
    setOrderSearchInfo(null);
    knownIds.current = new Set();
    setSelectedId(null);
  }, []);

  // "Ver mensajes de otros momentos": ancla la bandeja actual a una fecha
  // concreta (en vez de siempre arrancar por lo mas antiguo/reciente) y
  // sigue pudiendo paginar hacia delante desde ahi con "Cargar más".
  const jumpToAnchorDate = useCallback(() => {
    if (!anchorDateInput) return;
    knownIds.current = new Set();
    setSelectedId(null);
    setNotice('');
    setAppliedAnchorDate(anchorDateInput);
  }, [anchorDateInput]);

  const clearAnchorDate = useCallback(() => {
    setAnchorDateInput('');
    setAppliedAnchorDate('');
    knownIds.current = new Set();
    setSelectedId(null);
  }, []);

  const loadConversation = useCallback(async (email: string, ticketId?: string | null) => {
    setSelectedCustomerEmail(email);
    setCustomerProfile(EMPTY_CUSTOMER_PROFILE);
    setConversationLoading(true);
    try {
      const params = new URLSearchParams({ limit: '10' });
      if (ticketId) params.set('ticketId', ticketId);
      const res = await fetch(`/api/customers/${encodeURIComponent(email)}/thread?${params}`, {
        cache: 'no-store'
      });
      const data = (await res.json()) as ThreadResponse;
      if (data.ok) {
        setThreadMessages(data.messages.map(fixThreadMessage));
        setThreadCustomerName(fixMojibake(data.customerName));
        setCustomerProfile(fixCustomerProfile(data.customerProfile));
        setThreadSubject(fixMojibake(data.subject) || '(sin asunto)');
        setThreadComposerMode(data.composerMode);
        setThreadPendingTicketId(data.pendingTicketId);
        setThreadAnchorTicketId(data.anchorTicketId);
        setDraft(data.draft || selectedTicket?.aiReply || '');
        setDirty(false);
        setStagedAttachments([]);
        const nextSelectedId = ticketId || data.pendingTicketId || data.anchorTicketId;
        if (nextSelectedId) setSelectedId(nextSelectedId);
        setMobilePanel('detail');
      }
    } catch {
      // silently ignore
    } finally {
      setConversationLoading(false);
    }
  }, []);

  useEffect(() => {
    knownIds.current = new Set();
    setSelectedId(null);
    setNotice('');
    setBeyondFirstPage(false);
    void loadTickets('initial');
  }, [loadTickets]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      // Si ya se han cargado paginas extra, el refresco automatico se
      // detiene (ver declaracion de beyondFirstPage) para no perder esa
      // paginacion; el agente sigue pudiendo refrescar a mano.
      if (beyondFirstPage) return;
      void loadTickets('poll');
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [loadTickets, beyondFirstPage]);

  useEffect(() => {
  if (!selectedTicket || dirty) return;
  const content = selectedTicket.finalReply || selectedTicket.aiReply || '';
  if (content && !draft) {
    setDraft(content);
  }
}, [dirty, selectedTicket, draft]);

  useEffect(() => {
    if (selectedId && visibleTickets.some((ticket) => ticket.id === selectedId)) return;
    setSelectedId(visibleTickets[0]?.id || null);
  }, [selectedId, visibleTickets]);

  useEffect(() => {
    if (viewMode !== 'tickets' || !selectedTicket) return;
    void loadConversation(selectedTicket.customerEmail, selectedTicket.id);
  }, [loadConversation, selectedTicket?.id, selectedTicket?.customerEmail, viewMode]);

  useEffect(() => {
    if (!canSelectRows) {
      setExportSelection(new Set());
    }
  }, [canSelectRows]);

  useEffect(() => {
    setExportSelection((current) => {
      if (!current.size) return current;
      const visibleIds = new Set(visibleTickets.map((ticket) => ticket.id));
      const next = new Set([...current].filter((id) => visibleIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [visibleTickets]);

  const selectTicket = (ticket: Ticket) => {
    setSelectedId(ticket.id);
    setDraft('');
    setDirty(false);
    setStagedAttachments([]);
    setNotice('');
    setMobilePanel('detail');
  };

  const switchViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    setSelectedCustomerEmail(null);
    setThreadMessages([]);
    setThreadCustomerName(null);
    setThreadSubject('(sin asunto)');
    setThreadComposerMode('follow_up');
    setThreadPendingTicketId(null);
    setThreadAnchorTicketId(null);
    setCustomerProfile(EMPTY_CUSTOMER_PROFILE);
    setNotice('');
    setMobilePanel('list');
  };

  const toggleExportSelection = (ticketId: string, checked: boolean) => {
    setExportSelection((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(ticketId);
      } else {
        next.delete(ticketId);
      }
      return next;
    });
  };

  const selectAllVisibleForExport = () => {
    if (!canSelectRows) return;
    setExportSelection(new Set(visibleTickets.map((ticket) => ticket.id)));
  };

  const clearExportSelection = () => {
    setExportSelection(new Set());
  };

  const downloadSelectedJson = () => {
    if (!selectedExportTickets.length) return;

    const payload = {
      exportedAt: new Date().toISOString(),
      count: selectedExportTickets.length,
      messages: selectedExportTickets.map((ticket) => ({
        id: ticket.id,
        customerName: ticket.customerName,
        customerEmail: ticket.customerEmail,
        subject: ticket.subject,
        receivedAt: ticket.receivedAt,
        sentAt: ticket.sentAt,
        status: ticket.status,
        wasEditedAndSent: ticket.status === 'edited_sent',
        originalMessage: ticket.originalText,
        aiMessage: ticket.aiReply,
        sentMessage: ticket.finalReply || ticket.aiReply || ''
      }))
    };

    downloadJsonPayload(payload, `vgummies-enviados-${new Date().toISOString().slice(0, 10)}.json`);
    setNotice(`Descargados ${selectedExportTickets.length} mensajes`);
  };

  const downloadAllSentJson = async () => {
    if (!isSentGroup || exportingAllSent) return;

    setExportingAllSent(true);
    setError('');

    try {
      const response = await fetch('/api/tickets/export/sent', { cache: 'no-store' });
      const data = (await response.json().catch(() => null)) as
        | SentExportPayload
        | { error?: string }
        | null;

      if (!response.ok || !isSentExportPayload(data)) {
        throw new Error(readExportError(data));
      }

      downloadJsonPayload(
        data,
        `vgummies-enviados-todos-${new Date().toISOString().slice(0, 10)}.json`
      );
      setNotice(`Descargados ${data.count} mensajes enviados`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo descargar el historico de enviados.');
    } finally {
      setExportingAllSent(false);
    }
  };

  const discardPendingTickets = async (ticketIds: string[]) => {
    const ids = Array.from(new Set(ticketIds.filter(Boolean)));
    if (!ids.length) return;

    const message =
      ids.length === 1
        ? '¿Enviar este mensaje a Descartados? No se enviará ningún correo.'
        : `¿Enviar ${ids.length} mensajes a Descartados? No se enviará ningún correo.`;
    if (!window.confirm(message)) return;

    setSubmitting('bulk_discard');
    setError('');

    try {
      const response = await fetch('/api/tickets/bulk-discard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'selected', ticket_ids: ids })
      });
      const data = (await response.json().catch(() => null)) as
        | { ok: boolean; discarded?: number; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudieron descartar los mensajes.');
      }

      setExportSelection((current) => {
        const next = new Set(current);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setNotice(`Descartados ${data.discarded ?? ids.length} mensajes`);
      await loadTickets('action');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron descartar los mensajes.');
    } finally {
      setSubmitting(null);
    }
  };

  const discardAllPendingReview = async () => {
    if (!isPendingReviewGroup || !visibleTickets.length) return;
    if (
      !window.confirm(
        '¿Vaciar toda la bandeja Por revisar y enviar esos mensajes a Descartados? No se enviará ningún correo.'
      )
    ) {
      return;
    }

    setSubmitting('bulk_discard_all');
    setError('');

    try {
      const response = await fetch('/api/tickets/bulk-discard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pending_review' })
      });
      const data = (await response.json().catch(() => null)) as
        | { ok: boolean; discarded?: number; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo vaciar Por revisar.');
      }

      setExportSelection(new Set());
      setNotice(`Descartados ${data.discarded ?? 0} mensajes`);
      await loadTickets('action');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo vaciar Por revisar.');
    } finally {
      setSubmitting(null);
    }
  };

  const restoreDiscardedTicket = async (ticketId: string) => {
    if (!ticketId) return;
    if (!window.confirm('¿Volver a mover este ticket a Por revisar?')) return;

    setSubmitting('restore');
    setError('');

    try {
      const response = await fetch(`/api/tickets/${ticketId}/restore`, { method: 'POST' });
      const data = (await response.json().catch(() => null)) as
        | { ok: boolean; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo volver a poner el ticket en Por revisar.');
      }

      setNotice('Ticket devuelto a Por revisar');
      await loadTickets('action');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudo volver a poner el ticket en Por revisar.'
      );
    } finally {
      setSubmitting(null);
    }
  };

  const setTicketFolder = async (ticketId: string, folder: ManualFolderId | null) => {
    if (!ticketId) return;
    const previous = tickets.find((t) => t.id === ticketId)?.manualFolder ?? null;
    if (previous === folder) return;

    // Optimista: se ve el cambio al instante en la fila/ficha, y si falla la
    // llamada se revierte y se avisa.
    setTickets((current) =>
      current.map((t) => (t.id === ticketId ? { ...t, manualFolder: folder } : t))
    );
    setSubmitting('folder');
    setError('');

    try {
      const response = await fetch(`/api/tickets/${ticketId}/folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder })
      });
      const data = (await response.json().catch(() => null)) as
        | { ok: boolean; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo mover el ticket de carpeta.');
      }
      await loadTickets('action');
    } catch (err) {
      setTickets((current) =>
        current.map((t) => (t.id === ticketId ? { ...t, manualFolder: previous } : t))
      );
      setError(err instanceof Error ? err.message : 'No se pudo mover el ticket de carpeta.');
    } finally {
      setSubmitting(null);
    }
  };

const attachmentOwnerId = threadPendingTicketId || threadAnchorTicketId || selectedTicket?.id || null;

  const addAttachmentFiles = async (files: FileList) => {
    const ownerId = attachmentOwnerId;
    if (!ownerId) return;

    for (const file of Array.from(files)) {
      const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setStagedAttachments((prev) => [
        ...prev,
        { id: localId, filename: file.name, sizeBytes: file.size, status: 'uploading' }
      ]);

      try {
        const body = new FormData();
        body.append('ticket_id', ownerId);
        body.append('file', file);
        const response = await fetch('/api/attachments', { method: 'POST', body });
        const data = (await response.json().catch(() => null)) as
          | { ok: boolean; id?: string; filename?: string; sizeBytes?: number; error?: string }
          | null;
        if (!response.ok || !data?.ok || !data.id) {
          throw new Error(data?.error || 'upload_failed');
        }
        setStagedAttachments((prev) =>
          prev.map((item) =>
            item.id === localId
              ? {
                  id: data.id as string,
                  filename: data.filename || file.name,
                  sizeBytes: data.sizeBytes ?? file.size,
                  status: 'ready' as const
                }
              : item
          )
        );
      } catch {
        setStagedAttachments((prev) =>
          prev.map((item) => (item.id === localId ? { ...item, status: 'error' as const } : item))
        );
      }
    }
  };

  const removeStagedAttachment = async (id: string) => {
    setStagedAttachments((prev) => prev.filter((item) => item.id !== id));
    if (!id.startsWith('local-')) {
      await fetch(`/api/attachments/${id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  };

    const submitAction = async (action: SubmitAction, ticketId?: string) => {
    const id = ticketId ?? selectedTicket?.id;
    if (!id) return;
    const reloadEmail = selectedCustomerEmail || selectedTicket?.customerEmail || null;
    setSubmitting(action);
    setError('');

    try {
      const init: RequestInit = { method: 'POST' };
      if (action === 'send') {
        const params = new URLSearchParams({ final_reply: draft });
        stagedAttachments
          .filter((attachment) => attachment.status === 'ready')
          .forEach((attachment) => params.append('attachment_ids', attachment.id));
        init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
        init.body = params;
      }

      const response = await fetch(`/api/tickets/${id}/${action}`, init);
      if (!response.ok) throw new Error('No se pudo completar la accion.');

      // 1. Limpiamos el texto del borrador
      setDraft('');
      setDirty(false);
      setStagedAttachments([]);
      setNotice(action === 'send' ? 'Respuesta enviada' : 'Ticket actualizado');

      // 2. Quitamos el ticket contestado de la lista actual y deseleccionamos
      setTickets((prev) => prev.filter((t) => t.id !== id));
      setSelectedId(null);

      // 3. Recargamos la información desde el servidor
      if (reloadEmail) {
        await Promise.all([loadConversation(reloadEmail, id), loadTickets('action')]);
      } else {
        await loadTickets('action');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la accion.');
    } finally {
      setSubmitting(null);
    }
  };
  const submitThreadFollowUp = async () => {
    const email = selectedCustomerEmail || selectedTicket?.customerEmail;
    const ticketId = threadAnchorTicketId || selectedTicket?.id;
    if (!email || !ticketId || !draft.trim()) return;
    setSubmitting('follow_up');
    setError('');

    try {
      const readyAttachmentIds = stagedAttachments
        .filter((attachment) => attachment.status === 'ready')
        .map((attachment) => attachment.id);
      const response = await fetch(`/api/customers/${encodeURIComponent(email)}/thread/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ final_reply: draft, ticket_id: ticketId, attachment_ids: readyAttachmentIds })
      });
      const data = (await response.json().catch(() => null)) as
        | { ok: boolean; message?: string; error?: string }
        | null;
      if (!response.ok || !data?.ok) {
        throw new Error(data?.message || data?.error || 'No se pudo enviar el seguimiento.');
      }

      setDirty(false);
      setStagedAttachments([]);
      setNotice('Mensaje enviado');
      await Promise.all([loadConversation(email, ticketId), loadTickets('action')]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar el seguimiento.');
    } finally {
      setSubmitting(null);
    }
  };

  const activeThreadEmail = selectedCustomerEmail || selectedTicket?.customerEmail || null;
  const activeThreadSubject = threadSubject || selectedTicket?.subject || '';
  const activeThreadName = threadCustomerName || selectedTicket?.customerName || activeThreadEmail;

  const goHome = () => {
    window.location.assign('/');
  };

  return (
    <main className="admin-shell">
      <header className={activeThreadEmail ? 'admin-topbar thread-topbar' : 'admin-topbar'}>
        <div className="brand-lockup">
          <button
            className="brand-home-button"
            type="button"
            onClick={goHome}
            title="Volver al inicio"
          >
            <img
              src="https://v-gummies.com/cdn/shop/files/logo_negro.png?v=1737016595&width=220"
              alt="V-gummies"
            />
          </button>
          <div className="brand-copy">
            {activeThreadEmail ? (
              <>
                <p className="eyebrow">Hilo del cliente - {activeThreadEmail}</p>
                <h1>{activeThreadSubject || 'Conversacion del cliente'}</h1>
                <p className="topbar-subtitle">{activeThreadName}</p>
              </>
            ) : (
              <>
                <p className="eyebrow">Area administrativa</p>
                <h1>Soporte V-Gummies</h1>
              </>
            )}
          </div>
        </div>
        <div className="topbar-meta">
          <span>{updatedAt ? `Actualizado ${formatRelative(updatedAt)}` : 'Sin actualizar'}</span>
          <span>{userEmail}</span>
          <a href="/dashboard">Dashboard</a>
          <a href="/forms">Formularios</a>
          <a href="/blocklist">Lista negra</a>
          <a href="/logout">Salir</a>
        </div>
      </header>

      <section
        className={[
          'inbox-layout',
          mobilePanel === 'detail' ? 'mobile-detail' : 'mobile-list',
          statusRailCollapsed ? 'status-rail-collapsed' : '',
          ticketListCollapsed ? 'ticket-list-collapsed' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        aria-label="Bandeja de tickets"
      >
        <aside className="status-rail" aria-label="Estados">
          <button
            className="rail-expand-button"
            type="button"
            aria-label="Abrir estados"
            title="Abrir estados"
            onClick={() => setStatusRailCollapsed(false)}
          >
            Estados
          </button>
          <div className="rail-content">
            <div className="rail-heading">
              <span>Cola de bienestar</span>
              <div className="rail-actions">
                <button className="ghost-button" type="button" onClick={() => loadTickets('manual')}>
                  Actualizar
                </button>
                <button
                  className="collapse-toggle"
                  type="button"
                  aria-label="Ocultar estados"
                  title="Ocultar estados"
                  onClick={() => setStatusRailCollapsed(true)}
                >
                  &lt;&lt;
                </button>
              </div>
            </div>
            <nav className="status-nav">
  {inboxGroups.map((group) => {
    const countToDisplay =
      !activeFolder && group.id === activeGroup && activeTagFilter !== 'all'
        ? visibleTickets.length
        : counts[group.id] || 0;
    return (
      <button
        className={!activeFolder && group.id === activeGroup ? 'status-link active' : 'status-link'}
        key={group.id}
        type="button"
        onClick={() => {
          setActiveFolder(null);
          setActiveGroup(group.id);
        }}
      >
        <span>{group.label}</span>
        <strong>{countToDisplay}</strong>
      </button>
    );
  })}
</nav>
            <p className="rail-subheading">Carpetas</p>
            <nav className="status-nav">
  {manualFolderDefinitions.map((folderDef) => {
    const countToDisplay =
      folderDef.id === activeFolder && activeTagFilter !== 'all'
        ? visibleTickets.length
        : folderCounts[folderDef.id] || 0;

    return (
      <button
        className={folderDef.id === activeFolder ? 'status-link active' : 'status-link'}
        key={folderDef.id}
        type="button"
        onClick={() => setActiveFolder(folderDef.id)}
      >
        <span>{folderDef.label}</span>
        <strong>{countToDisplay}</strong>
      </button>
    );
  })}
</nav>
          </div>
        </aside>

        <section className="ticket-list-panel">
          <button
            className="list-expand-button"
            type="button"
            aria-label="Abrir mensajes"
            title="Abrir mensajes"
            onClick={() => setTicketListCollapsed(false)}
          >
            Mensajes
          </button>
          <div className="ticket-list-content">
            <div className="list-toolbar">
              <label className="search-field">
                <span>Buscar cliente</span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Email, cliente o asunto"
                />
              </label>
              <div className="toolbar-subrow">
                <span className="toolbar-subrow-label">Nº Pedido:</span>
                <input
                  type="number"
                  placeholder="Desde"
                  value={orderMin}
                  onChange={(e) => setOrderMin(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') runOrderSearch(); }}
                  className="toolbar-compact-input"
                />
                <span className="toolbar-subrow-sep">-</span>
                <input
                  type="number"
                  placeholder="Hasta"
                  value={orderMax}
                  onChange={(e) => setOrderMax(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') runOrderSearch(); }}
                  className="toolbar-compact-input"
                />
                <button
                  type="button"
                  onClick={runOrderSearch}
                  disabled={!orderMin && !orderMax}
                  className="toolbar-link-button"
                >
                  Buscar
                </button>
                {(orderMin || orderMax || isOrderSearchActive) && (
                  <button
                    type="button"
                    onClick={clearOrderSearch}
                    className="toolbar-link-button danger"
                  >
                    Limpiar
                  </button>
                )}
                {isOrderSearchActive ? (
                  <span className="toolbar-subrow-info">
                    {orderSearchInfo
                      ? orderSearchInfo.customerCount > 0
                        ? `Mostrando el historial de ${orderSearchInfo.customerCount} cliente${orderSearchInfo.customerCount === 1 ? '' : 's'} relacionados con el pedido ${appliedOrderFrom === appliedOrderTo ? `#${appliedOrderFrom}` : `#${appliedOrderFrom}-#${appliedOrderTo}`}, en cualquier bandeja.`
                        : `Ningún pedido coincide con ${appliedOrderFrom === appliedOrderTo ? `#${appliedOrderFrom}` : `#${appliedOrderFrom}-#${appliedOrderTo}`}.`
                      : 'Buscando...'}
                  </span>
                ) : null}
              </div>
              <div className="toolbar-subrow">
                <span className="toolbar-subrow-label">Ver mensajes de otros momentos:</span>
                <input
                  type="date"
                  value={anchorDateInput}
                  onChange={(e) => setAnchorDateInput(e.target.value)}
                  className="toolbar-compact-input"
                />
                <button
                  type="button"
                  onClick={jumpToAnchorDate}
                  disabled={!anchorDateInput}
                  className="toolbar-link-button"
                >
                  Ir a esta fecha
                </button>
                {appliedAnchorDate ? (
                  <button
                    type="button"
                    onClick={clearAnchorDate}
                    className="toolbar-link-button danger"
                  >
                    Volver a {listDirection === 'desc' ? 'lo más reciente' : 'lo más antiguo'}
                  </button>
                ) : null}
              </div>
              <div className="view-toggle">
                <button
                  className={viewMode === 'tickets' ? 'view-toggle-btn active' : 'view-toggle-btn'}
                  type="button"
                  onClick={() => switchViewMode('tickets')}
                  title="Lista de tickets"
                >
                  L
                </button>
                <button
                  className={viewMode === 'conversations' ? 'view-toggle-btn active' : 'view-toggle-btn'}
                  type="button"
                  onClick={() => switchViewMode('conversations')}
                  title="Ver conversaciones"
                >
                  H
                </button>
                <button
                  className="collapse-toggle"
                  type="button"
                  aria-label="Ocultar mensajes"
                  title="Ocultar mensajes"
                  onClick={() => setTicketListCollapsed(true)}
                >
                  &lt;&lt;
                </button>
              </div>
              <div className="tag-filter" aria-label="Filtrar por etiqueta">
                {tagFilterOptions.map((tag) => (
                  <button
                    className={activeTagFilter === tag.id ? 'tag-filter-btn active' : 'tag-filter-btn'}
                    key={tag.id}
                    type="button"
                    onClick={() => setActiveTagFilter(tag.id)}
                  >
                    {tag.label}
                  </button>
                ))}
              </div>
              {isSentGroup && viewMode === 'tickets' ? (
                <div className="export-toolbar" aria-label="Exportar mensajes enviados">
                  <span>{selectedExportTickets.length} seleccionados</span>
                  <button
                    type="button"
                    onClick={selectAllVisibleForExport}
                    disabled={!visibleTickets.length}
                  >
                    Seleccionar todos
                  </button>
                  <button
                    type="button"
                    onClick={clearExportSelection}
                    disabled={!selectedExportTickets.length}
                  >
                    Limpiar
                  </button>
                  <button
                    className="export-download-btn"
                    type="button"
                    onClick={downloadSelectedJson}
                    disabled={!selectedExportTickets.length}
                  >
                    Descargar JSON
                  </button>
                  <button
                    className="export-download-btn"
                    type="button"
                    onClick={downloadAllSentJson}
                    disabled={exportingAllSent}
                  >
                    {exportingAllSent ? 'Descargando...' : 'Descargar todos'}
                  </button>
                </div>
              ) : null}
              {isPendingReviewGroup && viewMode === 'tickets' ? (
                <div className="export-toolbar discard-toolbar" aria-label="Descartar mensajes por revisar">
                  <span>{selectedPendingTickets.length} seleccionados</span>
                  <button
                    type="button"
                    onClick={selectAllVisibleForExport}
                    disabled={!visibleTickets.length || submitting === 'bulk_discard_all'}
                  >
                    Seleccionar todos
                  </button>
                  <button
                    type="button"
                    onClick={clearExportSelection}
                    disabled={!selectedPendingTickets.length || submitting === 'bulk_discard'}
                  >
                    Limpiar
                  </button>
                  <button
                    className="discard-selected-btn"
                    type="button"
                    onClick={() =>
                      discardPendingTickets(selectedPendingTickets.map((ticket) => ticket.id))
                    }
                    disabled={!selectedPendingTickets.length || submitting === 'bulk_discard'}
                    title="Descartar seleccionados"
                  >
                    Descartar
                  </button>
                  <button
                    className="discard-all-btn"
                    type="button"
                    onClick={discardAllPendingReview}
                    disabled={!visibleTickets.length || submitting === 'bulk_discard_all'}
                    title="Vaciar Por revisar"
                  >
                    Vaciar
                  </button>
                </div>
              ) : null}
              {notice ? <p className="live-notice">{notice}</p> : null}
            </div>

            {error ? (
              <div className="inline-error">
                <span>{error}</span>
                <button type="button" onClick={() => loadTickets('manual')}>
                  Reintentar
                </button>
              </div>
            ) : null}

            <div className="ticket-list" aria-live="polite">
              {loading ? <div className="empty-state">Cargando correos...</div> : null}

              {viewMode === 'tickets' ? (
                <>
                  {!loading && !visibleTickets.length ? (
                    <div className="empty-state">No hay correos en este estado.</div>
                  ) : null}
                  {visibleTickets.map((ticket) => (
                    <div
                      className={hasRowActions ? 'ticket-export-row' : 'ticket-export-row plain'}
                      key={ticket.id}
                    >
                      {canSelectRows ? (
                        <div
                          className={
                            isPendingReviewGroup
                              ? 'ticket-export-check with-discard'
                              : 'ticket-export-check'
                          }
                        >
                          <label
                            title={
                              isSentGroup
                                ? 'Seleccionar para descargar'
                                : 'Seleccionar para descartar'
                            }
                          >
                            <input
                              aria-label={
                                isSentGroup
                                  ? 'Seleccionar para descargar'
                                  : 'Seleccionar para descartar'
                              }
                              type="checkbox"
                              checked={exportSelection.has(ticket.id)}
                              onChange={(event) =>
                                toggleExportSelection(ticket.id, event.target.checked)
                              }
                            />
                          </label>
                          {isPendingReviewGroup ? (
                            <button
                              aria-label="Descartar mensaje"
                              className="row-discard-button"
                              disabled={submitting === 'bulk_discard'}
                              onClick={() => discardPendingTickets([ticket.id])}
                              title="Descartar"
                              type="button"
                            >
                              x
                            </button>
                          ) : null}
                        </div>
                      ) : isDiscardedGroup ? (
                        <div className="ticket-export-check with-restore">
                          <button
                            aria-label="Volver a revisar"
                            className="row-restore-button"
                            disabled={submitting === 'restore'}
                            onClick={() => restoreDiscardedTicket(ticket.id)}
                            title="Volver a revisar"
                            type="button"
                          >
                            ↩
                          </button>
                        </div>
                      ) : null}
                      <button
                        className={
                          ticket.id === selectedTicket?.id ? 'ticket-row selected' : 'ticket-row'
                        }
                        type="button"
                        onClick={() => selectTicket(ticket)}
                      >
                        <span className="row-main">
                          <strong>{ticket.customerName || ticket.customerEmail}</strong>
                          <small>{ticket.subject}</small>
                        </span>
                        <span className="row-meta">
                          <StatusBadge status={ticket.status} />
                          <time>{formatDate(ticket.receivedAt)}</time>
                        </span>
                        <span className="row-preview">{preview(ticket.originalText)}</span>
                        <span className="row-tags">
  <TagBadges tags={ticket.tags} />
  {ticket.manualFolder ? (
    <em className="folder-badge">📁 {labelForManualFolder(ticket.manualFolder)}</em>
  ) : null}
  {(() => {
    const existingLabels = new Set(
      ticket.tags.map((t) => t.label.toLowerCase().trim())
    );
    const extraLabels = [
      ticket.templateLabel?.label,
      ticket.category,
      ticket.intent
    ]
      .filter((label): label is string => Boolean(label))
      .filter((label) => {
        const normalized = label.toLowerCase().trim();
        if (existingLabels.has(normalized)) return false;
        existingLabels.add(normalized);
        return true;
      });

    return extraLabels.map((label, index) => (
      <em key={index}>{label}</em>
    ));
  })()}
</span>
                      </button>
                    </div>
                  ))}
                  {!loading && nextCursor ? (
                    <div className="load-more-footer">
                      <button type="button" onClick={loadMoreTickets} disabled={loadingMore}>
                        {loadingMore
                          ? 'Cargando...'
                          : isOrderSearchActive || listDirection === 'desc'
                            ? 'Cargar más antiguos'
                            : 'Cargar siguientes tickets'}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {!loading && !customers.length ? (
                    <div className="empty-state">No hay clientes en este estado.</div>
                  ) : null}
                  {customers.map((customer) => (
                    <button
                      className={
                        customer.email === selectedCustomerEmail
                          ? 'ticket-row selected'
                          : 'ticket-row'
                      }
                      key={customer.email}
                      type="button"
                      onClick={() => loadConversation(customer.email)}
                    >
                      <span className="row-main">
                        <strong>{customer.name || customer.email}</strong>
                        {customer.pendingCount > 0 ? (
                          <span className="pending-badge">{customer.pendingCount}</span>
                        ) : null}
                      </span>
                      <span className="row-meta">
                        <time>{formatDate(customer.lastAt)}</time>
                      </span>
                      <span className="row-preview">{preview(customer.lastText)}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        </section>

        <div className="detail-panel-wrapper">
          <ThreadPane
            anchorTicketId={threadAnchorTicketId || selectedTicket?.id || null}
            composerMode={threadComposerMode}
            customerEmail={selectedCustomerEmail || selectedTicket?.customerEmail || null}
            customerName={threadCustomerName || selectedTicket?.customerName || null}
            customerProfile={customerProfile}
            dirty={dirty}
            draft={draft}
            loading={conversationLoading}
            messages={threadMessages}
            onBack={() => setMobilePanel('list')}
            onDraftChange={(value) => {
              setDraft(value);
              setDirty(true);
            }}
            onSubmitFollowUp={submitThreadFollowUp}
            onSubmitReview={submitAction}
            onRestoreTicket={restoreDiscardedTicket}
            onSetFolder={setTicketFolder}
            pendingTicketId={threadPendingTicketId}
            selectedTicket={selectedTicket}
            submitting={submitting}
            stagedAttachments={stagedAttachments}
            canAttach={Boolean(attachmentOwnerId)}
            onAddAttachmentFiles={addAttachmentFiles}
            onRemoveAttachment={removeStagedAttachment}
          />
        </div>
      </section>
    </main>
  );
}
const CTA_BUTTONS = [
  { label: '📦 Pedido en camino + Baja', subintent: 'pedido_en_camino_suscripcion' },
  { label: '🔗 Solo Link de Baja', subintent: 'link_baja' },
  { label: '↩️ Pedido recibido + Devolución', subintent: 'pedido_recibido_devolucion' },
  { label: '🛑 Cancelar en Almacén', subintent: 'cancelar_antes_de_salir' },
  { label: '💳 Rechazado + Reembolso', subintent: 'pedido_rechazado_reembolso' },
  { label: '⏳ Retraso: Preparación', subintent: 'retraso_preparacion' },
  { label: '🚚 Retraso: En reparto', subintent: 'retraso_en_reparto' },
  { label: '✅ Confirmación de Baja', subintent: 'suscripcion_cancelada_confirmacion' },
];
function humanFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

function MessageAttachments({ attachments }: { attachments: ThreadMessageAttachment[] }) {
  if (!attachments.length) return null;
  return (
    <div className="bubble-attachments">
      {attachments.map((attachment) => (
        <span className="attachment-chip" key={attachment.id}>
          <span aria-hidden="true">{'\u{1F4CE}'}</span>
          <span className="attachment-name">{attachment.filename}</span>
          <span className="attachment-size">({humanFileSize(attachment.sizeBytes)})</span>
          <a href={`/api/attachments/${attachment.id}`} target="_blank" rel="noreferrer">
            Ver
          </a>
          <a href={`/api/attachments/${attachment.id}?download=1`}>Descargar</a>
        </span>
      ))}
    </div>
  );
}

function AttachmentComposerBar({
  attachments,
  disabled,
  onAddFiles,
  onRemove
}: {
  attachments: StagedAttachment[];
  disabled: boolean;
  onAddFiles: (files: FileList) => void;
  onRemove: (id: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="composer-attachments">
      <input
        ref={inputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.files?.length) onAddFiles(event.target.files);
          event.target.value = '';
        }}
      />
      <button
        type="button"
        className="attach-button"
        title="Adjuntar archivo"
        aria-label="Adjuntar archivo"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <span aria-hidden="true">{'\u{1F4CE}'}</span>
      </button>
      {attachments.map((attachment) => (
        <span className={`attachment-chip staged ${attachment.status}`} key={attachment.id}>
          {attachment.status === 'uploading' ? <span aria-hidden="true">&hellip;</span> : null}
          {attachment.status === 'error' ? <span aria-hidden="true">{'\u26A0'}</span> : null}
          <span className="attachment-name">{attachment.filename}</span>
          <span className="attachment-size">({humanFileSize(attachment.sizeBytes)})</span>
          <button
            type="button"
            aria-label={`Quitar adjunto ${attachment.filename}`}
            onClick={() => onRemove(attachment.id)}
          >
            &times;
          </button>
        </span>
      ))}
    </div>
  );
}

function ThreadPane({
  anchorTicketId,
  composerMode,
  customerEmail,
  customerName,
  customerProfile,
  dirty,
  draft,
  loading,
  messages,
  onBack,
  onDraftChange,
  onSubmitFollowUp,
  onSubmitReview,
  onRestoreTicket,
  onSetFolder,
  pendingTicketId,
  selectedTicket,
  submitting,
  stagedAttachments,
  canAttach,
  onAddAttachmentFiles,
  onRemoveAttachment
}: {
  anchorTicketId: string | null;
  composerMode: ThreadResponse['composerMode'];
  customerEmail: string | null;
  customerName: string | null;
  customerProfile: CustomerProfileView;
  dirty: boolean;
  draft: string;
  loading: boolean;
  messages: ThreadMessage[];
  onBack: () => void;
  onDraftChange: (value: string) => void;
  onSubmitFollowUp: () => void;
  onSubmitReview: (action: SubmitAction, ticketId?: string) => void;
  onRestoreTicket: (ticketId: string) => void;
  onSetFolder: (ticketId: string, folder: ManualFolderId | null) => void;
  pendingTicketId: string | null;
  selectedTicket: Ticket | null;
  submitting: string | null;
  stagedAttachments: StagedAttachment[];
  canAttach: boolean;
  onAddAttachmentFiles: (files: FileList) => void;
  onRemoveAttachment: (id: string) => void;
}) {
  const [expandedDiffs, setExpandedDiffs] = useState<Set<string>>(() => new Set());
  const [loadingCta, setLoadingCta] = useState<string | null>(null);

  const toggleReplyDiff = (messageId: string) => {
    setExpandedDiffs((current) => {
      const next = new Set(current);
      if (next.has(messageId)) {
        next.delete(messageId);
      } else {
        next.add(messageId);
      }
      return next;
    });
  };

  const applyCtaReply = async (cta: { label: string; subintent: string }) => {
    if (draft.trim()) {
      const confirmed = window.confirm('Esto sustituira el texto actual del borrador. ¿Continuar?');
      if (!confirmed) return;
    }
    setLoadingCta(cta.subintent);
    try {
      const response = await fetch(`/api/approved-replies/by-subintent?subintent=${encodeURIComponent(cta.subintent)}`);
      const data = await response.json().catch(() => null);
      if (data?.ok && data.approvedResponse) {
        onDraftChange(data.approvedResponse);
      } else {
        window.alert('Todavia no hay una respuesta aprobada guardada para esta plantilla.');
      }
    } catch {
      window.alert('No se pudo cargar la respuesta aprobada. Intentalo de nuevo.');
    } finally {
      setLoadingCta(null);
    }
  };

  if (!customerEmail) {
    return (
      <section className="review-pane">
        <div className="empty-state">Selecciona un correo para ver la conversacion.</div>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="review-pane">
        <div className="empty-state">Cargando conversacion...</div>
      </section>
    );
  }

  if (!messages.length) {
    return (
      <section className="review-pane">
        <div className="empty-state">Sin mensajes para este cliente.</div>
      </section>
    );
  }

  const canReview = composerMode === 'review_ticket' && pendingTicketId !== null;
  const canFollowUp = composerMode === 'follow_up' && anchorTicketId !== null;

  return (
    <section className="review-pane conv-pane">
      <button className="mobile-back-btn" type="button" onClick={onBack}>
        &larr; Volver
      </button>

      {selectedTicket?.sendError ? (
        <div className="send-error">
          <strong>Ultimo error de envio</strong>
          <span>{selectedTicket.sendError}</span>
        </div>
      ) : null}

      {selectedTicket?.status === 'discarded' ? (
        <div className="restore-ticket-strip">
          <span>Ticket descartado</span>
          <button
            className="secondary-action"
            disabled={submitting !== null}
            onClick={() => onRestoreTicket(selectedTicket.id)}
            type="button"
          >
            {submitting === 'restore' ? 'Restaurando...' : 'Volver a revisar'}
          </button>
        </div>
      ) : null}

      {selectedTicket ? (
        <div className="folder-move-strip">
          <span>Carpeta de seguimiento</span>
          <select
            value={selectedTicket.manualFolder || ''}
            disabled={submitting === 'folder'}
            onChange={(event) => {
              const { value } = event.target;
              onSetFolder(selectedTicket.id, value ? (value as ManualFolderId) : null);
            }}
          >
            <option value="">Sin carpeta</option>
            {manualFolderDefinitions.map((folderDef) => (
              <option key={folderDef.id} value={folderDef.id}>
                {folderDef.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

<div className="conv-thread">
        {messages.map((message) => {
          const isInbound = message.direction === 'inbound';
          const canShowReplyDiff =
            !isInbound &&
            selectedTicket?.id === message.ticketId &&
            selectedTicket.status === 'edited_sent' &&
            Boolean(selectedTicket.aiReply) &&
            isReplyEdited(selectedTicket.finalReply || '', selectedTicket.aiReply);
          const isReplyDiffOpen = expandedDiffs.has(message.id);

          return (
            <div
              className={`thread-turn ${isInbound ? 'from-client' : 'from-admin'}`}
              key={message.id}
            >
              <div className={`thread-bubble ${isInbound ? 'bubble-client' : 'bubble-admin sent'}`}>
                <div className="bubble-header">
                  {isInbound ? (
                    <CustomerBubbleMeta
                      at={message.at}
                      customerEmail={customerEmail}
                      customerName={customerName}
                      profile={customerProfile}
                      status={message.status}
                    />
                  ) : (
                    <span className="bubble-who">
                      Susana - {formatDate(message.at)}
                      {message.status ? <> - <StatusBadge status={message.status} /></> : null}
                      {message.source === 'webmail' ? <> - Webmail</> : null}
                    </span>
                  )}
                  <CopyButton text={message.text} />
                </div>
                {message.subject && message.subject !== '(sin asunto)' ? (
                  <p className="bubble-subject">{message.subject}</p>
                ) : null}
                <p className="bubble-text">{message.text}</p>
                <MessageAttachments attachments={message.attachments} />
                {message.tags.length ? (
                  <div className="bubble-tags">
                    <TagBadges tags={message.tags} />
                  </div>
                ) : null}
                {canShowReplyDiff ? (
                  <>
                    <button
                      aria-expanded={isReplyDiffOpen}
                      className="reply-diff-toggle"
                      type="button"
                      onClick={() => toggleReplyDiff(message.id)}
                    >
                      {isReplyDiffOpen ? 'Ocultar mensaje IA' : 'Ver mensaje original de IA'}
                      <span aria-hidden="true">{isReplyDiffOpen ? '^' : 'v'}</span>
                    </button>
                    {isReplyDiffOpen ? <ReplyDiffView iaDraft={selectedTicket.aiReply} /> : null}
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <section className="thread-composer">
        <div className="cta-quick-reply-bar">
          {CTA_BUTTONS.map((cta) => (
            <button
              key={cta.subintent}
              type="button"
              className="cta-quick-reply-button"
              disabled={loadingCta === cta.subintent}
              onClick={() => applyCtaReply(cta)}
            >
              {loadingCta === cta.subintent ? 'Cargando...' : cta.label}
            </button>
          ))}
        </div>
        <AttachmentComposerBar
          attachments={stagedAttachments}
          disabled={(!canReview && !canFollowUp) || !canAttach}
          onAddFiles={onAddAttachmentFiles}
          onRemove={onRemoveAttachment}
        />
        <div className="composer-input-wrap">
          <textarea
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            disabled={!canReview && !canFollowUp}
            placeholder={
              canReview
                ? 'Editar respuesta antes de enviar'
                : 'Escribe un nuevo mensaje para este cliente'
            }
          />
          <button
            className="composer-send-button"
            type="button"
            disabled={
              (canReview
                ? !draft.trim() || submitting !== null
                : !canFollowUp || !draft.trim() || submitting !== null) ||
              stagedAttachments.some((attachment) => attachment.status === 'uploading')
            }
            aria-label={canReview ? 'Enviar respuesta' : 'Enviar mensaje'}
            title={canReview ? 'Enviar respuesta' : 'Enviar mensaje'}
            onClick={() =>
              canReview ? onSubmitReview('send', pendingTicketId || undefined) : onSubmitFollowUp()
            }
          >
            <span aria-hidden="true" />
          </button>
        </div>
      </section>
    </section>
  );
}

function ConversationPane({
  customerEmail,
  tickets,
  loading,
  draft,
  dirty,
  selectedId,
  onBack,
  onDraftChange,
  onSelectTicket,
  onSubmit,
  submitting
}: {
  customerEmail: string | null;
  tickets: Ticket[];
  loading: boolean;
  draft: string;
  dirty: boolean;
  selectedId: string | null;
  onBack: () => void;
  onDraftChange: (value: string) => void;
  onSelectTicket: (id: string, defaultDraft: string) => void;
  onSubmit: (action: SubmitAction, ticketId?: string) => void;
  submitting: string | null;
}) {
  const [expandedDiffs, setExpandedDiffs] = useState<Set<string>>(() => new Set());

  const toggleReplyDiff = (ticketId: string) => {
    setExpandedDiffs((current) => {
      const next = new Set(current);
      if (next.has(ticketId)) {
        next.delete(ticketId);
      } else {
        next.add(ticketId);
      }
      return next;
    });
  };

  if (!customerEmail) {
    return (
      <section className="review-pane">
        <div className="empty-state">Selecciona un cliente para ver la conversación.</div>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="review-pane">
        <div className="empty-state">Cargando conversación...</div>
      </section>
    );
  }

  if (!tickets.length) {
    return (
      <section className="review-pane">
        <div className="empty-state">Sin mensajes para este cliente.</div>
      </section>
    );
  }

  const customerName = tickets[0]?.customerName || customerEmail;

  return (
    <section className="review-pane conv-pane">
      <button className="mobile-back-btn" type="button" onClick={onBack}>
        ← Volver
      </button>
      <div className="review-header">
        <div>
          <p className="eyebrow">Conversación completa</p>
          <h2>{customerName}</h2>
          <p className="conv-email">{customerEmail}</p>
        </div>
      </div>

      <div className="conv-thread">
        {tickets.map((ticket) => {
          const isPending = REVIEWABLE.includes(ticket.status);
          const isSent = ['approved_sent', 'edited_sent'].includes(ticket.status);
          const isDiscarded = ticket.status === 'discarded';
          const isManual = ticket.status === 'manual';
          const isSelectedForEdit = ticket.id === selectedId;

          const adminText = isSent
            ? (ticket.finalReply || ticket.aiReply || '')
            : (ticket.aiReply || '');
          const canShowReplyDiff =
            ticket.status === 'edited_sent' &&
            Boolean(ticket.aiReply) &&
            isReplyEdited(ticket.finalReply || '', ticket.aiReply);
          const isReplyDiffOpen = expandedDiffs.has(ticket.id);

          return (
            <div className="thread-turn" key={ticket.id}>
              {/* Client message */}
              <div className="thread-bubble bubble-client">
                <div className="bubble-header">
                  <span className="bubble-who">👤 {formatDate(ticket.receivedAt)}</span>
                  <CopyButton text={ticket.originalText} />
                </div>
                {ticket.subject && ticket.subject !== '(sin asunto)' ? (
                  <p className="bubble-subject">{ticket.subject}</p>
                ) : null}
                <p className="bubble-text">{ticket.originalText}</p>
                {ticket.tags.length || ticket.templateLabel || ticket.category || ticket.intent ? (
                  <div className="bubble-tags">
                    <TagBadges tags={ticket.tags} />
                    {ticket.templateLabel ? <em>{ticket.templateLabel.label}</em> : null}
                    {ticket.category ? <em>{ticket.category}</em> : null}
                    {ticket.intent ? <em>{ticket.intent}</em> : null}
                  </div>
                ) : null}
              </div>

              {/* Admin response */}
              {isDiscarded || isManual ? (
                <div className="thread-bubble bubble-discarded">
                  <span>{isDiscarded ? 'Ticket descartado' : 'Gestionado manualmente'}</span>
                </div>
              ) : isPending ? (
                <div
                  className={`thread-bubble bubble-admin ${isSelectedForEdit ? 'editing' : 'pending'}`}
                >
                  {ticket.escalationRecommended ? (
                    <div className="escalation-banner" style={{ marginBottom: 8 }}>
                      <span>⚡</span>
                      <div><strong>Requiere atención humana</strong></div>
                    </div>
                  ) : null}
                  <div className="bubble-header">
                    <span className="bubble-who">
                      🤖 Susana · <StatusBadge status={ticket.status} />
                    </span>
                    {ticket.aiReply ? <CopyButton text={ticket.aiReply} /> : null}
                  </div>
                  {isSelectedForEdit ? (
                    <div className="conv-editor">
                      <textarea
                        value={draft}
                        onChange={(e) => onDraftChange(e.target.value)}
                        placeholder="Editar respuesta antes de enviar"
                      />
                      <div className="action-bar">
                        <button
                          className="primary-action"
                          type="button"
                          disabled={!draft.trim() || submitting !== null}
                          onClick={() => onSubmit('send', ticket.id)}
                        >
                          {submitting === 'send' ? 'Enviando...' : 'Enviar'}
                        </button>
                        <button
                          className="danger-action"
                          type="button"
                          disabled={submitting !== null}
                          onClick={() => onSubmit('discard', ticket.id)}
                        >
                          Rechazar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {ticket.aiReply ? (
                        <p className="bubble-text">{ticket.aiReply}</p>
                      ) : (
                        <p className="bubble-text muted">Sin respuesta IA generada</p>
                      )}
                      <button
                        className="ghost-button"
                        style={{ marginTop: 8 }}
                        type="button"
                        onClick={() =>
                          onSelectTicket(
                            ticket.id,
                            ticket.finalReply || ticket.aiReply || ''
                          )
                        }
                      >
                        Revisar este ticket
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="thread-bubble bubble-admin sent">
                  <div className="bubble-header">
                    <span className="bubble-who">
                      ✅ Susana · {labelForStatus(ticket.status)}
                    </span>
                    {adminText ? <CopyButton text={adminText} /> : null}
                  </div>
                  <div className="bubble-tags">
                    {ticket.answeredSyncedAt ? <em>Respondido en webmail</em> : null}
                    {ticket.sentFolderSyncedAt ? <em>En enviados</em> : null}
                    {ticket.webmailSyncError ? <b>Sync webmail pendiente</b> : null}
                  </div>
                  <p className="bubble-text">{adminText || 'Sin texto registrado'}</p>
                  {canShowReplyDiff ? (
                    <>
                      <button
                        aria-expanded={isReplyDiffOpen}
                        className="reply-diff-toggle"
                        type="button"
                        onClick={() => toggleReplyDiff(ticket.id)}
                      >
                        {isReplyDiffOpen ? 'Ocultar mensaje IA' : 'Ver mensaje original de IA'}
                        <span aria-hidden="true">{isReplyDiffOpen ? '^' : 'v'}</span>
                      </button>
                      {isReplyDiffOpen ? <ReplyDiffView iaDraft={ticket.aiReply} /> : null}
                    </>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ReviewPane({
  draft,
  dirty,
  onBack,
  onDraftChange,
  onSubmit,
  submitting,
  ticket
}: {
  draft: string;
  dirty: boolean;
  onBack: () => void;
  onDraftChange: (value: string) => void;
  onSubmit: (action: SubmitAction, ticketId?: string) => void;
  submitting: string | null;
  ticket: Ticket | null;
}) {
  if (!ticket) {
    return (
      <section className="review-pane">
        <div className="empty-state">Selecciona un correo para revisarlo.</div>
      </section>
    );
  }

  const reviewable = ['new', 'ai_generated', 'pending_review', 'send_failed'].includes(
    ticket.status
  );

  return (
    <section className="review-pane">
      <button className="mobile-back-btn" type="button" onClick={onBack}>
        ← Volver
      </button>
      <div className="review-header">
        <div>
          <p className="eyebrow">Cuidar desde adentro - {ticket.customerEmail}</p>
          <h2>{ticket.subject}</h2>
        </div>
        <StatusBadge status={ticket.status} />
      </div>

      <div className="detail-strip compact-detail-strip">
        <span>{formatDate(ticket.receivedAt)}</span>
        {ticket.templateLabel ? <span>{ticket.templateLabel.label}</span> : null}
        {ticket.routeSourceLabel ? <span>{ticket.routeSourceLabel}</span> : null}
        {ticket.category ? <span>{ticket.category}</span> : null}
        {ticket.intent ? <span>{ticket.intent}</span> : null}
        <TagBadges tags={ticket.tags} />
        {ticket.seenSyncedAt ? (
          <span>Leido en webmail</span>
        ) : ticket.imapUid ? (
          <span>Lectura webmail pendiente</span>
        ) : null}
        {ticket.answeredSyncedAt ? <span>Respondido en webmail</span> : null}
        {ticket.sentFolderSyncedAt ? <span>Copia en enviados</span> : null}
        {ticket.webmailSyncError ? <strong>Sync webmail pendiente</strong> : null}
      </div>

      {ticket.escalationRecommended ? (
        <div className="escalation-banner">
          <span>⚡</span>
          <div>
            <strong>Este ticket requiere atención humana</strong>
            <p>Responde al cliente e informa al equipo de soporte.</p>
          </div>
        </div>
      ) : null}

      {ticket.sendError ? (
        <div className="send-error">
          <strong>Ultimo error de envio</strong>
          <span>{ticket.sendError}</span>
        </div>
      ) : null}

      <div className="review-grid">
        <article className="message-block">
          <div className="message-block-header">
            <h3>Correo original</h3>
            <CopyButton text={ticket.originalText} />
          </div>
          <div className="message-block-body">{ticket.originalText}</div>
        </article>
        <article className="message-block ai-block">
          <div className="message-block-header">
            <h3>Respuesta IA</h3>
            {ticket.aiReply ? <CopyButton text={ticket.aiReply} /> : null}
          </div>
          <div className="message-block-body">
            {ticket.aiReply || 'Este correo no tiene respuesta generada por IA.'}
          </div>
        </article>
      </div>

      <section className="editor-panel">
        <div className="editor-heading">
          <h3>Respuesta final</h3>
          {dirty ? <span>Cambios sin enviar</span> : <span>Lista para revisar</span>}
        </div>
        <textarea
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          disabled={!reviewable}
          placeholder="Escribe la respuesta final para el cliente"
        />
        <div className="action-bar">
          <button
            className="primary-action"
            type="button"
            disabled={!reviewable || !draft.trim() || submitting !== null}
            onClick={() => onSubmit('send')}
          >
            {submitting === 'send' ? 'Enviando...' : 'Enviar'}
          </button>
          <button
            className="danger-action"
            type="button"
            disabled={!reviewable || submitting !== null}
            onClick={() => onSubmit('discard')}
          >
            Rechazar
          </button>
        </div>
      </section>

      <details className="audit-panel">
        <summary>Auditoria</summary>
        {ticket.auditEvents.length ? (
          ticket.auditEvents.map((event) => (
            <div className="audit-row" key={event.id}>
              <span>{formatDate(event.createdAt)}</span>
              <strong>{event.eventType}</strong>
              <small>{event.userEmail || '-'}</small>
            </div>
          ))
        ) : (
          <p>No hay eventos registrados.</p>
        )}
      </details>
    </section>
  );
}

function CustomerBubbleMeta({
  at,
  customerEmail,
  customerName,
  profile,
  status
}: {
  at: string;
  customerEmail: string | null;
  customerName: string | null;
  profile: CustomerProfileView;
  status: TicketStatus | null;
}) {
  const hasOrders = profile.orderCount > 0 && profile.recentOrders.length > 0;
  return (
    <span className="bubble-who customer-bubble-meta">
      <span>{customerName || 'Cliente'}</span>
      {customerEmail ? (
        <>
          <span aria-hidden="true">-</span>
          <span>{customerEmail}</span>
        </>
      ) : null}
      <span aria-hidden="true">-</span>
      <time>{formatDate(at)}</time>
      {status ? (
        <>
          <span aria-hidden="true">-</span>
          <StatusBadge status={status} />
        </>
      ) : null}
      {hasOrders ? (
        <>
          <span aria-hidden="true">-</span>
          <span className="order-tooltip-wrap">
            <button
              aria-label={`${formatOrderCountLabel(profile.orderCount)}. Ver ultimos pedidos`}
              className="order-count-trigger"
              type="button"
            >
              {formatOrderCountLabel(profile.orderCount)}
            </button>
            <span className="order-tooltip" role="tooltip">
              {profile.recentOrders.map((order) => (
                <span className="order-tooltip-line" key={order.id || order.orderNumber}>
                  {formatCustomerOrderLine(order)}
                </span>
              ))}
            </span>
          </span>
        </>
      ) : null}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button className="copy-btn" type="button" onClick={copy} title="Copiar al portapapeles">
      {copied ? '✓ Copiado' : 'Copiar'}
    </button>
  );
}

function TagBadges({ tags }: { tags: TicketTag[] }) {
  if (!tags.length) return null;
  return (
    <>
      {tags.map((tag) => (
        <em className={`ticket-tag tag-${tag.tone}`} key={tag.id}>
          {tag.label}
        </em>
      ))}
    </>
  );
}

function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span className={`status-badge tone-${statusTone[status]}`}>{labelForStatus(status)}</span>
  );
}

function isSentExportPayload(value: unknown): value is SentExportPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Partial<SentExportPayload>;
  return (
    payload.scope === 'all_sent' &&
    typeof payload.count === 'number' &&
    Array.isArray(payload.messages)
  );
}

function readExportError(value: unknown) {
  if (!value || typeof value !== 'object') return 'No se pudo descargar el historico de enviados.';
  const maybeError = (value as { error?: unknown }).error;
  return typeof maybeError === 'string' && maybeError.trim()
    ? maybeError
    : 'No se pudo descargar el historico de enviados.';
}

function downloadJsonPayload(payload: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Madrid'
  }).format(new Date(value));
}

function formatRelative(value: Date) {
  const seconds = Math.max(0, Math.round((Date.now() - value.getTime()) / 1000));
  if (seconds < 5) return 'ahora';
  if (seconds < 60) return `hace ${seconds} s`;
  return `hace ${Math.round(seconds / 60)} min`;
}

function preview(value: string) {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > 130 ? `${normalized.slice(0, 130)}...` : normalized;
}

function fixMojibake(str: string | null): string | null {
  if (!str) return str;
  try {
    const td = new TextDecoder('utf-8', { fatal: true });
    return td.decode(new Uint8Array(str.split('').map(c => c.charCodeAt(0))));
  } catch {
    return str;
  }
}

function fixTicket(t: Ticket): Ticket {
  return {
    ...t,
    customerName: fixMojibake(t.customerName),
    subject: fixMojibake(t.subject) || '',
    originalText: fixMojibake(t.originalText) || '',
    aiReply: fixMojibake(t.aiReply) || '',
    finalReply: fixMojibake(t.finalReply) || '',
    routedTemplateId: t.routedTemplateId || null,
    routeSource: t.routeSource || null,
    templateLabel: t.templateLabel
      ? {
          label: fixMojibake(t.templateLabel.label) || t.templateLabel.label,
          family: t.templateLabel.family
        }
      : null,
    routeSourceLabel: fixMojibake(t.routeSourceLabel) || null,
    category: fixMojibake(t.category),
    intent: fixMojibake(t.intent),
    tags: t.tags || []
  };
}

function fixThreadMessage(message: ThreadMessage): ThreadMessage {
  return {
    ...message,
    customerName: fixMojibake(message.customerName),
    subject: fixMojibake(message.subject) || '',
    text: fixMojibake(message.text) || '',
    tags: message.tags || [],
    attachments: message.attachments || []
  };
}

function fixCustomerProfile(profile?: CustomerProfileView | null): CustomerProfileView {
  if (!profile) return EMPTY_CUSTOMER_PROFILE;
  return {
    email: profile.email || '',
    orderCount: Number(profile.orderCount || 0),
    recentOrders: Array.isArray(profile.recentOrders)
      ? profile.recentOrders.map((order) => ({
          id: String(order.id || ''),
          platform: String(order.platform || ''),
          orderNumber: String(order.orderNumber || ''),
          processedAt: String(order.processedAt || ''),
          totalPrice: String(order.totalPrice || '0'),
          currency: String(order.currency || 'EUR'),
          financialStatus: String(order.financialStatus || ''),
          fulfillmentStatus: order.fulfillmentStatus ? String(order.fulfillmentStatus) : null,
          cancelledAt: order.cancelledAt ? String(order.cancelledAt) : null,
          channel: order.channel ? String(order.channel) : null,
          isSubscriptionOrder: Boolean(order.isSubscriptionOrder),
          subscriptionEvidence: Array.isArray(order.subscriptionEvidence)
            ? order.subscriptionEvidence.map(String)
            : []
        }))
      : []
  };
}
