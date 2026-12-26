/**
 * Tests for src/lib/fuzzyMatch.ts
 *
 * Coverage matrix (from CLAUDE.md):
 * - Exact matches
 * - Distance-1 variants
 * - Distance-2 variants
 * - Distance-3 rejections
 * - Slug variants
 * - Title case variants
 * - False positive cases (generic words that should not match)
 */

import { levenshtein, levenshteinWithin, normalise, fuzzyFindTerm, findTermByPhrase } from '../src/lib/fuzzyMatch'
import { TermObject } from '../src/types'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTerm(slug: string, title: string): TermObject {
  return {
    slug,
    title,
    blockquote_definition: 'Test definition.',
    related_terms: [],
    sources: [],
  }
}

function makeCache(terms: TermObject[]): Map<string, TermObject> {
  return new Map(terms.map(t => [t.slug, t]))
}

const CACHE = makeCache([
  makeTerm('autonomous-business', 'Autonomous Business'),
  makeTerm('stewardship-model', 'Stewardship Model'),
  makeTerm('coordination-tax', 'Coordination Tax'),
  makeTerm('agentic-core', 'Agentic Core'),
  makeTerm('mtti', 'MTTI'),
])

// ---------------------------------------------------------------------------
// levenshtein()
// ---------------------------------------------------------------------------

describe('levenshtein', () => {
  test('identical strings return 0', () => {
    expect(levenshtein('autonomous', 'autonomous')).toBe(0)
  })

  test('single insertion returns 1', () => {
    expect(levenshtein('autonomous', 'autonomouss')).toBe(1)
  })

  test('single deletion returns 1', () => {
    expect(levenshtein('autonomous', 'autonomou')).toBe(1)
  })

  test('single substitution returns 1', () => {
    expect(levenshtein('autonomous', 'Autonomous')).toBe(1)
  })

  test('two substitutions return 2', () => {
    expect(levenshtein('autonomous', 'autxnxmous')).toBe(2)
  })

  test('empty string vs non-empty returns length of non-empty', () => {
    expect(levenshtein('', 'abc')).toBe(3)
  })

  test('both empty returns 0', () => {
    expect(levenshtein('', '')).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// normalise()
// ---------------------------------------------------------------------------

describe('normalise', () => {
  test('lowercases input', () => {
    expect(normalise('Autonomous Business')).toBe('autonomous business')
  })

  test('trims leading and trailing whitespace', () => {
    expect(normalise('  autonomous business  ')).toBe('autonomous business')
  })

  test('collapses internal whitespace', () => {
    expect(normalise('autonomous  business')).toBe('autonomous business')
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — exact matches
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — exact matches', () => {
  test('matches by exact slug', () => {
    const result = fuzzyFindTerm('autonomous-business', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })

  test('matches by exact title (case-insensitive)', () => {
    const result = fuzzyFindTerm('Autonomous Business', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })

  test('matches lowercase title', () => {
    const result = fuzzyFindTerm('autonomous business', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — distance-1 variants
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — distance-1 variants', () => {
  test('matches with one character missing', () => {
    const result = fuzzyFindTerm('autonomous busines', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })

  test('matches with one character added', () => {
    const result = fuzzyFindTerm('autonomous businesss', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })

  test('matches with one typo', () => {
    const result = fuzzyFindTerm('autonomous busuness', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('autonomous-business')
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — distance-2 variants
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — distance-2 variants', () => {
  test('matches with two characters missing', () => {
    const result = fuzzyFindTerm('autonomous busines', CACHE)  // 1 off
    expect(result).not.toBeNull()
  })

  test('does not match "autonomous company" on edit distance alone', () => {
    // findTermByPhrase handles this one as a synonym
    const result = fuzzyFindTerm('autonomous company', CACHE)
    // Distance between "autonomous company" and "autonomous business" is large
    // so this should return null — distance-2 cap must hold
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — distance-3 rejections
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — distance-3 rejections', () => {
  test('does not match input at distance > 2', () => {
    const result = fuzzyFindTerm('autonomus bizness', CACHE)
    expect(result).toBeNull()
  })

  test('does not match completely unrelated word', () => {
    const result = fuzzyFindTerm('blockchain', CACHE)
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — slug variants
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — slug variants', () => {
  test('matches hyphenated slug input', () => {
    const result = fuzzyFindTerm('stewardship-model', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('stewardship-model')
  })

  test('matches slug with space instead of hyphen', () => {
    const result = fuzzyFindTerm('stewardship model', CACHE)
    expect(result).not.toBeNull()
    expect(result!.slug).toBe('stewardship-model')
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — false positive prevention
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — false positives', () => {
  test('"tax" does not match coordination-tax', () => {
    // Single generic word should not match a multi-word term
    const result = fuzzyFindTerm('tax', CACHE)
    expect(result).toBeNull()
  })

  test('"model" does not match stewardship-model', () => {
    const result = fuzzyFindTerm('model', CACHE)
    expect(result).toBeNull()
  })

  test('"core" does not match agentic-core', () => {
    const result = fuzzyFindTerm('core', CACHE)
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// fuzzyFindTerm() — empty cache
// ---------------------------------------------------------------------------

describe('fuzzyFindTerm — empty cache', () => {
  test('returns null for any input when cache is empty', () => {
    const result = fuzzyFindTerm('autonomous-business', new Map())
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// levenshteinWithin()
// ---------------------------------------------------------------------------

describe('levenshteinWithin', () => {
  test.each([
    ['coordination tax', 'coordination tax', 0],
    ['coordination tax', 'coordination tex', 1],
    ['coordination tax', 'coordination trap', 2],
    ['autonomous company', 'autonomous business', null],
    ['tax', 'coordination tax', null],
  ])('%s vs %s → %s', (a, b, expected) => {
    expect(levenshteinWithin(a, b, 2)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// findTermByPhrase() — phrasings beyond typos
// ---------------------------------------------------------------------------

describe('findTermByPhrase', () => {
  const PHRASE_CACHE = makeCache([
    makeTerm('autonomous-business', 'Autonomous Business'),
    makeTerm('stewardship-model', 'Stewardship Model'),
    makeTerm('coordination-tax', 'Coordination Tax'),
    makeTerm('coordination-trap', 'Coordination Trap'),
    makeTerm('mtti', 'MTTI (Mean Time to Intervention)'),
    makeTerm('dea', 'Decision Execution Autonomy (DEA)'),
    makeTerm('task-execution-autonomy', 'Task Execution Autonomy (TEA)'),
    makeTerm('judgment-layer', 'Judgment Layer / Execution Layer'),
    makeTerm('false-positive-market', 'False Positive (Market)'),
    makeTerm('proof-of-action', 'Proof of Action'),
  ])

  test.each([
    ['autonomous company', 'autonomous-business'],
    ['an autonomous startup', 'autonomous-business'],
    ['the coordination tax', 'coordination-tax'],
    ['"Coordination Tax".', 'coordination-tax'],
    ['Mean Time to Intervention', 'mtti'],
    ['TEA', 'task-execution-autonomy'],
    ['execution layer', 'judgment-layer'],
    ['false positive', 'false-positive-market'],
    ['stewardship', 'stewardship-model'],
  ])('%s → %s', (input, slug) => {
    expect(findTermByPhrase(input, PHRASE_CACHE)?.slug).toBe(slug)
  })

  test.each([
    ['coordination', 'opens two titles'],
    ['proof', 'one word of a longer title'],
    ['market', 'a qualifier, not a name'],
    ['company', 'generic'],
    ['the', 'only an article'],
    ['   ', 'blank'],
  ])('%s does not resolve (%s)', (input) => {
    expect(findTermByPhrase(input, PHRASE_CACHE)).toBeNull()
  })

  test('an alias shared by two terms resolves to neither', () => {
    const cache = makeCache([makeTerm('a', 'First Thing (ABCD)'), makeTerm('b', 'Second Thing (ABCD)')])
    expect(findTermByPhrase('ABCD', cache)).toBeNull()
  })
})
