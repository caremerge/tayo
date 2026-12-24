const crypto = require('crypto');

const SIGNATURE_HEADER = 'x-hub-signature-256';
const SIGNATURE_PREFIX = 'sha256=';

const signatureIsValid = function(secret, rawBody, signature) {
  if (!secret || !Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !signature.startsWith(SIGNATURE_PREFIX)) {
    return false;
  }
  const expected = Buffer.from(SIGNATURE_PREFIX + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
  const received = Buffer.from(signature);
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
};

// Rejects any request not signed with GH_WEBHOOK_SECRET, before the payload is read.
const verifySignature = function(req, res, next) {
  const secret = process.env.GH_WEBHOOK_SECRET;
  if (!secret) {
    console.log('GH_WEBHOOK_SECRET is not configured, rejecting GitHub webhook');
    return res.sendStatus(401);
  }
  if (!signatureIsValid(secret, req.rawBody, req.get(SIGNATURE_HEADER))) {
    console.log('invalid GitHub webhook signature');
    return res.sendStatus(401);
  }
  next();
};

// Slack treats <, > and & as control characters for links and mentions.
const escapeSlack = function(value) {
  if (value === undefined || value === null) {
    return '';
  }
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
};

const githubUrl = function(value) {
  let url;
  try {
    url = new URL(value);
  } catch (e) {
    return '';
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password) {
    return '';
  }
  return url.href;
};

module.exports = {
  signatureIsValid,
  verifySignature,
  escapeSlack,
  githubUrl,
};
