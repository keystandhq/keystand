// A mock "API keys" dashboard for the Phase 3 tests (learning by recording, healing): app.mockdash.dev/keys.
// Variant "v1": a "Create API key" button opens a dialog with a Name field, an Expiration select and a "Create key"
// button that shows the new key (an obviously fake one built at runtime) and adds a masked row. Variant "renamed":
// the same page after a redesign: the first button now says "New API key" (and lost its id), so a recipe learned on
// v1 fails on its first step and needs a heal. A decoy "Create key" button outside the dialog is never the target.
const mini = require("./minidom.js");

const URL_KEYS = "https://app.mockdash.dev/keys";
const fakeKey = () => "mk_" + "fake0".repeat(8) + "9z";

function install(variant = "v1", url = URL_KEYS) {
  const trace = [];
  const renamed = variant === "renamed";
  const tree = ["body",
    ["h1", "API keys"],
    ["button", renamed ? { class: "btn" } : { id: "create-btn", class: "btn" }, renamed ? "New API key" : "Create API key"],
    ["button", { "data-decoy": "1" }, "Create key"],
    ["table", ["tbody", { id: "rows" }, ["tr", ["td", "ci-runner"], ["td", "mk_ab12••••"]]]],
    ["div", { role: "dialog", id: "dlg", "aria-label": "New key", hidden: "" },
      ["label", { for: "kname" }, "Name"],
      ["input", { id: "kname", type: "text" }],
      ["label", { for: "kexp" }, "Expiration"],
      ["select", { id: "kexp" }, ["option", "7 days"], ["option", "30 days"]],
      ["button", { id: "mint" }, "Create key"],
      ["div", { id: "out" }]],
  ];
  const doc = mini.install(tree, { url });
  const btn = doc.querySelectorAll("button")[0];
  btn.addEventListener("click", () => { trace.push("open"); doc.querySelector("#dlg").removeAttribute("hidden"); });
  doc.querySelector("[data-decoy]").addEventListener("click", () => trace.push("decoy"));
  doc.querySelector("#kname").addEventListener("change", (e, el) => trace.push("name=" + (el || e.target || {}).value));
  doc.querySelector("#mint").addEventListener("click", () => {
    trace.push("mint");
    const name = doc.querySelector("#kname").value || "?";
    doc.querySelector("#out").append(mini.build(["div", ["p", "Copy your key now"], ["code", { id: "newkey" }, fakeKey()]]));
    doc.querySelector("#rows").append(mini.build(["tr", ["td", name], ["td", "mk_fake••••"]]));
  });
  doc.title = "API keys - Mockdash";
  return { doc, trace };
}

module.exports = { install, URL_KEYS, fakeKey };
