import { Pool } from 'pg';
import { readConfig } from '../src/config/config';

jest.unmock('../src/db/db');
jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ on: jest.fn(), connect: jest.fn(), end: jest.fn() })),
}));

it('constructs the real database module with validated TLS configuration', () => {
  const previousEnv = process.env;

  process.env = {
    NODE_ENV: 'development',
    BOT_TOKEN: '999:synthetic-token',
    DEV_BOT_ID: '999',
    ADMIN_ID: '123',
    DATABASE_URL: 'postgresql://test:synthetic-password@dev.example.neon.tech/test?sslmode=require',
    DEV_DATABASE_HOST: 'dev.example.neon.tech',
  };
  const expected = readConfig(process.env).database;

  try {
    // isolateModules creates a separate Pool mock; retrieve that same instance.
    jest.isolateModules(() => {
      require('../src/db/db');
      const isolatedPool: typeof Pool = require('pg').Pool;

      expect(isolatedPool).toHaveBeenCalledWith(expected);
      expect(jest.mocked(isolatedPool).mock.results[0].value.connect).not.toHaveBeenCalled();
    });
  } finally {
    process.env = previousEnv;
  }
});
