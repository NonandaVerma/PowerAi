import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  decryptCredentials,
  encryptCredentials,
  maskSecret,
  redactSecrets,
  verifyGitHubSignature,
} from '../src/config/crypto.js';

describe('Crypto & Security Helpers', () => {
  it('encrypts and decrypts credentials symmetrically using AES-256-GCM', () => {
    const original = { token: 'ghp_1234567890abcdefghijklmnop', scope: 'repo' };
    const encrypted = encryptCredentials(original);
    expect(encrypted.encryptedCredentials).toBeTruthy();
    expect(encrypted.credentialsIv).toBeTruthy();
    expect(encrypted.credentialsTag).toBeTruthy();
    expect(encrypted.encryptedCredentials).not.toContain('ghp_');

    const decrypted = decryptCredentials(encrypted);
    expect(decrypted).toEqual(original);
  });

  it('masks secrets safely', () => {
    expect(maskSecret('ghp_1234567890abcdef')).toBe('ghp_****cdef');
    expect(maskSecret('short')).toBe('****');
  });

  it('redacts sensitive tokens in logs', () => {
    const raw = 'Authorization failed for ghp_1234567890abcdefghijklmnop and sk-abcdefghijklmnopqrstuvwxyz1234';
    const cleaned = redactSecrets(raw);
    expect(cleaned).not.toContain('ghp_');
    expect(cleaned).not.toContain('sk-');
    expect(cleaned).toContain('[REDACTED_SECRET]');
  });

  it('verifies GitHub HMAC-SHA256 webhook signatures', () => {
    const body = JSON.stringify({ ref: 'refs/heads/main' });
    const secret = 'test-webhook-secret';
    const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyGitHubSignature(body, sig, secret)).toBe(true);
    expect(verifyGitHubSignature(body, 'sha256=deadbeef', secret)).toBe(false);
    expect(verifyGitHubSignature(body, undefined, secret)).toBe(false);
  });
});
