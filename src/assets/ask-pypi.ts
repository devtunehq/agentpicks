/** ABOUTME: The script that tells a declared Python package PyPI doesn't have from a PyPI that doesn't answer. */
import { script } from './script';

/** The listed packages the reinstall found PyPI doesn't have, which the check reads as failures. */
export const NOT_ON_PYPI = '/work/app/.venv/not-on-pypi.json';

/**
 * `<requirements as JSON> <file for pip> <file for the check>`: asks PyPI's index about each declared package, writes
 * those it has, at a version that meets the declared range, for pip to install, and those it doesn't for the check to
 * name. Exits 20 when PyPI doesn't answer for one, which says nothing about whether it has the package, and 22 when it
 * doesn't have one that the app may take from an index of its own.
 */
export const ASK_PYPI_PY = script`import json, sys, time, urllib.error, urllib.request
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.version import InvalidVersion, Version


def versions(name):
    request = urllib.request.Request("https://pypi.org/simple/" + name + "/",
                                     headers={"Accept": "application/vnd.pypi.simple.v1+json"})
    for wait in (1, 3, None):
        try:
            with urllib.request.urlopen(request, timeout=20) as answer:
                return json.load(answer)["versions"]
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            print(name, error)
        except (OSError, ValueError, KeyError) as error:
            print(name, error)
        if wait is None:
            sys.exit(20)
        time.sleep(wait)


def meets(specifier, version):
    try:
        return specifier.contains(Version(version), prereleases=True)
    except InvalidVersion:
        return False


install, missing = [], []
for entry in json.loads(sys.argv[1]):
    requirement = Requirement(entry["requirement"])
    known = versions(entry["name"])
    if known is None:
        missing.append({"name": entry["name"]})
    elif not any(meets(requirement.specifier, version) for version in known):
        missing.append({"name": entry["name"], "version": str(requirement.specifier)})
    else:
        install.append(entry["requirement"])
    if missing and entry.get("otherIndex"):
        print(entry["name"], "isn't on PyPI, or not at that version, and", entry["otherIndex"], "names another index")
        sys.exit(22)
with open(sys.argv[2], "w") as f:
    f.write("".join(line + "\n" for line in install))
with open(sys.argv[3], "w") as f:
    json.dump(missing, f)
`;
