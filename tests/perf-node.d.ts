/** Minimal Node APIs used only by offline measurement tests; no browser Node globals. */
declare module 'node:crypto' {
  interface Hash {
    update(text: string, encoding: 'utf8'): Hash;
    update(bytes: Uint8Array): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: 'sha256'): Hash;
}

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: string | Uint8Array, options: 'utf8' | { encoding: 'utf8'; flag: 'wx' }): void;
  export function linkSync(existingPath: string, newPath: string): void;
  export function unlinkSync(path: string): void;
  export function mkdirSync(path: string, options: { recursive: true }): string | undefined;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options: { recursive: true; force: true }): void;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
}

declare module 'node:os' {
  export function tmpdir(): string;
  export function cpus(): { model: string }[];
  export function platform(): string;
  export function arch(): string;
}

declare module 'node:process' {
  export const version: string;
}
