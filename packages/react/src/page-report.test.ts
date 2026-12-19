import assert from "node:assert/strict";
import test from "node:test";
import { watchPageReports } from "./page-report.js";

function fakeHost(location: { pathname: string; hash: string }) {
  const listeners = new Map<string, Set<() => void>>();
  let timer: (() => void) | null = null;
  let timerMs = 0;
  let timerId = 0;
  return {
    location,
    intervalMs: () => timerMs,
    addEventListener(type: string, listener: () => void) {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    setInterval(listener: () => void, ms: number) {
      timer = listener;
      timerMs = ms;
      timerId += 1;
      return timerId;
    },
    clearInterval(id: number) {
      if (id === timerId) timer = null;
    },
    emit(type: string) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
    tick() {
      timer?.();
    },
  };
}

test("#/pricing is the reported path, not the bare pathname", () => {
  const reported: string[] = [];
  const host = fakeHost({ pathname: "/", hash: "#/pricing" });
  watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.deepEqual(reported, ["/pricing"]);
});

test("a hashbang route is reported as its path", () => {
  const reported: string[] = [];
  const host = fakeHost({ pathname: "/", hash: "#!/pricing" });
  watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.deepEqual(reported, ["/pricing"]);
});

test("a hash change reports the new route", () => {
  const reported: string[] = [];
  const location = { pathname: "/", hash: "" };
  const host = fakeHost(location);
  const stop = watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.deepEqual(reported, ["/"]);

  location.hash = "#/pricing";
  host.emit("hashchange");
  assert.deepEqual(reported, ["/", "/pricing"]);

  host.emit("hashchange");
  assert.deepEqual(reported, ["/", "/pricing"]);

  stop();
  location.hash = "#/docs";
  host.emit("hashchange");
  assert.deepEqual(reported, ["/", "/pricing"]);
});

test("a popstate still reports the new pathname", () => {
  const reported: string[] = [];
  const location = { pathname: "/", hash: "" };
  const host = fakeHost(location);
  watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });

  location.pathname = "/checkout";
  host.emit("popstate");
  assert.deepEqual(reported, ["/", "/checkout"]);
});

test("a Next base path is removed from the reported page", () => {
  const reported: string[] = [];
  const host = fakeHost({ pathname: "/app", hash: "#/pricing" });
  watchPageReports({
    target: host,
    basePath: "/app",
    report: (path) => reported.push(path),
  });
  assert.deepEqual(reported, ["/pricing"]);
});

test("an in-page anchor is not reported as the route", () => {
  const reported: string[] = [];
  const host = fakeHost({ pathname: "/docs", hash: "#install" });
  watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.deepEqual(reported, ["/docs"]);
});

test("a timer tick reports a route that changed without a navigation event", () => {
  const reported: string[] = [];
  const location = { pathname: "/", hash: "" };
  const host = fakeHost(location);
  const stop = watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.equal(host.intervalMs(), 1000);

  location.pathname = "/inbox";
  host.tick();
  assert.deepEqual(reported, ["/", "/inbox"]);

  stop();
  location.pathname = "/billing";
  host.tick();
  assert.deepEqual(reported, ["/", "/inbox"]);
});

test("reported paths are capped at 300 characters", () => {
  const reported: string[] = [];
  const host = fakeHost({ pathname: `/${"a".repeat(400)}`, hash: "" });
  watchPageReports({
    target: host,
    report: (path) => reported.push(path),
  });
  assert.equal(reported[0]?.length, 300);
  assert.equal(reported[0]?.startsWith("/aaa"), true);
});
