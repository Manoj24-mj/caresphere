const WebSocket = require("ws");
const fs = require("fs");

const CDP_WS = "ws://localhost:9222/devtools/page/F3FA37BE7C6AECF15E4CEA74A94F3539";
const OUTPUT_FILE = "C:\\Users\\lenovo\\AppData\\Local\\Temp\\kilo\\screenshot-verification3.txt";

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

async function evaluate(expr) {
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

  // Simple innerText check
  const innerText = await evaluate("document.body.innerText || ''");
  lines.push("=== LANDING PAGE innerText (first 3000 chars) ===");
  lines.push(innerText.slice(0, 3000));

  // Check key terms
  const navChecks = ["Sign In", "Create Account", "Disease Predictor", "Profile & Settings", "Bengaluru", "English"];
  lines.push("\n=== LANDING PAGE TERM CHECKS ===");
  for (const term of navChecks) {
    const found = await evaluate("document.body.innerText.includes('" + term.replace(/'/g, "\\'") + "')");
    lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
  }

  // Navigate to disease predictor
  lines.push("\n=== DISEASE PREDICTOR ===");
  const navResult = await evaluate("(function() { if (window.CareSphereAppNav) { window.CareSphereAppNav.navigateTo('disease-predictor'); return 'called'; } return 'not available'; })()");
  lines.push("Navigation result: " + navResult);
  await new Promise(r => setTimeout(r, 3000));

  const predInnerText = await evaluate("document.body.innerText || ''");
  lines.push("\nPredictAI innerText (first 3000 chars):");
  lines.push(predInnerText.slice(0, 3000));

  const predChecks = ["Disease Prediction Trends", "Engine A", "Engine B", "NOW", "FUTURE", "Current detection unavailable", "Possible Range", "Pulse Risk Scale", "Candidate Model Arena", "Horizon", "Limitations", "FORECAST", "LIVE_DATA", "PUBLIC_DATA", "Experimental", "Below Baseline", "IHIP Live Feed", "BLOCKED_EXTERNAL_ACCESS", "Current Estimated Activity", "Future Predicted Activity", "NOW: Unavailable", "Walk-forward", "calibration", "insufficient"];
  lines.push("\n=== PREDICTAI TERM CHECKS ===");
  for (const term of predChecks) {
    const found = await evaluate("document.body.innerText.includes('" + term.replace(/'/g, "\\'") + "')");
    lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
  }

  // Registration wizard
  lines.push("\n=== REGISTRATION WIZARD ===");
  await navigate("http://localhost:3000/");
  await new Promise(r => setTimeout(r, 2000));
  const clickResult = await evaluate("document.querySelector('#continueButton')?.click() || false");
  lines.push("Click continue button: " + clickResult);
  await new Promise(r => setTimeout(r, 2000));

  const regInnerText = await evaluate("document.body.innerText || ''");
  lines.push("\nRegistration innerText (first 2000 chars):");
  lines.push(regInnerText.slice(0, 2000));

  const regChecks = ["Step 1", "Step 2", "Step 7", "populationGroup", "gender", "severity", "I am registering as", "Patient", "Parent", "Caregiver", "Skip"];
  lines.push("\n=== REGISTRATION TERM CHECKS ===");
  for (const term of regChecks) {
    const found = await evaluate("document.body.innerText.includes('" + term.replace(/'/g, "\\'") + "')");
    lines.push('  "' + term + '": ' + (found ? "FOUND" : "MISSING"));
  }

  // Sign-in modal
  lines.push("\n=== SIGN-IN MODAL ===");
  const clickResult2 = await evaluate("document.querySelector('#splashSignInBtn')?.click() || false");
  lines.push("Click sign-in button: " + clickResult2);
  await new Promise(r => setTimeout(r, 2000));

  const siInnerText = await evaluate("document.body.innerText || ''");
  lines.push("\nSign-in innerText (first 2000 chars):");
  lines.push(siInnerText.slice(0, 2000));

  const siChecks = ["Sign In", "email", "password", "OTP", "forgot"];
  lines.push("\n=== SIGN-IN TERM CHECKS ===");
  for (const term of siChecks) {
    const found = await evaluate("document.body.innerText.includes('" + term.replace(/'/g, "\\'") + "')");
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
