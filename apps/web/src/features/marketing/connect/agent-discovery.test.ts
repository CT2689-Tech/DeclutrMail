import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { GET as catalogRoute } from '@/app/.well-known/ai-catalog.json/route';
import { GET as cardRoute } from '@/app/connect/server-card/route';

import { aiCatalog, mcpServerCard, SERVER_CARD_PATH } from './agent-discovery';
import { MCP_SERVER_URL, TOOL_NAMES } from './connect-content';

/** Tool names in the API contract, read from source so the card cannot drift. */
function contractToolNames(): string[] {
  const source = readFileSync(
    path.resolve(process.cwd(), '../api/src/mcp/mcp-tool-contract.ts'),
    'utf8',
  );
  const tools = source.slice(source.indexOf('export const MCP_TOOLS'));
  return [...tools.matchAll(/^ {2}([a-z_]+): spec\('\1', \{$/gm)].map((match) => match[1] ?? '');
}

describe('agent discovery documents', () => {
  it('lists exactly the tools the connector serves, in contract order', () => {
    const names = contractToolNames();
    // Starve guard: a regex that stops matching must fail, not pass empty.
    expect(names).toHaveLength(10);
    expect([...TOOL_NAMES]).toEqual(names);
    expect(mcpServerCard().tools.map((tool) => tool.name)).toEqual(names);
    for (const tool of mcpServerCard().tools) expect(tool.description).toBeTruthy();
  });

  it('points at the connector address and says sign-in is required', () => {
    const card = mcpServerCard();
    expect(card.transport.url).toBe(MCP_SERVER_URL);
    expect(card.authentication.required).toBe(true);
  });

  it('keeps the catalog inside the ARD rules and aimed at the served card', async () => {
    const catalog = aiCatalog();
    expect(catalog).not.toHaveProperty('collections');
    expect(catalog.entries).toHaveLength(1);
    const [entry] = catalog.entries;
    expect(entry?.identifier).toMatch(/^urn:air:[a-z0-9.-]+(?::[a-z0-9-]+)*:[a-z0-9-]+$/);
    expect(entry?.representativeQueries.length).toBeGreaterThanOrEqual(2);
    expect(entry?.representativeQueries.length).toBeLessThanOrEqual(5);
    expect(entry?.url.endsWith(SERVER_CARD_PATH)).toBe(true);

    const served = await catalogRoute();
    expect(served.headers.get('content-type')).toContain('application/json');
    expect(await served.json()).toEqual(catalog);
    expect(await (await cardRoute()).json()).toEqual(mcpServerCard());
  });

  it('never claims more than the trust line allows', () => {
    const text = JSON.stringify([mcpServerCard(), aiCatalog()]);
    expect(text).toContain('We never fetch or store full email contents.');
    expect(text).not.toMatch(/metadata only|never reads/i);
  });
});
