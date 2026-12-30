const WebSocket = require("ws");
const fs = require("fs");
const path = require("path");

const CDP_WS = "ws://localhost:9222/devtools/page/F3FA37BE7C6AECF15E4CEA74A94F3539";
const OUTPUT_FILE = "C:\\Users\\lenovo\\AppData\\Local\\Temp\\kilo\\screenshot-verification.txt";

let ws;
let pendingCommands = new Map();
let commandId = 0;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++commandId;
    pendingCommands.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function onMessage(data) {
  const msg = JSON.parse(data);
  if (msg.id && pendingCommands.has(msg.id)) {
    const { resolve, reject } = pendingCommands.get(msg.id);
    pendingCommands.delete(msg.id);
    if (msg.error) reject(msg.error);
    else resolve(msg.result);
  }
}

async function connect() {
  ws = new WebSocket(CDP_WS);
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
    ws.on("message", onMessage);
  });
  await send("Page.enable");
  await send("Runtime.enable");
}

async function setViewport(vp) {
  await send("Emulation.setDeviceMetricsOverride", {
    width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile || false,
    screenWidth: vp.width, screenHeight: vp.height, scale: 1,
  });
  await new Promise(r => setTimeout(r, 500));
}

async function navigate(url) {
  await send("Page.navigate", { url });
  await new Promise(r => setTimeout(r, 3000));
}

async function getVisibleText() {
  const result = await send("Runtime.evaluate", {
    expression: `
      (function() {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) => {
            const text = node.textContent.trim();
            if (text.length === 0) return NodeFilter.FILTER_REJECT;
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            const style = window.getComputedStyle(parent);
            if (style.display === 'none' || style.visibility === 'hidden') return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          }
        });
        const texts = [];
        let node;
        while (node = walker.nextNode()) {
          texts.push(node.textContent.trim());
        }
        return texts.join(' | ');
      })()
    `,
    returnByValue: true
  });
  return result.result.value || "";
}

async function checkElements(selectors) {
  const results = {};
  for (const [name, selector] of Object.entries(selectors)) {
    try {
      const result = await send("Runtime.evaluate", {
        expression: `
          (function() {
            const el = document.querySelector('${selector}');
            if (!el) return { found: false, text: null };
            const style = window.getComputedStyle(el);
            return {
              found: true,
              text: el.textContent ? el.textContent.trim().slice(0, 200) : null,
              visible: style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null,
              tag: el.tagName
            };
          })()
        `,
        returnByValue: true
      });
      results[name] = result.result.value || { found: false, error: "undefined result" };
    } catch (e) {
      results[name] = { found: false, error: String(e.message) };
    }
  }
  return results;
}

async function main() {
  await connect();
  const lines = [];

  const viewports = [
    { name: "desktop", vp: { width: 1920, height: 1080, mobile: false } },
    { name: "tablet", vp: { width: 768, height: 1024, mobile: true } },
    { name: "mobile", vp: { width: 390, height: 844, mobile: true } },
  ];

  const routes = [
    { key: "landing", url: "http://localhost:3000/" },
    { key: "predict", url: "http://localhost:3000/#predict" },
    { key: "doctor-predict", url: "http://localhost:3000/#doctor-predictor" },
    { key: "admin-predict", url: "http://localhost:3000/#admin-predictor" },
    { key: "profile", url: "http://localhost:3000/#profile" },
    { key: "emergency-access", url: "http://localhost:3000/#emergency-access" },
  ];

  const uiChecks = {
    "landing-heading": "h1, .predictai-main-heading, [aria-label*='landing']",
    "sign-in-btn": "#splashSignInBtn, [data-action='open-signin'], [id*='signin']",
    "create-account-btn": "#continueButton, [data-action*='create-account'], [id*='create']",
    "skip-btn": "[data-action='demo-skip-step'], [aria-label*='Skip']",
    "predict-heading": "[aria-label='Disease Prediction Trends'], .predictai-main-heading",
    "now-unavailable": "Current detection unavailable",
    "now-available": "NOW: ~",
    "future-heading": "Future Disease Prediction",
    "model-arena": "Candidate Model Arena|Technical Model Arena",
    "pulse-scale": "Pulse Risk Scale|Regional Disease Pulse",
    "horizon-selector": "Prediction Window|Next 7 days|Next 14 days|Next 2 years",
    "calibration-coverage": "80% Cov|calibration",
    "interval-warning": "not a guaranteed|Possible Range|uncertainty",
    "ihip-blocked": "IHIP Live Feed|BLOCKED_EXTERNAL_ACCESS",
    "live-vs-forecast": "LIVE_DATA|FORECAST|PUBLIC_DATA",
    "experimental-tag": "Experimental|Below Baseline",
    "insufficient-data": "insufficient|No regional disease",
    "role-nav": "Disease Predictor|Predictor|Patient|Doctor|Admin",
    "registration-wizard": "12-step|Step 1|Step 2|Step 7|registration",
    "password-visibility": "show/hide|visibility|password-toggle",
    "forgot-password": "Forgot|reset password",
    "data-tag-badge": "LIVE_DATA|FORECAST|PUBLIC_DATA",
    "limitations": "Limitations",
  };

  for (const route of routes) {
    for (const vp of viewports) {
      const label = `${route.key}-${vp.name}`;
      lines.push(`\n${'='.repeat(60)}`);
      lines.push(`VIEWPORT: ${label}`);
      lines.push(`URL: ${route.url}`);
      lines.push(`${'='.repeat(60)}`);

      await setViewport(vp.vp);
      await navigate(route.url);

      const visibleText = await getVisibleText();
      lines.push(`\n--- Visible Text (first 2000 chars) ---`);
      lines.push(visibleText.slice(0, 2000));

      const elements = await checkElements(uiChecks);
      lines.push(`\n--- UI Element Checks ---`);
      for (const [checkName, result] of Object.entries(elements)) {
        if (!result) {
          lines.push(`  ${checkName}: ERROR - no result`);
          continue;
        }
        lines.push(`  ${checkName}: found=${result.found}, visible=${result.visible}, text="${result.text || 'N/A'}"`);
      }
    }
  }

  // Check registration wizard by clicking Create Account
  lines.push(`\n${'='.repeat(60)}`);
  lines.push(`REGISTRATION WIZARD CHECK`);
  lines.push(`${'='.repeat(60)}`);
  await setViewport({ width: 1920, height: 1080, mobile: false });
  await navigate("http://localhost:3000/");
  await new Promise(r => setTimeout(r, 2000));
  
  // Click Create Account
  await send("Runtime.evaluate", {
    expression: `document.querySelector('#continueButton')?.click() || document.querySelector('[data-action*="create"]')?.click() || false`,
    returnByValue: true
  });
  await new Promise(r => setTimeout(r, 2000));

  const regText = await getVisibleText();
  lines.push(`\n--- Registration Wizard Text ---`);
  lines.push(regText.slice(0, 2000));

  const regElements = await checkElements({
    "wizard-steps": "Step 1|Step 2|Step 7|populationGroup|gender|severity",
    "skip-step2": "[aria-label*='Skip Step 2']|demo-skip-step",
    "password-controls": "password|confirm|show/hide|visibility"
  });
  lines.push(`\n--- Registration Element Checks ---`);
  for (const [checkName, result] of Object.entries(regElements)) {
    lines.push(`  ${checkName}: found=${result.found}, visible=${result.visible}, text="${result.text || 'N/A'}"`);
  }

  fs.writeFileSync(OUTPUT_FILE, lines.join('\n'));
  console.log(`Verification results written to ${OUTPUT_FILE}`);

  ws.close();
}

main().catch(err => {
  console.error("Error:", err);
  process.exit(1);
});
