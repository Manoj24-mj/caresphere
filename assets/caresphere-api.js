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

  class CareSphereAPIClient {
    constructor() {
      this.baseURL = resolveDefaultApiUrl();
      this.isOnline = false;
      this.lastHealthCheck = null;
      this.activeNode = "bengaluru";
      this.listeners = new Set();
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
        return sessionStorage.getItem(TOKEN_KEY) || null;
      } catch {
        return null;
      }
    }

    setToken(token) {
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
    }

    getUser() {
      try {
        const raw = sessionStorage.getItem(USER_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    }

    setUser(user) {
      try {
        if (user) {
          sessionStorage.setItem(USER_KEY, JSON.stringify(user));
        } else {
          sessionStorage.removeItem(USER_KEY);
        }
      } catch (err) {
        console.warn("Storage warning:", err);
      }
    }

    clearSession() {
      try {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(USER_KEY);
        localStorage.removeItem(TOKEN_KEY);
      } catch (err) {
        console.warn("Storage warning:", err);
      }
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
        this._notify(false, { error: err.message });
        return { online: false, error: err.message };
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
          const errMsg = json?.error || json?.message || `Request failed with status ${res.status}`;
          return {
            success: false,
            status: res.status,
            error: errMsg,
            data: json?.data || null
          };
        }

        return {
          success: true,
          status: res.status,
          data: json?.data !== undefined ? json.data : json,
          message: json?.message || "Success"
        };
      } catch (err) {
        return {
          success: false,
          offline: true,
          error: `Network connection failed: ${err.message}`,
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
            error: json?.message || json?.error || `Download failed with status ${res.status}`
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
          error: `Network connection failed: ${err.message}`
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
        this.setToken(res.data.token);
        if (res.data.user) {
          this.setUser(res.data.user);
        }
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
        this.setToken(res.data.token);
        if (res.data.user) {
          this.setUser(res.data.user);
        }
      }
      return res;
    }

    async getMe() {
      return this.request("/auth/me");
    }

    async logout() {
      const token = this.getToken();
      if (token) {
        await this.request("/auth/logout", { method: "POST" }).catch(() => {});
      }
      this.clearSession();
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
  window.CareSphereAPI = apiClient;

  // Perform background health check on load
  if (typeof window !== "undefined") {
    window.addEventListener("DOMContentLoaded", () => {
      window.CareSphereAPI.checkHealth(1200).catch(() => {});
    });
  }
})();
