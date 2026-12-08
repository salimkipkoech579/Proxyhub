require("dotenv").config();

const express = require("express");
require("express-async-errors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const session = require("express-session");
const axios = require("axios");
const nodemailer = require("nodemailer");
const { Pool } = require("pg");
const PgSessionStore = require("connect-pg-simple")(session);
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const databasePool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;
const DATA_DIR = path.join(__dirname, "data");
const ORDERS_FILE = path.join(DATA_DIR, "orders.json");
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");
const WALLETS_FILE = path.join(DATA_DIR, "wallets.json");
const authCodes = new Map();
const authRequestCooldowns = new Map();
const topupVerificationLocks = new Set();

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, "[]");
if (!fs.existsSync(CUSTOMERS_FILE)) fs.writeFileSync(CUSTOMERS_FILE, "[]");
if (!fs.existsSync(WALLETS_FILE)) fs.writeFileSync(WALLETS_FILE, JSON.stringify({ accounts: {}, topups: [], proxyOrders: [] }, null, 2));

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === "replace_with_a_long_random_secret") {
  throw new Error("Set a unique SESSION_SECRET in .env before starting the server.");
}

app.use(helmet());
app.use(express.json({ limit: "100kb", verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
app.set("trust proxy", 1);
app.use(session({
  name: "proxyhub.sid",
  secret: process.env.SESSION_SECRET,
  store: databasePool ? new PgSessionStore({
    pool: databasePool,
    tableName: "proxyhub_sessions",
    createTableIfMissing: true
  }) : undefined,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));

const packages = {
  proxy5h1: { id: "proxy5h1", name: "5 Hours · 1 Device", duration: "5 hours", devices: 1, priceKes: 80, description: "Quick access for a short task", features: ["5 hours of proxy access", "1 device"] },
  proxy8h1: { id: "proxy8h1", name: "8 Hours · 1 Device", duration: "8 hours", devices: 1, priceKes: 100, description: "A full work session on one device", features: ["8 hours of proxy access", "1 device"] },
  proxy24h1: { id: "proxy24h1", name: "24 Hours · 1 Device", duration: "24 hours", devices: 1, priceKes: 150, description: "One full day of access", features: ["24 hours of proxy access", "1 device"] },
  proxy3d1: { id: "proxy3d1", name: "3 Days · 1 Device", duration: "3 days", devices: 1, priceKes: 300, description: "Short multi-day access", features: ["3 days of proxy access", "1 device"] },
  proxy7d1: { id: "proxy7d1", name: "7 Days · 1 Device", duration: "7 days", devices: 1, priceKes: 500, description: "One week of access", features: ["7 days of proxy access", "1 device"] },
  proxy14d1: { id: "proxy14d1", name: "14 Days · 1 Device", duration: "14 days", devices: 1, priceKes: 800, description: "Two weeks of access", features: ["14 days of proxy access", "1 device"] },
  proxy1m2: { id: "proxy1m2", name: "1 Month · 2 Devices", duration: "1 month", devices: 2, priceKes: 1500, description: "Monthly access for two devices", features: ["1 month of proxy access", "2 devices"] },
  proxy3m2: { id: "proxy3m2", name: "3 Months · 2 Devices", duration: "3 months", devices: 2, priceKes: 4000, description: "Three months of access for two devices", features: ["3 months of proxy access", "2 devices"] },
  proxy6m2: { id: "proxy6m2", name: "6 Months · 2 Devices", duration: "6 months", devices: 2, priceKes: 7500, description: "Six months of access for two devices", features: ["6 months of proxy access", "2 devices"] },
  proxy9m2: { id: "proxy9m2", name: "9 Months · 2 Devices", duration: "9 months", devices: 2, priceKes: 10000, description: "Nine months of access for two devices", features: ["9 months of proxy access", "2 devices"] },
  proxy1y2: { id: "proxy1y2", name: "1 Year · 2 Devices", duration: "1 year", devices: 2, priceKes: 12000, description: "Best value: one year of access for two devices", features: ["1 year of proxy access", "2 devices", "Best value"] }
};

const proxyCategories = [
  { id: "fb-marketplace", name: "FB Marketplace Proxies", type: "Residential", priceKes: 1800, rotation: "Sticky sessions", badge: "Social" },
  { id: "premium-residential", name: "Premium Residential", type: "Residential", priceKes: 2400, rotation: "Rotating or sticky", badge: "Premium" },
  { id: "static-isp", name: "Static ISP Proxies", type: "Static ISP", priceKes: 3000, rotation: "Static IP", badge: "ISP" },
  { id: "datacenter", name: "Datacenter Proxies", type: "Datacenter", priceKes: 1200, rotation: "Static IP", badge: "Fast" },
  { id: "mobile", name: "Mobile Proxies", type: "Mobile", priceKes: 4500, rotation: "Rotating sessions", badge: "Mobile" },
  { id: "rotating-residential", name: "Rotating Residential", type: "Residential", priceKes: 2100, rotation: "Rotates per request", badge: "Rotating" }
];
const proxyCountries = [
  ["australia", "Australia"],
  ["usa", "United States"],
  ["canada", "Canada"],
  ["united-kingdom", "United Kingdom"],
  ["new-zealand", "New Zealand"]
];
const proxyProducts = proxyCategories.flatMap(category => proxyCountries.map(([countryId, country]) => ({
  id: `${countryId}-${category.id}-30d`,
  categoryId: category.id,
  category: category.name,
  countryId,
  country,
  type: category.type,
  rotation: category.rotation,
  durationDays: 30,
  priceKes: category.priceKes,
  availability: "Orderable"
})));

function isConfigured(name) {
  const value = process.env[name]?.trim();
  return Boolean(value && value !== "replace_me" && !value.startsWith("replace_with_") &&
    !value.includes("your-public-https-domain.example") && !value.includes("smtp.example.com") &&
    value !== "you@example.com");
}

async function initializeDatabase() {
  if (!databasePool) return;
  const schema = fs.readFileSync(path.join(__dirname, "database", "schema.sql"), "utf8");
  await databasePool.query(schema);
  for (const product of proxyProducts) {
    await databasePool.query(`
      INSERT INTO proxy_products
        (id, category_id, category_name, country_id, country_name, proxy_type, rotation, duration_days, price_kes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (id) DO NOTHING
    `, [
      product.id, product.categoryId, product.category, product.countryId, product.country,
      product.type, product.rotation, product.durationDays, product.priceKes
    ]);
  }
  if (process.env.MIGRATE_LEGACY_ORDERS === "true") {
    const legacyOrders = JSON.parse(fs.readFileSync(ORDERS_FILE, "utf8"));
    for (const order of legacyOrders) {
      await databasePool.query(`
        INSERT INTO legacy_orders (id, email, amount_kes, payment_method, status, created_at, payload)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        ON CONFLICT (id) DO NOTHING
      `, [
        order.id,
        normalizeEmail(order.email),
        Number(order.amountKes || 0),
        String(order.paymentMethod || "UNKNOWN"),
        String(order.status || "PENDING"),
        order.createdAt || new Date().toISOString(),
        JSON.stringify(order)
      ]);
    }
  }
}

function createCustomerSession(req, email) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => {
      if (error) return reject(error);
      req.session.customer = { email, verifiedAt: new Date().toISOString() };
      req.session.save(saveError => saveError ? reject(saveError) : resolve(req.session.customer));
    });
  });
}

function requireCustomer(req, res, next) {
  if (!req.session.customer?.email) {
    return res.status(401).json({ error: "Sign in with your email before continuing." });
  }
  next();
}

function isCustomerOrder(order, req) {
  return normalizeEmail(order?.email) === req.session.customer.email;
}

function createSmtpTransporter() {
  const required = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"];
  const missing = required.filter(name => !isConfigured(name));
  const port = Number(process.env.SMTP_PORT);
  if (missing.length || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Email sign-in is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS in .env.");
  }

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) return reject(error);
      resolve(`scrypt$${salt.toString("hex")}$${derivedKey.toString("hex")}`);
    });
  });
}

async function verifyPassword(password, storedHash) {
  const [algorithm, saltHex, digestHex] = String(storedHash || "").split("$");
  if (algorithm !== "scrypt" || !/^[a-f0-9]{32}$/i.test(saltHex || "") ||
      !/^[a-f0-9]{128}$/i.test(digestHex || "")) return false;
  const expected = Buffer.from(digestHex, "hex");
  const submitted = await new Promise((resolve, reject) => {
    crypto.scrypt(password, Buffer.from(saltHex, "hex"), expected.length, (error, derivedKey) =>
      error ? reject(error) : resolve(derivedKey)
    );
  });
  return crypto.timingSafeEqual(expected, submitted);
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    console.error(`Could not read ${path.basename(file)}:`, error.message);
    throw new Error("Stored account data could not be read.");
  }
}

function writeJsonFile(file, value) {
  const tempFile = `${file}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(value, null, 2));
  fs.renameSync(tempFile, file);
}

function readWallets() {
  const wallets = readJsonFile(WALLETS_FILE);
  wallets.accounts ||= {};
  wallets.topups ||= [];
  wallets.proxyOrders ||= [];
  wallets.supportTickets ||= [];
  return wallets;
}

function writeWallets(wallets) {
  writeJsonFile(WALLETS_FILE, wallets);
}

async function expireProxyOrders() {
  if (databasePool) {
    await databasePool.query(
      "UPDATE proxy_orders SET status = 'EXPIRED', updated_at = NOW() WHERE status = 'ACTIVE' AND expires_at <= NOW()"
    );
    return;
  }
  const wallets = readWallets();
  const now = Date.now();
  let changed = false;
  for (const order of wallets.proxyOrders) {
    if (order.status === "ACTIVE" && order.expiresAt && new Date(order.expiresAt).getTime() <= now) {
      order.status = "EXPIRED";
      order.updatedAt = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) writeWallets(wallets);
}

function walletFor(wallets, email) {
  const normalized = normalizeEmail(email);
  if (!wallets.accounts[normalized]) {
    wallets.accounts[normalized] = { balanceKes: 0, ledger: [] };
  }
  return wallets.accounts[normalized];
}

function credentialEncryptionKey() {
  const secret = process.env.DATA_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  return crypto.scryptSync(secret, "proxyhub-service-credentials", 32);
}

function encryptObject(value) {
  const key = credentialEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") };
}

function decryptObject(encrypted) {
  const key = credentialEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(encrypted.iv, "hex"));
  decipher.setAuthTag(Buffer.from(encrypted.tag, "hex"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, "hex")),
    decipher.final()
  ]);
  return JSON.parse(plaintext.toString("utf8"));
}

function safeProxyOrder(order, includeCredentials = false) {
  const { encryptedCredentials, ...publicOrder } = order;
  if (includeCredentials && encryptedCredentials) {
    publicOrder.credentials = decryptObject(encryptedCredentials);
  }
  return publicOrder;
}

function mapProxyOrderRow(row) {
  return {
    id: row.id,
    email: row.email,
    productId: row.product_id,
    country: row.country_name,
    proxyType: row.proxy_type,
    durationDays: row.duration_days,
    amountKes: Number(row.amount_kes),
    status: row.status,
    encryptedCredentials: row.encrypted_credentials,
    deliveredAt: row.delivered_at,
    expiresAt: row.expires_at,
    replacementCount: row.replacement_count,
    replacementStatus: row.replacement_status,
    replacementReason: row.replacement_reason,
    replacementRequestedAt: row.replacement_requested_at,
    replacementDecisionAt: row.replacement_decision_at,
    replacementDecisionNote: row.replacement_decision_note,
    replacedAt: row.replaced_at,
    requestKey: row.request_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function isPaystackEnabled() {
  return isConfigured("PAYSTACK_SECRET_KEY");
}

async function applyPaystackTransaction(reference, email, transaction) {
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const topupResult = await client.query(
        "SELECT * FROM wallet_topups WHERE reference = $1 AND email = $2 FOR UPDATE",
        [reference, email]
      );
      const topup = topupResult.rows[0];
      if (!topup) {
        await client.query("ROLLBACK");
        return { error: "Top-up not found.", statusCode: 404 };
      }
      if (topup.status === "PAID") {
        const balance = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]);
        await client.query("COMMIT");
        return { status: "PAID", balanceKes: Number(balance.rows[0]?.balance_kes || 0) };
      }
      if (transaction.status !== "success") {
        topup.status = transaction.status === "failed" ? "FAILED" : "PENDING";
        await client.query("UPDATE wallet_topups SET status = $2 WHERE reference = $1", [reference, topup.status]);
        await client.query("COMMIT");
        return { status: topup.status };
      }
      if (transaction.reference !== reference || transaction.currency !== "KES" ||
          Number(transaction.amount) !== Number(topup.amount_kes) * 100 ||
          normalizeEmail(transaction.customer?.email) !== topup.email) {
        await client.query(
          "UPDATE wallet_topups SET status = 'REVIEW_REQUIRED', verification_note = $2 WHERE reference = $1",
          [reference, "Paystack amount, currency, or customer email did not match."]
        );
        await client.query("COMMIT");
        return { error: "Payment details did not match this top-up. Contact support.", statusCode: 409 };
      }

      const ledger = await client.query(`
        INSERT INTO wallet_transactions (email, transaction_type, amount_kes, reference, description)
        VALUES ($1, 'TOP_UP', $2, $3, 'Wallet top-up')
        ON CONFLICT (reference) DO NOTHING
        RETURNING id
      `, [email, topup.amount_kes, reference]);
      if (ledger.rowCount) {
        await client.query(
          "UPDATE wallet_accounts SET balance_kes = balance_kes + $2, updated_at = NOW() WHERE email = $1",
          [email, topup.amount_kes]
        );
      }
      await client.query(
        "UPDATE wallet_topups SET status = 'PAID', paid_at = NOW(), paystack_transaction_id = $2 WHERE reference = $1",
        [reference, String(transaction.id)]
      );
      const balance = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]);
      await client.query("COMMIT");
      return { status: "PAID", balanceKes: Number(balance.rows[0]?.balance_kes || 0) };
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError =>
        console.error("Wallet top-up rollback failed:", rollbackError.message)
      );
      throw error;
    } finally {
      client.release();
    }
  }

  const wallets = readWallets();
  const topup = wallets.topups.find(item => item.reference === reference && item.email === email);
  if (!topup) return { error: "Top-up not found.", statusCode: 404 };
  if (topup.status === "PAID") {
    return { status: "PAID", balanceKes: walletFor(wallets, email).balanceKes };
  }
  if (transaction.status !== "success") {
    topup.status = transaction.status === "failed" ? "FAILED" : "PENDING";
    writeWallets(wallets);
    return { status: topup.status };
  }
  if (transaction.reference !== reference || transaction.currency !== "KES" ||
      Number(transaction.amount) !== topup.amountKes * 100 ||
      normalizeEmail(transaction.customer?.email) !== topup.email) {
    topup.status = "REVIEW_REQUIRED";
    topup.verificationNote = "Paystack amount, currency, or customer email did not match.";
    writeWallets(wallets);
    return { error: "Payment details did not match this top-up. Contact support.", statusCode: 409 };
  }
  const account = walletFor(wallets, email);
  if (!account.ledger.some(entry => entry.reference === reference)) {
    account.balanceKes += topup.amountKes;
    account.ledger.unshift({
      id: crypto.randomBytes(10).toString("hex"),
      type: "TOP_UP",
      amountKes: topup.amountKes,
      reference,
      description: "Wallet top-up",
      createdAt: new Date().toISOString()
    });
  }
  topup.status = "PAID";
  topup.paidAt = new Date().toISOString();
  topup.paystackTransactionId = String(transaction.id);
  writeWallets(wallets);
  return { status: "PAID", balanceKes: account.balanceKes };
}

async function sendEmailJsTemplate(templateParams) {
  const required = ["EMAILJS_SERVICE_ID", "EMAILJS_TEMPLATE_ID", "EMAILJS_PUBLIC_KEY", "EMAILJS_PRIVATE_KEY"];
  const missing = required.filter(name => !isConfigured(name));
  if (missing.length) {
    console.warn("Customer welcome email not sent. Configure EmailJS service, template, public and private keys.");
    return false;
  }

  try {
    await axios.post("https://api.emailjs.com/api/v1.0/email/send", {
      service_id: process.env.EMAILJS_SERVICE_ID,
      template_id: process.env.EMAILJS_TEMPLATE_ID,
      user_id: process.env.EMAILJS_PUBLIC_KEY,
      accessToken: process.env.EMAILJS_PRIVATE_KEY,
      template_params: templateParams
    }, { timeout: 15000 });
    return true;
  } catch (error) {
    console.error("EmailJS customer email failed:", error.response?.data || error.message);
    return false;
  }
}

async function sendWelcomeEmail(email) {
  await sendEmailJsTemplate({
    to_email: email,
    customer_email: email,
    customer_name: email.split("@")[0],
    app_name: "ProxyHub",
    email_type: "welcome"
  });
}

function requireAdmin(req, res, next) {
  if (!isConfigured("ADMIN_API_KEY")) {
    return res.status(503).json({ error: "Admin access is not configured. Set ADMIN_API_KEY on the server." });
  }
  const provided = Buffer.from(String(req.get("x-admin-key") || ""));
  const expected = Buffer.from(process.env.ADMIN_API_KEY);
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return res.status(401).json({ error: "Admin authentication failed." });
  }
  next();
}

const authRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false
});
const authVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

app.get("/api/auth/session", (req, res) => {
  res.json({ customer: req.session.customer || null });
});

app.post("/api/auth/request-code", authRequestLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || "");
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  if (password && (password.trim().length < 12 || password.length > 128)) {
    return res.status(400).json({ error: "Passwords must contain at least 12 characters and no more than 128." });
  }

  const now = Date.now();
  for (const [pendingEmail, expiresAt] of authRequestCooldowns) {
    if (expiresAt <= now) authRequestCooldowns.delete(pendingEmail);
  }
  const nextAllowedAt = authRequestCooldowns.get(email) || 0;
  if (nextAllowedAt > now) {
    return res.status(429).json({ error: "Wait a minute before requesting another code." });
  }

  let transporter;
  try {
    transporter = createSmtpTransporter();
  } catch (error) {
    return res.status(503).json({ error: error.message });
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const codeDigest = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(`${email}:${code}`).digest();
  const passwordHash = password ? await hashPassword(password) : null;
  authCodes.set(email, { codeDigest, passwordHash, expiresAt: now + 10 * 60 * 1000, attempts: 0 });
  authRequestCooldowns.set(email, now + 60 * 1000);

  try {
    await transporter.sendMail({
      from: isConfigured("SMTP_FROM") ? process.env.SMTP_FROM : process.env.SMTP_USER,
      to: email,
      subject: "Your ProxyHub sign-in code",
      text: `Your ProxyHub verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`
    });
    res.json({ message: "If this address can receive email, a sign-in code is on its way. The code expires in 10 minutes." });
  } catch (error) {
    authCodes.delete(email);
    authRequestCooldowns.delete(email);
    console.error("Sign-in code email failed:", error.message);
    res.status(502).json({ error: "Could not send the sign-in code. Check SMTP settings and try again." });
  }
});

app.post("/api/auth/verify-code", authVerifyLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const code = String(req.body?.code || "").trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: "Enter the email address and six-digit code." });
  }

  const pending = authCodes.get(email);
  if (!pending || pending.expiresAt <= Date.now() || pending.attempts >= 5) {
    authCodes.delete(email);
    return res.status(400).json({ error: "That code is invalid or expired. Request a new one." });
  }

  const submittedDigest = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(`${email}:${code}`).digest();
  if (submittedDigest.length !== pending.codeDigest.length || !crypto.timingSafeEqual(submittedDigest, pending.codeDigest)) {
    pending.attempts += 1;
    if (pending.attempts >= 5) authCodes.delete(email);
    return res.status(400).json({ error: "That code is invalid or expired. Check it and try again." });
  }

  authCodes.delete(email);
  authRequestCooldowns.delete(email);
  try {
    let isNewCustomer;
    if (databasePool) {
      const existing = await databasePool.query("SELECT email FROM customers WHERE email = $1", [email]);
      isNewCustomer = existing.rowCount === 0;
      if (isNewCustomer) {
        await databasePool.query(
          "INSERT INTO customers (email, password_hash) VALUES ($1, $2)",
          [email, pending.passwordHash]
        );
      } else if (pending.passwordHash) {
        await databasePool.query("UPDATE customers SET password_hash = $2 WHERE email = $1", [email, pending.passwordHash]);
      }
      await databasePool.query(
        "INSERT INTO wallet_accounts (email) VALUES ($1) ON CONFLICT (email) DO NOTHING",
        [email]
      );
    } else {
      const customers = readJsonFile(CUSTOMERS_FILE);
      isNewCustomer = !customers.some(customer => customer.email === email);
      if (isNewCustomer) {
        customers.push({
          email, passwordHash: pending.passwordHash, createdAt: new Date().toISOString(),
          welcomeEmailStatus: "PENDING"
        });
      } else if (pending.passwordHash) {
        customers.find(customer => customer.email === email).passwordHash = pending.passwordHash;
      }
      if (isNewCustomer || pending.passwordHash) writeJsonFile(CUSTOMERS_FILE, customers);
    }
    const customer = await createCustomerSession(req, email);
    res.json({ customer });
    if (isNewCustomer) {
      void sendWelcomeEmail(email)
        .then(sent => {
          if (databasePool) {
            return databasePool.query(
              "UPDATE customers SET welcome_email_status = $2 WHERE email = $1",
              [email, sent ? "SENT" : "FAILED"]
            );
          }
          const latestCustomers = readJsonFile(CUSTOMERS_FILE);
          const customer = latestCustomers.find(item => item.email === email);
          if (customer) {
            customer.welcomeEmailStatus = sent ? "SENT" : "FAILED";
            customer.welcomeEmailUpdatedAt = new Date().toISOString();
            writeJsonFile(CUSTOMERS_FILE, latestCustomers);
          }
        })
        .catch(error => console.error("Could not record welcome email status:", error.message));
    }
  } catch (error) {
    console.error("Customer session creation failed:", error.message);
    res.status(500).json({ error: "Could not start your session. Please try again." });
  }
});

app.post("/api/auth/login", authVerifyLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || "");
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 1 || password.length > 128) {
    return res.status(400).json({ error: "Enter your registered email and password." });
  }
  const customer = databasePool
    ? (await databasePool.query("SELECT email, password_hash FROM customers WHERE email = $1", [email])).rows[0]
    : readJsonFile(CUSTOMERS_FILE).find(item => item.email === email);
  if (!customer?.password_hash && !customer?.passwordHash) {
    return res.status(401).json({ error: "Email or password is incorrect. You can also sign in with an email code." });
  }
  const passwordHash = customer.password_hash || customer.passwordHash;
  if (!await verifyPassword(password, passwordHash)) {
    return res.status(401).json({ error: "Email or password is incorrect. You can also sign in with an email code." });
  }
  const authenticatedCustomer = await createCustomerSession(req, email);
  res.json({ customer: authenticatedCustomer });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      console.error("Customer sign-out failed:", error.message);
      return res.status(500).json({ error: "Could not sign out. Please try again." });
    }
    res.clearCookie("proxyhub.sid", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" });
    res.json({ ok: true });
  });
});

function isPaymentMethodEnabled(method) {
  if (method === "mpesa") return ["MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET", "MPESA_SHORTCODE", "MPESA_PASSKEY", "MPESA_CALLBACK_URL"].every(isConfigured);
  if (method === "paypal") return ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET"].every(isConfigured);
  if (method === "crypto") return ["COINBASE_COMMERCE_API_KEY", "COINBASE_COMMERCE_WEBHOOK_SECRET"].every(isConfigured);
  return false;
}

function paypalBase() {
  return process.env.PAYPAL_ENV === "production"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

function appBaseUrl() {
  return isConfigured("APP_BASE_URL")
    ? process.env.APP_BASE_URL.replace(/\/$/, "")
    : `http://localhost:${PORT}`;
}

function amountUsd(amountKes) {
  const rate = Number(process.env.KES_PER_USD);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Configure KES_PER_USD for PayPal and crypto checkout.");
  return (amountKes / rate).toFixed(2);
}

async function sendPaymentNotification(orderId) {
  const orders = await readOrders();
  const order = orders.find(item => item.id === orderId);
  if (!order || order.status !== "PAID" || order.notificationStatus === "SENT" || order.notificationStatus === "SENDING") return;

  const required = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "NOTIFY_EMAIL"];
  const missing = required.filter(name => !isConfigured(name));
  if (missing.length) {
    console.warn("Payment confirmed; email notification not sent. Configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and NOTIFY_EMAIL.");
    return;
  }

  order.notificationStatus = "SENDING";
  await writeOrders(orders);
  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT),
      secure: process.env.SMTP_SECURE === "true",
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: process.env.NOTIFY_EMAIL,
      subject: `Payment received · ${order.id}`,
      text: [
        "ProxyHub payment confirmed.",
        `Order: ${order.id}`,
        `Plan: ${order.packageName}`,
        `Duration: ${order.duration}`,
        `Devices: ${order.devices}`,
        `Amount: KES ${order.amountKes}`,
        `Payment method: ${order.paymentMethod}`,
        `Customer: ${order.customerName}`,
        `Customer email: ${order.email}`,
        `Phone: ${order.phone || "Not provided"}`,
        `Payment reference: ${order.mpesaReceipt || order.paymentReference || "Not available"}`,
        `Paid at: ${order.paidAt}`
      ].join("\n")
    });
    order.notificationStatus = "SENT";
    order.notificationSentAt = new Date().toISOString();
  } catch (error) {
    console.error("Payment notification email failed:", error.message);
    order.notificationStatus = "FAILED";
    order.notificationError = error.message.slice(0, 200);
  }
  await writeOrders(orders);
}

async function readOrders() {
  if (databasePool) {
    const result = await databasePool.query("SELECT payload FROM legacy_orders ORDER BY created_at DESC");
    return result.rows.map(row => row.payload);
  }
  return readJsonFile(ORDERS_FILE);
}
async function writeOrders(orders) {
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      for (const order of orders) {
        await client.query(`
          INSERT INTO legacy_orders (id, email, amount_kes, payment_method, status, created_at, payload)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
          ON CONFLICT (id) DO UPDATE SET
            email = EXCLUDED.email, amount_kes = EXCLUDED.amount_kes,
            payment_method = EXCLUDED.payment_method, status = EXCLUDED.status,
            payload = EXCLUDED.payload
        `, [
          order.id, normalizeEmail(order.email), Number(order.amountKes || 0),
          String(order.paymentMethod || "UNKNOWN"), String(order.status || "PENDING"),
          order.createdAt || new Date().toISOString(), JSON.stringify(order)
        ]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Legacy-order rollback failed:", rollbackError.message));
      throw error;
    } finally {
      client.release();
    }
    return;
  }
  writeJsonFile(ORDERS_FILE, orders);
}
function safeOrder(order) {
  const { checkoutRequestId, merchantRequestId, mpesaReceipt, paypalOrderId, cryptoChargeId, cryptoHostedUrl, notificationError, ...publicFields } = order;
  return publicFields;
}
function makeOrderId() {
  return "PH-" + crypto.randomBytes(5).toString("hex").toUpperCase();
}
function darajaBase() {
  return process.env.MPESA_ENV === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";
}
async function getDarajaToken() {
  const key = process.env.MPESA_CONSUMER_KEY;
  const secret = process.env.MPESA_CONSUMER_SECRET;
  if (!key || !secret || key === "replace_me" || secret === "replace_me") {
    throw new Error("Add your Daraja Consumer Key and Consumer Secret to .env");
  }
  const auth = Buffer.from(`${key}:${secret}`).toString("base64");
  const response = await axios.get(
    `${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: `Basic ${auth}` }, timeout: 15000 }
  );
  return response.data.access_token;
}
function makeTimestamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

app.get("/api/config", async (_req, res) => {
  const kesPerUsd = Number(process.env.KES_PER_USD);
  try {
    let activeProducts = proxyProducts;
    if (databasePool) {
      const { rows } = await databasePool.query("SELECT * FROM proxy_products WHERE active = TRUE ORDER BY category_name, country_name");
      activeProducts = rows.map(row => ({
        id: row.id,
        categoryId: row.category_id,
        category: row.category_name,
        countryId: row.country_id,
        country: row.country_name,
        type: row.proxy_type,
        rotation: row.rotation,
        durationDays: row.duration_days,
        priceKes: Number(row.price_kes),
        availability: "Orderable"
      }));
    }
    res.json({
      currency: "KES",
      kesPerUsd: Number.isFinite(kesPerUsd) && kesPerUsd > 0 ? kesPerUsd : null,
      paystackEnabled: isPaystackEnabled(),
      proxyProducts: activeProducts.map(product => ({
        ...product,
        priceUsd: Number.isFinite(kesPerUsd) && kesPerUsd > 0 ? Number((product.priceKes / kesPerUsd).toFixed(2)) : null,
        authentication: "Username and password",
        features: [product.rotation, `${product.durationDays} days`, "Dedicated support"]
      })),
      paymentMethods: [
        { id: "mpesa", label: "M-Pesa", enabled: isPaymentMethodEnabled("mpesa") },
        { id: "paypal", label: "PayPal", enabled: isPaymentMethodEnabled("paypal") },
        { id: "crypto", label: "Cryptocurrency", enabled: isPaymentMethodEnabled("crypto") }
      ],
      packages: Object.values(packages)
    });
  } catch (error) {
    console.error("Product catalog read error:", error.message);
    res.status(500).json({ error: "Could not load the proxy catalog." });
  }
});

const paymentLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false });

app.get("/api/wallet", requireCustomer, (req, res) => {
  void (async () => {
    try {
      if (databasePool) {
        const email = req.session.customer.email;
        const [accountResult, ledgerResult, topupsResult] = await Promise.all([
          databasePool.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]),
          databasePool.query(
            "SELECT id, transaction_type AS type, amount_kes, reference, description, created_at FROM wallet_transactions WHERE email = $1 ORDER BY created_at DESC LIMIT 20",
            [email]
          ),
          databasePool.query(
            "SELECT reference, amount_kes, status, created_at FROM wallet_topups WHERE email = $1 ORDER BY created_at DESC LIMIT 20",
            [email]
          )
        ]);
        return res.json({
          balanceKes: Number(accountResult.rows[0]?.balance_kes || 0),
          ledger: ledgerResult.rows.map(row => ({
            id: row.id, type: row.type, amountKes: Number(row.amount_kes),
            reference: row.reference, description: row.description, createdAt: row.created_at
          })),
          topups: topupsResult.rows.map(row => ({
            reference: row.reference, amountKes: Number(row.amount_kes),
            status: row.status, createdAt: row.created_at
          })),
          paystackEnabled: isPaystackEnabled()
        });
      }
      const wallets = readWallets();
      const account = walletFor(wallets, req.session.customer.email);
      res.json({
        balanceKes: account.balanceKes,
        ledger: account.ledger.slice(0, 20),
        topups: wallets.topups.filter(item => item.email === req.session.customer.email).slice(0, 20),
        paystackEnabled: isPaystackEnabled()
      });
    } catch (error) {
      console.error("Wallet read error:", error.message);
      res.status(500).json({ error: "Could not load your wallet." });
    }
  })();
});

app.post("/api/wallet/topups", paymentLimiter, requireCustomer, async (req, res) => {
  const amountKes = Number(req.body?.amountKes);
  if (!Number.isSafeInteger(amountKes) || amountKes < 100 || amountKes > 500000) {
    return res.status(400).json({ error: "Choose a whole-number top-up between KES 100 and KES 500,000." });
  }
  if (!isPaystackEnabled()) return res.status(503).json({ error: "Wallet top-ups are not available yet." });
  if (!isConfigured("APP_BASE_URL") || !appBaseUrl().startsWith("https://")) {
    return res.status(500).json({ error: "Set APP_BASE_URL to your public HTTPS website address before starting Paystack checkout." });
  }

  const reference = `PHW-${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
  const email = req.session.customer.email;
  if (databasePool) {
    try {
      await databasePool.query(
        "INSERT INTO wallet_topups (reference, email, amount_kes, status) VALUES ($1, $2, $3, 'INITIALIZING')",
        [reference, email, amountKes]
      );
    } catch (error) {
      console.error("Paystack top-up record error:", error.message);
      return res.status(500).json({ error: "Could not create a wallet top-up record." });
    }
  } else {
    const wallets = readWallets();
    wallets.topups.unshift({
      reference,
      email,
      amountKes,
      status: "INITIALIZING",
      createdAt: new Date().toISOString()
    });
    writeWallets(wallets);
  }

  try {
    const response = await axios.post("https://api.paystack.co/transaction/initialize", {
      email,
      amount: amountKes * 100,
      currency: "KES",
      reference,
      callback_url: `${appBaseUrl()}/?paystack=return&reference=${encodeURIComponent(reference)}`
    }, {
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, "Content-Type": "application/json" },
      timeout: 20000
    });
    let updatedWallets;
    let topup;
    if (databasePool) {
      const result = await databasePool.query("SELECT reference FROM wallet_topups WHERE reference = $1", [reference]);
      topup = result.rows[0];
    } else {
      updatedWallets = readWallets();
      topup = updatedWallets.topups.find(item => item.reference === reference);
    }
    if (!response.data?.status || !response.data.data?.authorization_url || !topup) {
      throw new Error("Paystack did not return a valid checkout session.");
    }
    if (databasePool) {
      await databasePool.query("UPDATE wallet_topups SET status = 'PENDING' WHERE reference = $1", [reference]);
    } else {
      topup.status = "PENDING";
      topup.accessCode = response.data.data.access_code;
      writeWallets(updatedWallets);
    }
    res.status(201).json({ authorizationUrl: response.data.data.authorization_url, reference });
  } catch (error) {
    if (databasePool) {
      await databasePool.query(
        "UPDATE wallet_topups SET status = 'INITIALIZATION_FAILED', verification_note = $2 WHERE reference = $1",
        [reference, String(error.response?.data?.message || error.message).slice(0, 180)]
      ).catch(dbError => console.error("Could not save Paystack initialization failure:", dbError.message));
    } else {
      const latestWallets = readWallets();
      const topup = latestWallets.topups.find(item => item.reference === reference);
      if (topup) {
        topup.status = "INITIALIZATION_FAILED";
        topup.failureReason = String(error.response?.data?.message || error.message).slice(0, 180);
        writeWallets(latestWallets);
      }
    }
    console.error("Paystack initialization error:", error.response?.data || error.message);
    res.status(502).json({ error: error.response?.data?.message || "Could not start Paystack checkout." });
  }
});

app.get("/api/wallet/topups/:reference/verify", requireCustomer, async (req, res) => {
  const reference = String(req.params.reference || "");
  const email = req.session.customer.email;
  let topup;
  if (databasePool) {
    const result = await databasePool.query(
      "SELECT reference, status FROM wallet_topups WHERE reference = $1 AND email = $2",
      [reference, email]
    );
    topup = result.rows[0];
  } else {
    topup = readWallets().topups.find(item => item.reference === reference && item.email === email);
  }
  if (!topup) return res.status(404).json({ error: "Top-up not found." });
  if (topup.status === "PAID") {
    if (databasePool) {
      const result = await databasePool.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]);
      return res.json({ status: "PAID", balanceKes: Number(result.rows[0]?.balance_kes || 0) });
    }
    return res.json({ status: "PAID", balanceKes: walletFor(readWallets(), email).balanceKes });
  }
  if (!isPaystackEnabled()) return res.status(503).json({ error: "Paystack verification is not configured." });
  if (topupVerificationLocks.has(reference)) return res.status(409).json({ error: "This top-up is already being verified." });

  topupVerificationLocks.add(reference);
  try {
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
      timeout: 20000
    });
    const transaction = response.data?.data;
    if (!response.data?.status || transaction?.reference !== reference) {
      return res.status(502).json({ error: "Paystack did not return a valid transaction." });
    }
    const result = await applyPaystackTransaction(reference, email, transaction);
    if (result.error) return res.status(result.statusCode).json({ error: result.error });
    res.json(result);
  } catch (error) {
    console.error("Paystack verification error:", error.response?.data || error.message);
    res.status(502).json({ error: error.response?.data?.message || "Could not verify this top-up." });
  } finally {
    topupVerificationLocks.delete(reference);
  }
});

app.post("/api/paystack/webhook", async (req, res) => {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  const signature = req.get("x-paystack-signature") || "";
  if (!isPaystackEnabled() || !req.rawBody) return res.status(503).json({ error: "Paystack webhook is not configured." });
  const expected = crypto.createHmac("sha512", secret).update(req.rawBody).digest();
  const received = Buffer.from(signature, "hex");
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    return res.status(401).json({ error: "Invalid Paystack signature." });
  }

  const event = req.body;
  const transaction = event?.data;
  if (event?.event !== "charge.success" || !transaction?.reference) return res.json({ received: true });
  try {
    const topupEmail = databasePool
      ? (await databasePool.query("SELECT email FROM wallet_topups WHERE reference = $1", [transaction.reference])).rows[0]?.email
      : readWallets().topups.find(item => item.reference === transaction.reference)?.email;
    if (!topupEmail) return res.json({ received: true });
    await applyPaystackTransaction(transaction.reference, topupEmail, transaction);
    res.json({ received: true });
  } catch (error) {
    console.error("Paystack webhook processing error:", error.message);
    res.status(500).json({ error: "Could not process Paystack webhook." });
  }
});

app.get("/api/proxy-orders", requireCustomer, async (req, res) => {
  try {
    await expireProxyOrders();
    if (databasePool) {
      const { rows } = await databasePool.query(
        "SELECT * FROM proxy_orders WHERE email = $1 ORDER BY created_at DESC",
        [req.session.customer.email]
      );
      return res.json({ orders: rows.map(row => safeProxyOrder(mapProxyOrderRow(row), true)) });
    }
    const wallets = readWallets();
    const orders = wallets.proxyOrders
      .filter(order => order.email === req.session.customer.email)
      .map(order => safeProxyOrder(order, true));
    res.json({ orders });
  } catch (error) {
    console.error("Proxy service list error:", error.message);
    res.status(500).json({ error: "Could not load your proxy services." });
  }
});

app.post("/api/proxy-orders", paymentLimiter, requireCustomer, async (req, res) => {
  const email = req.session.customer.email;
  const requestKey = String(req.get("idempotency-key") || "").slice(0, 100);
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const productResult = await client.query("SELECT * FROM proxy_products WHERE id = $1 AND active = TRUE", [req.body?.productId]);
      const productRow = productResult.rows[0];
      if (!productRow) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Choose an available proxy offer." });
      }
      if (requestKey) {
        const existing = await client.query(
          "SELECT * FROM proxy_orders WHERE email = $1 AND request_key = $2",
          [email, requestKey]
        );
        if (existing.rows[0]) {
          const balance = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]);
          await client.query("COMMIT");
          return res.json({
            order: safeProxyOrder(mapProxyOrderRow(existing.rows[0])),
            balanceKes: Number(balance.rows[0]?.balance_kes || 0)
          });
        }
      }
      const accountResult = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1 FOR UPDATE", [email]);
      const balanceKes = Number(accountResult.rows[0]?.balance_kes || 0);
      const amountKes = Number(productRow.price_kes);
      if (balanceKes < amountKes) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Your wallet balance is too low. Top up to place this order." });
      }
      const order = {
        id: `PHX-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
        email,
        productId: productRow.id,
        country: productRow.country_name,
        proxyType: productRow.proxy_type,
        durationDays: productRow.duration_days,
        amountKes,
        status: "FULFILLMENT_PENDING",
        replacementCount: 0,
        requestKey,
        createdAt: new Date().toISOString()
      };
      await client.query(`
        INSERT INTO proxy_orders
          (id, email, product_id, country_name, proxy_type, duration_days, amount_kes, status, request_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'FULFILLMENT_PENDING', $8)
      `, [order.id, email, order.productId, order.country, order.proxyType, order.durationDays, amountKes, requestKey || null]);
      await client.query(`
        INSERT INTO wallet_transactions (email, transaction_type, amount_kes, reference, description)
        VALUES ($1, 'PROXY_PURCHASE', $2, $3, $4)
      `, [email, -amountKes, order.id, `${order.country} ${order.proxyType} proxy · ${order.durationDays} days`]);
      await client.query(
        "UPDATE wallet_accounts SET balance_kes = balance_kes - $2, updated_at = NOW() WHERE email = $1",
        [email, amountKes]
      );
      await client.query("COMMIT");
      return res.status(201).json({ order: safeProxyOrder(order), balanceKes: balanceKes - amountKes });
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Proxy purchase rollback failed:", rollbackError.message));
      console.error("Proxy purchase transaction failed:", error.message);
      return res.status(500).json({ error: "Could not place your proxy order." });
    } finally {
      client.release();
    }
  }
  const product = proxyProducts.find(item => item.id === req.body?.productId);
  if (!product) return res.status(400).json({ error: "Choose an available proxy offer." });
  const wallets = readWallets();
  if (requestKey) {
    const existing = wallets.proxyOrders.find(order => order.email === email && order.requestKey === requestKey);
    if (existing) {
      return res.status(200).json({
        order: safeProxyOrder(existing),
        balanceKes: walletFor(wallets, email).balanceKes
      });
    }
  }
  const account = walletFor(wallets, email);
  if (account.balanceKes < product.priceKes) {
    return res.status(409).json({ error: "Your wallet balance is too low. Top up to place this order." });
  }

  const order = {
    id: `PHX-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
    requestKey,
    email,
    productId: product.id,
    country: product.country,
    proxyType: product.type,
    durationDays: product.durationDays,
    amountKes: product.priceKes,
    status: "FULFILLMENT_PENDING",
    replacementCount: 0,
    createdAt: new Date().toISOString()
  };
  account.balanceKes -= product.priceKes;
  account.ledger.unshift({
    id: crypto.randomBytes(10).toString("hex"),
    type: "PROXY_PURCHASE",
    amountKes: -product.priceKes,
    reference: order.id,
    description: `${product.country} ${product.type} proxy · 30 days`,
    createdAt: order.createdAt
  });
  wallets.proxyOrders.unshift(order);
  try {
    writeWallets(wallets);
    res.status(201).json({ order: safeProxyOrder(order), balanceKes: account.balanceKes });
  } catch (error) {
    console.error("Proxy order creation error:", error.message);
    res.status(500).json({ error: "Could not place your proxy order." });
  }
});

app.post("/api/proxy-orders/:id/renew", paymentLimiter, requireCustomer, async (req, res) => {
  const email = req.session.customer.email;
  const requestKey = String(req.get("idempotency-key") || "").slice(0, 100);
  await expireProxyOrders();
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const originalResult = await client.query(
        "SELECT * FROM proxy_orders WHERE id = $1 AND email = $2 FOR UPDATE",
        [req.params.id, email]
      );
      const original = originalResult.rows[0];
      if (!original) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Proxy service not found." });
      }
      if (!["ACTIVE", "EXPIRED"].includes(original.status)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This proxy service cannot be renewed in its current state." });
      }
      if (original.status === "ACTIVE" && original.expires_at &&
          new Date(original.expires_at).getTime() > Date.now() + 7 * 24 * 60 * 60 * 1000) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Renewal is available within seven days of expiry." });
      }
      if (requestKey) {
        const existing = await client.query("SELECT * FROM proxy_orders WHERE email = $1 AND request_key = $2", [email, requestKey]);
        if (existing.rows[0]) {
          const balance = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1", [email]);
          await client.query("COMMIT");
          return res.json({
            order: safeProxyOrder(mapProxyOrderRow(existing.rows[0])),
            balanceKes: Number(balance.rows[0]?.balance_kes || 0)
          });
        }
      }
      const productResult = await client.query(
        "SELECT * FROM proxy_products WHERE id = $1 AND active = TRUE",
        [original.product_id]
      );
      const product = productResult.rows[0];
      if (!product) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This package is no longer available for renewal." });
      }
      const balanceResult = await client.query("SELECT balance_kes FROM wallet_accounts WHERE email = $1 FOR UPDATE", [email]);
      const balanceKes = Number(balanceResult.rows[0]?.balance_kes || 0);
      const amountKes = Number(product.price_kes);
      if (balanceKes < amountKes) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Your wallet balance is too low. Top up before renewing." });
      }
      const orderId = `PHX-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
      await client.query(`
        INSERT INTO proxy_orders
          (id, email, product_id, country_name, proxy_type, duration_days, amount_kes, status, request_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'FULFILLMENT_PENDING', $8)
      `, [orderId, email, product.id, product.country_name, product.proxy_type, product.duration_days, amountKes, requestKey || null]);
      await client.query(`
        INSERT INTO wallet_transactions (email, transaction_type, amount_kes, reference, description)
        VALUES ($1, 'PROXY_PURCHASE', $2, $3, $4)
      `, [email, -amountKes, orderId, `Renewal · ${product.country_name} ${product.proxy_type}`]);
      await client.query(
        "UPDATE wallet_accounts SET balance_kes = balance_kes - $2, updated_at = NOW() WHERE email = $1",
        [email, amountKes]
      );
      await client.query("COMMIT");
      res.status(201).json({
        order: { id: orderId, country: product.country_name, proxyType: product.proxy_type, amountKes, status: "FULFILLMENT_PENDING" },
        balanceKes: balanceKes - amountKes
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Renewal rollback failed:", rollbackError.message));
      console.error("Proxy renewal transaction failed:", error.message);
      res.status(500).json({ error: "Could not renew this proxy service." });
    } finally {
      client.release();
    }
    return;
  }

  const wallets = readWallets();
  const original = wallets.proxyOrders.find(order => order.id === req.params.id && order.email === email);
  if (!original) return res.status(404).json({ error: "Proxy service not found." });
  if (!["ACTIVE", "EXPIRED"].includes(original.status)) {
    return res.status(409).json({ error: "This proxy service cannot be renewed in its current state." });
  }
  if (original.status === "ACTIVE" && original.expiresAt &&
      new Date(original.expiresAt).getTime() > Date.now() + 7 * 24 * 60 * 60 * 1000) {
    return res.status(409).json({ error: "Renewal is available within seven days of expiry." });
  }
  if (requestKey) {
    const existing = wallets.proxyOrders.find(order => order.email === email && order.requestKey === requestKey);
    if (existing) return res.json({ order: safeProxyOrder(existing), balanceKes: walletFor(wallets, email).balanceKes });
  }
  const product = proxyProducts.find(item => item.id === original.productId);
  const account = walletFor(wallets, email);
  if (!product || account.balanceKes < product.priceKes) {
    return res.status(409).json({ error: "Your package is unavailable or your wallet balance is too low." });
  }
  const order = {
    id: `PHX-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
    requestKey, email, productId: product.id, country: product.country, proxyType: product.type,
    durationDays: product.durationDays, amountKes: product.priceKes,
    status: "FULFILLMENT_PENDING", replacementCount: 0, createdAt: new Date().toISOString()
  };
  account.balanceKes -= product.priceKes;
  account.ledger.unshift({
    id: crypto.randomBytes(10).toString("hex"), type: "PROXY_PURCHASE",
    amountKes: -product.priceKes, reference: order.id,
    description: `Renewal · ${product.country} ${product.type}`, createdAt: order.createdAt
  });
  wallets.proxyOrders.unshift(order);
  writeWallets(wallets);
  res.status(201).json({ order: safeProxyOrder(order), balanceKes: account.balanceKes });
});

app.post("/api/proxy-orders/:id/replacement", requireCustomer, async (req, res) => {
  const reason = String(req.body?.reason || "").trim();
  if (reason.length < 10 || reason.length > 500) {
    return res.status(400).json({ error: "Explain the issue in 10 to 500 characters." });
  }
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT * FROM proxy_orders WHERE id = $1 AND email = $2 FOR UPDATE",
        [req.params.id, req.session.customer.email]
      );
      const row = result.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Proxy service not found." });
      }
      if (row.status !== "ACTIVE" || row.replacement_count > 0 ||
          !row.delivered_at || Date.now() > new Date(row.delivered_at).getTime() + 15 * 60 * 1000) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Replacement requests must be submitted within 15 minutes of delivery, before the service has already been replaced." });
      }
      if (row.replacement_status === "PENDING") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "A replacement request is already awaiting review." });
      }
      const updated = await client.query(`
        UPDATE proxy_orders SET replacement_status = 'PENDING', replacement_reason = $3,
          replacement_requested_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND email = $2 RETURNING *
      `, [req.params.id, req.session.customer.email, reason]);
      await client.query("COMMIT");
      return res.status(201).json({ order: safeProxyOrder(mapProxyOrderRow(updated.rows[0]), true) });
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Replacement request rollback failed:", rollbackError.message));
      console.error("Replacement request error:", error.message);
      return res.status(500).json({ error: "Could not submit your replacement request." });
    } finally {
      client.release();
    }
  }
  const wallets = readWallets();
  const order = wallets.proxyOrders.find(item => item.id === req.params.id && item.email === req.session.customer.email);
  if (!order) return res.status(404).json({ error: "Proxy service not found." });
  if (order.status !== "ACTIVE" || order.replacementCount > 0 ||
      !order.deliveredAt || Date.now() > new Date(order.deliveredAt).getTime() + 15 * 60 * 1000) {
    return res.status(409).json({ error: "Replacement requests must be submitted within 15 minutes of delivery, before the service has already been replaced." });
  }
  if (order.replacementStatus === "PENDING") {
    return res.status(409).json({ error: "A replacement request is already awaiting review." });
  }
  order.replacementStatus = "PENDING";
  order.replacementReason = reason;
  order.replacementRequestedAt = new Date().toISOString();
  writeWallets(wallets);
  res.status(201).json({ order: safeProxyOrder(order, true) });
});

app.get("/api/support/tickets", requireCustomer, async (req, res) => {
  if (databasePool) {
    const { rows } = await databasePool.query(
      "SELECT id, subject, message, status, created_at, updated_at, admin_reply FROM support_tickets WHERE email = $1 ORDER BY created_at DESC",
      [req.session.customer.email]
    );
    return res.json({ tickets: rows.map(row => ({
      id: row.id, subject: row.subject, message: row.message, status: row.status,
      createdAt: row.created_at, updatedAt: row.updated_at, adminReply: row.admin_reply
    })) });
  }
  const tickets = readWallets().supportTickets
    .filter(ticket => ticket.email === req.session.customer.email)
    .map(({ id, subject, message, status, createdAt, updatedAt, adminReply }) =>
      ({ id, subject, message, status, createdAt, updatedAt, adminReply }));
  res.json({ tickets });
});

app.post("/api/support/tickets", paymentLimiter, requireCustomer, async (req, res) => {
  const subject = String(req.body?.subject || "").trim();
  const message = String(req.body?.message || "").trim();
  if (subject.length < 4 || subject.length > 120 || message.length < 10 || message.length > 2000) {
    return res.status(400).json({ error: "Enter a subject (4–120 characters) and message (10–2,000 characters)." });
  }
  const ticket = {
    id: `PHT-${crypto.randomBytes(5).toString("hex").toUpperCase()}`,
    email: req.session.customer.email,
    subject,
    message,
    status: "OPEN",
    createdAt: new Date().toISOString()
  };
  if (databasePool) {
    await databasePool.query(
      "INSERT INTO support_tickets (id, email, subject, message, status) VALUES ($1, $2, $3, $4, 'OPEN')",
      [ticket.id, ticket.email, ticket.subject, ticket.message]
    );
    return res.status(201).json({ ticket: { id: ticket.id, subject, message, status: ticket.status, createdAt: ticket.createdAt } });
  }
  const wallets = readWallets();
  wallets.supportTickets.unshift(ticket);
  writeWallets(wallets);
  res.status(201).json({ ticket: { id: ticket.id, subject, message, status: ticket.status, createdAt: ticket.createdAt } });
});

app.get("/api/notifications", requireCustomer, async (req, res) => {
  const email = req.session.customer.email;
  if (databasePool) {
    const [topups, orders] = await Promise.all([
      databasePool.query("SELECT reference, amount_kes, status, created_at, paid_at FROM wallet_topups WHERE email = $1 ORDER BY created_at DESC LIMIT 25", [email]),
      databasePool.query("SELECT id, country_name, proxy_type, status, replacement_status, created_at, updated_at, replacement_requested_at FROM proxy_orders WHERE email = $1 ORDER BY created_at DESC LIMIT 25", [email])
    ]);
    const notifications = [
      ...topups.rows.map(item => ({
        id: `topup-${item.reference}`,
        title: item.status === "PAID" ? "Wallet top-up confirmed" : "Wallet top-up update",
        detail: `${item.reference} · KES ${item.amount_kes} · ${item.status}`,
        createdAt: item.paid_at || item.created_at
      })),
      ...orders.rows.map(item => ({
        id: `proxy-${item.id}`,
        title: item.replacement_status === "APPROVED" ? "Replacement completed" :
          item.replacement_status === "PENDING" ? "Replacement request received" :
            item.status === "ACTIVE" ? "Proxy service active" : "Proxy order received",
        detail: `${item.id} · ${item.country_name} ${item.proxy_type}`,
        createdAt: item.updated_at || item.replacement_requested_at || item.created_at
      }))
    ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 50);
    return res.json({ notifications });
  }
  const wallets = readWallets();
  const notifications = [
    ...wallets.topups.filter(item => item.email === email).map(item => ({
      id: `topup-${item.reference}`,
      title: item.status === "PAID" ? "Wallet top-up confirmed" : "Wallet top-up update",
      detail: `${item.reference} · KES ${item.amountKes} · ${item.status}`,
      createdAt: item.paidAt || item.createdAt
    })),
    ...wallets.proxyOrders.filter(item => item.email === email).map(item => ({
      id: `proxy-${item.id}`,
      title: item.replacementStatus === "APPROVED" ? "Replacement completed" :
        item.replacementStatus === "PENDING" ? "Replacement request received" :
          item.status === "ACTIVE" ? "Proxy service active" : "Proxy order received",
      detail: `${item.id} · ${item.country} ${item.proxyType}`,
      createdAt: item.updatedAt || item.replacementRequestedAt || item.deliveredAt || item.createdAt
    }))
  ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 50);
  res.json({ notifications });
});

app.get("/api/admin/proxy-orders", requireAdmin, async (_req, res) => {
  try {
    await expireProxyOrders();
    if (databasePool) {
      const [orders, topups, tickets, products, customers, metrics] = await Promise.all([
        databasePool.query("SELECT * FROM proxy_orders ORDER BY created_at DESC LIMIT 200"),
        databasePool.query("SELECT reference, email, amount_kes, status, created_at FROM wallet_topups ORDER BY created_at DESC LIMIT 50"),
        databasePool.query("SELECT id, email, subject, message, status, created_at FROM support_tickets ORDER BY created_at DESC LIMIT 100"),
        databasePool.query("SELECT * FROM proxy_products ORDER BY category_name, country_name"),
        databasePool.query("SELECT email, created_at FROM customers ORDER BY created_at DESC LIMIT 200"),
        databasePool.query(`
          SELECT
            (SELECT COUNT(*) FROM customers) AS customers,
            (SELECT COUNT(*) FROM proxy_orders) AS orders,
            (SELECT COUNT(*) FROM proxy_orders WHERE status = 'ACTIVE' AND expires_at > NOW()) AS active,
            (SELECT COALESCE(SUM(-amount_kes), 0) FROM wallet_transactions WHERE transaction_type = 'PROXY_PURCHASE') AS proxy_sales_kes
        `)
      ]);
      return res.json({
        orders: orders.rows.map(row => safeProxyOrder(mapProxyOrderRow(row))),
        topups: topups.rows.map(row => ({
          reference: row.reference, email: row.email, amountKes: Number(row.amount_kes),
          status: row.status, createdAt: row.created_at
        })),
        tickets: tickets.rows.map(row => ({
          id: row.id, email: row.email, subject: row.subject, message: row.message,
          status: row.status, createdAt: row.created_at
        })),
        products: products.rows.map(row => ({
          id: row.id, categoryId: row.category_id, category: row.category_name,
          countryId: row.country_id, country: row.country_name, type: row.proxy_type,
          rotation: row.rotation, durationDays: row.duration_days,
          priceKes: Number(row.price_kes), active: row.active
        })),
        customers: customers.rows,
        metrics: Object.fromEntries(Object.entries(metrics.rows[0]).map(([key, value]) => [key, Number(value)]))
      });
    }
    const wallets = readWallets();
    res.json({
      orders: wallets.proxyOrders.map(order => safeProxyOrder(order)),
      topups: wallets.topups.slice(0, 50).map(({ reference, email, amountKes, status, createdAt }) =>
        ({ reference, email, amountKes, status, createdAt })),
      tickets: wallets.supportTickets.slice(0, 100).map(({ id, email, subject, message, status, createdAt }) =>
        ({ id, email, subject, message, status, createdAt })),
      products: proxyProducts.map(product => ({ ...product, active: true })),
      customers: readJsonFile(CUSTOMERS_FILE),
      metrics: {
        customers: readJsonFile(CUSTOMERS_FILE).length,
        orders: wallets.proxyOrders.length,
        active: wallets.proxyOrders.filter(order => order.status === "ACTIVE").length,
        proxy_sales_kes: wallets.proxyOrders.reduce((total, order) => total + Number(order.amountKes), 0)
      }
    });
  } catch (error) {
    console.error("Admin service list error:", error.message);
    res.status(500).json({ error: "Could not load admin records." });
  }
});

app.post("/api/admin/support/tickets/:id/close", requireAdmin, async (req, res) => {
  if (databasePool) {
    const result = await databasePool.query(`
      UPDATE support_tickets SET status = 'CLOSED', admin_reply = $2, updated_at = NOW()
      WHERE id = $1 RETURNING id, status, updated_at
    `, [req.params.id, String(req.body?.reply || "").trim().slice(0, 2000)]);
    if (!result.rows[0]) return res.status(404).json({ error: "Support ticket not found." });
    return res.json({
      ticket: { id: result.rows[0].id, status: result.rows[0].status, updatedAt: result.rows[0].updated_at }
    });
  }
  const wallets = readWallets();
  const ticket = wallets.supportTickets.find(item => item.id === req.params.id);
  if (!ticket) return res.status(404).json({ error: "Support ticket not found." });
  ticket.status = "CLOSED";
  ticket.adminReply = String(req.body?.reply || "").trim().slice(0, 2000);
  ticket.updatedAt = new Date().toISOString();
  writeWallets(wallets);
  res.json({ ticket: { id: ticket.id, status: ticket.status, updatedAt: ticket.updatedAt } });
});

app.post("/api/admin/products", requireAdmin, async (req, res) => {
  if (!databasePool) return res.status(503).json({ error: "Persistent catalog management requires DATABASE_URL." });
  const product = {
    id: String(req.body?.id || "").trim().toLowerCase(),
    categoryId: String(req.body?.categoryId || "").trim().toLowerCase(),
    category: String(req.body?.category || "").trim(),
    countryId: String(req.body?.countryId || "").trim().toLowerCase(),
    country: String(req.body?.country || "").trim(),
    type: String(req.body?.type || "").trim(),
    rotation: String(req.body?.rotation || "").trim(),
    durationDays: Number(req.body?.durationDays),
    priceKes: Number(req.body?.priceKes)
  };
  if (!/^[a-z0-9-]{2,100}$/.test(product.id) || !/^[a-z0-9-]{2,80}$/.test(product.categoryId) ||
      !/^[a-z0-9-]{2,80}$/.test(product.countryId) || !product.category || product.category.length > 100 ||
      !product.country || product.country.length > 80 || !product.type || product.type.length > 80 ||
      !product.rotation || product.rotation.length > 120 || !Number.isInteger(product.durationDays) ||
      product.durationDays < 1 || product.durationDays > 365 || !Number.isSafeInteger(product.priceKes) ||
      product.priceKes < 1 || product.priceKes > 10000000) {
    return res.status(400).json({ error: "Enter valid product identifiers, names, duration and price." });
  }
  try {
    const result = await databasePool.query(`
      INSERT INTO proxy_products
        (id, category_id, category_name, country_id, country_name, proxy_type, rotation, duration_days, price_kes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [
      product.id, product.categoryId, product.category, product.countryId, product.country,
      product.type, product.rotation, product.durationDays, product.priceKes
    ]);
    res.status(201).json({ product: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ error: "A product with that ID already exists." });
    console.error("Product creation error:", error.message);
    res.status(500).json({ error: "Could not create proxy product." });
  }
});

app.patch("/api/admin/products/:id", requireAdmin, async (req, res) => {
  if (!databasePool) return res.status(503).json({ error: "Persistent catalog management requires DATABASE_URL." });
  const priceKes = Number(req.body?.priceKes);
  const durationDays = Number(req.body?.durationDays);
  const active = req.body?.active;
  if (!Number.isSafeInteger(priceKes) || priceKes < 1 || priceKes > 10000000 ||
      !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365 ||
      typeof active !== "boolean") {
    return res.status(400).json({ error: "Enter a valid whole-number price, duration and availability." });
  }
  const result = await databasePool.query(`
    UPDATE proxy_products SET price_kes = $2, duration_days = $3, active = $4, updated_at = NOW()
    WHERE id = $1 RETURNING *
  `, [req.params.id, priceKes, durationDays, active]);
  if (!result.rows[0]) return res.status(404).json({ error: "Proxy product not found." });
  res.json({ product: result.rows[0] });
});

app.post("/api/admin/proxy-orders/:id/refund", requireAdmin, async (req, res) => {
  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query("SELECT * FROM proxy_orders WHERE id = $1 FOR UPDATE", [req.params.id]);
      const order = selected.rows[0];
      if (!order) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Proxy order not found." });
      }
      if (order.status === "CANCELLED") {
        await client.query("COMMIT");
        return res.json({ refunded: true, alreadyRefunded: true });
      }
      if (order.status !== "FULFILLMENT_PENDING") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Only an unfulfilled proxy order can be refunded to the wallet." });
      }
      await client.query(
        "INSERT INTO wallet_transactions (email, transaction_type, amount_kes, reference, description) VALUES ($1, 'REFUND', $2, $3, $4) ON CONFLICT (reference) DO NOTHING",
        [order.email, order.amount_kes, `REFUND-${order.id}`, `Wallet refund for ${order.id}`]
      );
      await client.query(
        "UPDATE wallet_accounts SET balance_kes = balance_kes + $2, updated_at = NOW() WHERE email = $1",
        [order.email, order.amount_kes]
      );
      await client.query(
        "UPDATE proxy_orders SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1",
        [order.id]
      );
      await client.query("COMMIT");
      return res.json({ refunded: true, amountKes: Number(order.amount_kes) });
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Refund rollback failed:", rollbackError.message));
      console.error("Proxy wallet refund failed:", error.message);
      return res.status(500).json({ error: "Could not refund this proxy order." });
    } finally {
      client.release();
    }
  }
  const wallets = readWallets();
  const order = wallets.proxyOrders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ error: "Proxy order not found." });
  if (order.status === "CANCELLED") return res.json({ refunded: true, alreadyRefunded: true });
  if (order.status !== "FULFILLMENT_PENDING") {
    return res.status(409).json({ error: "Only an unfulfilled proxy order can be refunded to the wallet." });
  }
  const account = walletFor(wallets, order.email);
  account.balanceKes += order.amountKes;
  account.ledger.unshift({
    id: crypto.randomBytes(10).toString("hex"),
    type: "REFUND",
    amountKes: order.amountKes,
    reference: `REFUND-${order.id}`,
    description: `Wallet refund for ${order.id}`,
    createdAt: new Date().toISOString()
  });
  order.status = "CANCELLED";
  order.updatedAt = new Date().toISOString();
  writeWallets(wallets);
  res.json({ refunded: true, amountKes: order.amountKes });
});

app.post("/api/admin/proxy-orders/:id/fulfill", requireAdmin, async (req, res) => {
  const host = String(req.body?.host || "").trim();
  const port = Number(req.body?.port);
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!host || host.length > 253 || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !username || username.length > 120 || !password || password.length > 200) {
    return res.status(400).json({ error: "Enter a valid proxy host, port, username, and password." });
  }

  if (databasePool) {
    const client = await databasePool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query("SELECT * FROM proxy_orders WHERE id = $1 FOR UPDATE", [req.params.id]);
      const row = selected.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Proxy order not found." });
      }
      if (row.status !== "FULFILLMENT_PENDING" && row.replacement_status !== "PENDING") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This order is not awaiting fulfillment or replacement." });
      }
      const now = new Date();
      const replacementPending = row.replacement_status === "PENDING";
      const updated = await client.query(`
        UPDATE proxy_orders SET encrypted_credentials = $2, status = 'ACTIVE',
          delivered_at = $3, expires_at = $4, updated_at = $3,
          replacement_status = CASE WHEN $5 THEN 'APPROVED' ELSE replacement_status END,
          replacement_count = replacement_count + CASE WHEN $5 THEN 1 ELSE 0 END,
          replaced_at = CASE WHEN $5 THEN $3 ELSE replaced_at END
        WHERE id = $1 RETURNING *
      `, [
        row.id,
        JSON.stringify(encryptObject({ host, port, username, password })),
        now.toISOString(),
        new Date(now.getTime() + row.duration_days * 24 * 60 * 60 * 1000).toISOString(),
        replacementPending
      ]);
      await client.query("COMMIT");
      return res.json({ order: safeProxyOrder(mapProxyOrderRow(updated.rows[0])) });
    } catch (error) {
      await client.query("ROLLBACK").catch(rollbackError => console.error("Fulfillment rollback failed:", rollbackError.message));
      console.error("Proxy fulfillment transaction failed:", error.message);
      return res.status(500).json({ error: "Could not assign this proxy." });
    } finally {
      client.release();
    }
  }
  const wallets = readWallets();
  const order = wallets.proxyOrders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ error: "Proxy order not found." });
  if (order.status !== "FULFILLMENT_PENDING" && order.replacementStatus !== "PENDING") {
    return res.status(409).json({ error: "This order is not awaiting fulfillment or replacement." });
  }
  const now = new Date();
  order.encryptedCredentials = encryptObject({ host, port, username, password });
  order.status = "ACTIVE";
  order.deliveredAt = now.toISOString();
  order.expiresAt = new Date(now.getTime() + order.durationDays * 24 * 60 * 60 * 1000).toISOString();
  order.updatedAt = now.toISOString();
  if (order.replacementStatus === "PENDING") {
    order.replacementStatus = "APPROVED";
    order.replacementCount += 1;
    order.replacedAt = now.toISOString();
  }
  writeWallets(wallets);
  res.json({ order: safeProxyOrder(order) });
});

app.post("/api/admin/proxy-orders/:id/decline-replacement", requireAdmin, async (req, res) => {
  if (databasePool) {
    const result = await databasePool.query(`
      UPDATE proxy_orders SET replacement_status = 'DECLINED', replacement_decision_at = NOW(),
        replacement_decision_note = $2, updated_at = NOW()
      WHERE id = $1 AND replacement_status = 'PENDING' RETURNING *
    `, [req.params.id, String(req.body?.note || "").trim().slice(0, 300)]);
    if (!result.rows[0]) {
      const exists = await databasePool.query("SELECT id FROM proxy_orders WHERE id = $1", [req.params.id]);
      return res.status(exists.rowCount ? 409 : 404).json({
        error: exists.rowCount ? "This order has no pending replacement request." : "Proxy order not found."
      });
    }
    return res.json({ order: safeProxyOrder(mapProxyOrderRow(result.rows[0])) });
  }
  const wallets = readWallets();
  const order = wallets.proxyOrders.find(item => item.id === req.params.id);
  if (!order) return res.status(404).json({ error: "Proxy order not found." });
  if (order.replacementStatus !== "PENDING") {
    return res.status(409).json({ error: "This order has no pending replacement request." });
  }
  order.replacementStatus = "DECLINED";
  order.replacementDecisionAt = new Date().toISOString();
  order.replacementDecisionNote = String(req.body?.note || "").trim().slice(0, 300);
  writeWallets(wallets);
  res.json({ order: safeProxyOrder(order) });
});

app.post("/api/orders", paymentLimiter, requireCustomer, async (req, res) => {
  try {
    const { packageId, phone, customerName, paymentMethod = "mpesa" } = req.body || {};
    const email = req.session.customer.email;
    const selected = packages[packageId];
    if (!selected) return res.status(400).json({ error: "Choose a valid plan." });
    if (!isPaymentMethodEnabled(paymentMethod)) {
      return res.status(400).json({ error: "That payment method is not configured yet." });
    }
    if (paymentMethod === "mpesa" && !/^2547\d{8}$/.test(String(phone || ""))) {
      return res.status(400).json({ error: "Enter a Kenyan mobile number in 2547XXXXXXXX format." });
    }
    if (!customerName || String(customerName).trim().length < 2) {
      return res.status(400).json({ error: "Enter your name." });
    }
    if (paymentMethod !== "mpesa" && (!Number.isFinite(Number(process.env.KES_PER_USD)) || Number(process.env.KES_PER_USD) <= 0)) {
      return res.status(500).json({ error: "Configure KES_PER_USD for PayPal and crypto checkout." });
    }

    const order = {
      id: makeOrderId(),
      packageId: selected.id,
      packageName: selected.name,
      duration: selected.duration,
      devices: selected.devices,
      amountKes: selected.priceKes,
      phone: paymentMethod === "mpesa" ? String(phone) : "",
      customerName: String(customerName).trim().slice(0, 80),
      email: String(email).trim().slice(0, 160),
      status: "PENDING",
      paymentMethod: paymentMethod.toUpperCase(),
      createdAt: new Date().toISOString()
    };
    const orders = await readOrders();
    orders.unshift(order);
    await writeOrders(orders);
    res.status(201).json({ order: safeOrder(order) });
  } catch (err) {
    console.error("Order creation error:", err.message);
    res.status(500).json({ error: "Could not create order." });
  }
});

app.post("/api/orders/:id/pay/mpesa", paymentLimiter, requireCustomer, async (req, res) => {
  try {
    const orders = await readOrders();
    const order = orders.find(o => o.id === req.params.id && isCustomerOrder(o, req));
    if (!order) return res.status(404).json({ error: "Order not found." });
    if (order.paymentMethod !== "MPESA") return res.status(400).json({ error: "This order uses a different payment method." });
    if (order.status === "PAID") return res.status(409).json({ error: "This order is already paid." });

    const required = ["MPESA_SHORTCODE", "MPESA_PASSKEY", "MPESA_CALLBACK_URL"];
    for (const name of required) {
      if (!process.env[name] || process.env[name] === "replace_me") {
        return res.status(500).json({ error: `Configure ${name} in .env first.` });
      }
    }
    if (!process.env.MPESA_CALLBACK_URL.startsWith("https://")) {
      return res.status(500).json({ error: "The M-Pesa callback URL must be a public HTTPS URL." });
    }

    const token = await getDarajaToken();
    const timestamp = makeTimestamp();
    const shortcode = process.env.MPESA_SHORTCODE;
    const password = Buffer.from(`${shortcode}${process.env.MPESA_PASSKEY}${timestamp}`).toString("base64");

    const payload = {
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: "CustomerPayBillOnline",
      Amount: order.amountKes,
      PartyA: order.phone,
      PartyB: shortcode,
      PhoneNumber: order.phone,
      CallBackURL: process.env.MPESA_CALLBACK_URL,
      AccountReference: order.id,
      TransactionDesc: `ProxyHub ${order.packageName}`.slice(0, 20)
    };

    const result = await axios.post(
      `${darajaBase()}/mpesa/stkpush/v1/processrequest`,
      payload,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 20000 }
    );

    order.checkoutRequestId = result.data.CheckoutRequestID;
    order.merchantRequestId = result.data.MerchantRequestID;
    order.stkResponseCode = result.data.ResponseCode;
    order.status = "AWAITING_CUSTOMER";
    order.updatedAt = new Date().toISOString();
    await writeOrders(orders);

    res.json({ message: "STK Push request accepted. Check your phone and complete the prompt.", order: safeOrder(order) });
  } catch (err) {
    console.error("STK Push error:", err.response?.data || err.message);
    res.status(502).json({ error: err.response?.data?.errorMessage || err.response?.data?.ResponseDescription || "Could not start M-Pesa payment. Check server configuration and try again." });
  }
});

async function getPaypalAccessToken() {
  const credentials = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64");
  const response = await axios.post(`${paypalBase()}/v1/oauth2/token`, "grant_type=client_credentials", {
    headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 15000
  });
  return response.data.access_token;
}

app.post("/api/orders/:id/pay/paypal", paymentLimiter, requireCustomer, async (req, res) => {
  try {
    const orders = await readOrders();
    const order = orders.find(item => item.id === req.params.id && isCustomerOrder(item, req));
    if (!order) return res.status(404).json({ error: "Order not found." });
    if (order.paymentMethod !== "PAYPAL") return res.status(400).json({ error: "This order uses a different payment method." });
    if (order.status === "PAID") return res.status(409).json({ error: "This order is already paid." });
    if (!isPaymentMethodEnabled("paypal")) return res.status(503).json({ error: "Configure PayPal credentials first." });

    const token = await getPaypalAccessToken();
    const baseUrl = appBaseUrl();
    const response = await axios.post(`${paypalBase()}/v2/checkout/orders`, {
      intent: "CAPTURE",
      purchase_units: [{
        reference_id: order.id,
        custom_id: order.id,
        description: `${order.packageName} proxy plan`,
        amount: { currency_code: "USD", value: amountUsd(order.amountKes) }
      }],
      application_context: {
        brand_name: "ProxyHub",
        user_action: "PAY_NOW",
        return_url: `${baseUrl}/?paypal=return&order=${encodeURIComponent(order.id)}`,
        cancel_url: `${baseUrl}/?paypal=cancel&order=${encodeURIComponent(order.id)}`
      }
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 20000 });

    order.paypalOrderId = response.data.id;
    order.status = "AWAITING_CUSTOMER";
    order.updatedAt = new Date().toISOString();
    await writeOrders(orders);
    const approvalUrl = response.data.links?.find(link => link.rel === "approve")?.href;
    if (!approvalUrl) return res.status(502).json({ error: "PayPal did not return an approval link." });
    res.json({ approvalUrl });
  } catch (error) {
    console.error("PayPal order error:", error.response?.data || error.message);
    res.status(502).json({ error: error.response?.data?.message || "Could not start PayPal checkout." });
  }
});

app.post("/api/orders/:id/pay/paypal/capture", paymentLimiter, requireCustomer, async (req, res) => {
  try {
    const orders = await readOrders();
    const order = orders.find(item => item.id === req.params.id && isCustomerOrder(item, req));
    if (!order) return res.status(404).json({ error: "Order not found." });
    if (order.status === "PAID") return res.json({ order: safeOrder(order) });
    if (order.paymentMethod !== "PAYPAL" || !order.paypalOrderId) return res.status(400).json({ error: "No PayPal checkout exists for this order." });

    const token = await getPaypalAccessToken();
    const response = await axios.post(`${paypalBase()}/v2/checkout/orders/${encodeURIComponent(order.paypalOrderId)}/capture`, {}, {
      headers: { Authorization: `Bearer ${token}` }, timeout: 20000
    });
    const capture = response.data.purchase_units?.[0]?.payments?.captures?.[0];
    const expectedUsd = amountUsd(order.amountKes);
    if (capture?.status !== "COMPLETED" || capture.amount?.currency_code !== "USD" || capture.amount?.value !== expectedUsd) {
      return res.status(409).json({ error: "PayPal capture is not completed or does not match the order amount." });
    }

    order.status = "PAID";
    order.paymentReference = capture.id;
    order.paidAt = new Date().toISOString();
    order.updatedAt = order.paidAt;
    await writeOrders(orders);
    void sendPaymentNotification(order.id);
    res.json({ order: safeOrder(order) });
  } catch (error) {
    console.error("PayPal capture error:", error.response?.data || error.message);
    res.status(502).json({ error: error.response?.data?.message || "Could not confirm PayPal payment." });
  }
});

app.post("/api/orders/:id/pay/crypto", paymentLimiter, requireCustomer, async (req, res) => {
  try {
    const orders = await readOrders();
    const order = orders.find(item => item.id === req.params.id && isCustomerOrder(item, req));
    if (!order) return res.status(404).json({ error: "Order not found." });
    if (order.paymentMethod !== "CRYPTO") return res.status(400).json({ error: "This order uses a different payment method." });
    if (order.status === "PAID") return res.status(409).json({ error: "This order is already paid." });
    if (!isPaymentMethodEnabled("crypto")) return res.status(503).json({ error: "Configure Coinbase Commerce credentials first." });
    if (order.cryptoHostedUrl) return res.json({ hostedUrl: order.cryptoHostedUrl });

    const baseUrl = appBaseUrl();
    if (!isConfigured("APP_BASE_URL") || !baseUrl.startsWith("https://")) return res.status(500).json({ error: "Set APP_BASE_URL to a public HTTPS URL for Coinbase webhooks." });
    const response = await axios.post("https://api.commerce.coinbase.com/charges", {
      name: order.packageName,
      description: `${order.duration} proxy access for ${order.devices} device(s)`,
      pricing_type: "fixed_price",
      local_price: { amount: amountUsd(order.amountKes), currency: "USD" },
      metadata: { orderId: order.id, customerEmail: order.email },
      redirect_url: `${baseUrl}/?crypto=return&order=${encodeURIComponent(order.id)}`,
      cancel_url: `${baseUrl}/?crypto=cancel&order=${encodeURIComponent(order.id)}`
    }, {
      headers: { "X-CC-Api-Key": process.env.COINBASE_COMMERCE_API_KEY, "X-CC-Version": "2018-03-22", "Content-Type": "application/json" },
      timeout: 20000
    });

    order.cryptoChargeId = response.data.data.id;
    order.cryptoHostedUrl = response.data.data.hosted_url;
    order.status = "AWAITING_CUSTOMER";
    order.updatedAt = new Date().toISOString();
    await writeOrders(orders);
    res.json({ hostedUrl: order.cryptoHostedUrl });
  } catch (error) {
    console.error("Crypto checkout error:", error.response?.data || error.message);
    res.status(502).json({ error: error.response?.data?.error?.message || "Could not start crypto checkout." });
  }
});

app.post("/api/crypto/webhook", async (req, res) => {
  const signature = req.get("X-CC-Webhook-Signature") || "";
  const secret = process.env.COINBASE_COMMERCE_WEBHOOK_SECRET;
  if (!secret || !req.rawBody) return res.status(503).json({ error: "Crypto webhook is not configured." });
  const expected = crypto.createHmac("sha256", secret).update(req.rawBody).digest();
  let received;
  try { received = Buffer.from(signature, "hex"); } catch { received = Buffer.alloc(0); }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    return res.status(401).json({ error: "Invalid webhook signature." });
  }

  const event = req.body?.event;
  const charge = event?.data;
  if (!charge?.id || !["charge:confirmed", "charge:resolved"].includes(event.type)) return res.json({ received: true });
  const orders = await readOrders();
  const order = orders.find(item => item.cryptoChargeId === charge.id && item.id === charge.metadata?.orderId);
  if (!order) return res.json({ received: true });
  const amount = charge.pricing?.local;
  if (amount?.currency !== "USD" || Number(amount.amount) !== Number(amountUsd(order.amountKes))) {
    order.status = "REVIEW_REQUIRED";
    order.callbackNote = "Coinbase charge amount or currency did not match the order.";
  } else if (event.type === "charge:resolved" && order.status !== "PAID") {
    order.status = "PAID";
    order.paymentReference = charge.code || charge.id;
    order.paidAt = new Date().toISOString();
  }
  order.updatedAt = new Date().toISOString();
  await writeOrders(orders);
  if (order.status === "PAID") void sendPaymentNotification(order.id);
  res.json({ received: true });
});

// Safaricom calls this endpoint. Treat callback data as untrusted until matched
// to a locally stored order and validated. For production, add Daraja transaction
// status reconciliation and operational alerting before fulfilling high-value orders.
app.post("/api/mpesa/callback", async (req, res) => {
  try {
    const callback = req.body?.Body?.stkCallback;
    if (!callback?.CheckoutRequestID) {
      return res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid callback payload" });
    }

    const orders = await readOrders();
    const order = orders.find(o => o.paymentMethod === "MPESA" && o.checkoutRequestId === callback.CheckoutRequestID);
    if (!order) {
      console.warn("Callback did not match an order:", callback.CheckoutRequestID);
      return res.json({ ResultCode: 0, ResultDesc: "Callback received" });
    }

    // Idempotency: never process a second successful callback twice.
    if (order.status !== "PAID" && Number(callback.ResultCode) === 0) {
      const items = callback.CallbackMetadata?.Item || [];
      const getItem = name => items.find(x => x.Name === name)?.Value;
      const receipt = getItem("MpesaReceiptNumber");
      const paidAmount = Number(getItem("Amount"));
      const paidPhone = String(getItem("PhoneNumber") || "");
      if (receipt && paidAmount === order.amountKes && paidPhone === order.phone) {
        order.status = "PAID";
        order.mpesaReceipt = String(receipt);
        order.paidAt = new Date().toISOString();
      } else {
        order.status = "REVIEW_REQUIRED";
        order.callbackNote = "Callback details did not match expected amount/phone or receipt was missing.";
      }
    } else if (Number(callback.ResultCode) !== 0 && order.status !== "PAID") {
      order.status = "FAILED";
      order.failureReason = String(callback.ResultDesc || "Payment was not completed").slice(0, 200);
    }
    order.updatedAt = new Date().toISOString();
    await writeOrders(orders);
    if (order.status === "PAID") void sendPaymentNotification(order.id);
    return res.json({ ResultCode: 0, ResultDesc: "Callback received" });
  } catch (err) {
    console.error("Callback processing error:", err.message);
    return res.status(500).json({ ResultCode: 1, ResultDesc: "Callback processing error" });
  }
});

app.get("/api/orders/:id", requireCustomer, async (req, res) => {
  const order = (await readOrders()).find(o => o.id === req.params.id);
  if (!isCustomerOrder(order, req)) return res.status(404).json({ error: "Order not found." });
  res.json({ order: safeOrder(order) });
});

app.use((error, _req, res, next) => {
  console.error("Unhandled request error:", error.message);
  if (res.headersSent) return next(error);
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body must be valid JSON." });
  }
  res.status(500).json({ error: "An unexpected server error occurred." });
});

app.get("/health", (_req, res) => res.json({ ok: true, database: databasePool ? "postgresql" : "local-file" }));

async function startServer() {
  if (process.env.NODE_ENV === "production" && !databasePool) {
    throw new Error("Set DATABASE_URL before starting ProxyHub in production.");
  }
  if (process.env.NODE_ENV === "production") {
    const required = [
      "DATA_ENCRYPTION_KEY", "ADMIN_API_KEY", "PAYSTACK_SECRET_KEY", "APP_BASE_URL",
      "KES_PER_USD", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS",
      "EMAILJS_SERVICE_ID", "EMAILJS_TEMPLATE_ID", "EMAILJS_PUBLIC_KEY", "EMAILJS_PRIVATE_KEY"
    ];
    const missing = required.filter(name => !isConfigured(name));
    if (missing.length) {
      throw new Error(`Configure these production settings before launch: ${missing.join(", ")}.`);
    }
    if (!appBaseUrl().startsWith("https://") || !Number.isFinite(Number(process.env.KES_PER_USD)) ||
        Number(process.env.KES_PER_USD) <= 0) {
      throw new Error("Production requires an HTTPS APP_BASE_URL and positive KES_PER_USD.");
    }
  }
  if (databasePool) {
    await initializeDatabase();
  } else {
    console.warn("DATABASE_URL is unset; using local JSON files for development only.");
  }
  const expiryTimer = setInterval(() => {
    void expireProxyOrders().catch(error => console.error("Proxy expiry task failed:", error.message));
  }, 60 * 1000);
  expiryTimer.unref();
  app.listen(PORT, () => {
    console.log(`ProxyHub running on http://localhost:${PORT}`);
  });
}

startServer().catch(error => {
  console.error("ProxyHub startup failed:", error.message);
  process.exitCode = 1;
});
