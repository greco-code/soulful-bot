import { readConfig, readDatabaseConfig } from '../src/config/config';

const development: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  BOT_TOKEN: '999:synthetic-token',
  ADMIN_ID: '123',
  DEV_BOT_ID: '999',
  DEV_DATABASE_HOST: 'localhost',
  PGHOST: 'localhost',
  PGUSER: 'test',
  PGPASSWORD: 'synthetic-password',
  PGDATABASE: 'test',
};

const remote: NodeJS.ProcessEnv = {
  ...development,
  DEV_DATABASE_HOST: 'dev.example.neon.tech',
  DATABASE_URL: 'postgresql://test:synthetic-password@dev.example.neon.tech/test?sslmode=require',
};

it('validates database tools without requiring Telegram credentials', () => {
  expect(
    readDatabaseConfig({
      ...development,
      BOT_TOKEN: undefined,
      DEV_BOT_ID: undefined,
      ADMIN_ID: undefined,
    }),
  ).toEqual(readConfig(development).database);
});

it('validates local development settings without importing infrastructure', () => {
  expect(readConfig(development)).toEqual({
    environment: 'development',
    botToken: '999:synthetic-token',
    adminId: 123,
    database: {
      host: 'localhost',
      user: 'test',
      password: 'synthetic-password',
      database: 'test',
      port: 5432,
      ssl: false,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      statement_timeout: 60000,
      options: '-c statement_timeout=60000 -c lock_timeout=30000',
    },
  });
});

it('uses the explicit URL over legacy fields and verifies remote certificates', () => {
  const config = readConfig(remote);

  expect(config.database.connectionString).toBe(
    'postgresql://test:synthetic-password@dev.example.neon.tech/test',
  );
  expect(config.database.ssl).toEqual({ rejectUnauthorized: true });
  expect(config.database.host).toBeUndefined();
});

it('supports separate legacy PG fields with TLS for remote hosts', () => {
  const config = readConfig({
    ...development,
    PGHOST: 'dev.example.neon.tech',
    DEV_DATABASE_HOST: 'dev.example.neon.tech',
  });

  expect(config.database.ssl).toEqual({ rejectUnauthorized: true });
});

it('validates bounded statement and lock waits', () => {
  const database = readDatabaseConfig({
    ...development,
    DB_STATEMENT_TIMEOUT_MS: '1000',
    DB_LOCK_TIMEOUT_MS: '100',
  });

  expect(database.statement_timeout).toBe(1000);
  expect(database.options).toBe('-c statement_timeout=1000 -c lock_timeout=100');
  expect(() => readDatabaseConfig({ ...development, DB_STATEMENT_TIMEOUT_MS: '100' })).toThrow(
    'DB_LOCK_TIMEOUT_MS',
  );
  expect(() => readDatabaseConfig({ ...development, DB_LOCK_TIMEOUT_MS: '0' })).toThrow(
    'DB_LOCK_TIMEOUT_MS',
  );
});

it('allows production startup without development identity checks', () => {
  expect(
    readConfig({
      ...development,
      NODE_ENV: 'production',
      DEV_BOT_ID: undefined,
      DEV_DATABASE_HOST: undefined,
    }).environment,
  ).toBe('production');
});

it.each([
  'BOT_TOKEN',
  'ADMIN_ID',
  'DEV_BOT_ID',
  'DEV_DATABASE_HOST',
  'PGHOST',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
])('rejects missing %s', (key) => {
  expect(() => readConfig({ ...development, [key]: undefined })).toThrow(key);
});

it.each([
  ['NODE_ENV', 'test'],
  ['NODE_ENV', 'typo'],
  ['BOT_TOKEN', 'bad-token'],
  ['ADMIN_ID', '123junk'],
  ['ADMIN_ID', '0'],
  ['ADMIN_ID', '-1'],
  ['ADMIN_ID', '9007199254740992'],
  ['DEV_BOT_ID', '123junk'],
  ['PGPORT', '5432junk'],
  ['PGPORT', '0'],
  ['PGPORT', '65536'],
  ['PGSSLMODE', 'no-verify'],
])('rejects invalid %s=%s', (key, value) => {
  expect(() => readConfig({ ...development, [key]: value })).toThrow();
});

it('rejects a bot token that differs from the approved development bot ID', () => {
  expect(() => readConfig({ ...development, BOT_TOKEN: '1000:wrong-token' })).toThrow(
    'does not match DEV_BOT_ID',
  );
});

it('rejects a copied database URL that differs from the approved development host', () => {
  expect(() => readConfig({ ...remote, DEV_DATABASE_HOST: 'other.example.neon.tech' })).toThrow(
    'does not match DEV_DATABASE_HOST',
  );
});

it.each([
  'not-a-url',
  'https://test:secret@host/test',
  'postgresql://host/test',
  'postgresql://test:secret@host/',
  'postgresql://test:secret@host:65536/test',
  'postgresql://test:secret@host/test?sslmode=no-verify',
  'postgresql://test:secret@host/test?sslrootcert=/tmp/certificate',
  'postgresql://test:secret@host/test?host=other-host',
])('rejects an invalid or unsupported URL without exposing credentials (%#)', (url) => {
  expect(() => readConfig({ ...remote, DATABASE_URL: url })).toThrow(/DATABASE_URL/);

  try {
    readConfig({ ...remote, DATABASE_URL: url });
  } catch (error) {
    expect(String(error)).not.toContain('secret');
  }
});

it('rejects disabling TLS for a remote database', () => {
  expect(() =>
    readConfig({ ...remote, DATABASE_URL: remote.DATABASE_URL?.replace('require', 'disable') }),
  ).toThrow('require TLS');
});

it('rejects conflicting URL and PGSSLMODE settings', () => {
  expect(() => readConfig({ ...remote, PGSSLMODE: 'disable' })).toThrow('conflicts');
});

it('stops startup on invalid configuration before constructing the bot or importing pg', () => {
  const previousEnv = process.env;

  process.env = { NODE_ENV: 'development' };

  try {
    jest.isolateModules(() => {
      expect(() => require('../src/index')).toThrow('BOT_TOKEN is required');
    });
  } finally {
    process.env = previousEnv;
  }
});

it('forces development checks when the dev launcher inherits NODE_ENV=production', () => {
  const previousEnv = process.env;

  process.env = { ...development, NODE_ENV: 'production', DEV_BOT_ID: undefined };

  try {
    jest.isolateModules(() => {
      expect(() => require('../src/dev')).toThrow('DEV_BOT_ID is required');
    });
  } finally {
    process.env = previousEnv;
  }
});
