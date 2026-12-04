// Ported from SimpleVTT V01.
// Password hashing and session tokens.
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 32).toString('hex')}`;
}

export function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const got = scryptSync(String(pw), Buffer.from(salt, 'hex'), 32);
  const want = Buffer.from(hash, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

// Checked against when the username or room does not exist, so the response takes as long as a real check
// and does not reveal which names exist.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));
export function checkPasswordOrDummy(pw, stored) {
  if (stored) return checkPassword(pw, stored);
  checkPassword(pw, DUMMY_HASH);
  return false;
}

export const newSessionToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
