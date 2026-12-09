import crypto from 'node:crypto';
import { env } from './env.js';

const ALGORITHM = 'aes-256-gcm';

function getKeyBuffer(hexKey = env.ENCRYPTION_MASTER_KEY) {
  return Buffer.from(hexKey, 'hex');
}

/**
 * Encrypts a JSON-serializable credential object with AES-256-GCM.
 */
export function encryptCredentials(payload, masterKey = env.ENCRYPTION_MASTER_KEY) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKeyBuffer(masterKey), iv);
  const plaintext = JSON.stringify(payload);
  let encrypted = cipher.update(plaintext, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  const tag = cipher.getAuthTag().toString('base64');
  return {
    encryptedCredentials: encrypted,
    credentialsIv: iv.toString('base64'),
    credentialsTag: tag,
  };
}

/**
 * Decrypts AES-256-GCM integration credentials.
 */
export function decryptCredentials(
  { encryptedCredentials, credentialsIv, credentialsTag },
  masterKey = env.ENCRYPTION_MASTER_KEY
) {
  if (!encryptedCredentials || !credentialsIv || !credentialsTag) {
    return null;
  }
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    getKeyBuffer(masterKey),
    Buffer.from(credentialsIv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(credentialsTag, 'base64'));
  let decrypted = decipher.update(encryptedCredentials, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return JSON.parse(decrypted);
}

/**
 * Masks sensitive token values for safe UI display.
 */
export function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '****';
  if (secret.length <= 8) return '****';
  return `${secret.slice(0, 4)}****${secret.slice(-4)}`;
}

const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9\-_]{20,}/g,
  /AIza[0-9A-Za-z\-_]{30,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * Redacts common secret patterns from logs or text payloads.
 */
export function redactSecrets(input) {
  if (typeof input !== 'string') return input;
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED_SECRET]');
  }
  return output;
}

/**
 * Verifies GitHub X-Hub-Signature-256 using constant-time comparison.
 */
export function verifyGitHubSignature(rawBody, signatureHeader, secret = env.GITHUB_WEBHOOK_SECRET) {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const sigBuf = Buffer.from(signatureHeader);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expBuf);
}
