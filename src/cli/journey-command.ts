/** ABOUTME: One consented local browser attempt. Chromium stays offline. Only ordered,
 * exact main-frame requests reach the test app, without browser cookies or redirects. */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { MIMEType } from 'node:util';

import type { Browser, Page } from 'playwright-core';
import type { z } from 'zod';

import { journeyReport, journeyTarget, type JourneyReason } from '../journey';
import { openInbox, readBody } from './journey-inbox';
import type { CliContext } from './main';

type Target = z.infer<typeof journeyTarget>;

class Stop extends Error {
  constructor(readonly reason: JourneyReason) {
    super(reason);
  }
}

type Visit = {
  path: string;
  body?: string;
  inbox?: string;
  verification?: { link: string; expiresAt: number };
};

async function documentFor(
  base: string,
  id: string,
  visit: Visit,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (visit.verification && visit.verification.expiresAt <= Date.now())
    throw new Stop('invalid_mail');
  const client = request(visit.verification?.link ?? base + visit.path, {
    method: visit.body === undefined ? 'GET' : 'POST',
    agent: false,
    signal,
    maxHeaderSize: 8192,
    headers: {
      'AgentPicks-Test': id,
      ...(visit.inbox && { 'AgentPicks-Inbox': visit.inbox }),
      ...(visit.body !== undefined && {
        'Content-Type': 'application/x-www-form-urlencoded',
      }),
    },
  });
  const response = once(client, 'response');
  client.end(visit.body);
  const [message] = await response;
  try {
    // Only the initial page precedes signup. Verification can consume a token even on GET.
    const refusal =
      visit.path === '/signup' && visit.body === undefined
        ? 'denied'
        : 'check_local_state';
    if (message.statusCode !== 200)
      throw new Stop(
        message.statusCode >= 300 && message.statusCode < 400
          ? refusal
          : 'check_local_state',
      );
    if (message.headers['agentpicks-test'] !== id) throw new Stop(refusal);
    if (new MIMEType(message.headers['content-type']).essence !== 'text/html')
      throw new Stop('check_local_state');
    return await readBody(message, 65536);
  } finally {
    message.destroy();
  }
}

async function relay(
  page: Page,
  base: string,
  id: string,
  interrupt: AbortController,
  signal: AbortSignal,
) {
  let pending: Visit | undefined;
  await page.context().route('**/*', async (route) => {
    const req = route.request();
    const visit = pending;
    pending = undefined;
    try {
      if (
        !visit ||
        !req.isNavigationRequest() ||
        req.frame() !== page.mainFrame() ||
        req.url() !== base + visit.path ||
        req.method() !== (visit.body === undefined ? 'GET' : 'POST') ||
        (req.postData() ?? '') !== (visit.body ?? '') ||
        (visit.body !== undefined &&
          req.headers()['content-type'] !== 'application/x-www-form-urlencoded')
      )
        throw new Stop('denied');
      const body = await documentFor(base, id, visit, signal);
      await route.fulfill({
        body,
        contentType: 'text/html; charset=utf-8',
        headers: {
          'Cache-Control': 'no-store',
          'Content-Security-Policy':
            "default-src 'none'; form-action 'self'; base-uri 'none'; sandbox allow-forms allow-same-origin",
        },
      });
    } catch (error) {
      interrupt.abort(
        error instanceof Stop ? error : new Stop('check_local_state'),
      );
    }
  });
  return async (visit: Visit) => {
    signal.throwIfAborted();
    pending = visit;
    if (visit.body === undefined) await page.goto(base + visit.path);
    else {
      const form = page.locator('form');
      const button = page.locator('form button, form input[type=submit]');
      if (
        (await form.count()) !== 1 ||
        (await page.locator('input, select, textarea, button').count()) !==
          (visit.inbox ? 2 : 1) ||
        !(await button.isVisible()) ||
        !(await button.isEnabled())
      )
        throw new Stop('denied');
      // Chromium strips even an empty fragment from the intercepted request URL.
      const action =
        (await button.getAttribute('formaction')) ??
        (await form.getAttribute('action'));
      if (action?.includes('#')) throw new Stop('denied');
      await button.click();
    }
    signal.throwIfAborted();
    if (pending) throw new Stop('denied');
    if (page.url() !== base + visit.path) throw new Stop('check_local_state');
  };
}

async function attempt(target: Target, cancelled: AbortSignal) {
  const deadline = AbortSignal.timeout(15000);
  const interrupt = new AbortController();
  const signal = AbortSignal.any([cancelled, deadline, interrupt.signal]);
  const base =
    'http://127.0.0.1:' + target.port + '/agentpicks-test/' + target.route;
  const id = randomUUID();
  const email = id + '@inbox.invalid';
  let completed = 0;
  let loadingSignup = false;
  let browser: Browser | undefined;
  let closing: Promise<boolean> | undefined;
  const close = () => {
    closing ??= browser?.close().then(
      () => true,
      () => false,
    );
  };
  let reason: JourneyReason;
  try {
    const { chromium } = await import('playwright-core');
    signal.throwIfAborted();
    browser = await chromium.launch({
      timeout: 15000,
      handleSIGINT: false,
      handleSIGTERM: false,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    const page = await browser.newPage({
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    const navigate = await relay(page, base, id, interrupt, signal);
    const visit = async (step: Visit) => {
      await navigate(step);
      // An allowed reply confirms submission even when the next step needs a person.
      if (step.body !== undefined) completed++;
      if (await page.locator('[data-owner-review]').count())
        throw new Stop('approval_required');
    };
    loadingSignup = true;
    await visit({ path: '/signup' });
    loadingSignup = false;
    const field = page.locator('form input[type=email][name=email]');
    if (
      (await field.count()) !== 1 ||
      !(await field.isVisible()) ||
      !(await field.isEditable())
    )
      throw new Stop('denied');
    await field.fill(email);
    const inbox = await openInbox(email, base + '/verify/' + id, signal);
    await visit({
      path: '/signup',
      body: new URLSearchParams({ email }).toString(),
      inbox: inbox.address,
    });
    const verification = await inbox.delivery;
    signal.throwIfAborted();
    if (!verification) throw new Stop('invalid_mail');
    completed++;
    // The link is consumed only by the relay, never by the browser's history.
    await visit({ path: '/verify', verification });
    const output = page.locator('output');
    const result = async () => {
      if (
        (await output.count()) !== 1 ||
        !(await output.isVisible()) ||
        (await output.getAttribute('data-attempt')) !== id
      )
        throw new Stop('check_local_state');
      return output.innerText();
    };
    if ((await result()) !== 'Verified') throw new Stop('check_local_state');
    completed++;
    await visit({
      path: '/' + target.goal,
      body: new URLSearchParams({ goal: target.goal }).toString(),
    });
    await visit({ path: '/' + target.goal + '/status' });
    const status = await result();
    signal.throwIfAborted();
    if (status !== 'Created' && status !== 'Absent')
      throw new Stop('check_local_state');
    completed++;
    reason = status === 'Created' ? 'created' : 'absent';
  } catch (error) {
    const stop = interrupt.signal.reason ?? error;
    if (cancelled.aborted) reason = 'cancelled';
    else if (deadline.aborted) reason = 'timed_out';
    else if (
      loadingSignup &&
      (!(stop instanceof Stop) || stop.reason === 'check_local_state')
    )
      reason = 'app_unavailable';
    else if (stop instanceof Stop) reason = stop.reason;
    else reason = browser ? 'check_local_state' : 'browser_unavailable';
  } finally {
    signal.removeEventListener('abort', close);
    interrupt.abort();
    close();
  }
  if (closing && !(await closing)) throw new Error('Browser cleanup failed');
  return journeyReport(target.goal, completed, reason);
}

export async function journeyCommand(args: string[], ctx: CliContext) {
  const [port, route, goal, consent] = args;
  const target = journeyTarget.safeParse({ port, route, goal });
  if (
    !target.success ||
    args.length !== 4 ||
    consent !== '--allow-test-signup'
  ) {
    ctx.err(
      'Use journey --help. Only authorize a disposable local test app with outbound mail disabled.',
    );
    return 2;
  }
  if (process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG) {
    ctx.err('Turn off debug logging before a local journey.');
    return 2;
  }
  if (typeof AbortSignal.any !== 'function') {
    ctx.err(
      'The journey command requires Node.js 20.3 or later. No request was sent.',
    );
    return 2;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const report = await attempt(target.data, controller.signal);
    ctx.out(JSON.stringify(report));
    return report.outcome === 'pass' ? 0 : 1;
  } catch {
    ctx.err('Journey interrupted. Check the local app before trying again.');
    return 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
