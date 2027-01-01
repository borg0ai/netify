import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, DEFAULTS } from '../plugins/netify/hooks/netify-skill-check.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const user = (t) => ({ type: 'user', message: { content: t } });
const text = (t) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
const skill = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'netify-workflow' } }] } };
const graphCaps = new Set(['CodeGraph', 'IssueGraph', 'ReasonGraph', 'ReviewGraph']);
const table = (caps, bad) => caps.map((c) => `| ${c} | ${c === bad ? 'skipped (small)' : graphCaps.has(c) ? 'used (evidence: active project repository /repo; index present)' : 'used (ran)'} |`).join('\n');

function setup({ config, events }) {
  const d = mkdtempSync(join(tmpdir(), 'netify-'));
  mkdirSync(join(d, '.git'));
  if (config) writeFileSync(join(d, '.netify.json'), JSON.stringify({ capabilities: config }));
  const tp = join(d, 't.jsonl');
  writeFileSync(tp, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { cwd: d, transcript_path: tp };
}
const edit = (s) => ({ ...s, tool_name: 'Edit', tool_input: { file_path: '/x/a.txt' } });

test('netify not invoked: allow', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), text('ok')] });
  assert.equal(evaluate(edit(s)).block, false);
});
test('invoked, no table: block', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text('starting')] });
  assert.equal(evaluate(edit(s)).block, true);
});
test('complete table: allow', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(table(DEFAULTS))] });
  assert.equal(evaluate(edit(s)).block, false);
});
test('table in thinking block beside tool call counts as assistant evidence', () => {
  const message = { type: 'assistant', message: { content: [
    { type: 'thinking', thinking: table(DEFAULTS) },
    { type: 'tool_use', name: 'Edit', input: { file_path: '/x/a.txt' } },
  ] } };
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, message] });
  assert.equal(evaluate(edit(s)).block, false);
});
test('plain capability list counts as evidence', () => {
  const plain = DEFAULTS.map((cap) => `${cap}: ${graphCaps.has(cap) ? 'used in active project repository /repo; index present' : 'used'}`).join('\n');
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(plain)] });
  assert.equal(evaluate(edit(s)).block, false);
});
test('explicit user waiver attests existing project indexes for current task', () => {
  const s = setup({ config: DEFAULTS, events: [user('NETIFY-WAIVE-SKILL-CHECK: all four graph indexes are present in the active project repository'), skill] });
  assert.equal(evaluate(edit(s)).block, false);
});
test('table with skipped: block', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(table(DEFAULTS, 'Birdify'))] });
  assert.equal(evaluate(edit(s)).block, true);
});
test('table before latest user message: block (new task needs new table)', () => {
  const s = setup({ config: DEFAULTS, events: [user('a'), skill, text(table(DEFAULTS)), user('next task'), text('go')] });
  assert.equal(evaluate(edit(s)).block, true);
});
test('missing .netify.json: block', () => {
  const s = setup({ events: [user('hi'), skill, text(table(DEFAULTS))] });
  assert.match(evaluate(edit(s)).msg, /missing/);
});
test('.netify.json missing a default: block', () => {
  const s = setup({ config: DEFAULTS.slice(1), events: [user('hi'), skill, text(table(DEFAULTS))] });
  assert.match(evaluate(edit(s)).msg, /Laurenify/);
});
test('writing .netify.json with all defaults: allow even without table', () => {
  const s = setup({ events: [user('hi'), skill] });
  const content = JSON.stringify({ capabilities: [...DEFAULTS, 'Extra'] });
  assert.equal(evaluate({ ...s, tool_name: 'Write', tool_input: { file_path: `${s.cwd}/.netify.json`, content } }).block, false);
});
test('writing .netify.json that drops a default: block', () => {
  const s = setup({ events: [user('hi'), skill] });
  const content = JSON.stringify({ capabilities: DEFAULTS.slice(1) });
  assert.equal(evaluate({ ...s, tool_name: 'Write', tool_input: { file_path: `${s.cwd}/.netify.json`, content } }).block, true);
});
test('read-only Bash allowed, mutating Bash blocked', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text('no table')] });
  const bash = (command) => evaluate({ ...s, tool_name: 'Bash', tool_input: { command } }).block;
  for (const c of ['ls -la', 'git status', 'git log --oneline', 'cat a | grep b 2>&1', 'echo hi > /dev/null', 'codegraph init', 'reasongraph init', 'issuegraph init', 'issuegraph -C /repo init']) assert.equal(bash(c), false, c);
  for (const c of ['sed -i s/a/b/ f', 'git commit -m x', 'git push', 'gh pr create --title x', 'npm install -g foo', 'echo hi > out.txt', 'npx skills add a/b']) assert.equal(bash(c), true, c);
});
test('init filenames, arrows, and placeholder text do not look like mutations', () => {
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text('no table')] });
  const bash = (command) => evaluate({ ...s, tool_name: 'Bash', tool_input: { command } }).block;
  for (const c of ['rg init.go src/foo.go', 'node -e "const f = x => x"', 'echo "<session>"']) assert.equal(bash(c), false, c);
});

const plainLines = (lines) => lines.map((cap) => `${cap}: ${graphCaps.has(cap) ? 'used (evidence: active project repository /repo; index present)' : 'used (ran)'}`);
const decorated = {
  bold: (line) => `- **${line.split(':')[0]}**:${line.slice(line.indexOf(':') + 1)}`,
  numbered: (line) => `1. ${line}`,
  backtick: (line) => `\`${line.split(':')[0]}\`:${line.slice(line.indexOf(':') + 1)}`,
  parenthetical: (line) => line.replace(/^([\w-]+):/, '$1 (skill):'),
};

for (const [style, decorate] of Object.entries(decorated)) {
  test(`capability rows in ${style} style count as evidence`, () => {
    const body = plainLines(DEFAULTS).map(decorate).join('\n');
    const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(body)] });
    assert.equal(evaluate(edit(s)).block, false);
  });
}

test('bold capability names in a table count as evidence', () => {
  const rows = DEFAULTS.map((c) => `| **${c}** | ${graphCaps.has(c) ? 'used (evidence: active project repository /repo; index present)' : 'used (ran)'} |`).join('\n');
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(rows)] });
  assert.equal(evaluate(edit(s)).block, false);
});

test('status must come first: "not used" does not count as evidence', () => {
  const body = plainLines(DEFAULTS).map((line) => (line.startsWith('Mattify') ? 'Mattify: not used' : line)).join('\n');
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(body)] });
  const r = evaluate(edit(s));
  assert.equal(r.block, true);
  assert.match(r.msg, /Mattify/);
});

test('graph row marked unavailable does not satisfy the index requirement', () => {
  const body = plainLines(DEFAULTS).map((line) => (line.startsWith('CodeGraph') ? 'CodeGraph: unavailable (evidence: missing path .codegraph)' : line)).join('\n');
  const s = setup({ config: DEFAULTS, events: [user('hi'), skill, text(body)] });
  assert.equal(evaluate(edit(s)).block, true);
});

test('Codex hook artifacts resolve from each installed plugin root', () => {
  const roots = [
    { pluginRoot: repoRoot, manifestPath: join(repoRoot, '.codex-plugin/plugin.json') },
    { pluginRoot: join(repoRoot, 'plugins/netify'), manifestPath: join(repoRoot, 'plugins/netify/.codex-plugin/plugin.json') },
  ];

  for (const { pluginRoot, manifestPath } of roots) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const hookPath = resolve(pluginRoot, manifest.hooks);
    const hooks = JSON.parse(readFileSync(hookPath, 'utf8'));
    const command = hooks.hooks.PreToolUse[0].hooks[0].command;
    const scriptPath = command.match(/\$\{PLUGIN_ROOT\}\/([^\"]+)/)?.[1];

    assert.ok(scriptPath, `${hookPath} must use PLUGIN_ROOT`);
    assert.doesNotMatch(command, /CODEX_PLUGIN_ROOT/);
    assert.equal(existsSync(resolve(pluginRoot, scriptPath)), true);

    const smoke = setup({ config: DEFAULTS, events: [user('allowed smoke input')] });
    const env = { ...process.env, PLUGIN_ROOT: pluginRoot };
    delete env.CODEX_PLUGIN_ROOT;
    const result = spawnSync('/bin/sh', ['-c', command], {
      cwd: smoke.cwd,
      env,
      input: JSON.stringify({ tool_name: 'Edit', tool_input: {}, cwd: smoke.cwd, transcript_path: smoke.transcript_path }),
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
  }
});

test('Claude plugin manifest keeps the Claude plugin root', () => {
  const pluginRoot = join(repoRoot, 'plugins/netify');
  const manifest = JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.hooks, undefined);
  const hookPath = join(pluginRoot, 'hooks/hooks.json');
  const hooks = JSON.parse(readFileSync(hookPath, 'utf8'));
  const command = hooks.hooks.PreToolUse[0].hooks[0].command;

  assert.match(command, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  assert.doesNotMatch(command, /CODEX_PLUGIN_ROOT/);
  const scriptPath = command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\"]+)/)?.[1];
  assert.ok(scriptPath);
  assert.equal(existsSync(resolve(pluginRoot, scriptPath)), true);

  const smoke = setup({ config: DEFAULTS, events: [user('allowed smoke input')] });
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot };
  const result = spawnSync('/bin/sh', ['-c', command], {
    cwd: smoke.cwd,
    env,
    input: JSON.stringify({ tool_name: 'Edit', tool_input: {}, cwd: smoke.cwd, transcript_path: smoke.transcript_path }),
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
});

test('release metadata is consistently version 0.3.3', () => {
  const pluginManifests = [
    '.codex-plugin/plugin.json',
    'plugins/netify/.claude-plugin/plugin.json',
    'plugins/netify/.codex-plugin/plugin.json',
    'plugins/netify/.plugin/plugin.json',
  ];

  for (const file of pluginManifests) {
    assert.equal(JSON.parse(readFileSync(join(repoRoot, file), 'utf8')).version, '0.3.3', file);
  }

  const marketplace = JSON.parse(readFileSync(join(repoRoot, '.claude-plugin/marketplace.json'), 'utf8'));
  assert.equal(marketplace.plugins[0].version, '0.3.3');
  assert.match(readFileSync(join(repoRoot, 'README.md'), 'utf8'), /Release `0\.3\.3`/);

  for (const skill of ['netify-workflow', 'netify-worktree-pr']) {
    const skillRoot = join(repoRoot, 'plugins/netify/skills', skill);
    assert.match(readFileSync(join(skillRoot, 'SKILL.md'), 'utf8'), /version: "0\.3\.3"/);
    assert.equal(JSON.parse(readFileSync(join(skillRoot, 'skill-release.json'), 'utf8')).version, '0.3.3');
  }
});
