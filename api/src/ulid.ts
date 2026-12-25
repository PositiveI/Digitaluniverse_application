// ULIDs (spine convention «IDs»): sort keys of log entries and ids of uploaded images (Story 2.5).
import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID (48 bit time, 80 bit random), 26 characters of Crockford base 32. */
export function ulid(time: number = Date.now()): string {
  let head = '';
  let t = time;
  for (let i = 0; i < 10; i++) {
    head = CROCKFORD[t % 32] + head;
    t = Math.floor(t / 32);
  }
  const random = randomBytes(16);
  let tail = '';
  for (let i = 0; i < 16; i++) tail += CROCKFORD[random[i] & 31];
  return head + tail;
}
