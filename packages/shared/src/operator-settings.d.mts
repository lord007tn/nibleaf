export function plainEmail(raw?: string): string | undefined;
export function legalUrl(raw?: string): string | undefined;
export function optionalSetting(name: string, raw: string | undefined, parse: typeof plainEmail): string | undefined;
