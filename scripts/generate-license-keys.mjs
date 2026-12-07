import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const parent=resolve(root,'../.agent/signing');
const folder=join(parent,'license-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8));
mkdirSync(parent,{recursive:true});
mkdirSync(folder,{mode:0o700});
writeFileSync(join(folder,'.gitignore'),'*\n',{flag:'wx',mode:0o600});
const {privateKey,publicKey}=generateKeyPairSync('ed25519',{
 privateKeyEncoding:{type:'pkcs8',format:'pem'},
 publicKeyEncoding:{type:'spki',format:'pem'},
});
writeFileSync(join(folder,'private.pem'),privateKey,{flag:'wx',mode:0o600});
writeFileSync(join(folder,'public.pem'),publicKey,{flag:'wx',mode:0o600});
writeFileSync(join(folder,'license_keypair.json'),JSON.stringify({privateKey,publicKey},null,2)+'\n',{flag:'wx',mode:0o600});
console.log('Pasangan key Ed25519 baru tersimpan di: '+folder);
console.log('private.pem: hanya untuk secret LICENSE_PRIVATE_KEY server. Jangan dibagikan.');
console.log('public.pem: untuk LICENSE_PUBLIC_KEY server dan licensePublicKey aplikasi.');
console.log('Belum mengubah key lama, .env, release.config.json, atau deployment server.');
