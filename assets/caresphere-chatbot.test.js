const { test, describe, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

class MockElement {
  constructor(tagName, id = "") {
    this.tagName = String(tagName || "DIV").toUpperCase();
    this.id = id;
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.placeholder = "";
    this.title = "";
    this._innerHTML = "";
    this._textContent = "";
    this.listeners = new Map();
    this.focused = false;
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (n, force) => {
        if (force === undefined) {
          if (classes.has(n)) classes.delete(n);
          else classes.add(n);
        } else if (force) classes.add(n);
        else classes.delete(n);
      },
      contains: (n) => classes.has(n)
    };
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "id") this.id = String(v);
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }
  hasAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k);
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(c => c !== this);
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(evt) {
    const list = this.listeners.get(evt.type) || [];
    for (const fn of list) fn(evt);
  }
  click() {
    this.dispatchEvent({ type: "click", target: this, preventDefault() {} });
  }
  focus() {
    this.focused = true;
    global.document.activeElement = this;
  }
  closest(sel) {
    if (sel.startsWith("[data-chat-quick]") && this.dataset.chatQuick) return this;
    if (sel.startsWith("[data-chat-suggest]") && this.dataset.chatSuggest) return this;
    if (sel.startsWith("[data-chat-nav]") && this.dataset.chatNav) return this;
    return null;
  }
  set innerHTML(val) {
    this._innerHTML = String(val);
    this.children = [];
    // Parse id attributes so getElementById finds mounted shell controls cleanly
    const idRegex = /id="([^"]+)"/g;
    let m;
    while ((m = idRegex.exec(this._innerHTML))) {
      const child = new MockElement(m[1].includes("Input") ? "INPUT" : m[1].includes("Btn") ? "BUTTON" : "DIV", m[1]);
      this.appendChild(child);
    }
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set textContent(v) {
    this._textContent = String(v ?? "");
  }
  get textContent() {
    return this._textContent || this._innerHTML;
  }
}

function findById(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  for (const child of root.children || []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

describe("CareSphere Floating AI Chatbot & Help Center Coordination", () => {
  afterEach(() => {
    global.window?.CareSphereChatbot?.destroy?.();
  });

  function setupEnvironment({ online = true, chatResponse = null, drawerOpen = false } = {}) {
    const body = new MockElement("BODY");
    const brandExperience = new MockElement("SECTION", "brandExperience");
    brandExperience.hidden = true;
    brandExperience.setAttribute("aria-hidden", "true");
    const onboarding = new MockElement("SECTION", "onboarding");
    const careApp = new MockElement("DIV", "careApp");
    careApp.setAttribute("aria-hidden", "false");
    body.appendChild(brandExperience);
    body.appendChild(onboarding);
    body.appendChild(careApp);

    const docListeners = new Map();
    const winListeners = new Map();
    const statusListeners = new Set();

    global.document = {
      documentElement: { lang: "en", dataset: {} },
      body,
      activeElement: body,
      createElement: (tag) => new MockElement(tag),
      getElementById: (id) => findById(body, id),
      querySelector: () => null,
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        if (docListeners.has(t)) {
          docListeners.set(t, docListeners.get(t).filter(f => f !== fn));
        }
      },
      dispatchEvent: (evt) => {
        (docListeners.get(evt.type) || []).forEach(fn => fn(evt));
      }
    };

    const navCalls = [];
    global.window = {
      innerWidth: 1280,
      document: global.document,
      requestAnimationFrame: (cb) => cb(),
      setTimeout: (cb) => {
        cb();
        return 1;
      },
      clearTimeout: () => {},
      matchMedia: () => ({ matches: false }),
      addEventListener: (t, fn) => {
        if (!winListeners.has(t)) winListeners.set(t, []);
        winListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        if (winListeners.has(t)) {
          winListeners.set(t, winListeners.get(t).filter(f => f !== fn));
        }
      },
      CareSphereAPI: {
        isOnline: online,
        onStatusChange(fn) {
          statusListeners.add(fn);
          fn(this.isOnline);
          return () => statusListeners.delete(fn);
        },
        async sendChatQuery(payload) {
          if (typeof chatResponse === "function") return chatResponse(payload);
          return (
            chatResponse || {
              success: true,
              data: {
                reply: `Verified result for ${payload.quickAction || payload.message}`,
                items: [{ title: "District General Hospital", meta: "18/50 General beds" }],
                suggestedRoute: payload.quickAction || "beds",
                actionLabel: "Open Service"
              }
            }
          );
        }
      },
      CareSphereAppNav: {
        getActiveCityId: () => "bengaluru",
        navigateTo: (route) => navCalls.push(route),
        openSOS: () => navCalls.push("sos")
      },
      CareSphereGuide: {
        state: { drawerOpen },
        closeDrawerCalled: false,
        closeDrawer() {
          this.state.drawerOpen = false;
          this.closeDrawerCalled = true;
        },
        openDrawer() {
          this.state.drawerOpen = true;
        }
      }
    };

    // Load chatbot script fresh
    delete require.cache[require.resolve("./caresphere-chatbot.js")];
    require("./caresphere-chatbot.js");

    return {
      chatbot: global.window.CareSphereChatbot,
      body,
      brandExperience,
      onboarding,
      careApp,
      navCalls,
      statusListeners
    };
  }

  test("Launcher mounts cleanly without duplicate legacy Help button and hides during splash/onboarding", () => {
    const env = setupEnvironment();
    // Simulate stale legacy trigger existing before init
    const legacy = new MockElement("BUTTON", "floatingGuideAssistant");
    env.body.appendChild(legacy);

    env.chatbot.init();
    assert.equal(global.document.getElementById("floatingGuideAssistant"), null, "Legacy duplicate launcher must be removed");
    const launcher = global.document.getElementById("careSphereChatLauncher");
    assert.ok(launcher);
    assert.equal(launcher.style.display, "inline-flex");
    assert.equal(launcher.dataset.tooltip, "Chat with CareSphere AI");
    assert.equal(global.document.getElementById("csChatLauncherLabel").textContent, "Ask CareSphere");
    assert.equal(global.document.getElementById("csChatUnreadDot").hidden, true, "Unread dot stays hidden with no real notification");

    // When onboarding opens, launcher hides cleanly
    env.onboarding.classList.add("is-open");
    env.careApp.setAttribute("aria-hidden", "true");
    env.chatbot.updateVisibility();
    assert.equal(launcher.style.display, "none");

    // Returning to dashboard restores launcher visibility
    env.onboarding.classList.remove("is-open");
    env.careApp.setAttribute("aria-hidden", "false");
    env.chatbot.updateVisibility();
    assert.equal(launcher.style.display, "inline-flex");
  });

  test("Open, minimize, reopen preserve messages and close Help Center drawer without collision", () => {
    const env = setupEnvironment({ drawerOpen: true });
    env.chatbot.init();

    env.chatbot.open();
    assert.equal(env.chatbot.isOpen(), true);
    assert.equal(global.window.CareSphereGuide.closeDrawerCalled, true, "Opening chat closes open Help Center drawer cleanly");
    const panel = global.document.getElementById("careSphereChatPanel");
    assert.equal(panel.hidden, false);

    // Quick actions & Welcome rendered
    const chipsHtml = global.document.getElementById("csChatQuickChips").innerHTML;
    for (const label of [
      "Find Nearby Hospitals",
      "Check Bed Availability",
      "Find Doctors",
      "Check Medicines",
      "Blood Availability",
      "Ambulance Assistance"
    ]) {
      assert.ok(chipsHtml.includes(label), `Missing quick action chip: ${label}`);
    }

    // Escape closes chat and restores focus to launcher
    global.document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} });
    assert.equal(env.chatbot.isOpen(), false);
    assert.equal(panel.hidden, true);
    assert.equal(global.document.getElementById("careSphereChatLauncher").focused, true);

    // Reopen preserves messages
    env.chatbot.open();
    assert.equal(env.chatbot.state.messages.length, 1);
  });

  test("Mobile viewport toggles background scroll lock and releases it on close", () => {
    const env = setupEnvironment();
    global.window.innerWidth = 390;
    env.chatbot.init();
    env.chatbot.open();
    assert.equal(env.body.classList.contains("cs-chat-mobile-open"), true);

    env.chatbot.minimize();
    assert.equal(env.body.classList.contains("cs-chat-mobile-open"), false);
  });

  test("Online grounded responses & honest offline/failure handling never fake live availability", async () => {
    const env = setupEnvironment({
      online: true,
      chatResponse: async () => ({
        success: false,
        offline: true,
        error: "Service unavailable"
      })
    });
    env.chatbot.init();
    env.chatbot.open();
    assert.equal(global.document.getElementById("csChatStatusText").textContent, "Connected · Live Registry");

    await env.chatbot.triggerQuickAction("beds");
    assert.equal(env.chatbot.state.isOnline, false);
    assert.equal(global.document.getElementById("csChatStatusText").textContent, "Offline · Local Guide");
    const lastReply = env.chatbot.state.messages[env.chatbot.state.messages.length - 1];
    assert.equal(lastReply.suggestedRoute, "beds");
    assert.ok(lastReply.text.includes("cannot be confirmed") || lastReply.text.includes("unavailable"));
  });

  test("Topbar cleanup removed standalone API status & language dropdown from header", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    const localizationJs = fs.readFileSync(path.resolve(__dirname, "../assets/localization.js"), "utf8");
    const topbarMatch = html.match(/<header class="topbar">([\s\S]*?)<\/header>/);
    assert.ok(topbarMatch, "Topbar markup must exist");
    assert.equal(topbarMatch[1].includes('id="apiStatusBadge"'), false, "Topbar must no longer contain apiStatusBadge");
    assert.equal(topbarMatch[1].includes('data-language'), false, "Topbar must no longer contain language dropdown");
    assert.equal(localizationJs.includes('document.createElement("select")'), false, "localization.js must not inject extra header language dropdowns");
    assert.ok(html.includes("caresphere-chatbot.css"));
    assert.ok(html.includes("caresphere-chatbot.js"));
  });

  test("Final integration removes medical record sessionStorage, wires Profile & Settings mobile nav, and themes onboarding", () => {
    const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../assets/caresphere-theme.css"), "utf8");

    assert.equal(
      html.includes('sessionStorage.setItem("caresphere-medical-records"'),
      false,
      "Private medical records must never be persisted to sessionStorage"
    );
    assert.equal(
      html.includes('sessionStorage.getItem("caresphere-medical-records"'),
      false,
      "Medical records must never be read back from sessionStorage"
    );
    assert.ok(html.includes("let memoryMedicalRecordsCache = null;"));
    assert.ok(html.includes('"Profile & Settings"'));
    assert.ok(html.includes('id="bookAppointmentForm"'));
    assert.ok(html.includes('No live 108/112 dispatch was triggered'));
    assert.equal(html.includes('Database-Backed ${entityLabel}:'), false);
    assert.equal(html.includes('Live Registry API'), false);
    assert.ok(themeCss.includes('html[data-theme="dark"] .consent-item'));
    assert.ok(themeCss.includes('html[data-theme="dark"] .mobile-nav'));
    assert.ok(themeCss.includes('html[data-theme="dark"] .live-freshness'));
  });
});
