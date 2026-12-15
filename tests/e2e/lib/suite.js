// node:test glue: one lab browser per test file, a fresh fixture world per test, and a clean skip when there is no
// browser to run (playwright not installed, or its Chromium not downloaded). A known, reported bug is a test with
// {todo: "why"}: it runs and shows in the output, but doesn't fail the run; drop the todo when the fix lands.
"use strict";
const { describe, it, before, after, beforeEach } = require("node:test");
const { Lab } = require("./lab.js");

function labSuite(name, body, opts = {}) {
  describe(`${name} [${process.env.LAB_BROWSER || "chromium"}]`, () => {
    const ctx = { lab: null, skip: null };
    before(async () => {
      try { ctx.lab = await Lab.start(opts); }
      catch (e) {
        const msg = String(e && e.message || e);
        if (/playwright is not installed|Executable doesn't exist|browserType\.launch|extension didn't load|Please run the following command/i.test(msg)) ctx.skip = msg.split("\n")[0];
        else throw e;
      }
    });
    after(async () => { if (ctx.lab) await ctx.lab.stop(); });
    beforeEach(async () => { if (ctx.lab) await ctx.lab.reset(); });
    const test = (title, fn, o = {}) => it(title, { timeout: o.timeout || 120000, ...(o.todo ? { todo: o.todo } : {}) }, async (t) => {
      if (ctx.skip) return t.skip(ctx.skip);
      await fn(ctx.lab, t);
    });
    body(test, ctx);
  });
}

module.exports = { labSuite };
