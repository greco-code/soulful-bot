// Exercise the shipped image with disposable PostgreSQL and no external network.
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const image = process.argv[2];
const version = process.env.TEST_PG_VERSION || '17';
if (!image || !['17', '18'].includes(version)) {
  throw new Error('Usage: TEST_PG_VERSION=17|18 node scripts/test-deployment.cjs IMAGE');
}
const container = `soulful-deployment-test-${randomUUID()}`;
let created = false;

function docker(args, expected = 0) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stdout + result.stderr);

  return result.stdout;
}

function run(args, expected = 0) {
  return docker(['run', '--rm', '--network', `container:${container}`,
    '--env', 'DATABASE_URL=postgresql://soulful_test:disposable-test-only@127.0.0.1/soulful_test',
    '--env', 'BOT_TOKEN=123456:synthetic_only', '--env', 'ADMIN_ID=123456',
    '--entrypoint', 'node', image, ...args], expected);
}

async function main() {
  try {
    docker(['run', '--detach', '--network', 'none', '--name', container,
      '--label', 'soulful.disposable-test=true',
      '--tmpfs', version === '18' ? '/var/lib/postgresql' : '/var/lib/postgresql/data',
      '--env', 'POSTGRES_USER=soulful_test', '--env', 'POSTGRES_PASSWORD=disposable-test-only',
      '--env', 'POSTGRES_DB=soulful_test', `postgres:${version}-alpine`]);
    created = true;
    const deadline = Date.now() + 60000;
    while (true) {
      const ready = spawnSync('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1',
        '-U', 'soulful_test', '-d', 'soulful_test'], { stdio: 'ignore', timeout: 10000 });
      if (ready.status === 0) break;
      if (Date.now() > deadline) throw new Error('Disposable database startup timed out');
      await new Promise(resolve => setTimeout(resolve, 300));
    }

    run(['-e', `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.notEqual(process.getuid(), 0);
      for (const path of ['.env.dev', '.env.staging', '.env.prod', 'src', 'tests', '.git',
        'node_modules/typescript', 'node_modules/ts-node-dev']) assert.equal(fs.existsSync(path), false, path);
      assert.ok(fs.existsSync('build/index.js'));
      assert.ok(fs.readdirSync('migrations').some(name => name.endsWith('.sql')));
      fs.writeFileSync('logs/smoke-test.log', 'Non-root log write verified');
      require('./build/config/config').readConfig(process.env);
    `]);
    run(['build/db/check.js'], 1);
    run(['build/db/migrate.js'], 1);
    const applied = run(['build/db/migrate.js', '--production']);
    assert.match(applied, /Applied migrations:/);
    assert.match(run(['build/db/migrate.js', '--production']), /Database migrations are current/);
    assert.match(run(['build/db/check.js']), /Database ready: migrations current/);
    run(['build/db/setup.js'], 1);
    assert.match(run(['build/db/setup.js', '--production']), /Club setup ready: organisation/);
    assert.match(run(['build/db/setup.js', '--production']), /Club setup ready: organisation/);
    console.log(`Production image smoke passed on PostgreSQL ${version}: non-root, isolated contents, writable logs, migration guard/replay and database readiness. No Telegram or AI network access.`);
  } finally {
    if (created) docker(['rm', '--force', container]);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
