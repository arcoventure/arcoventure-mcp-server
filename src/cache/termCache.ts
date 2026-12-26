/**
 * In-memory cache for parsed TermObjects.
 * All tool calls read from this Map — never from the GitHub API directly.
 */

import { TermObject } from '../types'
import { fetchTermFileList, fetchTermFileContent, GitHubFile } from './githubFetcher'
import { parseTermMarkdown } from '../parser/markdownParser'

type LoadResult = { termsLoaded: number; termsFailed: number; durationMs: number }

const cache: Map<string, TermObject> = new Map()
let lastRefreshed: Date | null = null
let loading = false
let inflightLoad: Promise<LoadResult> | null = null
let cacheVersion = 0
const TTL_HOURS = 24
const FETCH_CONCURRENCY = 10

/**
 * Monotonic counter bumped on every cache mutation (successful load or clear).
 * Consumers that derive a precomputed index from the cache (e.g. fuzzyMatch)
 * use it to know when to rebuild.
 */
export function getCacheVersion(): number {
  return cacheVersion
}

/**
 * Returns true only while a loadCache() call is in progress. Lets /health tell
 * a first load in progress from one that failed.
 */
export function isCacheLoading(): boolean {
  return loading
}

/**
 * Returns true once the cache holds at least one term. Used as the readiness
 * signal: a non-empty cache means a load has succeeded (or a test has seeded
 * it), so tools may serve from it.
 */
export function isCacheReady(): boolean {
  return cache.size > 0
}

/**
 * True when tools should refuse to serve because the cache has not been
 * populated yet (cold start / failed first load). A reload does not count: the
 * previous terms stay in place, and usable, until the new snapshot swaps in.
 */
export function isCacheUnavailable(): boolean {
  return cache.size === 0
}

/**
 * Populates the cache by fetching all term files from GitHub and parsing them.
 * Called on startup, on POST /admin/refresh, and by the TTL watchdog.
 *
 * Guarantees:
 * - Single-flight: concurrent callers share one in-flight load rather than
 *   racing destructive clears.
 * - Atomic swap: the live cache is replaced only after a new snapshot builds
 *   successfully. A failed load leaves the previous data intact.
 * - No silent loss: a file that cannot be fetched keeps its previous term, and
 *   a load that yields no fetched terms throws instead of emptying the cache.
 * - A partial load is not recorded as a refresh, so the hourly watchdog retries.
 * - The `loading` flag is always reset (try/finally), so a failed load can
 *   never wedge the server into permanent CACHE_UNAVAILABLE.
 */
export function loadCache(): Promise<LoadResult> {
  if (inflightLoad) return inflightLoad
  inflightLoad = doLoadCache().finally(() => {
    inflightLoad = null
  })
  return inflightLoad
}

async function doLoadCache(): Promise<LoadResult> {
  loading = true
  const start = Date.now()

  try {
    const files = await fetchTermFileList()

    // Build into a temporary Map; never touch the live cache until the build
    // completes, so a mid-load failure cannot empty or corrupt it.
    const next = new Map<string, TermObject>()

    let termsFetched = 0
    let termsFailed = 0
    const contents = await fetchAll(files)

    for (const [i, file] of files.entries()) {
      const slug = file.name.replace(/\.md$/, '')
      const markdown = contents[i]
      if (markdown === null) {
        termsFailed++
        const previous = cache.get(slug)
        if (previous) next.set(slug, previous)
        continue
      }

      const { term, warnings } = parseTermMarkdown(slug, markdown)

      for (const w of warnings) {
        console.warn(`[termCache] ${w}`)
      }

      if (term) {
        next.set(slug, term)
        termsFetched++
      }
    }

    if (termsFetched === 0) {
      throw new Error(`No terms loaded (${files.length} files listed, ${termsFailed} failed to fetch)`)
    }

    // Atomic swap — synchronous, so no other task observes a half-built cache.
    cache.clear()
    for (const [slug, term] of next) {
      cache.set(slug, term)
    }
    cacheVersion++

    if (termsFailed === 0) {
      lastRefreshed = new Date()
    } else {
      console.warn(`[termCache] Partial load: ${termsFailed} of ${files.length} files failed`)
    }
    return { termsLoaded: cache.size, termsFailed, durationMs: Date.now() - start }
  } finally {
    loading = false
  }
}

/** Fetches every file, a few at a time. A failed fetch yields null in its slot. */
async function fetchAll(files: GitHubFile[]): Promise<Array<string | null>> {
  const contents = new Array<string | null>(files.length).fill(null)
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (nextIndex < files.length) {
      const i = nextIndex++
      try {
        contents[i] = await fetchTermFileContent(files[i].download_url)
      } catch (err) {
        console.warn(`[termCache] Failed to fetch ${files[i].name}:`, err)
      }
    }
  }

  await Promise.all(Array.from({ length: FETCH_CONCURRENCY }, worker))
  return contents
}

/**
 * Returns the full cache Map.
 */
export function getCache(): Map<string, TermObject> {
  return cache
}

/**
 * Returns the TermObject for a given slug, or undefined if not found.
 */
export function getCachedTerm(slug: string): TermObject | undefined {
  return cache.get(slug)
}

/**
 * Clears the cache Map without reloading. Intended for tests; production
 * refresh goes through loadCache()'s atomic swap rather than a bare clear.
 */
export function clearCache(): void {
  cache.clear()
  lastRefreshed = null
  cacheVersion++
}

/**
 * Returns the timestamp of the last complete cache load, or null.
 */
export function getLastRefreshed(): Date | null {
  return lastRefreshed
}

/**
 * Returns true if the cache is older than TTL_HOURS or has never been loaded.
 */
export function isCacheStale(): boolean {
  if (!lastRefreshed) return true
  const ageMs = Date.now() - lastRefreshed.getTime()
  return ageMs > TTL_HOURS * 60 * 60 * 1000
}
