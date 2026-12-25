// What the emulator check needs from adb.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export const APP = 'com.andirayka.agentcompanion';
export const DEVICE = process.env.DEVICE ?? process.env.ANDROID_SERIAL ?? 'emulator-5554';
const BIG = 32 * 1024 * 1024;

export const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', DEVICE, ...args], { encoding: 'utf8', maxBuffer: BIG, stdio: 'pipe' });

export const shell = (command: string) => adb('shell', command);

export function screenshot(path: string) {
  writeFileSync(path, execFileSync('adb', ['-s', DEVICE, 'exec-out', 'screencap', '-p'], { maxBuffer: BIG }));
}

type Node = { text: string; id: string; enabled: boolean; x: number; y: number };

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

/** Everything on screen. Empty while the screen keeps changing and cannot be read. */
export function nodes(): Node[] {
  let xml = '';
  try {
    xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
  } catch {
    return [];
  }
  return [...xml.matchAll(/<node [^>]*?\/?>/g)].map(([tag]) => {
    const attr = (name: string) => unescape(tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? '');
    const [x1, y1, x2, y2] = attr('bounds').match(/\d+/g)!.map(Number);
    return {
      text: attr('text'),
      id: attr('resource-id'),
      enabled: attr('enabled') === 'true',
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
    };
  });
}

export async function waitFor<T>(what: string, probe: () => T | undefined | null | false, ms = 45000) {
  const end = Date.now() + ms;
  for (;;) {
    const found = probe();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

export const byId = (id: string) => nodes().find((n) => n.id === id);
export const byText = (pattern: RegExp) => nodes().find((n) => pattern.test(n.text));

export const tapCommand = (node: { x: number; y: number }) => `input tap ${Math.round(node.x)} ${Math.round(node.y)}`;

export async function tap(id: string) {
  const node = await waitFor(`the ${id} button`, () => byId(id));
  shell(tapCommand(node));
}

export const statusIs = (status: string) =>
  waitFor(`status "${status}"`, () => byId('status')?.text === status, 60000);

/** The ids of this app's notifications that are showing: 1 ongoing, 2 alert. */
export const notificationIds = () =>
  [...shell('cmd notification list').matchAll(new RegExp(`\\|${APP.replaceAll('.', '\\.')}\\|(\\d+)\\|`, 'g'))]
    .map((m) => Number(m[1]))
    .sort();

export function pid() {
  try {
    return shell(`pidof ${APP}`).trim();
  } catch {
    return '';
  }
}

export const launch = () => shell(`am start -W -n ${APP}/.MainActivity`);
