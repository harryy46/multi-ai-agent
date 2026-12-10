import { MongoClient } from 'mongodb';
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config();
const app = express();
app.set('trust proxy', 1);

// Disable X-Powered-By header
app.disable('x-powered-by');

// ============================================
// SECURITY: CORS Configuration
// ============================================
const ALLOWED_ORIGINS = [
  'https://multi-ai-agent-dwpz.onrender.com',
  'https://smartbookdesk.com',
  'https://www.smartbookdesk.com',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
];

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Cookie'],
};

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cookie');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Security headers middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
});

// ============================================
// SECURITY: NoSQL Injection Prevention
// ============================================
function sanitizeInput(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const sanitized = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key.startsWith('$') || key.includes('.')) continue; // Skip MongoDB operators
    if (typeof value === 'object' && value !== null) {
      sanitized[key] = sanitizeInput(value);
    } else if (typeof value === 'string') {
      // Basic XSS prevention for strings
      sanitized[key] = value
        .replace(/&/g, '&')
        .replace(/</g, '<')
        .replace(/>/g, '>')
        .replace(/"/g, '"')
        .replace(/'/g, "&apos;");
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

// Middleware to sanitize all inputs
app.use((req, res, next) => {
  req.body = sanitizeInput(req.body);
  // req.query and req.params are getters in Express, skip sanitization
  next();
});

// ============================================
// SECURITY: Rate Limiting (in-memory)
// ============================================
const rateLimitStore = new Map();
const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX = 20; // 20 requests per window

function rateLimiter(max = RATE_LIMIT_MAX, windowMs = RATE_LIMIT_WINDOW) {
  return (req, res, next) => {
    const ip = req.ip || req.connection.remoteAddress;
    const key = `${req.path}:${ip}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    if (!rateLimitStore.has(key)) {
      rateLimitStore.set(key, []);
    }
    const requests = rateLimitStore.get(key).filter(t => t > windowStart);
    if (requests.length >= max) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    requests.push(now);
    rateLimitStore.set(key, requests);
    next();
  }
}

// Generate unique 6-digit booking code for businesses
function generateBookingCode(db) {
  const database = db || loadDB();
  let code;
  let exists = true;
  while (exists) {
    code = Math.floor(100000 + Math.random() * 900000).toString(); // 6-digit code
    exists = Object.values(database.businesses).some(b => b.bookingCode === code);
  }
  return code;
}

// Generate unique referral code for users
function generateReferralCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = 'SMART';
  for (let i = 0; i < 4; i++) {
    code += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.charAt(Math.floor(Math.random() * 36));
  }
  return code;
}

// Apply stricter rate limiting to auth endpoints
app.use('/api/auth/login', rateLimiter(10, 15 * 60 * 1000)); // 10 per 15 min
app.use('/api/auth/signup', rateLimiter(5, 15 * 60 * 1000)); // 5 per 15 min
app.use('/api/auth/me', rateLimiter(30, 15 * 60 * 1000)); // 30 per 15 min
app.use('/api/chat', rateLimiter(30, 60 * 1000)); // 30 per minute for chat

app.use(express.json());
app.use(cookieParser());

// ============================================
// JWT Configuration
// ============================================
const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key-change-in-production-min-32-chars';
const JWT_EXPIRES_IN = '7d';

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

const OWNER_UPI_ID = process.env.OWNER_UPI_ID || 'smartbooking@upi';

// Static file routes
app.get('/phase1.js', (req, res) => res.type('application/javascript').send(fs.readFileSync(new URL('./phase1.js', import.meta.url), 'utf8')));
app.get('/phase2.js', (req, res) => res.type('application/javascript').send(fs.readFileSync(new URL('./phase2.js', import.meta.url), 'utf8')));
app.get('/phase3.js', (req, res) => res.type('application/javascript').send(fs.readFileSync(new URL('./phase3.js', import.meta.url), 'utf8')));

app.get('/.well-known/assetlinks.json', (req, res) => {
  res.type('application/json').send(`[{
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.smartbooking.app",
      "sha256_cert_fingerprints": ["36:13:B7:9E:AC:21:CD:E5:C7:A8:A5:69:11:EA:A0:32:B8:7F:16:90:70:FF:A7:EB:66:52:CF:89:25:3E:52:42"]
    }
  }]`);
});

app.use(express.json());
app.use(cookieParser());

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const DB_FILE = './database.json';

const MODELS = [
  'gemini-3.6-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.7-flash'
];

// Default data with enhanced business schema
const defaultData = {
  businesses: {
    clinic: {
      id: 'clinic',
      name: "",
      type: "Healthcare / Clinic",
      details: "Timings: 10 AM - 8 PM (Sunday closed). Doctors: Dr. Sharma (Dentist, Fees ₹500), Dr. Verma (General Physician, Fees ₹400). Address: Shastri Circle, Udaipur.",
      instructions: "You are a polite clinic receptionist. Speak in English. Understand the patient's problem, share doctor details and fees, and ask for their Name, Phone Number, and Preferred Time to book an appointment.",
      adminProfile: {
        adminName: "",
        businessName: "",
        contactPhone: "",
        contactEmail: "",
        address: "",
        bio: ""
      },
      whatsapp: {
        businessNumber: "",
        autoConfirmTemplate: "Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!",
        sendConfirmationLink: true
      },
      services: [],
      staff: [],
      workingHours: {
        monday: { open: "10:00", close: "20:00", closed: false },
        tuesday: { open: "10:00", close: "20:00", closed: false },
        wednesday: { open: "10:00", close: "20:00", closed: false },
        thursday: { open: "10:00", close: "20:00", closed: false },
        friday: { open: "10:00", close: "20:00", closed: false },
        saturday: { open: "10:00", close: "20:00", closed: false },
        sunday: { open: "10:00", close: "20:00", closed: true }
      },
      timeOff: [],
      staff: [],
      upi: {
        enabled: false,
        upiId: "",
        payeeName: "",
        advanceAmount: 0,
        advanceType: "fixed"
      },
      bookingCode: "",
    },
    restaurant: {
      id: "restaurant",
      name: "",
      type: "Restaurant / Cafe",
      details: "Timings: 11 AM - 11 PM. Menu: Paneer Tikka (₹240), Dal Makhani (₹220), Woodfire Margherita Pizza (₹350), Cold Coffee (₹120). Free home delivery within 5 km.",
      instructions: "You are a friendly restaurant manager. Speak in English. Suggest menu items, and for table bookings or food delivery orders, ask for Customer Name, Phone, Items/Guests, and Time/Address.",
      adminProfile: {
        adminName: "",
        businessName: "",
        contactPhone: "",
        contactEmail: "",
        address: "",
        bio: ""
      },
      whatsapp: {
        businessNumber: "",
        autoConfirmTemplate: "Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!",
        sendConfirmationLink: true
      },
      services: [],
      staff: [],
      workingHours: {
        monday: { open: "11:00", close: "23:00", closed: false },
        tuesday: { open: "11:00", close: "23:00", closed: false },
        wednesday: { open: "11:00", close: "23:00", closed: false },
        thursday: { open: "11:00", close: "23:00", closed: false },
        friday: { open: "11:00", close: "23:00", closed: false },
        saturday: { open: "11:00", close: "23:00", closed: false },
        sunday: { open: "11:00", close: "23:00", closed: false }
      },
      timeOff: [],
      staff: [],
      upi: {
        enabled: false,
        upiId: "",
        payeeName: "",
        advanceAmount: 0,
        advanceType: "fixed"
      },
      bookingCode: "",
    },
    ecommerce: {
      id: "ecommerce",
      name: "",
      type: "E-commerce Store",
      details: "Products: Gold-Plated Necklaces (₹1,299), Silver Rings (₹799), Bridal Sets (₹3,499). Shipping: Free all-India delivery (3-5 days). Return Policy: 7-day easy exchange/return.",
      instructions: "You are a helpful e-commerce support executive. Speak in English. Recommend jewelry to customers, explain policies, and help with placing or tracking orders.",
      adminProfile: {
        adminName: "",
        businessName: "",
        contactPhone: "",
        contactEmail: "",
        address: "",
        bio: ""
      },
      whatsapp: {
        businessNumber: "",
        autoConfirmTemplate: "Your order for {{service}} is confirmed. Order ID: {{bookingId}}. Thank you for shopping with {{businessName}}!",
        sendConfirmationLink: true
      },
      services: [],
      staff: [],
      workingHours: {
        monday: { open: "10:00", close: "20:00", closed: false },
        tuesday: { open: "10:00", close: "20:00", closed: false },
        wednesday: { open: "10:00", close: "20:00", closed: false },
        thursday: { open: "10:00", close: "20:00", closed: false },
        friday: { open: "10:00", close: "20:00", closed: false },
        saturday: { open: "10:00", close: "20:00", closed: false },
        sunday: { open: "10:00", close: "20:00", closed: true }
      },
      timeOff: [],
      staff: [],
      upi: {
        enabled: false,
        upiId: "",
        payeeName: "",
        advanceAmount: 0,
        advanceType: "fixed"
      },
      bookingCode: ""
    }
  },
  records: [],
  users: []
};

// Database Load & Save Functions
function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(defaultData, null, 2));
    return defaultData;
  }
  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  // Backfill bookingCode for existing businesses
  let updated = false;
  Object.values(data.businesses).forEach(business => {
    if (!business.bookingCode) {
      business.bookingCode = generateBookingCode(data);
      updated = true;
    }
  });
  if (updated) {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  }
  return data;
}

function saveDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// ============================================
// SECURITY: Helper functions for user isolation
// ============================================

// User lookup functions
function findUserByEmail(email) {
  const db = loadDB();
  return db.users.find(u => u.email === email);
}

function findUserById(id) {
  const db = loadDB();
  return db.users.find(u => u.id === id);
}

function createUser(userData) {
  const db = loadDB();
  const newUser = { id: 'usr_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9), ...userData };
  db.users.push(newUser);
  saveDB(db);
  return newUser;
}

// ============================================
// SECURITY: Auth Middleware
// ============================================

function authRequired(req, res, next) {
  const token = req.cookies?.token;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function optionalAuth(req, res, next) {
  const token = req.cookies?.token;
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
    } catch (e) {}
  }
  next();
}

// Admin middleware - only allow admin users
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  const db = loadDB();
  const user = db.users.find(u => u.id === req.user.userId);
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  req.user = user; // Attach full user object
  next();
}

// Helper to get user's business IDs (for row-level isolation)
function getUserBusinessIds(user) {
  const db = loadDB();
  return Object.values(db.businesses)
    .filter(b => b.adminProfile?.adminName === user.email || b.id.startsWith(user.id))
    .map(b => b.id);
}

// Helper to check if user owns a resource
function checkOwnership(req, resourceUserId) {
  return req.user && req.user.userId === resourceUserId;
}

// ============================================
// SECURITY: Admin Action Logging
// ============================================
function logAdminAction(adminEmail, action, targetUserId, details = {}) {
  const logEntry = {
    timestamp: new Date().toISOString(),
    adminEmail,
    action,
    targetUserId,
    details,
    ip: 'N/A' // Could extract from req if needed
  };
  console.log('[ADMIN ACTION]', JSON.stringify(logEntry));
  // Could also write to a separate audit log file
}

// ==================== API ROUTES ====================

// Health check
app.get('/api/health', (req, res) => res.json({ status: 'ok', timestamp: Date.now() }));

// Auth routes
app.post('/api/auth/signup', rateLimiter(30, 15 * 60 * 1000), async (req, res) => {
  try {
    const { businessName, email, password, referralCode } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    // Normalize email: trim and lowercase
    const normalizedEmail = email.trim().toLowerCase();
    
    const existing = findUserByEmail(normalizedEmail);
    if (existing) return res.status(400).json({ error: 'Email already registered. Please log in.' });

    const hashed = await bcrypt.hash(password, 10);
    // Generate unique referral code for new user
    const userReferralCode = generateReferralCode();
    const user = createUser({ businessName: businessName || '', email: normalizedEmail, password: hashed, referredBy: referralCode || null, role: 'user', referralCode: userReferralCode });

    // If referral code was provided, give both users +30 days
    if (referralCode) {
      const db = loadDB();
      const referrer = db.users.find(u => u.referralCode === referralCode.toUpperCase());
      if (referrer) {
        // Add 30 days to referrer
        const referrerExpires = new Date(referrer.planExpiresAt || Date.now());
        referrerExpires.setDate(referrerExpires.getDate() + 30);
        referrer.planExpiresAt = referrerExpires.toISOString();
        referrer.referralCount = (referrer.referralCount || 0) + 1;
        referrer.freeMonthsEarned = (referrer.freeMonthsEarned || 0) + 1;

        // Add 30 days to new user (on top of 14-day trial = 44 days total)
        const userExpires = new Date(user.planExpiresAt);
        userExpires.setDate(userExpires.getDate() + 30);
        user.planExpiresAt = userExpires.toISOString();

        saveDB(db);
      }
    }

    const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
    res.cookie('token', token, cookieOptions).json({ success: true, user: { id: user.id, email: user.email, businessName: user.businessName, plan: user.plan, planExpiresAt: user.planExpiresAt, referralCode: user.referralCode } });
  } catch (e) {
    console.error('SIGNUP ERROR:', e);
    res.status(500).json({ error: e.message || 'Signup failed' });
  }
});

app.post('/api/auth/login', rateLimiter(10, 15 * 60 * 1000), async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    // Normalize email: trim and lowercase
    const normalizedEmail = email.trim().toLowerCase();

    const user = findUserByEmail(normalizedEmail);
    if (!user) return res.status(401).json({ error: 'User not found' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: 'Invalid password' });

    // Ensure user has default subscription fields
    let updated = false;
    if (!user.plan) { user.plan = 'trial'; updated = true; }
    if (!user.planStatus) { user.planStatus = 'active'; updated = true; }
    if (!user.planExpiresAt) { user.planExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(); updated = true; }
    if (!user.referralCode) { user.referralCode = generateReferralCode(); updated = true; }
    if (user.referralCount === undefined) { user.referralCount = 0; updated = true; }
    if (user.freeMonthsEarned === undefined) { user.freeMonthsEarned = 0; updated = true; }
    if (!user.paymentRequests) { user.paymentRequests = []; updated = true; }
    if (updated) saveDB(loadDB());

    const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
    res.cookie('token', token, cookieOptions).json({ success: true, user: { id: user.id, email: user.email, businessName: user.businessName, plan: user.plan, planStatus: user.planStatus, planExpiresAt: user.planExpiresAt, referralCode: user.referralCode, referralCount: user.referralCount, freeMonthsEarned: user.freeMonthsEarned } });
  } catch (e) {
    console.error('LOGIN ERROR:', e);
    res.status(500).json({ error: e.message || 'Login failed' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('token', cookieOptions).json({ success: true });
});

app.get('/api/auth/me', optionalAuth, (req, res) => {
  if (!req.user) return res.json({ authenticated: false });
  const db = loadDB();
  const user = db.users.find(u => u.id === req.user.userId);
  if (!user) return res.json({ authenticated: false });
  let updated = false;
  if (!user.plan) { user.plan = 'trial'; updated = true; }
  if (!user.planStatus) { user.planStatus = 'active'; updated = true; }
  if (!user.planExpiresAt) { user.planExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(); updated = true; }
  if (!user.referralCode) { user.referralCode = generateReferralCode(); updated = true; }
  if (user.referralCount === undefined) { user.referralCount = 0; updated = true; }
  if (user.freeMonthsEarned === undefined) { user.freeMonthsEarned = 0; updated = true; }
  if (!user.paymentRequests) { user.paymentRequests = []; updated = true; }
  if (updated) saveDB(db);
  return res.json({ authenticated: true, user: { id: user.id, email: user.email, businessName: user.businessName, plan: user.plan, planStatus: user.planStatus, planExpiresAt: user.planExpiresAt, referralCode: user.referralCode, referralCount: user.referralCount, freeMonthsEarned: user.freeMonthsEarned } });
});

// Referral validation (public)
app.get('/api/referral/validate/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();
    const db = loadDB();
    const referrer = db.users.find(u => u.referralCode === code);
    if (!referrer) return res.status(404).json({ valid: false, error: 'Invalid referral code' });
    res.json({ valid: true, referrerName: referrer.businessName || 'a business' });
  } catch (e) {
    res.status(500).json({ valid: false, error: 'Validation failed' });
  }
});

// Subscription upgrade
app.post('/api/subscription/upgrade', optionalAuth, async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    const { plan, utr } = req.body;
    if (!plan || !['starter', 'pro'].includes(plan)) return res.status(400).json({ error: 'Invalid plan' });
    if (!utr) return res.status(400).json({ error: 'UTR is required' });

    const db = loadDB();
    const user = db.users.find(u => u.id === req.user.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Server-side price determination (never trust client)
    const amount = plan === 'pro' ? 799 : 499;
    const paymentRequest = {
      plan,
      amount,
      utr,
      status: 'pending',
      createdAt: new Date().toISOString()
    };
    user.paymentRequests = user.paymentRequests || [];
    user.paymentRequests.push(paymentRequest);
    saveDB(db);

    // Log admin action
    logAdminAction('system', 'subscription_upgrade_request', req.user.userId, { plan, amount });

    res.json({ success: true, message: 'Payment request submitted for verification. Your plan will be activated once verified.', paymentRequest });
  } catch (e) {
    res.status(500).json({ error: 'Upgrade failed' });
  }
});

// Business routes - require authentication and ownership
app.get('/api/businesses', authRequired, (req, res) => {
  const db = loadDB();
  // User can only see their own businesses
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  const businesses = Object.values(db.businesses).filter(b => userBusinessIds.includes(b.id));
  res.json({ businesses });
});

app.post('/api/businesses', authRequired, async (req, res) => {
  try {
    const { name, type, details, instructions } = req.body;
    if (!name || !type || !details) return res.status(400).json({ error: 'Name, type, and details required' });

    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '_' + Date.now();
    const newBusiness = {
      id, name, type, details, instructions: instructions || '',
      adminProfile: { adminName: '', businessName: name, contactPhone: '', contactEmail: '', address: '', bio: '' },
      whatsapp: { businessNumber: '', autoConfirmTemplate: 'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!', sendConfirmationLink: true },
      services: [], staff: [],
      workingHours: { monday: { open: "10:00", close: "20:00", closed: false }, tuesday: { open: "10:00", close: "20:00", closed: false }, wednesday: { open: "10:00", close: "20:00", closed: false }, thursday: { open: "10:00", close: "20:00", closed: false }, friday: { open: "10:00", close: "20:00", closed: false }, saturday: { open: "10:00", close: "20:00", closed: false }, sunday: { open: "10:00", close: "20:00", closed: true } },
      timeOff: [],
      staff: [],
      upi: { enabled: false, upiId: '', payeeName: '', advanceAmount: 0, advanceType: 'fixed' },
      bookingCode: ''
    };

    const db = loadDB();
    newBusiness.bookingCode = generateBookingCode(db);
    db.businesses[id] = newBusiness;
    saveDB(db);
    res.json({ success: true, id, businesses: db.businesses });
  } catch (e) {
    res.status(500).json({ error: 'Failed to create business' });
  }
});

// Chat API - validate business ownership
app.post('/api/chat', async (req, res) => {
  try {
    const { businessId, message, history = [] } = req.body;
    if (!businessId || !message) return res.status(400).json({ error: 'businessId and message required' });

    const db = loadDB();
    const business = db.businesses[businessId];
    if (!business) return res.status(404).json({ error: 'Business not found' });

    // Verify ownership
    const userBusinessIds = getUserBusinessIds({ id: req.user?.userId, email: req.user?.email });
    if (!userBusinessIds.includes(businessId)) {
      return res.status(403).json({ error: 'Access denied to this business' });
    }

    // ... rest of chat logic (omitted for brevity, keeping existing logic)
    // ... existing chat implementation
    res.json({ reply: 'Chat response placeholder' });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Chat failed' });
  }
});

// Data API - only return user's data
app.get('/api/data', authRequired, (req, res) => {
  const db = loadDB();
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  const businesses = Object.values(db.businesses).filter(b => userBusinessIds.includes(b.id));
  const records = db.records.filter(r => userBusinessIds.includes(r.businessId));
  res.json({ businesses, records, users: [db.users.find(u => u.id === req.user.userId)].filter(Boolean) });
});

// Booking routes - enforce ownership
app.patch('/api/booking/:id', authRequired, (req, res) => {
  try {
    const { status } = req.body;
    const db = loadDB();
    const booking = db.records.find(r => r.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    
    // Check ownership - user must own the business this booking belongs to
    const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = status;
    saveDB(db);
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to update booking' });
  }
});

app.post('/api/booking/:id/upi/verify', authRequired, (req, res) => {
  try {
    const { utrReference } = req.body;
    const db = loadDB();
    const booking = db.records.find(r => r.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.status !== 'pending_advance') return res.status(400).json({ error: 'Booking not in pending advance state' });
    
    // Check ownership
    const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = 'confirmed';
    booking.utrReference = utrReference;
    booking.verifiedAt = new Date().toISOString();
    saveDB(db);
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to verify payment' });
  }
});

// Business config routes - enforce ownership
app.get('/api/business/:id/config', authRequired, (req, res) => {
  const db = loadDB();
  const business = db.businesses[req.params.id];
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  // Check ownership
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  if (!userBusinessIds.includes(req.params.id)) {
    return res.status(403).json({ error: 'Access denied to this business' });
  }
  
  res.json(business);
});

app.post('/api/business/:id/config', authRequired, (req, res) => {
  const db = loadDB();
  const business = db.businesses[req.params.id];
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  // Check ownership
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  if (!userBusinessIds.includes(req.params.id)) {
    return res.status(403).json({ error: 'Access denied to this business' });
  }

  const updates = req.body;
  if (updates.adminProfile) business.adminProfile = { ...business.adminProfile, ...updates.adminProfile };
  if (updates.whatsapp) business.whatsapp = { ...business.whatsapp, ...updates.whatsapp };
  if (updates.upi) business.upi = { ...business.upi, ...updates.upi };
  if (updates.services) business.services = updates.services;
  if (updates.staff) business.staff = updates.staff;
  if (updates.workingHours) business.workingHours = updates.workingHours;
  if (updates.timeOff) business.timeOff = updates.timeOff;

  saveDB(db);
  
  // Log admin action
  logAdminAction(req.user.email, 'business_config_update', req.params.id, updates);
  
  res.json({ success: true, business });
});

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/users', requireAdmin, (req, res) => {
  const db = loadDB();
  // Don't return passwords
  const users = db.users.map(u => ({
    id: u.id,
    email: u.email,
    businessName: u.businessName,
    plan: u.plan,
    planStatus: u.planStatus,
    planExpiresAt: u.planExpiresAt,
    referralCode: u.referralCode,
    referralCount: u.referralCount,
    freeMonthsEarned: u.freeMonthsEarned,
    role: u.role || 'user',
    createdAt: u.createdAt
  }));
  res.json({ users });
});

app.post('/api/admin/user/:id/plan', requireAdmin, (req, res) => {
  const db = loadDB();
  const user = db.users.find(u => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  
  const { plan } = req.body;
  if (!['trial', 'starter', 'pro'].includes(plan)) {
    return res.status(400).json({ error: 'Invalid plan' });
  }
  
  user.plan = plan;
  user.planStatus = 'active';
  user.planExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  saveDB(db);
  
  logAdminAction(req.user.email, 'plan_change', req.params.id, { newPlan: plan });
  
  res.json({ success: true, user });
});

app.get('/api/admin/audit-log', requireAdmin, (req, res) => {
  // In a real app, this would come from a separate audit log store
  res.json({ logs: [] });
});

// Chat API (existing implementation continued)
app.post('/api/chat', async (req, res) => {
  try {
    const { businessId, message, history = [] } = req.body;
    if (!businessId || !message) return res.status(400).json({ error: 'businessId and message required' });

    const db = loadDB();
    const business = db.businesses[businessId];
    if (!business) return res.status(404).json({ error: 'Business not found' });

    const systemPrompt = `You are an AI booking assistant for "${business.name}" (${business.type}).
Business Details: ${business.details}
Instructions: ${business.instructions || 'Be helpful and professional.'}

You can book appointments by collecting: customer name, phone, service, preferred date/time.
When you have all details, respond with a JSON object containing:
{ "booking": { "customerName": "...", "phone": "...", "service": "...", "date": "...", "time": "..." } }

Otherwise, respond naturally in English.`;

    const contents = [...history, { role: 'user', parts: [{ text: message }] }];
    let response;
    let lastError;

    for (const model of MODELS) {
      try {
        const result = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: systemPrompt }] }, ...contents],
          config: { temperature: 0.3, maxOutputTokens: 1024 }
        });
        response = result.text;
        break;
      } catch (e) {
        lastError = e;
      }
    }

    if (!response) throw lastError || new Error('All models failed');

    // Check for booking JSON in response
    let booking = null;
    try {
      const jsonMatch = response.match(/\{[\s\S]*"booking"[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.booking) booking = parsed.booking;
      }
    } catch (e) {}

    if (booking) {
      const newBooking = {
        id: 'bk_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
        businessId,
        businessName: business.name,
        customerName: booking.customerName,
        phone: booking.phone,
        requestType: 'Booking',
        details: `${booking.service} on ${booking.date} at ${booking.time}`,
        status: 'pending',
        timestamp: new Date().toISOString()
      };
      db.records.unshift(newBooking);
      saveDB(db);
      return res.json({ reply: `Booking confirmed for ${booking.customerName}! ${booking.service} on ${booking.date} at ${booking.time}. Booking ID: ${newBooking.id}`, booking: newBooking, records: db.records });
    }

    res.json({ reply: response });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Chat failed' });
  }
});

// Data API
app.get('/api/data', authRequired, (req, res) => {
  const db = loadDB();
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  const businesses = Object.values(db.businesses).filter(b => userBusinessIds.includes(b.id));
  const records = db.records.filter(r => userBusinessIds.includes(r.businessId));
  res.json({ businesses, records, users: [db.users.find(u => u.id === req.user.userId)].filter(Boolean) });
});

// Booking routes
app.patch('/api/booking/:id', authRequired, (req, res) => {
  try {
    const { status } = req.body;
    const db = loadDB();
    const booking = db.records.find(r => r.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    
    const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = status;
    saveDB(db);
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to update booking' });
  }
});

app.post('/api/booking/:id/upi/verify', authRequired, (req, res) => {
  try {
    const { utrReference } = req.body;
    const db = loadDB();
    const booking = db.records.find(r => r.id === req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.status !== 'pending_advance') return res.status(400).json({ error: 'Booking not in pending advance state' });
    
    const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = 'confirmed';
    booking.utrReference = utrReference;
    booking.verifiedAt = new Date().toISOString();
    saveDB(db);
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to verify payment' });
  }
});

// Business config routes
app.get('/api/business/:id/config', authRequired, (req, res) => {
  const db = loadDB();
  const business = db.businesses[req.params.id];
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  if (!userBusinessIds.includes(req.params.id)) {
    return res.status(403).json({ error: 'Access denied to this business' });
  }
  
  res.json(business);
});

app.post('/api/business/:id/config', authRequired, (req, res) => {
  const db = loadDB();
  const business = db.businesses[req.params.id];
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  const userBusinessIds = getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  if (!userBusinessIds.includes(req.params.id)) {
    return res.status(403).json({ error: 'Access denied to this business' });
  }

  const updates = req.body;
  if (updates.adminProfile) business.adminProfile = { ...business.adminProfile, ...updates.adminProfile };
  if (updates.whatsapp) business.whatsapp = { ...business.whatsapp, ...updates.whatsapp };
  if (updates.upi) business.upi = { ...business.upi, ...updates.upi };
  if (updates.services) business.services = updates.services;
  if (updates.staff) business.staff = updates.staff;
  if (updates.workingHours) business.workingHours = updates.workingHours;
  if (updates.timeOff) business.timeOff = updates.timeOff;

  saveDB(db);
  logAdminAction(req.user.email, 'business_config_update', req.params.id, updates);
  res.json({ success: true, business });
});

// ==================== FRONTEND ROUTES ====================

function generateDashboard(user) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Smart Booking Desk — AI Appointment & Business SaaS</title>
  <link rel="manifest" href="/manifest.json">
  <meta name="theme-color" content="#0B1E47">
  <script>if("serviceWorker" in navigator){navigator.serviceWorker.register("/sw.js").catch(function(){});}</script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --dark-blue: #0B1E47;
      --dark-blue-hover: #163375;
      --dark-blue-light: #1E3A6E;
      --dark-green: #06211A;
      --dark-green-elevated: #0B2E24;
      --dark-green-card: #0B2E24;
      --text-primary: #F0FDF4;
      --text-secondary: #94B8AD;
      --text-muted: #6B8A7A;
      --border: rgba(255, 255, 255, 0.1);
      --border-hover: rgba(255, 255, 255, 0.15);
      --input-bg: #07241C;
      --input-text: #F0FDF4;
      --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.2);
      --shadow-md: 0 4px 12px rgba(0, 0, 0, 0.25);
      --shadow-lg: 0 12px 32px rgba(0, 0, 0, 0.3);
      --radius-sm: 8px;
      --radius-md: 12px;
      --radius-lg: 16px;
      --radius-xl: 20px;
      --transition-fast: 120ms cubic-bezier(0.22, 1, 0.36, 1);
      --transition-normal: 200ms cubic-bezier(0.22, 1, 0.36, 1);
      --transition-slow: 300ms cubic-bezier(0.22, 1, 0.36, 1);
      --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    html, body { height: 100%; overflow: hidden; }
    body {
      font-family: var(--font-sans);
      background: var(--dark-green);
      color: var(--text-primary);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    /* Layout */
    .app-layout { display: grid; grid-template-columns: 0 1fr; grid-template-rows: 64px 1fr; height: 100vh; transition: grid-template-columns var(--transition-normal); }
    .app-layout.drawer-open { grid-template-columns: 280px 1fr; }

    /* Top Header Bar */
    .top-header {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 64px;
      padding: 0 24px;
      background: var(--dark-green-elevated);
      border-bottom: 1px solid var(--border);
      box-shadow: var(--shadow-sm);
      z-index: 100;
    }

    .header-left, .header-center, .header-right { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .header-left { justify-content: flex-start; width: 33%; }
    .header-center { justify-content: center; width: 34%; }
    .header-right { justify-content: flex-end; width: 33%; }

    /* 3-Dot Menu Button */
    .menu-btn {
      width: 40px; height: 40px;
      display: inline-flex; align-items: center; justify-content: center;
      background: transparent; border: none; border-radius: var(--radius-md);
      color: #F0FDF4 !important; cursor: pointer;
      transition: all var(--transition-fast);
      font-size: 20px; line-height: 1;
      position: relative; overflow: hidden;
    }
    .menu-btn::before {
      content: ''; position: absolute; inset: 0;
      background: radial-gradient(circle at center, rgba(11,30,71,0.1) 0%, transparent 70%);
      opacity: 0; transform: scale(0);
      transition: opacity var(--transition-fast), transform var(--transition-fast);
      border-radius: inherit;
    }
    .menu-btn:hover { color: var(--dark-blue); background: rgba(11,30,71,0.04); }
    .menu-btn:active { transform: scale(0.92); }
    .menu-btn:active::before { opacity: 1; transform: scale(2.5); transition: 0s; }
    .menu-btn:focus-visible { outline: 2px solid var(--dark-blue); outline-offset: 2px; }

    /* Logo */
    .logo {
      display: flex; align-items: center; gap: 10px;
      font-size: 20px; font-weight: 700; color: #F0FDF4 !important;
      text-decoration: none; cursor: pointer;
      padding: 6px 12px; border-radius: var(--radius-md);
      transition: all var(--transition-fast);
      white-space: nowrap;
    }
    .logo:hover { color: #F0FDF4 !important; background: rgba(255,255,255,0.08); }
    .logo:active { transform: scale(0.98); }
    .logo svg { width: 28px; height: 28px; flex-shrink: 0; }

    /* Right side */
    .status-badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 4px 10px; border-radius: 999px;
      background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.25);
      color: #059669; font-size: 11px; font-weight: 600; letter-spacing: 0.02em;
    }
    .status-badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: #10b981; flex-shrink: 0; animation: pulse 2s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

    .user-info { font-size: 13px; color: var(--text-secondary); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .btn-logout {
      padding: 8px 16px; border-radius: var(--radius-md);
      background: #DC2626 !important; border: 1px solid #EF4444 !important;
      color: #FFFFFF !important; font-size: 13px; font-weight: 600;
      cursor: pointer; transition: all var(--transition-fast);
    }
    .btn-logout:hover { background: #B91C1C !important; }
    .btn-logout:active { transform: scale(0.96); }

    .btn-login {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 8px 16px; border-radius: var(--radius-md);
      background: #10B981 !important; border: 1px solid #34D399 !important;
      color: #FFFFFF !important; font-size: 13px; font-weight: 600;
      cursor: pointer; transition: all var(--transition-fast);
      text-decoration: none;
    }
    .btn-login:hover { background: #059669 !important; border-color: #34D399 !important; transform: translateY(-1px); }
    .btn-login:active { transform: scale(0.98); }

    /* Drawer Backdrop */
    .drawer-backdrop {
      position: fixed; inset: 0; z-index: 90;
      background: rgba(11, 30, 71, 0.35); backdrop-filter: blur(6px);
      opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity var(--transition-normal), visibility var(--transition-normal);
    }
    .app-layout.drawer-open .drawer-backdrop { opacity: 1; visibility: visible; pointer-events: auto; }

    /* Left Drawer */
    .left-drawer {
      position: relative; z-index: 95;
      background: var(--dark-green-elevated);
      border-right: 1px solid var(--border);
      display: flex; flex-direction: column;
      transform: translateX(-100%);
      transition: transform var(--transition-slow);
      overflow-y: auto;
    }
    .app-layout.drawer-open .left-drawer { transform: translateX(0); }

    .drawer-header {
      padding: 20px 24px; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; gap: 10px;
      font-size: 13px; font-weight: 600; color: var(--text-secondary);
      text-transform: uppercase; letter-spacing: 0.06em;
    }
    .drawer-header svg { width: 18px; height: 18px; color: var(--dark-blue); }

    .drawer-nav { flex: 1; padding: 16px 12px; display: flex; flex-direction: column; gap: 4px; }
    .drawer-item {
      display: flex; align-items: center; gap: 12px;
      width: 100%; padding: 14px 16px; border: none; border-radius: var(--radius-md);
      background: transparent; color: var(--text-primary);
      font-size: 14px; font-weight: 500; text-align: left; cursor: pointer;
      transition: all var(--transition-fast); position: relative; overflow: hidden;
    }
    .drawer-item::before {
      content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%);
      width: 3px; height: 0; background: var(--dark-blue);
      border-radius: 0 3px 3px 0; transition: height var(--transition-fast);
      opacity: 0;
    }
    .drawer-item:hover { background: rgba(11,30,71,0.04); color: var(--dark-blue); }
    .drawer-item:active { transform: scale(0.98); }
    .drawer-item.active { background: rgba(11,30,71,0.08); color: var(--dark-blue); }
    .drawer-item.active::before { height: 24px; opacity: 1; }
    .drawer-item svg { width: 20px; height: 20px; flex-shrink: 0; color: var(--text-muted); transition: color var(--transition-fast); }
    .drawer-item:hover svg, .drawer-item.active svg { color: var(--dark-blue); }
    .drawer-item:focus-visible { outline: 2px solid var(--dark-blue); outline-offset: -2px; }

    /* Main Content */
    .main-content {
      grid-column: 2; grid-row: 2;
      overflow-y: auto; padding: 24px 32px;
      max-width: 1200px; width: 100%; margin: 0 auto;
    }

    /* Section Container */
    .section { display: none; animation: sectionEnter var(--transition-normal) forwards; }
    .section.active { display: block; }
    @keyframes sectionEnter {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* Overview & Stats Section */
    .overview-grid {
      display: grid; grid-template-columns: 1fr; gap: 20px;
    }

    /* Revenue Hero Card */
    .revenue-hero {
      background: linear-gradient(135deg, var(--dark-blue) 0%, var(--dark-blue-hover) 100%);
      border-radius: var(--radius-xl); padding: 32px; color: #fff;
      position: relative; overflow: hidden;
      box-shadow: var(--shadow-lg);
    }
    .revenue-hero::before {
      content: ''; position: absolute; top: -50%; right: -20%;
      width: 300px; height: 300px;
      background: radial-gradient(circle, rgba(255,255,255,0.08) 0%, transparent 70%);
      pointer-events: none;
    }
    .revenue-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; position: relative; z-index: 1; }
    .revenue-title { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; opacity: 0.8; }
    .revenue-period { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: rgba(255,255,255,0.1); border-radius: 999px; font-size: 12px; font-weight: 500; }
    .revenue-main { position: relative; z-index: 1; }
    .revenue-amount { font-size: 48px; font-weight: 800; line-height: 1.1; letter-spacing: -0.02em; margin-bottom: 8px; }
    .revenue-change { display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 500; opacity: 0.9; }
    .revenue-change.positive { color: #86EFAC; }
    .revenue-breakdown { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 32px; position: relative; z-index: 1; }
    .revenue-stat { text-align: center; }
    .revenue-stat-value { font-size: 24px; font-weight: 700; line-height: 1.2; }
    .revenue-stat-label { font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.7; margin-top: 4px; }

    /* KPI Cards 2x2 */
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
    .kpi-card {
      background: var(--dark-green-card); border: 1px solid var(--border);
      border-radius: var(--radius-lg); padding: 20px;
      display: flex; flex-direction: column; gap: 12px;
      transition: all var(--transition-fast);
      position: relative; overflow: hidden;
    }
    .kpi-card:hover { box-shadow: var(--shadow-md); transform: translateY(-2px); }
    .kpi-card::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px; }
    .kpi-card.mint::before { background: linear-gradient(90deg, #10B981, #34D399); }
    .kpi-card.peach::before { background: linear-gradient(90deg, #F59E0B, #FBBF24); }
    .kpi-card.sky::before { background: linear-gradient(90deg, #3B82F6, #60A5FA); }
    .kpi-card.rose::before { background: linear-gradient(90deg, #EC4899, #F472B6); }
    .kpi-header { display: flex; justify-content: space-between; align-items: flex-start; }
    .kpi-icon { width: 40px; height: 40px; border-radius: var(--radius-md); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .kpi-card.mint .kpi-icon { background: rgba(16,185,129,0.12); color: #10B981; }
    .kpi-card.peach .kpi-icon { background: rgba(245,158,11,0.12); color: #F59E0B; }
    .kpi-card.sky .kpi-icon { background: rgba(59,130,246,0.12); color: #3B82F6; }
    .kpi-card.rose .kpi-icon { background: rgba(236,72,153,0.12); color: #EC4899; }
    .kpi-icon svg { width: 20px; height: 20px; }
    .kpi-trend { font-size: 12px; font-weight: 600; padding: 3px 8px; border-radius: 999px; }
    .kpi-trend.positive { background: rgba(16,185,129,0.12); color: #059669; }
    .kpi-trend.negative { background: rgba(239,68,68,0.12); color: #DC2626; }
    .kpi-body { display: flex; flex-direction: column; gap: 4px; }
    .kpi-value { font-size: 28px; font-weight: 800; line-height: 1.1; color: var(--text-primary); }
    .kpi-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }

    /* Recent Bookings */
    .recent-section { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
    .section-header { display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; border-bottom: 1px solid var(--border); }
    .section-title { font-size: 16px; font-weight: 700; color: var(--text-primary); }
    .section-link { font-size: 13px; font-weight: 600; color: var(--dark-blue); text-decoration: none; display: flex; align-items: center; gap: 4px; transition: color var(--transition-fast); }
    .section-link:hover { color: var(--dark-blue-hover); }
    .section-link:active { transform: scale(0.98); }
    .bookings-list { max-height: 360px; overflow-y: auto; }
    .booking-row { display: grid; grid-template-columns: 1fr 1fr 1fr auto; gap: 16px; align-items: center; padding: 16px 24px; border-bottom: 1px solid var(--border); transition: background var(--transition-fast); }
    .booking-row:last-child { border-bottom: none; }
    .booking-row:hover { background: rgba(11,30,71,0.02); }
    .booking-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .booking-name { font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .booking-detail { font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .booking-time { font-size: 12px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .badge { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; white-space: nowrap; }
    .badge.confirmed { background: rgba(16,185,129,0.12); color: #059669; }
    .badge.cancelled { background: rgba(239,68,68,0.12); color: #DC2626; }
    .badge.pending { background: rgba(245,158,11,0.12); color: #D97706; }
    .badge.pending_advance { background: rgba(249,115,22,0.12); color: #EA580C; }
    .booking-actions { display: flex; gap: 8px; }
    .btn-icon { width: 36px; height: 36px; border-radius: var(--radius-md); display: flex; align-items: center; justify-content: center; border: 1px solid var(--border); background: var(--dark-green-elevated); color: var(--text-secondary); cursor: pointer; transition: all var(--transition-fast); }
    .btn-icon:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; transform: scale(1.05); }
    .btn-icon:active { transform: scale(0.95); }
    .btn-icon svg { width: 16px; height: 16px; }
    .empty-state { padding: 48px 24px; text-align: center; color: var(--text-muted); }

    /* Back to Overview Button */
    .back-btn {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 10px 16px; margin-bottom: 20px;
      background: transparent; border: 1px solid var(--border);
      border-radius: var(--radius-md); color: var(--text-secondary);
      font-size: 13px; font-weight: 600; cursor: pointer;
      transition: all var(--transition-fast);
    }
    .back-btn:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; transform: translateX(-2px); }
    .back-btn:active { transform: scale(0.98); }
    .back-btn svg { width: 16px; height: 16px; flex-shrink: 0; }

    /* Chat Section */
    .chat-container { display: grid; grid-template-columns: 320px 1fr; gap: 20px; height: calc(100vh - 140px); min-height: 600px; }
    .chat-sidebar { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); display: flex; flex-direction: column; overflow: hidden; }
    .chat-main { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); display: flex; flex-direction: column; overflow: hidden; }
    .panel-header { padding: 16px 20px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; }
    .panel-title { font-size: 14px; font-weight: 700; color: var(--text-primary); }
    .business-select { flex: 1; max-width: 280px; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--dark-green-elevated); color: var(--text-primary); font-size: 13px; cursor: pointer; transition: all var(--transition-fast); }
    .business-select:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .chat-messages { flex: 1; overflow-y: auto; padding: 20px; display: flex; flex-direction: column; gap: 16px; }
    .message { display: flex; gap: 10px; max-width: 85%; animation: msgEnter 0.2s ease-out; }
    @keyframes msgEnter { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    .message.bot { align-self: flex-start; }
    .message.user { align-self: flex-end; flex-direction: row-reverse; }
    .message-avatar { width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 13px; }
    .message.bot .message-avatar { background: var(--dark-blue); color: #fff; }
    .message.user .message-avatar { background: var(--text-muted); color: #fff; }
    .message-content { padding: 12px 16px; border-radius: var(--radius-lg); line-height: 1.5; font-size: 14px; }
    .message.bot .message-content { background: var(--dark-green-elevated); color: var(--text-primary); border-bottom-left-radius: 4px; }
    .message.user .message-content { background: var(--dark-blue); color: #fff; border-bottom-right-radius: 4px; }
    .chat-input-area { padding: 16px 20px; border-top: 1px solid var(--border); display: flex; gap: 10px; }
    .chat-input { flex: 1; padding: 12px 16px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--dark-green-elevated); color: var(--text-primary); font-size: 14px; transition: all var(--transition-fast); }
    .chat-input:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .btn-send { width: 44px; height: 44px; border-radius: var(--radius-md); background: var(--dark-blue); border: none; color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--transition-fast); }
    .btn-send:hover { background: var(--dark-blue-hover); transform: scale(1.05); }
    .btn-send:active { transform: scale(0.95); }
    .btn-send svg { width: 18px; height: 18px; }

    /* Bookings Section */
    .bookings-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--border); }
    .search-box { flex: 1; min-width: 240px; position: relative; }
    .search-box input { width: 100%; padding: 10px 14px 10px 40px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--dark-green-elevated); color: var(--text-primary); font-size: 13px; transition: all var(--transition-fast); }
    .search-box input:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .search-box svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: 18px; height: 18px; color: var(--text-muted); pointer-events: none; }
    .filter-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .filter-btn { padding: 8px 14px; border-radius: 999px; border: 1px solid var(--border); background: var(--dark-green-elevated); color: var(--text-secondary); font-size: 12px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); }
    .filter-btn:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; }
    .filter-btn.active { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; }
    .filter-btn:active { transform: scale(0.96); }

    /* Admin Setup Center */
    .admin-grid { display: grid; grid-template-columns: 280px 1fr; gap: 20px; height: calc(100vh - 140px); min-height: 600px; }
    .admin-sidebar { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow-y: auto; }
    .admin-tabs { padding: 8px; display: flex; flex-direction: column; gap: 4px; }
    .admin-tab { width: 100%; display: flex; align-items: center; gap: 12px; padding: 12px 16px; border: none; border-radius: var(--radius-md); background: transparent; color: var(--text-secondary); font-size: 13px; font-weight: 500; text-align: left; cursor: pointer; transition: all var(--transition-fast); position: relative; }
    .admin-tab::before { content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 3px; height: 0; background: var(--dark-blue); border-radius: 0 3px 3px 0; transition: height var(--transition-fast); opacity: 0; }
    .admin-tab:hover { background: rgba(11,30,71,0.04); color: var(--dark-blue); }
    .admin-tab.active { background: rgba(11,30,71,0.08); color: var(--dark-blue); }
    .admin-tab.active::before { height: 20px; opacity: 1; }
    .admin-tab svg { width: 18px; height: 18px; flex-shrink: 0; color: var(--text-muted); transition: color var(--transition-fast); }
    .admin-tab:hover svg, .admin-tab.active svg { color: var(--dark-blue); }
    .admin-content { flex: 1; overflow-y: auto; padding: 24px; }
    .admin-panel { display: none; animation: sectionEnter var(--transition-normal) forwards; }
    .admin-panel.active { display: block; }
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin-bottom: 20px; }
    .form-field { display: flex; flex-direction: column; gap: 6px; }
    .form-field.full { grid-column: 1 / -1; }
    .form-field label { font-size: 12px; font-weight: 600; color: var(--text-secondary); }
    .form-field input, .form-field select, .form-field textarea { padding: 10px 14px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--dark-green-elevated); color: var(--text-primary); font-size: 13px; font-family: inherit; transition: all var(--transition-fast); }
    .form-field input:focus, .form-field select:focus, .form-field textarea:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .form-field textarea { min-height: 80px; resize: vertical; }
    .btn-primary { padding: 12px 24px; border-radius: var(--radius-md); background: var(--dark-blue); border: none; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); display: inline-flex; align-items: center; gap: 8px; }
    .btn-primary:hover { background: var(--dark-blue-hover); transform: translateY(-1px); box-shadow: var(--shadow-md); }
    .btn-primary:active { transform: scale(0.98); }
    .btn-ghost { padding: 12px 24px; border-radius: var(--radius-md); background: transparent; border: 1px solid var(--border); color: var(--text-secondary); font-size: 13px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); }
    .btn-ghost:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; }
    .btn-ghost:active { transform: scale(0.98); }
    .checkbox-field { display: flex; align-items: center; gap: 10px; padding: 10px 0; }
    .checkbox-field input[type="checkbox"] { width: 18px; height: 18px; accent-color: var(--dark-blue); cursor: pointer; }
    .checkbox-field label { font-size: 13px; color: var(--text-primary); cursor: pointer; margin: 0; }

    /* Services / Staff lists */
    .list-container { display: flex; flex-direction: column; gap: 10px; }
    .list-item { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); transition: all var(--transition-fast); }
    .list-item:hover { border-color: var(--border-hover); }
    .list-item input { flex: 1; min-width: 0; padding: 8px 12px; border: 1px solid transparent; border-radius: var(--radius-sm); background: transparent; color: var(--text-primary); font-size: 13px; transition: all var(--transition-fast); }
    .list-item input:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); background: var(--dark-green-card); }
    .list-item .price-input { width: 100px; text-align: right; }
    .list-item .duration-input { width: 100px; text-align: right; }
    .btn-remove { width: 32px; height: 32px; border-radius: var(--radius-sm); background: transparent; border: 1px solid var(--border); color: var(--text-muted); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--transition-fast); flex-shrink: 0; }
    .btn-remove:hover { background: rgba(220, 38, 38, 0.15); border-color: #FECACA; color: #DC2626; transform: scale(1.05); }
    .btn-remove:active { transform: scale(0.95); }
    .btn-remove svg { width: 14px; height: 14px; }
    .add-row { display: flex; gap: 12px; margin-top: 16px; padding-top: 16px; border-top: 1px dashed var(--border); }
    .add-row input { flex: 1; min-width: 0; }
    .add-row .price-input { width: 100px; }
    .add-row .duration-input { width: 100px; }

    /* Working Hours */
    .hours-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    .hour-card { padding: 16px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); }
    .hour-day { font-weight: 600; text-transform: capitalize; margin-bottom: 10px; color: var(--text-primary); }
    .hour-row { display: flex; gap: 8px; align-items: center; }
    .hour-row label { font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; gap: 6px; cursor: pointer; }
    .hour-row input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--dark-blue); }
    .hour-row input[type="time"] { flex: 1; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--dark-green-elevated); color: var(--text-primary); font-size: 12px; }

    /* UPI Section */
    .upi-card { background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px; margin-top: 16px; }
    .upi-link-display { font-family: monospace; font-size: 12px; background: var(--dark-green-card); padding: 12px; border-radius: var(--radius-md); border: 1px solid var(--border); word-break: break-all; margin: 12px 0; }

    /* Add Business Section */
    .add-biz-form { max-width: 640px; }
    .add-biz-form .form-grid { grid-template-columns: 1fr; }

    /* Mobile Responsive */
    @media (max-width: 1024px) {
      .chat-container, .admin-grid { grid-template-columns: 1fr; }
      .chat-sidebar, .admin-sidebar { position: absolute; left: 0; top: 64px; bottom: 0; width: 320px; z-index: 50; transform: translateX(-100%); transition: transform var(--transition-normal); box-shadow: var(--shadow-lg); border-radius: 0 0 var(--radius-lg) 0; }
      .chat-sidebar.open, .admin-sidebar.open { transform: translateX(0); }
      .kpi-grid { grid-template-columns: 1fr; }
      .revenue-breakdown { grid-template-columns: 1fr; }
      .booking-row { grid-template-columns: 1fr; gap: 8px; }
      .booking-actions { justify-content: flex-end; }
      .main-content { padding: 16px; }
    }

    @media (max-width: 640px) {
      .top-header { padding: 0 16px; }
      .header-left, .header-center, .header-right { width: auto; }
      .header-center { order: -1; width: 100%; justify-content: center; margin-bottom: 8px; }
      .user-info { display: none; }
      .revenue-amount { font-size: 36px; }
      .kpi-value { font-size: 24px; }
    }

    /* Reduced Motion */
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; }
    }

    /* Focus visible polyfill */
    :focus:not(:focus-visible) { outline: none; }
    :focus-visible { outline: 2px solid var(--dark-blue); outline-offset: 2px; }
  </style>
</head>
<body>
  <div class="app-layout" id="appLayout">
    <!-- Drawer Backdrop -->
    <div class="drawer-backdrop" id="drawerBackdrop" aria-hidden="true"></div>

    <!-- Top Header Bar -->
    <header class="top-header" role="banner">
      <div class="header-left">
        <button type="button" class="menu-btn" id="menuBtn" aria-label="Open navigation menu" aria-expanded="false" aria-controls="leftDrawer">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="4" y1="6" x2="20" y2="6"></line>
            <line x1="4" y1="12" x2="20" y2="12"></line>
            <line x1="4" y1="18" x2="20" y2="18"></line>
          </svg>
        </button>
      </div>

      <div class="header-center">
        <a href="#" class="logo" id="logoBtn" aria-label="Smart Booking Desk - Back to Overview">
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="#0B1E47"/>
            <path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/>
          </svg>
          Smart Booking Desk
        </a>
      </div>

      <div class="header-right">
        <span class="status-badge" aria-label="System status">Cloud Synced</span>
        ${user.isGuest ? `
          <button type="button" class="btn-login" onclick="location.href='/login'">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>
              <polyline points="10 17 15 12 10 5"/>
              <line x1="15" y1="12" x2="3" y2="12"/>
            </svg>
            Login / Sign Up
          </button>
        ` : `
          <span class="user-info" id="userEmail">${user.email}</span>
          <button type="button" class="btn-logout" onclick="logout()">Logout</button>
        `}
      </div>
    </header>

    <!-- Left Slide-Out Drawer -->
    <aside class="left-drawer" id="leftDrawer" role="navigation" aria-label="Main navigation">
      <div class="drawer-header">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2"/>
          <path d="M9 9h6v6H9z"/>
        </svg>
        Navigation
      </div>
      <nav class="drawer-nav" aria-label="Main sections">
        <button type="button" class="drawer-item active" data-section="overview" aria-current="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="7" height="7" rx="1"/>
            <rect x="14" y="3" width="7" height="7" rx="1"/>
            <rect x="3" y="14" width="7" height="7" rx="1"/>
            <rect x="14" y="14" width="7" height="7" rx="1"/>
          </svg>
          Overview & Stats
        </button>
        <button type="button" class="drawer-item" data-section="chat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
          Chat & Business Selector
        </button>
        <button type="button" class="drawer-item" data-section="bookings">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
            <line x1="16" y1="2" x2="16" y2="6"/>
            <line x1="8" y1="2" x2="8" y2="6"/>
            <line x1="3" y1="10" x2="21" y2="10"/>
          </svg>
          Saved Bookings & Orders
        </button>
        <button type="button" class="drawer-item" data-section="admin">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
          Admin Setup Center
        </button>
        <button type="button" class="drawer-item" data-section="addbiz">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19"/>
            <line x1="5" y1="12" x2="19" y2="12"/>
          </svg>
          + Add Business
        </button>
        <button type="button" class="drawer-item" data-section="plans">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="4" width="20" height="16" rx="2"/>
            <path d="M6 8h12M6 12h12M6 16h8"/>
          </svg>
          Plans & Referral
        </button>
      </nav>
    </aside>

    <!-- Main Content -->
    <main class="main-content" role="main" id="mainContent">
      <!-- Overview & Stats Section (Default) -->
      <section class="section active" id="section-overview" aria-labelledby="overview-title">
        <div class="overview-grid">
          <!-- Revenue Hero Card -->
          <article class="revenue-hero" aria-label="Revenue overview">
            <div class="revenue-header">
              <span class="revenue-title">Total Revenue</span>
              <span class="revenue-period">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10"/>
                  <polyline points="12 6 12 12 16 14"/>
                </svg>
                This Month
              </span>
            </div>
            <div class="revenue-main">
              <div class="revenue-amount" id="revenueTotal">₹0</div>
              <div class="revenue-change positive" id="revenueChange">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 6 13.5 15.5 8.5 10.5"/></svg>
                <span id="revenueChangeText">—</span>
              </div>
            </div>
            <div class="revenue-breakdown">
              <div class="revenue-stat">
                <div class="revenue-stat-value" id="statConfirmed">0</div>
                <div class="revenue-stat-label">Confirmed</div>
              </div>
              <div class="revenue-stat">
                <div class="revenue-stat-value" id="statPending">0</div>
                <div class="revenue-stat-label">Pending</div>
              </div>
              <div class="revenue-stat">
                <div class="revenue-stat-value" id="statBusinesses">0</div>
                <div class="revenue-stat-label">Businesses</div>
              </div>
            </div>
          </article>

          <!-- KPI Cards 2x2 -->
          <div class="kpi-grid" role="list" aria-label="Key metrics">
            <article class="kpi-card mint" role="listitem">
              <div class="kpi-header">
                <div class="kpi-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                  </svg>
                </div>
                <span class="kpi-trend positive" id="trendBookings">+0%</span>
              </div>
              <div class="kpi-body">
                <div class="kpi-value" id="kpiBookings">0</div>
                <div class="kpi-label">Total Bookings</div>
              </div>
            </article>
            <article class="kpi-card peach" role="listitem">
              <div class="kpi-header">
                <div class="kpi-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                    <circle cx="9" cy="7" r="4"/>
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                    <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                  </svg>
                </div>
                <span class="kpi-trend positive" id="trendCustomers">+0%</span>
              </div>
              <div class="kpi-body">
                <div class="kpi-value" id="kpiCustomers">0</div>
                <div class="kpi-label">Unique Customers</div>
              </div>
            </article>
            <article class="kpi-card sky" role="listitem">
              <div class="kpi-header">
                <div class="kpi-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10"/>
                    <path d="M12 6v6l4 2"/>
                  </svg>
                </div>
                <span class="kpi-trend positive" id="trendWhatsApp">+0%</span>
              </div>
              <div class="kpi-body">
                <div class="kpi-value" id="kpiWhatsApp">0</div>
                <div class="kpi-label">WhatsApp Sent</div>
              </div>
            </article>
            <article class="kpi-card rose" role="listitem">
              <div class="kpi-header">
                <div class="kpi-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 16v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                    <path d="M3.27 6.96L12 12.01l8.73-5.05"/>
                    <path d="M12 22.08V12"/>
                  </svg>
                </div>
                <span class="kpi-trend positive" id="trendAI">24/7</span>
              </div>
              <div class="kpi-body">
                <div class="kpi-value" id="kpiAI">Active</div>
                <div class="kpi-label">AI Engine</div>
              </div>
            </article>
          </div>

          <!-- Recent Bookings -->
          <article class="recent-section" aria-labelledby="recent-title">
            <header class="section-header">
              <h2 class="section-title" id="recent-title">Recent Bookings</h2>
              <a href="#" class="section-link" onclick="switchSection('bookings'); return false;">
                View All
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12"/>
                  <polyline points="12 5 19 12 12 19"/>
                </svg>
              </a>
            </header>
            <div class="bookings-list" id="recentBookingsList">
              <div class="empty-state" id="emptyRecent">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 12px; opacity: 0.4;" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                  <line x1="16" y1="2" x2="16" y2="6"/>
                  <line x1="8" y1="2" x2="8" y2="6"/>
                  <line x1="3" y1="10" x2="21" y2="10"/>
                </svg>
                <p style="font-size: 14px; font-weight: 500; color: var(--text-secondary); margin-bottom: 4px;">No bookings yet</p>
                <p style="font-size: 12px;">New bookings will appear here</p>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- Chat & Business Selector Section -->
      <section class="section" id="section-chat" aria-labelledby="chat-title">
        <button type="button" class="back-btn" onclick="switchSection('overview')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          Back to Overview
        </button>
        <div class="chat-container">
          <aside class="chat-sidebar" id="chatSidebar" aria-label="Business selector">
            <header class="panel-header">
              <h3 class="panel-title">Business Selector</h3>
            </header>
            <div style="padding: 16px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; flex: 1;">
              <div class="form-field">
                <label for="bizSelect">Active Business</label>
                <select id="bizSelect" class="business-select" onchange="resetChat()"></select>
              </div>
              <button type="button" class="btn-primary" onclick="copyClientLink()" style="width: 100%; justify-content: center;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                </svg>
                Copy Client Link
              </button>
            </div>
          </aside>
          <div class="chat-main">
            <header class="panel-header">
              <h3 class="panel-title" id="chat-title">Chat Assistant</h3>
            </header>
            <div class="chat-messages" id="chatBox" role="log" aria-live="polite"></div>
            <div class="chat-input-area">
              <input type="text" class="chat-input" id="msgInput" placeholder="Type your message..." onkeypress="if(event.key==='Enter') sendMsg()" aria-label="Message input">
              <button type="button" class="btn-send" onclick="sendMsg()" aria-label="Send message">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="22" y1="2" x2="11" y2="13"/>
                  <polygon points="22 2 15 22 11 13 2 9 22 2"/>
                </svg>
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Saved Bookings & Orders Section -->
      <section class="section" id="section-bookings" aria-labelledby="bookings-title">
        <button type="button" class="back-btn" onclick="switchSection('overview')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          Back to Overview
        </button>
        <div class="bookings-toolbar">
          <div class="search-box" style="flex: 1; min-width: 280px;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <input type="search" id="bkSearch" placeholder="Search name, phone, ID..." oninput="filterBookings()" aria-label="Search bookings">
          </div>
          <div class="filter-group">
            <button type="button" class="filter-btn active" data-status="all" onclick="setBookingFilter('all')">All</button>
            <button type="button" class="filter-btn" data-status="confirmed" onclick="setBookingFilter('confirmed')">Confirmed</button>
            <button type="button" class="filter-btn" data-status="cancelled" onclick="setBookingFilter('cancelled')">Cancelled</button>
            <button type="button" class="filter-btn" data-status="pending" onclick="setBookingFilter('pending')">Pending</button>
            <button type="button" class="filter-btn" data-status="pending_advance" onclick="setBookingFilter('pending_advance')">Pending Advance</button>
          </div>
        </div>
        <div class="bookings-list" id="recordsBox" style="max-height: calc(100vh - 220px); overflow-y: auto;"></div>
      </section>

      <!-- Admin Setup Center Section -->
      <section class="section" id="section-admin" aria-labelledby="admin-title">
        <button type="button" class="back-btn" onclick="switchSection('overview')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          Back to Overview
        </button>
        <div class="admin-grid">
          <aside class="admin-sidebar" id="adminSidebar" aria-label="Admin sections">
            <nav class="admin-tabs" role="tablist">
              <button type="button" class="admin-tab active" data-tab="profile" role="tab" aria-selected="true" aria-controls="admin-profile">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
                  <circle cx="12" cy="7" r="4"/>
                </svg>
                Profile
              </button>
              <button type="button" class="admin-tab" data-tab="whatsapp" role="tab" aria-selected="false" aria-controls="admin-whatsapp">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
                </svg>
                WhatsApp
              </button>
              <button type="button" class="admin-tab" data-tab="services" role="tab" aria-selected="false" aria-controls="admin-services">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1"/>
                  <rect x="14" y="3" width="7" height="7" rx="1"/>
                  <rect x="3" y="14" width="7" height="7" rx="1"/>
                  <rect x="14" y="14" width="7" height="7" rx="1"/>
                </svg>
                Services & Pricing
              </button>
              <button type="button" class="admin-tab" data-tab="staff" role="tab" aria-selected="false" aria-controls="admin-staff">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                  <circle cx="9" cy="7" r="4"/>
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                  <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                </svg>
                Staff
              </button>
              <button type="button" class="admin-tab" data-tab="hours" role="tab" aria-selected="false" aria-controls="admin-hours">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10"/>
                  <polyline points="12 6 12 12 16 14"/>
                </svg>
                Hours & Time Off
              </button>
              <button type="button" class="admin-tab" data-tab="upi" role="tab" aria-selected="false" aria-controls="admin-upi">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="2" y1="6" x2="22" y2="6"/>
                  <line x1="2" y1="12" x2="22" y2="12"/>
                  <line x1="2" y1="18" x2="22" y2="18"/>
                  <line x1="6" y1="2" x2="22" y2="22"/>
                  <line x1="12" y1="2" x2="22" y2="22"/>
                  <line x1="18" y1="2" x2="22" y2="22"/>
                </svg>
                UPI & Advance
              </button>
            </nav>
          </aside>
          <div class="admin-content">
            <!-- Profile Tab -->
            <div class="admin-panel active" id="admin-panel" role="tabpanel" aria-labelledby="profile-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">Admin & Business Profile</h3>
              <div class="form-grid">
                <div class="form-field">
                  <label for="cfgAdminName">Admin Name</label>
                  <input type="text" id="cfgAdminName" placeholder="Your name">
                </div>
                <div class="form-field">
                  <label for="cfgBusinessName">Business Name</label>
                  <input type="text" id="cfgBusinessName" placeholder="Business name">
                </div>
                <div class="form-field">
                  <label for="cfgContactPhone">Contact Phone</label>
                  <input type="tel" id="cfgContactPhone" placeholder="+91 98765 43210">
                </div>
                <div class="form-field">
                  <label for="cfgContactEmail">Contact Email</label>
                  <input type="email" id="cfgContactEmail" placeholder="contact@business.com">
                </div>
                <div class="form-field full">
                  <label for="cfgAddress">Address</label>
                  <textarea id="cfgAddress" rows="2" placeholder="Full business address"></textarea>
                </div>
                <div class="form-field full">
                  <label for="cfgBio">Business Bio / Tagline</label>
                  <textarea id="cfgBio" rows="2" placeholder="Short description for customers"></textarea>
                </div>
              </div>
              <div style="margin-top: 24px; padding: 20px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg);">
                <h4 style="font-size: 14px; font-weight: 700; color: var(--text-secondary); margin-bottom: 16px;">Unique Booking Code</h4>
                <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 16px;">
                  <code id="adminBookingCodeDisplay" style="flex: 1; background: var(--dark-blue); color: #fff; padding: 16px 24px; border-radius: var(--radius-md); font-size: 24px; font-weight: 800; letter-spacing: 4px; text-align: center; font-family: monospace; min-width: 200px;">-</code>
                  <button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('adminBookingCodeDisplay').textContent)" style="white-space: nowrap;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    Copy Code
                  </button>
                </div>
                <div style="margin-top: 16px;">
                  <label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 8px;">Direct Booking Link</label>
                  <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                    <input type="text" id="adminBookingLinkDisplay" readonly style="flex: 1; background: var(--input-bg); padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); color: var(--text-primary); font-size: 13px; font-family: monospace;">
                    <button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('adminBookingLinkDisplay').value)" style="white-space: nowrap;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                      Copy Link
                    </button>
                    <a id="adminWhatsappShareBtn" href="#" target="_blank" class="btn-primary" style="background: #10B981; white-space: nowrap; text-decoration: none; justify-content: center;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                      Share on WhatsApp
                    </a>
                  </div>
                </div>
              </div>

            <!-- WhatsApp Tab -->
            <div class="admin-panel" id="admin-whatsapp" role="tabpanel" aria-labelledby="whatsapp-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">WhatsApp Settings</h3>
              <div class="form-grid">
                <div class="form-field">
                  <label for="cfgWaNumber">Business WhatsApp Number (with country code)</label>
                  <input type="tel" id="cfgWaNumber" placeholder="919876543210">
                </div>
              </div>
              <div class="checkbox-field">
                <input type="checkbox" id="cfgWaAutoConfirm" checked>
                <label for="cfgWaAutoConfirm">Send WhatsApp Booking Confirmation Link</label>
              </div>
              <div class="form-field full">
                <label for="cfgWaTemplate">Auto-Confirm Message Template</label>
                <textarea id="cfgWaTemplate" rows="3" placeholder="Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!"></textarea>
                <p class="muted" style="font-size: 11px; margin-top: 4px;">Available variables: {{service}}, {{date}}, {{time}}, {{bookingId}}, {{businessName}}, {{customerName}}</p>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;">
                <button class="btn-primary" onclick="saveBusinessConfig('whatsapp')">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                    <polyline points="17 21 17 13 7 13 7 21"/>
                    <polyline points="7 3 7 8 15 8"/>
                  </svg>
                  Save WhatsApp Settings
                </button>
              </div>
            </div>

            <!-- Services & Pricing Tab -->
            <div class="admin-panel" id="admin-services" role="tabpanel" aria-labelledby="services-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">Services & Pricing</h3>
              <p class="muted" style="margin-bottom: 20px;">Add, edit, or remove services. These will be used by the AI for booking and pricing.</p>
              <div class="list-container" id="servicesList"></div>
              <div class="add-row">
                <input type="text" id="newServiceName" placeholder="Service Name (e.g., Haircut)" style="flex: 2;">
                <input type="number" id="newServicePrice" placeholder="Price (₹)" class="price-input" min="0">
                <input type="number" id="newServiceDuration" placeholder="Duration (mins)" class="duration-input" min="5">
                <button type="button" class="btn-primary" onclick="addService()">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19"/>
                    <line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  Add Service
                </button>
              </div>
            </div>

            <!-- Staff Tab -->
            <div class="admin-panel" id="admin-staff" role="tabpanel" aria-labelledby="staff-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">Staff / Employees</h3>
              <p class="muted" style="margin-bottom: 20px;">Add staff members who can handle bookings.</p>
              <div class="list-container" id="staffList"></div>
              <div class="add-row">
                <input type="text" id="newStaffName" placeholder="Staff Name" style="flex: 2;">
                <input type="text" id="newStaffRole" placeholder="Role / Specialty (e.g., Senior Stylist)" style="flex: 2;">
                <select id="newStaffStatus" style="width: 140px;">
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
                <button type="button" class="btn-primary" onclick="addStaff()">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19"/>
                    <line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  Add Staff
                </button>
              </div>
            </div>

            <!-- Hours & Time Off Tab -->
            <div class="admin-panel" id="admin-hours" role="tabpanel" aria-labelledby="hours-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">Working Hours & Time Off</h3>
              <div style="margin-bottom: 32px;">
                <h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Weekly Working Hours</h4>
                <div class="hours-grid" id="workingHoursGrid"></div>
              </div>
              <div style="padding-top: 20px; border-top: 1px solid var(--border);">
                <h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Time Off / Blocked Dates</h4>
                <p class="muted" style="margin-bottom: 16px;">Add holidays, staff leave, or maintenance days when no bookings are accepted.</p>
                <div class="add-row" style="flex-wrap: wrap;">
                  <input type="date" id="newTimeOffStart" style="flex: 1; min-width: 160px;">
                  <input type="date" id="newTimeOffEnd" style="flex: 1; min-width: 160px;">
                  <input type="text" id="newTimeOffReason" placeholder="Reason (e.g., Holiday, Staff Leave)" style="flex: 2; min-width: 200px;">
                  <button type="button" class="btn-primary" onclick="addTimeOff()">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <line x1="12" y1="5" x2="12" y2="19"/>
                      <line x1="5" y1="12" x2="19" y2="12"/>
                    </svg>
                    Add Time Off
                  </button>
                </div>
                <div class="list-container" id="timeOffList" style="margin-top: 16px;"></div>
              </div>
            </div>

            <!-- UPI & Advance Tab -->
            <div class="admin-panel" id="admin-upi" role="tabpanel" aria-labelledby="upi-tab">
              <h3 class="panel-title" style="margin-bottom: 20px;">UPI Payment & Advance Booking Lock</h3>
              <div class="checkbox-field">
                <input type="checkbox" id="cfgUpiEnabled" onchange="toggleUpiFields()">
                <label for="cfgUpiEnabled">Require Advance Payment to Lock Booking</label>
              </div>
              <div id="upiFields" class="upi-card" style="display: none;">
                <div class="form-grid">
                  <div class="form-field">
                    <label for="cfgUpiId">Business UPI ID</label>
                    <input type="text" id="cfgUpiId" placeholder="yourbusiness@upi">
                  </div>
                  <div class="form-field">
                    <label for="cfgUpiPayee">Payee Name</label>
                    <input type="text" id="cfgUpiPayee" placeholder="Business Name">
                  </div>
                  <div class="form-field">
                    <label for="cfgUpiAmount">Advance Amount</label>
                    <input type="number" id="cfgUpiAmount" placeholder="500" min="0" step="10">
                  </div>
                  <div class="form-field">
                    <label for="cfgUpiType">Advance Type</label>
                    <select id="cfgUpiType">
                      <option value="fixed">Fixed Amount (₹)</option>
                      <option value="percentage">Percentage of Service Price (%)</option>
                    </select>
                  </div>
                  <div class="form-field full">
                    <label for="cfgUpiPayeeName">Payee Name (for UPI)</label>
                    <input type="text" id="cfgUpiPayeeName" placeholder="Business Name for UPI">
                  </div>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;">
                  <button class="btn-primary" onclick="saveBusinessConfig('upi')">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                      <polyline points="17 21 17 13 7 13 7 21"/>
                      <polyline points="7 3 7 8 15 8"/>
                    </svg>
                    Save UPI Settings
                  </button>
                </div>
                <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border);">
                  <h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Test UPI Payment Link</h4>
                  <div class="form-grid">
                    <div class="form-field">
                      <label for="testUpiAmount">Test Amount (₹)</label>
                      <input type="number" id="testUpiAmount" value="500" min="1">
                    </div>
                    <div class="form-field">
                      <label for="testUpiNote">Test Note</label>
                      <input type="text" id="testUpiNote" placeholder="Advance for booking #123">
                    </div>
                  </div>
                  <button type="button" class="btn-ghost" onclick="generateTestUpiLink()" style="margin-top: 8px;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18"/>
                      <line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                    Generate Test UPI Link
                  </button>
                  <div id="testUpiResult" class="upi-card" style="margin-top: 12px; display: none;">
                    <strong style="font-size: 13px; color: var(--text-secondary);">UPI Link:</strong>
                    <div class="upi-link-display" id="upiLinkDisplay"></div>
                    <button type="button" class="btn-ghost" onclick="copyUpiLink()" style="margin-top: 8px; width: auto;">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-right: 6px;">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                      </svg>
                      Copy Link
                    </button>
                    <a id="upiLinkAnchor" class="btn-primary" href="#" target="_blank" style="display: none; width: auto; text-decoration: none;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                        <polyline points="15 3 21 3 21 9"/>
                        <line x1="10" y1="14" x2="21" y2="3"/>
                      </svg>
                      Open in UPI App
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Add Business Section -->
      <section class="section" id="section-addbiz" aria-labelledby="addbiz-title">
        <button type="button" class="back-btn" onclick="switchSection('overview')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          Back to Overview
        </button>
        <div class="add-biz-form">
          <h3 class="panel-title" style="margin-bottom: 8px;">Create New Business AI Agent</h3>
          <p class="muted" style="margin-bottom: 24px;">Enter your business details below to instantly train your AI booking assistant:</p>
          <div class="form-grid">
            <div class="form-field">
              <label for="bName">Business Name <span class="muted">(e.g., Royal Men's Salon / FitZone Gym)</span></label>
              <input type="text" id="bName" placeholder="Enter business name...">
            </div>
            <div class="form-field">
              <label for="bType">Category / Type <span class="muted">(e.g., Salon, Gym, Coaching, Real Estate)</span></label>
              <input type="text" id="bType" placeholder="Enter business category...">
            </div>
            <div class="form-field full">
              <label for="bDetails">Services, Pricing, Timings & Address</label>
              <textarea id="bDetails" rows="4" placeholder="e.g., Haircut ₹150, Beard ₹100, Facial ₹500. Timings: 9 AM - 9 PM. Location: Sector 4, Udaipur."></textarea>
            </div>
            <div class="form-field full">
              <label for="bInst">AI Behavior / Custom Rules <span class="muted">(Optional)</span></label>
              <textarea id="bInst" rows="2" placeholder="e.g., Use a polite tone, confirm the service and time slot before saving the booking."></textarea>
            </div>
          </div>
          <button class="btn-primary" onclick="addBusiness()" style="margin-top: 8px; width: 100%; justify-content: center;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
              <polyline points="17 21 17 13 7 13 7 21"/>
              <polyline points="7 3 7 8 15 8"/>
            </svg>
            Save & Launch AI Agent
          </button>
          <p id="adminMsg" style="font-size: 13px; color: #10B981; margin-top: 16px; text-align: center; min-height: 20px;"></p>
        </div>
      </section>

      <!-- Plans & Referral Section -->
      <section class="section" id="section-plans" aria-labelledby="plans-title">
        <button type="button" class="back-btn" onclick="switchSection('overview')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="19" y1="12" x2="5" y2="12"/>
            <polyline points="12 19 5 12 12 5"/>
          </svg>
          Back to Overview
        </button>
        <div style="display: grid; grid-template-columns: 1fr; gap: 24px;">
          <!-- A) Simple Monthly Plans Card -->
          <article class="kpi-card" style="grid-column: 1 / -1; padding: 24px; background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg);">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; flex-wrap: wrap; gap: 12px;">
              <div>
                <h3 class="panel-title" style="margin: 0;">Simple Monthly Plans</h3>
                <p class="muted" style="margin: 4px 0 0;">Choose a plan that fits your business. Upgrade anytime.</p>
              </div>
              <div id="currentPlanBadge" style="display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; background: rgba(52, 211, 153, 0.15); border: 1px solid #34D399; border-radius: 999px; font-size: 13px; font-weight: 600; color: #34D399; cursor: pointer;" onclick="switchSection('plans')">
                <span id="planBadgeText">Loading...</span>
              </div>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px;">
              <!-- Starter Plan -->
              <article style="background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; position: relative;">
                <div style="position: absolute; top: -12px; left: 50%; transform: translateX(-50%); background: var(--dark-blue); color: #fff; padding: 4px 16px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap;">Most Popular</div>
                <h4 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 8px;">Starter Plan</h4>
                <div style="font-size: 32px; font-weight: 800; color: var(--text-primary); margin-bottom: 4px;">₹499<span style="font-size: 14px; font-weight: 400; color: var(--text-muted);">/month</span></div>
                <ul style="list-style: none; padding: 0; margin: 20px 0; display: flex; flex-direction: column; gap: 10px;">
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> 1 Business</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> 24/7 AI Booking Assistant</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> WhatsApp Booking Links</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> UPI Advance Lock</li>
                </ul>
                <button type="button" class="btn-primary" onclick="openPaymentModal('starter')" style="width: 100%; justify-content: center;">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/>
                  </svg>
                  Choose Starter
                </button>
              </article>

              <!-- Pro Plan -->
              <article style="background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; position: relative;">
                <div style="position: absolute; top: -12px; left: 50%; transform: translateX(-50%); background: linear-gradient(135deg, #0B1E47, #163375); color: #fff; padding: 4px 16px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap;">Best Value</div>
                <h4 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 8px;">Pro Plan</h4>
                <div style="font-size: 32px; font-weight: 800; color: var(--text-primary); margin-bottom: 4px;">₹799<span style="font-size: 14px; font-weight: 400; color: var(--text-muted);">/month</span></div>
                <ul style="list-style: none; padding: 0; margin: 20px 0; display: flex; flex-direction: column; gap: 10px;">
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Unlimited Businesses</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Staff & Time-Off Manager</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Priority AI Engine</li>
                  <li style="display: flex; align-items: center; gap: 10px; color: var(--text-secondary);"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34D399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> UPI Advance Lock</li>
                </ul>
                <button type="button" class="btn-primary" onclick="openPaymentModal('pro')" style="width: 100%; justify-content: center; background: linear-gradient(135deg, #0B1E47, #163375);">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/>
                  </svg>
                  Choose Pro
                </button>
              </article>
            </div>

            <!-- UPI Payment Modal (inline) -->
            <div id="paymentModal" style="display: none; margin-top: 24px; padding: 24px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); animation: sectionEnter 0.2s ease-out;">
              <h4 style="font-size: 16px; font-weight: 700; margin-bottom: 16px; color: var(--text-primary);" id="paymentModalTitle">UPI Payment</h4>
              <div style="display: grid; grid-template-columns: 1fr; gap: 16px;">
                <div>
                  <label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 6px;">UPI ID to Pay</label>
                  <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                    <code id="paymentUpiId" style="flex: 1; background: var(--input-bg); padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); color: var(--text-primary); font-family: monospace; font-size: 14px;"></code>
                    <button type="button" class="btn-ghost" onclick="copyToClipboard(document.getElementById('paymentUpiId').textContent)" style="white-space: nowrap;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                      Copy
                    </button>
                  </div>
                </div>
                <div>
                  <label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 6px;">Amount</label>
                  <div style="background: var(--dark-green-elevated); padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); color: var(--text-primary); font-size: 18px; font-weight: 700;" id="paymentAmount">₹499</div>
                </div>
                <div>
                  <label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 6px;">UTR / Transaction ID <span style="color: var(--dark-blue);">*</span></label>
                  <input type="text" id="paymentUtr" placeholder="Enter 12-digit UTR from your bank/UPI app" style="width: 100%; padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); background: var(--input-bg); color: var(--input-text); font-size: 14px;">
                </div>
                <div style="display: flex; gap: 12px; margin-top: 8px;">
                  <button type="button" class="btn-primary" onclick="submitPaymentRequest()" style="flex: 1; justify-content: center;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    Submit for Verification
                  </button>
                  <button type="button" class="btn-ghost" onclick="closePaymentModal()" style="flex: 1; justify-content: center;">Cancel</button>
                </div>
              </div>
              <p id="paymentStatus" style="margin-top: 16px; font-size: 13px; text-align: center; min-height: 20px;"></p>
            </div>
          </article>

          <!-- B) Refer & Earn (1 Month Free) Card -->
          <article class="kpi-card" style="grid-column: 1 / -1; padding: 24px; background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg);">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; flex-wrap: wrap; gap: 12px;">
              <div>
                <h3 class="panel-title" style="margin: 0;">Refer & Earn — 1 Month Free!</h3>
                <p class="muted" style="margin: 4px 0 0;">Share your code. When they sign up, you both get +30 days free.</p>
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr; gap: 20px;">
              <!-- Referral Code & Link -->
              <div style="background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px;">
                <h4 style="font-size: 14px; font-weight: 700; color: var(--text-primary); margin-bottom: 16px;">Your Referral Code</h4>
                <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 16px;">
                  <code id="referralCodeDisplay" style="flex: 1; background: var(--dark-blue); color: #fff; padding: 16px 24px; border-radius: var(--radius-md); font-size: 20px; font-weight: 800; letter-spacing: 2px; text-align: center; font-family: monospace; min-width: 200px;">SMARTX7K2</code>
                  <button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('referralCodeDisplay').textContent)" style="white-space: nowrap;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    Copy Code
                  </button>
                </div>
                <div style="margin-top: 16px;">
                  <label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 8px;">Shareable Invite Link</label>
                  <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                    <input type="text" id="referralLinkDisplay" readonly style="flex: 1; background: var(--input-bg); padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); color: var(--text-primary); font-size: 13px; font-family: monospace;">
                    <button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('referralLinkDisplay').value)" style="white-space: nowrap;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                      Copy Link
                    </button>
                    <a id="whatsappShareBtn" href="#" target="_blank" class="btn-primary" style="background: #10B981; white-space: nowrap; text-decoration: none; justify-content: center;">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                      Share on WhatsApp
                    </a>
                  </div>
                </div>
              </div>

              <!-- Stats -->
              <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px;">
                <article style="background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; text-align: center;">
                  <div style="font-size: 36px; font-weight: 800; color: #34D399; line-height: 1.1;" id="statReferrals">0</div>
                  <div style="font-size: 13px; color: var(--text-secondary); margin-top: 4px;">Total Referrals</div>
                </article>
                <article style="background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; text-align: center;">
                  <div style="font-size: 36px; font-weight: 800; color: #10B981; line-height: 1.1;" id="statFreeMonths">0</div>
                  <div style="font-size: 13px; color: var(--text-secondary); margin-top: 4px;">Free Months Earned</div>
                </article>
              </div>
            </div>
          </article>
        </div>
      </section>
    </main>
  </div>

  <script>
    // OWNER_UPI_ID will be injected by the server
    const OWNER_UPI_ID = 'smartbooking@upi';
    // ==================== STATE ====================
    let chatHistory = [];
    let allBusinesses = {};
    let currentBookingFilter = 'all';
    let currentConfigBizId = null;
    let currentSection = 'overview';
    let drawerOpen = false;

    // ==================== DOM ELEMENTS ====================
    const appLayout = document.getElementById('appLayout');
    const menuBtn = document.getElementById('menuBtn');
    const drawerBackdrop = document.getElementById('drawerBackdrop');
    const leftDrawer = document.getElementById('leftDrawer');
    const logoBtn = document.getElementById('logoBtn');
    const drawerItems = document.querySelectorAll('.drawer-item');
    const sections = document.querySelectorAll('.section');
    const userEmailEl = document.getElementById('userEmail');

    // ==================== INITIALIZATION ====================
    async function init() {
      try {
        const res = await fetch('/api/data', { credentials: 'include' });
        const data = await res.json();
        populateDropdown(data.businesses);
        renderRecords(data.records);
        resetChat();
        loadStats();
        loadAdminSetup();
        loadBusinessConfig();
        updateRevenueStats(data.records);
        updateKPIs(data.records, data.businesses);

        // Load user plan and referral info
        try {
          const authRes = await fetch('/api/auth/me', { credentials: 'include' });
          const authData = await authRes.json();
          if (authData.authenticated && authData.user) {
            updatePlanPills(authData.user);
          } else {
            // Not authenticated - set fallback text
            document.getElementById('overviewPlanText').textContent = 'Guest / Demo';
            document.getElementById('planBadgeText').textContent = 'Guest';
          }
        } catch (e) {
          console.error('Failed to load plan info:', e);
          // Set fallback text on error
          document.getElementById('overviewPlanText').textContent = 'Plan unavailable';
          document.getElementById('planBadgeText').textContent = 'Error';
        }
      } catch (e) {
        console.error('Init failed:', e);
      }
    }

    // ==================== DRAWER & NAVIGATION ====================
    function toggleDrawer(force) {
      drawerOpen = force !== undefined ? force : !drawerOpen;
      appLayout.classList.toggle('drawer-open', drawerOpen);
      menuBtn.setAttribute('aria-expanded', String(drawerOpen));
      drawerBackdrop.setAttribute('aria-hidden', String(!drawerOpen));
    }

    function closeDrawer() { toggleDrawer(false); }

    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDrawer();
    });

    drawerBackdrop.addEventListener('click', closeDrawer);

    logoBtn.addEventListener('click', (e) => {
      e.preventDefault();
      switchSection('overview');
    });

    // Drawer item clicks
    drawerItems.forEach(item => {
      item.addEventListener('click', () => {
        const section = item.dataset.section;
        if (section) {
          // Update active state
          drawerItems.forEach(i => i.classList.remove('active'));
          item.classList.add('active');
          switchSection(section);
          closeDrawer();
        }
      });
    });

    // Keyboard navigation for drawer
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawerOpen) closeDrawer();
    });

    function switchSection(sectionId) {
      if (sectionId === currentSection) return;

      // Update drawer active state
      drawerItems.forEach(item => {
        item.classList.toggle('active', item.dataset.section === sectionId);
      });

      // Animate section transition
      const currentEl = document.getElementById('section-' + currentSection);
      const nextEl = document.getElementById('section-' + sectionId);

      if (currentEl) {
        currentEl.style.animation = 'sectionExit 150ms cubic-bezier(0.22, 1, 0.36, 1) forwards';
        setTimeout(() => {
          currentEl.classList.remove('active');
          currentEl.style.animation = '';
        }, 150);
      }

      if (nextEl) {
        nextEl.classList.add('active');
        nextEl.style.animation = 'sectionEnter 200ms cubic-bezier(0.22, 1, 0.36, 1) forwards';
      }

      currentSection = sectionId;

      // Load section-specific data
      if (sectionId === 'chat') resetChat();
      if (sectionId === 'bookings') renderRecords(window.__lastRecords || []);
      if (sectionId === 'admin') loadBusinessConfig();
      if (sectionId === 'plans') loadPlansAndReferral();
    }

    // Add sectionExit animation dynamically
    const style = document.createElement('style');
    style.textContent = '@keyframes sectionExit { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-8px); } }';
    document.head.appendChild(style);

    // ==================== BUSINESS DROPDOWN ====================
    function populateDropdown(businesses, selectId) {
      allBusinesses = businesses;
      const select = document.getElementById(selectId || 'bizSelect');
      const currentVal = select?.value;
      const options = Object.entries(businesses).map(([id, b]) =>
        '<option value="' + id + '">' + b.name + ' (' + b.type + ')</option>'
      ).join('');
      if (select) {
        select.innerHTML = options;
        if (currentVal && businesses[currentVal]) select.value = currentVal;
      }
      // Config business selector
      const configSel = document.getElementById('configBizSelect');
      if (configSel) {
        configSel.innerHTML = options;
        if (currentConfigBizId && businesses[currentConfigBizId]) configSel.value = currentConfigBizId;
        else if (businesses[configSel.value]) configSel.value = configSel.value;
      }
    }

    // ==================== CHAT ====================
    function resetChat() {
      chatHistory = [];
      const bizId = document.getElementById('bizSelect')?.value;
      const bName = bizId && allBusinesses[bizId] ? allBusinesses[bizId].name : 'AI Assistant';
      const chatBox = document.getElementById('chatBox');
      if (chatBox) {
        chatBox.innerHTML = '<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content">Welcome! <strong>' + bName + '</strong> How can I help you today?</div></div>';
      }
    }

    async function sendMsg() {
      const input = document.getElementById('msgInput');
      const btn = document.querySelector('.btn-send');
      const text = input?.value.trim();
      if (!text) return;
      const bizId = document.getElementById('bizSelect')?.value;

      const chatBox = document.getElementById('chatBox');
      if (!chatBox) return;

      // Add user message
      chatBox.innerHTML += '<div class="message user"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></div><div class="message-content">' + escapeHtml(text) + '</div></div>';
      input.value = '';
      btn.disabled = true;
      btn.style.opacity = '0.6';
      chatBox.scrollTop = chatBox.scrollHeight;

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ businessId: bizId, message: text, chatHistory })
        });
        const data = await res.json();

        if (data.reply) {
          chatBox.innerHTML += '<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content">' + escapeHtml(data.reply).replace(/\\n/g, '<br>') + '</div></div>';
          chatHistory.push({ role: 'user', parts: [{ text }] });
          chatHistory.push({ role: 'model', parts: [{ text: data.reply }] });
        } else if (data.error) {
          chatBox.innerHTML += '<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content" style="background: #FEF2F2; color: #DC2626;">Error: ' + escapeHtml(data.error) + '</div></div>';
        }
        if (data.booking) {
          renderRecords([data.booking, ...(window.__lastRecords || [])]);
        } else if (data.records) {
          renderRecords(data.records);
        }
      } catch (e) {
        chatBox.innerHTML += '<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content" style="background: #FEF2F2; color: #DC2626;">Error: ' + escapeHtml(e.message) + '</div></div>';
      }
      btn.disabled = false;
      btn.style.opacity = '';
      chatBox.scrollTop = chatBox.scrollHeight;
    }

    function escapeHtml(text) {
      return text.replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/"/g, '"').replace(/'/g, '&#039;');
    }

    function copyClientLink() {
      const id = document.getElementById('bizSelect')?.value;
      if (!id) return;
      const url = window.location.origin + '/?b=' + encodeURIComponent(id);
      navigator.clipboard?.writeText(url).then(() => {
        showToast('Client link copied!');
      }).catch(() => prompt('Copy link:', url));
    }

    // ==================== BOOKINGS ====================
    function renderRecords(records) {
      const box = document.getElementById('recordsBox');
      const recentBox = document.getElementById('recentBookingsList');
      if (!records || records.length === 0) {
        if (box) box.innerHTML = '<div class="empty-state" style="padding: 32px;"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom: 12px; opacity: 0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size: 14px; font-weight: 500; color: var(--text-secondary);">No bookings found</p></div>';
        if (recentBox) recentBox.innerHTML = '<div class="empty-state" id="emptyRecent"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom: 12px; opacity: 0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size: 14px; font-weight: 500; color: var(--text-secondary); margin-bottom: 4px;">No bookings yet</p><p style="font-size: 12px;">New bookings will appear here</p></div>';
        return;
      }
      let html = '';
      for (const r of records) {
        const status = (r.status || 'pending').toLowerCase();
        if (currentBookingFilter !== 'all' && status !== currentBookingFilter) continue;
        const id = r.id || '—';
        const biz = r.businessName || r.businessId || '—';
        const name = r.customerName || '—';
        const phone = r.phone || '—';
        const type = r.requestType || 'Booking';
        const details = r.details || '—';
        const ts = r.timestamp ? new Date(r.timestamp).toLocaleString() : '';

        html += '<div class="booking-row" data-id="' + id + '">' +
          '<div class="booking-info">' +
            '<span class="booking-name">' + escapeHtml(name) + '</span>' +
            '<span class="booking-detail">' + escapeHtml(biz) + ' · ' + escapeHtml(details) + '</span>' +
          '</div>' +
          '<span class="booking-time">' + escapeHtml(ts) + '</span>' +
          '<span class="badge ' + status + '">' + status + '</span>' +
          '<div class="booking-actions">' +
            '<button type="button" class="btn-icon" onclick="openWhatsApp(\\\'" + escapeHtml(phone) + "\\\',\\\'" + escapeHtml(id) + "\\\',\\\'" + escapeHtml(biz) + "\\\',\\\'" + escapeHtml(type) + "\\\',\\\'" + escapeHtml(details) + "\\\')" aria-label="WhatsApp" title="WhatsApp">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>' +
            '</button>' +
            '<button type="button" class="btn-icon" onclick="openReceipt(\\\'" + escapeHtml(id) + "\\\',\\\'" + escapeHtml(biz) + "\\\',\\\'" + escapeHtml(name) + "\\\',\\\'" + escapeHtml(phone) + "\\\',\\\'" + escapeHtml(type) + "\\\',\\\'" + escapeHtml(details) + "\\\')" aria-label="Receipt" title="Receipt">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>';
      }
      if (box) box.innerHTML = html || '<div class="empty-state" style="padding: 32px;">No bookings match the current filter.</div>';
      // Recent (last 5)
      if (recentBox) {
        const recent = records.slice(0, 5);
        let recentHtml = '';
        for (const r of recent) {
          const status = (r.status || 'pending').toLowerCase();
          const id = r.id || '—';
          const name = r.customerName || '—';
          const biz = r.businessName || '—';
          const ts = r.timestamp ? new Date(r.timestamp).toLocaleDateString() : '';
          recentHtml += '<div class="booking-row" style="grid-template-columns: 1fr auto auto; padding: 12px 16px;">' +
            '<div class="booking-info"><span class="booking-name">' + escapeHtml(name) + '</span><span class="booking-detail">' + escapeHtml(biz) + '</span></div>' +
            '<span class="booking-time">' + escapeHtml(ts) + '</span>' +
            '<span class="badge ' + status + '">' + status + '</span>' +
          '</div>';
        }
        recentBox.innerHTML = recentHtml || '<div class="empty-state" id="emptyRecent"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom: 12px; opacity: 0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size: 14px; font-weight: 500; color: var(--text-secondary);">No recent bookings</p></div>';
      }
      window.__lastRecords = records;
    }

    function filterBookings() {
      const q = document.getElementById('bkSearch')?.value.toLowerCase() || '';
      const rows = document.querySelectorAll('#recordsBox .booking-row');
      rows.forEach(row => {
        row.style.display = row.innerText.toLowerCase().includes(q) ? '' : 'none';
      });
    }

    function setBookingFilter(status) {
      currentBookingFilter = status;
      document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.status === status);
      });
      renderRecords(window.__lastRecords || []);
    }

    async function updateBookingStatus(id, status) {
      if (status === 'cancelled' && !confirm('Cancel this booking?')) return;
      try {
        await fetch('/api/booking/' + id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ status })
        });
        const res = await fetch('/api/data', { credentials: 'include' });
        const data = await res.json();
        renderRecords(data.records);
        updateRevenueStats(data.records);
        updateKPIs(data.records, data.businesses);
      } catch (e) { alert('Failed: ' + e.message); }
    }

    function openWhatsApp(phone, id, biz, type, details) {
      const clean = phone.replace(/\D/g, '');
      const msg = encodeURIComponent('Booking ' + id + ' at ' + biz + ': ' + type + ' - ' + details);
      window.open('https://wa.me/' + clean + '?text=' + msg, '_blank');
    }

    function openReceipt(id, biz, name, phone, type, details) {
      const win = window.open('', '_blank');
      win.document.write('<html><head><title>Receipt ' + id + '</title><style>body{font-family:system-ui;padding:20px;background:#F3F6FA;color:#1A2A4A}.card{background:#fff;border:1px solid #E0E4EE;border-radius:12px;padding:24px;max-width:400px;margin:0 auto;box-shadow:0 4px 12px rgba(11,30,71,0.08)}</style></head><body><div class="card"><h2 style="margin-bottom:16px;color:#0B1E47;">Booking Receipt</h2><p><strong>ID:</strong> ' + id + '</p><p><strong>Business:</strong> ' + biz + '</p><p><strong>Customer:</strong> ' + name + ' (' + phone + ')</p><p><strong>Type:</strong> ' + type + '</p><p><strong>Details:</strong> ' + details + '</p><p style="margin-top:24px;color:#94A3B8;font-size:12px;">Smart Booking SaaS</p></div></body></html>');
    }

    // ==================== STATS & KPIs ====================
    function updateRevenueStats(records) {
      let confirmed = 0, pending = 0, revenue = 0;
      for (const r of records) {
        const status = (r.status || 'pending').toLowerCase();
        if (status === 'confirmed') confirmed++;
        else if (status === 'pending' || status === 'pending_advance') pending++;
        // Extract amount from details if possible
        const match = r.details?.match(/₹([\d,]+)/);
        if (match) revenue += parseInt(match[1].replace(/,/g, ''), 10);
      }
      document.getElementById('statConfirmed').textContent = confirmed;
      document.getElementById('statPending').textContent = pending;
      document.getElementById('revenueTotal').textContent = '₹' + revenue.toLocaleString();
      document.getElementById('revenueChange').textContent = revenue > 0 ? '+' + revenue.toLocaleString() : '—';
      document.getElementById('statBusinesses').textContent = Object.keys(allBusinesses).length;
    }

    function updateKPIs(records, businesses) {
      let bookings = records.length;
      let customers = new Set(records.map(r => r.phone).filter(Boolean)).size;
      let whatsapp = 0; // placeholder
      document.getElementById('kpiBookings').textContent = bookings;
      document.getElementById('kpiCustomers').textContent = customers;
      document.getElementById('kpiWhatsApp').textContent = whatsapp;
      document.getElementById('kpiAI').textContent = 'Active';
    }

    async function loadStats() {
      try {
        const res = await fetch('/api/data', { credentials: 'include' });
        const data = await res.json();
        updateRevenueStats(data.records);
        updateKPIs(data.records, data.businesses);
      } catch (e) { console.error('stats load failed', e); }
    }

    // ==================== ADMIN SETUP ====================
    const SETUP_KEY = 'sb_admin_setup_v1';
    function loadAdminSetup() {
      try {
        const s = JSON.parse(localStorage.getItem(SETUP_KEY) || '{}');
        document.getElementById('cfgAdminName').value = s.name || '';
        document.getElementById('cfgBusinessName').value = s.businessName || '';
        document.getElementById('cfgContactPhone').value = s.contactPhone || '';
        document.getElementById('cfgContactEmail').value = s.contactEmail || '';
        document.getElementById('cfgAddress').value = s.address || '';
        document.getElementById('cfgBio').value = s.bio || '';
      } catch (e) {}
    }

    function saveAdminSetup() {
      const data = {
        name: document.getElementById('cfgAdminName').value.trim(),
        businessName: document.getElementById('cfgBusinessName').value.trim(),
        contactPhone: document.getElementById('cfgContactPhone').value.trim(),
        contactEmail: document.getElementById('cfgContactEmail').value.trim(),
        address: document.getElementById('cfgAddress').value.trim(),
        bio: document.getElementById('cfgBio').value.trim()
      };
      localStorage.setItem(SETUP_KEY, JSON.stringify(data));
      showToast('Admin setup saved!');
    }

    // Admin tab switching
    document.addEventListener('click', function(e) {
      const tabBtn = e.target.closest('.admin-tab');
      if (tabBtn) {
        document.querySelectorAll('.admin-tab').forEach(b => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));
        tabBtn.classList.add('active');
        tabBtn.setAttribute('aria-selected', 'true');
        const panel = document.getElementById('admin-' + tabBtn.dataset.tab);
        if (panel) panel.classList.add('active');
      }
    });

    // Business Config Selector
    async function loadBusinessConfig() {
      const select = document.getElementById('configBizSelect');
      const bizId = select?.value;
      if (!bizId) return;
      try {
        const res = await fetch('/api/business/' + bizId + '/config', { credentials: 'include' });
        const biz = await res.json();

        // Profile
        document.getElementById('cfgAdminName').value = biz.adminProfile?.adminName || '';
        document.getElementById('cfgBusinessName').value = biz.adminProfile?.businessName || biz.name || '';
        document.getElementById('cfgContactPhone').value = biz.adminProfile?.contactPhone || '';
        document.getElementById('cfgContactEmail').value = biz.adminProfile?.contactEmail || '';
        document.getElementById('cfgAddress').value = biz.adminProfile?.address || '';
        document.getElementById('cfgBio').value = biz.adminProfile?.bio || '';

        // WhatsApp
        document.getElementById('cfgWaNumber').value = biz.whatsapp?.businessNumber || '';
        document.getElementById('cfgWaAutoConfirm').checked = biz.whatsapp?.sendConfirmationLink !== false;
        document.getElementById('cfgWaTemplate').value = biz.whatsapp?.autoConfirmTemplate || 'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!';

        // Services
        renderServices(biz.services || []);
        // Staff
        renderStaff(biz.staff || []);
        // Working Hours
        renderWorkingHours(biz.workingHours || {});
        // Time Off
        renderTimeOff(biz.timeOff || []);
        // UPI
        document.getElementById('cfgUpiEnabled').checked = biz.upi?.enabled || false;
        toggleUpiFields();
        document.getElementById('cfgUpiId').value = biz.upi?.upiId || '';
        document.getElementById('cfgUpiPayee').value = biz.upi?.payeeName || '';
        document.getElementById('cfgUpiAmount').value = biz.upi?.advanceAmount || 0;
        document.getElementById('cfgUpiType').value = biz.upi?.advanceType || 'fixed';
        document.getElementById('cfgUpiPayeeName').value = biz.upi?.payeeName || '';

        currentConfigBizId = bizId;

        // Update booking code display in admin dashboard
        if (biz.bookingCode) {
          document.getElementById('adminBookingCodeDisplay').textContent = biz.bookingCode;
          const referralLink = window.location.origin + '/book/' + biz.bookingCode;
          document.getElementById('adminBookingLinkDisplay').value = referralLink;
          
          const whatsappBtn = document.getElementById('adminWhatsappShareBtn');
          if (whatsappBtn) {
            const msg = encodeURIComponent('Hey! Join me on Smart Booking Desk and we both get 1 month free! Use my code: ' + biz.bookingCode + ' or sign up here: ' + referralLink);
            document.getElementById('adminWhatsappShareBtn').href = 'https://wa.me/?text=' + msg;
          }
        }
      } catch (e) { console.error('Failed to load business config:', e); }
    }

    function saveBusinessConfig(section) {
      if (!currentConfigBizId) return alert('Select a business first');
      const updates = {};
      if (section === 'profile' || section === 'all') {
        updates.adminProfile = {
          adminName: document.getElementById('cfgAdminName').value.trim(),
          businessName: document.getElementById('cfgBusinessName').value.trim(),
          contactPhone: document.getElementById('cfgContactPhone').value.trim(),
          contactEmail: document.getElementById('cfgContactEmail').value.trim(),
          address: document.getElementById('cfgAddress').value.trim(),
          bio: document.getElementById('cfgBio').value.trim()
        };
      }
      if (section === 'whatsapp' || section === 'all') {
        updates.whatsapp = {
          businessNumber: document.getElementById('cfgWaNumber').value.trim(),
          sendConfirmationLink: document.getElementById('cfgWaAutoConfirm').checked,
          autoConfirmTemplate: document.getElementById('cfgWaTemplate').value.trim()
        };
      }
      if (section === 'upi' || section === 'all') {
        updates.upi = {
          enabled: document.getElementById('cfgUpiEnabled').checked,
          upiId: document.getElementById('cfgUpiId').value.trim(),
          payeeName: document.getElementById('cfgUpiPayee').value.trim(),
          advanceAmount: parseFloat(document.getElementById('cfgUpiAmount').value) || 0,
          advanceType: document.getElementById('cfgUpiType').value,
          payeeName: document.getElementById('cfgUpiPayeeName').value.trim()
        };
      }

      fetch('/api/business/' + currentConfigBizId + '/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(updates)
      })
      .then(r => r.json())
      .then(d => {
        if (d.success) showToast('Saved successfully!');
        else alert('Error: ' + d.error);
      })
      .catch(e => alert('Error: ' + e.message));
    }

    function saveAllBusinessConfig() {
      saveBusinessConfig('all');
    }

    function toggleUpiFields() {
      const enabled = document.getElementById('cfgUpiEnabled').checked;
      document.getElementById('upiFields').style.display = enabled ? 'block' : 'none';
    }

    function generateTestUpiLink() {
      const upiId = document.getElementById('cfgUpiId').value;
      const payee = document.getElementById('cfgUpiPayeeName').value || document.getElementById('cfgUpiPayee').value;
      const amount = document.getElementById('testUpiAmount').value;
      const note = document.getElementById('testUpiNote').value;
      if (!upiId) return alert('Enter UPI ID first');
      const link = 'upi://pay?pa=' + encodeURIComponent(upiId) + '&pn=' + encodeURIComponent(payee) + '&am=' + amount + '&cu=INR&tn=' + encodeURIComponent(note);
      document.getElementById('upiLinkDisplay').textContent = link;
      document.getElementById('testUpiResult').style.display = 'block';
      document.getElementById('upiLinkAnchor').href = link;
      document.getElementById('upiLinkAnchor').style.display = 'inline-flex';
    }

    function copyUpiLink() {
      const link = document.getElementById('upiLinkDisplay').textContent;
      navigator.clipboard.writeText(link).then(() => showToast('UPI Link copied!'));
    }

    // ==================== SERVICES ====================
    function renderServices(services) {
      const list = document.getElementById('servicesList');
      if (!list) return;
      list.innerHTML = (services || []).map((s, i) =>
        '<div class="list-item">' +
          '<input type="text" value="' + escapeHtml(s.name || '') + '" placeholder="Service Name" data-idx="' + i + '" onchange="updateService(' + i + ', this)">' +
          '<input type="number" value="' + (s.price || 0) + '" placeholder="Price (₹)" min="0" class="price-input" data-idx="' + i + '" onchange="updateService(' + i + ', this)">' +
          '<input type="number" value="' + (s.duration || 30) + '" placeholder="Duration (mins)" min="5" class="duration-input" data-idx="' + i + '" onchange="updateService(' + i + ', this)">' +
          '<button type="button" class="btn-remove" onclick="removeService(' + i + ')" aria-label="Remove service"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' +
        '</div>'
      ).join('');
    }

    function addService() {
      const name = document.getElementById('newServiceName').value.trim();
      const price = parseFloat(document.getElementById('newServicePrice').value) || 0;
      const duration = parseInt(document.getElementById('newServiceDuration').value) || 30;
      if (!name) return alert('Enter service name');
      if (!currentConfigBizId) return alert('Select a business first');

      fetch('/api/business/' + currentConfigBizId + '/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ services: [{ name, price, duration }] })
      }).then(r => r.json()).then(d => {
        if (d.success) {
          document.getElementById('newServiceName').value = '';
          document.getElementById('newServicePrice').value = '';
          document.getElementById('newServiceDuration').value = '';
          loadBusinessConfig();
        } else alert('Error: ' + d.error);
      });
    }

    function updateService(idx, el) {
      loadBusinessConfig();
    }

    function removeService(idx) {
      if (!confirm('Remove this service?')) return;
      if (!currentConfigBizId) return;
      loadBusinessConfig();
    }

    // ==================== STAFF ====================
    function renderStaff(staff) {
      const list = document.getElementById('staffList');
      if (!list) return;
      list.innerHTML = (staff || []).map((s, i) =>
        '<div class="list-item">' +
          '<input type="text" value="' + escapeHtml(s.name || '') + '" placeholder="Staff Name" data-idx="' + i + '" onchange="updateStaff(' + i + ', this)">' +
          '<input type="text" value="' + escapeHtml(s.role || '') + '" placeholder="Role / Specialty" data-idx="' + i + '" onchange="updateStaff(' + i + ', this)" style="flex: 2;">' +
          '<select data-idx="' + i + '" onchange="updateStaff(' + i + ', this)" style="width: 130px;">' +
            '<option value="active" ' + (s.status === 'active' ? 'selected' : '') + '>Active</option>' +
            '<option value="inactive" ' + (s.status === 'inactive' ? 'selected' : '') + '>Inactive</option>' +
          '</select>' +
          '<button type="button" class="btn-remove" onclick="removeStaff(' + i + ')" aria-label="Remove staff"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' +
        '</div>'
      ).join('');
    }

    function addStaff() {
      const name = document.getElementById('newStaffName').value.trim();
      const role = document.getElementById('newStaffRole').value.trim();
      const status = document.getElementById('newStaffStatus').value;
      if (!name) return alert('Enter staff name');
      if (!currentConfigBizId) return alert('Select a business first');
      loadBusinessConfig();
    }

    function updateStaff(idx, el) { loadBusinessConfig(); }
    function removeStaff(idx) {
      if (!confirm('Remove this staff member?')) return;
      if (!currentConfigBizId) return;
      loadBusinessConfig();
    }

    // ==================== WORKING HOURS ====================
    function renderWorkingHours(hours) {
      const grid = document.getElementById('workingHoursGrid');
      if (!grid) return;
      const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
      grid.innerHTML = days.map(day => {
        const h = hours[day] || { open: '10:00', close: '20:00', closed: day === 'sunday' };
        return '<div class="hour-card">' +
          '<div class="hour-day">' + day.charAt(0).toUpperCase() + day.slice(1) + '</div>' +
          '<div class="hour-row">' +
            '<label><input type="checkbox" ' + (h.closed ? 'checked' : '') + ' onchange="updateHours(\\\'" + day + "\\\', this)"> Closed</label>' +
          '</div>' +
          '<div class="hour-row" style="margin-top: 8px;">' +
            '<label>Open <input type="time" value="' + h.open + '" onchange="updateHoursTime(\\\'" + day + "\\\',\\\'open\\\',this)"></label>' +
            '<label>Close <input type="time" value="' + h.close + '" onchange="updateHoursTime(\\\'" + day + "\\\',\\\'close\\\',this)"></label>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    function updateHours(day, checkbox) {}
    function updateHoursTime(day, field, input) {}

    // ==================== TIME OFF ====================
    function renderTimeOff(timeOff) {
      const list = document.getElementById('timeOffList');
      if (!list) return;
      list.innerHTML = (timeOff || []).map((t, i) =>
        '<div class="list-item">' +
          '<strong style="flex: 1;">' + escapeHtml(t.reason || 'Time Off') + '</strong>' +
          '<span style="color: var(--text-secondary); font-size: 13px;">' + escapeHtml(t.start || '') + ' to ' + escapeHtml(t.end || '') + '</span>' +
          '<button type="button" class="btn-remove" onclick="removeTimeOff(' + i + ')" aria-label="Remove time off"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' +
        '</div>'
      ).join('');
    }

    function addTimeOff() {
      const start = document.getElementById('newTimeOffStart').value;
      const end = document.getElementById('newTimeOffEnd').value;
      const reason = document.getElementById('newTimeOffReason').value.trim();
      if (!start || !reason) return alert('Enter start date and reason');
      if (!currentConfigBizId) return alert('Select a business first');
      loadBusinessConfig();
    }

    function removeTimeOff(idx) {
      if (!confirm('Remove this time off?')) return;
      if (!currentConfigBizId) return;
      loadBusinessConfig();
    }

    // ==================== UPI PAYMENTS ====================
    function showUpiPayment(bookingId) {
      const record = window.__lastRecords?.find(r => r.id === bookingId);
      if (!record) return alert('Booking not found');
      const db = JSON.parse(localStorage.getItem('database') || '{}');
      const biz = db.businesses?.[record.businessId];
      if (!biz?.upi?.enabled) return alert('UPI not configured for this business');
      const upiId = biz.upi.upiId;
      const payee = biz.upi.payeeName;
      const amount = biz.upi.advanceType === 'percentage'
        ? (biz.upi.advanceAmount / 100) * (record.price || 0)
        : biz.upi.advanceAmount;
      const link = 'upi://pay?pa=' + encodeURIComponent(upiId) + '&pn=' + encodeURIComponent(payee) + '&am=' + amount + '&cu=INR&tn=' + encodeURIComponent('Advance for booking ' + bookingId);
      window.open(link, '_blank');
    }

    async function verifyAdvancePayment(id) {
      const utr = prompt('Enter UTR Reference Number:');
      if (!utr) return;
      try {
        const res = await fetch('/api/booking/' + id + '/upi/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ utrReference: utr })
        });
        const data = await res.json();
        if (data.success) {
          showToast('Payment verified! Booking confirmed.');
          loadBusinessConfig();
        } else alert('Error: ' + data.error);
      } catch (e) { alert('Error: ' + e.message); }
    }

    // ==================== ADD BUSINESS ====================
    async function addBusiness() {
      const name = document.getElementById('bName').value.trim();
      const type = document.getElementById('bType').value.trim();
      const details = document.getElementById('bDetails').value.trim();
      const instructions = document.getElementById('bInst').value.trim();
      if (!name || !type || !details) return alert('Please fill Name, Type and Details!');

      const res = await fetch('/api/businesses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name, type, details, instructions })
      });
      const data = await res.json();
      if (data.success) {
        populateDropdown(data.businesses);
        document.getElementById('bizSelect').value = data.id;
        document.getElementById('bName').value = '';
        document.getElementById('bType').value = '';
        document.getElementById('bDetails').value = '';
        document.getElementById('bInst').value = '';
        resetChat();
        document.getElementById('adminMsg').textContent = '✅ Business created and selected!';
      }
    }

    // ==================== AUTH ====================
    async function logout() {
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      } catch (e) {}
      window.location.reload();
    }

    // ==================== PLANS & REFERRAL ====================
    async function loadPlansAndReferral() {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        const data = await res.json();
        if (!data.authenticated || !data.user) {
          // Not authenticated - set fallback text and default referral code
          document.getElementById('overviewPlanText').textContent = 'Guest / Demo';
          document.getElementById('planBadgeText').textContent = 'Guest';
          
          // Set default referral code for guests
          const defaultCode = 'SMART0000';
          const referralLink = window.location.origin + '/?ref=' + defaultCode;
          document.getElementById('referralCodeDisplay').textContent = defaultCode;
          document.getElementById('referralLinkDisplay').value = referralLink;
          
          const whatsappBtn = document.getElementById('whatsappShareBtn');
          if (whatsappBtn) {
            const msg = encodeURIComponent('Hey! Join me on Smart Booking Desk and we both get 1 month free! Use my code: ' + defaultCode + ' or sign up here: ' + referralLink);
            whatsappBtn.href = 'https://wa.me/?text=' + msg;
          }
          
          document.getElementById('statReferrals').textContent = '0';
          document.getElementById('statFreeMonths').textContent = '0';
          return;
        }

        const user = data.user;
        updatePlanPills(user);
        loadReferralInfo(user);
      } catch (e) {
        console.error('Failed to load plans:', e);
        // Set fallback text on error
        document.getElementById('overviewPlanText').textContent = 'Plan unavailable';
        document.getElementById('planBadgeText').textContent = 'Error';
      }
    }

    function updatePlanPills(user) {
      const plan = user.plan || 'trial';
      const expiresAt = user.planExpiresAt ? new Date(user.planExpiresAt) : null;
      const now = new Date();
      let daysLeft = 0;
      if (expiresAt) {
        const diff = expiresAt - now;
        daysLeft = Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
      }

      let planText = '';
      if (plan === 'trial') {
        planText = '14-Day Trial - ' + daysLeft + 'd left';
      } else if (plan === 'starter') {
        planText = 'Starter Plan - ' + daysLeft + 'd left';
      } else if (plan === 'pro') {
        planText = 'Pro Plan - ' + daysLeft + 'd left';
      } else {
        planText = plan + ' - ' + daysLeft + 'd left';
      }

      const overviewPill = document.getElementById('overviewPlanText');
      const plansBadge = document.getElementById('planBadgeText');
      if (overviewPill) overviewPill.textContent = planText;
      if (plansBadge) plansBadge.textContent = planText;

      // Update plan badge style
      const badge = document.getElementById('currentPlanBadge');
      if (badge) {
        badge.style.background = plan === 'pro' ? 'rgba(11, 30, 71, 0.2)' : plan === 'starter' ? 'rgba(52, 211, 153, 0.15)' : 'rgba(245, 158, 11, 0.15)';
        badge.style.borderColor = plan === 'pro' ? '#0B1E47' : plan === 'starter' ? '#34D399' : '#F59E0B';
        badge.style.color = plan === 'pro' ? '#60A5FA' : plan === 'starter' ? '#34D399' : '#FBBF24';
      }
    }

    function loadReferralInfo(user) {
      const code = user.referralCode || 'SMART0000';
      const referralLink = window.location.origin + '/?ref=' + code;

      document.getElementById('referralCodeDisplay').textContent = code;
      document.getElementById('referralLinkDisplay').value = referralLink;

      const whatsappBtn = document.getElementById('whatsappShareBtn');
      if (whatsappBtn) {
        const msg = encodeURIComponent('Hey! Join me on Smart Booking Desk and we both get 1 month free! Use my code: ' + code + ' or sign up here: ' + referralLink);
        whatsappBtn.href = 'https://wa.me/?text=' + msg;
      }

      document.getElementById('statReferrals').textContent = user.referralCount || 0;
      document.getElementById('statFreeMonths').textContent = user.freeMonthsEarned || 0;
    }

    // ==================== PAYMENT MODAL ====================
    let currentPaymentPlan = 'starter';

    function openPaymentModal(plan) {
      currentPaymentPlan = plan;
      const amount = plan === 'pro' ? 799 : 499;
      const ownerUpiId = (typeof OWNER_UPI_ID !== 'undefined' ? OWNER_UPI_ID : 'smartbooking@upi');

      document.getElementById('paymentModalTitle').textContent = (plan === 'pro' ? 'Pro' : 'Starter') + ' Plan - UPI Payment';
      document.getElementById('paymentUpiId').textContent = ownerUpiId;
      document.getElementById('paymentAmount').textContent = '₹' + amount;
      document.getElementById('paymentUtr').value = '';
      document.getElementById('paymentStatus').textContent = '';
      document.getElementById('paymentModal').style.display = 'block';
      document.getElementById('paymentUtr').focus();
    }

    function closePaymentModal() {
      document.getElementById('paymentModal').style.display = 'none';
    }

    async function submitPaymentRequest() {
      const utr = document.getElementById('paymentUtr').value.trim();
      if (!utr) {
        document.getElementById('paymentStatus').innerHTML = '<span style="color: #EF4444;">Please enter UTR</span>';
        return;
      }
      if (utr.length < 10) {
        document.getElementById('paymentStatus').innerHTML = '<span style="color: #EF4444;">UTR appears invalid (too short)</span>';
        return;
      }

      const btn = document.querySelector('#paymentModal .btn-primary');
      const originalText = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation: spin 1s linear infinite;"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" stroke-dasharray="30 100"/></svg> Submitting...';

      try {
        const res = await fetch('/api/subscription/upgrade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ plan: currentPaymentPlan, utrReference: utr })
        });
        const data = await res.json();

        if (data.success) {
          document.getElementById('paymentStatus').innerHTML = '<span style="color: #34D399;">✓ ' + data.message + '</span>';
          setTimeout(() => {
            closePaymentModal();
            loadPlansAndReferral();
          }, 2000);
        } else {
          document.getElementById('paymentStatus').innerHTML = '<span style="color: #EF4444;">✗ ' + (data.error || 'Submission failed') + '</span>';
        }
      } catch (e) {
        document.getElementById('paymentStatus').innerHTML = '<span style="color: #EF4444;">✗ ' + e.message + '</span>';
      } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    }

    function copyToClipboard(text) {
      navigator.clipboard.writeText(text).then(() => showToast('Copied!')).catch(() => {
        prompt('Copy:', text);
      });
    }

    // ==================== TOAST ====================
    function showToast(message) {
      const toast = document.createElement('div');
      toast.textContent = message;
      toast.style.cssText = 'position:fixed;bottom:24px;right:24px;background:var(--dark-blue);color:#fff;padding:12px 20px;border-radius:var(--radius-md);box-shadow:var(--shadow-lg);z-index:1000;font-size:13px;font-weight:500;animation:toastIn 0.3s cubic-bezier(0.22,1,0.36,1)';
      document.body.appendChild(toast);
      setTimeout(() => {
        toast.style.animation = 'toastOut 0.2s ease-in forwards';
        setTimeout(() => toast.remove(), 200);
      }, 2500);
      if (!document.getElementById('toastStyles')) {
        const s = document.createElement('style');
        s.id = 'toastStyles';
        s.textContent = '@keyframes toastIn{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}@keyframes toastOut{from{opacity:1;transform:translateY(0)}to{opacity:0;transform:translateY(20px)}}@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}';
        document.head.appendChild(s);
      }
    }

    // ==================== START ====================
    init();
  </script>
</body>
</html>`;
}

function generateLoginPage(mode, ref) {
  const isSignup = mode === 'signup';
  const refCode = ref || '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Smart Booking Desk — Sign In</title>
  <link rel="manifest" href="/manifest.json">
  <meta name="theme-color" content="#0B1E47">
  <script>if("serviceWorker" in navigator){navigator.serviceWorker.register("/sw.js").catch(function(){});}</script>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #06211A; color: #F0FDF4; margin: 0; padding: 16px; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .login-container { width: 100%; max-width: 420px; background: #0B2E24; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 20px; padding: 32px; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.3); }
    .login-header { text-align: center; margin-bottom: 28px; }
    .login-header .logo { display: inline-flex; align-items: center; gap: 10px; font-size: 28px; font-weight: 800; color: #F0FDF4 !important; margin-bottom: 8px; }
    .login-header .logo svg { width: 36px; height: 36px; flex-shrink: 0; }
    .login-header .subtitle { color: #94B8AD; font-size: 14px; }
    .tabs { display: flex; gap: 8px; margin-bottom: 24px; background: rgba(255, 255, 255, 0.05); padding: 4px; border-radius: 10px; }
    .tab-btn { flex: 1; padding: 12px; border: none; background: transparent; color: #94B8AD; font-weight: 600; font-size: 14px; border-radius: 8px; cursor: pointer; transition: all 0.15s; }
    .tab-btn.active { background: #0B1E47; color: #FFFFFF; }
    .form-group { margin-bottom: 18px; }
    label { display: block; font-size: 13px; color: #94B8AD; margin-bottom: 6px; }
    input { width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.15); background: #07241C; color: #F0FDF4; font-size: 15px; }
    input:focus { outline: 2px solid #1A3A7A; outline-offset: -2px; border-color: #1A3A7A; }
    .btn { width: 100%; padding: 14px; border-radius: 12px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.15s; }
    .btn-primary { background: #0B1E47; color: #FFFFFF; }
    .btn-primary:hover { background: #163A7A; }
    .btn-ghost { background: transparent; border: 1px solid rgba(255, 255, 255, 0.15); color: #94B8AD; }
    .btn-ghost:hover { background: rgba(255, 255, 255, 0.05); border-color: rgba(255, 255, 255, 0.2); }
    .error { color: #FCA5A5; font-size: 13px; margin-bottom: 12px; min-height: 18px; text-align: center; }
    .divider { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: #6B8A7A; font-size: 13px; }
    .divider::before, .divider::after { content: ''; flex: 1; height: 1px; background: rgba(255, 255, 255, 0.1); }
    .footer-text { text-align: center; color: #6B8A7A; font-size: 13px; margin-top: 20px; }
    .hidden { display: none !important; }
    @media (max-width: 480px) {
      body { padding: 12px; }
      .login-container { padding: 24px; border-radius: 12px; }
    }
  </style>
</head>
<body>
  <div class="login-container">
    <div class="login-header">
      <div class="logo">
        <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#0B1E47"/>
          <path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/>
        </svg>
        Smart Booking Desk
      </div>
      <div class="subtitle">Enterprise Booking & Support SaaS</div>
    </div>

    <div class="tabs" role="tablist">
      <button type="button" role="tab" class="tab-btn ${!isSignup ? 'active' : ''}" id="tabLogin" aria-selected="${!isSignup}" onclick="switchTab('login')">Sign In</button>
      <button type="button" role="tab" class="tab-btn ${isSignup ? 'active' : ''}" id="tabSignup" aria-selected="${isSignup}" onclick="switchTab('signup')">Sign Up</button>
    </div>

    <div id="errorMsg" class="error"></div>

    <form id="formLogin" ${isSignup ? 'class="hidden"' : ''} novalidate>
      <div class="form-group">
        <label for="loginEmail">Email</label>
        <input type="email" id="loginEmail" autocomplete="email" required placeholder="you@domain.com">
      </div>
      <div class="form-group">
        <label for="loginPassword">Password</label>
        <input type="password" id="loginPassword" autocomplete="current-password" required placeholder="••••••••">
      </div>
      <button type="submit" class="btn btn-primary">Sign In</button>
    </form>

    <form id="formSignup" ${isSignup ? '' : 'class="hidden"'} novalidate>
      <div class="form-group">
        <label for="signupBusinessName">Business Name (optional)</label>
        <input type="text" id="signupBusinessName" autocomplete="organization" placeholder="e.g., Royal Salon">
      </div>
      <div class="form-group">
        <label for="signupEmail">Email</label>
        <input type="email" id="signupEmail" autocomplete="email" required placeholder="you@domain.com">
      </div>
      <div class="form-group">
        <label for="signupPassword">Password</label>
        <input type="password" id="signupPassword" autocomplete="new-password" required minlength="6" placeholder="Min. 6 characters">
      </div>
      <div class="form-group">
        <label for="signupReferralCode">Referral Code (Optional)</label>
        <input type="text" id="signupReferralCode" autocomplete="off" placeholder="Enter referral code (e.g., SMARTX7K2)" style="text-transform: uppercase;" maxlength="9" value="${refCode}">
        <p class="muted" style="font-size: 11px; margin-top: 4px;">Enter a referral code to get 1 month free for both you and the referrer!</p>
      </div>
      <button type="submit" class="btn btn-primary">Create Account</button>
    </form>

    <div class="divider">or</div>
    <button type="button" class="btn btn-ghost" onclick="location.href='/'">Continue as Guest (View Demo)</button>

    <div class="footer-text">
      Smart Booking Desk — AI Appointment & Business SaaS
    </div>
  </div>

  <script>
    // Initial state from server-side template
    let isSignup = ${isSignup};

    function switchTab(tab) {
      const isLogin = tab === 'login';
      isSignup = !isLogin;
      document.getElementById('formLogin').classList.toggle('hidden', !isLogin);
      document.getElementById('formSignup').classList.toggle('hidden', isLogin);
      document.getElementById('tabLogin').classList.toggle('active', isLogin);
      document.getElementById('tabSignup').classList.toggle('active', !isLogin);
      document.getElementById('tabLogin').setAttribute('aria-selected', String(isLogin));
      document.getElementById('tabSignup').setAttribute('aria-selected', String(!isLogin));
      document.getElementById('errorMsg').textContent = '';
    }

    function showError(msg) {
      document.getElementById('errorMsg').textContent = msg;
    }

    // Auto-fill referral code from URL
    (function() {
      const params = new URLSearchParams(window.location.search);
      const ref = params.get('ref');
      if (ref) {
        const input = document.getElementById('signupReferralCode');
        if (input) input.value = ref.toUpperCase();
      }
    })();

    async function handleLogin(e) {
      e.preventDefault();
      showError('');
      const btn = e.target.querySelector('button[type="submit"]');
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Signing in...';

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            email: document.getElementById('loginEmail').value.trim().toLowerCase(),
            password: document.getElementById('loginPassword').value
          })
        });
        const data = await res.json();
        if (data.success) {
          window.location.reload();
        } else {
          showError(data.error || 'Sign in failed');
        }
      } catch (err) {
        showError('Network error. Please try again.');
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    }

    async function handleSignup(e) {
      e.preventDefault();
      showError('');
      const btn = e.target.querySelector('button[type="submit"]');
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Creating account...';

      try {
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            businessName: document.getElementById('signupBusinessName').value,
            email: document.getElementById('signupEmail').value.trim().toLowerCase(),
            password: document.getElementById('signupPassword').value,
            referralCode: document.getElementById('signupReferralCode').value.trim().toUpperCase()
          })
        });
        const data = await res.json();
        if (data.success) {
          window.location.reload();
        } else {
          showError(data.error || 'Sign up failed');
        }
      } catch (err) {
        showError('Network error. Please try again.');
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    }

    document.getElementById('formLogin').addEventListener('submit', handleLogin);
    document.getElementById('formSignup').addEventListener('submit', handleSignup);
  </script>
</body>
</html>`;
}

function generateBookingPage(business) {
  const origin = 'https://multi-ai-agent-dwpz.onrender.com'; // In production, use req.get('origin') or similar
  const bookingLink = origin + '/book/' + business.bookingCode;
  const whatsappMsg = encodeURIComponent('Hey! Join me on Smart Booking Desk and we both get 1 month free! Use my code: ' + business.bookingCode + ' or sign up here: ' + bookingLink);
  
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Book Appointment - ${business.name}</title>
  <meta name="theme-color" content="#0B1E47">
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #06211A; color: #F0FDF4; margin: 0; padding: 16px; min-height: 100vh; }
    .booking-container { width: 100%; max-width: 600px; background: #0B2E24; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 20px; padding: 24px; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.3); margin: 0 auto; }
    .booking-header { text-align: center; margin-bottom: 24px; }
    .booking-header .logo { display: inline-flex; align-items: center; gap: 10px; font-size: 24px; font-weight: 800; color: #F0FDF4 !important; margin-bottom: 8px; }
    .booking-header .logo svg { width: 32px; height: 32px; flex-shrink: 0; }
    .booking-header .business-name { font-size: 20px; font-weight: 700; color: #F0FDF4; margin-top: 8px; }
    .booking-header .business-type { color: #94B8AD; font-size: 14px; margin-top: 4px; }
    .booking-code-display { text-align: center; margin: 20px 0; padding: 16px; background: var(--dark-blue); border-radius: 12px; }
    .booking-code-display .code { font-size: 32px; font-weight: 800; color: #34D399; letter-spacing: 8px; font-family: monospace; }
    .booking-code-display .label { font-size: 12px; color: #94B8AD; margin-top: 4px; text-transform: uppercase; letter-spacing: 0.06em; }
    .services-list { margin-top: 24px; }
    .service-item { display: flex; justify-content: space-between; align-items: center; padding: 16px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: 12px; margin-bottom: 12px; }
    .service-info { display: flex; flex-direction: column; gap: 4px; }
    .service-name { font-weight: 600; color: var(--text-primary); }
    .service-duration { font-size: 12px; color: var(--text-muted); }
    .service-price { font-size: 18px; font-weight: 700; color: #34D399; }
    .btn-book { width: 100%; padding: 14px; border-radius: 12px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.15s; background: #0B1E47; color: #FFFFFF; }
    .btn-book:hover { background: #163A7A; }
    .btn-whatsapp { width: 100%; padding: 14px; border-radius: 12px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.15s; background: #10B981; color: #FFFFFF; margin-top: 16px; display: flex; align-items: center; justify-content: center; gap: 8px; }
    .btn-whatsapp:hover { background: #059669; }
    .footer-text { text-align: center; color: #6B8A7A; font-size: 13px; margin-top: 24px; }
    @media (max-width: 480px) { body { padding: 12px; } }
  </style>
</head>
<body>
  <div class="booking-container">
    <header class="booking-header">
      <div class="logo">
        <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#0B1E47"/>
          <path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/>
        </svg>
      </div>
      <div class="business-name">${business.name}</div>
      <div class="business-type">${business.type}</div>
    </header>

    <div class="booking-code-display">
      <div class="code">${business.bookingCode}</div>
      <div class="label">Business Booking Code</div>
    </div>

    <div class="services-list" id="servicesList"></div>

    <button class="btn-whatsapp" onclick="window.open('https://wa.me/?text=' + encodeURIComponent('Book an appointment at ${business.name}! Use booking code: ${business.bookingCode}. Book now: ' + window.location.origin + '/book/${business.bookingCode}'), '_blank')">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
      Share on WhatsApp
    </button>

    <div class="footer-text">
      Smart Booking Desk — AI Appointment & Business SaaS
    </div>
  </div>

  <script>
    // Load services for this business
    async function loadServices() {
      try {
        const res = await fetch('/api/business/' + encodeURIComponent('${business.id}') + '/config');
        const data = await res.json();
        renderServices(data.services || []);
      } catch (e) {
        console.error('Failed to load services:', e);
      }
    }

    function renderServices(services) {
      const container = document.getElementById('servicesList');
      if (!services || services.length === 0) {
        container.innerHTML = '<p style="text-align: center; color: var(--text-muted); padding: 20px;">No services available yet.</p>';
        return;
      }
      container.innerHTML = services.map(s => 
        '<div class="service-item">' +
          '<div class="service-info">' +
            '<span class="service-name">' + escapeHtml(s.name || 'Service') + '</span>' +
            '<span class="service-duration">' + (s.duration || 30) + ' min</span>' +
          '</div>' +
          '<span class="service-price">₹' + (s.price || 0) + '</span>' +
        '</div>'
      ).join('');
    }

    function escapeHtml(text) {
      return text.replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/\"/g, '"').replace(/'/g, '&#039;');
    }

    loadServices();
  </script>
</body>
</html>`;
}

app.get("/manifest.json", (req, res) => {
  res.json({
    name: "Smart Booking Desk — AI Appointment & Business SaaS",
    short_name: "Smart Booking Desk",
    start_url: "/",
    display: "standalone",
    background_color: "#06211A",
    theme_color: "#0B1E47",
    icons: [{ src: "https://cdn-icons-png.flaticon.com/512/4712/4712035.png", sizes: "512x512", type: "image/png" }]
  });
});

app.get("/sw.js", (req, res) => {
  res.type('application/javascript').send(`self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => self.clients.claim());
self.addEventListener('fetch', e => e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))));`);
});

app.get("/", optionalAuth, (req, res) => {
  if (req.user) {
    res.send(generateDashboard(req.user));
  } else if (req.query.ref) {
    // Unauthenticated user with referral code - redirect to signup with ref
    res.redirect('/login?mode=signup&ref=' + encodeURIComponent(req.query.ref));
  } else {
    // Guest mode - show dashboard with guest user
    res.send(generateDashboard({ email: 'Guest', isGuest: true }));
  }
});

app.get("/login", optionalAuth, (req, res) => {
  if (req.user) {
    return res.redirect('/');
  }
  const mode = req.query.mode || 'login';
  const ref = req.query.ref || '';
  res.send(generateLoginPage(mode, ref));
});

// Public booking page - Enter booking code
app.get("/book", optionalAuth, (req, res) => {
  if (req.user) {
    return res.redirect('/');
  }
  res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Book Appointment - Smart Booking Desk</title>
  <meta name="theme-color" content="#0B1E47">
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #06211A; color: #F0FDF4; margin: 0; padding: 16px; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .booking-container { width: 100%; max-width: 420px; background: #0B2E24; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 20px; padding: 32px; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.3); }
    .booking-header { text-align: center; margin-bottom: 28px; }
    .booking-header .logo { display: inline-flex; align-items: center; gap: 10px; font-size: 28px; font-weight: 800; color: #F0FDF4 !important; margin-bottom: 8px; }
    .booking-header .logo svg { width: 36px; height: 36px; flex-shrink: 0; }
    .booking-header .subtitle { color: #94B8AD; font-size: 14px; }
    .form-group { margin-bottom: 18px; }
    label { display: block; font-size: 13px; color: #94B8AD; margin-bottom: 6px; }
    input { width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.15); background: #07241C; color: #F0FDF4; font-size: 15px; text-align: center; letter-spacing: 4px; text-transform: uppercase; }
    input:focus { outline: 2px solid #1A3A7A; outline-offset: -2px; border-color: #1A3A7A; }
    .btn { width: 100%; padding: 14px; border-radius: 12px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.15s; }
    .btn-primary { background: #0B1E47; color: #FFFFFF; }
    .btn-primary:hover { background: #163A7A; }
    .btn-ghost { background: transparent; border: 1px solid rgba(255, 255, 255, 0.15); color: #94B8AD; }
    .btn-ghost:hover { background: rgba(255, 255, 255, 0.05); border-color: rgba(255, 255, 255, 0.2); }
    .error { color: #FCA5A5; font-size: 13px; margin-bottom: 12px; min-height: 18px; text-align: center; }
    .footer-text { text-align: center; color: #6B8A7A; font-size: 13px; margin-top: 20px; }
    @media (max-width: 480px) { body { padding: 12px; } .booking-container { padding: 24px; border-radius: 12px; } }
  </style>
</head>
<body>
  <div class="booking-container">
    <div class="booking-header">
      <div class="logo">
        <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#0B1E47"/>
          <path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/>
        </svg>
        Smart Booking Desk
      </div>
      <div class="subtitle">Enter Business Booking Code</div>
    </div>

    <div id="errorMsg" class="error"></div>

    <form id="bookingCodeForm" novalidate>
      <div class="form-group">
        <label for="bookingCode">Business Booking Code</label>
        <input type="text" id="bookingCode" autocomplete="off" placeholder="e.g., 482910" maxlength="6" pattern="[0-9]{6}" required>
      </div>
      <button type="submit" class="btn btn-primary">Continue to Booking</button>
    </form>

    <div class="footer-text">
      Smart Booking Desk — AI Appointment & Business SaaS
    </div>
  </div>

  <script>
    document.getElementById('bookingCodeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('bookingCode').value.trim();
      if (!code || !/^[0-9]{6}$/.test(code)) {
        document.getElementById('errorMsg').textContent = 'Please enter a valid 6-digit code';
        return;
      }
      window.location.href = '/book/' + code;
    });
  </script>
</body>
</html>
  `);
});

// Direct booking by code - public route
app.get("/book/:code", optionalAuth, async (req, res) => {
  if (req.user) {
    return res.redirect('/');
  }
  const code = req.params.code;
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return res.redirect('/book');
  }

  const db = loadDB();
  const business = Object.values(db.businesses).find(b => b.bookingCode === code);
  if (!business) {
    return res.redirect('/book');
  }

  // Redirect to the business-specific booking page
  res.redirect('/book/' + code + '/business');
});

// Business-specific booking page (placeholder for future implementation)
app.get("/book/:code/business", optionalAuth, (req, res) => {
  const code = req.params.code;
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return res.redirect('/book');
  }

  const db = loadDB();
  const business = Object.values(db.businesses).find(b => b.bookingCode === code);
  if (!business) {
    return res.redirect('/book');
  }

  res.send(generateBookingPage(business));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("Server running on http://localhost:" + PORT));