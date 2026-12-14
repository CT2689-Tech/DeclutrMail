import { discoveryResponse, mcpServerCard } from '@/features/marketing/connect/agent-discovery';

export function GET(): Response {
  return discoveryResponse(mcpServerCard(), 'application/json; charset=utf-8');
}
