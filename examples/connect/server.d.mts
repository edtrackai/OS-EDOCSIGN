import type { IncomingMessage, Server } from 'node:http';
export interface SignedInUser { customer?: { id: string; name: string }; person: { id: string; name: string; email?: string | null }; role?: 'sender' | 'manager'; metadata?: Record<string, string> }
export function officeLink(input: SignedInUser & { signingUrl: string; apiKey: string }): Promise<{ url: string; expiresAt: string }>;
export function exampleSoftware(input: { signingUrl: string; apiKey: string;
  signedInUser(request: IncomingMessage): SignedInUser | null | Promise<SignedInUser | null> }): Server;
