import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, ROLE_TEMPLATES, coversPermissions, isPermission } from './permissions';
import { invitationCreateSchema, registerSchema, roleCreateSchema } from './schemas';

describe('permissions', () => {
  it('owner template holds every permission', () => {
    const owner = ROLE_TEMPLATES.find((r) => r.key === 'owner')!;
    expect(new Set(owner.permissions)).toEqual(new Set(ALL_PERMISSIONS));
  });
  it('every template uses only known permissions', () => {
    for (const r of ROLE_TEMPLATES) for (const p of r.permissions) expect(isPermission(p)).toBe(true);
  });
  it('coversPermissions detects escalation', () => {
    expect(coversPermissions(['member.read'], ['member.read'])).toBe(true);
    expect(coversPermissions(['member.read'], ['member.read', 'role.manage'])).toBe(false);
    expect(coversPermissions([], [])).toBe(true);
  });
});

describe('schemas', () => {
  it('normalises email and enforces password strength', () => {
    const ok = registerSchema.parse({ name: 'Rina', email: ' Rina@Example.COM ', password: 'kopisusu123', businessName: 'Kopi' });
    expect(ok.email).toBe('rina@example.com');
    expect(registerSchema.safeParse({ name: 'Rina', email: 'a@b.co', password: 'short', businessName: 'Kopi' }).success).toBe(false);
    expect(registerSchema.safeParse({ name: 'Rina', email: 'a@b.co', password: 'onlyletterslong', businessName: 'Kopi' }).success).toBe(false);
  });
  it('rejects unknown permissions and dedupes', () => {
    expect(roleCreateSchema.safeParse({ name: 'X Role', permissions: ['root.everything'] }).success).toBe(false);
    expect(roleCreateSchema.parse({ name: 'X Role', permissions: ['pos.access', 'pos.access'] }).permissions).toEqual(['pos.access']);
  });
  it('invitation needs an outlet scope', () => {
    const base = { email: 'a@b.co', roleId: '6f1c1c34-6d6a-4a51-9a39-6a4f1f3b8a10' };
    expect(invitationCreateSchema.safeParse(base).success).toBe(false);
    expect(invitationCreateSchema.safeParse({ ...base, allOutlets: true }).success).toBe(true);
  });
});
