import type { PoolConfig } from 'pg';

export interface AppConfig {
  environment: 'development' | 'production';
  botToken: string;
  adminId: number;
  database: PoolConfig;
  ai?: { apiKey: string; model: string };
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];

  if (!value?.trim()) {
    throw new Error(`${key} is required`);
  }

  return value;
}

function positiveInteger(value: string, key: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${key} must be a positive integer within its allowed range`);
  }

  return parsed;
}

// Pure validation: no .env loading, connections, logging, or credential output.
export function readConfig(env: NodeJS.ProcessEnv): AppConfig {
  const environment = env.NODE_ENV || 'development';

  if (environment !== 'development' && environment !== 'production') {
    throw new Error('NODE_ENV must be development or production for bot startup');
  }

  const botToken = required(env, 'BOT_TOKEN');

  if (!/^\d+:[A-Za-z0-9_-]+$/.test(botToken)) {
    throw new Error('BOT_TOKEN has an invalid format');
  }

  const botId = positiveInteger(botToken.split(':')[0], 'BOT_TOKEN bot ID');
  const adminId = positiveInteger(required(env, 'ADMIN_ID'), 'ADMIN_ID');

  if (environment === 'development') {
    const expectedBotId = positiveInteger(required(env, 'DEV_BOT_ID'), 'DEV_BOT_ID');

    if (botId !== expectedBotId) {
      throw new Error('BOT_TOKEN does not match DEV_BOT_ID');
    }
  }

  const ai = readAiConfig(env);

  return {
    environment,
    botToken,
    adminId,
    database: readDatabaseConfig(env),
    ...(ai ? { ai } : {}),
  };
}

export function readAiConfig(env: NodeJS.ProcessEnv): AppConfig['ai'] {
  const apiKey = env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    return undefined;
  }

  if (apiKey === 'your_key_here' || apiKey === 'API-KEY' || /\s/.test(apiKey)) {
    throw new Error('GEMINI_API_KEY must be a saved API key without whitespace');
  }

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  if (
    ![
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
    ].includes(model)
  ) {
    throw new Error('GEMINI_MODEL must be a supported pinned free-tier model');
  }

  return { apiKey, model };
}

// Database tools share TLS/identity validation without requiring Telegram credentials.
export function readDatabaseConfig(env: NodeJS.ProcessEnv): PoolConfig {
  const environment = env.NODE_ENV || 'development';

  if (environment !== 'development' && environment !== 'production') {
    throw new Error('NODE_ENV must be development or production for database configuration');
  }

  let host: string;
  let database: PoolConfig;
  let urlSslMode: string | null = null;

  if (env.DATABASE_URL) {
    let url: URL;

    try {
      url = new URL(env.DATABASE_URL);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL URL');
    }

    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      !url.password ||
      url.pathname.length < 2 ||
      url.hash
    ) {
      throw new Error('DATABASE_URL must include a PostgreSQL host, user, password, and database');
    }

    if (url.port) {
      positiveInteger(url.port, 'DATABASE_URL port', 65535);
    }

    host = url.hostname;

    for (const key of url.searchParams.keys()) {
      if (!['sslmode', 'channel_binding'].includes(key)) {
        throw new Error('DATABASE_URL contains unsupported connection options');
      }
    }

    urlSslMode = url.searchParams.get('sslmode');

    if (urlSslMode && !['require', 'verify-full', 'disable'].includes(urlSslMode)) {
      throw new Error('DATABASE_URL sslmode must be require, verify-full, or disable');
    }

    // pg URL SSL options replace the explicit ssl object. Support Neon URLs
    // while retaining certificate verification; custom certificate files are not supported.
    url.searchParams.delete('sslmode');
    database = { connectionString: url.toString() };
  } else {
    host = required(env, 'PGHOST');
    database = {
      host,
      user: required(env, 'PGUSER'),
      password: required(env, 'PGPASSWORD'),
      database: required(env, 'PGDATABASE'),
      port: positiveInteger(env.PGPORT || '5432', 'PGPORT', 65535),
    };
  }

  const local = ['localhost', '127.0.0.1', '::1', '[::1]', 'postgres'].includes(host);
  const sslMode = env.PGSSLMODE || urlSslMode || (local ? 'disable' : 'verify-full');

  if (!['require', 'verify-full', 'disable'].includes(sslMode)) {
    throw new Error('PGSSLMODE must be require, verify-full, or disable');
  }

  if (env.PGSSLMODE && urlSslMode && env.PGSSLMODE !== urlSslMode) {
    throw new Error('PGSSLMODE conflicts with DATABASE_URL sslmode');
  }

  if (!local && sslMode === 'disable') {
    throw new Error('Remote database connections require TLS');
  }

  database.ssl = sslMode === 'disable' ? false : { rejectUnauthorized: true };
  database.max = 20;
  database.idleTimeoutMillis = 30000;
  database.connectionTimeoutMillis = 10000; // Allow a sleeping Neon compute to wake up.

  if (environment === 'development' && host !== required(env, 'DEV_DATABASE_HOST')) {
    throw new Error('Database host does not match DEV_DATABASE_HOST');
  }

  const statementTimeout = positiveInteger(
    env.DB_STATEMENT_TIMEOUT_MS ?? '60000',
    'DB_STATEMENT_TIMEOUT_MS',
    300000,
  );

  const lockTimeout = positiveInteger(
    env.DB_LOCK_TIMEOUT_MS ?? '30000',
    'DB_LOCK_TIMEOUT_MS',
    300000,
  );

  if (lockTimeout >= statementTimeout) {
    throw new Error('DB_LOCK_TIMEOUT_MS must be shorter than DB_STATEMENT_TIMEOUT_MS');
  }

  database.statement_timeout = statementTimeout;
  // Neon forwards options reliably even when it ignores the top-level startup field.
  database.options = `-c statement_timeout=${statementTimeout} -c lock_timeout=${lockTimeout}`;

  return database;
}
