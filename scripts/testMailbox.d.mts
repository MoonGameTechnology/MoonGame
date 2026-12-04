export function testMailbox(): Promise<{env: Record<string,string>; delivered: string[]; close(): Promise<void>}>;
