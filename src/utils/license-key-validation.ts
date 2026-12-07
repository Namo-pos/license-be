import crypto from 'node:crypto';

export class LicenseKeyConfigurationError extends Error {
  readonly code = 'LICENSE_KEYS_INVALID';
  constructor() { super('License server signing keys are not configured correctly. Please contact the administrator.'); }
}

export function validateLicenseKeyPair(privateValue: string, publicValue: string): { privateKey: string; publicKey: string } {
  try {
    const privateKey = privateValue.replace(/\\n/g, '\n').trim();
    const publicKey = publicValue.replace(/\\n/g, '\n').trim();
    if (!privateKey.startsWith('-----BEGIN PRIVATE KEY-----') || !publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) throw new LicenseKeyConfigurationError();
    const privateObject = crypto.createPrivateKey(privateKey);
    const publicObject = crypto.createPublicKey(publicKey);
    if (privateObject.asymmetricKeyType !== 'ed25519' || publicObject.asymmetricKeyType !== 'ed25519') throw new LicenseKeyConfigurationError();
    const derived = crypto.createPublicKey(privateObject).export({ format: 'der', type: 'spki' });
    const supplied = publicObject.export({ format: 'der', type: 'spki' });
    if (!derived.equals(supplied)) throw new LicenseKeyConfigurationError();
    return { privateKey, publicKey };
  } catch { throw new LicenseKeyConfigurationError(); }
}
