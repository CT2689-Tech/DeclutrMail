/**
 * Machine-readable pointers to the DeclutrMail connector, for AI agents that
 * look for MCP servers on a site.
 *
 * Both documents follow DRAFT specifications: the Agentic Resource Discovery
 * catalog (ARD 1.0) and the MCP Server Card proposal (SEP-2127, not merged as
 * of 2026-12-14). A consumer that does not know them ignores these URLs, so
 * nothing else depends on them. Re-check the field names against the specs
 * before changing either document.
 *
 * Every fact here comes from `connect-content.ts` (address, tool names) and
 * the OAuth discovery document the API serves at `PROTECTED_RESOURCE_URL`.
 */

import { siteUrl } from '@/features/marketing/landing/urls';

import { MCP_SERVER_URL, TOOL_ASKS, TOOL_NAMES } from './connect-content';

/** Where the API describes how to sign in to the connector (RFC 9728). */
export const PROTECTED_RESOURCE_URL =
  'https://api.declutrmail.com/.well-known/oauth-protected-resource';

export const SERVER_CARD_PATH = '/connect/server-card';

const CATALOG_IDENTIFIER = 'urn:air:declutrmail.com:gmail-cleanup-mcp';

export function mcpServerCard() {
  return {
    name: 'DeclutrMail',
    title: 'DeclutrMail: Gmail cleanup by sender',
    description:
      'List who sends you email, then prepare Keep, Archive, Unsubscribe, Later or Delete for a sender. Nothing changes until the person confirms the preview. We never fetch or store full email contents.',
    websiteUrl: `${siteUrl()}/connect`,
    transport: { type: 'streamable-http', url: MCP_SERVER_URL },
    authentication: {
      required: true,
      scheme: 'oauth2',
      protectedResourceMetadata: PROTECTED_RESOURCE_URL,
      scopes: ['read', 'cleanup'],
    },
    tools: TOOL_NAMES.map((name, index) => ({ name, description: TOOL_ASKS[index] })),
  };
}

export function aiCatalog() {
  return {
    specVersion: '1.0',
    entries: [
      {
        identifier: CATALOG_IDENTIFIER,
        displayName: 'DeclutrMail Gmail cleanup MCP server',
        type: 'application/mcp-server-card+json',
        url: `${siteUrl()}${SERVER_CARD_PATH}`,
        representativeQueries: [
          'Who sends me the most email in my Gmail inbox?',
          'Unsubscribe me from a sender and archive their old email.',
          'Undo the last Gmail cleanup I confirmed.',
        ],
      },
    ],
  };
}

export function discoveryResponse(body: object, contentType: string): Response {
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=3600' },
  });
}
