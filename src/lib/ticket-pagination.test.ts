import { describe, expect, it } from 'vitest';
import {
  clampPageSize,
  ORDER_SEARCH_DIRECTION,
  parseOrderRange,
  sortDirectionForGroup
} from './ticket-pagination';

describe('sortDirectionForGroup', () => {
  it('ordena "Enviados" de mas reciente a menos reciente', () => {
    expect(sortDirectionForGroup('sent', false)).toBe('desc');
  });

  it('ordena el resto de bandejas de trabajo de menos reciente a mas reciente', () => {
    expect(sortDirectionForGroup('pending_review', false)).toBe('asc');
    expect(sortDirectionForGroup('send_failed', false)).toBe('asc');
    expect(sortDirectionForGroup('new', false)).toBe('asc');
    expect(sortDirectionForGroup('ai_generated', false)).toBe('asc');
    expect(sortDirectionForGroup('manual', false)).toBe('asc');
    expect(sortDirectionForGroup('discarded', false)).toBe('asc');
  });

  it('una carpeta de seguimiento manual siempre es ascendente, incluso si el grupo de base es "sent"', () => {
    expect(sortDirectionForGroup('sent', true)).toBe('asc');
    expect(sortDirectionForGroup('pending_review', true)).toBe('asc');
  });
});

describe('ORDER_SEARCH_DIRECTION', () => {
  it('la busqueda por pedido muestra lo mas reciente primero', () => {
    expect(ORDER_SEARCH_DIRECTION).toBe('desc');
  });
});

describe('parseOrderRange', () => {
  it('devuelve null si no hay nada que buscar', () => {
    expect(parseOrderRange(null, null)).toBeNull();
    expect(parseOrderRange('', '')).toBeNull();
    expect(parseOrderRange('abc', undefined)).toBeNull();
  });

  it('usa el mismo valor en ambos extremos si solo viene uno', () => {
    expect(parseOrderRange('82859', null)).toEqual({ from: 82859, to: 82859 });
    expect(parseOrderRange(null, '82859')).toEqual({ from: 82859, to: 82859 });
  });

  it('limpia prefijos como "#" y espacios', () => {
    expect(parseOrderRange('#82859', '#90000')).toEqual({ from: 82859, to: 90000 });
  });

  it('intercambia from/to si llegan al reves', () => {
    expect(parseOrderRange('90000', '82859')).toEqual({ from: 82859, to: 90000 });
  });

  it('nunca compara como texto (82859 no es menor que 60000 alfabeticamente, pero si numericamente al reves)', () => {
    // Si se comparase como string, "60000" < "82859" seria cierto por casualidad,
    // pero "9" < "60000" como string fallaria; forzamos un caso que delataria
    // una comparacion lexicografica.
    expect(parseOrderRange('9', '60000')).toEqual({ from: 9, to: 60000 });
    expect(parseOrderRange('60000', '9')).toEqual({ from: 9, to: 60000 });
  });
});

describe('clampPageSize', () => {
  it('usa 100 por defecto si no llega nada valido', () => {
    expect(clampPageSize(undefined)).toBe(100);
    expect(clampPageSize(null)).toBe(100);
    expect(clampPageSize('no-es-un-numero')).toBe(100);
  });

  it('respeta un valor valido dentro de rango', () => {
    expect(clampPageSize(50)).toBe(50);
    expect(clampPageSize('50')).toBe(50);
  });

  it('limita entre 1 y 200', () => {
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(-5)).toBe(1);
    expect(clampPageSize(500)).toBe(200);
  });
});
