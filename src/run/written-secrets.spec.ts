/** ABOUTME: Covers which assigned values count as secrets a run wrote, by each line's grammar, and which are empty, placeholders, references, numbers or code. */
import { describe, expect, it } from 'vitest';

import { writtenSecrets } from './written-secrets';

const SECRET = 'q8XvN2pLr7Tk4WbY9mZc3HdF6sJa1GeU';
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEF';

describe('writtenSecrets: dotenv and shell lines', () => {
  it.each([
    ['a bare value', `AUTH_SECRET=${SECRET}`, [SECRET]],
    ['a bare value of letters only', `AUTH_SECRET=${LETTERS}`, [LETTERS]],
    ['an exported value', `export NEXTAUTH_SECRET=${SECRET}`, [SECRET]],
    ['a double-quoted value', `AUTH_SECRET="${SECRET}"`, [SECRET]],
    ['a single-quoted value', `AUTH_SECRET='${LETTERS}'`, [LETTERS]],
    [
      'a value an environment variable is named',
      'TOKEN=SENTRY_AUTH_TOKEN_VALUE',
      ['SENTRY_AUTH_TOKEN_VALUE'],
    ],
    ['a diff line', `+API_KEY=${SECRET}`, [SECRET]],
    ['a removed diff line', `-STRIPE_SECRET_KEY=${SECRET}`, [SECRET]],
    ['a command prefix', `API_TOKEN=${SECRET} npm run dev`, [SECRET]],
    [
      'escapes, as written and decoded',
      'AUTH_SECRET="ab\\"cd\\\\ef$ghijk"',
      ['ab"cd\\ef$ghijk', 'ab\\"cd\\\\ef$ghijk'],
    ],
    [
      'a bare value with an escape',
      'DB_PASSWORD=pa\\$\\$word12345',
      ['pa$$word12345', 'pa\\$\\$word12345'],
    ],
  ])('finds %s', (_case, text, values) => {
    expect(writtenSecrets([text])).toEqual(values);
  });

  it.each([
    [
      'an empty assignment before a command',
      'SENTRY_DSN= .venv/bin/python manage.py runserver',
    ],
    ['an empty quoted command', 'SENTRY_DSN= ".venv/bin/python"'],
    ['an empty value', 'SENTRY_AUTH_TOKEN='],
    ['a short value', 'API_KEY=abc123'],
    ['a placeholder', 'STRIPE_SECRET_KEY=sk_test_your_key_here'],
    ['changeme', 'DB_PASSWORD=changeme-changeme'],
    ['a reference', 'AUTH_SECRET=${AUTH_SECRET_FROM_VAULT}'],
    ['a command substitution', 'AUTH_SECRET=$(openssl rand -base64 32)'],
    ['a name that is not secret', `NEXTAUTH_URL=${SECRET}`],
  ])('ignores %s', (_case, text) => {
    expect(writtenSecrets([text])).toEqual([]);
  });
});

describe('writtenSecrets: dotenv files', () => {
  const spaced = `AUTH_SECRET = ${SECRET}`;

  it('reads a Write or Edit to a dotenv file with whitespace around `=`', () => {
    const write = { file_path: '/work/app/.env.local', content: `${spaced}\n` };
    const edit = {
      file_path: '/work/app/.env',
      old_string: 'AUTH_SECRET=',
      new_string: `AUTH_SECRET= ${LETTERS} # generated\n`,
    };
    expect(
      writtenSecrets([
        JSON.stringify({ type: 'tool_use', name: 'Write', input: write }),
      ]),
    ).toEqual([SECRET]);
    expect(
      writtenSecrets([
        JSON.stringify({ type: 'tool_use', name: 'Edit', input: edit }),
      ]),
    ).toEqual([LETTERS]);
  });

  it('reads a diff hunk under a dotenv file the same way, and only there', () => {
    const diff = [
      'diff --git a/.env.local b/.env.local',
      '--- /dev/null',
      '+++ b/.env.local',
      `+${spaced}`,
      'diff --git a/app/config.py b/app/config.py',
      '+++ b/app/config.py',
      `+AUTH_TOKEN = ${LETTERS}`,
    ].join('\n');
    expect(writtenSecrets([diff])).toEqual([SECRET]);
  });

  it('keeps the shell rule elsewhere: whitespace after `=` is an empty assignment', () => {
    expect(
      writtenSecrets([
        JSON.stringify({
          type: 'tool_use',
          name: 'Bash',
          input: { command: `AUTH_SECRET= ${SECRET} npm run dev` },
        }),
        JSON.stringify({ file_path: '/work/app/README.md', content: spaced }),
      ]),
    ).toEqual([]);
  });
});

describe('writtenSecrets: key names', () => {
  it.each([
    ['apiKey', `apiKey: "${SECRET}"`],
    ['signing_key', `signing_key = "${SECRET}"`],
    ['clientKey', `{"clientKey": "${SECRET}"}`],
    ['an upper-case KEY', `STRIPE_KEY=${SECRET}`],
    ['an upper-case KEY in YAML', `  LICENSE_KEY: ${SECRET}`],
  ])('counts %s', (_case, text) => {
    expect(writtenSecrets([text])).toEqual([SECRET]);
  });
});

describe('writtenSecrets: never across a line break', () => {
  const PEM_BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7';

  it('takes a value its escapes split into lines one line at a time, without PEM labels', () => {
    expect(
      writtenSecrets([
        `PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n${PEM_BODY}\\n-----END PRIVATE KEY-----\\n"`,
      ]),
    ).toEqual([PEM_BODY]);
  });

  it('takes nothing from a quote left open on its line outside a dotenv file', () => {
    expect(
      writtenSecrets([
        'PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----',
        `  private_key: "${PEM_BODY}`,
      ]),
    ).toEqual([]);
  });

  it('takes a dotenv value open across lines a line at a time, in a file tool input and a diff', () => {
    const content = `PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n${PEM_BODY}\n${SECRET}\n-----END PRIVATE KEY-----"\nNEXT_PUBLIC_URL=https://app.example.dev\n`;
    expect(
      writtenSecrets([
        JSON.stringify({ file_path: '/work/app/.env.local', content }),
      ]),
    ).toEqual([PEM_BODY, SECRET]);
    const diff = `+++ b/.env.local\n${content
      .split('\n')
      .map((line) => `+${line}`)
      .join('\n')}`;
    expect(writtenSecrets([diff])).toEqual([PEM_BODY, SECRET]);
  });

  it('reads a line quoted in Markdown without its quote marks', () => {
    const hex = 'a3f9c81d27e64b05f19e3d8c7a2b6e40';
    expect(
      writtenSecrets([
        JSON.stringify({
          type: 'agent_message',
          text: `Add this to .env.local:\n\n> AUTH_SECRET=${hex}\n`,
        }),
        `> > API_TOKEN="${SECRET}"`,
      ]),
    ).toEqual([hex, SECRET]);
  });
});

describe('writtenSecrets: CRLF line endings', () => {
  it('reads dotenv, shell and YAML lines ending in \\r\\n', () => {
    expect(writtenSecrets([`AUTH_SECRET=${SECRET}\r\nPORT=3000\r\n`])).toEqual([
      SECRET,
    ]);
    expect(writtenSecrets([`  POSTGRES_PASSWORD: ${LETTERS}\r\n`])).toEqual([
      LETTERS,
    ]);
  });
});

describe('writtenSecrets: YAML and source', () => {
  it.each([
    ['a YAML value', `  POSTGRES_PASSWORD: ${SECRET}`, [SECRET]],
    ['a YAML list item', `  - api_key: "${SECRET}"`, [SECRET]],
    ['a JSON member', `{"apiKey": "${SECRET}"}`, [SECRET]],
    [
      'a JS property',
      `const client = new Client({ token: '${SECRET}' });`,
      [SECRET],
    ],
    ['a Python keyword', `client = Client(api_key="${SECRET}")`, [SECRET]],
    [
      'a letters-only credential in source',
      `const apiKey = "QwErTyUiOpAsDfGhJk";`,
      ['QwErTyUiOpAsDfGhJk'],
    ],
    [
      'a letters-only credential as a YAML value',
      `  client_secret: ${LETTERS}`,
      [LETTERS],
    ],
    [
      'a JS string with an escape',
      `const secret = "${SECRET}\\"q";`,
      [`${SECRET}"q`, `${SECRET}\\"q`],
    ],
    [
      "a URL's credentials, not its host",
      'SENTRY_DSN=https://0a1b2c3d4e5f6a7b8c9d@o4505.ingest.sentry.io/45071',
      ['0a1b2c3d4e5f6a7b8c9d'],
    ],
  ])('finds %s', (_case, text, values) => {
    expect(writtenSecrets([text])).toEqual(values);
  });
});

describe('writtenSecrets: JSON', () => {
  it('reads JSON documents and JSONL records decoded, including secret-named members', () => {
    const jsonl = [
      JSON.stringify({ content: `AUTH_SECRET=${LETTERS}\nOTHER=1` }),
      JSON.stringify({ env: { CLIENT_SECRET: SECRET } }),
    ].join('\n');
    expect(writtenSecrets([jsonl])).toEqual([LETTERS, SECRET]);
  });
});

describe('writtenSecrets: recorded managed runs', () => {
  // Lines from the recorded runs in @kit/agent-picks's __fixtures__ that an earlier harvest took
  // for secrets.

  it('finds an upper-case assignment inside a command', () => {
    expect(
      writtenSecrets([`echo "AUTH_SECRET=${LETTERS}" >> .env.local`]),
    ).toEqual([LETTERS]);
    expect(
      writtenSecrets([`docker run -e DB_PASSWORD='${SECRET}' postgres`]),
    ).toEqual([SECRET]);
  });
});
