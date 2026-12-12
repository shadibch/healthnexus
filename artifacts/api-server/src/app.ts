import express, { type Express } from "express";
import cors from "cors";
import session from "express-session";
import cookieParser from "cookie-parser";
import path from "node:path";
import { existsSync } from "node:fs";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { attachSessionUser } from "./lib/session";
import { tenantMiddleware } from "./lib/tenant";
import { whatsappIntegrationAuth } from "./lib/whatsapp-auth";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  }),
);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

const sessionSecret = process.env.SESSION_SECRET ?? "healthnexus-dev-session-secret";

// Honor X-Forwarded-* headers when behind a reverse proxy so secure:"auto"
// only marks the session cookie Secure when the request is actually HTTPS.
app.set("trust proxy", 1);

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
);

// Lightweight health probe for uptime monitors (keeps the Render free tier
// instance warm and avoids cold-start delays on the first real request).
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, ts: new Date().toISOString() });
});

// Public client config — exposes only safe, public-facing keys.
app.get("/api/client-config", (_req, res) => {
  res.json({ vapiPublicKey: process.env.VAPI_PUBLIC_KEY ?? "" });
});

app.use("/api", attachSessionUser);
app.use("/api/whatsapp", whatsappIntegrationAuth);
app.use("/api/voice", whatsappIntegrationAuth);
app.use("/api", tenantMiddleware);
app.use("/api", router);

// Serve the compiled client (SPA) when a build is present
const staticDir = process.env.STATIC_DIR ?? path.join(__dirname, "public");
if (existsSync(staticDir)) {
  app.use(express.static(staticDir));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

export default app;
