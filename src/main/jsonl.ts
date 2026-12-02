import type { FileHandle } from 'node:fs/promises';

const MAX_LINE_BYTES = 8 * 1024 * 1024;
export type JsonRecord = Record<string, unknown>;

export function objectRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;
}

/** Reads a fixed snapshot. An incomplete final line can be retried on the next scan. */
export async function readJsonLines(
  file: FileHandle,
  start: number,
  end: number,
  visit: (record: JsonRecord) => void,
): Promise<{ offset: number; unterminated: boolean }> {
  if (end <= start) return { offset: start, unterminated: false };
  let parts: Buffer[] = [];
  let length = 0;
  let offset = start;
  let chunkOffset = start;

  function append(part: Buffer) {
    length += part.length;
    if (length <= MAX_LINE_BYTES) parts.push(part);
    else parts = [];
  }

  function take() {
    let record: JsonRecord | undefined;
    if (parts.length) {
      try {
        record = objectRecord(JSON.parse(Buffer.concat(parts, length).toString('utf8').replace(/^\uFEFF/, '')));
      } catch {
        // A broken line does not invalidate the other events.
      }
    }
    length = 0;
    parts = [];
    if (record) visit(record);
    return !!record;
  }

  for await (const chunk of file.createReadStream({ start, end: end - 1, autoClose: false }) as AsyncIterable<Buffer>) {
    let cursor = 0;
    let newline = chunk.indexOf(10);
    while (newline !== -1) {
      append(chunk.subarray(cursor, newline));
      take();
      cursor = newline + 1;
      offset = chunkOffset + cursor;
      newline = chunk.indexOf(10, cursor);
    }
    if (cursor < chunk.length) append(chunk.subarray(cursor));
    chunkOffset += chunk.length;
  }
  if (length && take()) return { offset: chunkOffset, unterminated: true };
  return { offset, unterminated: false };
}
