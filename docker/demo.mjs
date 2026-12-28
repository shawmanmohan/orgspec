// First start with ORGSPEC_DEMO=1: points OrgSpec at the example config and the fictional demo workplace.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const source = join(homedir(), 'demo-config-source');
const config = join(homedir(), 'demo-config');
const done = join(homedir(), '.demo-ready-2'); // raise the number when the demo's config changes, so existing demos pick it up
if (existsSync(done)) process.exit(0);

const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] });
const state = join(homedir(), 'demo-state.json');
const servers = ['atlassian', 'hr', 'calendar', 'slack', 'ci']
  .map((kind) => `  ${kind}: { transport: stdio, command: orgspec-demo-workplace, args: [${kind}, ${state}] }`)
  .join('\n');

for (const dir of [source, config]) rmSync(dir, { recursive: true, force: true }); // left by an interrupted first start
cpSync('/opt/orgspec/examples/orgspec-config', source, { recursive: true });
writeFileSync(join(source, 'integrations.yaml'), `servers:\n${servers}\nconstants: { cloudId: demo-cloud }\n`);
const roles = join(source, 'roles.yaml');
// Admin mode is for one GitHub team; the demo has none, so everyone gets in.
writeFileSync(roles, readFileSync(roles, 'utf8').replace(/^processOwnerTeam:.*$/m, 'processOwnerTeam: "*"'));
// OrgSpec pulls its config from a remote, so the demo's config is a clone of a local repository.
run('git', 'init', '--quiet', source);
run('git', '-C', source, 'add', '.');
run('git', '-C', source, '-c', 'user.name=Demo', '-c', 'user.email=demo@acme.io', 'commit', '--quiet', '-m', 'Demo config');
run('git', 'clone', '--quiet', source, config);
run('orgspec', 'setup', '--config-dir', config, '--persona', 'engineering-manager', '--email', 'you@acme.io');
run('orgspec', 'settings', 'identity', '--email', 'you@acme.io', '--slack', 'U00YOU');
writeFileSync(done, '');
