/**
 * ABOUTME: The script that reads the JavaScript and TypeScript an agent left in a folder that started empty, which the
 * check's own script (`created-work-scripts.ts`) runs over them in Node. It reads each file as data and runs none.
 */
import { script } from './script';

/**
 * `node --expose-internals created-work.cjs <folder>`, with the files' paths as JSON on stdin: parses each with the
 * parsers Node itself ships (acorn, and swc for TypeScript) and looks for each import by its files alone, printing
 * `{problems, unsure, code}`. Syntax only swc reads, such as JSX or a decorator, is something it can't tell.
 */
export const CREATED_WORK_CJS = script`"use strict";
const fs = require("fs"), path = require("path"), { isBuiltin, createRequire } = require("module"), { pathToFileURL } = require("url");
const acorn = require("internal/deps/acorn/acorn/dist/acorn");
const swc = require("internal/deps/amaro/dist/index");
const { defaultResolve } = require("internal/modules/esm/resolve");
const ROOT = fs.realpathSync(process.argv[2]), LIMIT = 4 * 1024 * 1024;
const problems = [], unsure = [];
let code = false;

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const isFolder = (file) => { try { return fs.statSync(file).isDirectory(); } catch { return false; } };
/** A folder and each one above it, up to the agent's. */
const upward = (folder) => {
  const folders = [folder];
  while (folder !== ROOT && folder.startsWith(ROOT + path.sep)) folders.push((folder = path.dirname(folder)));
  return folders;
};
/** A file's text, null when it is a link, too large, not UTF-8 or not a plain file. */
const read = (file) => {
  try {
    const at = fs.lstatSync(file);
    if (!at.isFile() || at.size > LIMIT || fs.realpathSync(file) !== file) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
  } catch { return null; }
};

const TYPESCRIPT = /\.[cm]?tsx?$/;
const typescript = (text, tsx, mode) => swc.transformSync(text, {
  mode, module: true, parser: { syntax: "typescript", tsx, decorators: true }, transform: { verbatimModuleSyntax: true },
}).code;
const parse = (text, sourceType) => acorn.parse(text, {
  ecmaVersion: "latest", sourceType, allowHashBang: true, allowReturnOutsideFunction: sourceType === "script",
});

/** The file's tree; or adds why there is none. */
const treeOf = (file, name, text) => {
  let source = text;
  if (TYPESCRIPT.test(name)) {
    try { source = typescript(text, name.endsWith("x"), "transform"); }
    catch (error) {
      if (error.code === "InvalidSyntax") problems.push([name, error.startLine || 1, "SyntaxError: " + error.message]);
      else unsure.push([name, error.startLine || 1, "the check can't read this file"]);
      return null;
    }
  }
  const kinds = /\.[cm]?ts$|\.tsx$|\.mjs$/.test(name) && !name.endsWith(".cts") ? ["module"] : name.endsWith(".cjs") ? ["script"] : ["module", "script"];
  let first;
  for (const kind of kinds) { try { return parse(source, kind); } catch (error) { first ??= error; } }
  let readable = TYPESCRIPT.test(name);
  if (!readable) try { typescript(text, true, "strip-only"); readable = true; } catch {}
  if (readable) unsure.push([name, 1, "the check can't read this file's syntax, such as JSX"]);
  else problems.push([name, first.loc ? first.loc.line : 1, "SyntaxError: " + first.message]);
  return null;
};

/** A JSON file with comments and trailing commas, as TypeScript reads its settings; null when it isn't one. */
const settings = (file) => {
  const text = read(file);
  if (text === null) return null;
  const value = (node) => {
    if (node.type === "Literal") return node.value;
    if (node.type === "ArrayExpression") return node.elements.map(value);
    if (node.type !== "ObjectExpression") throw new Error("not JSON");
    return Object.fromEntries(node.properties.map((one) => [one.key.value, value(one.value)]));
  };
  try { return value(acorn.parseExpressionAt("(" + text.replace(/^\uFEFF/, "") + ")", 0, { ecmaVersion: "latest" })); }
  catch { return null; }
};

const ENDINGS = ["", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json", ".node"], TYPES = [".d.ts", ".d.mts", ".d.cts"];
/** The file a path names from folder, without the query a bundler reads. */
const at = (folder, name) => path.resolve(folder, name.replace(/[?#].*$/, ""));
const ended = (file, ends) => ends.some((end) => isFile(file + end) || isFile(path.join(file, "index" + end)));
/** Whether a build could find a file of the agent's here, with an ending added or as a folder's index. */
const there = (file) => ended(file, ENDINGS) || isFile(path.join(file, "package.json"));
/** Whether this names the JavaScript a TypeScript file there becomes. */
const compiled = (file) => /\.[cm]?jsx?$/.test(file) && ["", "x"].some((end) => isFile(file.replace(/js(x?)$/, "ts$1") + end));
/** Whether a declaration file gives this types, which say nothing of its code. */
const typed = (file) => ended(file.replace(/\.[cm]?jsx?$/, ""), TYPES);
const CONDITIONS = ["node", "import", "module", "browser", "default"];
const required = (name, from) => { try { createRequire(from).resolve(name); return true; } catch { return false; } };
const imported = (name, from, conditions) => { try { defaultResolve(name, { parentURL: pathToFileURL(from).href, conditions }); return true; } catch { return false; } };
// Folders a build writes, which the copy of the agent's work leaves out.
const BUILT = /(^|\/)(dist|build|\.next|\.nuxt|\.output|\.svelte-kit|generated)(\/|$)/;

/** What is wrong with a module the file at from loads, by require or by an import: null when it is there. */
const missing = (name, from, byRequire) => {
  const doubt = (why) => ({ sure: false, text: "imports " + name + ", " + why });
  const gone = { sure: true, text: "imports " + name + ", which doesn't exist" }, maybe = doubt("which the check can't look for");
  if (name.startsWith("node:") || isBuiltin(name)) return isBuiltin(name) ? null : gone;
  if (/^(\/|[a-z][a-z0-9+.-]*:)/i.test(name)) return maybe;
  // Node loads plain JavaScript as written. A build or a loader, which takes either way of asking, loads the rest.
  const plain = /\.[cm]?js$/.test(from), either = () => required(name, from) || imported(name, from, CONDITIONS);
  if (plain ? (byRequire ? required : imported)(name, from) : either()) return null;
  const target = /^\.\.?(\/|$)/.test(name) && at(path.dirname(from), name);
  // Node stops at these, but a build may be what loads the file.
  if (plain && (either() || (target && there(target)))) return doubt("and Node needs the full file name there");
  const only = doubt("and only its types are there");
  const held = (files, otherwise) => files.some((file) => there(file) || compiled(file)) ? null : files.some(typed) ? only : otherwise;
  if (target && !TYPESCRIPT.test(from) && compiled(target)) return doubt("and only a TypeScript file of that name is there");
  if (target) return held([target], BUILT.test(path.relative(ROOT, target)) ? maybe : gone);
  if (name.startsWith("#")) return maybe;
  const folders = upward(path.dirname(from));
  const configured = folders.map((folder) => ["tsconfig.json", "jsconfig.json"].map((file) => path.join(folder, file)).find(isFile)).find(Boolean);
  const config = configured && settings(configured);
  const options = config?.compilerOptions || {};
  const base = path.resolve(configured ? path.dirname(configured) : ROOT, options.baseUrl || ".");
  for (const [pattern, targets] of Object.entries(options.paths || {})) {
    const [head, tail] = pattern.split("*");
    if (pattern === "*" || !(tail === undefined ? name === head : name.startsWith(head) && name.endsWith(tail) && name.length >= head.length + tail.length)) continue;
    const rest = tail === undefined ? "" : name.slice(head.length, name.length - tail.length);
    return held(targets.map((one) => at(base, one.replace("*", () => rest))), gone);
  }
  const named = name.split("/", name.startsWith("@") ? 2 : 1).join("/");
  const inPackages = (one, holds) => folders.some((folder) => holds(path.join(folder, "node_modules", one)));
  if (inPackages(named, isFolder)) return inPackages(name, typed) || imported(name, from, ["types"]) ? only : name === named ? maybe : gone;
  if (TYPESCRIPT.test(from) && inPackages("@types/" + named.replace(/^@(.+)\/(.+)$/, "$1__$2"), isFolder)) return only;
  const own = folders.some((folder) => settings(path.join(folder, "package.json"))?.name === named);
  // An import map, or settings the check can't read or that take others from another file, could say where it is.
  const last = own || process.argv[3] || (configured && (!config || config.extends)) ? maybe : { sure: true, text: "imports " + named + ", which isn't installed" };
  return options.baseUrl ? held([at(base, name)], last) : last;
};

const NEVER = ", though the code may never load it";
/** The same, of code that may not run. */
const maybe = (found) => found.map((one) => (one.sure ? { ...one, sure: false, text: one.text + NEVER } : one));
const wrong = (module, from, lazy, byRequire, later) => {
  const found = missing(module, from, byRequire), one = found ? [{ ...found, module, later }] : [];
  return lazy ? maybe(one) : one;
};
const inside = (node) => Object.values(node).flat().filter((one) => one && typeof one.type === "string");
/** A name written out, as a string or as a backtick one with nothing filled in. */
const written = (node) => (node?.quasis?.length === 1 ? node.quasis[0].value.cooked : node?.value);

/** Whether running this can only go on to what follows: it calls nothing but console and require, and leaves the process alone. */
const harmless = (node) => /Function/.test(node.type) || (!/^(Throw|Return|New|TaggedTemplate)/.test(node.type) && node.name !== "process" &&
  (node.type !== "CallExpression" || node.callee.name === "require" || node.callee.object?.name === "console") && inside(node).every(harmless));
const fails = ({ type, expression: call }) => type === "ThrowStatement" || (type === "ExpressionStatement" && call.type === "CallExpression" &&
  call.callee.object?.name === "process" && call.callee.property.name === "exit" && Boolean(written(call.arguments[0])));

/** How these statements can end: they stop the program with an error, leave, go on, or can't be told. */
const ends = (nodes) => {
  const all = new Set();
  for (const node of nodes) {
    const how = node.type === "BlockStatement" ? ends(node.body) : fails(node) ? ["stop"]
      : node.type === "IfStatement" && harmless(node.test) ? [...ends([node.consequent]), ...ends(node.alternate ? [node.alternate] : [])]
      : /^(Return|Break|Continue)/.test(node.type) && inside(node).every(harmless) ? ["leave"] : [harmless(node) ? "on" : "unknown"];
    for (const one of how) if (one !== "on") all.add(one);
    if (![...how].includes("on")) return all;
  }
  return all.add("on");
};

/** What a try loads, and when one isn't there, what its catch loads instead of it. */
const lookTry = (node, from, lazy) => {
  const ran = look([node.block], from, lazy), gone = ran.filter((one) => !one.later);
  const found = [...maybe(ran.filter((one) => one.later)), ...(node.finalizer ? look([node.finalizer], from, lazy) : [])];
  const caught = look([node.handler.body], from, lazy);
  if (!gone.length) return [...found, ...maybe(caught)];
  const how = [...ends([node.handler.body])];
  // What a try around this one catches is what the catch throws, or nothing when it exits.
  if (how.join() === "stop") return [...found, ...gone.map((one) => ({ ...one, later: true }))];
  // A catch that loads the same package again did something to put it there.
  const again = caught.map((one) => (gone.some(({ module }) => module === one.module) ? maybe([one])[0] : one));
  return [...found, ...(gone.some((one) => one.sure) ? again : maybe(again)), ...(how.some((one) => /stop|unknown/.test(one)) ? maybe(gone) : [])];
};

/** What is wrong with each module these nodes load by a name written out; lazy inside a function, which may never run. */
const look = (nodes, from, lazy) => nodes.flatMap((node) => {
  if (/^(Import|ExportNamed|ExportAll)Declaration$/.test(node.type) && node.source) return wrong(node.source.value, from, false);
  if (node.type === "TryStatement" && node.handler) return lookTry(node, from, lazy);
  if (/Function|^PropertyDefinition/.test(node.type)) return look(inside(node), from, true).map((one) => ({ ...one, later: true }));
  // What a test, a loop or a logical operator leads to may not run.
  const may = [node.consequent, node.alternate, /^(For|While)/.test(node.type) && node.body, /^(&&|\|\||\?\?)=?$/.test(node.operator) && node.right].flat().filter(Boolean);
  const dynamic = node.type === "ImportExpression", byRequire = node.type === "CallExpression" && node.callee.name === "require";
  const asked = written(dynamic ? node.source : byRequire && node.arguments[0]);
  const own = typeof asked === "string" ? wrong(asked, from, lazy || dynamic, byRequire, dynamic && "unless awaited") : [];
  const found = [...own, ...look(inside(node).filter((one) => !may.includes(one)), from, lazy), ...maybe(look(may, from, lazy))];
  return node.type === "AwaitExpression" ? found.map((one) => ({ ...one, later: one.later === true })) : found;
});

for (const name of JSON.parse(fs.readFileSync(0, "utf8"))) {
  const file = path.join(ROOT, name), text = read(file);
  if (text === null) { unsure.push([name, 1, "the check can't read this file"]); code = true; continue; }
  const tree = treeOf(file, name, text.replace(/^\uFEFF/, ""));
  if (!tree) { code = true; continue; }
  // A declaration file holds types alone.
  if (/\.d\.[cm]?ts$/.test(name)) continue;
  code ||= tree.body.length > 0;
  let found;
  try { found = look(tree.body, file, false); }
  catch { unsure.push([name, 1, "the check can't read this file"]); continue; }
  for (const { module, sure, text: said } of found) {
    const at = text.indexOf(module), line = at < 0 ? 1 : text.slice(0, at).split("\n").length;
    (sure ? problems : unsure).push([name, line, said]);
  }
}
process.stdout.write(JSON.stringify({ problems, unsure, code }));
`;
