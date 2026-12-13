import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// ZIP containing cedict_ts.u8 with one entry: 中國 中国 [Zhong1 guo2] /China/
const archive = Buffer.from(
  'UEsDBBQAAAAIANOTjV0vSCX7KAAAACUAAAAMAAAAY2VkaWN0X3RzLnU4e7Jj7dM53QpPdqx9OnuvQnRURn5euqFCemm+UayCvnNGZl6iPi8XAFBLAQIUABQAAAAIANOTjV0vSCX7KAAAACUAAAAMAAAAAAAAAAAAAAAAAAAAAABjZWRpY3RfdHMudThQSwUGAAAAAAEAAQA6AAAAUgAAAAAA',
  'base64'
);

function npm(cwd, args) {
  const options = { cwd, encoding: 'utf8', timeout: 60_000 };
  if (process.platform === 'win32') {
    // Run npm without a shell so checkout paths containing spaces work.
    const npmCli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    return execFileSync(process.execPath, [npmCli, ...args], options);
  }
  return execFileSync('npm', args, options);
}

test('packed updater reports status, updates the snapshot and preserves it on failure', (context) => {
  const temporary = mkdtempDisposableSync(join(tmpdir(), 'cc-cedict-package-'));
  context.after(() => temporary.remove());
  const cwd = temporary.path;
  const [{ filename }] = JSON.parse(npm(root, ['pack', '--ignore-scripts', '--json', '--pack-destination', cwd]));
  writeFileSync(join(cwd, 'package.json'), '{"name":"cc-cedict-package-test","private":true}');
  npm(cwd, ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0', join(cwd, filename)]);

  const installed = join(cwd, 'node_modules/cc-cedict');
  const snapshot = join(installed, 'data/dictionary.json');
  const metadata = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  const updater = join(installed, metadata.bin['cc-cedict-update']);
  const status = () => JSON.parse(npm(cwd, ['exec', '--no', '--', 'cc-cedict-update', '--status']));
  const original = readFileSync(snapshot);
  const before = status();
  assert.ok(before.entries > 1);
  assert.equal(new Date(before.updated_at).toISOString(), before.updated_at);
  assert.deepEqual(readFileSync(snapshot), original);

  const preload = join(cwd, 'mock-download.mjs');
  const input = join(cwd, 'download.zip');
  writeFileSync(preload, `
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { Readable } from 'node:stream';

https.get = (_url, _options, callback) => {
  const response = Readable.from([readFileSync(new URL('./download.zip', import.meta.url))]);
  response.statusCode = 200;
  queueMicrotask(() => callback(response));
  return new EventEmitter();
};
`);
  const update = () => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, updater], {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
  });

  writeFileSync(input, archive);
  const success = update();
  assert.ifError(success.error);
  assert.equal(success.status, 0, success.stderr);
  const updated = status();
  assert.equal(updated.entries, 1);
  assert.ok(Date.parse(updated.updated_at) > Date.parse(before.updated_at));
  const workingSnapshot = readFileSync(snapshot);
  assert.notDeepEqual(workingSnapshot, original);
  const data = JSON.parse(workingSnapshot);
  assert.equal(data.simplified['中国'], 0);
  assert.deepEqual(data.all[0], ['中國', '中国', 'Zhong1 guo2', 'China']);

  writeFileSync(input, 'invalid ZIP');
  const failure = update();
  assert.ifError(failure.error);
  assert.equal(failure.status, 1, failure.stderr);
  assert.match(failure.stderr, /Update failed/);
  assert.deepEqual(readFileSync(snapshot), workingSnapshot);
  assert.deepEqual(status(), updated);

  const consumer = join(cwd, 'consumer.mts');
  writeFileSync(consumer, `
import cedict, { type SearchResultsArray, type SearchResultsObject } from 'cc-cedict';
const grouped: SearchResultsObject | null = cedict.getBySimplified('中国');
const flat: SearchResultsArray | null = cedict.getByTraditional('中國', null, { asObject: false });
if (grouped?.['Zhong1 guo2'][0]?.english[0] !== 'China' || flat?.[0]?.traditional !== '中國') {
  throw new Error('The updated dictionary could not be used by a package consumer');
}
`);
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--module', 'nodenext', consumer], { cwd });
  execFileSync(process.execPath, [consumer], { cwd });
});
