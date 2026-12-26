import { getCache, isCacheUnavailable } from '../cache/termCache'
import { matchConcepts } from '../lib/conceptMatch'
import { detectTerms } from '../lib/detectTerms'
import { usageLog } from '../lib/usageLog'

const MAX_INPUT = 10_000
const MAX_SUGGESTIONS = 10

export interface SuggestTermsInput {
  text: string
}

interface DetectedTerm {
  slug:   string
  term:   string
  pillar: string
  note:   string
}

interface SuggestedTerm {
  slug:      string
  term:      string
  short_def: string
  pillar:    string
  reason:    string
}

export interface SuggestTermsOutput {
  detected:       DetectedTerm[]
  suggested:      SuggestedTerm[]
  total_detected: number
  total_suggested: number
}

export type SuggestTermsError =
  | { error: 'INPUT_TOO_LONG'; message: string }
  | { error: 'CACHE_UNAVAILABLE'; message: string }

export async function suggestTerms(
  input: SuggestTermsInput
): Promise<SuggestTermsOutput | SuggestTermsError> {
  if (input.text.length > MAX_INPUT) {
    return { error: 'INPUT_TOO_LONG', message: 'Text exceeds 10,000 character limit.' }
  }

  if (isCacheUnavailable()) {
    return { error: 'CACHE_UNAVAILABLE', message: 'Term cache is currently loading. Retry in 10 seconds.' }
  }

  const cache = getCache()

  const detectedTerms = new Map(
    detectTerms(input.text, cache).map(({ term }) => [term.slug, term])
  )
  const detected: DetectedTerm[] = [...detectedTerms.values()].map((term) => ({
    slug:   term.slug,
    term:   term.title,
    pillar: term.pillar ?? 'Uncategorised',
    note:   'Term name found in text. Verify it is being used with the canonical definition.',
  }))

  const suggested: SuggestedTerm[] = matchConcepts(input.text, cache)
    .filter(({ term }) => !detectedTerms.has(term.slug))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ term, words }) => ({
      slug:      term.slug,
      term:      term.title,
      short_def: term.blockquote_definition,
      pillar:    term.pillar ?? 'Uncategorised',
      reason:    `Not named in the text, which shares these words with its definition: ${words.join(', ')}. Check that the concept fits.`,
    }))

  void usageLog({ tool: 'suggest_terms', input_summary: input.text.slice(0, 200) })

  return {
    detected,
    suggested,
    total_detected:  detected.length,
    total_suggested: suggested.length,
  }
}
