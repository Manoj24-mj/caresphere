/**
 * CareSphere API Client Service
 * Bridges the CareSphere Frontend to the Express.js / PostgreSQL REST Backend.
 * Supports automatic online health detection, Bearer JWT session management,
 * and seamless fallback to verified baseline data when running offline.
 */
(() => {
  "use strict";

  const DEFAULT_API_URL = "http://localhost:5000/api";
  const TOKEN_KEY = "caresphere_jwt_token";
  const USER_KEY = "caresphere_user_session";
  const SAFE_ERROR_FALLBACK = "Unable to complete the request. Please try again.";
  const CODE_MESSAGE_MAP = {
    BLOCKED_EXTERNAL_ACCESS: "External provider service is not configured in this environment.",
    OTP_EXPIRED: "Your verification code has expired. Please request a new code.",
    OTP_INVALID: "The verification code you entered is incorrect.",
    OTP_ATTEMPTS_EXCEEDED: "Too many incorrect verification attempts. Please request a new code.",
    OTP_CHALLENGE_USED: "This verification code has already been used. Please request a new code.",
    REGISTRATION_TOKEN_USED: "This verified registration session was already used or expired. Please start again.",
    REGISTRATION_TOKEN_EXPIRED: "Your verified registration session expired. Please verify your mobile again.",
    ACCOUNT_NOT_FOUND: "No CareSphere account is registered with this mobile number. Please use Create Account.",
    ALREADY_REGISTERED: "An account with this mobile number already exists. Please sign in instead.",
    CONSENT_REQUIRED: "Explicit patient consent is required before proceeding."
  };

  function sanitizeErrorText(raw) {
    if (typeof raw !== "string") return "";
    let text = raw.replace(/\r\n/g, "\n").trim();
    if (!text) return "";
    if (/^\[object\s+[^\]]+\]$/i.test(text) || text === "undefined" || text === "null") return "";
    text = text.split(/\n\s*at\s+/)[0].trim();
    if (/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/.test(text)) {
      return "Authentication failed. Please sign in again.";
    }
    if (/\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(text) || /prisma\.\w+\./i.test(text)) {
      return "A database processing error occurred. Please try again.";
    }
    return text.slice(0, 260);
  }

  function extractErrorParts(input, seen, depth) {
    if (input === null || input === undefined || depth > 5) return [];
    if (typeof input === "string") {
      const clean = sanitizeErrorText(input);
      return clean ? [clean] : [];
    }
    if (typeof input === "number" || typeof input === "boolean") return [];
    if (typeof Error !== "undefined" && input instanceof Error) {
      const clean = sanitizeErrorText(input.message);
      if (clean && /failed to fetch|networkerror|load failed/i.test(clean)) {
        return ["Network connection failed. Unable to reach CareSphere server."];
      }
      return clean ? [clean] : [];
    }
    if (typeof input !== "object") return [];
    if (seen.has(input)) return [];
    seen.add(input);

    if (Array.isArray(input)) {
      const items = [];
      for (const item of input) {
        if (items.length >= 3) break;
        for (const s of extractErrorParts(item, seen, depth + 1)) {
          if (!items.includes(s)) items.push(s);
          if (items.length >= 3) break;
        }
      }
      return items.length > 0 ? [items.join("; ")] : [];
    }

    const parts = [];
    for (const key of ["error", "message", "msg", "detail", "reason", "description"]) {
      if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined && input[key] !== null) {
        const sub = extractErrorParts(input[key], seen, depth + 1);
        if (sub.length > 0) {
          parts.push(...sub);
          break;
        }
      }
    }

    if (Array.isArray(input.errors) && input.errors.length > 0) {
      for (const s of extractErrorParts(input.errors, seen, depth + 1)) {
        if (!parts.includes(s)) parts.push(s);
      }
    } else if (input.errors && typeof input.errors === "object") {
      if (typeof input.errors.code === "string" && parts.length === 0 && CODE_MESSAGE_MAP[input.errors.code]) {
        parts.push(CODE_MESSAGE_MAP[input.errors.code]);
      } else if (parts.length === 0) {
        parts.push(...extractErrorParts(input.errors, seen, depth + 1));
      }
    }

    if (parts.length === 0 && typeof input.code === "string" && CODE_MESSAGE_MAP[input.code]) {
      parts.push(CODE_MESSAGE_MAP[input.code]);
    }
    return parts;
  }

  function normalizeErrorMessage(input, fallback = SAFE_ERROR_FALLBACK) {
    const safeFallback = sanitizeErrorText(String(fallback || "")) || SAFE_ERROR_FALLBACK;
    const parts = extractErrorParts(input, new WeakSet(), 0);
    if (parts.length === 1) return parts[0];
    if (parts.length > 1) return `${parts[0].replace(/[:.]$/, "")}: ${parts.slice(1).join("; ")}`;
    return safeFallback;
  }

  function parseSafeHttpUrl(rawUrl, baseOrigin) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    try {
      const parsed = baseOrigin ? new URL(trimmed, baseOrigin) : new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (parsed.username || parsed.password) return null;
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
    } catch {
      return null;
    }
  }

  function resolveDefaultApiUrl(win = typeof window !== "undefined" ? window : null) {
    if (!win) return DEFAULT_API_URL;

    let loc = null;
    let protocol = "";
    let hostname = "";
    let port = "";
    let origin = null;
    let isHttp = false;
    let isLocalhost = false;
    try {
      loc = win.location;
      protocol = String(loc?.protocol || "").toLowerCase();
      hostname = String(loc?.hostname || "").toLowerCase();
      port = String(loc?.port || "");
      isHttp = protocol === "http:" || protocol === "https:";
      isLocalhost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
      if (isHttp && loc?.origin && loc.origin !== "null") {
        origin = String(loc.origin).replace(/\/+$/, "");
      }
    } catch {}

    const deployedSameOriginApi = (isHttp && origin && (!isLocalhost || port === "5000"))
      ? `${origin}/api`
      : null;

    const explicitUrl = parseSafeHttpUrl(win.CARESPHERE_API_URL, origin);
    if (explicitUrl) return explicitUrl;

    try {
      const metaRaw = win.document?.querySelector?.('meta[name="caresphere-api-url"]')?.getAttribute?.("content");
      const metaUrl = parseSafeHttpUrl(metaRaw, origin);
      if (metaUrl) return metaUrl;
    } catch {}

    try {
      const storedRaw = win.sessionStorage?.getItem?.("caresphere_api_url");
      const storedUrl = parseSafeHttpUrl(storedRaw, origin);
      if (storedUrl) {
        const storedOrigin = new URL(storedUrl).origin;
        // On deployed non-local origins, only permit same-origin overrides to prevent untrusted origin hijacking
        if (!isHttp || isLocalhost || (origin && storedOrigin === origin)) {
          return storedUrl;
        }
      }
    } catch {}

    return deployedSameOriginApi || DEFAULT_API_URL;
  }

  function isJwtExpired(token, nowSec = Math.floor(Date.now() / 1000)) {
    if (!token || typeof token !== "string") return true;
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    try {
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
      const jsonStr = typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
      const payload = JSON.parse(jsonStr);
      if (typeof payload.exp === "number") {
        return payload.exp <= nowSec;
      }
      return false;
    } catch {
      return false;
    }
  }

  class CareSphereAPIClient {
    constructor() {
      this.baseURL = resolveDefaultApiUrl();
      this.isOnline = false;
      this.lastHealthCheck = null;
      this.activeNode = "bengaluru";
      this.listeners = new Set();
      this.authListeners = new Set();
      this._authInitialized = false;
    }

    getAuthState() {
      const token = this.getToken();
      const user = token ? this.getUser() : null;
      return {
        authenticated: Boolean(token && user),
        token: token || null,
        user: user || null,
        role: user?.role || null,
        initialized: this._authInitialized
      };
    }

    isAuthenticated() {
      return this.getAuthState().authenticated;
    }

    onAuthChange(fn) {
      if (typeof fn === "function") {
        this.authListeners.add(fn);
        fn(this.getAuthState(), "subscribe");
      }
      return () => this.authListeners.delete(fn);
    }

    _emitAuthChange(reason = "update") {
      const snapshot = this.getAuthState();
      this.authListeners.forEach(fn => {
        try { fn(snapshot, reason); } catch (e) { console.error("Auth listener error:", e); }
      });
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent("caresphere:auth-change", {
          detail: { ...snapshot, reason }
        }));
      }
    }

    setSession(token, user, reason = "session") {
      this.setToken(token, { silent: true });
      this.setUser(user, { silent: true });
      this._authInitialized = true;
      this._emitAuthChange(reason);
    }

    async restoreSession() {
      const token = this.getToken();
      if (!token) {
        this._authInitialized = true;
        this._emitAuthChange("guest");
        return { authenticated: false, user: null };
      }

      if (isJwtExpired(token)) {
        this.clearSession("expired");
        return { authenticated: false, expired: true, user: null };
      }

      const meRes = await this.getMe();
      this._authInitialized = true;
      if (meRes.success && meRes.data) {
        this.setSession(token, meRes.data, "restored");
        return { authenticated: true, user: meRes.data, verified: true };
      }
      if (meRes.status === 401) {
        this.clearSession("expired");
        return { authenticated: false, expired: true, user: null };
      }

      const cachedUser = this.getUser();
      this._emitAuthChange("restored-cached");
      return {
        authenticated: Boolean(token && cachedUser),
        user: cachedUser || null,
        offline: Boolean(meRes.offline)
      };
    }

    /**
     * Subscribe to API online/offline status changes
     */
    onStatusChange(fn) {
      if (typeof fn === "function") {
        this.listeners.add(fn);
        fn(this.isOnline, this.lastHealthCheck);
      }
      return () => this.listeners.delete(fn);
    }

    _notify(online, details) {
      this.isOnline = online;
      this.lastHealthCheck = details;
      this.listeners.forEach(fn => {
        try { fn(online, details); } catch (e) { console.error("API listener error:", e); }
      });
      window.dispatchEvent(new CustomEvent("caresphere:api-status", {
        detail: { online, details }
      }));
    }

    /**
     * Token & Session Management
     * Uses tab-scoped sessionStorage only (never long-term localStorage) to reduce XSS/shared-browser token exposure.
     */
    getToken() {
      try {
        const token = sessionStorage.getItem(TOKEN_KEY) || null;
        if (token && isJwtExpired(token)) {
          sessionStorage.removeItem(TOKEN_KEY);
          sessionStorage.removeItem(USER_KEY);
          return null;
        }
        return token;
      } catch {
        return null;
      }
    }

    setToken(token, { silent = false } = {}) {
      try {
        if (token) {
          sessionStorage.setItem(TOKEN_KEY, token);
        } else {
          sessionStorage.removeItem(TOKEN_KEY);
        }
        // Ensure no legacy long-term localStorage token persists
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem(TOKEN_KEY);
        }
      } catch (err) {
        console.warn("Storage warning:", err);
      }
      if (!silent) {
        this._emitAuthChange("token");
      }
    }

    getUser() {
      try {
        const raw = sessionStorage.getItem(USER_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    }

    setUser(user, { silent = false } = {}) {
      try {
        if (user) {
          sessionStorage.setItem(USER_KEY, JSON.stringify(user));
        } else {
          sessionStorage.removeItem(USER_KEY);
        }
      } catch (err) {
        console.warn("Storage warning:", err);
      }
      if (!silent) {
        this._emitAuthChange("user");
      }
    }

    clearSession(reason = "logout") {
      try {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(USER_KEY);
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem(TOKEN_KEY);
        }
      } catch (err) {
        console.warn("Storage warning:", err);
      }
      this._authInitialized = true;
      this._emitAuthChange(reason);
    }

    /**
     * Check Backend Health with fast timeout
     */
    async checkHealth(timeoutMs = 1500) {
      const start = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(`${this.baseURL}/health`, {
          method: "GET",
          headers: { "Accept": "application/json" },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          const latency = Date.now() - start;
          this.activeNode = data.activeNode || "bengaluru";
          this._notify(true, { latency, data });
          return { online: true, latency, data };
        }
        this._notify(false, { error: `HTTP ${res.status}` });
        return { online: false, error: `HTTP ${res.status}` };
      } catch (err) {
        clearTimeout(timer);
        this._notify(false, { error: normalizeErrorMessage(err, "Health check failed") });
        return { online: false, error: normalizeErrorMessage(err, "Health check failed") };
      }
    }

    /**
     * Standard Fetch Wrapper with Error Handling & Auth Injection
     */
    async request(endpoint, options = {}) {
      const url = `${this.baseURL}${endpoint.startsWith("/") ? endpoint : "/" + endpoint}`;
      const token = this.getToken();
      const isMultipart = typeof FormData !== "undefined" && options.body instanceof FormData;

      const headers = {
        "Accept": "application/json",
        ...(isMultipart ? {} : { "Content-Type": "application/json" }),
        ...(token ? { "Authorization": `Bearer ${token}` } : {}),
        ...(options.headers || {})
      };

      try {
        const res = await fetch(url, {
          ...options,
          headers
        });

        const json = await res.json().catch(() => null);

        if (!res.ok) {
          if (res.status === 401 && token && !endpoint.startsWith("/auth/login") && !endpoint.startsWith("/auth/register")) {
            this.clearSession("expired");
          }
          const statusFallback = res.status === 429
            ? "Too many attempts. Please wait a moment and try again."
            : res.status >= 500
              ? "CareSphere server error. Please try again shortly."
              : `Request failed with status ${res.status}`;
          const errMsg = normalizeErrorMessage(json, statusFallback);
          return {
            success: false,
            status: res.status,
            error: errMsg,
            code: json?.errors?.code || json?.code || null,
            data: json?.data || null
          };
        }

        return {
          success: true,
          status: res.status,
          data: json?.data !== undefined ? json.data : json,
          message: normalizeErrorMessage(json?.message, "Success")
        };
      } catch (err) {
        return {
          success: false,
          offline: true,
          error: `Network connection failed: ${normalizeErrorMessage(err, "Unable to reach CareSphere server.")}`,
          data: null
        };
      }
    }

    /* =================================================================
     * 1. HOSPITAL AVAILABILITY
     * ================================================================= */
    async getHospitals(city = "bengaluru", params = {}) {
      const q = new URLSearchParams({ city, ...params }).toString();
      return this.request(`/hospitals?${q}`);
    }

    async getHospitalById(id) {
      return this.request(`/hospitals/${encodeURIComponent(id)}`);
    }

    /* =================================================================
     * 2. BED AVAILABILITY
     * ================================================================= */
    async getBeds(city = "bengaluru", params = {}) {
      const q = new URLSearchParams({ city, ...params }).toString();
      return this.request(`/beds?${q}`);
    }

    async updateBeds(hospitalId, beds) {
      return this.request("/beds/update", {
        method: "PATCH",
        body: JSON.stringify({ hospitalId, beds })
      });
    }

    /* =================================================================
     * 3. DOCTOR AVAILABILITY & APPOINTMENTS
     * ================================================================= */
    async getDoctors(city = "bengaluru", params = {}) {
      const q = new URLSearchParams({ city, ...params }).toString();
      return this.request(`/doctors?${q}`);
    }

    async bookAppointment(payload = {}) {
      return this.request("/appointments", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }

    async getMyAppointments() {
      return this.request("/appointments/my");
    }

    /* =================================================================
     * 4. BLOOD AVAILABILITY
     * ================================================================= */
    async getBloodInventory(city = "bengaluru", params = "All") {
      const queryParams = typeof params === "string" ? { city, group: params } : { city, ...params };
      const q = new URLSearchParams(queryParams).toString();
      return this.request(`/blood-inventory?${q}`);
    }

    async updateBloodStock(id, units, status) {
      return this.request("/blood-inventory/update", {
        method: "PATCH",
        body: JSON.stringify({ id, units, status })
      });
    }

    /* =================================================================
     * 5. MEDICINE AVAILABILITY
     * ================================================================= */
    async getMedicines(city = "bengaluru", params = {}) {
      const queryParams = typeof params === "string" ? { city, query: params } : { city, ...params };
      const q = new URLSearchParams(queryParams).toString();
      return this.request(`/medicines?${q}`);
    }

    async updateMedicineStock(id, availability, quantity) {
      return this.request("/medicine-inventory/update", {
        method: "PATCH",
        body: JSON.stringify({ id, availability, quantity })
      });
    }

    /* =================================================================
     * 6. AMBULANCE SERVICES
     * ================================================================= */
    async getAmbulances(city = "bengaluru", params = {}) {
      const queryParams = typeof params === "string" ? { city, type: params } : { city, ...params };
      const q = new URLSearchParams(queryParams).toString();
      return this.request(`/ambulances?${q}`);
    }

    async requestAmbulance(dispatchData) {
      return this.request("/ambulance-requests", {
        method: "POST",
        body: JSON.stringify(dispatchData)
      });
    }

    async getAmbulanceTracking(requestId, trackingToken = null) {
      const headers = {};
      if (trackingToken) {
        headers["X-Tracking-Token"] = trackingToken;
      }
      return this.request(`/ambulance-requests/${encodeURIComponent(requestId)}/tracking`, {
        headers
      });
    }

    /* =================================================================
     * 7. MEDICAL RECORDS MANAGEMENT (PRIVATE HEALTH VAULT)
     * ================================================================= */
    async getMyMedicalRecords() {
      return this.request("/medical-records/me");
    }

    async generateDoctorAccessPass() {
      return this.request("/medical-records/access-pass/generate", {
        method: "POST"
      });
    }

    async revokeDoctorAccessPass(passId) {
      return this.request("/medical-records/access-pass/revoke", {
        method: "POST",
        body: JSON.stringify({ passId })
      });
    }

    async getAccessGrants() {
      return this.request("/medical-records/access-grants");
    }

    async revokeAccessGrant(grantId) {
      return this.request(`/medical-records/access-grants/${encodeURIComponent(grantId)}/revoke`, {
        method: "POST"
      });
    }

    async getAccessHistory() {
      return this.request("/medical-records/access-history");
    }

    async requestEmergencyAccess({ patientIdentifier, caseReference, reason }) {
      return this.request("/medical-records/emergency-access", {
        method: "POST",
        body: JSON.stringify({ patientIdentifier, caseReference, reason })
      });
    }

    async getEmergencyAccessReview() {
      return this.request("/medical-records/emergency-access/review");
    }

    async reviewEmergencyAccess(grantId, reviewStatus) {
      return this.request(`/medical-records/emergency-access/${encodeURIComponent(grantId)}/review`, {
        method: "PATCH",
        body: JSON.stringify({ reviewStatus })
      });
    }

    async getPrivacyPolicy() {
      return this.request("/privacy/policy");
    }

    async acknowledgePrivacyPolicy(version) {
      return this.request("/users/me/privacy-ack", {
        method: "POST",
        body: JSON.stringify({ version })
      });
    }

    async listMedicalDocuments() {
      return this.request("/medical-records/documents");
    }

    async uploadMedicalDocument(file, title, category = "Lab Report") {
      if (!file || typeof FormData === "undefined") {
        return {
          success: false,
          status: 400,
          error: "A valid file (PDF, PNG, or JPEG) is required."
        };
      }

      const formData = new FormData();
      formData.append("file", file);
      if (title) formData.append("title", String(title));
      if (category) formData.append("category", String(category));

      return this.request("/medical-records/documents", {
        method: "POST",
        body: formData
      });
    }

    async downloadMedicalDocument(docId) {
      const url = `${this.baseURL}/medical-records/documents/${encodeURIComponent(docId)}/download`;
      const token = this.getToken();

      try {
        const res = await fetch(url, {
          method: "GET",
          headers: token ? { "Authorization": `Bearer ${token}` } : {}
        });

        if (!res.ok) {
          const json = await res.json().catch(() => null);
          return {
            success: false,
            status: res.status,
            error: normalizeErrorMessage(json, `Download failed with status ${res.status}`)
          };
        }

        const blob = await res.blob();
        const disposition = res.headers.get("content-disposition") || "";
        const match = disposition.match(/filename="([^"]+)"/i);
        return {
          success: true,
          status: res.status,
          blob,
          filename: match ? match[1] : `medical-document-${docId}`,
          contentType: res.headers.get("content-type") || "application/octet-stream"
        };
      } catch (err) {
        return {
          success: false,
          offline: true,
          error: `Network connection failed: ${normalizeErrorMessage(err, "Unable to reach CareSphere server.")}`
        };
      }
    }

    async deleteMedicalDocument(docId) {
      return this.request(`/medical-records/documents/${encodeURIComponent(docId)}`, {
        method: "DELETE"
      });
    }

    /* =================================================================
     * 8. AUTHENTICATION & REGISTRATION
     * ================================================================= */
    async login(identifier, password) {
      const res = await this.request("/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password })
      });
      if (res.success && res.data?.token) {
        let resolvedUser = res.data.user || null;
        if (!resolvedUser) {
          this.setToken(res.data.token, { silent: true });
          const meRes = await this.getMe();
          if (meRes.success && meRes.data) resolvedUser = meRes.data;
        }
        if (resolvedUser) {
          this.setSession(res.data.token, resolvedUser, "login");
          return { ...res, authenticated: true };
        }
        this.clearSession("invalid-session");
        return {
          success: false,
          status: 401,
          error: "Authentication succeeded without a verifiable user profile."
        };
      }
      return res;
    }

    async register(userData) {
      const { role: _ignoredRole, ...safePayload } = userData || {};
      const res = await this.request("/auth/register", {
        method: "POST",
        body: JSON.stringify(safePayload)
      });
      if (res.success && res.data?.token) {
        let resolvedUser = res.data.user || null;
        if (!resolvedUser) {
          this.setToken(res.data.token, { silent: true });
          const meRes = await this.getMe();
          if (meRes.success && meRes.data) resolvedUser = meRes.data;
        }
        if (resolvedUser) {
          this.setSession(res.data.token, resolvedUser, "register");
          return { ...res, authenticated: true, requiresSignIn: false };
        }
      }
      if (res.success && !res.data?.token) {
        this.clearSession("registered-pending-signin");
        return { ...res, authenticated: false, requiresSignIn: true };
      }
      return res;
    }

    async getMe() {
      return this.request("/auth/me");
    }

    async requestMobileOtp(mobile) {
      return this.request("/auth/otp/request", {
        method: "POST",
        body: JSON.stringify({ mobile })
      });
    }

    async verifyMobileOtp({ challengeId, mobile, otp, purpose }) {
      const payload = { challengeId, mobile, otp };
      if (purpose) payload.purpose = purpose;
      const res = await this.request("/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      if (res.success && res.data?.flow === "EXISTING_LOGIN" && res.data?.token && res.data?.user) {
        this.setSession(res.data.token, res.data.user, "login");
        return { ...res, authenticated: true };
      }
      return { ...res, authenticated: false };
    }

    async verifyAadhaarKyc({ registrationToken, consentAccepted, providerSessionToken }) {
      return this.request("/auth/aadhaar/verify-kyc", {
        method: "POST",
        body: JSON.stringify({
          registrationToken,
          consentAccepted: consentAccepted === true,
          providerSessionToken
        })
      });
    }

    async resetPasswordWithOtp({ challengeId, mobile, otp, newPassword }) {
      return this.request("/auth/password/reset", {
        method: "POST",
        body: JSON.stringify({ challengeId, mobile, otp, newPassword })
      });
    }

    async completeOtpRegistration(userData) {
      const { role: _ignoredRole, ...safePayload } = userData || {};
      const res = await this.request("/auth/otp/complete-registration", {
        method: "POST",
        body: JSON.stringify(safePayload)
      });
      if (res.success && res.data?.token && res.data?.user) {
        this.setSession(res.data.token, res.data.user, "register");
        return { ...res, authenticated: true, requiresSignIn: false };
      }
      if (res.success && !res.data?.token) {
        this.clearSession("registered-pending-signin");
        return { ...res, authenticated: false, requiresSignIn: true };
      }
      return res;
    }

    async logout() {
      const token = this.getToken();
      if (token) {
        await this.request("/auth/logout", { method: "POST" }).catch(() => {});
      }
      this.clearSession("logout");
      return { success: true };
    }

    /* =================================================================
     * 9. PATIENT PROFILE & ACCOUNT SETTINGS
     * ================================================================= */
    async getMyProfile() {
      const res = await this.request("/users/me");
      if (res.success && res.data) {
        this.setUser(res.data);
      }
      return res;
    }

    async updateMyProfile(updates) {
      const {
        id: _ignoredId,
        userId: _ignoredUserId,
        role: _ignoredRole,
        isVerified: _ignoredVerified,
        passwordHash: _ignoredHash,
        createdAt: _ignoredCreated,
        updatedAt: _ignoredUpdated,
        ...safeUpdates
      } = updates || {};
      const res = await this.request("/users/me", {
        method: "PATCH",
        body: JSON.stringify(safeUpdates)
      });
      if (res.success && res.data) {
        this.setUser(res.data);
      }
      return res;
    }

    async changePassword(currentPassword, newPassword) {
      return this.request("/users/me/password", {
        method: "PATCH",
        body: JSON.stringify({ currentPassword, newPassword })
      });
    }

    async getCities() {
      return this.request("/cities");
    }

    async sendChatQuery(payload) {
      return this.request("/chat", {
        method: "POST",
        body: JSON.stringify(payload || {})
      });
    }

    async getIntegrationStatus({ verify = false } = {}) {
      return this.request(`/integrations/status${verify ? "?verify=true" : ""}`);
    }

    async verifyIntegrations() {
      return this.request("/integrations/verify", {
        method: "POST",
        body: JSON.stringify({})
      });
    }

    async triggerHmsSync(payload = {}) {
      return this.request("/integrations/hms/sync", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }
  }

  // Export singleton to global window scope
  const apiClient = new CareSphereAPIClient();
  apiClient.resolveDefaultApiUrl = resolveDefaultApiUrl;
  apiClient.normalizeErrorMessage = normalizeErrorMessage;
  window.CareSphereAPI = apiClient;

  // Perform background health check on load
  if (typeof window !== "undefined") {
    window.addEventListener("DOMContentLoaded", () => {
      window.CareSphereAPI.checkHealth(1200).catch(() => {});
    });
  }
})();
