// Logica pura (sin BD) para la paginacion del inbox y la busqueda por numero
// de pedido. Separado de route.ts para poder testearlo sin levantar Postgres.
//
// Regla de orden pedida por el cliente (dic-2026): las bandejas de trabajo
// ("recibidos": Por revisar, Error de envio, Sin respuesta IA, Generado por
// IA, Manual, Descartados, y las carpetas de seguimiento manual) se recorren
// de MENOS reciente a MAS reciente (FIFO, como ya era). La bandeja "Enviados"
// se recorre al reves: de MAS reciente a MENOS reciente, porque lo que
// interesa ahi es ver lo ultimo que se ha contestado, no lo mas antiguo.
import type { InboxGroup } from './status';

export type SortDirection = 'asc' | 'desc';

const DESCENDING_GROUPS: InboxGroup[] = ['sent'];

/**
 * Direccion de orden por defecto para una bandeja o carpeta dada.
 * `group` se ignora cuando hay una carpeta de seguimiento manual activa
 * (las carpetas siempre son "recibidos": ascendente, FIFO), y tambien se
 * ignora en modo busqueda por pedido (ver `ORDER_SEARCH_DIRECTION`).
 */
export function sortDirectionForGroup(group: InboxGroup, hasManualFolder: boolean): SortDirection {
  if (hasManualFolder) return 'asc';
  return DESCENDING_GROUPS.includes(group) ? 'desc' : 'asc';
}

// La busqueda por pedido muestra el historial del cliente: lo mas reciente
// primero, para ver el estado actual de la conversacion de un vistazo.
export const ORDER_SEARCH_DIRECTION: SortDirection = 'desc';

export type OrderRange = { from: number; to: number };

/**
 * Limpia y valida un rango de numero de pedido tal como llega de los campos
 * "Desde" / "Hasta" del panel. Acepta que solo venga uno de los dos (usa el
 * mismo valor para ambos extremos), ignora valores no numericos, y
 * intercambia from/to si llegan al reves. Devuelve null si no hay nada
 * valido que buscar.
 */
export function parseOrderRange(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined
): OrderRange | null {
  const clean = (value: string | null | undefined): number | null => {
    if (!value) return null;
    const digits = String(value).replace(/\D/g, '');
    if (!digits) return null;
    const parsed = Number.parseInt(digits, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const from = clean(fromRaw);
  const to = clean(toRaw);

  if (from === null && to === null) return null;
  if (from !== null && to === null) return { from, to: from };
  if (from === null && to !== null) return { from: to, to };

  // from y to no son null aqui (TS no lo infiere por el early-return de arriba)
  const a = from as number;
  const b = to as number;
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 100;

export function clampPageSize(value: number | string | null | undefined): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n) || n === null || n === undefined) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(Math.trunc(n as number), 1), MAX_PAGE_SIZE);
}
