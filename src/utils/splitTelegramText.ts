// Prefer line boundaries and leave room below Telegram's message limit.
export function splitTelegramText(value: string): string[] {
  const chunks: string[] = [];

  for (const line of value.split('\n')) {
    for (let start = 0; start < Math.max(line.length, 1); start += 3000) {
      const part = line.slice(start, start + 3000);

      if (!chunks.length || chunks[chunks.length - 1].length + part.length + 1 > 3500) {
        chunks.push(part);
      } else {
        chunks[chunks.length - 1] += `\n${part}`;
      }
    }
  }

  return chunks;
}
