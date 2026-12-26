/**
 * Term matching: a precomputed index of titles, slugs and aliases, plus bounded
 * Levenshtein matching for typos (distance ≤ 2).
 */

import { TermObject } from '../types'
import { getCacheVersion } from '../cache/termCache'
import { normalise } from './normalise'

// Re-exported so existing importers keep a single normalise source without each
// having to know where it now lives.
export { normalise }

const MAX_DISTANCE = 2

/** Normalised form used for every index key and query. */
export function matchKey(input: string): string {
  return normalise(input, { stripPunctuation: true })
}

export interface IndexKey {
  key:  string
  term: TermObject
}

export interface TermIndex {
  /** Titles, slugs and unambiguous aliases, by normalised key. */
  exact:    Map<string, TermObject>
  /** The subset of `exact` that is safe to look for in free prose. */
  scan:     Map<string, TermObject>
  /** `scan` keys bucketed by length, so typo checks skip impossible lengths. */
  scanByLength: Map<number, IndexKey[]>
  /** Acronyms from titles, e.g. "DEA". Matched case-sensitively in prose. */
  acronyms: Map<string, TermObject>
  /** Word count of the longest `scan` key. */
  maxWords: number
}

interface Alias {
  text:     string
  /** Too generic to look for in prose, e.g. "False Positive" from "False Positive (Market)". */
  lookupOnly?: boolean
  acronym?: boolean
}

/**
 * Derives the other names a title spells out: "Decision Execution Autonomy (DEA)"
 * also answers to both halves, and "Judgment Layer / Execution Layer" to each side.
 */
function titleAliases(title: string): Alias[] {
  const qualified = title.match(/^(.+?)\s*\(([^)]+)\)$/)
  if (qualified) {
    const [, base, qualifier] = qualified
    if (/^[A-Z][A-Z0-9]+$/.test(qualifier)) {
      return [{ text: base }, { text: qualifier, acronym: true }]
    }
    // A list such as "T1 / T2 / T3" is not a name for the term.
    if (qualifier.includes('/')) return [{ text: base }]
    if (qualifier.includes(' ')) return [{ text: base }, { text: qualifier }]
    return [{ text: base, lookupOnly: true }]
  }
  if (title.includes(' / ')) return title.split(' / ').map((text) => ({ text }))
  return []
}

function buildIndex(cache: Map<string, TermObject>): TermIndex {
  const exact    = new Map<string, TermObject>()
  const scan     = new Map<string, TermObject>()
  const acronyms = new Map<string, TermObject>()

  // Canonical names first, so an alias can never shadow a real entry.
  for (const term of cache.values()) {
    for (const key of [matchKey(term.title), matchKey(term.slug)]) {
      if (!key) continue
      if (!exact.has(key)) exact.set(key, term)
      if (!scan.has(key))  scan.set(key, term)
    }
  }

  // An alias claimed by two different terms is ambiguous, so neither gets it.
  const aliases = new Map<string, { alias: Alias; term: TermObject } | null>()
  for (const term of cache.values()) {
    for (const alias of titleAliases(term.title)) {
      const key = matchKey(alias.text)
      if (!key || exact.has(key)) continue
      aliases.set(key, aliases.has(key) ? null : { alias, term })
    }
  }
  for (const [key, entry] of aliases) {
    if (!entry) continue
    exact.set(key, entry.term)
    if (entry.alias.acronym) {
      // Two-letter acronyms ("ID") are ordinary words in prose.
      if (entry.alias.text.length >= 3) acronyms.set(entry.alias.text, entry.term)
    } else if (!entry.alias.lookupOnly) {
      scan.set(key, entry.term)
    }
  }

  const scanByLength = new Map<number, IndexKey[]>()
  let maxWords = 0
  for (const [key, term] of scan) {
    const bucket = scanByLength.get(key.length)
    if (bucket) bucket.push({ key, term })
    else scanByLength.set(key.length, [{ key, term }])
    maxWords = Math.max(maxWords, key.split(' ').length)
  }

  return { exact, scan, scanByLength, acronyms, maxWords }
}

// Rebuilt only when the cache changes (version bump, different Map, or a size
// that differs from what we indexed).
let index: TermIndex | null = null
let indexedCache: Map<string, TermObject> | null = null
let indexedVersion = -1
let indexedSize = -1

export function getTermIndex(cache: Map<string, TermObject>): TermIndex {
  const version = getCacheVersion()
  if (!index || cache !== indexedCache || version !== indexedVersion || cache.size !== indexedSize) {
    index = buildIndex(cache)
    indexedCache = cache
    indexedVersion = version
    indexedSize = cache.size
  }
  return index
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Computes the Levenshtein edit distance between two strings.
 */
export function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length

  // Allocate two rows (current and previous) — O(n) space
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  let curr = new Array<number>(n + 1)

  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(
        prev[j] + 1,       // deletion
        curr[j - 1] + 1,   // insertion
        prev[j - 1] + cost // substitution
      )
    }
    ;[prev, curr] = [curr, prev]
  }

  return prev[n]
}

/**
 * Returns the edit distance between two strings, or null as soon as it is known
 * to exceed `max`. Most comparisons end after a few rows.
 */
export function levenshteinWithin(a: string, b: string, max: number): number | null {
  if (Math.abs(a.length - b.length) > max) return null

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  let curr = new Array<number>(b.length + 1)

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      if (curr[j] < rowMin) rowMin = curr[j]
    }
    if (rowMin > max) return null
    ;[prev, curr] = [curr, prev]
  }

  return prev[b.length] <= max ? prev[b.length] : null
}

/**
 * Finds the term whose title, slug or alias is closest to the input, at
 * Levenshtein distance ≤ 2, or null if nothing is that close.
 *
 * Short inputs (≤ 4 characters) only match exactly, so generic words do not
 * resolve to a term.
 *
 * @param input - raw user-provided term string
 * @param cache - the full in-memory term cache
 */
export function fuzzyFindTerm(
  input: string,
  cache: Map<string, TermObject>
): TermObject | null {
  const query = matchKey(input)
  if (!query || cache.size === 0) return null

  const { exact } = getTermIndex(cache)
  const exactMatch = exact.get(query)
  if (exactMatch) return exactMatch
  if (query.length <= 4) return null

  let bestMatch: TermObject | null = null
  let limit = MAX_DISTANCE
  for (const [key, term] of exact) {
    // Short keys (mostly acronyms) are a couple of edits from ordinary words.
    if (key.length <= 4) continue
    const distance = levenshteinWithin(query, key, limit)
    if (distance === null) continue
    bestMatch = term
    if (distance <= 1) break
    limit = distance - 1
  }
  return bestMatch
}

// Words people use interchangeably with the Lexicon's "business".
const BUSINESS_SYNONYMS = new Set(['company', 'firm', 'startup', 'enterprise'])

/**
 * Resolves a user's phrasing to a term. Goes beyond fuzzyFindTerm by ignoring a
 * leading article, treating "company" and similar as "business", and accepting
 * the opening words of a title when they identify exactly one term.
 */
export function findTermByPhrase(
  input: string,
  cache: Map<string, TermObject>
): TermObject | null {
  const direct = fuzzyFindTerm(input, cache)
  if (direct) return direct

  const query = matchKey(input).replace(/^(the|an|a) /, '')
  if (!query) return null

  const withSynonyms = query
    .split(' ')
    .map((word) => (BUSINESS_SYNONYMS.has(word) ? 'business' : word))
    .join(' ')

  return fuzzyFindTerm(query, cache)
    ?? getTermIndex(cache).exact.get(withSynonyms)
    ?? findByOpeningWords(query, cache)
}

/** Matches "stewardship" to "Stewardship Model" when no other title opens that way. */
function findByOpeningWords(query: string, cache: Map<string, TermObject>): TermObject | null {
  if (query.length <= 4) return null
  const matches = [...cache.values()].filter((term) => matchKey(term.title).startsWith(`${query} `))
  if (matches.length !== 1) return null

  // One word of a long title is too little to go on.
  const titleWords = matchKey(matches[0].title).split(' ').length
  return query.split(' ').length * 2 >= titleWords ? matches[0] : null
}
