import { currentRoute } from "./pages.js";

/** The desk stores at most this many characters. Matches the widget page API. */
const MAX_PAGE_PATH = 300;

export interface PageReportTarget {
  location: { pathname?: string; hash?: string };
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  setInterval(listener: () => void, ms: number): number;
  clearInterval(id: number): void;
}

/**
 * Posts the visitor's route while a conversation is open.
 * Hash routers (`#/pricing`, `#!/pricing`) and a Next base path count,
 * same as the bubble's page rules. Repeating the current path does nothing.
 * A hash change reports immediately; a timer also catches pushState.
 */
export function watchPageReports(options: {
  report: (path: string) => void;
  basePath?: string;
  /** Defaults to `window`. */
  target?: PageReportTarget;
}): () => void {
  const target = options.target ?? browserTarget();
  let last = "";
  const send = () => {
    const path = currentRoute(target.location, options.basePath).slice(0, MAX_PAGE_PATH) || "/";
    if (path === last) return;
    last = path;
    options.report(path);
  };
  send();
  const timer = target.setInterval(send, 1000);
  target.addEventListener("popstate", send);
  target.addEventListener("hashchange", send);
  return () => {
    target.clearInterval(timer);
    target.removeEventListener("popstate", send);
    target.removeEventListener("hashchange", send);
  };
}

function browserTarget(): PageReportTarget {
  return {
    get location() {
      return window.location;
    },
    addEventListener(type, listener) {
      window.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      window.removeEventListener(type, listener);
    },
    setInterval(listener, ms) {
      return window.setInterval(listener, ms);
    },
    clearInterval(id) {
      window.clearInterval(id);
    },
  };
}
