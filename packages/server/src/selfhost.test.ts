import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../../", import.meta.url);

test("self-host start builds the dashboard before the server and does not keep the copy in git", () => {
  const scripts = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).scripts as Record<string, string>;
  for (const name of ["start", "start:server"]) {
    const dash = scripts[name].indexOf("@open-support/dashboard build");
    const server = scripts[name].indexOf("@open-support/server build");
    assert.ok(dash !== -1 && server !== -1 && dash < server, `${name} should build the dashboard, then the server`);
  }
  assert.match(scripts["dev:server"], /@open-support\/dashboard build[\s\S]*@open-support\/server dev/);
  const ignore = readFileSync(new URL(".gitignore", root), "utf8");
  assert.match(ignore, /^packages\/server\/dashboard\/?$/m);
});
