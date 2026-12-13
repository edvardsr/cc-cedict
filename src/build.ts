import fs from 'node:fs';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import unzipper from 'unzipper';
import type {
  CharacterIndex,
  Classifier,
  DictionarySnapshot,
  ParsedLine,
  ParsedMeanings,
  RawEntry,
  SnapshotHeadwordIndex,
  StoredEntry,
  VariantTuple,
} from './types.js';

const cedictUrl = 'https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.zip';
const snapshotPath = fileURLToPath(new URL('../data/dictionary.json', import.meta.url));

export const REGEX = {
  line: /\/(.*)/s,
  variant_of: /(variant of (([\p{Unified_Ideograph}\u3006\u3007][\ufe00-\ufe0f\u{e0100}-\u{e01ef}]?){1,})?(\|([\p{Unified_Ideograph}\u3006\u3007][\ufe00-\ufe0f\u{e0100}-\u{e01ef}]?){1,})?(\[([^\]]*))?)/gmu,
  classifiers: /(CL:((([\p{Unified_Ideograph}\u3006\u3007][\ufe00-\ufe0f\u{e0100}-\u{e01ef}]?){1,})?(\|([\p{Unified_Ideograph}\u3006\u3007][\ufe00-\ufe0f\u{e0100}-\u{e01ef}]?){1,})?(\[([^\]]*)\]),?)+)/gmu,
  pinyin: /([A-Za-z\:]+[0-9])/g,
};

const info = (message: string): void => {
  const logLevel = process.env.npm_config_loglevel;
  if (logLevel !== 'silent' && logLevel !== 'error') {
    console.error(`cc-cedict: ${message}`);
  }
};

const downloadFile = async (url: string, destination: string): Promise<void> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      https.get(url, { signal: controller.signal }, resolve).once('error', reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`Failed to download '${url}' (HTTP ${response.statusCode})`);
    }
    await pipeline(response, fs.createWriteStream(destination), { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
};

const downloadDictionary = async (destination: string): Promise<void> => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await downloadFile(cedictUrl, destination);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      info(`Download attempt ${attempt} failed. Retrying. ${String(error)}`);
    }
  }
};

const addToIndex = (
  index: CharacterIndex,
  word: string,
  pinyin: string,
  entryId: number,
  isVariant: boolean
): void => {
  const readings = index[word] ??= Object.create(null);
  const bucket = readings[pinyin] ??= [[], []];
  bucket[isVariant ? 1 : 0].push(entryId);
};

const addToLookup = (
  [traditional, simplified, pinyin]: VariantTuple,
  ids: Map<string, number>,
  entries: Classifier[]
): number => {
  const key = JSON.stringify([traditional, simplified, pinyin]);
  const existingId = ids.get(key);
  if (existingId !== undefined) return existingId;
  const id = entries.length;
  ids.set(key, id);
  entries.push([traditional, simplified, pinyin ?? '']);
  return id;
};

const compactHeadword = (index: SnapshotHeadwordIndex, all: StoredEntry[]): SnapshotHeadwordIndex => {
  if (typeof index === 'number') return index;
  const readings = Object.entries(index).map(([pinyin, bucket]) => [
    pinyin,
    typeof bucket !== 'number' && bucket[0].length === 1 && bucket[1].length === 0 ? bucket[0][0] : bucket,
  ] as const);

  if (readings.length === 1) {
    const [pinyin, bucket] = readings[0];
    if (typeof bucket === 'number' && all[bucket][2] === pinyin) return bucket;
  }
  return Object.fromEntries(readings);
};

const compactEntry = ([traditional, simplified, pinyin, meanings, variants, classifiers]: StoredEntry): StoredEntry => {
  const entry: StoredEntry = [traditional, simplified, pinyin, meanings];
  if (classifiers?.length) {
    entry.push(variants?.length ? variants : null, classifiers);
  } else if (variants?.length) {
    entry.push(variants);
  }
  return entry;
};

export const compactSnapshot = (snapshot: DictionarySnapshot): DictionarySnapshot => {
  const { all, traditional, simplified } = snapshot;
  const compactTraditional = Object.fromEntries(
    Object.entries(traditional).map(([headword, readings]) => [headword, compactHeadword(readings, all)])
  );
  const compactSimplified = Object.fromEntries(
    Object.entries(simplified).map(([headword, readings]) => {
      if (readings === null) return [headword, null];
      const compact = compactHeadword(readings, all);
      // Comparing the encoding also checks reading and entry order.
      const shared = Object.prototype.hasOwnProperty.call(compactTraditional, headword)
        && JSON.stringify(compactTraditional[headword]) === JSON.stringify(compact);
      return [headword, shared ? null : compact];
    })
  );
  return {
    ...snapshot,
    all: all.map(compactEntry),
    traditional: compactTraditional,
    simplified: compactSimplified,
  };
};

const readDictionary = async (archivePath: string): Promise<DictionarySnapshot> => {
  const archive = await unzipper.Open.file(archivePath);
  const file = archive.files.find((entry) => entry.path === 'cedict_ts.u8');
  if (!file) throw new Error('cedict_ts.u8 not found in the ZIP file');

  const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.buffer());
  const all: RawEntry[] = [];
  const traditional: CharacterIndex = Object.create(null);
  const simplified: CharacterIndex = Object.create(null);
  const variantLookup: Classifier[] = [];
  const classifierLookup: Classifier[] = [];
  const variantIds = new Map<string, number>();
  const classifierIds = new Map<string, number>();

  for (const [lineNumber, rawLine] of source.split('\n').entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parsed = parseLine(line);
    if (!parsed) throw new Error(`Malformed CC-CEDICT entry on line ${lineNumber + 1}`);
    const [trad, simp, pinyin, meanings, variants, classifiers] = parsed;
    const entryId = all.length;
    const existing = traditional[trad]?.[pinyin]?.[0];
    if (existing?.some((id) => all[id][1] === simp)) {
      throw new Error(`Duplicate CC-CEDICT entry on line ${lineNumber + 1}`);
    }
    all.push([
      trad,
      simp,
      pinyin,
      meanings.length === 1 ? meanings[0] : meanings,
      variants.map((variant) => addToLookup(variant, variantIds, variantLookup)),
      classifiers.map((classifier) => addToLookup(classifier, classifierIds, classifierLookup)),
    ]);
    addToIndex(traditional, trad, pinyin, entryId, false);
    addToIndex(simplified, simp, pinyin, entryId, false);
  }

  if (all.length === 0) throw new Error('No CC-CEDICT entries found in the ZIP file');

  for (const [entryId, entry] of all.entries()) {
    for (const referenceId of entry[4]) {
      const [trad, simp, pinyin] = variantLookup[referenceId];
      if (!pinyin) continue;
      addToIndex(traditional, trad, pinyin, entryId, true);
      addToIndex(simplified, simp, pinyin, entryId, true);
    }
  }

  return compactSnapshot({
    updated_at: new Date().toISOString(),
    all,
    variantLookup,
    classifierLookup,
    traditional,
    simplified,
  });
};

export const refreshDictionary = async (archivePath: string, destination: string): Promise<void> => {
  const snapshot = await readDictionary(archivePath);
  const stagingDirectory = fs.mkdtempSync(path.join(path.dirname(destination), '.cedict-'));
  const staged = path.join(stagingDirectory, 'dictionary.json');
  try {
    fs.writeFileSync(staged, JSON.stringify(snapshot));
    fs.renameSync(staged, destination);
  } finally {
    fs.rmSync(staged, { force: true });
    fs.rmdirSync(stagingDirectory);
  }
};

export const parseLine = (line: string): ParsedLine => {
  line = line.trim();
  if (!line || line.startsWith('#')) return null;
  const [heading, definitions] = line.split(REGEX.line);
  if (definitions === undefined) return null;
  const fields = /^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s*$/u.exec(heading);
  if (!fields) return null;
  const [, traditional, simplified, pinyin] = fields;
  const { meanings, variant_of, classifiers } = parseMeanings(definitions);
  return [traditional, simplified, pinyin, meanings, variant_of, classifiers];
};

export const parseMeanings = (input: string): ParsedMeanings => {
  const result: ParsedMeanings = { meanings: [], variant_of: [], classifiers: [] };
  const variantKeys = new Set<string>();
  const classifierKeys = new Set<string>();

  for (const meaning of input.replace('\r', '').split('/')) {
    const trimmed = meaning.trim();
    if (!trimmed) continue;

    const variants = trimmed.match(REGEX.variant_of) ?? [];
    for (const match of variants) {
      const variant = parseVariant(match.slice('variant of '.length));
      if (!variant) continue;
      const key = JSON.stringify(variant);
      if (!variantKeys.has(key)) {
        variantKeys.add(key);
        result.variant_of.push(variant);
      }
    }

    const classifiers = trimmed.match(REGEX.classifiers)?.[0];
    if (classifiers) {
      for (const value of classifiers.slice('CL:'.length).split(',')) {
        const classifier = parseVariant(value);
        if (!classifier) continue;
        const key = JSON.stringify(classifier);
        if (!classifierKeys.has(key)) {
          classifierKeys.add(key);
          result.classifiers.push(classifier);
        }
      }
    }

    if (variants[0] !== trimmed && classifiers !== trimmed) result.meanings.push(trimmed);
  }

  return result;
};

export const parseVariant = (input: string): VariantTuple | undefined => {
  const [chars, pinyinPart] = input.split('[');
  const [traditional, simplified] = chars.split('|');
  if (!traditional) return undefined;
  const pinyin = pinyinPart?.match(REGEX.pinyin)?.join(' ') || null;
  return [traditional, simplified || traditional, pinyin];
};

export const updateDictionary = async (): Promise<void> => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cedict-'));
  const archive = path.join(directory, 'cedict.zip');
  try {
    info('Downloading CC-CEDICT dictionary...');
    await downloadDictionary(archive);
    info('Updating CC-CEDICT dictionary...');
    await refreshDictionary(archive, snapshotPath);
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmdirSync(directory);
  }
  info('Dictionary updated.');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void updateDictionary().catch((error: unknown) => {
    console.error('cc-cedict: Update failed. Using the existing dictionary snapshot.', error);
  });
}

