/** ABOUTME: Stage the run's work and keep a bounded patch of whole files, with an inventory of omissions. */
import { INSTALLED_DIRS, ROOT_OUTPUT_DIRS } from '../run/output-paths';
import { script } from './script';

export const PATCH_BYTES = 2 * 1024 * 1024;

const outputs = [
  ...INSTALLED_DIRS,
  ...ROOT_OUTPUT_DIRS,
  'venv',
  'site-packages',
  '.output',
];

export const CAPTURE_CHANGE_SH =
  script`python3 -I - "$BASE" "$OUT" <<'PY' || exit 1
import collections, json, mmap, os, re, subprocess, sys, tempfile
from functools import cache
from pathlib import Path

base, out = sys.argv[1], Path(sys.argv[2])
limit = __PATCH_BYTES__
outputs = set(__OUTPUTS__)
locks = {'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'}

def git(*args, data=None, stdout=subprocess.PIPE, ok=(0,)):
    result = subprocess.run(['git', *args], input=data, stdout=stdout, stderr=subprocess.PIPE)
    if result.returncode not in ok:
        detail = os.fsdecode(result.stderr).strip().splitlines()
        raise SystemExit('Change capture failed: ' + (detail[0] if detail else 'git exit ' + str(result.returncode)))
    return result.stdout

def nul(names):
    return b''.join(os.fsencode(p) + b'\0' for p in names)

def paths(*args, **options):
    return os.fsdecode(git(*args, **options)).split('\0')[:-1]

# Keep tracked edits even under excluded directories. Test additions against
# the starting commit, including files staged or committed during the run.
git('add', '-u')
diff = ('diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', base)
added = set(paths(*diff, '--diff-filter=A', '--name-only', '-z'))
# A placeholder keeps an empty directory in Git. Only actual files in the
# starting commit make new additions to that directory part of the project.
committed = set()
for path in paths('ls-tree', '-r', '--name-only', '-z', base):
    if os.path.basename(path) in ('.keep', '.gitkeep'):
        continue
    folder = os.path.dirname(path)
    while folder and folder not in committed:
        committed.add(folder)
        folder = os.path.dirname(folder)

# Decide once for staged and untracked paths. A global Git exclude could
# hide a new package inside a committed tree in just one workspace.
others = paths('ls-files', '--others', '--exclude-standard', '-z')

# For ambiguous directories require evidence of the installer or build. Never
# discard all of vendor: Rails keeps its own JavaScript alongside vendored gems.
@cache
def output_dir(folder):
    name = os.path.basename(folder)
    if any(folder == d or folder.endswith('/' + d) for d in outputs):
        return True
    if name in ('build', 'dist'):
        return os.path.isfile(folder + '/.vite/manifest.json') or os.path.isfile(folder + '/asset-manifest.json')
    return False

def output_tree(path):
    parts = path.split('/')
    for i, part in enumerate(parts[:-1]):
        folder = '/'.join(parts[:i+1])
        if output_dir(folder):
            return folder
        if (part in ('build', 'dist') and path.endswith(('.js', '.cjs', '.mjs'))
                and os.path.isfile(path) and not os.path.islink(path)):
            # Bundled modules have source boundaries even without a build manifest.
            with open(path, 'rb') as f:
                header = f.read(8192)
                if b'__commonJS' in header and re.search(rb'(?m)^// (?:\.\./)*node_modules/', header):
                    return folder
        if part == 'target':
            if parts[i+1] in ('.rustc_info.json', 'debug', 'release', 'doc', 'CACHEDIR.TAG') and os.path.isfile(folder + '/.rustc_info.json'):
                return folder
            if os.path.isfile(os.path.join(os.path.dirname(folder), 'pom.xml')):
                return folder
        if part == 'vendor':
            if os.path.isfile(folder + '/composer/installed.json'):
                if folder in committed or parts[i+1] in ('autoload.php', 'composer', 'bin') or (
                        len(parts) > i+3 and os.path.isfile('/'.join(parts[:i+3]) + '/composer.json')):
                    return folder
            if (os.path.isfile(folder + '/modules.txt')
                    and os.path.isfile(os.path.join(os.path.dirname(folder), 'go.mod'))):
                return folder

def generated(path):
    if os.path.basename(path) in locks:
        return True
    folder = output_tree(path)
    return folder is not None and folder not in committed

# A new repository appears as a directory or staged gitlink. Walk it without
# entering Git metadata, then apply both the parent and nested ignore rules.
# Baseline submodules aren't additions and stay gitlinks.
nested = set()
for root in added.union(others):
    if not root.endswith('/') and (root not in added or not os.path.isdir(root) or os.path.islink(root)):
        continue
    if generated(root.rstrip('/') + '/'):
        continue
    for folder, dirs, files in os.walk(root.rstrip('/')):
        dirs[:] = [d for d in dirs if d != '.git' and not generated(os.path.join(folder, d) + '/')]
        files.extend(d for d in dirs if os.path.islink(os.path.join(folder, d)))
        nested.update(os.path.join(folder, name) for name in files if name != '.git')
if nested:
    ignored = paths('check-ignore', '--no-index', '-z', '--stdin', data=nul(nested), ok=(0, 1))
    others.extend(nested.difference(ignored))

selected = {p for p in added.union(others)
            if not generated(p) and (not os.path.isdir(p) or os.path.islink(p))}
git('update-index', '--force-remove', '-z', '--stdin', data=nul(added - selected))
git('update-index', '--add', '-z', '--stdin', data=nul(sorted(selected - added)))

# A type change prints a deletion and an addition for the same path. Keep both
# together. Git quotes unusual names in headers, so take paths from its NUL list.
records = paths(*diff, '--raw', '--no-abbrev', '-z')
# A tracked file may be very large but have a tiny edit. Scan offsets on disk
# and read only patches that can fit, rather than rejecting it by blob size.
chunks = {}
with tempfile.TemporaryFile() as spool:
    git(*diff, '--no-color', '--patch', stdout=spool)
    if records:
        with mmap.mmap(spool.fileno(), 0, access=mmap.ACCESS_READ) as patch:
            starts = (m.start() + 1 for m in re.finditer(b'\ndiff --git ', patch))
            start = 0
            for meta, path in zip(records[::2], records[1::2]):
                _, _, old, new, status = meta.split()
                if status == 'T':
                    next(starts)
                end = next(starts, len(patch))
                if start == end:
                    raise ValueError('missing patch for ' + path)
                if os.path.basename(path) not in locks:
                    chunks[path] = (start, end, old if status == 'D' else new)
                start = end
            if start != len(patch):
                raise ValueError('unexpected extra patch')

    # At every level take the smaller sibling subtree first. Use Git's actual
    # patch bytes for new and tracked files alike, including binary notices.
    costs = collections.Counter()
    for path, (start, end, _) in chunks.items():
        if end - start > limit:
            continue
        while path:
            costs[path] += end - start
            path = os.path.dirname(path)

    def order(path):
        branch = []
        while path:
            branch.append((costs[path], path))
            path = os.path.dirname(path)
        return branch[::-1]

    kept = {}
    missing = {}
    remaining = limit
    for path in sorted(chunks, key=order):
        start, end, oid = chunks[path]
        if end - start <= remaining:
            spool.seek(start)
            chunk = spool.read(end - start)
            # Keep Git's binary notification. Invalid UTF-8 cannot pass through text redaction.
            try:
                chunk.decode('utf-8')
            except UnicodeDecodeError:
                pass
            else:
                kept[path] = chunk
                remaining -= len(chunk)
                continue
        missing[path] = oid
omitted = {}
if missing:
    data = ''.join(oid + '\n' for oid in missing.values()).encode()
    lengths = git('cat-file', '--batch-check=%(objectsize)', data=data).splitlines()
    omitted = dict(zip(missing, map(int, lengths), strict=True))

patch = b''.join(kept[p] for p in chunks if p in kept)
(out / 'diff.patch').write_bytes(patch)
(out / 'diffstat.txt').write_bytes(git('-c', 'core.quotePath=false', 'apply', '--stat', data=patch) if patch else b'')
marker = out / 'diff-truncated.txt'
if omitted:
    with marker.open('w') as report:
        for path in sorted(omitted):
            print(json.dumps({'path': path, 'bytes': omitted[path]}), file=report)
else:
    marker.unlink(missing_ok=True)
PY`
    .replace('__PATCH_BYTES__', String(PATCH_BYTES))
    .replace('__OUTPUTS__', JSON.stringify(outputs));
