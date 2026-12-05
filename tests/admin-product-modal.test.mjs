import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { URL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compile = (path) => ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const componentCode = compile("../src/admin/commerce/AddProductModal.tsx");
const domainModule = { exports: {} };
vm.runInNewContext(compile("../src/domain/productColors.ts"), { module: domainModule, exports: domainModule.exports });

function nodes(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  const children = typeof node.type === "function" ? node.type(node.props) : node.props?.children;
  return [node, ...nodes(children)];
}
function text(node) {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "object") return text(node.props?.children);
  return String(node);
}
const button = (tree, label) => tree.find((node) => node.type === "button" && text(node).includes(label));
const colorEditors = (tree) => tree.filter((node) => node.type?.name === "ColorEditor");
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const upload = { name: "pink.png", type: "image/png", size: 100 };

function fixture({ editing = true, colors = 1, savedPhotos = [], remove = async () => ({ ok: true, json: async () => ({ removed: true }) }) } = {}) {
  const states = [], refs = [], effects = [], requests = [], removals = [], revoked = [], errors = [], commands = [];
  let stateIndex = 0, refIndex = 0, effectIndex = 0, closed = 0, created = 0;
  const command = { busy: false, run: (intent, payload) => commands.push({ intent, payload }) };
  const product = {
    id: "product", name: "Baby dress", nameAr: "", slug: "baby-dress", description: "", descriptionAr: "",
    shopId: "shop", categoryId: "category", brand: "Boys & Girlz", gender: "Girls",
    cost: 500, onlinePrice: 2000, price: 2000, discountType: null, discountValue: 0,
    colorMode: colors === 1 ? "single" : "multiple", imageUrl: "", imageIndex: 0,
    colorDetails: Array.from({ length: colors }, (_, i) => ({
      name: i ? "Blue" : "Pink", nameAr: "", hex: i ? "#0000ff" : "#ff00ff", available: true, images: savedPhotos,
    })),
    variants: Array.from({ length: colors }, (_, i) => ({ size: "New Born", color: i ? "Blue" : "Pink" })),
  };
  const props = {
    data: { shops: [{ id: "shop", name: "Shop" }], categories: [{ id: "category", shopId: "shop", name: "Dresses" }] },
    product: editing ? product : undefined, onClose: () => closed++, onCreated: () => created++,
  };
  class Form {
    fields = new Map();
    set(name, value) { this.fields.set(name, value); }
    get(name) { return this.fields.get(name); }
  }
  class Request {
    upload = {};
    open() {}
    send(body) { this.body = body; requests.push(this); }
    complete(file = "uploaded.webp") {
      this.status = 200;
      this.responseText = JSON.stringify({ url: `/media/${file}`, file });
      this.onload();
    }
  }
  const module = { exports: {} };
  vm.runInNewContext(componentCode, {
    module, exports: module.exports, Error, console: { error: (...values) => errors.push(values) },
    window: { confirm: () => true }, FormData: Form, XMLHttpRequest: Request,
    URL: { createObjectURL: () => `blob:preview-${requests.length}`, revokeObjectURL: (value) => revoked.push(value) },
    fetch: async (_url, { body }) => { removals.push(body.get("file")); return remove(body.get("file")); },
    require: (name) => name === "react" ? {
      ...require("react"), useContext: () => "csrf-token",
      useState(initial) {
        const slot = stateIndex++;
        if (!(slot in states)) states[slot] = typeof initial === "function" ? initial() : initial;
        return [states[slot], (value) => { states[slot] = typeof value === "function" ? value(states[slot]) : value; }];
      },
      useRef(initial) { const slot = refIndex++; return refs[slot] ??= { current: initial }; },
      useEffect(callback, deps) {
        const slot = effectIndex++;
        const previous = effects[slot];
        if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) effects[slot] = { callback, deps, pending: true, cleanup: previous?.cleanup };
      },
    } : name === "./ui" ? { Modal: ({ children }) => children, TokenContext: {}, useCommand: () => command }
      : name === "../prepare-image" ? { prepareImage: async (file) => file }
      : name === "../../domain/productColors" ? domainModule.exports : require(name),
  });
  const render = () => {
    stateIndex = refIndex = effectIndex = 0;
    const tree = nodes(module.exports.AddProductModal(props));
    for (const effect of effects) if (effect.pending) {
      effect.cleanup?.();
      effect.cleanup = effect.callback();
      effect.pending = false;
    }
    return tree;
  };
  const openColors = () => {
    let tree = render();
    button(tree, "Next").props.onClick();
    tree = render();
    assert.equal(colorEditors(tree).length, colors);
    return tree;
  };
  return {
    render, openColors, requests, removals, revoked, errors, command, commands,
    closed: () => closed, created: () => created,
    unmount: () => effects.forEach((effect) => effect.cleanup?.()),
  };
}

for (const failure of ["http", "network", "invalid-json"]) {
  test(`product photo removal preserves its preview on ${failure} failure and retries`, async () => {
    let fail = true;
    const f = fixture({ remove: async () => {
      if (!fail) return { ok: true, json: async () => ({ removed: true }) };
      if (failure === "network") throw new Error("Offline");
      return { ok: failure !== "http", json: async () => failure === "invalid-json" ? {} : { error: "Storage unavailable" } };
    } });
    let tree = f.openColors();
    colorEditors(tree)[0].props.onPhotos([upload]);
    await flush();
  f.requests[0].complete();
    await flush();
    tree = f.render();
    const remove = tree.find((node) => node.props?.["aria-label"] === "Remove photo 1");
    await remove.props.onClick();
    tree = f.render();
    assert.equal(colorEditors(tree)[0].props.color.photos.length, 1);
    assert.equal(f.revoked.length, 0);
    assert.ok(tree.some((node) => node.props?.role === "alert" && text(node).includes("removal failed")));
    const retry = tree.find((node) => node.props?.["aria-label"] === "Retry removing photo 1");
    assert.ok(retry);
    fail = false;
    await retry.props.onClick();
    tree = f.render();
    assert.equal(colorEditors(tree)[0].props.color.photos.length, 0);
    assert.deepEqual(f.removals, ["uploaded.webp", "uploaded.webp"]);
    assert.equal(f.revoked.length, 1);
  });
}

test("removing a pending photo waits for its filename before deleting it", async () => {
  const f = fixture();
  let tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  tree = f.render();
  const removing = tree.find((node) => node.props?.["aria-label"] === "Remove photo 1").props.onClick();
  await flush();
  assert.equal(f.removals.length, 0);
  assert.equal(colorEditors(f.render())[0].props.color.photos.length, 1);
  await flush();
  f.requests[0].complete("pending.webp");
  await removing;
  assert.deepEqual(f.removals, ["pending.webp"]);
  assert.equal(colorEditors(f.render())[0].props.color.photos.length, 0);
});

test("cancel waits for a pending upload and successful storage cleanup", async () => {
  let finishRemoval;
  const f = fixture({ remove: () => new Promise((resolve) => { finishRemoval = resolve; }) });
  let tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  tree = f.render();
  const closing = button(tree, "Cancel").props.onClick();
  await flush();
  assert.equal(f.closed(), 0);
  assert.equal(f.removals.length, 0);
  assert.equal(f.render().find((node) => node.type === "fieldset").props.disabled, true);
  await flush();
  f.requests[0].complete("closing.webp");
  await flush();
  assert.deepEqual(f.removals, ["closing.webp"]);
  assert.equal(f.closed(), 0);
  finishRemoval({ ok: true, json: async () => ({ removed: true }) });
  await closing;
  assert.equal(f.closed(), 1);
});

test("failed cancel cleanup retains the modal and accepts safe server retention on retry", async () => {
  let fail = true;
  const f = fixture({ remove: async () => ({ ok: !fail, json: async () => fail ? { error: "Storage busy" } : { removed: false } }) });
  let tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  await flush();
  f.requests[0].complete("retained.webp");
  await flush();
  await button(f.render(), "Cancel").props.onClick();
  tree = f.render();
  assert.equal(f.closed(), 0);
  assert.equal(colorEditors(tree)[0].props.color.photos.length, 1);
  assert.ok(tree.some((node) => node.props?.role === "alert" && text(node).includes("Press Cancel to retry")));
  fail = false;
  await button(tree, "Cancel").props.onClick();
  assert.equal(f.closed(), 1);
  assert.deepEqual(f.removals, ["retained.webp", "retained.webp"]);
});

test("cancel and unmount leave existing product photo references untouched", async () => {
  const f = fixture({ savedPhotos: [{ url: "/media/existing.webp", file: "existing.webp" }] });
  const tree = f.openColors();
  assert.equal(colorEditors(tree)[0].props.color.photos[0].file, "existing.webp");
  await button(tree, "Cancel").props.onClick();
  assert.equal(f.closed(), 1);
  f.unmount();
  await flush();
  assert.equal(f.removals.length, 0);
});

test("a late upload after forced unmount cleans the returned storage filename", async () => {
  const f = fixture();
  const tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  f.render();
  f.unmount();
  await flush();
  f.requests[0].complete("late.webp");
  await flush();
  assert.deepEqual(f.removals, ["late.webp"]);
  assert.equal(f.errors.length, 0);
  assert.equal(f.revoked.length, 1);
});

test("forced unmount cleanup reports storage failures", async () => {
  const f = fixture({ remove: async () => { throw new Error("Offline"); } });
  const tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  f.render();
  f.unmount();
  await flush();
  f.requests[0].complete("failed-late.webp");
  await flush();
  assert.deepEqual(f.removals, ["failed-late.webp"]);
  assert.equal(f.errors.length, 1);
  assert.match(f.errors[0][0], /Late product upload cleanup failed/);
});

test("switching to one color retains multiple mode until extra photos are removed", async () => {
  let fail = true;
  const f = fixture({ colors: 2, remove: async () => ({ ok: !fail, json: async () => fail ? { error: "Storage unavailable" } : { removed: true } }) });
  let tree = f.openColors();
  colorEditors(tree)[1].props.onPhotos([upload]);
  await flush();
  f.requests[0].complete("blue.webp");
  await flush();
  button(f.render(), "Back").props.onClick();
  button(f.render(), "Back").props.onClick();
  await button(f.render(), "One color").props.onClick();
  tree = f.render();
  assert.equal(button(tree, "Multiple colors").props["aria-pressed"], true);
  assert.equal(button(tree, "One color").props["aria-pressed"], false);
  fail = false;
  await button(tree, "One color").props.onClick();
  tree = f.render();
  assert.equal(button(tree, "One color").props["aria-pressed"], true);
  button(tree, "Next").props.onClick();
  button(f.render(), "Next").props.onClick();
  assert.equal(colorEditors(f.render()).length, 1);
  assert.deepEqual(f.removals, ["blue.webp", "blue.webp"]);
});

test("successful product save retains the uploaded photos on unmount", async () => {
  const f = fixture();
  let tree = f.openColors();
  colorEditors(tree)[0].props.onPhotos([upload]);
  await flush();
  f.requests[0].complete("saved.webp");
  await flush();
  button(f.render(), "Next").props.onClick();
  tree = f.render();
  button(tree, "Save changes").props.onClick();
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].payload.colorDetails[0].images[0].file, "saved.webp");
  f.command.data = { success: true, result: { id: "product" } };
  f.render();
  assert.equal(f.created(), 1);
  f.unmount();
  await flush();
  assert.equal(f.removals.length, 0);
});

test("color mode and availability use native buttons with pressed state", async () => {
  const f = fixture({ editing: false });
  let tree = f.render();
  assert.ok(tree.some((node) => node.props?.role === "group" && node.props["aria-label"] === "Color type"));
  const oneColor = button(tree, "One color");
  assert.equal(oneColor.props.role, undefined);
  assert.equal(oneColor.props["aria-pressed"], false);
  await oneColor.props.onClick();
  tree = f.render();
  assert.equal(button(tree, "One color").props["aria-pressed"], true);
  assert.equal(button(tree, "Multiple colors").props["aria-pressed"], false);
  const editor = fixture();
  tree = editor.openColors();
  assert.equal(button(tree, "Available").props["aria-pressed"], true);
  button(tree, "Out of stock").props.onClick();
  tree = editor.render();
  assert.equal(button(tree, "Available").props["aria-pressed"], false);
  assert.equal(button(tree, "Out of stock").props["aria-pressed"], true);
});
