export function parseVersion(input: string): {
  parts: string[];
  prerelease: string[];
};
export function compareVersions(a: string, b: string): number;
