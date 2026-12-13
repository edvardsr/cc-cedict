import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { REGEX, parseLine, parseMeanings, parseVariant, refreshDictionary } from '../src/build.js';
import type { DictionarySnapshot } from '../src/types.js';

describe('Build Script - Line Parsing', () => {
  describe('parseLine', () => {
    it('should parse a basic CC-CEDICT line', () => {
      const line = '中國 中国 [Zhong1 guo2] /China/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('中國'); // traditional
      expect(result![1]).toBe('中国'); // simplified
      expect(result![2]).toBe('Zhong1 guo2'); // pinyin
      expect(result![3]).toContain('China'); // meanings
    });

    it('should parse a line with multiple meanings', () => {
      const line = '前邊 前边 [qian2 bian5] /front/the front side/in front of/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![3]).toContain('front');
      expect(result![3]).toContain('the front side');
      expect(result![3]).toContain('in front of');
      expect(result![3].length).toBe(3);
    });

    it('should parse a line with classifiers', () => {
      const line = '家具 家具 [jia1 ju4] /furniture/CL:件[jian4],套[tao4]/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![3]).toContain('furniture');
      expect(result![5]).toBeDefined(); // classifiers
      expect(result![5].length).toBe(2);
      expect(result![5][0][2]).toBe('jian4'); // first classifier pinyin
      expect(result![5][1][2]).toBe('tao4'); // second classifier pinyin
    });

    it('should parse a line with variants', () => {
      const line = '家俱 家俱 [jia1 ju4] /variant of 家具[jia1 ju4]/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![4]).toBeDefined(); // variant_of
      expect(result![4].length).toBeGreaterThan(0);
      expect(result![4][0][0]).toBe('家具'); // simplified/traditional of variant (tuple format)
      expect(result![4][0][2]).toBe('jia1 ju4'); // pinyin of variant (tuple format)
    });

    it('should skip comment lines', () => {
      const line = '# This is a comment';
      const result = parseLine(line);
      expect(result).toBeNull();
    });

    it('should skip empty lines', () => {
      const result = parseLine('');
      expect(result).toBeNull();
      
      const result2 = parseLine('   ');
      expect(result2).toBeNull();
    });

    it('rejects a pinyin field without a closing bracket', () => {
      expect(parseLine('中國 中国 [Zhong1 guo2 /China/')).toBeNull();
    });

    it('should handle lines with mixed tone numbers', () => {
      const line = '你好 你好 [ni3 hao3] /hello/hi/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('ni3 hao3');
    });

    it('should handle neutral tone (5th tone)', () => {
      const line = '前邊兒 前边儿 [qian2 bian5 r5] /erhua variant of 前邊|前边[qian2 bian5]/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('qian2 bian5 r5');
      expect(result![2]).toContain('r5'); // neutral tone
    });

    it('should handle capitalized pinyin (proper nouns)', () => {
      const line = '張 张 [Zhang1] /surname Zhang/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('Zhang1');
      expect(result![3]).toContain('surname Zhang');
    });
  });

  describe('parseMeanings', () => {
    it('should parse simple meanings', () => {
      const input = 'China/country/nation';
      const result = parseMeanings(input);
      
      expect(result.meanings).toContain('China');
      expect(result.meanings).toContain('country');
      expect(result.meanings).toContain('nation');
    });

    it('should extract classifiers from meanings', () => {
      const input = 'furniture/CL:件[jian4],套[tao4]';
      const result = parseMeanings(input);
      
      expect(result.meanings).toContain('furniture');
      expect(result.classifiers.length).toBe(2);
      expect(result.classifiers[0][2]).toBe('jian4');
      expect(result.classifiers[1][2]).toBe('tao4');
    });

    it('should extract variant information', () => {
      const input = '/variant of 家具[jia1 ju4]/';
      const result = parseMeanings(input);
      
      expect(result.variant_of.length).toBeGreaterThan(0);
      expect(result.variant_of[0][0]).toBe('家具');
      expect(result.variant_of[0][2]).toBe('jia1 ju4');
      // The variant info is extracted; check it's not in the main meanings list
      // (it might have an empty string, which is fine)
      expect(result.variant_of.length).toBeGreaterThan(0);
    });

    it('retains multiple variant references from a single meaning', () => {
      const { variant_of } = parseMeanings('variant of 甲[jia3], variant of 乙[yi3]');
      expect(variant_of).toEqual([['甲', '甲', 'jia3'], ['乙', '乙', 'yi3']]);
    });

    it('should handle both meanings and classifiers in same entry', () => {
      const input = 'furniture/home furnishings/CL:件[jian4],套[tao4]';
      const result = parseMeanings(input);
      
      expect(result.meanings).toContain('furniture');
      expect(result.meanings).toContain('home furnishings');
      expect(result.classifiers.length).toBe(2);
    });

    it('should handle variant with traditional and simplified forms', () => {
      const input = 'variant of 家具|傢具[jia1 ju4]';
      const result = parseMeanings(input);
      
      expect(result.variant_of.length).toBeGreaterThan(0);
      expect(result.variant_of[0][0]).toBe('家具'); // simplified
      expect(result.variant_of[0][1]).toBe('傢具'); // traditional
    });

    it('should skip empty meanings', () => {
      const input = '/China//country/';
      const result = parseMeanings(input);
      
      expect(result.meanings).toContain('China');
      expect(result.meanings).toContain('country');
      expect(result.meanings.length).toBe(2); // Empty one should be skipped
    });

    it('should handle meanings with forward slashes in them', () => {
      const input = 'and/or/either...or...';
      const result = parseMeanings(input);
      
      expect(result.meanings).toContain('and');
      expect(result.meanings).toContain('or');
      expect(result.meanings).toContain('either...or...');
    });
  });

  describe('parseVariant', () => {
    it('should parse a simple variant', () => {
      const input = '家具[jia1 ju4]';
      const result = parseVariant(input);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('家具');
      expect(result![1]).toBe('家具');
      expect(result![2]).toBe('jia1 ju4');
    });

    it('should parse a variant with traditional and simplified forms', () => {
      const input = '家具|傢具[jia1 ju4]';
      const result = parseVariant(input);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('家具'); // simplified
      expect(result![1]).toBe('傢具'); // traditional
      expect(result![2]).toBe('jia1 ju4');
    });

    it('should parse a classifier', () => {
      const input = '件[jian4]';
      const result = parseVariant(input);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('件');
      expect(result![1]).toBe('件');
      expect(result![2]).toBe('jian4');
    });

    it('should handle variant without pinyin', () => {
      const input = '家具';
      const result = parseVariant(input);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('家具');
      expect(result![1]).toBe('家具');
      expect(result![2]).toBeNull();
    });

    it('should return undefined for empty input', () => {
      const result = parseVariant('');
      expect(result).toBeUndefined();
    });

    it('should handle multi-character pinyin', () => {
      const input = '前边[qian2 bian5]';
      const result = parseVariant(input);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('qian2 bian5');
    });
  });

  describe('Regex Patterns', () => {
    it('should match variant_of pattern', () => {
      const text = 'variant of 家具[jia1 ju4]';
      const matches = text.match(REGEX.variant_of);
      
      expect(matches).not.toBeNull();
      expect(matches![0]).toContain('variant of');
    });

    it('should match classifier pattern', () => {
      const text = 'CL:件[jian4],套[tao4]';
      const matches = text.match(REGEX.classifiers);
      
      expect(matches).not.toBeNull();
      expect(matches![0]).toBe('CL:件[jian4],套[tao4]');
    });

    it('should match pinyin pattern', () => {
      const text = 'ni3 hao3 ma5';
      const matches = text.match(REGEX.pinyin);
      
      expect(matches).not.toBeNull();
      expect(matches!.length).toBe(3);
      expect(matches).toContain('ni3');
      expect(matches).toContain('hao3');
      expect(matches).toContain('ma5');
    });

    it('should match line pattern to extract definitions', () => {
      const line = '中國 中国 [Zhong1 guo2] /China/Middle Kingdom/';
      const matches = line.match(REGEX.line);
      
      expect(matches).not.toBeNull();
      expect(matches![1]).toContain('China');
      expect(matches![1]).toContain('Middle Kingdom');
    });
  });

  describe('Edge Cases', () => {
    it('should handle lines with special Unicode characters', () => {
      const line = '㐀 㐀 [qiu1] /archaic variant of 丘[qiu1]/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('㐀');
    });

    it('should handle lines with variation selectors', () => {
      // Some Chinese characters can have variation selectors
      const line = '邊 边 [bian1] /side/edge/margin/border/boundary/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('邊');
      expect(result![3].length).toBeGreaterThan(0);
    });

    it('should handle malformed lines gracefully', () => {
      const malformed = 'not a valid line';
      const result = parseLine(malformed);
      
      // Should return null for invalid format
      expect(result).toBeNull();
    });

    it('should handle lines with only traditional=simplified', () => {
      const line = '人 人 [ren2] /person/people/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('人');
      expect(result![1]).toBe('人');
    });
  });

  describe('Real CC-CEDICT Examples', () => {
    it('should correctly parse 中國/中国', () => {
      const line = '中國 中国 [Zhong1 guo2] /China/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('中國');
      expect(result![1]).toBe('中国');
      expect(result![2]).toBe('Zhong1 guo2');
      expect(result![3]).toEqual(['China']);
      expect(result![4]).toEqual([]); // no variants
      expect(result![5]).toEqual([]); // no classifiers
    });

    it('should correctly parse 前邊/前边', () => {
      const line = '前邊 前边 [qian2 bian5] /front/the front side/in front of/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![0]).toBe('前邊');
      expect(result![1]).toBe('前边');
      expect(result![2]).toBe('qian2 bian5');
      expect(result![3]).toHaveLength(3);
    });

    it('should correctly parse 張/张 with zhang1', () => {
      const line = '張 张 [zhang1] /to open up/to spread/sheet of paper/classifier for flat objects, sheet/classifier for votes/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('zhang1');
      expect(result![3]).toContain('to open up');
      expect(result![3]).toContain('to spread');
    });

    it('should correctly parse 張/张 with Zhang1 (surname)', () => {
      const line = '張 张 [Zhang1] /surname Zhang/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![2]).toBe('Zhang1');
      expect(result![3]).toContain('surname Zhang');
    });

    it('should correctly parse 家具 with classifiers', () => {
      const line = '家具 家具 [jia1 ju4] /furniture/CL:件[jian4],套[tao4]/';
      const result = parseLine(line);
      
      expect(result).not.toBeNull();
      expect(result![3]).toEqual(['furniture']);
      expect(result![5]).toHaveLength(2);
      expect(result![5][0]).toEqual(['件', '件', 'jian4']);
      expect(result![5][1]).toEqual(['套', '套', 'tao4']);
    });
  });
});

describe('Build Script - Data Validation', () => {
  const file = new URL('../data/dictionary.json', import.meta.url);
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8')) as DictionarySnapshot;

  it('loads a nonempty snapshot with a valid timestamp', () => {
    expect(snapshot.all.length).toBeGreaterThan(0);
    expect(new Date(snapshot.updated_at).toISOString()).toBe(snapshot.updated_at);
  });

  it('indexes every base entry and resolves every variant and classifier reference', () => {
    for (const [index, wordField] of [[snapshot.traditional, 0], [snapshot.simplified, 1]] as const) {
      const baseIds = new Set<number>();
      const brokenBuckets: Array<[string, string]> = [];
      for (const [word, stored] of Object.entries(index)) {
        const readings = stored ?? snapshot.traditional[word];
        if (typeof readings === 'number') {
          const entry = snapshot.all[readings];
          if (entry?.[wordField] !== word) brokenBuckets.push([word, 'invalid headword entry']);
          baseIds.add(readings);
          continue;
        }
        if (!readings) {
          brokenBuckets.push([word, 'missing shared index']);
          continue;
        }
        for (const [pinyin, bucket] of Object.entries(readings)) {
          const [bases, variants] = typeof bucket === 'number' ? [[bucket], []] : bucket;
          if (bases.some(id => snapshot.all[id]?.[wordField] !== word || snapshot.all[id]?.[2] !== pinyin)
            || variants.some(id => !snapshot.all[id])) {
            brokenBuckets.push([word, pinyin]);
          }
          for (const id of bases) baseIds.add(id);
        }
      }
      expect(brokenBuckets).toEqual([]);
      expect(baseIds.size).toBe(snapshot.all.length);
    }

    expect(snapshot.all.find(entry => entry[4]?.some(id => !snapshot.variantLookup[id])
      || entry[5]?.some(id => !snapshot.classifierLookup[id]))).toBeUndefined();
  });
});

describe('Build Script - Snapshot Refresh', () => {
  const previous = 'export default "previous snapshot";';
  const valid = '中國 中国 [Zhong1 guo2] /China/';
  let directory: string;
  let destination: string;

  const mockArchive = (source?: string) => {
    const files = source === undefined ? [] : [{
      path: 'cedict_ts.u8',
      buffer: async () => Buffer.from(source),
    }];
    vi.spyOn(unzipper.Open, 'file').mockResolvedValue(
      { files } as Awaited<ReturnType<typeof unzipper.Open.file>>
    );
  };

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cedict-test-'));
    destination = path.join(directory, 'dictionary.json');
    fs.writeFileSync(destination, previous);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(destination, { force: true });
    fs.rmdirSync(directory);
  });

  it('publishes the new data and timestamp together', async () => {
    mockArchive([
      valid,
      '中華 中华 [Zhong1 hua2] /variant of 中國|中国[Zhong1 guo2]/',
      '人民 人民 [ren2 min2] /the people/',
      '家具 家具 [jia1 ju4] /furniture/CL:件[jian4]/',
    ].join('\n'));
    await refreshDictionary('fixture.zip', destination);

    const snapshot = JSON.parse(fs.readFileSync(destination, 'utf8')) as DictionarySnapshot;
    expect(snapshot.all[0]).toEqual(['中國', '中国', 'Zhong1 guo2', 'China']);
    expect(snapshot.all[1]?.[4]).toEqual([0]);
    expect(snapshot.all[1]).toHaveLength(5);
    expect(snapshot.all[3]).toEqual(['家具', '家具', 'jia1 ju4', 'furniture', null, [0]]);
    expect(snapshot.traditional['中國']).toEqual({ 'Zhong1 guo2': [[0], [1]] });
    expect(snapshot.simplified['中国']).toEqual({ 'Zhong1 guo2': [[0], [1]] });
    expect(snapshot.simplified['中华']).toBe(1);
    expect(snapshot.traditional['人民']).toBe(2);
    expect(snapshot.simplified['人民']).toBeNull();
    expect(new Date(snapshot.updated_at).toISOString()).toBe(snapshot.updated_at);
    expect(fs.readdirSync(directory)).toEqual(['dictionary.json']);
  });

  it.each([
    [undefined, 'not found'],
    ['# empty', 'No CC-CEDICT entries'],
    [valid + '\ninvalid entry', 'Malformed CC-CEDICT entry on line 2'],
  ])('preserves the previous snapshot when archive data is unusable (%s)', async (source, error) => {
    mockArchive(source);
    await expect(refreshDictionary('fixture.zip', destination)).rejects.toThrow(error);
    expect(fs.readFileSync(destination, 'utf8')).toBe(previous);
  });

  it('preserves the previous snapshot when publishing fails', async () => {
    mockArchive(valid);
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('injected publish failure');
    });

    await expect(refreshDictionary('fixture.zip', destination)).rejects.toThrow('injected publish failure');
    expect(fs.readFileSync(destination, 'utf8')).toBe(previous);
    expect(fs.readdirSync(directory)).toEqual(['dictionary.json']);
  });
});

