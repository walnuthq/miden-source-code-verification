const ROOT_PATTERN = /^0x[0-9a-f]{64}$/i;

// The 32-byte hex value in a page's URL, a root or a package commitment, in the
// lower case the registry answers, or null when it isn't one. The registry's
// `parseRoot` (apps/api-registry/src/lib/roots.ts) takes the same.
export const parseRoot = (value: string) => (ROOT_PATTERN.test(value) ? value.toLowerCase() : null);
