import { loadRoles } from './approvals.js';
import type { AppContext } from './context.js';

const YES_MS = 5 * 60_000;
const NO_MS = 60_000;
const cache = new WeakMap<AppContext, { team: string; denied?: string; until: number }>();

async function check(ctx: AppContext, team: string): Promise<string | undefined> {
  if (team === '*') return undefined;
  const [org, slug] = team.split('/');
  if (!org || !slug) return `processOwnerTeam in roles.yaml is "${team}"; write it as org/team`;
  const login = (await ctx.gh.activeAccount().catch(() => undefined))?.login;
  if (!login) return 'Sign in with gh first (orgspec github login) so OrgSpec can check your team';
  try {
    const members = await ctx.gh.teamMembers(org, slug);
    if (members.some((m) => m.toLowerCase() === login.toLowerCase())) return undefined;
    return `Admin mode is for members of ${team}; ${login} is not one`;
  } catch (e) {
    return `Could not check whether ${login} is in ${team}: ${(e as Error).message}`;
  }
}

/**
 * Why this person can't use admin mode, or undefined when they can: only members of the process-owner
 * GitHub team (`processOwnerTeam` in roles.yaml) may. Closed when the team is not set or can't be read.
 */
export async function adminDenied(ctx: AppContext): Promise<string | undefined> {
  const team = loadRoles(ctx.configDir).processOwnerTeam;
  if (!team) return 'Admin mode is closed until roles.yaml in orgspec-config sets processOwnerTeam (org/team)';
  const hit = cache.get(ctx);
  if (hit && hit.team === team && hit.until > Date.now()) return hit.denied;
  const denied = await check(ctx, team);
  cache.set(ctx, { team, ...(denied ? { denied } : {}), until: Date.now() + (denied ? NO_MS : YES_MS) });
  return denied;
}

export async function requireProcessOwner(ctx: AppContext): Promise<void> {
  const denied = await adminDenied(ctx);
  if (denied) throw Object.assign(new Error(denied), { statusCode: 403 });
}
