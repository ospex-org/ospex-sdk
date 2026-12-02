// The two settings: the node and the courier, read by name from the environment the caller passes. Neither value is
// ever printed, logged, written, put in an error or passed to a child process; a check names only the setting.

import { A1, A2 } from './words.js';

export const NODE_SETTING = 'POLYGON_RPC_URL';
export const COURIER_SETTING = 'OSPEX_COURIER_URL';

export type Environment = Readonly<Record<string, string | undefined>>;

export type SettingRead = { ok: true; url: string } | { ok: false; line: string };

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * One setting: https, or plain http to this machine (127.0.0.1, [::1] or localhost). Missing or empty is A1; any
 * other form is A2. The value comes back with any trailing slash trimmed.
 */
export function readSetting(env: Environment, name: typeof NODE_SETTING | typeof COURIER_SETTING): SettingRead {
  const raw = env[name];
  if (raw === undefined || raw === '') return { ok: false, line: A1(name) };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, line: A2(name) };
  }
  if (url.protocol === 'https:' && url.hostname !== '') return { ok: true, url: raw.replace(/\/+$/, '') };
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return { ok: true, url: raw.replace(/\/+$/, '') };
  return { ok: false, line: A2(name) };
}
