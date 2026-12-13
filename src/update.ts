#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { updateDictionary } from './build.js';
import type { DictionarySnapshot } from './types.js';

const args = process.argv.slice(2);
const usage = 'Usage: cc-cedict-update [--status | --help]';

if (args.length === 0) {
  try {
    await updateDictionary();
  } catch (error) {
    console.error('cc-cedict: Update failed. Using the existing dictionary snapshot.', error);
    process.exitCode = 1;
  }
} else if (args.length === 1 && args[0] === '--status') {
  try {
    const file = new URL('../data/dictionary.json', import.meta.url);
    const snapshot = JSON.parse(await readFile(file, 'utf8')) as DictionarySnapshot;
    console.log(JSON.stringify({ updated_at: snapshot.updated_at, entries: snapshot.all.length }, null, 2));
  } catch (error) {
    console.error('cc-cedict: Could not read the dictionary snapshot.', error);
    process.exitCode = 1;
  }
} else if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  console.log(usage);
} else {
  console.error(usage);
  process.exitCode = 1;
}
