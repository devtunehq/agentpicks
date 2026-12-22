/**
 * ABOUTME: The shared terms of the verifier's registry rule: how a refusal is raised and worded, with agent-written
 * text shown printable and bounded, and what an npm registry package's name, version and address look like.
 */

/** Agent-written text as a reason shows it: printable ASCII only, at most 100 characters. */
export function shown(text: string): string {
  return text.replace(/[^\x21-\x7e]/g, '?').slice(0, 100);
}

/** Why the check can't reinstall the tree, which it reads Unmeasured with. */
export class Unreinstallable extends Error {}

export const refuse = (reason: string): never => {
  throw new Unreinstallable(reason);
};

export const outsideRegistry = (name: string, file: string) =>
  refuse(`${shown(name)} in ${file} doesn't come from the public registry.`);

/** A setting the check doesn't allow, named by `key`: one of the check's own fixed names, never one the file wrote. */
export const notAllowed = (key: string, file: string) =>
  refuse(`${file} sets ${key}, which the check doesn't allow.`);

/**
 * A setting outside the check's list, named by its line in a file of lines, else by its file alone, never by what it
 * says: a key the check doesn't know could hold a credential.
 */
export const unknownSetting = (file: string, line?: number) =>
  refuse(
    `${file}${line === undefined ? '' : ` line ${line}`} sets a setting the check doesn't allow.`,
  );

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return refuse(`${file} can't be read.`);
  }
}

/** A package name as the npm registry holds it, a scope included. */
export const NPM_NAME = String.raw`(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*`;

/** A version npm records for a registry package: no range, tag, path or URL. */
export const PLAIN_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Whether `address` is an https URL on one of `hosts`, with no port or credentials. */
export function onHost(address: unknown, hosts: readonly string[]): boolean {
  if (typeof address !== 'string') return false;
  try {
    const url = new URL(address);
    return (
      url.protocol === 'https:' &&
      hosts.includes(url.hostname) &&
      url.port === '' &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

/** The npm registry's host, where npm and pnpm packages reinstall from. */
export const NPM_REGISTRY_HOST = 'registry.npmjs.org';
