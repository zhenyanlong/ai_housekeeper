import type { ServerResponse } from 'node:http';

interface SseClient {
  id: string;
  familyId: string;
  userId: string;
  token: string;
  res: ServerResponse;
}

const clients = new Map<string, SseClient>();

export function addSseClient(client: SseClient): void {
  clients.set(client.id, client);
}

export function removeSseClient(id: string): void {
  clients.delete(id);
}

export function endSessionEvents(token: string): void {
  for (const [id, client] of clients) {
    if (client.token === token) {
      clients.delete(id);
      client.res.end();
    }
  }
}

export function getActiveSseClientCount(familyId: string): number {
  return [...clients.values()].filter(client => client.familyId === familyId).length;
}

export function broadcastFamilyEvent(
  familyId: string,
  eventType: string,
  payload: Record<string, unknown>
): void {
  const data = JSON.stringify({ type: eventType, payload, ts: new Date().toISOString() });
  for (const client of clients.values()) {
    if (client.familyId !== familyId) continue;
    try {
      client.res.write(`event: ${eventType}\ndata: ${data}\n\n`);
    } catch {
      clients.delete(client.id);
    }
  }
}
