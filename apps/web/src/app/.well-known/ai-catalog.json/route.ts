import { aiCatalog, discoveryResponse } from '@/features/marketing/connect/agent-discovery';

export function GET(): Response {
  return discoveryResponse(aiCatalog(), 'application/json; charset=utf-8');
}
