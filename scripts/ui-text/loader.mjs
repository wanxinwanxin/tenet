// Maps the Forge runtime packages to the in-memory fakes in test/mocks and to UI Kit stand-ins, and
// transpiles .jsx with TypeScript (the project's if installed, else the one bundled with the Forge CLI).
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function typescript() {
  try {
    return createRequire(import.meta.url)('typescript');
  } catch {
    const cli = join(execSync('npm root -g', { encoding: 'utf8' }).trim(), '@forge', 'cli', 'package.json');
    return createRequire(cli)('typescript');
  }
}
const ts = typescript();
const here = (p) => new URL(p, import.meta.url).href;
const MAP = {
  '@forge/api': here('../../test/mocks/forge-api.js'),
  '@forge/kvs': here('../../test/mocks/forge-kvs.js'),
  '@forge/react': here('./forge-react.mjs'),
  '@forge/bridge': here('./forge-bridge.mjs'),
  '@forge/resolver': here('./forge-resolver.mjs'),
};
export async function resolve(specifier, context, next) {
  if (MAP[specifier]) return { url: MAP[specifier], shortCircuit: true, format: 'module' };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.endsWith('.jsx')) {
    const file = fileURLToPath(url);
    const out = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: file,
    });
    return { format: 'module', source: out.outputText, shortCircuit: true };
  }
  return next(url, context);
}
