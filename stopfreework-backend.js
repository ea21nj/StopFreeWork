const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const HTML_FILE = path.join(ROOT, 'stopfreework-instant-capture.html');
const LANDING_FILE = path.join(ROOT, 'stopfreework-landing.html');
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'change-orders.json');
const PORT = Number(process.env.PORT || 4173);
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
const RESEND_FROM = process.env.RESEND_FROM || 'StopFreeWork <onboarding@resend.dev>';

function ensureStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]\n');
}

function readOrders() {
  ensureStore();
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function writeOrders(orders) {
  ensureStore();
  fs.writeFileSync(DATA_FILE, `${JSON.stringify(orders, null, 2)}\n`);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function cleanText(value, fallback = '') {
  return String(value || fallback).trim().slice(0, 5000);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeAttachment(input = {}) {
  const filename = cleanText(input.filename || input.name, 'change-order.pdf').replace(/[\\/]/g, '-');
  const content = String(input.content || '').replace(/^data:application\/pdf;base64,/, '');
  if (!content || content.length > 8_000_000) return null;
  return { filename, content };
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function adminRecipient(value) {
  const recipient = cleanText(value, ADMIN_EMAIL);
  if (!isEmail(recipient)) throw new Error('A valid admin email is required');
  return recipient;
}

function changeOrderEmailHtml(order) {
  const company = cleanText(order.companyName, 'StopFreeWork');
  const rows = [
    ['Company', company],
    ['Ticket', order.number || order.id],
    ['Title', order.title],
    ['Job', order.job],
    ['Requested by', order.requestedBy],
    ['Pricing', order.pricing],
    ['Superintendent signoff', order.signoff],
    ['Capture type', order.captureType],
    ['PDF link', order.url]
  ].map(([label, value]) => `<tr><td style="padding:8px 12px;border:1px solid #ddd;font-weight:700;">${escapeHtml(label)}</td><td style="padding:8px 12px;border:1px solid #ddd;">${escapeHtml(value)}</td></tr>`).join('');

  return `
    <div style="font-family:Arial,sans-serif;color:#111;line-height:1.45;">
      <h2 style="margin:0 0 12px;">${escapeHtml(company)} change order ready for admin review</h2>
      <p>A field change order was captured and packaged from the preview app.</p>
      <table style="border-collapse:collapse;width:100%;max-width:720px;">${rows}</table>
      <h3 style="margin:18px 0 8px;">Field summary</h3>
      <p style="white-space:pre-wrap;">${escapeHtml(order.note)}</p>
      <p style="color:#555;font-size:13px;">The generated PDF is attached when available.</p>
    </div>
  `;
}

async function sendChangeOrderEmail(order, attachment, recipient) {
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured on the backend');
  const toEmail = adminRecipient(recipient);

  const body = {
    from: RESEND_FROM,
    to: [toEmail],
    subject: `${order.companyName || 'Change order'} ${order.number || ''}: ${order.title}`.trim(),
    html: changeOrderEmailHtml(order)
  };

  if (attachment) body.attachments = [attachment];

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  const resultText = await response.text();
  let result;
  try {
    result = JSON.parse(resultText || '{}');
  } catch (error) {
    result = { raw: resultText };
  }

  if (!response.ok) {
    throw new Error(result.message || result.error || `Resend returned HTTP ${response.status}`);
  }

  return result;
}

function normalizeOrder(input) {
  const now = new Date().toISOString();
  const title = cleanText(input.title, 'Untitled change order');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'change-order';
  return {
    id: cleanText(input.id, `CO-${Date.now()}`),
    number: cleanText(input.number, 'CO-0186'),
    title,
    job: cleanText(input.job, 'Job not set'),
    requestedBy: cleanText(input.requestedBy, 'Requester not set'),
    note: cleanText(input.note, 'Field evidence captured for PM review.'),
    pricing: cleanText(input.pricing, 'Pricing not set'),
    superintendent: cleanText(input.superintendent, 'Superintendent'),
    signoff: cleanText(input.signoff, 'Awaiting signoff'),
    captureType: cleanText(input.captureType, 'Photo'),
    fileName: cleanText(input.fileName, `CO-0186-${slug}.pdf`),
    url: cleanText(input.url, `https://app.stopfreework.com/pdf/CO-0186-${slug}`),
    status: cleanText(input.status, 'Draft'),
    createdAt: cleanText(input.createdAt, now),
    updatedAt: now
  };
}

async function handleApi(req, res) {
  if (req.method === 'OPTIONS') return sendJson(res, 204, {});

  if (req.url === '/api/change-orders' && req.method === 'GET') {
    const orders = readOrders().sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
    return sendJson(res, 200, { changeOrders: orders });
  }

  if (req.url === '/api/change-orders' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const incoming = normalizeOrder(JSON.parse(body || '{}'));
      const orders = readOrders();
      const existingIndex = orders.findIndex(order => order.id === incoming.id || order.number === incoming.number);
      if (existingIndex >= 0) {
        orders[existingIndex] = { ...orders[existingIndex], ...incoming, createdAt: orders[existingIndex].createdAt || incoming.createdAt };
      } else {
        orders.push(incoming);
      }
      writeOrders(orders);
      return sendJson(res, 201, { changeOrder: incoming, changeOrders: orders });
    } catch (error) {
      return sendJson(res, 400, { error: error.message || 'Could not save change order' });
    }
  }

  if (req.url === '/api/send-change-order-email' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}');
      const incoming = normalizeOrder(parsed.changeOrder || parsed);
      const attachment = normalizeAttachment(parsed.attachment);
      const recipient = adminRecipient(parsed.adminEmail);
      const resend = await sendChangeOrderEmail(incoming, attachment, recipient);
      const orders = readOrders();
      const existingIndex = orders.findIndex(order => order.id === incoming.id || order.number === incoming.number);
      if (existingIndex >= 0) {
        orders[existingIndex] = { ...orders[existingIndex], ...incoming, status: 'Emailed to admin', createdAt: orders[existingIndex].createdAt || incoming.createdAt, emailedAt: new Date().toISOString() };
      } else {
        orders.push({ ...incoming, status: 'Emailed to admin', emailedAt: new Date().toISOString() });
      }
      writeOrders(orders);
      return sendJson(res, 200, { status: 'sent', to: recipient, resend, changeOrder: incoming });
    } catch (error) {
      return sendJson(res, 400, { error: error.message || 'Could not send change order email' });
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) return handleApi(req, res);

  if (req.url === '/' || req.url === '/stopfreework-instant-capture.html') {
    const html = fs.readFileSync(HTML_FILE);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  if (req.url === '/landing' || req.url === '/stopfreework-landing.html') {
    const html = fs.readFileSync(LANDING_FILE);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  if (req.url === '/log' || req.url === '/stopfreework-change-order-log.html') {
    const html = fs.readFileSync(path.join(ROOT, 'stopfreework-change-order-log.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

ensureStore();
server.listen(PORT, () => {
  console.log(`StopFreeWork backend running at http://localhost:${PORT}`);
  console.log(`Change orders stored in ${DATA_FILE}`);
});
