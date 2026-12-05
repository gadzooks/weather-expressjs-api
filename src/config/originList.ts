// originList.ts
// Runtime-agnostic parsing of the comma-separated ALLOWED_ORIGINS value.

export function parseOriginList(value: string | undefined): string[] {
  return (value || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
