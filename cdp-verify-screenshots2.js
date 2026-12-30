const WebSocket = require("ws");
const fs = require("fs");

const CDP_WS = "ws://localhost:9222/devtools/page/F3FA37BE7C6AECF15E4CEA74A94F3539";
const OUTPUT_FILE = "C:\\Users\\lenovo\\AppData\\Local\\Temp\\kilo\\screenshot-verification2.txt";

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
    expression: (function() {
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
    }).toString(),
    returnByValue: true
  });
  return result.result.value || "";
}

async function checkTextPresent(searchTerms) {
  const text = await getVisibleText();
  const results = {};
  for (const term of searchTerms) {
    results[term] = text.includes(term);
  }
  return { results, textLength: text.length };
}

async function callAppNav(route) {
  const expr = "(function() { if (window.CareSphereAppNav) { window.CareSphereAppNav.navigateTo('" + route + "'); return 'called'; } return 'CareSphereAppNav not available'; })()";
  const result = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  return result.result.value;
}

async function clickSelector(selector) {
  const escaped = selector.replace(/'/g, "\\'");
  const expr = "(function() { const el = document.querySelector('" + escaped + "'); if (el) { el.click(); return true; } return false; })()";
  const result = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  return result.result.value;
}

async function main() {
  await connect();
  const lines = [];

  const viewports = [
    { name: "desktop", vp: { width: 1920, height: 1080, mobile: false } },
    { name: "tablet", vp: { width: 768, height: 1024, mobile: true } },
    { name: "mobile", vp: { width: 390, height: 844, mobile: true } },
  ];

  await setViewport({ width: 1920, height: 1080, mobile: false });
  await navigate("http://localhost:3000/");
  await new Promise(r => setTimeout(r, 3000));

  const navChecks = [
    "Sign In", "Create Account", "Disease Predictor", "Profile & Settings",
    "Bengaluru", "English", "Seven Core Healthcare Services",
    "Home", "Hospitals", "Beds", "Doctors", "Blood Bank", "Medicines", "Ambulance",
    "Medical Records", "Help", "Guest Preview"
  ];

  lines.push("=== LANDING PAGE (all viewports) ===");
  for (const vp of viewports) {
    await setViewport(vp.vp);
    await new Promise(r => setTimeout(r, 1000));
    const { results, textLength } = await checkTextPresent(navChecks);
    lines.push("\n--- " + vp.name + " (" + vp.width + "x" + vp.height + ") ---");
    lines.push("Text length: " + textLength);
    for (const [term, found] of Object.entries(results)) {
      lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
    }
  }

  lines.push("\n=== DISEASE PREDICTOR (via CareSphereAppNav.navigateTo) ===");
  for (const vp of viewports) {
    await setViewport(vp.vp);
    await callAppNav("disease-predictor");
    await new Promise(r => setTimeout(r, 3000));

    const predictChecks = [
      "Disease Prediction Trends", "Engine A", "Engine B", "NOW", "FUTURE",
      "Current detection unavailable", "Possible Range", "80% Cov",
      "Pulse Risk Scale", "Candidate Model Arena", "Horizon", "Prediction Window",
      "Ridge-SARX", "Seasonal-Naive", "Holt-Winters", "Gradient Boosted",
      "Limitations", "FORECAST", "LIVE_DATA", "PUBLIC_DATA",
      "Experimental", "Below Baseline", "IHIP Live Feed", "BLOCKED_EXTERNAL_ACCESS",
      "Current Estimated Activity", "Future Predicted Activity", "NOW: Unavailable",
      "Walk-forward", "calibration", "insufficient"
    ];
    const { results, textLength } = await checkTextPresent(predictChecks);
    lines.push("\n--- " + vp.name + " (" + vp.width + "x" + vp.height + ") ---");
    lines.push("Text length: " + textLength);
    for (const [term, found] of Object.entries(results)) {
      lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
    }
  }

  lines.push("\n=== REGISTRATION WIZARD ===");
  await setViewport({ width: 1920, height: 1080, mobile: false });
  await navigate("http://localhost:3000/");
  await new Promise(r => setTimeout(r, 2000));
  
  await clickSelector("#continueButton");
  await new Promise(r => setTimeout(r, 2000));

  const regChecks = [
    "Step 1", "Step 2", "Step 7", "populationGroup", "gender", "severity",
    "Create Account", "registration", "Skip", "password", "confirm",
    "I am registering as", "Patient", "Parent", "Caregiver"
  ];
  const { results: regResults, textLength: regLen } = await checkTextPresent(regChecks);
  lines.push("\nText length: " + regLen);
  for (const [term, found] of Object.entries(regResults)) {
    lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
  }

  lines.push("\n=== SIGN-IN MODAL ===");
  await clickSelector("#splashSignInBtn");
  await new Promise(r => setTimeout(r, 2000));

  const signinChecks = ["Sign In", "login", "email", "password", "OTP", "forgot"];
  const { results: siResults, textLength: siLen } = await checkTextPresent(signinChecks);
  lines.push("\nText length: " + siLen);
  for (const [term, found] of Object.entries(siResults)) {
    lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
  }

  fs.writeFileSync(OUTPUT_FILE, lines.join('\n'));
  console.log("Verification results written to " + OUTPUT_FILE);

  ws.close();
}

main().catch(err => {
  console.error("Error:", err);
  process.exit(1);
});
