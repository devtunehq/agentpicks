/**
 * ABOUTME: What a passing check of an app that started empty can have covered. Alone in its file so that DevTune's API
 * reference, which the docs check builds, loads no more of the package than this.
 */

/** What a passing check covered, and the line its step ends with to say so. */
export const CHECKED_WORK = {
  app: 'The app builds.',
  python: 'The Python files compile and their packages are installed.',
  javascript:
    'The JavaScript or TypeScript files parse and their packages are installed.',
  python_and_javascript:
    'The Python files compile, the JavaScript or TypeScript files parse, and their packages are installed.',
} as const;
export type CheckedWork = keyof typeof CHECKED_WORK;
export const CHECKED_KINDS = [
  'app',
  'python',
  'javascript',
  'python_and_javascript',
] as const satisfies readonly CheckedWork[];
