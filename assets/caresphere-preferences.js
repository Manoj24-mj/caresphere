(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.CareSpherePreferences = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  const STORAGE_KEY = "caresphere-app-preferences";
  const THEMES = new Set(["system", "light", "dark"]);
  const FONT_SIZES = new Set(["small", "default", "large"]);
  const DENSITIES = new Set(["comfortable", "compact"]);

  const DEFAULT_PREFERENCES = Object.freeze({
    theme: "system",
    fontSize: "default",
    highContrast: false,
    reducedMotion: false,
    layoutDensity: "comfortable",
    notificationPreferences: {
      appointmentReminders: true,
      medicalRecordUpdates: true,
      accountSecurityAlerts: true
    },
    updatedAt: 0
  });

  function cloneDefaults() {
    return {
      theme: DEFAULT_PREFERENCES.theme,
      fontSize: DEFAULT_PREFERENCES.fontSize,
      highContrast: DEFAULT_PREFERENCES.highContrast,
      reducedMotion: DEFAULT_PREFERENCES.reducedMotion,
      layoutDensity: DEFAULT_PREFERENCES.layoutDensity,
      notificationPreferences: { ...DEFAULT_PREFERENCES.notificationPreferences },
      updatedAt: 0
    };
  }

  function sanitizePreferences(raw, fallback = DEFAULT_PREFERENCES) {
    const base = fallback || DEFAULT_PREFERENCES;
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const notifSrc = src.notificationPreferences && typeof src.notificationPreferences === "object"
      ? src.notificationPreferences
      : {};
    const baseNotif = base.notificationPreferences || DEFAULT_PREFERENCES.notificationPreferences;

    const theme = THEMES.has(src.theme) ? src.theme : (THEMES.has(base.theme) ? base.theme : "system");
    const fontSize = FONT_SIZES.has(src.fontSize) ? src.fontSize : (FONT_SIZES.has(base.fontSize) ? base.fontSize : "default");
    const layoutDensity = DENSITIES.has(src.layoutDensity)
      ? src.layoutDensity
      : (DENSITIES.has(base.layoutDensity) ? base.layoutDensity : "comfortable");

    const tsRaw = src.updatedAt !== undefined ? Number(src.updatedAt) || Date.parse(src.updatedAt) : Number(base.updatedAt) || 0;

    return {
      theme,
      fontSize,
      highContrast: typeof src.highContrast === "boolean" ? src.highContrast : Boolean(base.highContrast),
      reducedMotion: typeof src.reducedMotion === "boolean" ? src.reducedMotion : Boolean(base.reducedMotion),
      layoutDensity,
      notificationPreferences: {
        appointmentReminders: typeof notifSrc.appointmentReminders === "boolean"
          ? notifSrc.appointmentReminders
          : Boolean(baseNotif.appointmentReminders),
        medicalRecordUpdates: typeof notifSrc.medicalRecordUpdates === "boolean"
          ? notifSrc.medicalRecordUpdates
          : Boolean(baseNotif.medicalRecordUpdates),
        accountSecurityAlerts: typeof notifSrc.accountSecurityAlerts === "boolean"
          ? notifSrc.accountSecurityAlerts
          : Boolean(baseNotif.accountSecurityAlerts)
      },
      updatedAt: Number.isFinite(tsRaw) && tsRaw >= 0 ? tsRaw : 0
    };
  }

  function getLocalStorageSafe() {
    try {
      return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
      return null;
    }
  }

  function getPreferences() {
    const storage = getLocalStorageSafe();
    if (!storage) return cloneDefaults();
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return cloneDefaults();
      return sanitizePreferences(JSON.parse(raw), DEFAULT_PREFERENCES);
    } catch {
      return cloneDefaults();
    }
  }

  function saveLocalPreferences(prefs) {
    const clean = sanitizePreferences(prefs, DEFAULT_PREFERENCES);
    const storage = getLocalStorageSafe();
    if (storage) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(clean));
      } catch {
        // Ignore storage quota errors gracefully
      }
    }
    return clean;
  }

  function getSystemPrefersDark() {
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        return Boolean(window.matchMedia("(prefers-color-scheme: dark)").matches);
      }
    } catch {
      // Ignore matchMedia errors
    }
    return false;
  }

  function getSystemPrefersReducedMotion() {
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      }
    } catch {
      // Ignore matchMedia errors
    }
    return false;
  }

  function resolveTheme(themeChoice) {
    if (themeChoice === "dark") return "dark";
    if (themeChoice === "light") return "light";
    return getSystemPrefersDark() ? "dark" : "light";
  }

  function applyPreferences(prefs = getPreferences()) {
    const clean = sanitizePreferences(prefs, DEFAULT_PREFERENCES);
    const resolvedTheme = resolveTheme(clean.theme);
    const effectiveReducedMotion = clean.reducedMotion || getSystemPrefersReducedMotion();

    if (typeof document !== "undefined" && document.documentElement) {
      const root = document.documentElement;
      root.dataset.themeChoice = clean.theme;
      root.dataset.theme = resolvedTheme;
      root.dataset.fontSize = clean.fontSize;
      root.dataset.contrast = clean.highContrast ? "high" : "normal";
      root.dataset.reducedMotion = effectiveReducedMotion ? "true" : "false";
      root.dataset.density = clean.layoutDensity;
      root.style.colorScheme = resolvedTheme;

      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute("content", resolvedTheme === "dark" ? "#0B1220" : "#101B35");
      }
    }

    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("caresphere:preferenceschange", {
        detail: {
          preferences: clean,
          resolvedTheme,
          effectiveReducedMotion
        }
      }));
    }

    return {
      preferences: clean,
      resolvedTheme,
      effectiveReducedMotion
    };
  }

  function updatePreferences(patch) {
    const current = getPreferences();
    const merged = sanitizePreferences({
      ...current,
      ...(patch || {}),
      notificationPreferences: {
        ...current.notificationPreferences,
        ...((patch && patch.notificationPreferences) || {})
      },
      updatedAt: patch && patch.updatedAt !== undefined ? patch.updatedAt : Date.now()
    }, current);
    saveLocalPreferences(merged);
    return applyPreferences(merged);
  }

  /**
   * Resolves conflict between local non-sensitive preferences and server-persisted preferences.
   * Newer local user choices are preserved instead of overwritten by stale server records.
   */
  function reconcileWithServerPreferences(serverPrefs) {
    const localPrefs = getPreferences();
    const localTs = Number(localPrefs.updatedAt) || 0;

    if (!serverPrefs || typeof serverPrefs !== "object") {
      return {
        preferences: localPrefs,
        shouldSyncUp: localTs > 0,
        source: localTs > 0 ? "local-unsynced" : "default"
      };
    }

    const sanitizedServer = sanitizePreferences(serverPrefs, DEFAULT_PREFERENCES);
    const serverTs = Number(sanitizedServer.updatedAt) || 0;

    if (localTs > serverTs) {
      applyPreferences(localPrefs);
      return {
        preferences: localPrefs,
        shouldSyncUp: true,
        source: "local-newer"
      };
    }

    const saved = saveLocalPreferences({
      ...sanitizedServer,
      updatedAt: serverTs || localTs
    });
    applyPreferences(saved);
    return {
      preferences: saved,
      shouldSyncUp: false,
      source: "server"
    };
  }

  function clearLocalPreferences({ resetLanguage = false } = {}) {
    const storage = getLocalStorageSafe();
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEY);
        if (resetLanguage) {
          storage.removeItem("caresphere-language");
        }
      } catch {
        // Ignore storage errors
      }
    }
    const defaults = cloneDefaults();
    const applied = applyPreferences(defaults);
    if (resetLanguage && typeof window !== "undefined" && window.CareSphereLocalization?.setLanguage) {
      window.CareSphereLocalization.setLanguage("en");
    }
    return applied;
  }

  // Listen for OS color-scheme and reduced-motion changes
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
      const motionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");
      const handleMediaChange = () => {
        applyPreferences(getPreferences());
      };
      if (typeof darkMedia.addEventListener === "function") {
        darkMedia.addEventListener("change", handleMediaChange);
        motionMedia.addEventListener("change", handleMediaChange);
      } else if (typeof darkMedia.addListener === "function") {
        darkMedia.addListener(handleMediaChange);
        motionMedia.addListener(handleMediaChange);
      }
    } catch {
      // Ignore listener setup failures in non-browser environments
    }
  }

  // Apply saved/default preferences immediately on startup
  applyPreferences(getPreferences());

  return {
    STORAGE_KEY,
    DEFAULT_PREFERENCES,
    getPreferences,
    saveLocalPreferences,
    updatePreferences,
    applyPreferences,
    resolveTheme,
    sanitizePreferences,
    reconcileWithServerPreferences,
    clearLocalPreferences
  };
});
