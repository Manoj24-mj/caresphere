const WebSocket = require("ws");
const http = require("http");
const fs = require("fs");
const path = require("path");

const CDP_WS = "ws://localhost:9222/devtools/page/0E7DD728AB625F1130C068C93DC087D8";
const SCREENSHOT_DIR = "C:\\Users\\lenovo\\AppData\\Local\\Temp\\kilo\\screenshots";

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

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
  await send("Network.enable");
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
}

async function navigate(url) {
  await send("Page.navigate", { url });
  await new Promise(r => setTimeout(r, 3000));
}

async function screenshot(name, viewport) {
  if (viewport) {
    await send("Emulation.setDeviceMetricsOverride", viewport);
    await new Promise(r => setTimeout(r, 1000));
  }
  const result = await send("Page.captureScreenshot", { format: "png" });
  const buffer = Buffer.from(result.data, "base64");
  const filePath = path.join(SCREENSHOT_DIR, name + ".png");
  fs.writeFileSync(filePath, buffer);
  console.log("Screenshot saved: " + filePath + " (" + buffer.length + " bytes)");
  if (viewport) {
    await send("Emulation.setDeviceMetricsOverride", { disabled: true });
  }
}

async function getConsoleErrors() {
  const result = await send("Runtime.evaluate", {
    expression: "window.__predictaiConsoleErrors || []",
    returnByValue: true,
  });
  return result.result.value || [];
}

async function getNetworkFailures() {
  const result = await send("Runtime.evaluate", {
    expression: "window.__predictaiNetworkFailures || []",
    returnByValue: true,
  });
  return result.result.value || [];
}

async function main() {
  await connect();

  // Track console errors and network failures
  await send("Runtime.evaluate", {
    expression: `
      window.__predictaiConsoleErrors = [];
      window.__predictaiNetworkFailures = [];
      const origError = console.error.bind(console);
      console.error = (...args) => { window.__predictaiConsoleErrors.push(args.map(a => String(a)).join(" ")); origError(...args); };
      const origFetch = window.fetch;
      window.fetch = async (...args) => {
        try { return await origFetch(...args); }
        catch (e) { window.__predictaiNetworkFailures.push(String(args[0]) + " - " + String(e.message)); throw e; }
      };
    `
  });

  const tests = [
    { name: "landing-desktop", url: "http://localhost:3000/", viewport: { width: 1920, height: 1080, scale: 1, mobile: false } },
    { name: "landing-tablet", url: "http://localhost:3000/", viewport: { width: 768, height: 1024, scale: 1, mobile: true } },
    { name: "landing-mobile", url: "http://localhost:3000/", viewport: { width: 390, height: 844, scale: 1, mobile: true } },
    { name: "predict-desktop", url: "http://localhost:3000/#predict", viewport: { width: 1920, height: 1080, scale: 1, mobile: false } },
    { name: "predict-tablet", url: "http://localhost:3000/#predict", viewport: { width: 768, height: 1024, scale: 1, mobile: true } },
    { name: "predict-mobile", url: "http://localhost:3000/#predict", viewport: { width: 390, height: 844, scale: 1, mobile: true } },
  ];

  for (const t of tests) {
    console.log("\\n=== " + t.name + " ===");
    await navigate(t.url);
    await screenshot(t.name, t.viewport);
    const errors = await getConsoleErrors();
    if (errors.length > 0) {
      console.log("Console errors: " + JSON.stringify(errors.slice(0, 10)));
    }
    const failures = await getNetworkFailures();
    if (failures.length > 0) {
      console.log("Network failures: " + JSON.stringify(failures.slice(0, 10)));
    }
  }

  ws.close();
}

main().catch(err => {
  console.error("Error:", err);
  process.exit(1);
});
