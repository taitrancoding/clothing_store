import type { UserRole } from '../../generated/prisma';
import type { AuthSessionConfig } from './auth.config';

const PRIVILEGED_ROLES: readonly UserRole[] = ['ADMIN', 'MANAGER', 'SELLER'];

export function hasPrivilegedRole(roles: readonly UserRole[]): boolean {
  return roles.some((role) => PRIVILEGED_ROLES.includes(role));
}

export function sessionMaxAgeSeconds(
  roles: readonly UserRole[],
  config: AuthSessionConfig,
): number {
  return hasPrivilegedRole(roles)
    ? config.maxAgePrivilegedSeconds
    : config.maxAgeUserSeconds;
}

export function sessionExpiresAt(
  now: Date,
  roles: readonly UserRole[],
  config: AuthSessionConfig,
): Date {
  return new Date(now.getTime() + sessionMaxAgeSeconds(roles, config) * 1000);
}

// Cấp thời gian sống của refresh token theo cái session
export function refreshTokenExpiresAt(
  now: Date,
  sessionExpiresAtValue: Date,
  refreshTtlSeconds: number,
): Date {
  const sliding = now.getTime() + refreshTtlSeconds * 1000;
  return new Date(Math.min(sliding, sessionExpiresAtValue.getTime()));
}

export interface EvictableSession {
  id: string;
  lastUsedAt: Date;
}

export function selectSessionsToEvict(
  activeSessions: readonly EvictableSession[],
  maxActive: number,
): string[] {
  const excess = activeSessions.length - maxActive + 1;
  if (excess <= 0) {
    return [];
  }
  return [...activeSessions]
    .sort((a, b) => {
      const byTime = a.lastUsedAt.getTime() - b.lastUsedAt.getTime();
      if (byTime !== 0) {
        return byTime;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, excess)
    .map((session) => session.id);
}
