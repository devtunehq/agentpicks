/**
 * ABOUTME: The pinned Muse Code CLI: Meta's Linux x86-64 release binary, by version, URL, size and SHA-256, from the
 * release manifest the public `muse-stable` channel names (https://api.meta.ai/muse-code/channels/muse-stable).
 * Muse Code ships as one native binary, not an npm graph, so this pin is its lock. A self-run on an arm64 host swaps
 * in MUSE_CODE_AARCH64_LOCK.
 */
export const MUSE_CODE_LOCK = {
  version: '1.4.14-R7309.1',
  url: 'https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-x86-linux',
  size: 414_927_192,
  sha256: '0809aac7cb58d18f5022b6d05e02aa1974683c0ec430e5f04d25b60ed17de2da',
} as const;

/**
 * Meta's Linux aarch64 build of the same release, from the same manifest, for a self-run on an arm64 host. Kept apart
 * from MUSE_CODE_LOCK, which hosted runs fingerprint as written.
 */
export const MUSE_CODE_AARCH64_LOCK = {
  url: 'https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-aarch64-linux',
  size: 371_529_960,
  sha256: '3dc39b8fa26f9963cc2038f2966c0932ed5a39f0f9efb39cc0266a261cbbcf76',
} as const;
