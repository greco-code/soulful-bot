const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const container = `soulful-test-${randomUUID()}`;
const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const version = process.env.TEST_PG_VERSION || '17';
if (!['17', '18'].includes(version)) throw new Error('TEST_PG_VERSION must be 17 or 18');

async function main() {
  let created = false;
  try {
    docker(['run', '--detach', '--rm', '--name', container,
      '--label', 'soulful.disposable-test=true',
      '--tmpfs', version === '18' ? '/var/lib/postgresql' : '/var/lib/postgresql/data', '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_USER=soulful_test', '--env', 'POSTGRES_PASSWORD=disposable-test-only',
      '--env', 'POSTGRES_DB=soulful_test', `postgres:${version}-alpine`]);
    created = true;
    const mapping = docker(['port', container, '5432/tcp']);
    const match = /^127\.0\.0\.1:(\d+)$/.exec(mapping);
    if (!match) throw new Error('Unexpected Docker test port binding');
    const deadline = Date.now() + 60000;
    while (true) {
      const ready = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1',
        '-U', 'soulful_test', '-d', 'soulful_test'], { stdio: 'ignore' });
      if (ready.status === 0) break;
      if (Date.now() > deadline) throw new Error('Disposable PostgreSQL startup timed out');
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    const result = spawnSync(process.execPath, ['node_modules/jest/bin/jest.js',
      '--config', 'jest.integration.config.cjs', '--runInBand', ...process.argv.slice(2)], {
      stdio: 'inherit', env: { ...process.env, TEST_PG_CONTAINER: container, TEST_PG_PORT: match[1] },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    if (created) docker(['rm', '--force', container]);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
