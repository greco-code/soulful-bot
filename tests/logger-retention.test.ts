import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

jest.unmock('../src/utils/logger');

it('rotates both real file transports and retains only bounded recent files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'soulful-log-retention-'));
  const previousDirectory = process.cwd();

  process.chdir(directory);

  try {
    await jest.isolateModulesAsync(async () => {
      const { logger } = await import('../src/utils/logger');
      const { transports } = await import('winston');
      const sink = logger.debug('Log retention probe');
      const files = sink.transports.filter((transport) => transport instanceof transports.File);

      try {
        expect(files).toHaveLength(2);

        for (const file of files) {
          expect(file.maxsize).toBe(5 * 1024 * 1024);
          expect(file.maxFiles).toBe(5);
          expect(file.tailable).toBe(true);
          // Exercise the real rollover mechanism with small files, retaining the
          // production file count and layout rather than writing 50 MiB per test.
          file.maxsize = 1024;
        }

        for (const transport of sink.transports.filter(
          (value) => value instanceof transports.Console,
        )) {
          sink.remove(transport);
        }

        await Promise.all(files.map((file) => once(file, 'open')));

        for (let batch = 0; batch < 13; batch++) {
          const rotated = Promise.all(files.map((file) => once(file, 'open')));

          for (let offset = 0; offset < 3; offset++) {
            const written = Promise.all(files.map((file) => once(file, 'logged')));
            const index = batch * 3 + offset;

            sink.error(`rotation-${String(index).padStart(3, '0')} ${'x'.repeat(300)}`);
            await written;
          }

          await rotated;
        }

        const written = Promise.all(files.map((file) => once(file, 'logged')));

        sink.error(`rotation-039 ${'x'.repeat(300)}`);
        await written;
      } finally {
        const finished = once(sink, 'finish');

        sink.end();
        await finished;
        sink.close();
      }

      const names = await readdir('logs');

      for (const prefix of ['error', 'combined']) {
        const retained = names.filter((name) => name.startsWith(prefix));

        expect(retained.length).toBeGreaterThan(1);
        expect(retained.length).toBeLessThanOrEqual(5);

        const contents = (
          await Promise.all(retained.map((name) => readFile(join('logs', name), 'utf8')))
        ).join('');

        expect(contents).toContain('rotation-039');
        expect(contents).not.toContain('rotation-000');

        for (const name of retained) {
          expect((await stat(join('logs', name))).size).toBeLessThanOrEqual(1024 + 500);
        }
      }
    });
  } finally {
    process.chdir(previousDirectory);
    await rm(directory, { recursive: true, force: true });
  }
});
