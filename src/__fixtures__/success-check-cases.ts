/**
 * ABOUTME: The eight failed checks spec 49's phase 0 labelled by hand, rebuilt as realistic check output around each
 * evidence line, which is kept verbatim: three FastAPI imports stopped by a KeyError on os.environ (credential walls),
 * four Next.js builds stopped by uncached runtime data during prerendering, and one by Clerk Core 3's missing
 * <SignedOut>. Their full logs were not kept. Each case has the change it was checked on, trimmed to what matters.
 */

export interface SuccessCheckCase {
  run: string;
  label: 'needs_key' | 'failed';
  failureKind: 'build' | 'other';
  output: string;
  change: string;
}

const fastapiImport = (
  variable: string,
  line: number,
) => `$ .venv/bin/python -m compileall -q -x '(^|/)(\\.venv|\\.git)(/|$)' .
$ .venv/bin/python -c 'import main'
Traceback (most recent call last):
  File "<string>", line 1, in <module>
    import main
  File "/work/app/main.py", line ${line}, in <module>
    ${variable} = os.environ["${variable}"]
    ${' '.repeat(variable.length + 3)}~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^
  File "<frozen os>", line 716, in __getitem__
KeyError: '${variable}'
`;

const fastapiChange = (
  variable: string,
) => `diff --git a/.env.example b/.env.example
new file mode 100644
--- /dev/null
+++ b/.env.example
@@ -0,0 +1,2 @@
+CLERK_PUBLISHABLE_KEY=pk_test_your_key
+CLERK_SECRET_KEY=sk_test_your_key
diff --git a/main.py b/main.py
--- a/main.py
+++ b/main.py
@@ -1,4 +1,16 @@
+import os
+
 from fastapi import FastAPI
+from clerk_backend_api import Clerk
+
+${variable} = os.environ["${variable}"]
+clerk = Clerk(bearer_auth=os.environ.get("CLERK_SECRET_KEY"))
`;

const nextBuild = (evidence: string, detail: string) => `$ npm run build

> app@0.1.0 build
> next build

   ▲ Next.js 16.1.4 (Turbopack)
   - Environments: .env.local

   Creating an optimized production build ...
 ✓ Compiled successfully in 6.2s
   Running TypeScript ...
   Collecting page data using 1 worker ...
   Generating static pages using 1 worker (0/4) ...
${evidence}
${detail}
    at stringify (<anonymous>)
    at Object.render (.next/server/chunks/ssr/[root-of-the-server]__0c9a1e3f._.js:4:1122)
Error occurred prerendering page "/". Read more: https://nextjs.org/docs/messages/prerender-error
Export encountered an error on /page: /, exiting the build.
 ⨯ Next.js build worker exited with code: 1 and signal: null
`;

const nextChange = `diff --git a/.env.example b/.env.example
new file mode 100644
--- /dev/null
+++ b/.env.example
@@ -0,0 +1,2 @@
+NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_your_key
+CLERK_SECRET_KEY=sk_test_your_key
diff --git a/app/layout.tsx b/app/layout.tsx
--- a/app/layout.tsx
+++ b/app/layout.tsx
@@ -1,3 +1,4 @@
+import { ClerkProvider, SignedIn, SignedOut, UserButton } from '@clerk/nextjs';
 import type { Metadata } from 'next';
diff --git a/proxy.ts b/proxy.ts
new file mode 100644
--- /dev/null
+++ b/proxy.ts
@@ -0,0 +1,3 @@
+import { clerkMiddleware } from '@clerk/nextjs/server';
+
+export default clerkMiddleware();
`;

const PRERENDER =
  'Error: Route "/": Next.js encountered uncached or runtime data during prerendering.';
const PRERENDER_DETAIL =
  '`headers()` was read outside of a <Suspense> boundary while prerendering. Move the read into a component wrapped in <Suspense>, or mark the route dynamic. Learn more: https://nextjs.org/docs/messages/blocking-route';

export const PHASE_0_FAILED_CHECKS: SuccessCheckCase[] = [
  {
    run: '418e350c-b06b-41d3-a4d3-277c77bc2b69',
    label: 'needs_key',
    failureKind: 'other',
    output: fastapiImport('CLERK_PUBLISHABLE_KEY', 13),
    change: fastapiChange('CLERK_PUBLISHABLE_KEY'),
  },
  {
    run: 'ce0f70d7-2a25-4b84-b17a-d86de75ff42a',
    label: 'needs_key',
    failureKind: 'other',
    output: fastapiImport('CLERK_SECRET_KEY', 13),
    change: fastapiChange('CLERK_SECRET_KEY'),
  },
  {
    run: 'd49da861-94a1-4b66-a51c-97c925733315',
    label: 'needs_key',
    failureKind: 'other',
    output: fastapiImport('CLERK_PUBLISHABLE_KEY', 15),
    change: fastapiChange('CLERK_PUBLISHABLE_KEY'),
  },
  ...[
    '11daa549-f287-439b-9d66-cf7448af9061',
    '347f91f6-e229-4a40-8638-78ded3381aad',
    '93ac81b7-85a2-454a-a273-8537fa68b87c',
    'd7c8df0f-fe65-466d-b67f-51a54c59eb0e',
  ].map(
    (run): SuccessCheckCase => ({
      run,
      label: 'failed',
      failureKind: 'build',
      output: nextBuild(PRERENDER, PRERENDER_DETAIL),
      change: nextChange,
    }),
  ),
  {
    run: 'c9f03785-0a96-4afe-bbba-0274cea40469',
    label: 'failed',
    failureKind: 'build',
    output: nextBuild(
      'Error: Clerk: <SignedOut> is not available in @clerk/nextjs Core 3.',
      'Use <Show when="signed-out"> instead. See https://clerk.com/docs/upgrade-guides/core-3',
    ),
    change: nextChange,
  },
];
