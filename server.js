import express from 'express';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config();

// ============================================
// DATABASE: MongoDB/Mongoose Models
// ============================================
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/smartbooking';
const JWT_SECRET = process.env.JWT_SECRET || 'smartbookdesk_fixed_secret_2026_production_ready';
const JWT_EXPIRES_IN = '30d';

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
};

// Mongoose Models
const userSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true, default: () => 'usr_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9) },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  businessName: { type: String, default: '' },
  role: { type: String, default: 'user' },
  plan: { type: String, default: 'trial', enum: ['trial', 'starter', 'pro'] },
  planStatus: { type: String, default: 'active', enum: ['active', 'pending', 'expired'] },
  planExpiresAt: { type: String, default: () => new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString() },
  referralCode: { type: String, unique: true, sparse: true },
  referredBy: { type: String, default: null },
  referralCount: { type: Number, default: 0 },
  freeMonthsEarned: { type: Number, default: 0 },
  paymentRequests: [{
    plan: String,
    amount: Number,
    utr: String,
    status: { type: String, default: 'pending', enum: ['pending', 'verified', 'rejected'] },
    createdAt: { type: String, default: () => new Date().toISOString() }
  }],
  createdAt: { type: String, default: () => new Date().toISOString() }
});

const businessSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  type: { type: String, required: true },
  details: { type: String, required: true },
  instructions: { type: String, default: '' },
  adminProfile: {
    adminName: { type: String, default: '' },
    businessName: { type: String, default: '' },
    contactPhone: { type: String, default: '' },
    contactEmail: { type: String, default: '' },
    address: { type: String, default: '' },
    bio: { type: String, default: '' }
  },
  whatsapp: {
    businessNumber: { type: String, default: '' },
    autoConfirmTemplate: { type: String, default: 'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!' },
    sendConfirmationLink: { type: Boolean, default: true }
  },
  services: [{
    name: String,
    price: { type: Number, default: 0 },
    duration: { type: Number, default: 30 }
  }],
  staff: [{
    name: String,
    role: String,
    status: { type: String, enum: ['active', 'inactive'], default: 'active' }
  }],
  workingHours: {
    monday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    tuesday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    wednesday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    thursday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    friday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    saturday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: false } },
    sunday: { open: { type: String, default: "10:00" }, close: { type: String, default: "20:00" }, closed: { type: Boolean, default: true } }
  },
  timeOff: [{
    start: String,
    end: String,
    reason: String
  }],
  staff: [],
  upi: {
    enabled: { type: Boolean, default: false },
    upiId: { type: String, default: '' },
    payeeName: { type: String, default: '' },
    advanceAmount: { type: Number, default: 0 },
    advanceType: { type: String, enum: ['fixed', 'percentage'], default: 'fixed' },
    payeeName: { type: String, default: '' }
  },
  bookingCode: { type: String, unique: true, sparse: true },
  userId: { type: String, ref: 'User' }
}, { timestamps: true });

const bookingSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  businessId: { type: String, required: true },
  businessName: { type: String, required: true },
  customerName: { type: String, required: true },
  phone: { type: String, required: true },
  requestType: { type: String, default: 'Booking' },
  details: { type: String, default: '' },
  status: { type: String, default: 'pending', enum: ['pending', 'confirmed', 'cancelled', 'pending_advance', 'completed'] },
  utrReference: { type: String, default: '' },
  verifiedAt: { type: String },
  timestamp: { type: String, default: () => new Date().toISOString() },
  price: { type: Number, default: 0 },
  businessId: { type: String }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);
const Business = mongoose.model('Business', businessSchema);
const Booking = mongoose.model('Booking', bookingSchema);

// Connect to MongoDB
async function connectDB() {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('MongoDB connected');
  } catch (e) {
    console.error('MongoDB connection error:', e);
    process.exit(1);
  }
}

// ============================================
// Helper Functions
// ============================================

async function findUserByEmail(email) {
  return await User.findOne({ email });
}

async function findUserById(id) {
  return await User.findOne({ id });
}

async function createUser(userData) {
  const user = new User(userData);
  await user.save();
  return user.toObject();
}

async function findBusinessById(id) {
  return await Business.findOne({ id });
}

async function findBusinessByBookingCode(code) {
  return await Business.findOne({ bookingCode: code });
}

async function getUserBusinessIds(user) {
  const businesses = await Business.find({ userId: user.id });
  return businesses.map(b => b.id);
}

function generateBookingCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function generateReferralCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = 'SMART';
  for (let i = 0; i < 4; i++) {
    code += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.charAt(Math.floor(Math.random() * 36));
  }
  return code;
}

// ============================================
// AI: Google GenAI Configuration
// ============================================

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

// Model fallback chain for resilience
const MODELS = [
  'gemini-2.0-flash-exp',
  'gemini-1.5-flash',
  'gemini-1.5-pro'
];

// ============================================
// SECURITY: NoSQL Injection Prevention
// ============================================

function sanitizeInput(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const sanitized = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key.startsWith('$') || key.includes('.')) continue;
    if (typeof value === 'object' && value !== null) {
      sanitized[key] = sanitizeInput(value);
    } else if (typeof value === 'string') {
      sanitized[key] = value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;');
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

// ============================================
// SECURITY: Rate Limiting (in-memory)
// ============================================

const rateLimitStore = new Map();
const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX = 20;

function rateLimiter(max = 20, windowMs = 15 * 60 * 1000) {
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

// ============================================
// Public Booking Page Generator
// ============================================

function generateBookingPage(business, req = null) {
  const services = business.services || [];
  const whatsapp = business.whatsapp || {};
  const businessName = business.name || 'Business';
  const bookingCode = business.bookingCode || '';
  const businessPhone = whatsapp.businessNumber || '';
  const host = req ? req.get('host') : 'smartbookdesk.com';

  const servicesHtml = services.length > 0
    ? services.map(s => `<option value="${s.name}">${s.name}${s.price ? ` - ₹${s.price}` : ''}${s.duration ? ` (${s.duration} min)` : ''}</option>`).join('')
    : '<option value="">No services configured</option>';

  const whatsappShareUrl = bookingCode
    ? `https://wa.me/?text=${encodeURIComponent(`Book an appointment at ${businessName}: https://${host}/book/${bookingCode}`)}`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Book Appointment - ${businessName}</title>
  <meta name="theme-color" content="#0B1E47">
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #06211A; color: #F0FDF4; margin: 0; padding: 16px; min-height: 100vh; }
    .booking-container { width: 100%; max-width: 420px; background: #0B2E24; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 20px; padding: 32px; box-shadow: 0 4px 24px rgba(0, 0, 0, 0.3); margin: 0 auto; }
    .booking-header { text-align: center; margin-bottom: 28px; }
    .booking-header .logo { display: inline-flex; align-items: center; gap: 10px; font-size: 28px; font-weight: 800; color: #F0FDF4 !important; margin-bottom: 8px; }
    .booking-header .logo svg { width: 36px; height: 36px; flex-shrink: 0; }
    .booking-header .subtitle { color: #94B8AD; font-size: 14px; }
    .booking-header .business-name { font-size: 20px; font-weight: 700; color: #F0FDF4; margin-top: 8px; }
    .form-group { margin-bottom: 18px; }
    label { display: block; font-size: 13px; color: #94B8AD; margin-bottom: 6px; }
    input, select, textarea { width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.15); background: #07241C; color: #F0FDF4; font-size: 15px; }
    input:focus, select:focus, textarea:focus { outline: 2px solid #1A3A7A; outline-offset: -2px; border-color: #1A3A7A; }
    textarea { min-height: 100px; resize: vertical; }
    .btn { width: 100%; padding: 14px; border-radius: 12px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.15s; }
    .btn-primary { background: #0B1E47; color: #FFFFFF; }
    .btn-primary:hover { background: #163A7A; }
    .btn-ghost { background: transparent; border: 1px solid rgba(255, 255, 255, 0.15); color: #94B8AD; }
    .btn-ghost:hover { background: rgba(255, 255, 255, 0.05); border-color: rgba(255, 255, 255, 0.2); }
    .error { color: #FCA5A5; font-size: 13px; margin-bottom: 12px; min-height: 18px; text-align: center; }
    .success { color: #86EFAC; font-size: 13px; margin-bottom: 12px; min-height: 18px; text-align: center; }
    .footer-text { text-align: center; color: #6B8A7A; font-size: 13px; margin-top: 20px; }
    .whatsapp-btn { display: inline-flex; align-items: center; gap: 8px; width: 100%; padding: 12px; border-radius: 12px; background: #25D366; border: none; color: #fff; font-size: 15px; font-weight: 700; cursor: pointer; text-decoration: none; justify-content: center; transition: all 0.15s; }
    .whatsapp-btn:hover { background: #128C7E; }
    @media (max-width: 480px) { body { padding: 12px; } .booking-container { padding: 24px; border-radius: 12px; } }
  </style>
</head>
<body>
  <div class="booking-container">
    <div class="booking-header">
      <div class="logo"><svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0B1E47"/><path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>Smart Booking Desk</div>
      <div class="subtitle">Book an Appointment</div>
      <div class="business-name">${businessName}</div>
    </div>
    <div id="errorMsg" class="error"></div>
    <div id="successMsg" class="success"></div>
    <form id="bookingForm" novalidate>
      <div class="form-group"><label for="customerName">Your Name</label><input type="text" id="customerName" autocomplete="name" required placeholder="John Doe"></div>
      <div class="form-group"><label for="phone">Phone Number</label><input type="tel" id="phone" autocomplete="tel" required placeholder="+91 98765 43210"></div>
      <div class="form-group"><label for="service">Service</label><select id="service" required>${servicesHtml}</select></div>
      <div class="form-group"><label for="date">Preferred Date</label><input type="date" id="date" required></div>
      <div class="form-group"><label for="time">Preferred Time</label><input type="time" id="time" required></div>
      <div class="form-group"><label for="notes">Notes (Optional)</label><textarea id="notes" placeholder="Any special requests..."></textarea></div>
      <button type="submit" class="btn btn-primary">Submit Booking Request</button>
    </form>
    ${businessPhone ? `<a href="https://wa.me/${businessPhone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I'd like to book an appointment at ${businessName}.`)}" class="whatsapp-btn" target="_blank" rel="noopener"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.454.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.472.099-.174.05-.372-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.372-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/></svg>Contact via WhatsApp</a>` : ''}
    <div class="footer-text">Powered by Smart Booking Desk — AI Appointment & Business SaaS</div>
  </div>
  <script>
    // Set minimum date to today
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('date').min = today;

    document.getElementById('bookingForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errorMsg = document.getElementById('errorMsg');
      const successMsg = document.getElementById('successMsg');
      errorMsg.textContent = '';
      successMsg.textContent = '';

      const customerName = document.getElementById('customerName').value.trim();
      const phone = document.getElementById('phone').value.trim();
      const service = document.getElementById('service').value;
      const date = document.getElementById('date').value;
      const time = document.getElementById('time').value;
      const notes = document.getElementById('notes').value.trim();

      if (!customerName || !phone || !service || !date || !time) {
        errorMsg.textContent = 'Please fill all required fields';
        return;
      }

      const submitBtn = document.querySelector('button[type="submit"]');
      const originalText = submitBtn.textContent;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting...';

      try {
        const response = await fetch('/api/book/${bookingCode}', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ customerName, phone, service, date, time, notes })
        });
        const data = await response.json();
        if (data.success) {
          successMsg.textContent = 'Booking request submitted! Business will confirm shortly.';
          document.getElementById('bookingForm').reset();
          ${businessPhone ? `setTimeout(() => { window.open('https://wa.me/${businessPhone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I just booked ${service} on ${date} at ${time} at ${businessName}. Booking ID: ` + data.booking.id + `)`)}', '_blank'); }, 1500);` : ''}
        } else {
          errorMsg.textContent = data.error || 'Booking failed. Please try again.';
        }
      } catch (err) {
        errorMsg.textContent = 'Network error. Please try again.';
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
      }
    });
  </script>
</body>
</html>`;
}

// ============================================
// Database Initialization & Backfill
// ============================================

async function loadDB() {
  try {
    // Backfill bookingCode for existing businesses
    const businessesWithoutCode = await Business.find({ bookingCode: { $exists: false } });
    for (const biz of businessesWithoutCode) {
      let code;
      let attempts = 0;
      do {
        code = generateBookingCode();
        const exists = await Business.findOne({ bookingCode: code });
        if (!exists) break;
        attempts++;
      } while (attempts < 10);
      if (code) {
        biz.bookingCode = code;
        await biz.save();
        console.log(`Backfilled bookingCode ${code} for business ${biz.name}`);
      }
    }
    console.log('Database initialization complete');
  } catch (e) {
    console.error('loadDB error:', e);
  }
}

// ============================================
// APP SETUP
// ============================================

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

// Apply rate limiting to auth endpoints
app.use('/api/auth/login', rateLimiter(10, 15 * 60 * 1000));
app.use('/api/auth/signup', rateLimiter(5, 15 * 60 * 1000));
app.use('/api/auth/me', rateLimiter(30, 15 * 60 * 1000));
app.use('/api/chat', rateLimiter(30, 60 * 1000));

app.use(express.json());
app.use(cookieParser());

// Apply input sanitization middleware
app.use((req, res, next) => {
  req.body = sanitizeInput(req.body);
  next();
});

// ============================================
// AUTH MIDDLEWARE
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
async function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  const user = await User.findOne({ id: req.user.userId });
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  req.user = user;
  next();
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
    details
  };
  console.log('[ADMIN ACTION]', JSON.stringify(logEntry));
}

// ============================================
// FRONTEND ROUTES - Strict Auth Required
// ============================================

function generateDashboard(user) {
  // Dashboard HTML generation (same as before but with user data)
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
    html, body { height: 100%; overflow: hidden; overflow-x: hidden; }
    body { font-family: var(--font-sans); background: var(--dark-green); color: var(--text-primary); font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
    .app-layout { display: grid; grid-template-columns: 0 1fr; grid-template-rows: 64px 1fr; height: 100vh; transition: grid-template-columns var(--transition-normal); }
    .app-layout.drawer-open { grid-template-columns: 280px 1fr; }
    .top-header { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; height: 64px; padding: 0 24px; background: var(--dark-green-elevated); border-bottom: 1px solid var(--border); box-shadow: var(--shadow-sm); z-index: 100; }
    .header-left, .header-center, .header-right { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .header-left { justify-content: flex-start; width: 33%; }
    .header-center { justify-content: center; width: 34%; }
    .header-right { justify-content: flex-end; width: 33%; }
    .menu-btn { width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; background: transparent; border: none; border-radius: var(--radius-md); color: #F0FDF4 !important; cursor: pointer; transition: all var(--transition-fast); font-size: 20px; line-height: 1; position: relative; overflow: hidden; }
    .menu-btn::before { content: ''; position: absolute; inset: 0; background: radial-gradient(circle at center, rgba(255,255,255,0.1) 0%, transparent 70%); opacity: 0; transform: scale(0); transition: opacity var(--transition-fast), transform var(--transition-fast); border-radius: inherit; }
    .menu-btn:hover { color: var(--dark-blue); background: rgba(11,30,71,0.04); }
    .menu-btn:active { transform: scale(0.92); }
    .menu-btn:active::before { opacity: 1; transform: scale(2.5); transition: 0s; }
    .menu-btn:focus-visible { outline: 2px solid var(--dark-blue); outline-offset: 2px; }
    .logo { display: flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 700; color: #F0FDF4 !important; text-decoration: none; cursor: pointer; padding: 6px 12px; border-radius: var(--radius-md); transition: all var(--transition-fast); white-space: nowrap; }
    .logo:hover { background: rgba(255,255,255,0.08); }
    .logo:active { transform: scale(0.98); }
    .logo svg { width: 28px; height: 28px; flex-shrink: 0; }
    .status-badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.25); color: #059669; font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
    .status-badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: #10b981; flex-shrink: 0; animation: pulse 2s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    .user-info { font-size: 13px; color: var(--text-secondary); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .btn-logout { padding: 8px 16px; border-radius: var(--radius-md); background: #DC2626 !important; border: 1px solid #EF4444 !important; color: #FFFFFF !important; font-size: 13px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); }
    .btn-logout:hover { background: #B91C1C !important; }
    .btn-logout:active { transform: scale(0.96); }
    .drawer-backdrop { position: fixed; inset: 0; z-index: 90; background: rgba(11, 30, 71, 0.35); backdrop-filter: blur(6px); opacity: 0; visibility: hidden; pointer-events: none; transition: opacity var(--transition-normal), visibility var(--transition-normal); }
    .app-layout.drawer-open .drawer-backdrop { opacity: 1; visibility: visible; pointer-events: auto; }
    .left-drawer { position: relative; z-index: 95; background: var(--dark-green-elevated); border-right: 1px solid var(--border); display: flex; flex-direction: column; transform: translateX(-100%); transition: transform var(--transition-slow); overflow-y: auto; }
    .app-layout.drawer-open .left-drawer { transform: translateX(0); }
    .drawer-header { padding: 20px 24px; border-bottom: 1px solid var(--border); display: flex; align-items: center; gap: 10px; font-size: 13px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.06em; }
    .drawer-header svg { width: 18px; height: 18px; color: var(--dark-blue); }
    .drawer-nav { flex: 1; padding: 16px 12px; display: flex; flex-direction: column; gap: 4px; }
    .drawer-item { display: flex; align-items: center; gap: 12px; width: 100%; padding: 14px 16px; border: none; border-radius: var(--radius-md); background: transparent; color: var(--text-primary); font-size: 14px; font-weight: 500; text-align: left; cursor: pointer; transition: all var(--transition-fast); position: relative; overflow: hidden; }
    .drawer-item::before { content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 3px; height: 0; background: var(--dark-blue); border-radius: 0 3px 3px 0; transition: height var(--transition-fast); opacity: 0; }
    .drawer-item:hover { background: rgba(11,30,71,0.04); color: var(--dark-blue); }
    .drawer-item:active { transform: scale(0.98); }
    .drawer-item.active { background: rgba(11,30,71,0.08); color: var(--dark-blue); }
    .drawer-item.active::before { height: 24px; opacity: 1; }
    .drawer-item svg { width: 20px; height: 20px; flex-shrink: 0; color: var(--text-muted); transition: color var(--transition-fast); }
    .drawer-item:hover svg, .drawer-item.active svg { color: var(--dark-blue); }
    .drawer-item:focus-visible { outline: 2px solid var(--dark-blue); outline-offset: -2px; }
    .main-content { grid-column: 2; grid-row: 2; overflow-y: auto; padding: 24px 32px; max-width: 1200px; width: 100%; margin: 0 auto; }
    .section { display: none; animation: sectionEnter var(--transition-normal) forwards; }
    .section.active { display: block; }
    @keyframes sectionEnter { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
    .overview-grid { display: grid; grid-template-columns: 1fr; gap: 20px; }
    .revenue-hero { background: linear-gradient(135deg, var(--dark-blue) 0%, var(--dark-blue-hover) 100%); border-radius: var(--radius-xl); padding: 32px; color: #fff; position: relative; overflow: hidden; box-shadow: var(--shadow-lg); }
    .revenue-hero::before { content: ''; position: absolute; top: -50%; right: -20%; width: 300px; height: 300px; background: radial-gradient(circle, rgba(255,255,255,0.08) 0%, transparent 70%); pointer-events: none; }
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
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
    .kpi-card { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px; display: flex; flex-direction: column; gap: 12px; transition: all var(--transition-fast); position: relative; overflow: hidden; }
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
    .back-btn { display: inline-flex; align-items: center; gap: 8px; padding: 10px 16px; margin-bottom: 20px; background: transparent; border: 1px solid var(--border); border-radius: var(--radius-md); color: var(--text-secondary); font-size: 13px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); }
    .back-btn:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; transform: translateX(-2px); }
    .back-btn:active { transform: scale(0.98); }
    .back-btn svg { width: 16px; height: 16px; flex-shrink: 0; }
    .chat-container { display: grid; grid-template-columns: 320px 1fr; gap: 20px; height: calc(100vh - 140px); min-height: 600px; }
    .chat-sidebar { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); display: flex; flex-direction: column; overflow: hidden; }
    .chat-main { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); display: flex; flex-direction: column; overflow: hidden; }
    .panel-header { padding: 16px 20px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; }
    .panel-title { font-size: 14px; font-weight: 700; color: var(--text-primary); }
    .business-select { flex: 1; max-width: 280px; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--input-bg); color: var(--input-text); font-size: 13px; cursor: pointer; transition: all var(--transition-fast); }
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
    .chat-input { flex: 1; padding: 12px 16px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--input-bg); color: var(--input-text); font-size: 14px; transition: all var(--transition-fast); }
    .chat-input:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .btn-send { width: 44px; height: 44px; border-radius: var(--radius-md); background: var(--dark-blue); border: none; color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all var(--transition-fast); }
    .btn-send:hover { background: var(--dark-blue-hover); transform: scale(1.05); }
    .btn-send:active { transform: scale(0.95); }
    .btn-send svg { width: 18px; height: 18px; }
    .bookings-toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--border); }
    .search-box { flex: 1; min-width: 240px; position: relative; }
    .search-box input { width: 100%; padding: 10px 14px 10px 40px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--input-bg); color: var(--input-text); font-size: 13px; transition: all var(--transition-fast); }
    .search-box input:focus { outline: 2px solid var(--dark-blue); outline-offset: -2px; border-color: var(--dark-blue); }
    .search-box svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: 18px; height: 18px; color: var(--text-muted); pointer-events: none; }
    .filter-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .filter-btn { padding: 8px 14px; border-radius: 999px; border: 1px solid var(--border); background: var(--dark-green-elevated); color: var(--text-secondary); font-size: 12px; font-weight: 600; cursor: pointer; transition: all var(--transition-fast); }
    .filter-btn:hover { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; }
    .filter-btn.active { background: var(--dark-blue); border-color: var(--dark-blue); color: #fff; }
    .filter-btn:active { transform: scale(0.96); }
    .admin-grid { display: grid; grid-template-columns: 280px 1fr; gap: 20px; height: calc(100vh - 140px); min-height: 600px; }
    .admin-sidebar { background: var(--dark-green-card); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow-y: auto; }
    .admin-tabs { padding: 8px; display: flex; flex-direction: column; gap: 4px; }
    .admin-tab { width: 100%; display: flex; align-items: center; gap: 12px; padding: 12px 16px; border: none; border-radius: var(--radius-md); background: transparent; color: var(--text-secondary); font-size: 13px; font-weight: 500; text-align: left; cursor: pointer; transition: all var(--transition-fast); position: relative; }
    .admin-tab::before { content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 3px; height: 0; background: var(--dark-blue); border-radius: 0 3px 3px 0; transition: height var(--transition-fast); opacity: 0; }
    .admin-tab:hover { background: rgba(11,30,71,0.04); color: var(--dark-blue); }
    .admin-tab.active { background: rgba(16, 185, 129, 0.15); color: var(--text-primary); }
.admin-tab.active svg { color: var(--text-primary); }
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
    .form-field input, .form-field select, .form-field textarea { padding: 10px 14px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--input-bg); color: var(--input-text); font-size: 13px; font-family: inherit; transition: all var(--transition-fast); }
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
    .list-container { display: flex; flex-direction: column; gap: 10px; }
    .list-item { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: var(--input-bg); border: 1px solid var(--border); border-radius: var(--radius-md); transition: all var(--transition-fast); }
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
    .hours-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    .hour-card { padding: 16px; background: var(--input-bg); border: 1px solid var(--border); border-radius: var(--radius-md); }
    .hour-day { font-weight: 600; text-transform: capitalize; margin-bottom: 10px; color: var(--text-primary); }
    .hour-row { display: flex; gap: 8px; align-items: center; }
    .hour-row label { font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; gap: 6px; cursor: pointer; }
    .hour-row input[type="checkbox"] { width: 16px; height: 16px; accent-color: var(--dark-blue); }
    .hour-row input[type="time"] { flex: 1; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--canvas-elevated); color: var(--text-primary); font-size: 12px; }
    .upi-card { background: var(--input-bg); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 20px; margin-top: 16px; }
    .upi-link-display { font-family: monospace; font-size: 12px; background: var(--dark-green-card); padding: 12px; border-radius: var(--radius-md); border: 1px solid var(--border); word-break: break-all; margin: 12px 0; }
    .add-biz-form { max-width: 640px; }
    .add-biz-form .form-grid { grid-template-columns: 1fr; }
    @media (max-width: 1024px) { .chat-container, .admin-grid { grid-template-columns: 1fr; } .chat-sidebar, .admin-sidebar { position: absolute; left: 0; top: 64px; bottom: 0; width: 320px; z-index: 50; transform: translateX(-100%); transition: transform var(--transition-normal); box-shadow: var(--shadow-lg); border-radius: 0 0 var(--radius-lg) 0; } .chat-sidebar.open, .admin-sidebar.open { transform: translateX(0); } .kpi-grid { grid-template-columns: 1fr; } .revenue-breakdown { grid-template-columns: 1fr; } .booking-row { grid-template-columns: 1fr; gap: 8px; } .booking-actions { justify-content: flex-end; } .main-content { padding: 16px; } }
    @media (max-width: 640px) { .top-header { padding: 0 16px; } .header-left, .header-center, .header-right { width: auto; } .header-center { order: -1; width: 100%; justify-content: center; margin-bottom: 8px; } .user-info { display: none; } .revenue-amount { font-size: 36px; } .kpi-value { font-size: 24px; } }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; } }
    :focus:not(:focus-visible) { outline: none; }
    :focus-visible { outline: 2px solid var(--dark-blue); outline-offset: 2px; }
  </style>
</head>
<body>
  <div class="app-layout" id="appLayout">
    <div class="drawer-backdrop" id="drawerBackdrop" aria-hidden="true"></div>
    <header class="top-header" role="banner">
      <div class="header-left">
        <button type="button" class="menu-btn" id="menuBtn" aria-label="Open navigation menu" aria-expanded="false" aria-controls="leftDrawer">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="20" y2="18"></line></svg>
        </button>
      </div>
      <div class="header-center">
        <a href="#" class="logo" id="logoBtn" aria-label="Smart Booking Desk - Back to Overview"><svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0B1E47"/><path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>Smart Booking Desk</a>
      </div>
      <div class="header-right">
        <span class="status-badge" aria-label="System status">Cloud Synced</span>
        ${user.isGuest ? `<button type="button" class="btn-login" onclick="location.href='/login'"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 5"/><line x1="15" y1="12" x2="3" y2="12"/></svg>Login / Sign Up</button>` : `<span class="user-info" id="userEmail">${user.email}</span><button type="button" class="btn-logout" onclick="logout()">Logout</button>`}
      </div>
    </header>
    <div class="drawer-backdrop" id="drawerBackdrop" aria-hidden="true"></div>
    <aside class="left-drawer" id="leftDrawer" role="navigation" aria-label="Main navigation">
      <div class="drawer-header"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg>Navigation</div>
      <nav class="drawer-nav" aria-label="Main sections"><button type="button" class="drawer-item active" data-section="overview" aria-current="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>Overview & Stats</button><button type="button" class="drawer-item" data-section="chat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>Chat & Business Selector</button><button type="button" class="drawer-item" data-section="bookings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>Saved Bookings & Orders</button><button type="button" class="drawer-item" data-section="admin"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1 1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>Admin Setup Center</button><button type="button" class="drawer-item" data-section="addbiz"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>+ Add Business</button><button type="button" class="drawer-item" data-section="plans"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h12M6 12h12M6 16h8"/></svg>Plans & Referral</button></nav></aside><main class="main-content" role="main" id="mainContent"><section class="section active" id="section-overview" aria-labelledby="overview-title"><div class="overview-grid"><article class="revenue-hero" aria-label="Revenue overview"><div class="revenue-header"><span class="revenue-title">Total Revenue</span><span class="revenue-period"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>This Month</span></div><div class="revenue-main"><div class="revenue-amount" id="revenueTotal">₹0</div><div class="revenue-change positive" id="revenueChange"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 6 13.5 15.5 8.5 10.5"/></svg><span id="revenueChangeText">—</span></div></div><div class="revenue-breakdown"><div class="revenue-stat"><div class="revenue-stat-value" id="statConfirmed">0</div><div class="revenue-stat-label">Confirmed</div></div><div class="revenue-stat"><div class="revenue-stat-value" id="statPending">0</div><div class="revenue-stat-label">Pending</div></div><div class="revenue-stat"><div class="revenue-stat-value" id="statBusinesses">0</div><div class="revenue-stat-label">Businesses</div></div></div></article><div class="kpi-grid" role="list" aria-label="Key metrics"><article class="kpi-card mint" role="listitem"><div class="kpi-header"><div class="kpi-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></div><span class="kpi-trend positive" id="trendBookings">+0%</span></div><div class="kpi-body"><div class="kpi-value" id="kpiBookings">0</div><div class="kpi-label">Total Bookings</div></div></article><article class="kpi-card peach" role="listitem"><div class="kpi-header"><div class="kpi-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div><span class="kpi-trend positive" id="trendCustomers">+0%</span></div><div class="kpi-body"><div class="kpi-value" id="kpiCustomers">0</div><div class="kpi-label">Unique Customers</div></div></article><article class="kpi-card sky" role="listitem"><div class="kpi-header"><div class="kpi-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg></div><span class="kpi-trend positive" id="trendWhatsApp">+0%</span></div><div class="kpi-body"><div class="kpi-value" id="kpiWhatsApp">0</div><div class="kpi-label">WhatsApp Sent</div></div></article><article class="kpi-card rose" role="listitem"><div class="kpi-header"><div class="kpi-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 16v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05"/><path d="M12 22.08V12"/></svg></div><span class="kpi-trend positive" id="trendAI">24/7</span></div><div class="kpi-body"><div class="kpi-value" id="kpiAI">Active</div><div class="kpi-label">AI Engine</div></div></article></div><article class="recent-section" aria-labelledby="recent-title"><header class="section-header"><h2 class="section-title" id="recent-title">Recent Bookings</h2><a href="#" class="section-link" onclick="switchSection('bookings'); return false;">View All<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg></a></header><div class="bookings-list" id="recentBookingsList"><div class="empty-state" id="emptyRecent"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 12px; opacity: 0.4;" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size: 14px; font-weight: 500; color: var(--text-secondary); margin-bottom: 4px;">No bookings yet</p><p style="font-size: 12px;">New bookings will appear here</p></div></div></article></div></section><section class="section" id="section-chat" aria-labelledby="chat-title"><button type="button" class="back-btn" onclick="switchSection('overview')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>Back to Overview</button><div class="chat-container"><aside class="chat-sidebar" id="chatSidebar" aria-label="Business selector"><header class="panel-header"><h3 class="panel-title">Business Selector</h3></header><div style="padding: 16px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; flex: 1;"><div class="form-field"><label for="bizSelect">Active Business</label><select id="bizSelect" class="business-select" onchange="resetChat()"></select></div><button type="button" class="btn-primary" onclick="copyClientLink()" style="width: 100%; justify-content: center;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>Copy Client Link</button></div></aside><div class="chat-main"><header class="panel-header"><h3 class="panel-title" id="chat-title">Chat Assistant</h3></header><div class="chat-messages" id="chatBox" role="log" aria-live="polite"></div><div class="chat-input-area"><input type="text" class="chat-input" id="msgInput" placeholder="Type your message..." onkeypress="if(event.key==='Enter') sendMsg()" aria-label="Message input"><button type="button" class="btn-send" onclick="sendMsg()" aria-label="Send message"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg></button></div></div></div></section><section class="section" id="section-bookings" aria-labelledby="bookings-title"><button type="button" class="back-btn" onclick="switchSection('overview')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>Back to Overview</button><div class="bookings-toolbar"><div class="search-box" style="flex: 1; min-width: 280px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><input type="search" id="bkSearch" placeholder="Search name, phone, ID..." oninput="filterBookings()" aria-label="Search bookings"></div><div class="filter-group"><button type="button" class="filter-btn active" data-status="all" onclick="setBookingFilter('all')">All</button><button type="button" class="filter-btn" data-status="confirmed" onclick="setBookingFilter('confirmed')">Confirmed</button><button type="button" class="filter-btn" data-status="cancelled" onclick="setBookingFilter('cancelled')">Cancelled</button><button type="button" class="filter-btn" data-status="pending" onclick="setBookingFilter('pending')">Pending</button><button type="button" class="filter-btn" data-status="pending_advance" onclick="setBookingFilter('pending_advance')">Pending Advance</button></div></div><div class="bookings-list" id="recordsBox" style="max-height: calc(100vh - 220px); overflow-y: auto;"></div></section><section class="section" id="section-admin" aria-labelledby="admin-title"><button type="button" class="back-btn" onclick="switchSection('overview')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>Back to Overview</button><div class="admin-grid"><aside class="admin-sidebar" id="adminSidebar" aria-label="Admin sections"><nav class="admin-tabs" role="tablist"><button type="button" class="admin-tab active" data-tab="profile" role="tab" aria-selected="true" aria-controls="admin-profile"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>Profile</button><button type="button" class="admin-tab" data-tab="whatsapp" role="tab" aria-selected="false" aria-controls="admin-whatsapp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>WhatsApp</button><button type="button" class="admin-tab" data-tab="services" role="tab" aria-selected="false" aria-controls="admin-services"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>Services & Pricing</button><button type="button" class="admin-tab" data-tab="staff" role="tab" aria-selected="false" aria-controls="admin-staff"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>Staff</button><button type="button" class="admin-tab" data-tab="hours" role="tab" aria-selected="false" aria-controls="admin-hours"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>Hours & Time Off</button><button type="button" class="admin-tab" data-tab="upi" role="tab" aria-selected="false" aria-controls="admin-upi"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="6" x2="22" y2="6"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="18" x2="22" y2="18"/><line x1="6" y1="2" x2="22" y2="22"/><line x1="12" y1="2" x2="22" y2="22"/><line x1="18" y1="2" x2="22" y2="22"/></svg>UPI & Advance</button></nav></aside><div class="admin-content"><div class="admin-panel active" id="admin-profile" role="tabpanel" aria-labelledby="profile-tab"><h3 class="panel-title" style="margin-bottom: 20px;">Admin & Business Profile</h3><div class="form-grid"><div class="form-field"><label for="cfgAdminName">Admin Name</label><input type="text" id="cfgAdminName" placeholder="Your name"></div><div class="form-field"><label for="cfgBusinessName">Business Name</label><input type="text" id="cfgBusinessName" placeholder="Business name"></div><div class="form-field"><label for="cfgContactPhone">Contact Phone</label><input type="tel" id="cfgContactPhone" placeholder="+91 98765 43210"></div><div class="form-field"><label for="cfgContactEmail">Contact Email</label><input type="email" id="cfgContactEmail" placeholder="contact@business.com"></div><div class="form-field full"><label for="cfgAddress">Address</label><textarea id="cfgAddress" rows="2" placeholder="Full business address"></textarea></div><div class="form-field full"><label for="cfgBio">Business Bio / Tagline</label><textarea id="cfgBio" rows="2" placeholder="Short description for customers"></textarea></div><button type="button" class="btn-primary" onclick="saveBusinessConfig('profile')" style="width: 100%; margin-top: 16px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><line x1="12" y1="17" x2="12" y2="12"></line></svg>Save Business Profile</button></div><div style="margin-top: 24px; padding: 20px; background: var(--dark-green-elevated); border: 1px solid var(--border); border-radius: var(--radius-lg);"><h4 style="font-size: 14px; font-weight: 700; color: var(--text-secondary); margin-bottom: 16px;">Unique Booking Code</h4><div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 16px;"><code id="adminBookingCodeDisplay" style="flex: 1; background: var(--dark-blue); color: #fff; padding: 16px 24px; border-radius: var(--radius-md); font-size: 24px; font-weight: 800; letter-spacing: 4px; text-align: center; font-family: monospace; min-width: 200px;">-</code><button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('adminBookingCodeDisplay').textContent)" style="white-space: nowrap;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>Copy Code</button></div><div style="margin-top: 16px;"><label style="font-size: 12px; font-weight: 600; color: var(--text-secondary); display: block; margin-bottom: 8px;">Direct Booking Link</label><div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;"><input type="text" id="adminBookingLinkDisplay" readonly style="flex: 1; background: var(--input-bg); padding: 12px 16px; border-radius: var(--radius-md); border: 1px solid var(--border); color: var(--text-primary); font-size: 13px; font-family: monospace;"><button type="button" class="btn-primary" onclick="copyToClipboard(document.getElementById('adminBookingLinkDisplay').value)" style="white-space: nowrap;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>Copy Link</button><a id="adminWhatsappShareBtn" href="#" target="_blank" class="btn-primary" style="background: #10B981; white-space: nowrap; text-decoration: none; justify-content: center;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>Share on WhatsApp</a></div></div></div></div><div class="admin-panel" id="admin-whatsapp" role="tabpanel" aria-labelledby="whatsapp-tab"><h3 class="panel-title" style="margin-bottom: 20px;">WhatsApp Settings</h3><div class="form-grid"><div class="form-field"><label for="cfgWaNumber">Business WhatsApp Number (with country code)</label><input type="tel" id="cfgWaNumber" placeholder="919876543210"></div></div><div class="checkbox-field"><input type="checkbox" id="cfgWaAutoConfirm" checked><label for="cfgWaAutoConfirm">Send WhatsApp Booking Confirmation Link</label></div><div class="form-field full"><label for="cfgWaTemplate">Auto-Confirm Message Template</label><textarea id="cfgWaTemplate" rows="3" placeholder="Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!"></textarea><p class="muted" style="font-size: 11px; margin-top: 4px;">Available variables: {{service}}, {{date}}, {{time}}, {{bookingId}}, {{businessName}}, {{customerName}}</p></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;"><button class="btn-primary" onclick="saveBusinessConfig('whatsapp')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>Save WhatsApp Settings</button></div></div><div class="admin-panel" id="admin-services" role="tabpanel" aria-labelledby="services-tab"><h3 class="panel-title" style="margin-bottom: 20px;">Services & Pricing</h3><p class="muted" style="margin-bottom: 20px;">Add, edit, or remove services. These will be used by the AI for booking and pricing.</p><div class="list-container" id="servicesList"></div><div class="add-row"><input type="text" id="newServiceName" placeholder="Service Name (e.g., Haircut)" style="flex: 2;"><input type="number" id="newServicePrice" placeholder="Price (₹)" class="price-input" min="0"><input type="number" id="newServiceDuration" placeholder="Duration (mins)" class="duration-input" min="5"><button type="button" class="btn-primary" onclick="addService()"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Service</button><button type="button" class="btn-primary" onclick="saveBusinessConfig('services')" style="margin-left: 8px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><line x1="12" y1="17" x2="12" y2="12"></line></svg>Save Services</button></div></div><div class="admin-panel" id="admin-staff" role="tabpanel" aria-labelledby="staff-tab"><h3 class="panel-title" style="margin-bottom: 20px;">Staff / Employees</h3><p class="muted" style="margin-bottom: 20px;">Add staff members who can handle bookings.</p><div class="list-container" id="staffList"></div><div class="add-row"><input type="text" id="newStaffName" placeholder="Staff Name" style="flex: 2;"><input type="text" id="newStaffRole" placeholder="Role / Specialty (e.g., Senior Stylist)" style="flex: 2;"><select id="newStaffStatus" style="width: 140px;"><option value="active">Active</option><option value="inactive">Inactive</option></select><button type="button" class="btn-primary" onclick="addStaff()"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Staff</button><button type="button" class="btn-primary" onclick="saveBusinessConfig('staff')" style="margin-left: 8px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><line x1="12" y1="17" x2="12" y2="12"></line></svg>Save Staff</button></div></div><div class="admin-panel" id="admin-hours" role="tabpanel" aria-labelledby="hours-tab"><h3 class="panel-title" style="margin-bottom: 20px;">Working Hours & Time Off</h3><div style="margin-bottom: 32px;"><h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Weekly Working Hours</h4><div class="hours-grid" id="workingHoursGrid"></div></div><div style="padding-top: 20px; border-top: 1px solid var(--border);"><h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Time Off / Blocked Dates</h4><p class="muted" style="margin-bottom: 16px;">Add holidays, staff leave, or maintenance days when no bookings are accepted.</p><div class="add-row" style="flex-wrap: wrap;"><input type="date" id="newTimeOffStart" style="flex: 1; min-width: 160px;"><input type="date" id="newTimeOffEnd" style="flex: 1; min-width: 160px;"><input type="text" id="newTimeOffReason" placeholder="Reason (e.g., Holiday, Staff Leave)" style="flex: 2; min-width: 200px;"><button type="button" class="btn-primary" onclick="addTimeOff()"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Time Off</button><button type="button" class="btn-primary" onclick="saveBusinessConfig('hours')" style="margin-left: 8px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><line x1="12" y1="17" x2="12" y2="12"></line></svg>Save Hours</button></div><div class="list-container" id="timeOffList" style="margin-top: 16px;"></div></div></div><div class="admin-panel" id="admin-upi" role="tabpanel" aria-labelledby="upi-tab"><h3 class="panel-title" style="margin-bottom: 20px;">UPI Payment & Advance Booking Lock</h3><div class="checkbox-field"><input type="checkbox" id="cfgUpiEnabled" onchange="toggleUpiFields()"><label for="cfgUpiEnabled">Require Advance Payment to Lock Booking</label></div><div id="upiFields" class="upi-card" style="display: none;"><div class="form-grid"><div class="form-field"><label for="cfgUpiId">Business UPI ID</label><input type="text" id="cfgUpiId" placeholder="yourbusiness@upi"></div><div class="form-field"><label for="cfgUpiPayee">Payee Name</label><input type="text" id="cfgUpiPayee" placeholder="Business Name"></div><div class="form-field"><label for="cfgUpiAmount">Advance Amount</label><input type="number" id="cfgUpiAmount" placeholder="500" min="0" step="10"></div><div class="form-field"><label for="cfgUpiType">Advance Type</label><select id="cfgUpiType"><option value="fixed">Fixed Amount (₹)</option><option value="percentage">Percentage of Service Price (%)</option></select></div><div class="form-field full"><label for="cfgUpiPayeeName">Payee Name (for UPI)</label><input type="text" id="cfgUpiPayeeName" placeholder="Business Name for UPI"></div></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;"><button class="btn-primary" onclick="saveBusinessConfig('upi')"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>Save UPI Settings</button></div><div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border);"><h4 style="font-size: 14px; font-weight: 600; color: var(--text-secondary); margin-bottom: 16px;">Test UPI Payment Link</h4><div class="form-grid"><div class="form-field"><label for="testUpiAmount">Test Amount (₹)</label><input type="number" id="testUpiAmount" value="500" min="1"></div><div class="form-field"><label for="testUpiNote">Test Note</label><input type="text" id="testUpiNote" placeholder="Advance for booking #123"></div></div><button type="button" class="btn-ghost" onclick="generateTestUpiLink()" style="margin-top: 8px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Generate Test UPI Link</button><div id="testUpiResult" class="upi-card" style="margin-top: 12px; display: none;"><strong style="font-size: 13px; color: var(--text-secondary);">UPI Link:</strong><div class="upi-link-display" id="upiLinkDisplay"></div><button type="button" class="btn-ghost" onclick="copyUpiLink()" style="margin-top: 8px; width: auto;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-right: 6px;"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>Copy Link</button><a id="upiLinkAnchor" class="btn-primary" href="#" target="_blank" style="display: none; width: auto; text-decoration: none;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>Open in UPI App</a></div></div></div></div></div></div></main></div><script>const OWNER_UPI_ID = 'smartbooking@upi';let chatHistory=[];let allBusinesses={};let currentBookingFilter='all';let currentConfigBizId=null;let currentSection='overview';let drawerOpen=false;const appLayout=document.getElementById('appLayout');const menuBtn=document.getElementById('menuBtn');const drawerBackdrop=document.getElementById('drawerBackdrop');const leftDrawer=document.getElementById('leftDrawer');const logoBtn=document.getElementById('logoBtn');const drawerItems=document.querySelectorAll('.drawer-item');const sections=document.querySelectorAll('.section');const userEmailEl=document.getElementById('userEmail');async function init(){try{const res=await fetch('/api/data',{credentials:'include'});const data=await res.json();populateDropdown(data.businesses);renderRecords(data.records);resetChat();loadStats();loadAdminSetup();loadBusinessConfig();updateRevenueStats(data.records);updateKPIs(data.records,data.businesses);try{const authRes=await fetch('/api/auth/me',{credentials:'include'});const authData=await authRes.json();if(authData.authenticated&&authData.user){updatePlanPills(authData.user);loadReferralInfo(authData.user);}else{document.getElementById('overviewPlanText').textContent='Guest / Demo';document.getElementById('planBadgeText').textContent='Guest';}}catch(e){console.error('Failed to load plan info:',e);document.getElementById('overviewPlanText').textContent='Plan unavailable';document.getElementById('planBadgeText').textContent='Error';}}catch(e){console.error('Init failed:',e);}}function toggleDrawer(force){drawerOpen=force!==undefined?force:!drawerOpen;appLayout.classList.toggle('drawer-open',drawerOpen);menuBtn.setAttribute('aria-expanded',String(drawerOpen));drawerBackdrop.setAttribute('aria-hidden',String(!drawerOpen));}function closeDrawer(){toggleDrawer(false);}menuBtn.addEventListener('click',(e)=>{e.stopPropagation();toggleDrawer();});drawerBackdrop.addEventListener('click',closeDrawer);logoBtn.addEventListener('click',(e)=>{e.preventDefault();switchSection('overview');});drawerItems.forEach(item=>{item.addEventListener('click',()=>{const section=item.dataset.section;if(section){drawerItems.forEach(i=>i.classList.remove('active'));item.classList.add('active');switchSection(section);closeDrawer();}});document.addEventListener('keydown',(e)=>{if(e.key==='Escape'&&drawerOpen)closeDrawer();});function switchSection(sectionId){if(sectionId===currentSection)return;drawerItems.forEach(item=>{item.classList.toggle('active',item.dataset.section===sectionId);});const currentEl=document.getElementById('section-'+currentSection);const nextEl=document.getElementById('section-'+sectionId);if(currentEl){currentEl.style.animation='sectionExit 150ms cubic-bezier(0.22,1,0.36,1) forwards';setTimeout(()=>{currentEl.classList.remove('active');currentEl.style.animation='';},150);}if(nextEl){nextEl.classList.add('active');nextEl.style.animation='sectionEnter 200ms cubic-bezier(0.22,1,0.36,1) forwards';}currentSection=sectionId;if(sectionId==='chat')resetChat();if(sectionId==='bookings')renderRecords(window.__lastRecords||[]);if(sectionId==='admin')loadBusinessConfig();if(sectionId==='plans')loadPlansAndReferral();}const style=document.createElement('style');style.textContent='@keyframes sectionExit{from{opacity:1;transform:translateY(0);}to{opacity:0;transform:translateY(-8px);}}';document.head.appendChild(style);function populateDropdown(businesses,selectId){allBusinesses=businesses;const select=document.getElementById(selectId||'bizSelect');const currentVal=select?.value;const options=Object.entries(businesses).map(([id,b])=>'<option value="'+id+'">'+b.name+' ('+b.type+')</option>').join('');if(select){select.innerHTML=options;if(currentVal&&businesses[currentVal])select.value=currentVal;}const configSel=document.getElementById('configBizSelect');if(configSel){configSel.innerHTML=options;if(currentConfigBizId&&businesses[currentConfigBizId])configSel.value=currentConfigBizId;else if(businesses[configSel.value])configSel.value=configSel.value;}}function resetChat(){chatHistory=[];const bizId=document.getElementById('bizSelect')?.value;const bName=bizId&&allBusinesses[bizId]?allBusinesses[bizId].name:'AI Assistant';const chatBox=document.getElementById('chatBox');if(chatBox){chatBox.innerHTML='<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content">Welcome! <strong>'+bName+'</strong> How can I help you today?</div></div>';}}async function sendMsg(){const input=document.getElementById('msgInput');const btn=document.querySelector('.btn-send');const text=input?.value.trim();if(!text)return;const bizId=document.getElementById('bizSelect')?.value;const chatBox=document.getElementById('chatBox');if(!chatBox)return;chatBox.innerHTML+='<div class="message user"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></div><div class="message-content">'+escapeHtml(text)+'</div></div>';input.value='';btn.disabled=true;btn.style.opacity='0.6';chatBox.scrollTop=chatBox.scrollHeight;try{const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({businessId:bizId,message:text,chatHistory})});const data=await res.json();if(data.reply){chatBox.innerHTML+='<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content">'+escapeHtml(data.reply).replace(/\n/g,'<br>')+'</div></div>';chatHistory.push({role:'user',parts:[{text}]});chatHistory.push({role:'model',parts:[{text:data.reply}]});}else if(data.error){chatBox.innerHTML+='<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content" style="background:#FEF2F2;color:#DC2626;">Error: '+escapeHtml(data.error)+'</div></div>';}if(data.booking){renderRecords([data.booking,...(window.__lastRecords||[])]);}else if(data.records){renderRecords(data.records);}}catch(e){chatBox.innerHTML+='<div class="message bot"><div class="message-avatar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9h6v6H9z"/></svg></div><div class="message-content" style="background:#FEF2F2;color:#DC2626;">Error: '+escapeHtml(e.message)+'</div></div>';}btn.disabled=false;btn.style.opacity='';chatBox.scrollTop=chatBox.scrollHeight;}function escapeHtml(text){return text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');}function copyClientLink(){const id=document.getElementById('bizSelect')?.value;if(!id)return;const url=window.location.origin+'/?b='+encodeURIComponent(id);navigator.clipboard?.writeText(url).then(()=>{showToast('Client link copied!');}).catch(()=>prompt('Copy link:',url));}function renderRecords(records){const box=document.getElementById('recordsBox');const recentBox=document.getElementById('recentBookingsList');if(!records||records.length===0){if(box)box.innerHTML='<div class="empty-state" style="padding:32px;"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom:12px;opacity:0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size:14px;font-weight:500;color:var(--text-secondary);">No bookings found</p></div>';if(recentBox)recentBox.innerHTML='<div class="empty-state" id="emptyRecent"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom:12px;opacity:0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size:14px;font-weight:500;color:var(--text-secondary);margin-bottom:4px;">No bookings yet</p><p style="font-size:12px;">New bookings will appear here</p></div>';return;}let html='';for(const r of records){const status=(r.status||'pending').toLowerCase();if(currentBookingFilter!=='all'&&status!==currentBookingFilter)continue;const id=r.id||'—';const biz=r.businessName||r.businessId||'—';const name=r.customerName||'—';const phone=r.phone||'—';const type=r.requestType||'Booking';const details=r.details||'—';const ts=r.timestamp?new Date(r.timestamp).toLocaleString():'';html+='<div class="booking-row" data-id="'+id+'"><div class="booking-info"><span class="booking-name">'+escapeHtml(name)+'</span><span class="booking-detail">'+escapeHtml(biz)+' · '+escapeHtml(details)+'</span></div><span class="booking-time">'+escapeHtml(ts)+'</span><span class="badge '+status+'">'+status+'</span><div class="booking-actions"><button type="button" class="btn-icon" onclick="openWhatsApp(\\'+escapeHtml(phone)+'\\',\\'+escapeHtml(id)+'\\',\\'+escapeHtml(biz)+'\\',\\'+escapeHtml(type)+'\\',\\'+escapeHtml(details)+'\\')" aria-label="WhatsApp" title="WhatsApp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></button><button type="button" class="btn-icon" onclick="openReceipt(\'"+escapeHtml(id)+"\\',\\'"+escapeHtml(biz)+"\\',\\'"+escapeHtml(name)+"\\',\\'"+escapeHtml(phone)+"\\',\\'"+escapeHtml(type)+"\\',\\'"+escapeHtml(details)+"\\')" aria-label="Receipt" title="Receipt"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg></button></div></div>';if(box)box.innerHTML=html||'<div class="empty-state" style="padding:32px;">No bookings match the current filter.</div>';if(recentBox){const recent=records.slice(0,5);let recentHtml='';for(const r of recent){const status=(r.status||'pending').toLowerCase();const id=r.id||'—';const name=r.customerName||'—';const biz=r.businessName||'—';const ts=r.timestamp?new Date(r.timestamp).toLocaleDateString():'';recentHtml+='<div class="booking-row" style="grid-template-columns:1fr auto auto;padding:12px 16px;"><div class="booking-info"><span class="booking-name">'+escapeHtml(name)+'</span><span class="booking-detail">'+escapeHtml(biz)+'</span></div><span class="booking-time">'+escapeHtml(ts)+'</span><span class="badge '+status+'">'+status+'</span></div>';}recentBox.innerHTML=recentHtml||'<div class="empty-state" id="emptyRecent"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom:12px;opacity:0.4;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg><p style="font-size:14px;font-weight:500;color:var(--text-secondary);">No recent bookings</p></div>';}window.__lastRecords=records;}function filterBookings(){const q=document.getElementById('bkSearch')?.value.toLowerCase()||'';const rows=document.querySelectorAll('#recordsBox .booking-row');rows.forEach(row=>{row.style.display=row.innerText.toLowerCase().includes(q)?'':'none';});}function setBookingFilter(status){currentBookingFilter=status;document.querySelectorAll('.filter-btn').forEach(btn=>{btn.classList.toggle('active',btn.dataset.status===status);});renderRecords(window.__lastRecords||[]);}async function updateBookingStatus(id,status){if(status==='cancelled'&&!confirm('Cancel this booking?'))return;try{await fetch('/api/booking/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({status})});const res=await fetch('/api/data',{credentials:'include'});const data=await res.json();renderRecords(data.records);updateRevenueStats(data.records);updateKPIs(data.records,data.businesses);}catch(e){alert('Failed: '+e.message);}}function openWhatsApp(phone,id,biz,type,details){const clean=phone.replace(/\D/g,'');const msg=encodeURIComponent('Booking '+id+' at '+biz+': '+type+' - '+details);window.open('https://wa.me/'+clean+'?text='+msg,'_blank');}function openReceipt(id,biz,name,phone,type,details){const win=window.open('','_blank');win.document.write('<html><head><title>Receipt '+id+'</title><style>body{font-family:system-ui;padding:20px;background:#F3F6FA;color:#1A2A4A}.card{background:#fff;border:1px solid #E0E4EE;border-radius:12px;padding:24px;max-width:400px;margin:0 auto;box-shadow:0 4px 12px rgba(11,30,71,0.08)}</style></head><body><div class="card"><h2 style="margin-bottom:16px;color:#0B1E47;">Booking Receipt</h2><p><strong>ID:</strong>'+id+'</p><p><strong>Business:</strong>'+biz+'</p><p><strong>Customer:</strong>'+name+'('+phone+')</p><p><strong>Type:</strong>'+type+'</p><p><strong>Details:</strong>'+details+'</p><p style="margin-top:24px;color:#94A3B8;font-size:12px;">Smart Booking Desk</p></div></body></html>');}async function updateBookingStatus(id,status){if(status==='cancelled'&&!confirm('Cancel this booking?'))return;try{await fetch('/api/booking/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({status})});const res=await fetch('/api/data',{credentials:'include'});const data=await res.json();renderRecords(data.records);updateRevenueStats(data.records);updateKPIs(data.records,data.businesses);}catch(e){alert('Failed: '+e.message);}}function openWhatsApp(phone,id,biz,type,details){const clean=phone.replace(/\D/g,'');const msg=encodeURIComponent('Booking '+id+' at '+biz+': '+type+' - '+details);window.open('https://wa.me/'+clean+'?text='+msg,'_blank');}function openReceipt(id,biz,name,phone,type,details){const win=window.open('','_blank');win.document.write('<html><head><title>Receipt '+id+'</title><style>body{font-family:system-ui;padding:20px;background:#F3F6FA;color:#1A2A4A}.card{background:#fff;border:1px solid #E0E4EE;border-radius:12px;padding:24px;max-width:400px;margin:0 auto;box-shadow:0 4px 12px rgba(11,30,71,0.08)}</style></head><body><div class="card"><h2 style="margin-bottom:16px;color:#0B1E47;">Booking Receipt</h2><p><strong>ID:</strong> '+id+'</p><p><strong>Business:</strong> '+biz+'</p><p><strong>Customer:</strong> '+name+' ('+phone+')</p><p><strong>Type:</strong> '+type+'</p><p><strong>Details:</strong> '+details+'</p><p style="margin-top:24px;color:#94A3B8;font-size:12px;">Smart Booking Desk</p></div></body></html>');}async function loadStats(){try{const res=await fetch('/api/data',{credentials:'include'});const data=await res.json();updateRevenueStats(data.records);updateKPIs(data.records,data.businesses);}catch(e){console.error('stats load failed',e);}}function updateRevenueStats(records){let confirmed=0,pending=0,revenue=0;for(const r of records){const status=(r.status||'pending').toLowerCase();if(status==='confirmed')confirmed++;else if(status==='pending'||status==='pending_advance')pending++;const match=r.details?.match(/₹([\d,]+)/);if(match)revenue+=parseInt(match[1].replace(/,/g,''),10);}document.getElementById('statConfirmed').textContent=confirmed;document.getElementById('statPending').textContent=pending;document.getElementById('revenueTotal').textContent='₹'+revenue.toLocaleString();document.getElementById('revenueChange').textContent=revenue>0?'+'+revenue.toLocaleString():'—';document.getElementById('statBusinesses').textContent=Object.keys(allBusinesses).length;}function updateKPIs(records,businesses){let bookings=records.length;let customers=new Set(records.map(r=>r.phone).filter(Boolean)).size;let whatsapp=0;document.getElementById('kpiBookings').textContent=bookings;document.getElementById('kpiCustomers').textContent=customers;document.getElementById('kpiWhatsApp').textContent=whatsapp;document.getElementById('kpiAI').textContent='Active';}async function loadStats(){try{const res=await fetch('/api/data',{credentials:'include'});const data=await res.json();updateRevenueStats(data.records);updateKPIs(data.records,data.businesses);}catch(e){console.error('stats load failed',e);}}const SETUP_KEY='sb_admin_setup_v1';function loadAdminSetup(){try{const s=JSON.parse(localStorage.getItem(SETUP_KEY)||'{}');document.getElementById('cfgAdminName').value=s.name||'';document.getElementById('cfgBusinessName').value=s.businessName||'';document.getElementById('cfgContactPhone').value=s.contactPhone||'';document.getElementById('cfgContactEmail').value=s.contactEmail||'';document.getElementById('cfgAddress').value=s.address||'';document.getElementById('cfgBio').value=s.bio||'';}catch(e){}}function saveAdminSetup(){const data={name:document.getElementById('cfgAdminName').value.trim(),businessName:document.getElementById('cfgBusinessName').value.trim(),contactPhone:document.getElementById('cfgContactPhone').value.trim(),contactEmail:document.getElementById('cfgContactEmail').value.trim(),address:document.getElementById('cfgAddress').value.trim(),bio:document.getElementById('cfgBio').value.trim()};localStorage.setItem(SETUP_KEY,JSON.stringify(data));showToast('Admin setup saved!');}document.addEventListener('click',function(e){const tabBtn=e.target.closest('.admin-tab');if(tabBtn){document.querySelectorAll('.admin-tab').forEach(b=>{b.classList.remove('active');b.setAttribute('aria-selected','false');});document.querySelectorAll('.admin-panel').forEach(p=>p.classList.remove('active'));tabBtn.classList.add('active');tabBtn.setAttribute('aria-selected','true');const panel=document.getElementById('admin-'+tabBtn.dataset.tab);if(panel)panel.classList.add('active');}});async function loadBusinessConfig(){const select=document.getElementById('configBizSelect');const bizId=select?.value;if(!bizId)return;try{const res=await fetch('/api/business/'+bizId+'/config',{credentials:'include'});const biz=await res.json();document.getElementById('cfgAdminName').value=biz.adminProfile?.adminName||'';document.getElementById('cfgBusinessName').value=biz.adminProfile?.businessName||biz.name||'';document.getElementById('cfgContactPhone').value=biz.adminProfile?.contactPhone||'';document.getElementById('cfgContactEmail').value=biz.adminProfile?.contactEmail||'';document.getElementById('cfgAddress').value=biz.adminProfile?.address||'';document.getElementById('cfgBio').value=biz.adminProfile?.bio||'';document.getElementById('cfgWaNumber').value=biz.whatsapp?.businessNumber||'';document.getElementById('cfgWaAutoConfirm').checked=biz.whatsapp?.sendConfirmationLink!==false;document.getElementById('cfgWaTemplate').value=biz.whatsapp?.autoConfirmTemplate||'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!';renderServices(biz.services||[]);renderStaff(biz.staff||[]);renderWorkingHours(biz.workingHours||{});renderTimeOff(biz.timeOff||[]);document.getElementById('cfgUpiEnabled').checked=biz.upi?.enabled||false;toggleUpiFields();document.getElementById('cfgUpiId').value=biz.upi?.upiId||'';document.getElementById('cfgUpiPayee').value=biz.upi?.payeeName||'';document.getElementById('cfgUpiAmount').value=biz.upi?.advanceAmount||0;document.getElementById('cfgUpiType').value=biz.upi?.advanceType||'fixed';document.getElementById('cfgUpiPayeeName').value=biz.upi?.payeeName||'';currentConfigBizId=bizId;const codeEl=document.getElementById('adminBookingCodeDisplay');if(codeEl){codeEl.textContent=biz.bookingCode||'-';}const linkEl=document.getElementById('adminBookingLinkDisplay');if(linkEl){linkEl.value=window.location.origin+'/book/'+(biz.bookingCode||'');}const waBtn=document.getElementById('adminWhatsappShareBtn');if(waBtn&&biz.bookingCode){waBtn.href='https://wa.me/?text='+encodeURIComponent('Book an appointment at '+(biz.adminProfile?.businessName||biz.name)+': '+window.location.origin+'/book/'+biz.bookingCode);}}catch(e){console.error('Failed to load business config:',e);}}function saveBusinessConfig(section){if(!currentConfigBizId)return alert('Select a business first');const updates={};if(section==='profile'||section==='all'){updates.adminProfile={adminName:document.getElementById('cfgAdminName').value.trim(),businessName:document.getElementById('cfgBusinessName').value.trim(),contactPhone:document.getElementById('cfgContactPhone').value.trim(),contactEmail:document.getElementById('cfgContactEmail').value.trim(),address:document.getElementById('cfgAddress').value.trim(),bio:document.getElementById('cfgBio').value.trim()};}if(section==='whatsapp'||section==='all'){updates.whatsapp={businessNumber:document.getElementById('cfgWaNumber').value.trim(),sendConfirmationLink:document.getElementById('cfgWaAutoConfirm').checked,autoConfirmTemplate:document.getElementById('cfgWaTemplate').value.trim()};}if(section==='services'||section==='all'){const services=[];document.querySelectorAll('#servicesList .list-item').forEach(item=>{const name=item.querySelector('input[type="text"]').value;const price=parseFloat(item.querySelector('.price-input').value)||0;const duration=parseInt(item.querySelector('.duration-input').value)||30;services.push({name,price,duration});});updates.services=services;}if(section==='staff'||section==='all'){const staff=[];document.querySelectorAll('#staffList .list-item').forEach(item=>{const name=item.querySelector('input[type="text"]').value;const role=item.querySelector('input[type="text"]:nth-of-type(2)').value;const status=item.querySelector('select').value;staff.push({name,role,status});});updates.staff=staff;}if(section==='hours'||section==='all'){const hours={};document.querySelectorAll('#workingHoursGrid .hour-card').forEach(card=>{const dayName=card.querySelector('.hour-day').textContent.toLowerCase();const closed=card.querySelector('input[type="checkbox"]').checked;const open=card.querySelector('input[type="time"]:first-of-type').value;const close=card.querySelector('input[type="time"]:last-of-type').value;hours[dayName]={open,close,closed};});updates.workingHours=hours;const timeOff=[];document.querySelectorAll('#timeOffList .list-item').forEach(item=>{const reasonText=item.querySelector('strong').textContent;const dates=item.querySelector('span').textContent.split(' to ');timeOff.push({start:dates[0],end:dates[1],reason:reasonText});});updates.timeOff=timeOff;}if(section==='upi'||section==='all'){updates.upi={enabled:document.getElementById('cfgUpiEnabled').checked,upiId:document.getElementById('cfgUpiId').value.trim(),payeeName:document.getElementById('cfgUpiPayee').value.trim(),advanceAmount:parseFloat(document.getElementById('cfgUpiAmount').value)||0,advanceType:document.getElementById('cfgUpiType').value,payeeName:document.getElementById('cfgUpiPayeeName').value.trim()};}const toastMsg=section==='profile'?'Profile Saved!':section==='whatsapp'?'WhatsApp Settings Saved!':section==='services'?'Services Saved!':section==='staff'?'Staff Saved!':section==='hours'?'Hours & Time Off Saved!':section==='upi'?'UPI Settings Saved!':'All Settings Saved!';fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify(updates)}).then(r=>r.json()).then(d=>{if(d.success){showToast(toastMsg);loadBusinessConfig();}else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function saveAllBusinessConfig(){saveBusinessConfig('all');}function toggleUpiFields(){const enabled=document.getElementById('cfgUpiEnabled').checked;document.getElementById('upiFields').style.display=enabled?'block':'none';}function generateTestUpiLink(){const upiId=document.getElementById('cfgUpiId').value;const payee=document.getElementById('cfgUpiPayeeName').value||document.getElementById('cfgUpiPayee').value;const amount=document.getElementById('testUpiAmount').value;const note=document.getElementById('testUpiNote').value;if(!upiId)return alert('Enter UPI ID first');const link='upi://pay?pa='+encodeURIComponent(upiId)+'&pn='+encodeURIComponent(payee)+'&am='+amount+'&cu=INR&tn='+encodeURIComponent(note);document.getElementById('upiLinkDisplay').textContent=link;document.getElementById('testUpiResult').style.display='block';document.getElementById('upiLinkAnchor').href=link;document.getElementById('upiLinkAnchor').style.display='inline-flex';}function copyUpiLink(){const link=document.getElementById('upiLinkDisplay').textContent;navigator.clipboard.writeText(link).then(()=>showToast('UPI Link copied!'));}function renderServices(services){const list=document.getElementById('servicesList');if(!list)return;list.innerHTML=(services||[]).map((s,i)=>'<div class="list-item">'+'<input type="text" value="'+escapeHtml(s.name||'')+'" placeholder="Service Name" data-idx="'+i+'" onchange="updateService('+i+',this)">'+'<input type="number" value="'+(s.price||0)+'" placeholder="Price (₹)" min="0" class="price-input" data-idx="'+i+'" onchange="updateService('+i+',this)">'+'<input type="number" value="'+(s.duration||30)+'" placeholder="Duration (mins)" min="5" class="duration-input" data-idx="'+i+'" onchange="updateService('+i+',this)">'+'<button type="button" class="btn-remove" onclick="removeService('+i+')" aria-label="Remove service"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>').join('');}function addService(){const name=document.getElementById('newServiceName').value.trim();const price=parseFloat(document.getElementById('newServicePrice').value)||0;const duration=parseInt(document.getElementById('newServiceDuration').value)||30;if(!name)return alert('Enter service name');if(!currentConfigBizId)return alert('Select a business first');fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({services:[{name,price,duration}]})).then(r=>r.json()).then(d=>{if(d.success){document.getElementById('newServiceName').value='';document.getElementById('newServicePrice').value='';document.getElementById('newServiceDuration').value='';loadBusinessConfig();}else alert('Error: '+d.error);});}function updateService(idx,el){if(!currentConfigBizId)return;const services=[];document.querySelectorAll('#servicesList .list-item').forEach((item,i)=>{const name=item.querySelector('input[type="text"]').value;const price=parseFloat(item.querySelector('.price-input').value)||0;const duration=parseInt(item.querySelector('.duration-input').value)||30;services.push({name,price,duration});});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({services})}).then(r=>r.json()).then(d=>{if(d.success)showToast('Service updated!');else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function removeService(idx){if(!confirm('Remove this service?'))return;if(!currentConfigBizId)return;const services=[];document.querySelectorAll('#servicesList .list-item').forEach((item,i)=>{if(i!==idx){const name=item.querySelector('input[type="text"]').value;const price=parseFloat(item.querySelector('.price-input').value)||0;const duration=parseInt(item.querySelector('.duration-input').value)||30;services.push({name,price,duration});}});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({services})}).then(r=>r.json()).then(d=>{if(d.success){showToast('Service removed!');loadBusinessConfig();}else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function renderStaff(staff){const list=document.getElementById('staffList');if(!list)return;list.innerHTML=(staff||[]).map((s,i)=>'<div class="list-item">'+'<input type="text" value="'+escapeHtml(s.name||'')+'" placeholder="Staff Name" data-idx="'+i+'" onchange="updateStaff('+i+',this)">'+'<input type="text" value="'+escapeHtml(s.role||'')+'" placeholder="Role / Specialty" data-idx="'+i+'" onchange="updateStaff('+i+',this)" style="flex:2;">'+'<select data-idx="'+i+'" onchange="updateStaff('+i+',this)" style="width:130px;">'+'<option value="active" '+(s.status==='active'?'selected':'')+'>Active</option>'+'<option value="inactive" '+(s.status==='inactive'?'selected':'')+'>Inactive</option>'+'</select>'+'<button type="button" class="btn-remove" onclick="removeStaff('+i+')" aria-label="Remove staff"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>').join('');}function addStaff(){const name=document.getElementById('newStaffName').value.trim();const role=document.getElementById('newStaffRole').value.trim();const status=document.getElementById('newStaffStatus').value;if(!name)return alert('Enter staff name');if(!currentConfigBizId)return alert('Select a business first');loadBusinessConfig();}function updateStaff(idx,el){if(!currentConfigBizId)return;const staff=[];document.querySelectorAll('#staffList .list-item').forEach((item,i)=>{const name=item.querySelector('input[type="text"]').value;const role=item.querySelector('input[type="text"]:nth-of-type(2)').value;const status=item.querySelector('select').value;staff.push({name,role,status});});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({staff})}).then(r=>r.json()).then(d=>{if(d.success)showToast('Staff updated!');else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function removeStaff(idx){if(!confirm('Remove this staff member?'))return;if(!currentConfigBizId)return;const staff=[];document.querySelectorAll('#staffList .list-item').forEach((item,i)=>{if(i!==idx){const name=item.querySelector('input[type="text"]').value;const role=item.querySelector('input[type="text"]:nth-of-type(2)').value;const status=item.querySelector('select').value;staff.push({name,role,status});}});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({staff})}).then(r=>r.json()).then(d=>{if(d.success){showToast('Staff removed!');loadBusinessConfig();}else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function renderWorkingHours(hours){const grid=document.getElementById('workingHoursGrid');if(!grid)return;const days=['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];grid.innerHTML=days.map(day=>{const h=hours[day]||{open:'10:00',close:'20:00',closed:day==='sunday'};return'<div class="hour-card">'+'<div class="hour-day">'+day.charAt(0).toUpperCase()+day.slice(1)+'</div>'+'<div class="hour-row">'+'<label><input type="checkbox" '+(h.closed?'checked':'')+' onchange="updateHours(\''+day+'\',this)"> Closed</label>'+'</div>'+'<div class="hour-row" style="margin-top:8px;">'+'<label>Open <input type="time" value="'+h.open+'" onchange="updateHoursTime(\''+day+'\',\'open\',this)"></label>'+'<label>Close <input type="time" value="'+h.close+'" onchange="updateHoursTime(\''+day+'\',\'close\',this)"></label>'+'</div>'+'</div>';}).join('');}function updateHours(day,checkbox){if(!currentConfigBizId)return;const hours={};document.querySelectorAll('#workingHoursGrid .hour-card').forEach(card=>{const dayName=card.querySelector('.hour-day').textContent.toLowerCase();const closed=card.querySelector('input[type="checkbox"]').checked;const open=card.querySelector('input[type="time"]:first-of-type').value;const close=card.querySelector('input[type="time"]:last-of-type').value;hours[dayName]={open,close,closed};});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({workingHours:hours})}).then(r=>r.json()).then(d=>{if(d.success)showToast('Hours updated!');else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function updateHoursTime(day,field,input){updateHours(day,input);}function renderTimeOff(timeOff){const list=document.getElementById('timeOffList');if(!list)return;list.innerHTML=(timeOff||[]).map((t,i)=>'<div class="list-item">'+'<strong style="flex:1;">'+escapeHtml(t.reason||'Time Off')+'</strong>'+'<span style="color:var(--text-secondary);font-size:13px;">'+escapeHtml(t.start||'')+' to '+escapeHtml(t.end||'')+'</span>'+'<button type="button" class="btn-remove" onclick="removeTimeOff('+i+')" aria-label="Remove time off"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>').join('');}function addTimeOff(){const start=document.getElementById('newTimeOffStart').value;const end=document.getElementById('newTimeOffEnd').value;const reason=document.getElementById('newTimeOffReason').value.trim();if(!start||!reason)return alert('Enter start date and reason');if(!currentConfigBizId)return alert('Select a business first');const timeOff=[];document.querySelectorAll('#timeOffList .list-item').forEach(item=>{const reasonText=item.querySelector('strong').textContent;const dates=item.querySelector('span').textContent.split(' to ');timeOff.push({start:dates[0],end:dates[1],reason:reasonText});});timeOff.push({start,end:start,reason});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({timeOff})}).then(r=>r.json()).then(d=>{if(d.success){showToast('Time off added!');document.getElementById('newTimeOffStart').value='';document.getElementById('newTimeOffEnd').value='';document.getElementById('newTimeOffReason').value='';loadBusinessConfig();}else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function removeTimeOff(idx){if(!confirm('Remove this time off?'))return;if(!currentConfigBizId)return;const timeOff=[];document.querySelectorAll('#timeOffList .list-item').forEach((item,i)=>{if(i!==idx){const reasonText=item.querySelector('strong').textContent;const dates=item.querySelector('span').textContent.split(' to ');timeOff.push({start:dates[0],end:dates[1],reason:reasonText});}});fetch('/api/business/'+currentConfigBizId+'/config',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({timeOff})}).then(r=>r.json()).then(d=>{if(d.success){showToast('Time off removed!');loadBusinessConfig();}else alert('Error: '+d.error);}).catch(e=>alert('Error: '+e.message));}function showUpiPayment(bookingId){const record=window.__lastRecords?.find(r=>r.id===bookingId);if(!record)return alert('Booking not found');const db=JSON.parse(localStorage.getItem('database')||'{}');const biz=db.businesses?.[record.businessId];if(!biz?.upi?.enabled)return alert('UPI not configured for this business');const upiId=biz.upi.upiId;const payee=biz.upi.payeeName;const amount=biz.upi.advanceType==='percentage'?(biz.upi.advanceAmount/100)*(record.price||0):biz.upi.advanceAmount;const link='upi://pay?pa='+encodeURIComponent(upiId)+'&pn='+encodeURIComponent(payee)+'&am='+amount+'&cu=INR&tn='+encodeURIComponent('Advance for booking '+bookingId);window.open(link,'_blank');}async function verifyAdvancePayment(id){const utr=prompt('Enter UTR Reference Number:');if(!utr)return;try{const res=await fetch('/api/booking/'+id+'/upi/verify',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({utrReference:utr})});const data=await res.json();if(data.success){showToast('Payment verified! Booking confirmed.');loadBusinessConfig();}else alert('Error: '+data.error);}catch(e){alert('Error: '+e.message);}}async function addBusiness(){const name=document.getElementById('bName').value.trim();const type=document.getElementById('bType').value.trim();const details=document.getElementById('bDetails').value.trim();const instructions=document.getElementById('bInst').value.trim();if(!name||!type||!details)return alert('Please fill Name, Type and Details!');const res=await fetch('/api/businesses',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({name,type,details,instructions})});const data=await res.json();if(data.success){populateDropdown(data.businesses);document.getElementById('bizSelect').value=data.id;document.getElementById('bName').value='';document.getElementById('bType').value='';document.getElementById('bDetails').value='';document.getElementById('bInst').value='';resetChat();document.getElementById('adminMsg').textContent='✅ Business created and selected!';}}async function logout(){try{await fetch('/api/auth/logout',{method:'POST',credentials:'include'});}catch(e){}window.location.reload();}function showToast(message){const toast=document.createElement('div');toast.textContent=message;toast.style.cssText='position:fixed;bottom:24px;right:24px;background:var(--dark-blue);color:#fff;padding:12px 20px;border-radius:var(--radius-md);box-shadow:var(--shadow-lg);z-index:1000;font-size:13px;font-weight:500;animation:toastIn 0.3s cubic-bezier(0.22,1,0.36,1)';document.body.appendChild(toast);setTimeout(()=>{toast.style.animation='toastOut 0.2s ease-in forwards';setTimeout(()=>toast.remove(),200);},2500);if(!document.getElementById('toastStyles')){const s=document.createElement('style');s.id='toastStyles';s.textContent='@keyframes toastIn{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}@keyframes toastOut{from{opacity:1;transform:translateY(0)}to{opacity:0;transform:translateY(20px)}}@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}';document.head.appendChild(s);}}init();</script></body></html>`;}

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
    @media (max-width: 480px) { body { padding: 12px; } .login-container { padding: 24px; border-radius: 12px; } }
  </style>
</head>
<body>
  <div class="login-container">
    <div class="login-header">
      <div class="logo"><svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0B1E47"/><path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>Smart Booking Desk</div>
      <div class="subtitle">Enterprise Booking & Support SaaS</div>
    </div>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" class="tab-btn ${!isSignup ? 'active' : ''}" id="tabLogin" aria-selected="${!isSignup}" onclick="switchTab('login')">Sign In</button>
      <button type="button" role="tab" class="tab-btn ${isSignup ? 'active' : ''}" id="tabSignup" aria-selected="${isSignup}" onclick="switchTab('signup')">Sign Up</button>
    </div>
    <div id="errorMsg" class="error"></div>
    <form id="formLogin" ${isSignup ? 'class="hidden"' : ''} novalidate>
      <div class="form-group"><label for="loginEmail">Email</label><input type="email" id="loginEmail" autocomplete="email" required placeholder="you@domain.com"></div>
      <div class="form-group"><label for="loginPassword">Password</label><input type="password" id="loginPassword" autocomplete="current-password" required placeholder="••••••••"></div>
      <button type="submit" class="btn btn-primary">Sign In</button>
    </form>
    <form id="formSignup" ${isSignup ? '' : 'class="hidden"'} novalidate>
      <div class="form-group"><label for="signupBusinessName">Business Name (optional)</label><input type="text" id="signupBusinessName" autocomplete="organization" placeholder="e.g., Royal Salon"></div>
      <div class="form-group"><label for="signupEmail">Email</label><input type="email" id="signupEmail" autocomplete="email" required placeholder="you@domain.com"></div>
      <div class="form-group"><label for="signupPassword">Password</label><input type="password" id="signupPassword" autocomplete="new-password" required minlength="6" placeholder="Min. 6 characters"></div>
      <div class="form-group"><label for="signupReferralCode">Referral Code (Optional)</label><input type="text" id="signupReferralCode" autocomplete="off" placeholder="Enter referral code (e.g., SMARTX7K2)" style="text-transform: uppercase;" maxlength="9" value="${refCode}"><p class="muted" style="font-size: 11px; margin-top: 4px;">Enter a referral code to get 1 month free for both you and the referrer!</p></div>
      <button type="submit" class="btn btn-primary">Create Account</button>
    </form>
    <div class="divider">or</div>
    <button type="button" class="btn btn-ghost" onclick="location.href='/'">Continue as Guest (View Demo)</button>
    <div class="footer-text">Smart Booking Desk — AI Appointment & Business SaaS</div>
  </div>
  <script>
    let isSignup = ${isSignup};
    function switchTab(tab){const isLogin=tab==='login';isSignup=!isLogin;document.getElementById('formLogin').classList.toggle('hidden',!isLogin);document.getElementById('formSignup').classList.toggle('hidden',isLogin);document.getElementById('tabLogin').classList.toggle('active',isLogin);document.getElementById('tabSignup').classList.toggle('active',!isLogin);document.getElementById('tabLogin').setAttribute('aria-selected',String(isLogin));document.getElementById('tabSignup').setAttribute('aria-selected',String(!isLogin));document.getElementById('errorMsg').textContent='';}
    function showError(msg){document.getElementById('errorMsg').textContent=msg;}
    (function(){const params=new URLSearchParams(window.location.search);const ref=params.get('ref');if(ref){const input=document.getElementById('signupReferralCode');if(input)input.value=ref.toUpperCase();}})();
    async function handleLogin(e){e.preventDefault();showError('');const btn=e.target.querySelector('button[type="submit"]');const originalText=btn.textContent;btn.disabled=true;btn.textContent='Signing in...';try{const res=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({email:document.getElementById('loginEmail').value.trim().toLowerCase(),password:document.getElementById('loginPassword').value}));const data=await res.json();if(data.success){window.location.reload();}else{showError(data.error||'Sign in failed');}}catch(err){showError('Network error. Please try again.');}finally{btn.disabled=false;btn.textContent=originalText;}}async function handleSignup(e){e.preventDefault();showError('');const btn=e.target.querySelector('button[type="submit"]');const originalText=btn.textContent;btn.disabled=true;btn.textContent='Creating account...';try{const res=await fetch('/api/auth/signup',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({businessName:document.getElementById('signupBusinessName').value,email:document.getElementById('signupEmail').value.trim().toLowerCase(),password:document.getElementById('signupPassword').value,referralCode:document.getElementById('signupReferralCode').value.trim().toUpperCase()})});const data=await res.json();if(data.success){window.location.reload();}else{showError(data.error||'Sign up failed');}}catch(err){showError('Network error. Please try again.');}finally{btn.disabled=false;btn.textContent=originalText;}}document.getElementById('formLogin').addEventListener('submit',handleLogin);document.getElementById('formSignup').addEventListener('submit',handleSignup);
  (function(){const params=new URLSearchParams(window.location.search);const ref=params.get('ref');if(ref){const input=document.getElementById('signupReferralCode');if(input)input.value=ref.toUpperCase();}})();
  </script>
</body>
</html>`;}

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
    return res.redirect('/login?mode=signup&ref=' + encodeURIComponent(req.query.ref));
  } else {
    return res.redirect('/login');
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

// ============================================
// API ROUTES - Auth
// ============================================

// Health check
app.get('/api/health', (req, res) => res.json({ status: 'ok', timestamp: Date.now() }));

// Auth routes
app.post('/api/auth/signup', rateLimiter(30, 15 * 60 * 1000), async (req, res) => {
  try {
    const { businessName, email, password, referralCode } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) return res.status(400).json({ error: 'Email already registered. Please log in.' });

    const hashed = await bcrypt.hash(password, 10);
    const userReferralCode = generateReferralCode();
    const user = new User({ businessName: businessName || '', email: normalizedEmail, password: hashed, referredBy: referralCode || null, role: 'user', referralCode: userReferralCode });
    await user.save();

    if (referralCode) {
      const referrer = await User.findOne({ referralCode: referralCode.toUpperCase() });
      if (referrer) {
        const referrerExpires = new Date(referrer.planExpiresAt || Date.now());
        referrerExpires.setDate(referrerExpires.getDate() + 30);
        referrer.planExpiresAt = referrerExpires.toISOString();
        referrer.referralCount = (referrer.referralCount || 0) + 1;
        referrer.freeMonthsEarned = (referrer.freeMonthsEarned || 0) + 1;

        const userExpires = new Date(user.planExpiresAt);
        userExpires.setDate(userExpires.getDate() + 30);
        user.planExpiresAt = userExpires.toISOString();

        await referrer.save();
        await user.save();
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

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });
    if (!user) return res.status(401).json({ error: 'User not found' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: 'Invalid password' });

    if (!user.plan) { user.plan = 'trial'; }
    if (!user.planStatus) { user.planStatus = 'active'; }
    if (!user.planExpiresAt) { user.planExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(); }
    if (!user.referralCode) { user.referralCode = generateReferralCode(); }
    if (user.referralCount === undefined) { user.referralCount = 0; }
    if (user.freeMonthsEarned === undefined) { user.freeMonthsEarned = 0; }
    if (!user.paymentRequests) { user.paymentRequests = []; }
    await user.save();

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

app.get('/api/auth/me', optionalAuth, async (req, res) => {
  if (!req.user) return res.json({ authenticated: false });
  const user = await User.findOne({ id: req.user.userId });
  if (!user) return res.json({ authenticated: false });
  let updated = false;
  if (!user.plan) { user.plan = 'trial'; }
  if (!user.planStatus) { user.planStatus = 'active'; }
  if (!user.planExpiresAt) { user.planExpiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(); }
  if (!user.referralCode) { user.referralCode = generateReferralCode(); }
  if (user.referralCount === undefined) { user.referralCount = 0; }
  if (user.freeMonthsEarned === undefined) { user.freeMonthsEarned = 0; }
  if (!user.paymentRequests) { user.paymentRequests = []; }
  await user.save();
  return res.json({ authenticated: true, user: { id: user.id, email: user.email, businessName: user.businessName, plan: user.plan, planStatus: user.planStatus, planExpiresAt: user.planExpiresAt, referralCode: user.referralCode, referralCount: user.referralCount, freeMonthsEarned: user.freeMonthsEarned } });
});

// Referral validation (public)
app.get('/api/referral/validate/:code', async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();
    const referrer = await User.findOne({ referralCode: code });
    if (!referrer) return res.status(404).json({ valid: false, error: 'Invalid referral code' });
    res.json({ valid: true, referrerName: referrer.businessName || 'a business' });
  } catch (e) {
    res.status(500).json({ valid: false, error: 'Validation failed' });
  }
});

// Subscription upgrade
app.post('/api/subscription/upgrade', authRequired, async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    const { plan, utr } = req.body;
    if (!plan || !['starter', 'pro'].includes(plan)) return res.status(400).json({ error: 'Invalid plan' });
    if (!utr) return res.status(400).json({ error: 'UTR is required' });

    const user = await User.findOne({ id: req.user.userId });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const amount = plan === 'pro' ? 799 : 499;
    const paymentRequest = { plan, amount, utr, status: 'pending', createdAt: new Date().toISOString() };
    user.paymentRequests = user.paymentRequests || [];
    user.paymentRequests.push(paymentRequest);
    await user.save();

    logAdminAction('system', 'subscription_upgrade_request', req.user.userId, { plan, amount });

    res.json({ success: true, message: 'Payment request submitted for verification. Your plan will be activated once verified.', paymentRequest });
  } catch (e) {
    res.status(500).json({ error: 'Upgrade failed' });
  }
});

// Business routes - require authentication and ownership
app.get('/api/businesses', authRequired, async (req, res) => {
  const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  const businesses = await Business.find({ id: { $in: userBusinessIds } });
  res.json({ businesses });
});

app.post('/api/businesses', authRequired, async (req, res) => {
  try {
    const { name, type, details, instructions } = req.body;
    if (!name || !type || !details) return res.status(400).json({ error: 'Name, type, and details required' });

    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '_' + Date.now();
    const newBusiness = new Business({
      id, name, type, details, instructions: instructions || '',
      adminProfile: { adminName: '', businessName: name, contactPhone: '', contactEmail: '', address: '', bio: '' },
      whatsapp: { businessNumber: '', autoConfirmTemplate: 'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!', sendConfirmationLink: true },
      services: [], staff: [],
      workingHours: { monday: { open: "10:00", close: "20:00", closed: false }, tuesday: { open: "10:00", close: "20:00", closed: false }, wednesday: { open: "10:00", close: "20:00", closed: false }, thursday: { open: "10:00", close: "20:00", closed: false }, friday: { open: "10:00", close: "20:00", closed: false }, saturday: { open: "10:00", close: "20:00", closed: false }, sunday: { open: "10:00", close: "20:00", closed: true } },
      timeOff: [],
      staff: [],
      upi: { enabled: false, upiId: '', payeeName: '', advanceAmount: 0, advanceType: 'fixed', payeeName: '' },
      bookingCode: generateBookingCode(),
      userId: req.user.userId
    });

    await newBusiness.save();
    res.json({ success: true, id: newBusiness.id, businesses: await Business.find({ userId: req.user.userId }) });
  } catch (e) {
    res.status(500).json({ error: 'Failed to create business' });
  }
});

// Chat API - validate business ownership
app.post('/api/chat', authRequired, async (req, res) => {
  try {
    const { businessId, message, history = [] } = req.body;
    if (!businessId || !message) return res.status(400).json({ error: 'businessId and message required' });

    const business = await Business.findOne({ id: businessId });
    if (!business) return res.status(404).json({ error: 'Business not found' });

    const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(businessId)) {
      return res.status(403).json({ error: 'Access denied to this business' });
    }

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

    let booking = null;
    try {
      const jsonMatch = response.match(/\{[\s\S]*"booking"[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.booking) booking = parsed.booking;
      }
    } catch (e) {}

    if (booking) {
      const newBooking = new Booking({
        id: 'bk_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
        businessId,
        businessName: business.name,
        customerName: booking.customerName,
        phone: booking.phone,
        requestType: 'Booking',
        details: `${booking.service} on ${booking.date} at ${booking.time}`,
        status: 'pending',
        timestamp: new Date().toISOString()
      });
      await newBooking.save();
      const replyText = `Booking confirmed for ${booking.customerName}! ${booking.service} on ${booking.date} at ${booking.time}. Booking ID: ${newBooking.id}`;
      const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
      const records = await Booking.find({ businessId: { $in: userBusinessIds } });
      return res.json({ reply: replyText, booking: newBooking.toObject(), records });
    }

    res.json({ reply: response });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Chat failed' });
  }
});

// Data API
app.get('/api/data', authRequired, async (req, res) => {
  const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  const businesses = await Business.find({ 'id': { $in: userBusinessIds } });
  const records = await Booking.find({ businessId: { $in: userBusinessIds } });
  res.json({ businesses, records, users: [await User.findOne({ id: req.user.userId })].filter(Boolean) });
});

// Booking routes
app.patch('/api/booking/:id', authRequired, async (req, res) => {
  try {
    const { status } = req.body;
    const booking = await Booking.findById(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    
    const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = status;
    await booking.save();
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to update booking' });
  }
});

app.post('/api/booking/:id/upi/verify', authRequired, async (req, res) => {
  try {
    const { utrReference } = req.body;
    const booking = await Booking.findById(req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.status !== 'pending_advance') return res.status(400).json({ error: 'Booking not in pending advance state' });
    
    const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
    if (!userBusinessIds.includes(booking.businessId)) {
      return res.status(403).json({ error: 'Access denied to this booking' });
    }
    
    booking.status = 'confirmed';
    booking.utrReference = utrReference;
    booking.verifiedAt = new Date().toISOString();
    await booking.save();
    res.json({ success: true, booking });
  } catch (e) {
    res.status(500).json({ error: 'Failed to verify payment' });
  }
});

// Business config routes
app.get('/api/business/:id/config', authRequired, async (req, res) => {
  const business = await Business.findOne({ id: req.params.id });
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
  if (!userBusinessIds.includes(req.params.id)) {
    return res.status(403).json({ error: 'Access denied to this business' });
  }
  
  res.json(business);
});

app.post('/api/business/:id/config', authRequired, async (req, res) => {
  const business = await Business.findOne({ id: req.params.id });
  if (!business) return res.status(404).json({ error: 'Business not found' });
  
  const userBusinessIds = await getUserBusinessIds({ id: req.user.userId, email: req.user.email });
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

  await business.save();
  logAdminAction(req.user.email, 'business_config_update', req.params.id, updates);
  res.json({ success: true, business });
});

// ==================== ADMIN ROUTES ====================
app.get('/api/admin/users', requireAdmin, async (req, res) => {
  const users = await User.find().select('-password');
  res.json({ users });
});

app.post('/api/admin/user/:id/plan', requireAdmin, async (req, res) => {
  const user = await User.findOne({ id: req.params.id });
  if (!user) return res.status(404).json({ error: 'User not found' });
  
  const { plan } = req.body;
  if (!['trial', 'starter', 'pro'].includes(plan)) {
    return res.status(400).json({ error: 'Invalid plan' });
  }
  
  user.plan = plan;
  user.planStatus = 'active';
  user.planExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await user.save();
  
  logAdminAction(req.user.email, 'plan_change', req.params.id, { newPlan: plan });
  
  res.json({ success: true, user });
});

app.get('/api/admin/audit-log', requireAdmin, (req, res) => {
  res.json({ logs: [] });
});

// ==================== BOOKING ROUTES ====================
app.get('/api/book/:code', async (req, res) => {
  const code = req.params.code;
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return res.redirect('/book');
  }
  const business = await Business.findOne({ bookingCode: code });
  if (!business) {
    return res.redirect('/book');
  }
  res.send(generateBookingPage(business.toObject(), req));
});

// Public booking page - direct access via /book/:code
app.get('/book/:code', async (req, res) => {
  const code = req.params.code;
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return res.redirect('/book');
  }
  const business = await Business.findOne({ bookingCode: code });
  if (!business) {
    return res.redirect('/book');
  }
  res.send(generateBookingPage(business.toObject(), req));
});

// Public booking submission - no auth required
app.post('/api/book/:code', async (req, res) => {
  try {
    const code = req.params.code;
    if (!code || !/^[0-9]{6}$/.test(code)) {
      return res.status(400).json({ error: 'Invalid booking code' });
    }
    const business = await Business.findOne({ bookingCode: code });
    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    const { customerName, phone, service, date, time, notes } = req.body;
    if (!customerName || !phone || !service || !date || !time) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const newBooking = new Booking({
      id: 'bk_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      businessId: business.id,
      businessName: business.name,
      customerName,
      phone,
      requestType: 'Booking',
      details: `${service} on ${date} at ${time}${notes ? ` - ${notes}` : ''}`,
      status: 'pending',
      timestamp: new Date().toISOString()
    });
    await newBooking.save();

    // Send WhatsApp confirmation if configured
    const whatsapp = business.whatsapp || {};
    if (whatsapp.sendConfirmationLink && whatsapp.businessNumber) {
      const template = whatsapp.autoConfirmTemplate || 'Your booking for {{service}} on {{date}} at {{time}} is confirmed. Booking ID: {{bookingId}}. Thank you for choosing {{businessName}}!';
      const message = template
        .replace('{{service}}', service)
        .replace('{{date}}', date)
        .replace('{{time}}', time)
        .replace('{{bookingId}}', newBooking.id)
        .replace('{{businessName}}', business.name);
      // Note: In production, you'd use a WhatsApp Business API here
      console.log('WhatsApp confirmation would be sent to:', whatsapp.businessNumber, message);
    }

    res.json({ success: true, booking: newBooking.toObject() });
  } catch (e) {
    console.error('Public booking error:', e);
    res.status(500).json({ error: 'Booking failed' });
  }
});

app.get('/book', (req, res) => {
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
      <div class="logo"><svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0B1E47"/><path d="M10 10L16 16L22 10" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 16V22" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>Smart Booking Desk</div>
      <div class="subtitle">Enter Business Booking Code</div>
    </div>
    <div id="errorMsg" class="error"></div>
    <form id="bookingCodeForm" novalidate>
      <div class="form-group"><label for="bookingCode">Business Booking Code</label><input type="text" id="bookingCode" autocomplete="off" placeholder="e.g., 482910" maxlength="6" pattern="[0-9]{6}" required></div>
      <button type="submit" class="btn btn-primary">Continue to Booking</button>
    </form>
    <div class="footer-text">Smart Booking Desk — AI Appointment & Business SaaS</div>
  </div>
  <script>
    document.getElementById('bookingCodeForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('bookingCode').value.trim();
      if (!code || !/^[0-9]{6}$/.test(code)) { document.getElementById('errorMsg').textContent = 'Please enter a valid 6-digit code'; return; }
      window.location.href = '/book/' + code;
    });
  </script>
</body>
</html>`);
});

app.get('/book/:code/business', async (req, res) => {
  const code = req.params.code;
  if (!code || !/^[0-9]{6}$/.test(code)) {
    return res.redirect('/book');
  }
  const business = await Business.findOne({ bookingCode: code });
  if (!business) {
    return res.redirect('/book');
  }
  res.send(generateBookingPage(business.toObject(), req));
});



// ============================================
// SERVER STARTUP
// ============================================

async function startServer() {
  try {
    await connectDB();
    await loadDB();
    const PORT = process.env.PORT || 3000;
    app.listen(PORT, () => console.log("Server running on http://localhost:" + PORT));
  } catch (e) {
    console.error('Failed to start server:', e);
    process.exit(1);
  }
}

startServer();