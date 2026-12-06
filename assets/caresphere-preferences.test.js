const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

describe("CareSphere Application Preferences Engine", () => {
  const mockLocalStorage = new Map();
  const mockSessionStorage = new Map();
  let darkMatches = false;
  let motionMatches = false;
  let mediaListeners = [];

  function setupDomMocks({ initialDark = false, initialReducedMotion = false } = {}) {
    darkMatches = initialDark;
    motionMatches = initialReducedMotion;
    mediaListeners = [];

    const dataset = {};
    const style = {};
    const themeMeta = {
      attrs: { content: "#101B35" },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; }
    };

    global.localStorage = {
      getItem: (k) => (mockLocalStorage.has(k) ? mockLocalStorage.get(k) : null),
      setItem: (k, v) => mockLocalStorage.set(k, String(v)),
      removeItem: (k) => mockLocalStorage.delete(k)
    };
    global.sessionStorage = {
      getItem: (k) => (mockSessionStorage.has(k) ? mockSessionStorage.get(k) : null),
      setItem: (k, v) => mockSessionStorage.set(k, String(v)),
      removeItem: (k) => mockSessionStorage.delete(k)
    };
    global.CustomEvent = class {
      constructor(name, opts) {
        this.name = name;
        this.detail = opts?.detail;
      }
    };
    global.document = {
      documentElement: { dataset, style, lang: "en" },
      querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? themeMeta : null)
    };
    global.window = {
      localStorage: global.localStorage,
      sessionStorage: global.sessionStorage,
      dispatchEvent: () => true,
      addEventListener: () => {},
      matchMedia: (query) => {
        const isDarkQuery = query.includes("prefers-color-scheme: dark");
        return {
          get matches() {
            return isDarkQuery ? darkMatches : motionMatches;
          },
          addEventListener: (_ev, cb) => mediaListeners.push(cb)
        };
      }
    };
  }

  function loadFreshPreferences({ initialDark = false, initialReducedMotion = false } = {}) {
    setupDomMocks({ initialDark, initialReducedMotion });
    delete require.cache[require.resolve("./caresphere-preferences.js")];
    return require("./caresphere-preferences.js");
  }

  beforeEach(() => {
    mockLocalStorage.clear();
    mockSessionStorage.clear();
  });

  test("Defaults to System Default theme and obeys OS prefers-color-scheme live changes", () => {
    const prefsApi = loadFreshPreferences({ initialDark: true });
    assert.equal(prefsApi.getPreferences().theme, "system");
    assert.equal(global.document.documentElement.dataset.themeChoice, "system");
    assert.equal(global.document.documentElement.dataset.theme, "dark");

    // Simulate OS switching back to light while theme is System Default
    darkMatches = false;
    mediaListeners.forEach(cb => cb());
    assert.equal(global.document.documentElement.dataset.theme, "light");
  });

  test("Switches between Light, Dark, and System Default immediately and persists across refresh", () => {
    const prefsApi = loadFreshPreferences({ initialDark: false });

    prefsApi.updatePreferences({ theme: "dark" });
    assert.equal(global.document.documentElement.dataset.theme, "dark");
    assert.equal(global.document.documentElement.dataset.themeChoice, "dark");

    // Simulate full page reload with no OS dark mode
    const reloadedApi = loadFreshPreferences({ initialDark: false });
    assert.equal(reloadedApi.getPreferences().theme, "dark");
    assert.equal(global.document.documentElement.dataset.theme, "dark");

    reloadedApi.updatePreferences({ theme: "light" });
    assert.equal(global.document.documentElement.dataset.theme, "light");

    reloadedApi.updatePreferences({ theme: "system" });
    darkMatches = true;
    assert.equal(reloadedApi.resolveTheme("system"), "dark");
  });

  test("Applies fontSize, highContrast, reducedMotion, and layoutDensity tokens cleanly", () => {
    const prefsApi = loadFreshPreferences({ initialReducedMotion: false });

    prefsApi.updatePreferences({
      fontSize: "large",
      highContrast: true,
      reducedMotion: true,
      layoutDensity: "compact"
    });

    const ds = global.document.documentElement.dataset;
    assert.equal(ds.fontSize, "large");
    assert.equal(ds.contrast, "high");
    assert.equal(ds.reducedMotion, "true");
    assert.equal(ds.density, "compact");

    // Verify small font & normal contrast toggle
    prefsApi.updatePreferences({
      fontSize: "small",
      highContrast: false,
      reducedMotion: false,
      layoutDensity: "comfortable"
    });
    assert.equal(ds.fontSize, "small");
    assert.equal(ds.contrast, "normal");
    assert.equal(ds.reducedMotion, "false");
    assert.equal(ds.density, "comfortable");

    // OS prefers-reduced-motion still overrides even when local reducedMotion is false
    motionMatches = true;
    prefsApi.applyPreferences();
    assert.equal(ds.reducedMotion, "true");
  });

  test("Preserves non-sensitive appearance preferences across logout while clearing auth session", async () => {
    const prefsApi = loadFreshPreferences();
    prefsApi.updatePreferences({ theme: "dark", fontSize: "large", highContrast: true });

    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
    delete require.cache[require.resolve("./caresphere-api.js")];
    require("./caresphere-api.js");
    const api = global.window.CareSphereAPI;

    api.setToken("jwt-secret-token");
    api.setUser({ id: "usr-1", role: "PATIENT", profile: { fullName: "Test Patient" } });
    await api.logout();

    // Private auth & session state must be wiped
    assert.equal(api.getToken(), null);
    assert.equal(api.getUser(), null);
    assert.equal(mockLocalStorage.get("caresphere_token"), undefined);

    // Non-sensitive appearance preferences must be preserved in localStorage
    const stored = JSON.parse(mockLocalStorage.get(prefsApi.STORAGE_KEY));
    assert.equal(stored.theme, "dark");
    assert.equal(stored.fontSize, "large");
    assert.equal(stored.highContrast, true);
    assert.equal(stored.passwordHash, undefined);
    assert.equal(stored.medicalRecords, undefined);
  });

  test("Reconciliation prevents stale server data from overwriting newer user choices", () => {
    const prefsApi = loadFreshPreferences();

    const olderTs = 1700000000000;
    const newerTs = 1800000000000;

    // User makes a newer local choice
    prefsApi.updatePreferences({ theme: "dark", fontSize: "large", updatedAt: newerTs });

    // Stale server payload arrives with older timestamp
    const staleResult = prefsApi.reconcileWithServerPreferences({
      theme: "light",
      fontSize: "small",
      updatedAt: olderTs
    });
    assert.equal(staleResult.shouldSyncUp, true);
    assert.equal(staleResult.source, "local-newer");
    assert.equal(prefsApi.getPreferences().theme, "dark");
    assert.equal(prefsApi.getPreferences().fontSize, "large");

    // Even newer server payload arrives from another device -> accepted cleanly
    const newerServerResult = prefsApi.reconcileWithServerPreferences({
      theme: "light",
      fontSize: "default",
      highContrast: true,
      updatedAt: newerTs + 5000
    });
    assert.equal(newerServerResult.shouldSyncUp, false);
    assert.equal(newerServerResult.source, "server");
    assert.equal(prefsApi.getPreferences().theme, "light");
    assert.equal(prefsApi.getPreferences().highContrast, true);
  });

  test("clearLocalPreferences resets appearance & language locally without requiring backend calls", () => {
    const prefsApi = loadFreshPreferences();
    let setLangCalledWith = null;
    global.window.CareSphereLocalization = {
      setLanguage: (lang) => { setLangCalledWith = lang; }
    };
    mockLocalStorage.set("caresphere-language", "kn");

    prefsApi.updatePreferences({ theme: "dark", fontSize: "large", highContrast: true, reducedMotion: true });
    prefsApi.clearLocalPreferences({ resetLanguage: true });

    const reset = prefsApi.getPreferences();
    assert.equal(reset.theme, "system");
    assert.equal(reset.fontSize, "default");
    assert.equal(reset.highContrast, false);
    assert.equal(reset.reducedMotion, false);
    assert.equal(reset.layoutDensity, "comfortable");
    assert.equal(mockLocalStorage.get("caresphere-language"), undefined);
    assert.equal(setLangCalledWith, "en");
  });
});
