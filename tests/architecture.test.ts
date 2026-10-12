import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import ts from 'typescript';

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);

    return entry.isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

it('has no circular runtime imports between application modules', () => {
  const root = resolve(__dirname, '../src');
  const files = sourceFiles(root);
  const known = new Set(files);
  const imports = new Map<string, string[]>();

  for (const file of files) {
    // Transpilation removes type-only dependencies, which cannot cause startup cycles.
    const javascript = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    const targets: string[] = [];

    for (const match of javascript.matchAll(/require\("([^"]+)"\)/g)) {
      if (!match[1].startsWith('.')) {
        continue;
      }

      const target = resolve(dirname(file), match[1]);
      const found = [`${target}.ts`, resolve(target, 'index.ts')].find((path) => known.has(path));

      if (found) {
        targets.push(found);
      }
    }

    imports.set(file, targets);
  }

  const visited = new Set<string>();
  const cycles: string[][] = [];

  function visit(file: string, ancestors: string[]): void {
    if (ancestors.includes(file)) {
      cycles.push(
        [...ancestors.slice(ancestors.indexOf(file)), file].map((path) => relative(root, path)),
      );

      return;
    }

    if (visited.has(file)) {
      return;
    }

    for (const dependency of imports.get(file) ?? []) {
      visit(dependency, [...ancestors, file]);
    }

    visited.add(file);
  }

  for (const file of files) {
    visit(file, []);
  }

  expect(cycles).toEqual([]);
});
