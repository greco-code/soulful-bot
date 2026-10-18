import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function release(command: string, flag = '', failure = '', missingEnvironment = false) {
  const directory = mkdtempSync(join(tmpdir(), 'soulful-release-'));
  const calls = join(directory, 'calls');

  writeFileSync(calls, '');

  if (!missingEnvironment) {
    writeFileSync(join(directory, '.env.prod'), 'BOT_TOKEN=synthetic\n');
  }

  writeFileSync(
    join(directory, 'docker'),
    `#!${process.execPath} --
const fs = require('fs');
const args = process.argv.slice(2).join(' ');
fs.appendFileSync(process.env.CALLS, args + '\\n');
if (process.env.FAILURE && args.includes(process.env.FAILURE)) process.exit(1);
if (args.includes('ps -q app')) console.log('new-container');
if (args.startsWith('inspect')) console.log('true false 0 2026-10-18T12:00:00Z');
if (args.startsWith('logs')) console.log('Telegram polling response received');
`,
  );
  writeFileSync(join(directory, 'sleep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(directory, 'docker'), 0o755);
  chmodSync(join(directory, 'sleep'), 0o755);

  try {
    const result = spawnSync(
      'bash',
      [resolve('scripts/release.sh'), command, 'soulful-bot:test-release', flag].filter(Boolean),
      {
        cwd: directory,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          RELEASE_ENV_FILE: join(directory, '.env.prod'),
          RELEASE_LOCK_DIR: join(directory, 'release.lock'),
          CALLS: calls,
          FAILURE: failure,
        },
      },
    );

    expect(result.error).toBeUndefined();

    return { ...result, calls: readFileSync(calls, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it.each(['build', 'check'])('%s cannot start the bot or migrate the database', (command) => {
  const result = release(command);

  expect(result.status).toBe(0);
  expect(result.calls).not.toMatch(/up -d|build\/index|build\/db\/migrate| stop /);
  expect(result.calls).toContain('--project-name soulful-v2');
});

it.each([
  ['deploy', '--activate'],
  ['migrate', '--production'],
])('%s refuses without %s before Docker is called', (command) => {
  const result = release(command);

  expect(result.status).toBe(1);
  expect(result.calls).toBe('');
});

it('checks schema readiness before replacing the running consumer', () => {
  const result = release('deploy', '--activate', 'build/db/check.js');

  expect(result.status).toBe(1);
  expect(result.calls).toContain('build/db/check.js');
  expect(result.calls).not.toContain('up -d');
  expect(result.calls).not.toContain(' stop ');
});

it('only explicitly migrates and never starts the consumer', () => {
  const result = release('migrate', '--production');

  expect(result.status).toBe(0);
  expect(result.calls).toContain('build/db/migrate.js --production');
  expect(result.calls).not.toContain('up -d');
});

it('activates the checked image without rebuilding and waits for stable polling', () => {
  const result = release('deploy', '--activate');

  expect(result.status).toBe(0);
  expect(result.calls.indexOf('build/db/check.js')).toBeLessThan(result.calls.indexOf('up -d'));
  expect(result.calls).toContain('--no-build --pull never');
  expect(result.stdout).toContain('20 seconds of stable observation');
});

it.each(['inspect', 'up -d'])('stops the new consumer after activation fails at %s', (failure) => {
  const result = release('deploy', '--activate', failure);

  expect(result.status).toBe(1);
  expect(result.calls).toContain(' stop app');
  expect(result.stderr).toContain('Activation failed');
});

it.each(['stop', 'status', 'logs'])(
  '%s remains available when production configuration is missing or invalid',
  (command) => {
    for (const missingEnvironment of [true, false]) {
      const result = release(command, '', 'config --quiet', missingEnvironment);

      expect(result.status).toBe(0);
      expect(result.calls).toContain('soulful-bot-v2');
      expect(result.calls).not.toContain('compose');
    }
  },
);
