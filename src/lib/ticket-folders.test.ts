import { describe, expect, it } from 'vitest';
import { isManualFolderId, labelForManualFolder, manualFolderDefinitions } from './ticket-folders';

describe('ticket-folders', () => {
  it('defines the escalados and pendientes folders', () => {
    expect(manualFolderDefinitions.map((folder) => folder.id)).toEqual(['escalados', 'pendientes']);
  });

  it('isManualFolderId accepts only known folder ids', () => {
    expect(isManualFolderId('escalados')).toBe(true);
    expect(isManualFolderId('pendientes')).toBe(true);
    expect(isManualFolderId('otra-cosa')).toBe(false);
    expect(isManualFolderId('')).toBe(false);
  });

  it('labelForManualFolder returns the human label, or null when unset/unknown', () => {
    expect(labelForManualFolder('escalados')).toBe('Escalados');
    expect(labelForManualFolder('pendientes')).toBe('Pendientes (terceros)');
    expect(labelForManualFolder(null)).toBeNull();
    expect(labelForManualFolder(undefined)).toBeNull();
    expect(labelForManualFolder('no-existe')).toBeNull();
  });
});
