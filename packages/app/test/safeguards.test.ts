import { existsSync } from 'node:fs';
import { fakeJobs } from '@orgspec/claude';
import { memoryConnector } from '@orgspec/gateway';
import { describe, expect, it } from 'vitest';
import {
  adminDenied,
  createPacket,
  gateFields,
  JiraConfigSchema,
  prepareBrief,
  type RosterEntry,
  redactIdentifiers,
  redactPersonal,
  redactTexts,
  startBlockers,
  startDaemon,
} from '../src/index.js';
import { makeContext, orgConfig, put } from './helpers.js';

const ME = 'me@acme.io';
const settings = { identity: { email: ME }, repos: [{ slug: 'acme/pay' }] };
const bug = (over: Record<string, unknown> = {}) => ({
  key: 'PAY-1',
  summary: 'Fix it',
  status: 'Ready',
  type: 'Bug',
  assignee: { email: ME },
  ...over,
});

describe('starting an agent', () => {
  it('needs a ready ticket, an approved spec and the assignee', () => {
    const ctx = makeContext({ configDir: orgConfig().dir, settings });
    expect(startBlockers(ctx, bug(), [])).toEqual([]);
    expect(startBlockers(ctx, bug({ status: 'Coding', statusCategory: 'indeterminate' }), [])).toEqual([]);
    expect(startBlockers(ctx, bug({ status: 'Backlog', statusCategory: 'new' }), [])[0]).toContain('"Backlog"');
    expect(startBlockers(ctx, bug({ status: 'Done', statusCategory: 'done' }), [])).toHaveLength(1);
    expect(startBlockers(ctx, bug({ type: 'Story' }), [])[0]).toContain('No spec yet');
    expect(startBlockers(ctx, bug({ assignee: { email: 'x@acme.io' } }), [])[0]).toContain('someone else');
    expect(startBlockers(ctx, bug({ assignee: undefined }), [])[0]).toContain('not assigned');
  });

  it('uses the org’s own ready statuses', () => {
    const { dir } = orgConfig(undefined, { 'jira.yaml': 'readyStatuses: [To Do]\n' });
    const ctx = makeContext({ configDir: dir, settings });
    expect(startBlockers(ctx, bug({ status: 'to do' }), [])).toEqual([]);
    expect(startBlockers(ctx, bug(), [])).toHaveLength(1);
  });

  it('is refused by the packet itself and by both dashboard requests', async () => {
    const { dir } = orgConfig(undefined, {
      'integrations.yaml': 'servers:\n  atlassian: { transport: stdio, command: x }\nconstants: { cloudId: c1 }\n',
    });
    const connector = memoryConnector({
      atlassian: {
        tools: [],
        handle: () => ({
          key: 'PAY-1',
          fields: { summary: 'Fix it', status: { name: 'Ready' }, issuetype: { name: 'Story' } },
        }),
      },
    });
    const ctx = makeContext({ configDir: dir, connector, settings });
    await expect(createPacket(ctx, { ticket: 'PAY-1', launch: 'background' })).rejects.toThrow(/spec is not approved/);
    const d = await startDaemon(ctx, { scheduler: false, socket: false, port: 0 });
    try {
      const headers = { authorization: `Bearer ${d.info.token}`, 'content-type': 'application/json' };
      for (const [path, body] of [
        ['/api/packets', { ticket: 'PAY-1' }],
        ['/api/tickets/PAY-1/send', { launch: 'interactive' }],
      ] as const) {
        const r = await fetch(`${d.url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
        expect([path, r.status]).toEqual([path, 409]);
      }
      const page = await (await fetch(`${d.url}/ticket/PAY-1`, { headers })).text();
      expect(page).toContain('it is not assigned to you');
    } finally {
      await d.close();
    }
  });

  it('is refused when Jira cannot be read', async () => {
    const ctx = makeContext({ configDir: orgConfig().dir, settings });
    await expect(createPacket(ctx, { ticket: 'PAY-1', launch: 'background' })).rejects.toThrow(/Can't check PAY-1/);
  });
});

describe('admin mode', () => {
  const withTeam = (members: string[] | Error, team = 'processOwnerTeam: acme/owners\n') => {
    const { dir } = orgConfig();
    put(dir, 'roles.yaml', team);
    const ctx = makeContext({ configDir: dir });
    ctx.gh.activeAccount = async () => ({ host: 'github.com', login: 'Alice', active: true, state: 'success' });
    ctx.gh.teamMembers = async () => {
      if (members instanceof Error) throw members;
      return members;
    };
    return ctx;
  };

  it('is only for the process-owner team, and closed when that is unknown', async () => {
    expect(await adminDenied(withTeam(['alice']))).toBeUndefined();
    expect(await adminDenied(withTeam(['bob']))).toContain('acme/owners');
    expect(await adminDenied(withTeam(new Error('HTTP 404')))).toContain('HTTP 404');
    expect(await adminDenied(withTeam(['alice'], ''))).toContain('processOwnerTeam');
    expect(await adminDenied(withTeam([], 'processOwnerTeam: "*"\n'))).toBeUndefined();
  });

  it('refuses every admin page and request to others', async () => {
    const d = await startDaemon(withTeam(['bob']), { scheduler: false, socket: false, port: 0 });
    try {
      const headers = { authorization: `Bearer ${d.info.token}` };
      for (const p of [
        '/admin',
        '/admin/sources',
        '/admin/bundles',
        '/%61dmin/waivers',
        '/admin/personas',
        '/admin/sync',
      ])
        expect([p, (await fetch(`${d.url}${p}`, { headers })).status]).toEqual([p, 403]);
      for (const p of ['/api/admin/compile', '/api/admin/publish', '/api/admin/waivers/W-1/revoke'])
        expect([p, (await fetch(`${d.url}${p}`, { headers, method: 'POST' })).status]).toEqual([p, 403]);
      expect(await (await fetch(`${d.url}/workspace`, { headers })).text()).not.toContain('/admin/sources');
    } finally {
      await d.close();
    }
  });

  it('opens for a member', async () => {
    const d = await startDaemon(withTeam(['alice']), { scheduler: false, socket: false, port: 0 });
    try {
      const headers = { authorization: `Bearer ${d.info.token}` };
      expect((await fetch(`${d.url}/admin/sources`, { headers })).status).toBe(200);
      expect(await (await fetch(`${d.url}/workspace`, { headers })).text()).toContain('/admin/sources');
    } finally {
      await d.close();
    }
  });
});

describe('gate fields', () => {
  it('never include the CI result, even when an older jira.yaml maps it', () => {
    const cfg = JiraConfigSchema.parse({ gates: { spec: 'f1', ci: 'f2' } });
    const v = { spec: 'valid', design: 'approved', approvals: 'none', trace: 'n/a', tier: 'low', change: 'x' } as const;
    expect(gateFields(cfg, v)).toEqual({ f1: 'valid' });
  });
});

describe('redaction', () => {
  it('removes personal sentences and identifiers, and leaves work alone', () => {
    expect(redactPersonal('Shipped the retry fix. Was on sick leave last week. Next is caching.')).toBe(
      'Shipped the retry fix. [removed] Next is caching.',
    );
    for (const t of [
      'Add a health check endpoint',
      'Build the leave-request form',
      'Diagnose the memory leak in PAY-42',
      'Never leave a transaction open',
      'Capture 1729000000.123456 failed 2026-12-28',
    ])
      expect(redactPersonal(t)).toBe(t);
    expect(redactIdentifiers('Mail asha@acme.io or call +91 98765 43210, card 4111 1111 1111 1111')).toBe(
      'Mail [removed] or call [removed], card [removed]',
    );
  });

  it('applies what Claude finds, drops a text it cannot match, and keeps no trace of the run', async () => {
    const jobs = fakeJobs({
      'personal-redactor': {
        remove: [
          { n: 1, quote: 'Moving house after the split' },
          { n: 2, quote: 'not in the text' },
        ],
      },
    });
    const ctx = makeContext({ configDir: orgConfig().dir, jobs });
    expect(await redactTexts(ctx, ['Fixed captures. Moving house after the split', 'Something', 'Fine'])).toEqual([
      'Fixed captures. [removed]',
      '[removed]',
      'Fine',
    ]);
    const row = ctx.db().prepare('select folder, result from jobs').get() as { folder: string; result: string | null };
    expect(row.result).toBeNull();
    expect(existsSync(row.folder)).toBe(false);
  });

  const report: RosterEntry = { email: 'asha@acme.io', name: 'Asha', openActions: 0 };
  const briefContext = (redactor: unknown) => {
    const { dir } = orgConfig(undefined, {
      'integrations.yaml': 'servers:\n  atlassian: { transport: stdio, command: x }\nconstants: { cloudId: c1 }\n',
    });
    const connector = memoryConnector({
      atlassian: {
        tools: [],
        handle: () => ({
          issues: [
            {
              key: 'PAY-7',
              fields: {
                summary: 'Finish the ledger. Delayed by surgery',
                status: { name: 'Done' },
                updated: '2026-12-20T00:00:00Z',
              },
            },
          ],
        }),
      },
    });
    const jobs = fakeJobs({
      ...(redactor ? { 'personal-redactor': redactor } : {}),
      'brief-writer': {
        workSince: 'Finished the ledger.',
        strengths: [
          { text: 'Finished the ledger', source: 'PAY-7' },
          { text: 'Worked through an illness', source: 'PAY-7' },
        ],
        questions: ['How is your mental health?', 'What is next?'],
      },
    });
    return { ctx: makeContext({ configDir: dir, connector, jobs, settings: { identity: { email: ME } } }), jobs };
  };

  it('cleans a brief before the writer sees the signals and again afterwards', async () => {
    const { ctx, jobs } = briefContext({ remove: [] });
    const b = await prepareBrief(ctx, report);
    const prompt = jobs.calls.find((c) => c.agent === 'brief-writer')?.prompt ?? '';
    expect(prompt).toContain('PAY-7 [Done] Finish the ledger. [removed]');
    expect(prompt).not.toContain('surgery');
    expect(b.strengths.map((s) => s.text)).toEqual(['Finished the ledger']);
    expect(b.questions).toEqual(['What is next?']);
  });

  it('writes no brief when the redaction run fails', async () => {
    const { ctx, jobs } = briefContext(undefined);
    await expect(prepareBrief(ctx, report)).rejects.toThrow('personal-redactor');
    expect(jobs.calls.some((c) => c.agent === 'brief-writer')).toBe(false);
  });
});
