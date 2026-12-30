/**
 * ABOUTME: The `requests.jsonl` the sandbox's own logger (`LOGGER_PY`) writes for a list of answered GET requests, run
 * under python3 over stand-ins for mitmproxy's flows.
 */
import { execFileSync } from 'node:child_process';

import { LOGGER_PY } from '../assets/static-scripts';

const DRIVER = String.raw`
import json, sys
from types import SimpleNamespace as NS
from urllib.parse import urlsplit
source, requests = json.load(sys.stdin)
logger = {"__name__": "logger"}
exec(source, logger)
lines = []
logger["_write"] = lambda rec: lines.append(json.dumps(rec))
for i, r in enumerate(requests):
    logger["time"] = NS(time=lambda: r["at"])
    to = urlsplit(r["url"])
    logger["response"](NS(
        id=str(i),
        request=NS(method="GET", scheme=to.scheme, pretty_host=to.hostname, pretty_url=r["url"], headers={"user-agent": "agent"},
                   path=to.path + ("?" + to.query if to.query else "")),
        response=NS(status_code=r["status"], raw_content=b"", headers={"location": r["location"]} if "location" in r else {}),
    ))
print("\n".join(lines))
`;

export function loggedRequests(
  requests: { at: number; url: string; status: number; location?: string }[],
): string {
  return execFileSync('python3', ['-I', '-c', DRIVER], {
    encoding: 'utf8',
    input: JSON.stringify([LOGGER_PY, requests]),
  });
}

/** Redirects whose destination carries a sign-in, each to a page on the same site, by where it carries it. */
export const SIGN_IN = '9f2c4e7ab1d83065c7e9f0a4b2d6183c5e7f90a1b3c4d5e6';
export const signInRedirects = [
  `/b?token=${SIGN_IN}`,
  `/c#access_token=${SIGN_IN}`,
  `https://reader:${SIGN_IN}@docs.example.com/d`,
  `/reset/${SIGN_IN}`,
];

/**
 * An open of `/0` to `/3` on docs.example.com, 100 seconds apart, that each get one of those redirects. When
 * `followed`, the client then asks for its page, sending the path and query and neither of the others, as clients do.
 */
export function signInRequests(startSec: number, followed: boolean) {
  return loggedRequests(
    signInRedirects.flatMap((location, i) => {
      const at = startSec + i * 100;
      const url = `https://docs.example.com/${i}`;
      const to = new URL(location, url);
      return [
        { at, url, status: 307, location },
        ...(followed
          ? [
              {
                at: at + 1,
                url: to.origin + to.pathname + to.search,
                status: 200,
              },
            ]
          : []),
      ];
    }),
  );
}

/** A secret a run could write itself, with a slash in it. */
export const WRITTEN_SECRET = 'velvet-harbor/orchid-lantern';

/** Redirects nobody followed, 100 seconds apart, whose path holds that secret as written, then with its slash encoded. */
export function writtenSecretRequests(startSec: number) {
  return loggedRequests(
    ['/', '%2f', '%2F'].map((slash, i) => ({
      at: startSec + i * 100,
      url: `https://docs.example.com/${i}`,
      status: 307,
      location: `/reset/${WRITTEN_SECRET.replace('/', slash)}`,
    })),
  );
}
