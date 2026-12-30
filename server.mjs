import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const rateWindowMs = 60 * 60 * 1000;
const rateLimit = 5;
const recentSubmissions = new Map();

async function loadLocalEnv() {
  try {
    const source = await readFile(path.join(root, ".env"), "utf8");
    for (const line of source.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!match || match[1].startsWith("#") || process.env[match[1]]) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[match[1]] = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: https://thumb.wikimedia.org; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
}

function sendJson(res, status, value) {
  securityHeaders(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

function looksLikeEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function canonicalFor(req, route) {
  const configured = process.env.ORVEX_SITE_URL;
  if (!configured) return "";
  try {
    const base = new URL(configured);
    const cleanRoute = route === "/" ? "/" : route.replace(/\/+$/, "") + "/";
    return '<link rel="canonical" href="' + new URL(cleanRoute, base).href + '">';
  } catch {
    return "";
  }
}

function siteBaseUrl() {
  try {
    return new URL(process.env.ORVEX_SITE_URL).href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

async function handleContact(req, res) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 12000) return sendJson(res, 413, { error: "Message is too large. Please shorten it and try again." });
  }

  let form;
  try {
    form = JSON.parse(raw || "{}");
  } catch {
    return sendJson(res, 400, { error: "Please check the form and try again." });
  }

  if (typeof form.website === "string" && form.website.trim()) {
    return sendJson(res, 200, { ok: true });
  }

  const name = typeof form.name === "string" ? form.name.trim() : "";
  const email = typeof form.email === "string" ? form.email.trim() : "";
  const organisation = typeof form.organisation === "string" ? form.organisation.trim() : "";
  const enquiryType = typeof form.enquiryType === "string" ? form.enquiryType.trim() : "";
  const message = typeof form.message === "string" ? form.message.trim() : "";
  const validTypes = ["General", "Research Collaboration", "Partnership", "Media", "Other"];
  const emailOk = looksLikeEmail(email);

  if (name.length < 2 || name.length > 120) return sendJson(res, 400, { error: "Enter a name between 2 and 120 characters." });
  if (!emailOk || email.length > 254) return sendJson(res, 400, { error: "Enter a valid email address." });
  if (organisation.length > 160) return sendJson(res, 400, { error: "Keep the organisation name under 160 characters." });
  if (!validTypes.includes(enquiryType)) return sendJson(res, 400, { error: "Choose an enquiry type." });
  if (message.length < 20 || message.length > 5000) return sendJson(res, 400, { error: "Write a message between 20 and 5,000 characters." });

  const forwarded = process.env.TRUST_PROXY === "1" ? req.headers["x-forwarded-for"] : "";
  const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded || req.socket.remoteAddress || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (recentSubmissions.get(ip) || []).filter((time) => now - time < rateWindowMs);
  if (recent.length >= rateLimit) return sendJson(res, 429, { error: "Too many messages from this connection. Please try again later." });
  recent.push(now);
  recentSubmissions.set(ip, recent);

  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.ORVEX_CONTACT_EMAIL;
  const from = process.env.ORVEX_FROM_EMAIL;
  if (!apiKey || !to || !from) {
    return sendJson(res, 503, { error: "Message delivery is not configured yet. Please try again later." });
  }

  const lines = [
    "ORVEX website enquiry",
    "",
    "Name: " + name,
    "Email: " + email,
    "Organisation: " + (organisation || "Not provided"),
    "Enquiry type: " + enquiryType,
    "",
    "Message:",
    message
  ];

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: email,
        subject: "ORVEX website enquiry — " + enquiryType,
        text: lines.join("\n")
      })
    });
    if (!response.ok) {
  const details = await response.text().catch(() => "");
  console.error(
    "Email provider rejected an ORVEX enquiry with status",
    response.status,
    details
  );
  return sendJson(res, 502, { error: "We could not send your message just now. Please try again shortly." });
}
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error("ORVEX enquiry delivery failed:", error.message);
    return sendJson(res, 502, { error: "We could not send your message just now. Please try again shortly." });
  }
}

async function serveStatic(req, res, route) {
  let filePath = path.resolve(root, "." + route);
  if (!filePath.startsWith(root + path.sep) && filePath !== root) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = path.join(filePath, "index.html");
  } catch {
    if (!path.extname(filePath)) filePath = path.join(filePath, "index.html");
  }

  const extensions = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp"
  };

  try {
    const body = await readFile(filePath);
    const ext = path.extname(filePath);
    securityHeaders(res);
    res.setHeader("Content-Type", extensions[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", ext === ".html" ? "no-cache" : "public, max-age=3600");
    if (ext === ".html") {
      const html = body.toString("utf8")
        .replace("<!-- ORVEX_CANONICAL -->", canonicalFor(req, route))
        .replaceAll("{{ORVEX_SITE_URL}}", siteBaseUrl());
      res.writeHead(200);
      return res.end(html);
    }
    res.writeHead(200);
    return res.end(body);
  } catch {
    const notFoundPath = path.join(root, "404.html");
    try {
      const notFound = await readFile(notFoundPath, "utf8");
      securityHeaders(res);
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(notFound);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
  }
}

await loadLocalEnv();
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "0.0.0.0";

const server = createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const route = decodeURIComponent(requestUrl.pathname);

  if (req.method === "POST" && route === "/api/contact") return handleContact(req, res);
  if (req.method === "GET" && route === "/api/contact-status") {
    const configured = Boolean(process.env.RESEND_API_KEY && looksLikeEmail(process.env.ORVEX_CONTACT_EMAIL) && looksLikeEmail(process.env.ORVEX_FROM_EMAIL));
    return sendJson(res, 200, { configured });
  }

  if (req.method === "GET" && route === "/sitemap.xml") {
    const base = siteBaseUrl();
    if (!base) {
      securityHeaders(res);
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Set ORVEX_SITE_URL to publish the sitemap.");
    }
    const routes = ["/", "/about/", "/technology/", "/research/", "/updates/", "/contact/", "/privacy/"];
    const urls = routes.map((page) => "<url><loc>" + base + page + "</loc></url>").join("");
    securityHeaders(res);
    res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
    return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + "</urlset>");
  }

  if (req.method === "GET" && route === "/robots.txt") {
    const base = siteBaseUrl();
    const content = "User-agent: *\nAllow: /\n" + (base ? "Sitemap: " + base + "/sitemap.xml\n" : "");
    securityHeaders(res);
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end(content);
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    securityHeaders(res);
    res.writeHead(405, { Allow: "GET, HEAD, POST" });
    return res.end();
  }
  return serveStatic(req, res, route);
});

server.listen(port, host, () => {
  console.log("ORVEX website available at http://" + host + ":" + port);
});
