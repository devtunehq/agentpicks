/**
 * ABOUTME: The scripts that check what an agent left in a folder that started empty, for the test apps with no app of
 * their own to build. `CREATED_WORK_INVENTORY_PY` lists what kind of files it left, and `DECLARED_PY` the Python
 * packages it declared, both before anything is reinstalled (`ask-pypi.ts` then asks PyPI about them); and
 * `CREATED_WORK_PY` is the check's steps, with a script of its own for JavaScript (`created-work-js.ts`). All of them
 * read the agent's files as data: none imports, runs or evaluates one, nor a package the agent installed. Only a web
 * app's own build runs the agent's code.
 */
import { CHECKED_WORK, CREATED_WORK_REASONS } from '../catalogue/created-work';
import { script } from './script';

/** Walks the folder from the working directory: `files()` gives every path but dependencies, caches and environments. */
const WALK_PY = script`import json, os, re, stat, sys

SKIPPED = {"node_modules", ".git", ".venv", ".next", ".nuxt", ".output", ".svelte-kit", "__pycache__", "site-packages",
           ".pytest_cache", ".mypy_cache", ".ruff_cache", ".turbo", ".parcel-cache"}
PYTHON = {".py", ".pyw"}
NODE = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"}
# The files the reinstall reads the packages a project declares from.
DECLARES = re.compile(r"(^|/)(pyproject\.toml|requirements[^/]*\.txt|requirements/[^/]+\.txt)$")


def files():
    for folder, dirs, names in os.walk("."):
        # A virtual environment under any name holds packages and scripts of Python's own, none the agent wrote.
        dirs[:] = sorted(d for d in dirs if d not in SKIPPED and not os.path.lexists(os.path.join(folder, d, "pyvenv.cfg")))
        for name in sorted(names) + [d for d in dirs if os.path.islink(os.path.join(folder, d))]:
            yield os.path.normpath(os.path.join(folder, name))


def read(path, limit):
    """The bytes of a plain file the agent wrote; None for a link, anything else, or one past the limit."""
    at = "."
    for part in path.split("/"):
        at = os.path.join(at, part)
        if os.path.islink(at):
            return None
    try:
        with os.fdopen(os.open(at, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                return None
            data = f.read(limit + 1)
    except OSError:
        return None
    return None if len(data) > limit else data
`;

/**
 * Prints, as JSON, whether the folder has Python files and JavaScript or TypeScript files, the paths of its package.json
 * files and of those that declare Python packages (pyproject.toml, requirements*.txt and requirements/*.txt), and the
 * folder of each package.json that is the nearest one above some JavaScript or TypeScript file.
 */
export const CREATED_WORK_INVENTORY_PY =
  WALK_PY +
  script`
found, node = {"python": False, "packageJson": [], "python_manifests": []}, []
for path in files():
    name, extension = os.path.basename(path), os.path.splitext(path)[1].lower()
    found["python"] |= extension in PYTHON
    if extension in NODE:
        node.append(path)
    if name == "package.json":
        found["packageJson"].append(path)
    if DECLARES.search(path):
        found["python_manifests"].append(path)
packages, code = {os.path.dirname(path) for path in found["packageJson"]}, set()
for path in node:
    folder = os.path.dirname(path)
    while folder and folder not in packages:
        folder = os.path.dirname(folder)
    if folder in packages:
        code.add(folder or ".")
print(json.dumps({**found, "node": bool(node), "node_packages": sorted(code)}))
`;

/**
 * `<paths of the files that declare Python packages, as JSON> [runtime]`: prints, as JSON, the packages those files declare
 * (`requirements`, each its name and the requirement rebuilt from its parts), or why the check can't take them from
 * PyPI (`refused`): a line that is anything but a requirement or an include of another of those files, such as an
 * option, an index, a path or a URL, or a setting of the project, uv or pip that names a source of its own. With
 * `runtime`, it reads only what the app at the folder's top needs to run: its requirements.txt and what that includes,
 * and its pyproject.toml without optional dependencies and dependency groups. It reads each requirement with the grammar
 * pip does. Where any other file names an index, such as a Dockerfile, each package has the file as its `otherIndex`.
 */
export const DECLARED_PY =
  WALK_PY +
  script`
import configparser, graphlib, tomllib
from pip._vendor.packaging.requirements import InvalidRequirement, Requirement
from pip._vendor.packaging.utils import canonicalize_name

declared = []


def refuse(reason):
    print(json.dumps({"refused": reason}))
    sys.exit(0)


def shown(text):
    return re.sub(r"[^\x21-\x7e]", "?", text)[:100]


def add(text, where):
    try:
        requirement = Requirement(text)
    except InvalidRequirement:
        refuse(where + " isn't a package from the public registry, so the check can't reinstall from it.")
    if requirement.url:
        refuse(shown(requirement.name) + " in " + where + " doesn't come from the public registry.")
    if requirement.marker and not requirement.marker.evaluate({"extra": ""}):
        return
    requirement.marker = None
    declared.append({"name": canonicalize_name(requirement.name), "requirement": str(requirement)})


def requirements(path, text):
    lines = text.splitlines()
    at, hashed, loose = 0, 0, None
    while at < len(lines):
        first, line = at + 1, lines[at]
        # A comment never continues onto the next line.
        while line.endswith("\\") and not line.lstrip().startswith("#") and at + 1 < len(lines):
            at += 1
            line = line[:-1] + lines[at]
        at += 1
        line = re.sub(r"(^|\s+)#.*$", "", line).strip()
        # Whether the package is on PyPI doesn't turn on its hashes.
        line, hashes = re.subn(r"\s+--hash(=|\s+)\S+", "", line)
        hashed += hashes
        # Another of the folder's files. Without runtime it is one this reads anyway: its packages install too, whichever
        # of the two the line names it as. With it, constraints are refused, since they also limit packages no file lists.
        other = re.fullmatch(r"(?:(-r|--requirement)|-c|--constraint)(?:\s+|=|(?<=-[rc]))(\S+)", line)
        named = other and os.path.normpath(os.path.join(os.path.dirname(path), other[2]))
        if named in PATHS or (RUNTIME and named in FOUND):
            if RUNTIME and not other[1]:
                refuse("%s line %d limits versions with a constraints file, which the check doesn't read." % (shown(path), first))
            if named not in reading:
                reading.append(named)
            includes.setdefault(path, []).append(named)
            continue
        if line:
            add(line, "%s line %d" % (shown(path), first))
            if not hashes or "==" not in line.split(";")[0]:
                loose = loose or first
    # One hash makes pip ask for one, and a pinned version, on every line.
    if hashed and loose:
        refuse("%s line %d isn't only a pinned requirement with its markers and --hash=sha256 values, so the check can't "
               "reinstall from it." % (shown(path), loose))


def table(value, *keys):
    for key in keys:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def toml(path, text):
    try:
        return tomllib.loads(text)
    except (tomllib.TOMLDecodeError, RecursionError):
        refuse(shown(path) + " can't be read.")


# What names where uv takes a package from, in pyproject.toml's tool.uv and in a uv.toml.
UV_SOURCES = ("sources", "index", "index-url", "extra-index-url", "find-links")


def uv_sources(path, settings, prefix=""):
    for keys in [(key,) for key in UV_SOURCES] + [("pip", key) for key in UV_SOURCES]:
        if table(settings, *keys):
            refuse("%s sets %s%s, which the check doesn't read." % (shown(path), prefix, ".".join(keys)))


def uv_settings(path, text):
    uv_sources(path, toml(path, text))


def pip_settings(path, text):
    settings = configparser.RawConfigParser(strict=False)
    try:
        settings.read_string(text)
    except configparser.Error:
        refuse(shown(path) + " can't be read.")
    for section in settings.sections():
        for key, value in settings.items(section):
            if key.replace("_", "-") in ("index-url", "extra-index-url", "find-links") and value:
                refuse("%s sets %s, which the check doesn't read." % (shown(path), key))


def pyproject(path, text):
    where, project = shown(path), toml(path, text)
    uv_sources(path, table(project, "tool", "uv"), "tool.uv.")
    for tool, keys in (("pdm", ("source",)), ("poetry", ("source", "dependencies", "group", "dev-dependencies"))):
        for key in keys:
            if table(project, "tool", tool, key):
                refuse("%s sets tool.%s.%s, which the check doesn't read." % (where, tool, key))
    if "dependencies" in (table(project, "project", "dynamic") or []):
        refuse(where + " computes its dependencies, which the check doesn't run.")
    lists = [table(project, "project", "dependencies")]
    # Nothing says which of its optional groups go together.
    for groups in () if RUNTIME else (table(project, "project", "optional-dependencies"), table(project, "dependency-groups")):
        lists += list(groups.values()) if isinstance(groups, dict) else []
    for entries in lists:
        for entry in entries if isinstance(entries, list) else []:
            # A group that includes another is a table; the other is read on its own.
            if isinstance(entry, str):
                add(entry, where)


# A line that names an index or a place of its own to find packages, such as a Dockerfile's PIP_INDEX_URL, a README's pip
# install --index-url or a Modal image's extra_index_url. git's --index and curl's -f name none.
NAMES_INDEX = re.compile(
    r"^(?![ \t]*(?:#|//)).*(?:"
    r"\b(?:PIP|UV)_(?!NO_)[A-Z_]*(?:INDEX|FIND_LINKS)|\bPDM_PYPI_URL\b|\bPOETRY_REPOSITORIES_"
    r"|\b(?:extra-)?index-url\b|--find-links\b|\bextra_index_url\b|\bfind_links\s*=|\bindex_url\s*=\s*[\"']http"
    r"|--(?:default-)?index[\s\"',=]{1,5}(?:\w+=)?(?:https?:|\$)"
    r"|\b(?:pip3?|uv)(?:[\"',\s]{1,5}--?[\w-]+){0,5}[\"',\s]{1,5}(?:pip[\"',\s]{1,5})?(?:install|add|sync|lock|compile|wheel|download)\b"
    r"[^\n&;|]{0,300}[\"',\s]-[qv]{0,3}[if][\"',\s=]{0,5}[^\"',\s=-]"
    r"|\bpoetry source add\b|\[\[(?:index|tool\.(?:uv\.index|pdm\.source|poetry\.source))\]\])", re.M)


def other_index():
    """The first file that names one, whatever kind of file it is: a notebook with its output can be a few megabytes."""
    for path in FOUND:
        data = read(path, 8 * 1024 * 1024)
        text = re.sub(r"\\\r?\n", " ", data.decode("utf-8", "replace")) if data else ""
        # A Modal image takes its index from any value; elsewhere an index_url can be a search index or a page.
        if NAMES_INDEX.search(text) or ("pip_install" in text and re.search(r"\bindex_url\s*=", text)):
            return shown(path)
    return None


PATHS, RUNTIME = json.loads(sys.argv[1]), "runtime" in sys.argv[2:]
READS = {"pyproject.toml": pyproject, "uv.toml": uv_settings, "pip.conf": pip_settings, "pip.ini": pip_settings}
ROOT = ("requirements.txt", "pyproject.toml", "uv.toml", "pip.conf", "pip.ini")
FOUND = list(files())
settings = [path for path in FOUND if os.path.basename(path) in ROOT[2:]]
# The files left to read; one that includes another adds it.
reading = [path for path in PATHS + settings if path in ROOT or not RUNTIME]
includes = {}
for path in reading:
    data = read(path, 256 * 1024)
    try:
        text = None if data is None else data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = None
    if text is None:
        refuse(shown(path) + " can't be read.")
    READS.get(os.path.basename(path), requirements)(path, text)
if RUNTIME:
    try:
        graphlib.TopologicalSorter(includes).prepare()
    except graphlib.CycleError:
        refuse("The requirements files include each other, which pip doesn't install.")
elsewhere = other_index() if declared else None
print(json.dumps({"requirements": [{**entry, "otherIndex": elsewhere} for entry in declared] if elsewhere else declared}))
`;

/**
 * `python3 -I created-work.py <files|app>`, run from the folder: the check's two steps. Before the agent (no
 * `CREATED_WORK_ENV`) both pass on a folder with nothing in it. After it, `app` builds the one web app the host found,
 * with its framework's own binary, and passes at once without one; `files` passes at once with one, and otherwise
 * compiles each Python file and parses each JavaScript or TypeScript one, and looks for each import in the standard
 * library, the agent's files and the installed packages, by their files alone. It exits 0 when all hold, 1 naming each
 * file and package that doesn't, and a `CREATED_WORK_UNMEASURED` code when it can't tell. A definite failure is
 * reported over one it can't tell. An import the code goes on without is not a failure; one that isn't installed
 * and loads only inside a function, a loop, a match or a with block can't be told, since it may never run here. The last
 * line it prints says what it found.
 */
export const CREATED_WORK_PY =
  WALK_PY +
  `
REASONS = json.loads(${JSON.stringify(JSON.stringify(CREATED_WORK_REASONS))})
CHECKED = json.loads(${JSON.stringify(JSON.stringify(CHECKED_WORK))})
` +
  script`
import ast, collections, importlib.machinery, operator, subprocess, sysconfig, warnings

LANGUAGE, UNREAD = 70, 73
SOURCE_LIMIT = 4 * 1024 * 1024
SHOWN = 20
# Notes and settings, by name or extension: none of them is code.
NOTES = {".md", ".mdx", ".txt", ".rst", ".adoc"}
SETTINGS = {"package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock",
            "bun.lock", "bun.lockb", "tsconfig.json", "jsconfig.json", "pyproject.toml", "uv.lock", "poetry.lock",
            "Pipfile", "Pipfile.lock", "LICENSE", "README", "NOTICE"}
SETTINGS_FOLDERS = {".vscode", ".idea", ".claude", ".cursor", ".codex", ".gemini"}
# Program files the check can't read. One beside good Python or JavaScript, or a web app that builds, leaves work unchecked.
# Shell, SQL, markup, styles and settings aren't programs of their own, and a header or a Gradle script comes with one.
UNREADABLE = {".go", ".rs", ".java", ".kt", ".scala", ".groovy", ".rb", ".php", ".cs", ".fs", ".vb", ".c", ".cc", ".cpp", ".cxx",
              ".m", ".mm", ".swift", ".dart", ".ex", ".exs", ".erl", ".clj", ".cljs", ".lua", ".pl", ".pm", ".r", ".jl", ".hs",
              ".ml", ".cr", ".nim", ".zig", ".sol"}

problems, unsure = [], []
# The agent's own files by the name a module of theirs would have, and whether another file could name its packages.
OWN, ELSEWHERE, INLINE = set(), [], set()
# Files that list packages in ways the reinstall doesn't read.
OTHER_LISTS = re.compile(r"(^|/)(setup\.(py|cfg)|Pipfile|poetry\.lock|environment\.ya?ml|[^/]*requirements[^/]*\.(txt|in)|requirements/[^/]+\.in)$")


def shown(text):
    return re.sub(r"[^\x20-\x7e]", "?", str(text))[:200]


def problem(path, line, text):
    problems.append((path, line, text))


def cant_tell(path, line, text):
    unsure.append((path, line, text))


def report(entries):
    for path, line, text in entries[:SHOWN]:
        if path:
            print("%s:%d" % (shown(path), line or 1))
        print("error: " + shown(text))
    if len(entries) > SHOWN:
        print("and %d more" % (len(entries) - SHOWN))


def is_note(path):
    parts = path.split("/")
    name = parts[-1]
    return (name in SETTINGS or name.startswith(".") or os.path.splitext(name)[1].lower() in NOTES
            or any(part in SETTINGS_FOLDERS for part in parts[:-1]))


# Where Python looks for a module, by files alone: a folder with __init__, a module file, or a namespace folder.
SUFFIXES = [".py", *importlib.machinery.EXTENSION_SUFFIXES, ".pyc"]
STDLIB = [sysconfig.get_path("stdlib"), sysconfig.get_config_var("DESTSHARED") or ""]
SITE = []
ASKED = {}


def python_has(dotted):
    """Whether Python itself has a module that has no file: one compiled into it, or one its own code adds as it loads,
    such as collections.abc. A Python that can load nothing but its own code is asked."""
    if dotted not in ASKED:
        parent = dotted.rpartition(".")[0]
        find = ("import importlib.util, sys; name, parent = sys.argv[1:]; parent and importlib.import_module(parent); "
                "sys.exit(name not in sys.modules and importlib.util.find_spec(name) is None)")
        ASKED[dotted] = subprocess.run([sys.executable, "-I", "-S", "-c", find, dotted, parent], cwd="/", stdin=subprocess.DEVNULL,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    return ASKED[dotted]


def site_folders():
    base = os.path.join(".venv", "lib", "python%d.%d" % sys.version_info[:2], "site-packages")
    if not os.path.isdir(base):
        return []
    folders = [base]
    for name in sorted(os.listdir(base)):
        if not name.endswith(".pth"):
            continue
        with open(os.path.join(base, name), encoding="utf-8", errors="replace") as f:
            # A path line adds a folder; an import line is code, which nothing here runs.
            folders += [os.path.join(base, line.strip()) for line in f
                        if line.strip() and not line.startswith(("#", "import ", "import\t"))]
    return [folder for folder in folders if os.path.isdir(folder)]


def locate(folders, name):
    """(kind, where, folders to look in next, the module's own file) for name in folders, in order; None when absent."""
    spaces = []
    for folder in folders:
        inner = os.path.join(folder, name)
        for suffix in SUFFIXES:
            if os.path.isfile(os.path.join(inner, "__init__" + suffix)):
                return "package", folder, [inner], os.path.join(inner, "__init__" + suffix)
        for suffix in SUFFIXES:
            if os.path.isfile(inner + suffix):
                return "module", folder, [], inner + suffix
        # A folder is a package without __init__ only when it holds modules.
        if os.path.isdir(inner) and any(n.endswith(tuple(SUFFIXES)) for _, _, names in os.walk(inner) for n in names):
            spaces.append(inner)
    return ("namespace", spaces[0], spaces, None) if spaces else None


def installed(folder):
    return any(folder == site or folder.startswith(site + os.sep) for site in SITE)


def binds(path, name):
    """Whether a package's own __init__ gives it name, or makes names up as it runs, which reading it can't tell."""
    if not path.endswith(".py"):
        return True
    try:
        with open(path, "rb") as f:
            tree = ast.parse(f.read())
    except (OSError, SyntaxError, ValueError, RecursionError, MemoryError):
        return True
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if node.name in (name, "__getattr__"):
                return True
        elif isinstance(node, ast.alias):
            if node.name == "*" or (node.asname or node.name.split(".")[0]) == name:
                return True
        elif isinstance(node, ast.Name):
            if node.id in ("globals", "setattr", "exec", "vars") or (node.id == name and isinstance(node.ctx, ast.Store)):
                return True
        elif isinstance(node, ast.Attribute) and node.attr == "modules":
            return True
    return False


def adds_modules(path):
    """Whether an installed module's own file names the hooks that add modules it has no file for, as six does."""
    if not path.endswith(".py"):
        return True
    with open(path, "rb") as f:
        text = f.read()
    return any(hook in text for hook in (b"sys.modules", b"__path__", b"meta_path"))


def follow(folders, parts):
    """The last of parts found from folders, and how many were."""
    found = None
    for count, part in enumerate(parts):
        nested = locate(folders, part)
        if nested is None:
            return found, count
        found, folders = nested, nested[2]
    return found, len(parts)


def look_up(path, parts):
    """(what was found, how many parts of it) for an absolute import in the file at path."""
    own, at = [], os.path.dirname(path) or "."
    while True:
        own += [at, os.path.join(at, "src")]
        if at == ".":
            break
        at = os.path.dirname(at) or "."
    found, count = follow(own, parts)
    if count and found[0] != "namespace":
        return found, count
    if parts[0] in sys.stdlib_module_names:
        found, count = follow(STDLIB, parts)
        if count < len(parts) and python_has(".".join(parts)):
            return ("python", None, [], None), len(parts)
        return (("python", None, [], None), 1) if count == 0 and python_has(parts[0]) else (found, count)
    # A folder of the agent's with a package's name joins it only when the package has no __init__ of its own.
    return follow(own + SITE, parts)


# What is wrong with one import, whether the check is sure of it, whether a try around it may catch something else or
# nothing, the package or file it names, and whether that is there without a name the import takes from it.
Wrong = collections.namedtuple("Wrong", "line text sure later module nameless", defaults=[False])


def wrong(line, text, module, doubt=""):
    return [Wrong(line, text + doubt, not doubt, False, module)]


def maybe(found):
    """The same, of code that may not run."""
    return [one._replace(text=one.text + ", though the code may never load it", sure=False) if one.sure else one
            for one in found]


def doubted(path, dotted):
    """Why a module that isn't installed here may still be where the code runs; empty when nothing says so."""
    return (", though the script names packages in a comment" if path in INLINE
            else ", though Python has it on another system" if dotted in sys.stdlib_module_names
            else ", though the agent has a file or folder of that name" if dotted.rsplit(".", 1)[-1] in OWN
            else ", though another file may declare it" if ELSEWHERE else "")


def check_import(path, line, parts, names):
    dotted = ".".join(parts)
    found, count = look_up(path, parts)
    kind, folder, inner, own_file = found or ("namespace", None, [], None)
    # The name of a folder of the agent's with no __init__ is no sign that a package of that name is there.
    if count == len(parts) and kind == "namespace" and not any(map(installed, inner)) and not set(names) - {"*"}:
        return wrong(line, "imports %s, which isn't installed" % dotted, parts[0], doubted(path, dotted))
    if count == len(parts):
        return check_names(path, line, dotted, found, names)
    if kind == "namespace":
        # A namespace has no file of its own that could add modules, so a part no installed package has is missing.
        gone = ".".join(parts[:count + 1])
        lost = "isn't installed" if count == 0 or any(map(installed, inner)) else "doesn't exist"
        return wrong(line, "imports %s, which %s" % (dotted if count else parts[0], lost), parts[0], doubted(path, gone))
    return wrong(line, "imports %s, which doesn't exist" % dotted, parts[0],
                 " as a file of the installed package" if folder and installed(folder) and adds_modules(own_file) else "")


def check_names(path, line, dotted, found, names):
    """from a package import names: a namespace has only its modules; the agent's own package also what __init__ binds."""
    kind, folder, inner, own_file = found
    if kind not in ("namespace", "package") or (kind == "package" and (folder in STDLIB or installed(folder))):
        return []
    return [one._replace(nameless=True) for name in names if name != "*" and not locate(inner, name) and not (own_file and binds(own_file, name))
            for one in wrong(line, "imports %s from %s, which doesn't exist" % (name, dotted or "its own folder"), dotted.split(".")[0],
                             doubted(path, "%s.%s" % (dotted, name)) if kind == "namespace" else "")]


def check_relative(path, line, level, parts, names):
    base = os.path.dirname(path) or "."
    for _ in range(level - 1):
        if base == ".":
            return wrong(line, "imports from a folder above the app", ".")
        base = os.path.dirname(base) or "."
    if not parts:
        init = os.path.join(base, "__init__.py")
        return check_names(path, line, "", ("package", base, [base], init if os.path.isfile(init) else None), names)
    dotted = "." * level + ".".join(parts)
    found, count = follow([base], parts)
    if count < len(parts):
        return wrong(line, "imports %s, which doesn't exist" % dotted, ".")
    return check_names(path, line, dotted, found, names)


def names_in(node):
    return {n.id for n in ast.walk(node) if isinstance(n, ast.Name)} | {n.attr for n in ast.walk(node) if isinstance(n, ast.Attribute)}


GUARDS = {"ImportError", "ModuleNotFoundError"}
EXITS = {"sys.exit", "os._exit", "exit", "quit", "SystemExit"}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
# What a test the check can decide compares: this Python, on the system the agent worked on.
KNOWN = {"TYPE_CHECKING": False, "typing.TYPE_CHECKING": False, "__name__": "__main__", "sys.platform": sys.platform,
         "os.name": os.name, "sys.version_info": tuple(sys.version_info), "version_info": tuple(sys.version_info),
         "sys.version_info.major": sys.version_info.major, "sys.version_info.minor": sys.version_info.minor, "six.PY2": False, "six.PY3": True}
COMPARES = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt, ast.LtE: operator.le, ast.Gt: operator.gt,
            ast.GtE: operator.ge}


def value(node):
    """What an if's test comes to, worked out from its parts and never run; raises for one the check can't decide."""
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, (ast.Name, ast.Attribute)):
        return KNOWN[ast.unparse(node)]
    if isinstance(node, ast.Tuple):
        return tuple(value(item) for item in node.elts)
    if isinstance(node, ast.Subscript):
        at = node.slice
        return value(node.value)[slice(None, value(at.upper)) if isinstance(at, ast.Slice) and not (at.lower or at.step) else value(at)]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return not value(node.operand)
    if isinstance(node, ast.Compare) and len(node.ops) == 1:
        return COMPARES[type(node.ops[0])](value(node.left), value(node.comparators[0]))
    if isinstance(node, ast.Call) and ast.unparse(node.func) == "sys.platform.startswith" and len(node.args) == 1:
        return sys.platform.startswith(value(node.args[0]))
    raise KeyError


def harmless(node):
    """Whether running this can only go on to what follows: it calls nothing but print."""
    if isinstance(node, (*FUNCTIONS, ast.Lambda)):
        return True
    if isinstance(node, (ast.Raise, ast.Assert, ast.Return)) or (isinstance(node, ast.Call) and ast.unparse(node.func) != "print"):
        return False
    return all(map(harmless, ast.iter_child_nodes(node)))


def fails(node):
    """Whether a statement ends the program with an error, whatever happens."""
    call = node.value if isinstance(node, ast.Expr) else node.exc if isinstance(node, ast.Raise) else None
    if isinstance(call, ast.Call) and ast.unparse(call.func) in EXITS:
        said = call.args[0] if call.args else None
        return isinstance(said, ast.JoinedStr) or (isinstance(said, ast.Constant) and bool(said.value))
    return isinstance(node, ast.Raise) and "SystemExit" not in names_in(node)


def ends(body):
    """How these statements can end: they stop the program with an error, leave, go on, or can't be told."""
    ways = set()
    for node in body:
        if isinstance(node, ast.If) and harmless(node.test):
            how = ends(node.body) | ends(node.orelse)
        elif isinstance(node, (ast.Return, ast.Break, ast.Continue)):
            how = {"leave" if all(map(harmless, ast.iter_child_nodes(node))) else "unknown"}
        else:
            how = {"stop" if fails(node) else "on" if harmless(node) else "unknown"}
        ways |= how - {"on"}
        if "on" not in how:
            return ways
    return ways | {"on"}


def look_try(path, node, lazy):
    """The try's imports, and when one isn't there, those of the handler that catches that instead of it."""
    ran = look(path, node.body, lazy)
    found = maybe([one for one in ran if one.later]) + look(path, node.finalbody, lazy)
    gone = [one for one in ran if not one.later]
    catches = [(handler, None if handler.type is None else names_in(handler.type)) for handler in node.handlers]
    catcher = next((entry for entry in catches if entry[1] is None or entry[1] & (GUARDS | {"Exception", "BaseException"})), None)
    if not gone or catcher is None:
        rest = [child for handler, caught in catches if caught is None or not caught & GUARDS for child in handler.body]
        return found + gone + look(path, node.orelse, lazy) + maybe(look(path, rest, lazy))
    handler, caught = catcher
    how = ends(handler.body)
    if how == {"stop"}:
        return found + [one._replace(later=True) for one in gone]
    names = {one.module for one in gone}
    # A handler that imports the same package again did something to put it there.
    fallback = [maybe([one])[0] if one.module in names else one for one in look(path, handler.body, lazy)]
    if not any(one.sure for one in gone):
        fallback = maybe(fallback) + maybe(look(path, node.orelse, lazy))
    # Catching everything, or stopping on some path alone, doesn't say the code goes on without it. Python raises a plain
    # ImportError for a name that isn't in a module it found.
    unnamed = any(one.nameless for one in gone) and "ImportError" not in (caught or ())
    return found + fallback + (maybe(gone) if how & {"stop", "unknown"} or unnamed or caught is None or not caught & GUARDS else [])


def look(path, nodes, lazy=False):
    """What is wrong with each import in these statements; lazy when they may run where other packages are installed."""
    found = []
    for node in nodes:
        loads = []
        if isinstance(node, ast.Import):
            for alias in node.names:
                loads += check_import(path, node.lineno, alias.name.split("."), [])
        elif isinstance(node, ast.ImportFrom):
            parts, names = node.module.split(".") if node.module else [], [alias.name for alias in node.names]
            loads = (check_relative(path, node.lineno, node.level, parts, names) if node.level
                     else check_import(path, node.lineno, parts, names))
        elif isinstance(node, (ast.Try, ast.TryStar)):
            found += look_try(path, node, lazy)
        elif isinstance(node, ast.If):
            try:
                found += look(path, node.body if value(node.test) else node.orelse, lazy)
            except (KeyError, TypeError, IndexError):
                found += maybe(look(path, node.body + node.orelse, lazy))
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            # contextlib.suppress(ImportError) goes on without them.
            if not any(names_in(item.context_expr) & GUARDS for item in node.items):
                found += look(path, node.body, True)
        else:
            inner = [child for child in ast.iter_child_nodes(node) if isinstance(child, (ast.stmt, ast.match_case))]
            ran = look(path, inner, lazy or isinstance(node, FUNCTIONS))
            # No case of a match and no turn of a loop need run.
            found += ([one._replace(later=True) for one in ran] if isinstance(node, FUNCTIONS)
                      else maybe(ran) if isinstance(node, (ast.Match, ast.For, ast.AsyncFor, ast.While)) else ran)
        found += maybe(loads) if lazy else loads
    return found


def check_python(path):
    """Compiles one file and looks for its imports; whether it holds any code."""
    source = read(path, SOURCE_LIMIT)
    if source is None:
        cant_tell(path, 1, "the check can't read this file")
        return True
    # A script can name its packages in a comment, for a runner that installs them each time.
    if re.search(rb"(?m)^# /// script", source):
        INLINE.add(path)
    try:
        compile(source, path, "exec", dont_inherit=True)
        tree = ast.parse(source, path)
    except SyntaxError as error:
        problem(path, error.lineno, "%s: %s" % (type(error).__name__, error.msg))
        return True
    except ValueError as error:
        problem(path, 1, "SyntaxError: %s" % error)
        return True
    except (RecursionError, MemoryError):
        cant_tell(path, 1, "the check can't read this file")
        return True
    try:
        found = look(path, tree.body)
    except RecursionError:
        cant_tell(path, 1, "the check can't read this file")
        return True
    for one in found:
        (problem if one.sure else cant_tell)(path, one.line, one.text)
    return any(not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)) for n in tree.body)


def names_modules_elsewhere(path):
    """Whether a file can tell a browser or Deno where a module's name leads: an import map, or Deno's settings."""
    name = os.path.basename(path)
    if name in ("deno.json", "deno.jsonc", "import_map.json"):
        return True
    return name.endswith((".html", ".htm")) and b"importmap" in (read(path, SOURCE_LIMIT) or b"importmap")


def check_node(paths, mapped):
    """Parses the JavaScript and TypeScript files in Node, which only reads them; whether any holds code."""
    script_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "created-work.cjs")
    ran = subprocess.run(["node", "--expose-internals", "--no-warnings", script_path, os.getcwd(), "mapped" if mapped else ""], cwd="/",
                         input=json.dumps(paths).encode(), stdout=subprocess.PIPE)
    try:
        found = json.loads(ran.stdout)
        problems.extend(tuple(entry) for entry in found["problems"])
        unsure.extend(tuple(entry) for entry in found["unsure"])
        return found["code"]
    except (ValueError, KeyError, TypeError):
        cant_tell(None, None, "the check couldn't read the JavaScript and TypeScript files")
        return True


def unmeasured(code):
    print(REASONS[str(code)])
    sys.exit(code)


def is_unreadable(path):
    return os.path.splitext(path)[1].lower() in UNREADABLE and not os.path.islink(path)


def check_files():
    python, node, other = [], [], []
    mapped = False
    for path in files():
        extension = os.path.splitext(path)[1].lower()
        mapped = mapped or names_modules_elsewhere(path)
        if OTHER_LISTS.search(path) and not DECLARES.search(path):
            ELSEWHERE.append(path)
        if extension in PYTHON:
            OWN.update(part.split(".")[0] for part in path.split("/"))
        if os.path.islink(path):
            other.append(path)
        elif extension in PYTHON:
            python.append(path)
        elif extension in NODE:
            node.append(path)
        elif not is_note(path):
            other.append(path)
    if work is None:
        if python or node or other:
            print("error: the folder isn't empty before the agent starts")
            sys.exit(1)
        return print("The folder is empty.")
    try:
        with open(os.path.join(".venv", "not-on-pypi.json"), encoding="utf-8") as f:
            for package in json.load(f):
                problem(None, None, "PyPI has no %s %s, which the project declares" % (package["name"], package["version"])
                        if "version" in package else "PyPI has no package named %s, which the project declares" % package["name"])
    except FileNotFoundError:
        pass
    SITE.extend(site_folders())
    # Every file is checked, whatever the ones before it hold.
    code = [check_python(path) for path in python]
    code += [check_node(node, mapped)] if node else []
    if problems:
        report(problems)
        sys.exit(1)
    if unsure:
        report(unsure)
        unmeasured(UNREAD)
    if any(map(is_unreadable, other)) or other and not any(code):
        unmeasured(LANGUAGE)
    if not any(code):
        print("error: the agent wrote no code")
        sys.exit(1)
    print(CHECKED["python_and_javascript" if python and node else "python" if python else "javascript"])


warnings.simplefilter("ignore")
work = json.loads(os.environ.pop("AGENT_PICKS_CREATED_WORK", "null"))
if work and "unmeasured" in work:
    unmeasured(work["unmeasured"])
if sys.argv[1] == "files":
    if not work or "build" not in work:
        check_files()
elif work and "build" in work:
    unread = any(map(is_unreadable, files()))
    sys.stdout.flush()
    if subprocess.run(["bash", "--noprofile", "--norc", "-c", work["build"]]).returncode:
        sys.exit(1)
    if unread:
        print()
        unmeasured(LANGUAGE)
    print("\n" + CHECKED["app"])
`;
