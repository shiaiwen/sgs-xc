import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

async function loadForLegacyRuntime(file) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(file, import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false
  });
  const context = createContext({ module: { exports: {} } });
  runInContext('Object.hasOwn = undefined', context);
  runInContext(result.outputFiles[0].text, context);
  return context.module.exports;
}

const { ensureInstanceMethodFromPrototype } = await loadForLegacyRuntime(
  '../src/features/skin-background/skin-background-instance-method.ts'
);
const { resolveWallPaperOpenMethodHost } = await loadForLegacyRuntime(
  '../src/features/skin-background/skin-runtime.ts'
);

test('旧微端缺少 Object.hasOwn 时仍能定位背景入口', () => {
  const own = Object.assign(Object.create(null), { open() {} });
  assert.equal(resolveWallPaperOpenMethodHost(own, 'open'), own);
  const prototype = { open() {} };
  assert.equal(resolveWallPaperOpenMethodHost(Object.create(prototype), 'open'), prototype);
  assert.equal(resolveWallPaperOpenMethodHost({}, 'open'), null);
});

test('旧微端仍能挂载背景实例方法并保留调用对象与参数', () => {
  const prototype = { open(value) { return this.prefix + value; } };
  const target = Object.assign(Object.create(prototype), { prefix: 'background:' });
  assert.equal(ensureInstanceMethodFromPrototype(target, 'open'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(target, 'open'), true);
  assert.equal(target.open('hall'), 'background:hall');
  const installed = target.open;
  assert.equal(ensureInstanceMethodFromPrototype(target, 'open'), true);
  assert.equal(target.open, installed);
  assert.equal(ensureInstanceMethodFromPrototype(target, 'missing'), false);
});
