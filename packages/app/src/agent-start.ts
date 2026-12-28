import type { Rule } from '@orgspec/constitution';
import type { JiraIssue } from '@orgspec/integrations';
import type { AppContext } from './context.js';
import { type JiraConfig, loadJiraConfig } from './gates.js';
import { specState } from './work.js';

export type StartIssue = Pick<JiraIssue, 'key' | 'status' | 'statusCategory' | 'type' | 'assignee'>;

const same = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** A ready ticket, or one already in progress: work that started stays startable. */
const isReady = (issue: StartIssue, cfg: JiraConfig) =>
  issue.statusCategory === 'indeterminate' || cfg.readyStatuses.some((s) => same(s, issue.status));

/**
 * Why an agent can't start on a ticket yet; empty when it can. Reads Jira's state and never changes it:
 * the ticket is ready, its spec is approved when it needs one, and it is assigned to this person.
 */
export function startBlockers(ctx: AppContext, issue: StartIssue, rules: readonly Rule[]): string[] {
  const out: string[] = [];
  const cfg = loadJiraConfig(ctx.configDir);
  if (!isReady(issue, cfg))
    out.push(`its Jira status is "${issue.status}", not ${cfg.readyStatuses.map((s) => `"${s}"`).join(' or ')}`);
  const spec = specState(ctx, issue.key, issue.type, rules);
  if (!spec.approved) out.push(`its spec is not approved (${spec.label})`);
  const { email, jiraAccountId } = ctx.settings.identity;
  if (!email && !jiraAccountId)
    out.push('OrgSpec does not know who you are (run orgspec settings identity --email you@company.com)');
  else if (!same(issue.assignee?.email, email) && !same(issue.assignee?.accountId, jiraAccountId))
    out.push(issue.assignee ? 'it is assigned to someone else' : 'it is not assigned to you');
  return out;
}
