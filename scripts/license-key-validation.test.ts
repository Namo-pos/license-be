import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { validateLicenseKeyPair, LicenseKeyConfigurationError } from '../src/utils/license-key-validation.js';
const pair=()=>{
 const keys=crypto.generateKeyPairSync('ed25519');
 return {privateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),publicKey:keys.publicKey.export({type:'spki',format:'pem'}).toString()};
};
test('accepts a matching Ed25519 pair and literal newline escapes',()=>{
 const keys=pair();assert.doesNotThrow(()=>validateLicenseKeyPair(keys.privateKey,keys.publicKey));
 assert.doesNotThrow(()=>validateLicenseKeyPair(keys.privateKey.replaceAll('\n','\\n'),keys.publicKey.replaceAll('\n','\\n')));
});
test('rejects mixed pairs and private keys in the public field',()=>{
 const a=pair(),b=pair();
 assert.throws(()=>validateLicenseKeyPair(a.privateKey,b.publicKey),LicenseKeyConfigurationError);
 assert.throws(()=>validateLicenseKeyPair(a.privateKey,a.privateKey),LicenseKeyConfigurationError);
});
test('malformed keys never expose input or crypto internals in the error',()=>{
 assert.throws(()=>validateLicenseKeyPair('secret-sentinel','invalid'),error=>error instanceof LicenseKeyConfigurationError&&error.code==='LICENSE_KEYS_INVALID'&&!error.message.includes('secret-sentinel'));
});
