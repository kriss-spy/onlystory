export function parseVoiceListing(xml: string): {
  entries: { key: string; bytes: number; md5: string }[];
  continuation: string;
};
