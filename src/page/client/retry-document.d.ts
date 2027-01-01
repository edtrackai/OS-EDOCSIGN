export function retryDocument(send: () => Promise<Response>, busy: (message: string) => void, wait?: (ms: number) => Promise<void>): Promise<Response>;
