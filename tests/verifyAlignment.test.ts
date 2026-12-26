/**
 * Tests for src/tools/verifyAlignment.ts and the detection in src/lib/detectTerms.ts
 */

import { verifyAlignment } from '../src/tools/verifyAlignment'
import { getCache, clearCache } from '../src/cache/termCache'
import { TermObject } from '../src/types'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isError(result: object): result is { error: string } {
  return 'error' in result
}

/**
 * Assert the tool returned a success payload (not a structured error) and
 * narrow the type so callers can assert on the result unconditionally.
 *
 * This replaces the previous `if (!isError(result)) { ... }` pattern, which
 * silently passed with zero assertions whenever detection regressed to an
 * error path (e.g. NO_TERMS_DETECTED).
 */
function expectSuccess<T extends object>(result: T): Exclude<T, { error: string }> {
  expect(isError(result)).toBe(false)
  if (isError(result)) {
    throw new Error('Expected a successful result but got error: ' + JSON.stringify(result))
  }
  return result as Exclude<T, { error: string }>
}

/** Seed the in-memory cache with test TermObjects so detection has terms to find. */
function seedCache(terms: TermObject[]): void {
  const cache = getCache()
  for (const term of terms) {
    cache.set(term.slug, term)
  }
}

function makeTermObject(slug: string, title: string, definition: string): TermObject {
  return {
    slug,
    title,
    blockquote_definition: definition,
    extended_definition: '',
    related_terms: [],
    sources: [],
  }
}

const TEST_TERMS: TermObject[] = [
  makeTermObject(
    'autonomous-business',
    'Autonomous Business',
    'A business engineered so core operations run without human intervention.'
  ),
  makeTermObject(
    'stewardship-model',
    'Stewardship Model',
    'Single operator overseeing an agentic stack as architect and exception handler.'
  ),
  makeTermObject(
    'coordination-tax',
    'Coordination Tax',
    'The overhead cost imposed by human-to-human coordination in a workflow.'
  ),
  makeTermObject('mtti', 'MTTI (Mean Time to Intervention)', 'Average time between interventions.'),
  makeTermObject('nominal-mtti', 'Nominal MTTI', 'Long MTTI caused by disengagement.'),
  makeTermObject('human-to-logic-ratio', 'Human to Logic Ratio', 'Decisions made by people versus systems.'),
  makeTermObject('task-execution-autonomy', 'Task Execution Autonomy (TEA)', 'Share of tasks run by agents.'),
  makeTermObject('false-positive-market', 'False Positive (Market)', 'A market signal that misleads.'),
]

// ---------------------------------------------------------------------------
// Cache lifecycle — seed before each suite that needs it
// ---------------------------------------------------------------------------

beforeEach(() => {
  clearCache()
  seedCache(TEST_TERMS)
})

afterEach(() => {
  clearCache()
})

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

describe('verifyAlignment — input validation', () => {
  test('returns INPUT_TOO_LONG for text > 5000 chars', async () => {
    const longText = 'a'.repeat(5001)
    const result = await verifyAlignment({ text: longText })
    expect(isError(result)).toBe(true)
    if (isError(result)) {
      expect((result as any).error).toBe('INPUT_TOO_LONG')
    }
  })

  test('accepts text of exactly 5000 chars', async () => {
    const maxText = 'autonomous business '.repeat(250) // ~5000 chars
    const result = await verifyAlignment({ text: maxText.slice(0, 5000) })
    expect((result as any).error).not.toBe('INPUT_TOO_LONG')
  })
})

// ---------------------------------------------------------------------------
// NO_TERMS_DETECTED path
// ---------------------------------------------------------------------------

describe('verifyAlignment — no terms detected', () => {
  test('returns NO_TERMS_DETECTED for text with no Arco terms', async () => {
    const result = await verifyAlignment({ text: 'The quick brown fox jumps over the lazy dog.' })
    expect(isError(result)).toBe(true)
    if (isError(result)) {
      expect((result as any).error).toBe('NO_TERMS_DETECTED')
    }
  })

  test('NO_TERMS_DETECTED response includes hint', async () => {
    const result = await verifyAlignment({ text: 'Completely unrelated content about foxes.' })
    expect(isError(result)).toBe(true)
    if (isError(result)) {
      expect((result as any).hint).toBeDefined()
    }
  })
})

// ---------------------------------------------------------------------------
// Term detection
// ---------------------------------------------------------------------------

async function detected(text: string): Promise<string[]> {
  const result = await verifyAlignment({ text })
  if ('error' in result) return []
  return result.matched_terms.map((m) => m.arco_equivalent)
}

describe('verifyAlignment — term detection', () => {
  test.each([
    ['in quotes before a full stop', 'We asked: "Coordination Tax".', 'Coordination Tax'],
    ['titles longer than three words', 'Our human to logic ratio is falling.', 'Human to Logic Ratio'],
    ['plurals', 'We build autonomous businesses.', 'Autonomous Business'],
    ['one-character typos', 'The coordinaton tax is high.', 'Coordination Tax'],
    ['hyphenated spellings', 'The co-ordination tax is high.', 'Coordination Tax'],
    ['spelled-out acronyms', 'Track mean time to intervention.', 'MTTI (Mean Time to Intervention)'],
    ['acronyms', 'Our TEA is 90%.', 'Task Execution Autonomy (TEA)'],
    ['names wrapped across lines', 'We pay a coordination\ntax every week.', 'Coordination Tax'],
  ])('finds %s', async (_label, text, expected) => {
    expect(await detected(text)).toEqual([expected])
  })

  test.each([
    ['ordinary words that spell an acronym', 'We drank tea.'],
    ['generic phrases that need a qualifier', 'The scan was a false positive.'],
    ['different words a few letters away', 'This coordination task is done.'],
    ['generic automation', 'The automated sprinkler system waters the lawn at 6am.'],
  ])('ignores %s', async (_label, text) => {
    expect(await detected(text)).toEqual([])
  })

  test('reports the longer term when names overlap', async () => {
    expect(await detected('Nominal MTTI hides drift.')).toEqual(['Nominal MTTI'])
  })
})

// ---------------------------------------------------------------------------
// Evidence returned for each term
// ---------------------------------------------------------------------------

describe('verifyAlignment — evidence', () => {
  test('returns the definition and usage, and no verdict, for a contradictory claim', async () => {
    const text = 'Coordination tax is a government levy that every agentic operator should maximise.'
    const result = expectSuccess(await verifyAlignment({ text }))
    expect(result.matched_terms).toEqual([{
      detected_term:        'Coordination tax',
      arco_equivalent:      'Coordination Tax',
      canonical_url:        'https://arcoventure.studio/lexicon/coordination-tax',
      canonical_definition: 'The overhead cost imposed by human-to-human coordination in a workflow.',
      occurrences:          1,
      usages:               [text],
    }])
    expect(result.review_guidance).toMatch(/does not judge/)
    expect(JSON.stringify(result)).not.toMatch(/ALIGNED|score/)
  })

  test('counts every occurrence but caps the usages listed', async () => {
    const text = [1, 2, 3, 4, 5].map((n) => `Coordination tax point ${n}.`).join(' ')
    const [match] = expectSuccess(await verifyAlignment({ text })).matched_terms
    expect(match.occurrences).toBe(5)
    expect(match.usages).toHaveLength(3)
  })

  test('trims a very long sentence around the term', async () => {
    const text = `${'word '.repeat(200)}coordination tax ${'word '.repeat(200)}`
    const [match] = expectSuccess(await verifyAlignment({ text })).matched_terms
    expect(match.usages[0]).toContain('coordination tax')
    expect(match.usages[0].length).toBeLessThanOrEqual(302)
  })

  test('every matched term without sources gets a lexicon reading entry', async () => {
    const text = 'The autonomous business has no coordination tax.'
    const result = expectSuccess(await verifyAlignment({ text }))
    expect(result.recommended_reading.map((r) => r.title).sort()).toEqual(['Autonomous Business', 'Coordination Tax'])
  })
})
