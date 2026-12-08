export type Role = 'admin' | 'customs' | 'logistics' | 'finance';

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  customs: 'Customs Officer',
  logistics: 'Logistics Officer',
  finance: 'Finance',
};

/**
 * Who may do what. Every role can view the PO/SO queues, clearances and dashboard.
 * Change the arrays here to adjust access; the web app reads the same matrix from /api/auth/me.
 */
export const PERMISSIONS = {
  'upload:create': ['admin', 'logistics'],
  'shipment:update': ['admin', 'logistics'],
  'documents:upload': ['admin', 'logistics', 'customs'],
  'clearance:create': ['admin', 'logistics', 'customs'],
  'clearance:record': ['admin', 'customs'],
  'clearance:complete': ['admin', 'customs'],
  'export:record': ['admin', 'customs', 'logistics'],
  'export:complete': ['admin', 'customs', 'logistics'],
  'reports:view': ['admin', 'finance'],
  'settings:manage': ['admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export function permissionsFor(role: Role): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));
}
