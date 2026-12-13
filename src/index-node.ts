import { createRequire } from 'node:module';
import Cedict from './cedict.js';
import type { DictionarySnapshot } from './types.js';

const require = createRequire(import.meta.url);
const snapshot = require('../data/dictionary.json') as DictionarySnapshot;
const cedict = new Cedict(snapshot);
Object.freeze(cedict);

export default cedict;
export type * from './index.js';
