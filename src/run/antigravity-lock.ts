/**
 * ABOUTME: The pinned Antigravity CLI (`agy`): Google's Linux x86-64 and arm64 release tarballs, by version, URL, size
 * and SHA-256, from the google-antigravity/antigravity-cli GitHub release (the asset digests GitHub publishes,
 * https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.21). Each tarball holds one native binary,
 * `antigravity`, so this pin is its lock. Managed runs use the x86-64 build; a self-run on an arm64 host the other.
 */
export const ANTIGRAVITY_LOCK = {
  version: '1.5.21',
  url: 'https://github.com/google-antigravity/antigravity-cli/releases/download/1.5.21/agy_cli_linux_x64.tar.gz',
  size: 104_333_765,
  sha256: '45c992ac7a08475fe895a4fc7cbb865f62d8454027f2f5174a5902c4621b426b',
  aarch64: {
    url: 'https://github.com/google-antigravity/antigravity-cli/releases/download/1.5.21/agy_cli_linux_arm64.tar.gz',
    size: 95_026_676,
    sha256: 'e12d1b26e0da0010b0fe1a83f5934e3a335be287cd909128f81d91ecb0473400',
  },
} as const;
