import type { Tx } from '@tenant-os/db';
import { notFound } from '../../common/errors';

/**
 * The outlet as this tenant sees it (RLS hides other businesses' outlets). An owner's scope is
 * "every outlet", so an id from another business passes the scope check and must be caught here,
 * otherwise reads answer 200 with nothing in them and writes fail on a foreign key.
 */
export async function requireOutlet(tx: Tx, id: string) {
  const o = await tx.outlet.findUnique({ where: { id }, select: { id: true, timezone: true, status: true } });
  if (!o) throw notFound('Outlet');
  return o;
}
