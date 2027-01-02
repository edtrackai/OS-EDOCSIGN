import type { IncomingMessage, Server } from 'node:http';
import type { CreateOfficeSessionInput } from '../../src/contract/index.js';
export interface SignedInUser { customer?: { id: string; name: string }; person: { id: string; name: string; email?: string | null }; role?: 'sender' | 'manager'; metadata?: Record<string, string>; start?: CreateOfficeSessionInput['start']; confirmEveryMinutes?: number }
export interface ExampleRecord { id: string; address: string; firstDay: string; rent: string; tenant: { name: string; email: string }; reportId: string | null }
export function exampleRecord(): ExampleRecord;
export function exampleSoftware(input: { signingUrl: string; apiKey: string; record?: ExampleRecord; publicUrl?: string; startKey?: string; signedFolder?: string;
  signedInUser(request: IncomingMessage): SignedInUser | null | Promise<SignedInUser | null> }): Server;
