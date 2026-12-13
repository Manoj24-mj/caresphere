const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const routes = require("./routes");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");
const { validateJwtConfig } = require("./config/jwt");
const { validateEncryptionConfig } = require("./config/encryption");

// Fail fast if JWT or production document encryption configuration is missing or weak
validateJwtConfig();
validateEncryptionConfig();

const app = express();
app.disable("x-powered-by");

if (process.env.TRUST_PROXY === "1" || process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

const isProduction = String(process.env.NODE_ENV || "").toLowerCase() === "production";

if (isProduction && String(process.env.ENFORCE_HTTPS || "").toLowerCase() === "true") {
  app.use((req, res, next) => {
    if (req.secure || req.headers["x-forwarded-proto"] === "https") {
      return next();
    }
    if (req.path.startsWith("/api")) {
      return res.status(403).json({
        success: false,
        message: "HTTPS is required in production."
      });
    }
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  });
}

// Build strict CORS allowlist from CLIENT_URL plus local dev origins only in non-production
const configuredOrigins = String(process.env.CLIENT_URL || "")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean);

const devOrigins = isProduction
  ? []
  : [
      "http://localhost:5500",
      "http://127.0.0.1:5500",
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:5000",
      "http://127.0.0.1:5000"
    ];

const allowedOrigins = Array.from(new Set([...configuredOrigins, ...devOrigins]));

const serveFrontend = String(process.env.SERVE_FRONTEND || "").toLowerCase() === "true";

function computeInlineScriptCspHashes(frontendRoot) {
  const hashes = new Set();
  const candidates = ["index.html", "onboarding.html", "logo-animation.html"];
  const featuresDir = path.join(frontendRoot, "features");
  if (fs.existsSync(featuresDir)) {
    for (const entry of fs.readdirSync(featuresDir)) {
      if (entry.toLowerCase().endsWith(".html")) {
        candidates.push(path.join("features", entry));
      }
    }
  }
  for (const relPath of candidates) {
    const absPath = path.join(frontendRoot, relPath);
    if (!fs.existsSync(absPath)) continue;
    const html = fs.readFileSync(absPath, "utf8");
    const regex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = regex.exec(html)) !== null) {
      if (!/\bsrc\s*=/i.test(match[1] || "") && match[2] && match[2].trim().length > 0) {
        const digest = crypto.createHash("sha256").update(match[2], "utf8").digest("base64");
        hashes.add(`'sha256-${digest}'`);
      }
    }
  }
  return Array.from(hashes);
}

const frontendRootDir = path.resolve(__dirname, "..", "..");
const frontendScriptHashes = serveFrontend ? computeInlineScriptCspHashes(frontendRootDir) : [];

// Security Headers with explicit Content Security Policy
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...frontendScriptHashes],
      styleSrc: serveFrontend
        ? ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]
        : ["'self'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", ...allowedOrigins],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"]
    }
  },
  frameguard: { action: "deny" },
  hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
  referrerPolicy: { policy: "strict-origin-when-cross-origin" }
}));

// Explicit Origin Rejection before CORS headers are reflected
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) {
    return res.status(403).json({
      success: false,
      message: "Origin not allowed by CareSphere CORS policy."
    });
  }
  return next();
});

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) {
      return callback(null, true);
    }
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Tracking-Token"],
  credentials: true
}));

// Request Logging (redacts query strings to avoid leaking search/tracking tokens in server logs)
if (process.env.NODE_ENV !== "test") {
  morgan.token("safe-url", req => String(req.originalUrl || req.url || "").split("?")[0]);
  app.use(morgan(":method :safe-url :status :res[content-length] - :response-time ms"));
}

// Body Parsing (preserve exact rawBody for signed webhook HMAC verification)
app.use(express.json({
  limit: "10mb",
  verify: (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.includes("/integrations/webhooks/")) {
      req.rawBody = buf.toString("utf8");
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Root welcome
app.get("/", (req, res) => {
  res.json({
    platform: "CareSphere",
    tagline: "AI-Powered, City-Based Integrated Government Healthcare Resource Management and Assistance Platform",
    docs: "/api/health",
    activeNode: "Bengaluru",
    version: "1.0.0"
  });
});

// API Routes
app.use("/api", routes);

// Optional single-origin static SPA serving when SERVE_FRONTEND=true (never exposes backend/, dotfiles, or .env)
if (serveFrontend) {
  const frontendRoot = frontendRootDir;
  const publicOptions = { dotfiles: "deny", maxAge: isProduction ? "1h" : 0 };
  app.use(
    "/assets",
    (req, res, next) => (req.path.toLowerCase().endsWith(".test.js") ? res.status(404).end() : next()),
    express.static(path.join(frontendRoot, "assets"), publicOptions)
  );
  app.use("/features", express.static(path.join(frontendRoot, "features"), publicOptions));
  app.get(["/index.html", "/onboarding.html", "/logo-animation.html"], (req, res) => {
    const file = req.path.replace(/^\//, "");
    res.sendFile(path.join(frontendRoot, file));
  });
}

// Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

app.allowedOrigins = allowedOrigins;

module.exports = app;
