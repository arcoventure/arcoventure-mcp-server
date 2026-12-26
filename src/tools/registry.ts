/**
 * Single source of truth for the MCP tool surface.
 *
 * Both the MCP ListTools handler and the published Server Card derive their
 * tool list from TOOL_DEFINITIONS, and CallTool dispatches through it. Defining
 * tools once here prevents the drift that previously left the Server Card
 * advertising 5 tools while the server served 7.
 */

import { lookupTerm } from './lookupTerm'
import { getRelatedTerms } from './getRelatedTerms'
import { verifyAlignment } from './verifyAlignment'
import { citeTerm } from './citeTerm'
import { getSources } from './getSources'
import { listTerms, VALID_PILLARS } from './listTerms'
import { suggestTerms } from './suggestTerms'

export interface JsonSchemaProperty {
  type: 'string' | 'boolean'
  description?: string
  enum?: string[]
}

// Every tool only reads the in-memory Lexicon.
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

export interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, JsonSchemaProperty>
    required: string[]
  }
  // Handlers accept their own validated input shape; args are validated against
  // inputSchema at the boundary before dispatch, so `any` is contained here.
  handler: (args: any) => Promise<unknown>
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'lookup_term',
    title: 'Look up a term',
    description:
      `Returns the canonical Arco definition, related terms, and source URL for any Lexicon term. Supports fuzzy matching — "autonomous company" resolves to "Autonomous Business". Use this tool when you need a precise definition. Use suggest_terms instead when you have a block of text and want to discover which terms apply.`,
    inputSchema: {
      type: 'object',
      properties: {
        term: { type: 'string', description: 'The Lexicon term to look up. Accepts the canonical name, a slug, or a close variant. Fuzzy matching handles minor spelling differences and common synonyms.' },
      },
      required: ['term'],
    },
    handler: lookupTerm,
  },
  {
    name: 'get_related_terms',
    title: 'Get related terms',
    description:
      `Returns the full relationship graph for a given Lexicon term. Each related term includes: the related term's slug and title, a plain-English description of the relationship, a direction (outbound for links in this term's entry, inbound for other entries that link to it), and a canonical URL. Read-only. No LLM calls. Use this when you need to understand how terms connect — use lookup_term instead when you need a definition.`,
    inputSchema: {
      type: 'object',
      properties: {
        term: { type: 'string', description: 'The Lexicon term whose relationships to retrieve. Accepts canonical name, slug, or close variant.' },
      },
      required: ['term'],
    },
    handler: getRelatedTerms,
  },
  {
    name: 'verify_alignment',
    title: 'Check term usage',
    description:
      `Finds every Arco Lexicon term used in a block of text and returns each one's canonical definition alongside the sentences that use it, plus recommended reading. Deterministic — no LLM calls, and no verdict: it does not judge correctness, so compare each usage with the canonical definition yourself and flag contradictions. Maximum 5,000 characters. Use this to audit whether text uses Arco terminology correctly. Use suggest_terms instead when you want to discover which terms apply to a text.`,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The text to analyse. Plain text or markdown. Maximum 5,000 characters. Trim or chunk longer inputs before calling.' },
      },
      required: ['text'],
    },
    handler: verifyAlignment,
  },
  {
    name: 'cite_term',
    title: 'Cite a term',
    description:
      `Returns citation-ready references for a Lexicon term in Chicago, MLA, and BibTeX formats. Access dates are injected at call time — never hardcoded. Read-only. Use this when producing academic papers, blog posts, or any content that requires a formatted reference to an Arco term. Use get_sources instead when you need a list of reading references rather than a formatted citation.`,
    inputSchema: {
      type: 'object',
      properties: {
        term: { type: 'string', description: 'The Lexicon term to cite. Accepts canonical name or slug.' },
        context: { type: 'string', description: `The publication context for the citation — for example "academic paper", "blog post", or "investor memo". Used to tailor the citation format where applicable.` },
      },
      required: ['term', 'context'],
    },
    handler: citeTerm,
  },
  {
    name: 'get_sources',
    title: 'Get sources',
    description:
      `Returns all published Arco sources for a term — Lexicon entries, blog articles, wiki pages, and podcast episodes — ordered by recommended reading sequence. Read-only. Use this when you need a reading list or reference list for a term. Use cite_term instead when you need a formatted citation for a specific publication type.`,
    inputSchema: {
      type: 'object',
      properties: {
        term: { type: 'string', description: 'The Lexicon term whose sources to retrieve. Accepts canonical name or slug.' },
      },
      required: ['term'],
    },
    handler: getSources,
  },
  {
    name: 'list_terms',
    title: 'List terms',
    description:
      `Returns the names and slugs of all published Arco Lexicon terms, grouped by pillar. Accepts an optional pillar filter, and include_definitions to add each canonical short definition. Use this tool first when you do not know which term to look up — it gives you the full vocabulary to orient from. Use lookup_term once you have identified the term you need.`,
    inputSchema: {
      type: 'object',
      properties: {
        pillar: { type: 'string', enum: VALID_PILLARS, description: 'Filter results to a single pillar. Omit to return all pillars.' },
        include_definitions: { type: 'boolean', description: 'Add the canonical short definition to every term. Defaults to false, because the full list with definitions is about 50,000 characters.' },
      },
      required: [],
    },
    handler: listTerms,
  },
  {
    name: 'suggest_terms',
    title: 'Suggest terms',
    description:
      `Scans a block of text against all published Arco Lexicon terms using deterministic word matching — no LLM calls. Returns two lists: terms whose canonical names appear explicitly in the text (detected), and up to 10 unnamed terms whose definitions share distinctive words with the text (suggested, best match first). Suggestions are leads to check, not confirmed matches. Maximum 10,000 characters. Use this to audit an article or passage for correct and complete Arco terminology. Use verify_alignment instead when you want to check how the terms are used against their definitions.`,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The article or text block to scan. Plain text or markdown. Maximum 10,000 characters.' },
      },
      required: ['text'],
    },
    handler: suggestTerms,
  },
]

/** Lookup table for O(1) dispatch in the CallTool handler. */
export const TOOL_BY_NAME: Map<string, ToolDefinition> = new Map(
  TOOL_DEFINITIONS.map((def) => [def.name, def])
)

export interface PublicTool extends Omit<ToolDefinition, 'handler'> {
  annotations: { title: string } & typeof READ_ONLY_ANNOTATIONS
}

/** The tool list as advertised to clients (no handler reference). */
export function publicToolList(): PublicTool[] {
  return TOOL_DEFINITIONS.map(({ name, title, description, inputSchema }) => ({
    name,
    title,
    description,
    inputSchema,
    annotations: { title, ...READ_ONLY_ANNOTATIONS },
  }))
}

export interface ToolInputError {
  error: 'INVALID_INPUT'
  message: string
}

/**
 * Validates raw CallTool arguments against a tool's inputSchema. Returns a
 * structured INVALID_INPUT error (never throws) so a malformed call yields a
 * clean error response instead of a TypeError deep inside a handler.
 */
export function validateToolArgs(def: ToolDefinition, args: unknown): ToolInputError | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return { error: 'INVALID_INPUT', message: 'Tool arguments must be an object.' }
  }
  const record = args as Record<string, unknown>

  for (const [key, prop] of Object.entries(def.inputSchema.properties)) {
    const value = record[key]
    if (value === undefined || value === null) {
      if (!def.inputSchema.required.includes(key)) continue
      return { error: 'INVALID_INPUT', message: `Missing required field: '${key}'.` }
    }
    if (typeof value !== prop.type) {
      return { error: 'INVALID_INPUT', message: `Field '${key}' must be a ${prop.type}.` }
    }
  }

  return null
}
