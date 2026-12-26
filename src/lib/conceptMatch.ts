/**
 * Finds terms whose definitions share distinctive vocabulary with a passage,
 * even when the wording differs. Deterministic: words are stemmed and weighted
 * by how few Lexicon entries use them, so "handoff" counts and "business"
 * barely does.
 */

import { TermObject } from '../types'
import { getTermIndex, TermIndex } from './fuzzyMatch'
import { splitSentences } from './detectTerms'

export interface ConceptMatch {
  term:  TermObject
  score: number
  /** Words from the text that match the definition. */
  words: string[]
}

// Tuned on sample paragraphs against the live Lexicon: the highest-scoring
// unrelated one reached 0.146, and paraphrased definitions score 0.167 and up.
const MIN_SCORE = 0.16
const MIN_SHARED_WORDS = 3
// A concept is usually spread over a few sentences, not a whole article.
const WINDOW_SENTENCES = 3
// Extended definitions are long, so matches there are weaker evidence.
const EXTENDED_WEIGHT = 0.4

const STOP_WORDS = new Set((
  'a an and are as at be been being but by can could do does each for from had has have how if in into is it its ' +
  'itself may more most no not of on one only or other our out over own rather same should so some such than that ' +
  'the their them then there these they this those through to too under up was we were what when where whether ' +
  'which while who whose why will with without within would you your also any all both because between before after ' +
  'during against about across every must yet he she his her my me use used using'
).split(' '))

const SUFFIXES = ['ments', 'ment', 'ations', 'ation', 'ings', 'ing', 'edly', 'ed', 'ers', 'er', 'ly', 'es', 's', 'e']

function stem(word: string): string {
  const w = word
    .replace(/ies$/, 'y')
    .replace(/isation/, 'ization')
    .replace(/ise([ds]?)$/, 'ize$1')
  const suffix = SUFFIXES.find((s) => w.endsWith(s) && w.length - s.length >= 4)
  return suffix ? w.slice(0, -suffix.length) : w
}

/** Maps each distinct stem in the text to the first word that produced it. */
function stems(text: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (word.length <= 2 || STOP_WORDS.has(word)) continue
    const s = stem(word)
    if (!found.has(s)) found.set(s, word)
  }
  return found
}

interface Entry {
  term:       TermObject
  definition: Set<string>
  extended:   Set<string>
  /** Total weight of the definition's words. */
  weight:     number
}
interface ConceptIndex { entries: Entry[]; weights: Map<string, number>; maxWeight: number }

// Keyed by the term index, which is rebuilt whenever the cache changes.
const indexes = new WeakMap<TermIndex, ConceptIndex>()

function getConceptIndex(cache: Map<string, TermObject>): ConceptIndex {
  const key = getTermIndex(cache)
  let index = indexes.get(key)
  if (!index) {
    index = buildConceptIndex(cache)
    indexes.set(key, index)
  }
  return index
}

function buildConceptIndex(cache: Map<string, TermObject>): ConceptIndex {
  const entries: Entry[] = [...cache.values()].map((term) => ({
    term,
    definition: new Set(stems(`${term.title} ${term.blockquote_definition}`).keys()),
    extended:   new Set(stems(term.extended_definition ?? '').keys()),
    weight:     0,
  }))

  const entriesUsing = new Map<string, number>()
  for (const { definition, extended } of entries) {
    for (const word of new Set([...definition, ...extended])) {
      entriesUsing.set(word, (entriesUsing.get(word) ?? 0) + 1)
    }
  }

  const weights = new Map<string, number>()
  for (const [word, count] of entriesUsing) {
    weights.set(word, Math.log(1 + entries.length / count) ** 2)
  }
  for (const entry of entries) {
    for (const word of entry.definition) entry.weight += weights.get(word)!
  }
  return { entries, weights, maxWeight: Math.log(1 + entries.length) ** 2 }
}

/** Terms whose concepts appear in the text, best match first. */
export function matchConcepts(text: string, cache: Map<string, TermObject>): ConceptMatch[] {
  const { entries, weights, maxWeight } = getConceptIndex(cache)
  const sentences = splitSentences(text)
  const best = new Map<string, ConceptMatch>()

  for (let i = 0; i === 0 || i <= sentences.length - WINDOW_SENTENCES; i++) {
    const passage = [...stems(sentences.slice(i, i + WINDOW_SENTENCES).join(' '))]
    // Words the Lexicon never uses count in full, as evidence of another topic.
    const passageWeight = passage.reduce((sum, [word]) => sum + (weights.get(word) ?? maxWeight), 0)

    for (const { term, definition, extended, weight } of entries) {
      const words: string[] = []
      let shared = 0
      let related = 0
      for (const [word, original] of passage) {
        if (definition.has(word)) {
          shared += weights.get(word)!
          words.push(original)
        } else if (extended.has(word)) {
          related += weights.get(word)! * EXTENDED_WEIGHT
        }
      }
      if (words.length < MIN_SHARED_WORDS) continue

      // How much of the definition is covered, and how much of the passage is on topic.
      const score = Math.sqrt((shared / weight) * ((shared + related) / passageWeight))
      if (score >= MIN_SCORE && score > (best.get(term.slug)?.score ?? 0)) {
        best.set(term.slug, { term, score, words })
      }
    }
  }

  return [...best.values()].sort((a, b) => b.score - a.score)
}
