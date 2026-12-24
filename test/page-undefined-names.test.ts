import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

// Browser built-ins that TypeScript's DOM library does not list.
const BROWSER_GLOBALS = ['CloseWatcher'];
// "Cannot find name", the same with a suggestion, and a shorthand property with no value in scope.
const UNDEFINED_NAME_CODES = [2304, 2552, 18004];

// Page scripts are not compiled, so a name nobody defined fails only once a person's browser reaches that line.
test('page scripts use no undefined names', async () => {
  const folder = 'public/app';
  const files = (await readdir(folder)).filter(name => name.endsWith('.js')).map(name => path.join(folder, name));
  const program = ts.createProgram(files, {
    allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  });
  const undefinedNames = program.getSemanticDiagnostics()
    .filter(({ code }) => UNDEFINED_NAME_CODES.includes(code))
    .map(({ file, start, messageText }) => `${path.relative('.', file!.fileName)}:${file!.getLineAndCharacterOfPosition(start!).line + 1} ${ts.flattenDiagnosticMessageText(messageText, ' ')}`)
    .filter(line => !BROWSER_GLOBALS.some(name => line.includes(`'${name}'`)));
  assert.deepEqual(undefinedNames, []);
});
