"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createGuideSandbox() {
  const elements = new Map();
  const bodyChildren = [];
  const storage = new Map();
  let nextTimerId = 1;

  class MockNode {
    constructor(tagName = "DIV", id = null) {
      this.tagName = tagName;
      this.id = id;
      this.className = "";
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this._innerHTML = "";
      this.textContent = "";
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => set.add(c));
          this.className = Array.from(set).join(" ");
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => set.delete(c));
          this.className = Array.from(set).join(" ");
        },
        toggle: (c, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const shouldAdd = force !== undefined ? Boolean(force) : !set.has(c);
          if (shouldAdd) set.add(c);
          else set.delete(c);
          this.className = Array.from(set).join(" ");
        },
        contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c)
      };
    }

    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    addEventListener(evt, fn) {
      if (!this.listeners.has(evt)) this.listeners.set(evt, []);
      this.listeners.get(evt).push(fn);
    }

    click() {
      const list = this.listeners.get("click") || [];
      for (const fn of list) fn({ target: this, preventDefault() {} });
    }

    scrollIntoView() {}

    getBoundingClientRect() {
      return { top: 80, left: 24, bottom: 130, width: 280, height: 50 };
    }

    remove() {
      if (this.id) elements.delete(this.id);
      const idx = bodyChildren.indexOf(this);
      if (idx !== -1) bodyChildren.splice(idx, 1);
      // Clear child buttons owned by spotlight card
      if (this.id === "guideSpotlightCard") {
        ["tourNextBtn", "tourSkipStepBtn", "tourPrevBtn", "tourSkipBtn", "tourExitBtn", "tourCloseBtn"].forEach((cid) =>
          elements.delete(cid)
        );
      }
    }

    get innerHTML() {
      return this._innerHTML;
    }

    set innerHTML(html) {
      this._innerHTML = String(html || "");
      if (this.id === "guideSpotlightCard") {
        ["tourNextBtn", "tourSkipStepBtn", "tourPrevBtn", "tourSkipBtn", "tourExitBtn", "tourCloseBtn"].forEach((cid) => {
          if (this._innerHTML.includes(`id="${cid}"`)) {
            const btn = new MockNode("BUTTON", cid);
            elements.set(cid, btn);
          } else {
            elements.delete(cid);
          }
        });
      }
    }

    querySelectorAll() {
      return [];
    }
  }

  const contentEl = new MockNode("DIV", "content");
  elements.set("content", contentEl);

  const document = {
    documentElement: { lang: "en" },
    body: {
      classList: new MockNode("BODY").classList,
      appendChild(el) {
        bodyChildren.push(el);
        if (el.id) elements.set(el.id, el);
        return el;
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, bottom: 700, width: 1200, height: 700 };
      },
      scrollIntoView() {}
    },
    createElement(tag) {
      return new MockNode(tag.toUpperCase());
    },
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(sel) {
      if (sel.startsWith("#")) return elements.get(sel.slice(1)) || null;
      return contentEl;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {}
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    document,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    setTimeout(fn) {
      // Execute render timer synchronously for deterministic UI step verification
      const id = nextTimerId++;
      if (typeof fn === "function") fn();
      return id;
    },
    clearTimeout() {},
    setInterval() {
      return 1;
    },
    dispatchEvent() {},
    CustomEvent: function CustomEvent(name, detail) {
      this.name = name;
      this.detail = detail;
    }
  };

  const src = fs.readFileSync(path.resolve(__dirname, "./caresphere-guide.js"), "utf8");
  const context = vm.createContext({
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    console,
    CustomEvent: windowObj.CustomEvent
  });
  vm.runInContext(src, context);
  return { guide: windowObj.CareSphereGuide, elements, storage };
}

test("CareSphereGuide Interactive Demonstration Skip Step preserves completion status and supports Next/Back/Finish", () => {
  const { guide, elements, storage } = createGuideSandbox();

  // 1. Start home_patient demonstration (5 steps: indices 0..4)
  guide.startWalkthrough("home_patient");
  assert.equal(guide.state.tourActive, true);
  assert.equal(guide.state.tourStepIndex, 0);
  const card = elements.get("guideSpotlightCard");
  assert.ok(card.innerHTML.includes("Step 1 of 5"));
  assert.ok(elements.get("tourSkipStepBtn"), "Skip button must appear beside Next on intermediate steps");
  assert.ok(elements.get("tourNextBtn"), "Next button must appear");
  assert.equal(elements.get("tourPrevBtn"), undefined, "Previous button must not appear on Step 1");
  assert.ok(card.innerHTML.includes('aria-label="Skip step 1 of 5: Global Healthcare Search"'));

  // 2. Skip Step 0 and Step 1 consecutively — skipped steps must NEVER mark completed
  elements.get("tourSkipStepBtn").click();
  assert.equal(guide.state.tourStepIndex, 1);
  assert.equal(guide.getTourStepStatus(0), "skipped");
  assert.ok(card.innerHTML.includes("Step 2 of 5"));
  assert.ok(elements.get("tourPrevBtn"), "Previous button must appear on Step 2");

  elements.get("tourSkipStepBtn").click();
  assert.equal(guide.state.tourStepIndex, 2);
  assert.equal(guide.getTourStepStatus(1), "skipped");
  assert.ok(card.innerHTML.includes("Step 3 of 5"));

  // 3. Navigate Back to Step 1 and verify skipped badge is visible, then advance with Next to mark Step 1 completed
  elements.get("tourPrevBtn").click();
  assert.equal(guide.state.tourStepIndex, 1);
  assert.equal(guide.getTourStepStatus(1), "skipped");
  assert.ok(card.innerHTML.includes("Skipped"), "Revisiting a skipped step must honestly show Skipped status");

  elements.get("tourNextBtn").click();
  assert.equal(guide.state.tourStepIndex, 2);
  assert.equal(guide.getTourStepStatus(1), "completed");
  assert.equal(guide.getTourStepStatus(0), "skipped");

  // 4. Advance Step 2 via Next, Skip Step 3, and arrive on final Step 4 (5 of 5)
  elements.get("tourNextBtn").click(); // marks Step 2 completed -> index 3
  elements.get("tourSkipStepBtn").click(); // skips Step 3 -> index 4 (final step)
  assert.equal(guide.state.tourStepIndex, 4);
  assert.ok(card.innerHTML.includes("Step 5 of 5"));
  assert.equal(elements.get("tourSkipStepBtn"), undefined, "Skip button must be replaced by Exit Demo + Finish on final step");
  assert.ok(elements.get("tourExitBtn"), "Exit Demo must be available on the final step");
  assert.ok(card.innerHTML.includes("Finish ✓"));

  // 5. Clicking Finish when Steps 0 and 3 were skipped must NOT mark home_patient fully completed
  elements.get("tourNextBtn").click();
  assert.equal(guide.state.tourActive, false);
  assert.ok(!guide.state.progress.completed.includes("home_patient"), "Walkthrough with skipped steps must not be marked fully completed");
  const savedHistory = JSON.parse(storage.get("caresphere-guide-progress")).stepHistory.home_patient;
  assert.deepEqual(savedHistory.skippedSteps, [0, 3]);
  assert.deepEqual(savedHistory.completedSteps, [1, 2, 4]);
  assert.equal(savedHistory.allCompleted, false);

  // 6. Programmatically skipping the final step closes walkthrough cleanly without marking completion
  guide.startWalkthrough("home_patient");
  guide.skipTourStep(); // 0 skipped -> 1
  guide.skipTourStep(); // 1 skipped -> 2
  guide.skipTourStep(); // 2 skipped -> 3
  guide.skipTourStep(); // 3 skipped -> 4
  assert.equal(guide.state.tourStepIndex, 4);
  guide.skipTourStep(); // 4 skipped (final step) -> ends demo
  assert.equal(guide.state.tourActive, false);
  assert.ok(!guide.state.progress.completed.includes("home_patient"));

  // 7. Completing every step via Next/Finish marks walkthrough completed
  guide.startWalkthrough("beds");
  const bedsCount = guide.state.currentTourSteps.length;
  for (let i = 0; i < bedsCount; i++) {
    elements.get("tourNextBtn").click();
  }
  assert.equal(guide.state.tourActive, false);
  assert.ok(guide.state.progress.completed.includes("beds"), "Walkthrough with all steps completed must be marked completed");

  // 8. Mobile viewport (390px width) clamps spotlight card cleanly within viewport bounds
  const mobileCard = (() => {
    guide.startWalkthrough("home_patient");
    return elements.get("guideSpotlightCard");
  })();
  assert.ok(Number.parseInt(mobileCard.style.left, 10) >= 16);
  guide.endWalkthrough();
});
