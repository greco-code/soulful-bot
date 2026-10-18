import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Run the workflow's actual readiness segment against fake Docker and time only.
// No SSH, deployment, .env file or real Docker command is executed.
function readiness(scenario: string) {
  const directory = mkdtempSync(join(tmpdir(), 'soulful-readiness-'));
  const tickFile = join(directory, 'tick');
  const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
  const start = workflow.indexOf('container=$(docker compose');
  const end = workflow.indexOf('\n          EOF', start);

  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  writeFileSync(tickFile, '0');
  writeFileSync(
    join(directory, 'docker'),
    `#!${process.execPath} --
const fs = require('fs');
const tick = Number(fs.readFileSync(process.env.TICK_FILE, 'utf8'));
const scenario = process.env.SCENARIO;
const command = process.argv[2];
if (command === 'compose') console.log('synthetic-container');
else if (command === 'inspect') {
  const stopped = scenario === 'exit' && tick >= 4;
  const restarted = scenario === 'restart' && tick >= 4;
  // Support the old single-field probe to reproduce its false readiness.
  const format = process.argv[process.argv.indexOf('-f') + 1];
  console.log(format === '{{.State.Running}}' ? String(!stopped) :
    [!stopped, restarted, restarted ? 1 : 0, '2026-10-18T12:00:00Z'].join(' '));
} else if (command === 'logs') {
  if (scenario !== 'response-only') console.log('Telegram bot polling started');
  if (scenario !== 'startup-only' && (scenario !== 'delayed-response' || tick >= 4))
    console.log('Telegram polling response received');
  if (scenario === 'polling-failure' && tick >= 4) console.log('Telegram polling request failed');
  if (scenario === 'fatal' && tick >= 4) console.log('Bot startup or polling failed');
  if (scenario === 'shutdown' && tick >= 4) console.log('Received SIGTERM. Starting graceful shutdown...');
} else process.exit(2);
`,
  );
  writeFileSync(
    join(directory, 'sleep'),
    `#!${process.execPath} --
const fs = require('fs');
const file = process.env.TICK_FILE;
fs.writeFileSync(file, String(Number(fs.readFileSync(file, 'utf8')) + 1));
`,
  );
  chmodSync(join(directory, 'docker'), 0o755);
  chmodSync(join(directory, 'sleep'), 0o755);

  try {
    const result = spawnSync('bash', ['-c', workflow.slice(start, end)], {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        SCENARIO: scenario,
        TICK_FILE: tickFile,
      },
    });

    expect(result.error).toBeUndefined();

    return { ...result, ticks: Number(readFileSync(tickFile, 'utf8')) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it('does not accept a startup log without a successful polling response', () => {
  expect(readiness('startup-only').status).toBe(1);
});

it.each(['response-only', 'delayed-response'])(
  'requires successful polling and at least 20 seconds of stable observation: %s',
  (scenario) => {
    const result = readiness(scenario);

    expect({ status: result.status, output: result.stdout + result.stderr }).toEqual({
      status: 0,
      output: expect.stringContaining('20 seconds of stable observation'),
    });
    expect(result.ticks).toBeGreaterThanOrEqual(scenario === 'delayed-response' ? 14 : 10);
  },
);

it.each(['exit', 'restart', 'polling-failure', 'fatal', 'shutdown'])(
  'rejects %s during the observation window',
  (scenario) => {
    expect(readiness(scenario).status).toBe(1);
  },
);
