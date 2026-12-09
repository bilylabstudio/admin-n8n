// Carpetas de seguimiento manual: una etiqueta que un agente pone a mano en
// un ticket para encontrarlo luego (p. ej. "esperando a Tipsa" o "escalado"),
// sin tocar su `status` real ni su bandeja (Por revisar / Enviados / ...).
//
// Se guarda en Ticket.manualFolder como texto libre validado aqui (no como
// enum de base de datos) para poder anadir carpetas nuevas mas adelante sin
// otra migracion.
export const manualFolderDefinitions = [
  { id: 'escalados', label: 'Escalados' },
  { id: 'pendientes', label: 'Pendientes (terceros)' }
] as const;

export type ManualFolderId = (typeof manualFolderDefinitions)[number]['id'];

export function isManualFolderId(value: string): value is ManualFolderId {
  return manualFolderDefinitions.some((folder) => folder.id === value);
}

export function labelForManualFolder(id: string | null | undefined): string | null {
  if (!id) return null;
  return manualFolderDefinitions.find((folder) => folder.id === id)?.label ?? null;
}
