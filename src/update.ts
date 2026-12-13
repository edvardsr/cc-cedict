#!/usr/bin/env node
import { updateDictionary } from './build.js';

const args = process.argv.slice(2);
const usage = 'Usage: cc-cedict-update [--help]';

if (args.length === 0) {
  try {
    await updateDictionary();
  } catch (error) {
    console.error('cc-cedict: Update failed. Using the existing dictionary snapshot.', error);
    process.exitCode = 1;
  }
} else if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  console.log(usage);
} else {
  console.error(usage);
  process.exitCode = 1;
}
