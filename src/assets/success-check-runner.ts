/**
 * ABOUTME: runner.py, which `check.sh` starts for a phase of the success check. It runs the default steps under one time
 * limit and then the command under its own, and records both results, and the hashes of the files the check depends on
 * (`dependsOn`) with what in each could switch the check off (`guards`).
 */
import { script } from './script';

/**
 * `python3 runner.py <phase-dir> <app-dir> [nonce]`: hashes the files in check.json's dependsOn, then runs its steps
 * in order from the app's root, each in its own process group, stopping at the first failure or when the whole check
 * passes its limit, and killing each step's group when it ends. As the runner, a step runs through a login shell, for
 * the pinned runtimes. When check.json names a `user` (a self-run's verifier sandbox), a step runs as that user with
 * only its group, through a shell that reads no startup file, with check.json's `env` (the runtimes' PATH among it)
 * and a new home; once it ends, every process the user has is killed, and that home and the user's temporary files are
 * deleted. A step that failed with a complaint of a TypeScript rule about style (`STYLE_RULES`, such as an unused
 * import) runs once more with those rules off in the app's tsconfig files, which are put back after it, and the second
 * go is the step's result; when it passes, the result's `notes` keep what the first go said. A failed step also runs
 * once more with a random value for each unset secret the app's own text says to make up (`made_up_secrets`), which
 * every later command gets and a note names. `madeUpAsks` says a part that failed with them still asked for one, or had
 * a request refused (401 or 403) once they were set.
 * A spec with the customer's command (`custom`) runs it next, whatever the steps did, the same way into
 * custom.log under its own limit. Writes runner.json: the status, the last step's exit code and duration, the failing step's kind and the byte
 * in output.log where its own output starts, and the hashes; with a command, also its own result (`custom`: status,
 * exit code, duration and the byte in custom.log where its output starts), the size the proxy log had when it
 * started (`customRequestsAt`) and when it started on the sandbox's clock (`customStartedAt`, milliseconds since the
 * epoch), and the nonce it was given, if any.
 *
 * `python3 runner.py --refused <phase-dir>`: reads the phase's whole proxy log and adds to runner.json the host and
 * status of each 401 or 403, distinct and capped, and nothing else of the request: its path and query, which can
 * carry a token, stay in the sandbox. With a command, the requests logged from the moment it started are its own
 * (`customRefused`) and only those before are the default steps' (`refused`): the proxy appends each request and
 * closes the log before the response reaches the step that made it, so none of a finished step's lands after it.
 */
export const CHECK_RUNNER_PY = script`import base64, hashlib, json, os, re, secrets, signal, stat, subprocess, sys, tempfile, time

if sys.argv[1] == "--refused":
    C = sys.argv[2]
    path = os.path.join(C, "runner.json")
    with open(path) as f:
        result = json.load(f)
    at = result.get("customRequestsAt")
    made_up_at, custom_made_up_at = result.get("madeUpRequestsAt"), result.get("customMadeUpRequestsAt")
    refused, custom_refused = [], []
    try:
        with open(os.path.join(C, "requests.jsonl"), "rb") as log:
            offset = 0
            for raw in log:
                start, offset = offset, offset + len(raw)
                try:
                    request = json.loads(raw.decode("utf-8", errors="replace"))
                except ValueError:
                    continue
                if not isinstance(request, dict):
                    continue
                host, status = request.get("host"), request.get("status")
                if isinstance(host, str) and type(status) is int and status in (401, 403):
                    entry = {"host": host.lower()[:253], "status": status}
                    by_command = type(at) is int and start >= at
                    into = custom_refused if by_command else refused
                    since = custom_made_up_at if by_command else made_up_at
                    if type(since) is int and start >= since:
                        result["customMadeUpAsks" if by_command else "madeUpAsks"] = True
                    if entry not in into and len(into) < 50:
                        into.append(entry)
    except OSError:
        pass
    result["refused"] = refused
    if type(at) is int:
        result["customRefused"] = custom_refused
    with open(path + ".tmp", "w") as f:
        json.dump(result, f)
    os.rename(path + ".tmp", path)
    sys.exit(0)

C, WORK = sys.argv[1], sys.argv[2]
NONCE = sys.argv[3] if len(sys.argv) > 3 else ""
spec = json.load(open(os.path.join(C, "check.json")))
STEP_USER = spec.get("user")
SHELL = ["bash", "-lc"]
if STEP_USER:
    import pwd, shutil
    STEP = pwd.getpwnam(STEP_USER)
    # A step reads no startup file, and its PATH and the rest of check.json's env are set here, so nothing an install
    # or an earlier step wrote runs in it; the runner, and the proxy before it, keep root's home.
    SHELL = ["bash", "--noprofile", "--norc", "-c"]
    STEP_ENV = {**os.environ, **spec.get("env", {}), "USER": STEP_USER, "LOGNAME": STEP_USER}


def subreaper():
    """Makes this process a child subreaper (Linux), so a step's orphaned processes become its children rather than
    PID 1's, which in the local sandbox is sleep and reaps nothing. False where it can't, and the runner goes on."""
    try:
        import ctypes
        return ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0
    except (ImportError, OSError, AttributeError):
        return False


ADOPTS = subreaper()


def digest(dep):
    try:
        with open(os.path.join(WORK, dep["path"]), "rb") as f:
            data = f.read()
    except OSError:
        return None
    if "key" not in dep:
        return hashlib.sha256(data).hexdigest()
    try:
        value = json.loads(data)
        for part in dep["key"].split("."):
            value = value.get(part) if isinstance(value, dict) else None
    except ValueError:
        return "unparsed:" + hashlib.sha256(data).hexdigest()
    return None if value is None else hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


# The type rules strict turns on, and the others that find a fault.
STRICT = ("noImplicitAny", "strictNullChecks", "strictFunctionTypes", "strictBindCallApply", "strictPropertyInitialization",
          "strictBuiltinIteratorReturn", "noImplicitThis", "useUnknownInCatchVariables", "alwaysStrict")
FINDS = ("noUncheckedIndexedAccess", "exactOptionalPropertyTypes", "noImplicitReturns", "noFallthroughCasesInSwitch",
         "noUncheckedSideEffectImports")
# What an integration changes in a tsconfig without changing which files are checked or which faults are found.
OPTIONS_OWN = {"strict", "paths", "baseUrl", "types", "typeRoots", "lib", "target", "module", "moduleResolution",
               "moduleDetection", "customConditions", "resolvePackageJsonExports", "resolvePackageJsonImports",
               "allowImportingTsExtensions", "rewriteRelativeImportExtensions", "resolveJsonModule",
               "esModuleInterop", "allowSyntheticDefaultImports", "jsx",
               "jsxImportSource", "jsxFactory", "jsxFragmentFactory", "plugins", "experimentalDecorators",
               "emitDecoratorMetadata", "useDefineForClassFields", "isolatedModules", "verbatimModuleSyntax",
               "incremental", "tsBuildInfoFile", "sourceMap"}
TSCONFIG_OWN = {"compilerOptions", "include", "exclude", "$schema", "display", "ts-node", "watchOptions", "typeAcquisition"}
# What an integration changes in a manifest without touching what a script does.
MANIFEST_OWN = {"dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions",
                "name", "version", "description", "type", "main", "imports", "exports", "engines", "packageManager", "pnpm",
                "trustedDependencies", "allowScripts", "prisma"}
# A command the shell runs on its own, whose neighbours joined with && still run where they did and can still fail.
PLAIN = re.compile(r"(?:\w+=[\w@./:,+-]* +)*([\w@./:-]+)(?: +[\w@./:=,+-]+)*")
# A script that starts the app with node or tsx, and the flags that load something first. They leave the same program
# running, as an import at its top would, which is no config edit either. In a build or a test they could change what the
# check sees, so there they count.
STARTS = re.compile(r"(?:start|dev|serve)(?::(?!.*test).*)?", re.S)
STARTED = re.compile(r"((?:\w+=[\w@./:,+-]* +)*(?:node|tsx)) +(.+)", re.S)
LOADS_FIRST = re.compile(r"(?:(?:--import|--require|-r|--loader|--experimental-loader|--env-file|--env-file-if-exists)"
                         r"(?:=| +)(?!-)[\w@./-]+|--enable-source-maps) +")
SHELL_OWN = {"cd", "pushd", "exit", "exec", "return", "set", "trap", "export", "unset", "alias", "eval", "source", ".",
             "command", "enable", "hash", "read", "umask", "ulimit"}
# Settings of a framework's config that decide what a build covers, or let it pass over a fault or end early.
WATCHED = {"ignoreBuildErrors", "ignoreDuringBuilds", "tsconfigPath", "pageExtensions", "onwarn", "onLog", "external",
           "handleHttpError", "handleMissingId", "handleUnseenRoutes", "handleEntryGeneratorMismatch", "failOnError",
           "exit", "exitCode", "kill", "abort"}
# Next has a root of its own, for its bundler's file lookups, which leaves the pages as they are.
WATCHED_BUILD = {"root", "input", "entry", "rollupOptions", "rolldownOptions", "lib", "files", "srcDir", "srcDirectory",
                 "routesDirectory"}
# A string, a comment, a word or a sign. An unclosed string or comment matches to its end, so none is scanned twice.
JS_TOKEN = re.compile(r"""("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\x60(?:\\.|[^\x60\\])*\x60?)|(//[^\n]*|/\*.*?(?:\*/|\Z))"""
                      r"""|[\w$]+|\S""", re.S)
# A pattern, which can hold what opens a string or a comment, and what stands before one rather than a division. It is
# looked for in 1,000 characters at most, since each unclosed one is scanned again from the next sign.
JS_PATTERN = re.compile(r"/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+/")
BEFORE_PATTERN = set("(,=:[!&|?{};>") | {"return"}
# A line of a Rails app's config that changes what a boot loads, passes over a fault, or may not run what follows it.
RAILS_SWITCH = re.compile(r"\b(?:eager_load|autoload)|\bignore|\b(?:exit|abort|at_exit|rescue|exec)\b"
                          r"|^(?:if|unless|case|while|until|return|next|=begin|__END__)\b")


def js_settings(text, watched):
    """A JavaScript config's words and strings, its comments apart, and each watched setting with its value. None when
    a value is longer than anybody writes."""
    words, end = [], 0
    while part := JS_TOKEN.search(text, end):
        if part.group() == "/" and (not words or words[-1] in BEFORE_PATTERN):
            part = JS_PATTERN.match(text, part.start(), part.start() + 1000) or part
        end = part.end()
        if part.re is JS_PATTERN or not part.group(2):
            words.append(part.group(1)[1:].rstrip("\"'\x60") if part.re is JS_TOKEN and part.group(1) else part.group())
    said = []
    for at, word in enumerate(words):
        if word not in watched:
            continue
        depth, value = 0, []
        for part in words[at + 1:at + 502]:
            depth += (part in ("(", "[", "{")) - (part in (")", "]", "}"))
            if depth < 0 or depth == 0 and part in (",", ";"):
                break
            value.append(part)
        if len(value) > 500:
            return None
        if value == [":", "false"] and word.startswith("ignore"):
            continue
        # More kinds of page than the framework's own leave none of the app's out.
        if word == "pageExtensions" and {"tsx", "ts", "jsx", "js"} <= set(value):
            continue
        said.append(word + " " + " ".join(value))
    # Each time a word is there, since an import can outlive the use of what it names.
    times, counted = {}, []
    for word in words:
        if re.search(r"\w", word):
            times[word] = times.get(word, 0) + 1
            counted.append("%s %d" % (word, times[word]))
    return counted, said


def started(name, part):
    """A script's command without what it loads before the app when it starts one, and what it loads."""
    said = STARTS.fullmatch(name) and STARTED.fullmatch(part)
    if not said:
        return part, []
    rest, first = said.group(2), []
    while loads := LOADS_FIRST.match(rest):
        first.append(loads.group().strip())
        rest = rest[loads.end():]
    return said.group(1) + " " + rest, first


def guard(dep):
    """What a config file the check depends on holds that could change what the check covers (off) and what the check
    relies on in it (keeps), each hashed, so an edit that adds none of the first and drops none of the second is an
    ordinary one. A setting not known to be harmless is in both, so any change of it counts. None for a file of no kind
    known here, or one it can't read: any edit of that one counts."""
    path, off, keeps = os.path.join(WORK, dep["path"]), [], []
    name = os.path.basename(path)
    try:
        at = os.lstat(path)
        if not stat.S_ISREG(at.st_mode) or at.st_size > 1 << 18:
            return None
        with open(path, "rb") as f:
            data = f.read()
        if name == "package.json":
            manifest = json.loads(data)
            scripts = manifest.get("scripts") or {}
            names = [dep["key"].split(".", 1)[1]] if "key" in dep else list(scripts)
            if "key" not in dep:
                both = [key + json.dumps(value, sort_keys=True) for key, value in manifest.items()
                        if key != "scripts" and key not in MANIFEST_OWN]
                off += both
                keeps += both
            for n in names:
                for part in scripts[n].split("&&") if n in scripts else []:
                    part, first = started(n, part.strip())
                    keeps += [n + " " + kept for kept in [part, *first]]
                    plain = PLAIN.fullmatch(part)
                    if not plain or plain.group(1) in SHELL_OWN:
                        off.append(n + " " + part)
        elif re.fullmatch(r"tsconfig.*\.json", name):
            config = tsconfig(data)
            options = config.get("compilerOptions") or {}
            # A rule the file doesn't set is what the config it extends or the compiler makes it, so only an edit that
            # turns it off, or stops turning it on, says anything.
            for rule in STRICT + FINDS:
                value = options.get(rule, options.get("strict") if rule in STRICT else None)
                (off if value is False else keeps if value is True else []).append(rule)
            both = [key + json.dumps(value, sort_keys=True)
                    for own, held in ((OPTIONS_OWN.union(STRICT, FINDS), options), (TSCONFIG_OWN, config))
                    for key, value in held.items() if key not in own]
            off += both
            keeps += both
            off += ["exclude " + str(entry) for entry in config.get("exclude") or [] if entry != "node_modules"]
            off += ["include"] if "include" in config else []
            keeps += ["include " + str(entry) for entry in config.get("include") or []]
        elif re.fullmatch(r"(?:next|vite)\.config\.\w+", name):
            held = js_settings(data.decode(), WATCHED if name.startswith("next") else WATCHED | WATCHED_BUILD)
            if held is None:
                return None
            off += held[1]
            keeps += held[0] + held[1]
        elif re.fullmatch(r"config/(?:application|environment|environments/test)\.rb", dep["path"]):
            lines = [line.strip() for line in data.decode().splitlines()]
            keeps += [line for line in lines if line and not line.startswith("#")]
            off += [line for line in lines if RAILS_SWITCH.search(line) and not line.startswith("#")]
        else:
            return None
    except FileNotFoundError:
        off = ["gone"]
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        return None
    if len(set(off)) + len(set(keeps)) > 1000:
        return None
    short = lambda said: sorted({hashlib.sha256(one.encode("utf-8", "replace")).hexdigest()[:16] for one in said})
    return {"off": short(off), "keeps": short(keeps)}


def reap(p):
    """Reaps p through p.poll(), so Popen records its exit code. Once p has exited, every other child is one the
    runner adopted as a subreaper, so it reaps those that have exited too. While p runs, its group is alive anyway."""
    if p.poll() is None or not ADOPTS:
        return
    while True:
        try:
            if os.waitpid(-1, os.WNOHANG)[0] == 0:
                return
        except ChildProcessError:
            return


def stop(p):
    """Stops p's process group: SIGTERM, up to 2 seconds for it to exit, then SIGKILL. Reaps p, and the processes the
    runner adopted, while it waits, so exited members don't keep the group alive as zombies."""
    for sig, wait in ((signal.SIGTERM, 2.0), (signal.SIGKILL, 0)):
        try:
            os.killpg(p.pid, sig)
        except ProcessLookupError:
            return
        end = time.monotonic() + wait
        while time.monotonic() < end:
            reap(p)
            try:
                os.killpg(p.pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.1)


def clear(home):
    """Kills every process the step user has left, wherever it went, and deletes its home and its files in the shared
    temporary directories, so nothing of one step's reaches the next."""
    pid = os.fork()
    if pid == 0:
        try:
            os.setgroups([])
            os.setgid(STEP.pw_gid)
            os.setuid(STEP.pw_uid)
            # Every process of the user's but this one (Linux).
            os.kill(-1, signal.SIGKILL)
        finally:
            os._exit(0)
    os.waitpid(pid, 0)
    # The killed processes the runner adopted, reaped once they have exited, for at most 2 seconds.
    end = time.monotonic() + 2.0
    while True:
        try:
            if os.waitpid(-1, os.WNOHANG)[0] == 0:
                if time.monotonic() > end:
                    break
                time.sleep(0.05)
        except ChildProcessError:
            break
    shutil.rmtree(home, ignore_errors=True)
    subprocess.run(["find", "/tmp", "/var/tmp", "/dev/shm", "-xdev", "-user", STEP_USER, "-delete"],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# TypeScript rules about how code is written, never about whether it runs, each with the value that turns it off.
STYLE_RULES = {"noUnusedLocals": False, "noUnusedParameters": False, "noImplicitOverride": False,
               "noPropertyAccessFromIndexSignature": False, "allowUnusedLabels": True, "allowUnreachableCode": True}
# Their complaints as tsc, next build and svelte-check print them.
STYLE_COMPLAINT = re.compile(
    r"is declared but (?:its value is )?never (?:read|used)\."
    r"|All (?:imports in import declaration|destructured elements|variables|type parameters) are unused\."
    r"|comes from an index signature, so it must be accessed with"
    r"|must have (?:an 'override' modifier|a JSDoc comment with an '@override' tag)"
    r"|Unreachable code detected\.|Unused label\.")
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def style_complaints(path, start):
    """The first five style complaints a step printed, whole, each with the place its compiler names."""
    with open(path, "rb") as f:
        f.seek(start)
        lines = [line.strip() for line in ANSI.sub("", f.read(1 << 20).decode("utf-8", "replace")).splitlines()]
    found = []
    for i, line in enumerate(lines):
        if len(line) < 1000 and STYLE_COMPLAINT.search(line):
            above = lines[i - 1][-1000:] if i else ""
            # next build and svelte-check name the place on the line above.
            said = above + " " + line if re.search(r":\d+:\d+$", above) else line
            if said not in found:
                found.append(said)
            if len(found) == 5:
                break
    return found


def tsconfig(data):
    """What a tsconfig's bytes say."""
    # tsconfig allows comments and trailing commas. An unclosed string or comment matches to its line's or the file's
    # end, so no text is scanned twice.
    keep = lambda part: part.group(1) or " "
    text = re.sub(r'("(?:\\[^\n]|[^"\\\n])*"?)|//[^\n]*|(?s:/\*.*?(?:\*/|\Z))', keep, data.decode("utf-8-sig"))
    return json.loads(re.sub(r'("(?:\\[^\n]|[^"\\\n])*"?)|,(?=\s*[}\]])', keep, text) or "{}")


def without_style_rules(data):
    """A tsconfig's bytes with the style rules off in its own compilerOptions, which outrank what it extends."""
    config = tsconfig(data)
    config["compilerOptions"] = {**config.get("compilerOptions", {}), **STYLE_RULES}
    return json.dumps(config).encode()


def replace(path, data):
    """Puts a new file at path under the old one's owner and mode, so nothing is written through a link, the
    file's own or one a step put in place of a folder above it."""
    folder = os.path.dirname(path)
    if os.path.realpath(folder) != folder:
        raise OSError("a folder above the file is a link")
    was = os.lstat(path)
    fd, new = tempfile.mkstemp(dir=folder)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        os.fchown(fd, was.st_uid, was.st_gid)
        os.fchmod(fd, stat.S_IMODE(was.st_mode))
    os.replace(new, path)


def style_rules_off():
    """Turns the style rules off in the app's own tsconfig files and returns each changed file's bytes, by path."""
    was = {}
    for folder, names, files in os.walk(os.path.realpath(WORK)):
        names[:] = [name for name in names if name not in ("node_modules", ".git")]
        for name in files:
            path = os.path.join(folder, name)
            if not re.fullmatch(r"[jt]sconfig.*\.json", name):
                continue
            try:
                at = os.lstat(path)
                if not stat.S_ISREG(at.st_mode) or at.st_size > 1 << 16:
                    continue
                with open(path, "rb") as f:
                    data = f.read()
                replace(path, without_style_rules(data))
                was[path] = data
            except (OSError, ValueError, TypeError, AttributeError, RecursionError):
                # Not a config a compiler reads either: it stays as it is.
                continue
    return was


# Words that tell a person to make a value up, unless told not to, and words that say someone else issues it.
MAKE_UP = re.compile(r"openssl rand|random_?bytes|token_(?:hex|urlsafe)"
                     r"|\brandom[ _-](?:[\w-]{1,20} ){0,3}[\w-]{0,40}(?:secret|string|value|key|password|characters)\b", re.I)
NOT_TO = re.compile(r"(?:\b(?:not|never|without)|n't)\s(?:[\w']+\s){0,4}\W?$", re.I)
ISSUED = re.compile(r"https?://(?!localhost|127\.|0\.0\.0\.0)"
                    r"|\b(?:dashboard|account|sign up|console(?!\.(?:log|error|warn|info|debug)\b)|provided by|issued|api key)\b"
                    r"|(?-i:\bfrom (?:your |the )?[A-Z])", re.I)
VARIABLE = re.compile(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b")
# A variable's name, unless the code declares a constant of its own by it.
SECRET_NAME = re.compile(r"(?<!\bvar )(?<!\blet )(?<!\bconst )\b(?=[A-Z0-9_]*(?:SECRET|KEY|SALT|PASSWORD|PASSPHRASE|TOKEN))"
                         r"[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b")
# A name that says its value is public, or a service's.
ISSUED_NAME = re.compile("PUBLI|CLIENT|API")
SAYS_IN = re.compile(r"\.env.*|.*\.(?:mdx?|[cm]?[jt]sx?|svelte|vue|astro|py|rb|ya?ml|toml)")
COMMENT = re.compile(r"\s*(?:#|//|\*|/\*)")


CODE = re.compile(r".*\.(?:[cm]?[jt]sx?|svelte|vue|astro|py|rb)")
QUOTED = re.compile(r"""(["'\x60])((?:\\.|(?!\1).)*)\1|(?:^|\s)(?://|#).*""")


def said_to_make_up(lines, i, file):
    """The one secret line i says to make up, None when it says so of none or it isn't clear which."""
    line = lines[i]
    said = MAKE_UP.search(line)
    if not said or NOT_TO.search(line[:said.start()]):
        return None
    if CODE.fullmatch(file) and not COMMENT.match(line):
        # Code that makes a value of its own says nothing: a comment does, or one string that names the variable too.
        part = next((part for part in QUOTED.finditer(line) if part.start() <= said.start() < part.end()), None)
        if not part:
            return None
        line = part.group(2) or line
    names = set(VARIABLE.findall(line))
    if not names and file.startswith(".env") and COMMENT.match(line):
        # A comment in a dotenv file speaks of the variable set below it.
        line = next((line for line in lines[i + 1:i + 4] if not COMMENT.match(line)), "").split("=")[0]
        names = set(VARIABLE.findall(line))
    return names.pop() if len(names) == 1 and SECRET_NAME.search(line) else None


# The folders whose text isn't the app's own.
INSTALLED_OR_BUILT = {"node_modules", ".git", ".venv", "venv", "site-packages", "__pycache__", ".next", ".nuxt", ".output",
                      ".svelte-kit", "dist", "build"}


def made_up_secrets():
    """The unset variables the app's own text says to make a value up for, by name: a random value and where it says
    so. That text is the agent's, so it decides only which values are tried. A name the text also says is issued, by
    a service or an account, is none, and neither is one the app sets itself."""
    found, others, read = {}, set(), 0
    root = os.path.realpath(WORK)
    for folder, names, files in os.walk(root):
        names[:] = sorted(name for name in names if name not in INSTALLED_OR_BUILT)
        for file in sorted(files):
            path = os.path.join(folder, file)
            if not SAYS_IN.fullmatch(file):
                continue
            try:
                at = os.lstat(path)
                if not stat.S_ISREG(at.st_mode) or at.st_size > 1 << 16 or read > 1 << 24:
                    continue
                read += at.st_size
                with open(path, "rb") as f:
                    lines = [line[:1000] for line in f.read().decode("utf-8", "replace").splitlines()]
            except OSError:
                continue
            sets = file.startswith(".env") and not re.search("example|sample|template|dist", file)
            for i, line in enumerate(lines):
                own = sets and re.match(r"\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(?!\s|#|$|''|\"\")", line)
                if own:
                    others.add(own.group(1))
                here = SECRET_NAME.findall(line)
                above = lines[i - 1] if i and COMMENT.match(lines[i - 1]) else ""
                if here and (ISSUED.search(line) or ISSUED.search(above)):
                    others.update(here)
                name = said_to_make_up(lines, i, file)
                if not name or ISSUED_NAME.search(name) or name in (STEP_ENV if STEP_USER else os.environ):
                    continue
                if ISSUED.search(line):
                    others.add(name)
                how = line[MAKE_UP.search(line).start():]
                size = re.search(r"(?:-(?:hex|base64) |bytes\()(\d{1,2})\b", how, re.I)
                if name in found and not size:
                    continue
                count = max(16, int(size.group(1))) if size else 32
                value = base64.b64encode(secrets.token_bytes(count)).decode() if "base64" in how else secrets.token_hex(count)
                found[name] = (value, f"{name} ({os.path.relpath(path, root)}, line {i + 1})")
    return {name: said for name, said in found.items() if name not in others}


def printed(path, start):
    """The lines a command printed, but for the numbered ones: the source a compiler quotes beside its error."""
    with open(path, "rb") as f:
        f.seek(start)
        text = ANSI.sub("", f.read(1 << 20).decode("utf-8", "replace"))
    return [line for line in text.splitlines() if len(line) < 5000 and not re.match(r"\s*>?\s*\d+\s*[|│]", line)]


def naming(lines, names):
    """The lines that name one of names whole."""
    name = re.compile(r"(?<![A-Za-z0-9_])(?:" + "|".join(names) + r")(?![A-Za-z0-9_])")
    return [line for line in lines if name.search(line)]


# What a program says of a value it was given and won't take, or was not given.
STILL_ASKS = re.compile(r"\b(?:invalid|must|should|required?|requires|missing|not set|undefined|expected|too|weak)\b", re.I)
# An error in the code itself, which no value mends. A reply that isn't JSON is none: a refusal's body often isn't.
CODE_ERROR = re.compile(r"\berror TS\d+|\bType error:|\b(?:in|on|to) type '|\bSyntaxError\b(?!.*\bJSON\b)"
                        r"|\b(?:Cannot find (?:module|package)|Module not found|ModuleNotFoundError)\b")


def asks_still(path, start, requests_at):
    """What a failed go with made-up secrets says of them: whether it still asks for one, and where its requests start
    in the proxy's log, for the refused ones to be read from. Neither when the code itself has an error."""
    lines = printed(path, start)
    if any(CODE_ERROR.search(line) for line in lines):
        return False, None
    return any(STILL_ASKS.search(line) for line in naming(lines, given)), requests_at


def requests_so_far():
    try:
        return os.path.getsize(os.path.join(C, "requests.jsonl"))
    except OSError:
        return 0


def run(command, log, deadline, extra={}):
    """Runs one command into log until deadline: its exit code (None past the deadline), whether it timed out, its
    duration and the byte in log where its own output starts, past its $ command line. As check.json's user, the
    command gets a new home of its own, and once it ends, clear() takes away what it left. extra joins its variables."""
    log.write(("$ " + command + "\n").encode())
    log.flush()
    output_start = os.fstat(log.fileno()).st_size
    started = time.monotonic()
    home, as_user = None, {"env": {**os.environ, **extra}}
    if STEP_USER:
        home = tempfile.mkdtemp(prefix=STEP_USER + "-", dir="/home")
        os.chown(home, STEP.pw_uid, STEP.pw_gid)
        as_user = {"user": STEP.pw_uid, "group": STEP.pw_gid, "extra_groups": [], "env": {**STEP_ENV, **extra, "HOME": home}}
    p = subprocess.Popen(SHELL + [command], cwd=WORK, stdin=subprocess.DEVNULL,
                         stdout=log, stderr=subprocess.STDOUT, start_new_session=True, **as_user)
    try:
        code = p.wait(timeout=max(deadline - started, 0.001))
        timed_out = False
    except subprocess.TimeoutExpired:
        code, timed_out = None, True
    stop(p)
    p.wait()
    if home:
        clear(home)
    return code, timed_out, round((time.monotonic() - started) * 1000), output_start


hashes, guards = {}, {}
for d in spec["dependsOn"]:
    key = d["path"] + ("#" + d["key"] if "key" in d else "")
    hashes[key], held = digest(d), guard(d)
    if held:
        guards[key] = held
deadline = time.monotonic() + spec["limitSec"]
result = {"status": "passed", "exitCode": None, "durationMs": None, "failedStep": None, "steps": []}
style_notes = []
# The made-up secrets a failed command needed or may need, which every later one gets; None until one has failed.
given = None


def values():
    return {name: value for name, (value, _) in (given or {}).items()}


with open(os.path.join(C, "output.log"), "wb") as log:
    for step in spec["steps"]:
        complaints, configs = [], {}
        while True:
            requests_at = requests_so_far()
            code, timed_out, ms, output_start = run(step["command"], log, deadline, values())
            result["steps"].append({"kind": step["kind"], "exitCode": code, "durationMs": ms})
            if not code:
                break
            # A style rule or a secret nobody issues never fails a run: the step runs again, once without each.
            again = []
            if not complaints:
                complaints = style_complaints(log.name, output_start)
                if complaints:
                    configs = style_rules_off()
                    again.append("with " + ", ".join(STYLE_RULES) + " off")
            if given is None:
                given = made_up_secrets()
                if given:
                    again.append("with a random " + ", ".join(given))
            if not again:
                break
            log.write(("\n# Running it again " + " and ".join(again) + ".\n").encode())
        for path, data in configs.items():
            try:
                replace(path, data)
            except OSError:
                # The step's own code deleted or moved it: there is no config of the agent's to put back.
                pass
        if code == 0:
            style_notes += complaints
        result["exitCode"], result["durationMs"] = code, ms
        if timed_out or code != 0:
            result["status"] = "timed_out" if timed_out else "failed"
            result["failedStep"] = step["kind"]
            result["failedOutputStart"] = output_start
            if given:
                result["madeUpAsks"], result["madeUpRequestsAt"] = asks_still(log.name, output_start, requests_at)
            break
result["totalMs"] = sum(s["durationMs"] for s in result["steps"])
result["hashes"], result["guards"] = hashes, guards
custom = spec.get("custom")
if custom:
    result["customRequestsAt"] = requests_at = requests_so_far()
    result["customStartedAt"] = round(time.time() * 1000)
    with open(os.path.join(C, "custom.log"), "wb") as log:
        until = time.monotonic() + custom["limitSec"]
        code, timed_out, ms, output_start = run(custom["command"], log, until, values())
        if code and not given and not custom.get("keyed"):
            # The customer's command can call their product, so it runs again only when what it printed names the secret,
            # and never with their test keys.
            asked = made_up_secrets() if given is None else {}
            if asked and naming(printed(log.name, output_start), asked):
                given = asked
                requests_at = requests_so_far()
                log.write(("\n# Running it again with a random " + ", ".join(given) + ".\n").encode())
                code, timed_out, ms, output_start = run(custom["command"], log, until, values())
        if code != 0 and given:
            result["customMadeUpAsks"], result["customMadeUpRequestsAt"] = asks_still(log.name, output_start, requests_at)
    result["custom"] = {"status": "timed_out" if timed_out else "passed" if code == 0 else "failed",
                        "exitCode": code, "durationMs": ms, "outputStart": output_start}
notes = {"style_rules": style_notes, "made_up_secret": [said for _, said in (given or {}).values()]}
notes = [{"kind": kind, "detail": detail[:5]} for kind, detail in notes.items() if detail]
if notes:
    result["notes"] = notes
if NONCE:
    result["nonce"] = NONCE
with open(os.path.join(C, "runner.json.tmp"), "w") as f:
    json.dump(result, f)
os.rename(os.path.join(C, "runner.json.tmp"), os.path.join(C, "runner.json"))
`;
