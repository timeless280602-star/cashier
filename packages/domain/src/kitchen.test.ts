import { describe, expect, it } from 'vitest';
import { canMoveItem, deriveFulfillment, routeStation, ticketAge } from './kitchen';

describe('kitchen rules', () => {
  it('an order is Ready only when every live item is ready', () => {
    expect(deriveFulfillment(['pending', 'pending'])).toBe('pending');
    expect(deriveFulfillment(['preparing', 'pending'])).toBe('preparing');
    expect(deriveFulfillment(['ready', 'pending'])).toBe('preparing');
    expect(deriveFulfillment(['ready', 'ready'])).toBe('ready');
    expect(deriveFulfillment(['ready', 'cancelled'])).toBe('ready');
    expect(deriveFulfillment(['cancelled'])).toBe('pending');
  });
  it('items move forward one step, can be bumped straight to ready, and recalled from ready', () => {
    expect(canMoveItem('pending', 'preparing')).toBe(true);
    expect(canMoveItem('pending', 'ready')).toBe(true);
    expect(canMoveItem('ready', 'preparing')).toBe(true);
    expect(canMoveItem('ready', 'pending')).toBe(false);
    expect(canMoveItem('cancelled', 'preparing')).toBe(false);
  });
  it('routes by category, then the default station', () => {
    const routes = new Map([['kopi', 'bar']]);
    expect(routeStation({ categoryId: 'kopi' }, routes, 'kitchen')).toBe('bar');
    expect(routeStation({ categoryId: 'nasi' }, routes, 'kitchen')).toBe('kitchen');
    expect(routeStation({ categoryId: null }, routes, null)).toBeNull();
  });
  it('ages tickets', () => {
    const now = new Date('2026-12-09T10:20:00Z');
    expect(ticketAge('2026-12-09T10:15:00Z', now)).toEqual({ minutes: 5, level: 'fresh' });
    expect(ticketAge('2026-12-09T10:10:00Z', now).level).toBe('warn');
    expect(ticketAge('2026-12-09T10:00:00Z', now).level).toBe('late');
  });
});
