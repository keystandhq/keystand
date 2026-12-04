// Lets `node --test tests/` work (Node 22 treats a directory argument as a module):
// load every *.test.js here. CI runs `node --test tests/*.test.js` directly.
const fs = require("node:fs");
const path = require("node:path");
for (const f of fs.readdirSync(__dirname).filter((n) => n.endsWith(".test.js")).sort()) require(path.join(__dirname, f));
