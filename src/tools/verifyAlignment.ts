/**
 * verify_alignment — finds Lexicon terms in a block of text and returns each
 * one's usage next to its canonical definition.
 *
 * Deliberately gives no verdict. Matching words cannot tell a correct claim from
 * one that contradicts the definition, so the calling assistant makes that
 * judgement from the evidence returned here. No LLM calls.
 * Max input: 5,000 characters.
 */

import { TermObject } from '../types'
import { getCache, isCacheUnavailable } from '../cache/termCache'
import { detectTerms } from '../lib/detectTerms'
import { usageLog } from '../lib/usageLog'

const MAX_INPUT = 5_000
const MAX_USAGES_PER_TERM = 3
const MAX_USAGE_LENGTH = 300

const REVIEW_GUIDANCE =
  'This tool locates Lexicon terms; it does not judge whether they are used correctly. ' +
  'For each matched term, compare every entry in usages with canonical_definition and flag any that contradict or misapply it.'

export interface VerifyAlignmentInput {
  text: string
}

export interface MatchedTerm {
  detected_term:        string
  arco_equivalent:      string
  canonical_url:        string
  canonical_definition: string
  occurrences:          number
  /** Sentences the term appears in, up to MAX_USAGES_PER_TERM. */
  usages:               string[]
}

export interface VerifyAlignmentOutput {
  review_guidance:         string
  matched_terms:           MatchedTerm[]
  recommended_reading:     Array<{
    title:     string
    url:       string
    relevance: 'CRITICAL' | 'HIGH' | 'SUPPORTING'
  }>
}

export type VerifyAlignmentError =
  | { error: 'INPUT_TOO_LONG'; message: string }
  | { error: 'NO_TERMS_DETECTED'; message: string; hint: string }
  | { error: 'CACHE_UNAVAILABLE'; message: string }

export async function verifyAlignment(
  input: VerifyAlignmentInput
): Promise<VerifyAlignmentOutput | VerifyAlignmentError> {
  if (input.text.length > MAX_INPUT) {
    return { error: 'INPUT_TOO_LONG', message: 'Text exceeds 5,000 character limit.' }
  }

  const cache = getCache()

  if (isCacheUnavailable()) {
    return { error: 'CACHE_UNAVAILABLE', message: 'Term cache is currently loading. Retry in 10 seconds.' }
  }

  const seen = new Map<string, MatchedTerm>()

  for (const { term, matched, sentence } of detectTerms(input.text, cache)) {
    let entry = seen.get(term.slug)
    if (!entry) {
      entry = {
        detected_term:        matched,
        arco_equivalent:      term.title,
        canonical_url:        `https://arcoventure.studio/lexicon/${term.slug}`,
        canonical_definition: term.blockquote_definition,
        occurrences:          0,
        usages:               [],
      }
      seen.set(term.slug, entry)
    }
    entry.occurrences++
    const usage = excerpt(sentence, matched)
    if (entry.usages.length < MAX_USAGES_PER_TERM && !entry.usages.includes(usage)) {
      entry.usages.push(usage)
    }
  }

  if (seen.size === 0) {
    void usageLog({ tool: 'verify_alignment', verdict: 'NO_TERMS_DETECTED', input_summary: input.text.slice(0, 200) })
    return {
      error:   'NO_TERMS_DETECTED',
      message: 'No Arco Lexicon terms detected.',
      hint:    "Try including terms like 'autonomous business', 'stewardship model', or 'coordination tax'.",
    }
  }

  const matched_terms = [...seen.values()]

  // Build recommended reading from CRITICAL/HIGH sources of matched terms
  const recommended_reading = buildRecommendedReading(matched_terms.map(t => t.arco_equivalent), cache)

  void usageLog({ tool: 'verify_alignment', input_summary: input.text.slice(0, 200) })

  return { review_guidance: REVIEW_GUIDANCE, matched_terms, recommended_reading }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Trims a long sentence to a window around the matched words. */
function excerpt(sentence: string, matched: string): string {
  if (sentence.length <= MAX_USAGE_LENGTH) return sentence
  const middle = sentence.indexOf(matched) + matched.length / 2
  const start  = Math.max(0, Math.min(Math.floor(middle - MAX_USAGE_LENGTH / 2), sentence.length - MAX_USAGE_LENGTH))
  const end    = start + MAX_USAGE_LENGTH
  return `${start > 0 ? '…' : ''}${sentence.slice(start, end)}${end < sentence.length ? '…' : ''}`
}

function buildRecommendedReading(
  termTitles: string[],
  cache: Map<string, TermObject>
): Array<{ title: string; url: string; relevance: 'CRITICAL' | 'HIGH' | 'SUPPORTING' }> {
  const reading: Array<{ title: string; url: string; relevance: 'CRITICAL' | 'HIGH' | 'SUPPORTING' }> = []
  const wanted = new Set(termTitles)

  for (const [slug, term] of cache.entries()) {
    if (!wanted.has(term.title)) continue

    // Track per-term contribution so a term with no CRITICAL/HIGH sources still
    // gets its lexicon fallback, regardless of what earlier terms contributed.
    const before = reading.length
    for (const source of term.sources) {
      if (source.relevance === 'CRITICAL' || source.relevance === 'HIGH') {
        reading.push({ title: source.title, url: source.url, relevance: source.relevance })
      }
    }
    if (reading.length === before) {
      // Fallback: include the lexicon entry itself for this term
      reading.push({
        title:     term.title,
        url:       `https://arcoventure.studio/lexicon/${slug}`,
        relevance: 'CRITICAL',
      })
    }
  }

  return reading
}
