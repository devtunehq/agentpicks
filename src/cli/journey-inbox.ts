/** ABOUTME: One private loopback mail drop for one test signup. No spool or shared listener. */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { MIMEType } from 'node:util';

import { z } from 'zod';

const mail = z.strictObject({
  to: z.string(),
  link: z.string(),
  expiresAt: z.number().int(),
});

export async function readBody(message: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    if (size > limit) throw new Error('Size limit');
    chunks.push(chunk);
  }
  if (!message.complete) throw new Error('Incomplete message');
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}

async function readMail(
  req: IncomingMessage,
  to: string,
  verification: string,
) {
  try {
    const type = new MIMEType(req.headers['content-type'] ?? '');
    const charset = type.params.get('charset');
    if (
      type.essence !== 'application/json' ||
      (charset !== null && charset.toLowerCase() !== 'utf-8')
    )
      return null;
    const data = mail.parse(JSON.parse(await readBody(req, 2048)));
    const url = new URL(data.link);
    const token = url.searchParams.get('token');
    if (
      data.to !== to ||
      !token ||
      !/^[a-zA-Z0-9_-]{16,128}$/.test(token) ||
      data.link !== verification + '?token=' + token ||
      data.expiresAt <= Date.now()
    )
      return null;
    return { link: data.link, expiresAt: data.expiresAt };
  } catch {
    return null;
  }
}

export async function openInbox(
  to: string,
  verification: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const path = '/' + randomUUID();
  let claimed = false;
  let deliver: (message: Awaited<ReturnType<typeof readMail>>) => void;
  const delivery = new Promise<Awaited<ReturnType<typeof readMail>>>(
    (resolve) => {
      deliver = resolve;
    },
  );
  const server = createServer({ maxHeaderSize: 4096 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    if (
      claimed ||
      signal.aborted ||
      req.url !== path ||
      req.method !== 'POST'
    ) {
      res.writeHead(404).end();
      return;
    }
    // Claim before reading so a racing duplicate cannot replace this delivery.
    claimed = true;
    const message = await readMail(req, to, verification);
    deliver(message);
    res.writeHead(202).end();
  });
  server.maxConnections = 4;
  const close = () => {
    server.close();
    server.closeAllConnections();
    deliver(null);
  };
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No inbox');
    return {
      address: 'http://127.0.0.1:' + address.port + path,
      delivery,
    };
  } catch (error) {
    close();
    throw error;
  }
}
