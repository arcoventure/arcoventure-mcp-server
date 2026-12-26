/**
 * Finds Lexicon terms in free text.
 *
 * Matches exact names (any title length, regardless of surrounding punctuation),
 * plurals and single-character typos. Runs synchronously on the request path, so
 * each distinct phrase is checked once and typo checks are bounded.
 */

import { TermObject } from '../types'
import { getTermIndex, levenshteinWithin, TermIndex } from './fuzzyMatch'

export interface TermOccurrence {
  term:     TermObject
  /** The words as written in the text. */
  matched:  string
  /** The sentence they appear in. */
  sentence: string
}

interface Token { text: string; lower: string; start: number; end: number }
interface Match { term: TermObject; exact: boolean }
interface Span extends Match { from: number; to: number }

// Below this length, one edit is enough to turn a common phrase into a term.
const MIN_TYPO_LENGTH = 8

export function detectTerms(text: string, cache: Map<string, TermObject>): TermOccurrence[] {
  const index = getTermIndex(cache)
  const memo  = new Map<string, Match | null>()
  const found: TermOccurrence[] = []

  for (const sentence of splitSentences(text)) {
    const tokens = tokenise(sentence)
    const spans: Span[] = []

    for (let from = 0; from < tokens.length; from++) {
      const acronym = index.acronyms.get(tokens[from].text)
      if (acronym) spans.push({ term: acronym, exact: true, from, to: from })

      // One word longer than the longest name, so "co-ordination tax" still matches.
      let phrase = ''
      for (let to = from; to < tokens.length && to - from <= index.maxWords; to++) {
        phrase = phrase ? `${phrase} ${tokens[to].lower}` : tokens[to].lower
        let match = memo.get(phrase)
        if (match === undefined) {
          match = matchPhrase(phrase, index)
          memo.set(phrase, match)
        }
        if (match) spans.push({ ...match, from, to })
      }
    }

    for (const span of withoutOverlaps(spans)) {
      found.push({
        term:     span.term,
        matched:  sentence.slice(tokens[span.from].start, tokens[span.to].end),
        sentence,
      })
    }
  }

  return found
}

/** Splits on sentence ends, blank lines, and Markdown list, heading or quote lines. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?]["”’')\]]{0,3})\s+|\n[ \t]*(?:\n|(?=[-*#>]))/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

function tokenise(sentence: string): Token[] {
  return [...sentence.matchAll(/[A-Za-z0-9]+/g)].map((m) => ({
    text:  m[0],
    lower: m[0].toLowerCase(),
    start: m.index!,
    end:   m.index! + m[0].length,
  }))
}

function matchPhrase(phrase: string, index: TermIndex): Match | null {
  const exact = index.scan.get(phrase)
    ?? (phrase.endsWith('s')  ? index.scan.get(phrase.slice(0, -1)) : undefined)
    ?? (phrase.endsWith('es') ? index.scan.get(phrase.slice(0, -2)) : undefined)
  if (exact) return { term: exact, exact: true }

  if (phrase.length < MIN_TYPO_LENGTH) return null
  for (let length = phrase.length - 1; length <= phrase.length + 1; length++) {
    for (const { key, term } of index.scanByLength.get(length) ?? []) {
      if (levenshteinWithin(phrase, key, 1) !== null) return { term, exact: false }
    }
  }
  return null
}

/**
 * Keeps the best reading where matches overlap: exact before typo, then longest,
 * so "Nominal MTTI" is not also reported as "MTTI".
 */
function withoutOverlaps(spans: Span[]): Span[] {
  const ranked = [...spans].sort((a, b) =>
    Number(b.exact) - Number(a.exact) || (b.to - b.from) - (a.to - a.from) || a.from - b.from
  )
  const kept: Span[] = []
  for (const span of ranked) {
    if (kept.every((k) => span.to < k.from || span.from > k.to)) kept.push(span)
  }
  return kept.sort((a, b) => a.from - b.from)
}
