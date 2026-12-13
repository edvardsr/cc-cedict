import data from '../data/dictionary.js';
import type {
  SearchConfig,
  DictionaryEntry,
  SearchResults,
  SearchResultsObject,
  SearchResultsArray,
  DictionaryData,
  DictionarySnapshot,
  RawEntry,
  VariantReference,
  Classifier,
  CharacterIndex,
  PinyinIndex,
  RuntimePinyinIndex,
  RuntimeCharacterIndex,
  ProcessedResults,
} from './types.js';

const snapshot = data as DictionarySnapshot;

export default class Cedict {
  private static instance: Cedict;
  public readonly data!: DictionaryData;
  public readonly defaultConfig!: Required<SearchConfig>;
  #traditional?: RuntimeCharacterIndex;
  #simplified?: RuntimeCharacterIndex;

  private convertToTypedArrays(index: CharacterIndex): RuntimeCharacterIndex {
    return Object.fromEntries(Object.entries(index).map(([word, pinyinIndex]) => {
      const readings: RuntimePinyinIndex = Object.fromEntries(
        Object.entries(pinyinIndex).map(([pinyin, [baseIndices, variantIndices]]) => [pinyin, [
          new Uint32Array(baseIndices),
          new Uint32Array(variantIndices),
        ]])
      );
      return [word, readings];
    }));
  }

  constructor() {
    if (Cedict.instance) {
      return Cedict.instance;
    }

    // Keep typed indexes available to callers that access data directly.
    const dictionary = this;
    this.data = {
      all: snapshot.all,
      get traditional() {
        return dictionary.#traditional ??= dictionary.convertToTypedArrays(snapshot.traditional);
      },
      set traditional(index) {
        dictionary.#traditional = index;
      },
      get simplified() {
        return dictionary.#simplified ??= dictionary.convertToTypedArrays(snapshot.simplified);
      },
      set simplified(index) {
        dictionary.#simplified = index;
      },
      variantLookup: snapshot.variantLookup,
      classifierLookup: snapshot.classifierLookup,
    };

    this.defaultConfig = {
      caseSensitiveSearch: true,
      mergeCases: false,
      asObject: true,
      allowVariants: true,
    };

    Cedict.instance = this;
  }

  /**
   * Expand a raw data value into a detailed object.
   * Optimized: Handles new data structure with lookup tables and string/array meanings
   */
  expandValue(val: RawEntry, isVariant: boolean): DictionaryEntry {
    // Optimized: meanings can be string (single) or array (multiple)
    const english = typeof val[3] === 'string' ? [val[3]] : [...val[3]];
    
    // Optimized: Convert variant indices to full references using lookup table
    const variantOf: VariantReference[] = val[4]?.map((idx: number) => {
      const lookup = this.data.variantLookup[idx];
      return {
        traditional: lookup[0],
        simplified: lookup[1],
        pinyin: lookup[2],
      };
    }) || [];

    // Optimized: Convert classifier indices to full tuples using lookup table
    const classifiers: Classifier[] = val[5]?.map((idx: number) => {
      const lookup = this.data.classifierLookup[idx];
      return [lookup[0], lookup[1], lookup[2]];
    }) || [];

    return {
      traditional: val[0],
      simplified: val[1],
      pinyin: val[2],
      english,
      classifiers,
      variant_of: variantOf,
      is_variant: isVariant,
    };
  }

  /**
   * Filter and sort results based on the provided criteria.
   * Optimized: Removed redundant array spreading, uses Uint32Array for better performance
   */
  processResults(
    wordSource: PinyinIndex | RuntimePinyinIndex,
    keysToCheck: string[],
    allowVariants: boolean,
    mergeCases: boolean
  ): ProcessedResults {
    const resultsMap: Record<string, number[]> = {};
    const variantMap: Record<number, boolean> = {};

    for (const key of keysToCheck) {
      const [baseItems, variantItems] = wordSource[key];
      
      // Optimized: Only create combined array when variants exist and are allowed
      const items = allowVariants && variantItems.length > 0
        ? [...baseItems, ...variantItems]
        : baseItems;

      // Optimized: Mark variants directly in map (Set would be better but keeping object for compatibility)
      if (variantItems.length > 0) {
        for (let i = 0; i < variantItems.length; i++) {
          variantMap[variantItems[i]] = true;
        }
      }

      const convertedKey = mergeCases ? key.toLowerCase() : key;
      resultsMap[convertedKey] ??= [];
      resultsMap[convertedKey].push(...items);
    }

    return { resultsMap, variantMap };
  }

  /**
   * Organize and return search results.
   * Optimized: Single-pass iteration, lazy expansion, faster sorting
   */
  formatResults(
    resultsMap: Record<string, number[]>,
    variantMap: Record<number, boolean>,
    allowVariants: boolean,
    asObject: boolean,
    mergeCases: boolean
  ): SearchResultsObject | SearchResultsArray {
    const results: SearchResultsObject | SearchResultsArray = asObject ? {} : [];
    const groups = Object.entries(resultsMap);
    if (groups.length > 1) groups.sort(([a], [b]) => a.localeCompare(b));

    for (const [pinyinKey, indices] of groups) {
      const itemMap: Record<string, DictionaryEntry> = {};
      let uppercaseDefinitions: Map<string, string[]> | undefined;
      
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        const isVariant = variantMap[idx] ?? false;
        
        // Optimized: Skip variants early without expanding
        if (!allowVariants && isVariant) continue;
        
        const item = this.expandValue(this.data.all[idx], isVariant);
        const originalPinyin = item.pinyin;
        if (mergeCases) item.pinyin = originalPinyin.toLowerCase();
        const dedupKey = JSON.stringify([item.traditional, item.simplified, item.pinyin]);
        const existing = itemMap[dedupKey];

        if (mergeCases && originalPinyin !== item.pinyin) {
          // Defer these definitions while retaining the first entry's metadata.
          const deferred = uppercaseDefinitions ??= new Map();
          const definitions = deferred.get(dedupKey);
          if (definitions) definitions.push(...item.english);
          else deferred.set(dedupKey, item.english);
          if (!existing) {
            item.english = [];
            itemMap[dedupKey] = item;
          }
        } else if (existing) {
          existing.english.push(...item.english);
        } else {
          itemMap[dedupKey] = item;
        }
      }

      if (uppercaseDefinitions) {
        for (const [key, definitions] of uppercaseDefinitions) {
          itemMap[key].english.push(...definitions);
        }
      }

      const itemsArray = Object.values(itemMap);
      if (itemsArray.length === 0) continue;
      if (itemsArray.length > 1) {
        itemsArray.sort((a, b) => a.pinyin.localeCompare(b.pinyin));
      }

      if (asObject) {
        (results as SearchResultsObject)[pinyinKey] = itemsArray;
      } else {
        (results as SearchResultsArray).push(...itemsArray);
      }
    }

    return results;
  }

  /**
   * Retrieve words by type (simplified or traditional).
   * Optimized: Better case-insensitive search, faster sorting
   */
  getByWord(
    isSimplified: boolean,
    word: string,
    pinyin: string | null = null,
    configOverrides: SearchConfig = {}
  ): SearchResults {
    const config = { ...this.defaultConfig, ...configOverrides };
    const { allowVariants, asObject, caseSensitiveSearch, mergeCases } = config;
    const dataSource = isSimplified
      ? this.#simplified ?? snapshot.simplified
      : this.#traditional ?? snapshot.traditional;
    if (!Object.prototype.hasOwnProperty.call(dataSource, word)) return null;
    const wordSource = dataSource[word];

    // Optimized: Normalize pinyin once before filtering
    let keysToCheck: string[];
    if (pinyin) {
      if (caseSensitiveSearch) {
        // Fast path: direct check
        keysToCheck = Object.prototype.hasOwnProperty.call(wordSource, pinyin) ? [pinyin] : [];
      } else {
        // Optimized: Normalize search term once
        const normalizedPinyin = pinyin.toLowerCase();
        keysToCheck = Object.keys(wordSource).filter((key) => key.toLowerCase() === normalizedPinyin);
      }
    } else {
      keysToCheck = Object.keys(wordSource);
    }
    
    // Keep case merging's existing source order when selecting entry metadata.
    if (keysToCheck.length > 1) {
      keysToCheck.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    }

    const { resultsMap, variantMap } = this.processResults(wordSource, keysToCheck, allowVariants, mergeCases);
    const formattedResults = this.formatResults(resultsMap, variantMap, allowVariants, asObject, mergeCases);

    return (Array.isArray(formattedResults) ? formattedResults.length : Object.keys(formattedResults).length)
      ? formattedResults
      : null;
  }

  /**
   * Shortcut to retrieve words by their simplified form.
   */
  getBySimplified(word: string, pinyin: string | null = null, configOverrides: SearchConfig = {}): SearchResults {
    return this.getByWord(true, word, pinyin, configOverrides);
  }

  /**
   * Shortcut to retrieve words by their traditional form.
   */
  getByTraditional(word: string, pinyin: string | null = null, configOverrides: SearchConfig = {}): SearchResults {
    return this.getByWord(false, word, pinyin, configOverrides);
  }
}

