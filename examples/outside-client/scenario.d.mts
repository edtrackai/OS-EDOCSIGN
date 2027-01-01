import type { SignatureRequest } from '../../src/contract/index.js';
export function signingScenario(options: {
  baseUrl: string; apiKey: string; otherApiKey: string; pdf: Uint8Array;
  mailbox(email: string): string | undefined | Promise<string | undefined>;
  deliveries(): { headers: Record<string, string>; rawBody: string }[] | Promise<{ headers: Record<string, string>; rawBody: string }[]>;
  webhookUrl: string;
}): Promise<SignatureRequest>;
