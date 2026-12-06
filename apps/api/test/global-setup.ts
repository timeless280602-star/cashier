import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { TEST_DB, TEST_ENV } from './env';

/**
 * Recreates the test database from scratch for every run: create roles (if missing), create DB,
 * apply every migration as tos_owner, then seed plans + platform admin with the real seed script.
 */
export default async function setup() {
  const admin = new Client({ connectionString: TEST_ENV.TEST_DATABASE_ADMIN_URL });
  await admin.connect();
  const pw = (role: string, envName: string, dflt: string) => process.env[envName] ?? dflt;
  for (const [role, env, d, extra] of [
    ['tos_owner', 'TOS_OWNER_PASSWORD', 'owner_dev', ''],
    ['tos_app', 'TOS_APP_PASSWORD', 'app_dev', 'NOBYPASSRLS'],
    ['tos_system', 'TOS_SYSTEM_PASSWORD', 'system_dev', 'BYPASSRLS'],
  ] as const) {
    const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (!exists.rowCount) await admin.query(`CREATE ROLE ${role} LOGIN ${extra} PASSWORD '${pw(role, env, d).replace(/'/g, "''")}'`);
  }
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB} OWNER tos_owner`);
  await admin.end();
  const dbAdmin = new Client({ connectionString: TEST_ENV.TEST_DATABASE_ADMIN_URL.replace(/\/[^/]+$/, `/${TEST_DB}`) });
  await dbAdmin.connect();
  await dbAdmin.query('ALTER SCHEMA public OWNER TO tos_owner; GRANT USAGE ON SCHEMA public TO tos_app, tos_system;');
  await dbAdmin.end();

  const dbPkg = path.resolve(__dirname, '../../../packages/db');
  const env = { ...process.env, ...TEST_ENV };
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: dbPkg, env, stdio: 'pipe' });
  execFileSync('node', ['dist/seed.js'], { cwd: dbPkg, env, stdio: 'pipe' });
}
