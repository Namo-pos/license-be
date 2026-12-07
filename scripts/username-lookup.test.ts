import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { D1Database } from '../src/storage/d1.database.js';
import { getPrisma } from '../src/storage/prisma.client.js';

test('lookup finds mixed-case registered accounts with bound SQL and rejects ambiguity', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE "USER" (USER_ID TEXT PRIMARY KEY, USERNAME TEXT UNIQUE)');
  db.prepare('INSERT INTO "USER" VALUES (?, ?)').run('test-user', 'OrientalTeknik');
  const prisma = getPrisma();
  const query = prisma.$queryRaw;
  const find = prisma.user.findUnique;
  const account = { UserId: 'test-user', Username: 'OrientalTeknik', Password: 'hash', MasterKey: '', LicenseId: 'test-license', Role: 'ADMIN', CreatedAt: new Date(), UpdatedAt: new Date() };
  Object.defineProperty(prisma, '$queryRaw', { configurable: true, value: async (parts: TemplateStringsArray, value: string) => db.prepare(parts.join('?')).all(value) });
  prisma.user.findUnique = (async () => account) as typeof find;
  try {
    for (const username of ['OrientalTeknik', 'orientalteknik', ' ORIENTALTEKNIK ']) {
      assert.equal((await D1Database.findUserByUsername(username))?.USER_ID, 'test-user');
    }
    assert.equal(await D1Database.findUserByUsername("' OR 1=1 --"), null);
    db.prepare('INSERT INTO "USER" VALUES (?, ?)').run('duplicate', 'orientalteknik');
    await assert.rejects(D1Database.findUserByUsername('OrientalTeknik'), /Ambiguous/);
  } finally {
    Object.defineProperty(prisma, '$queryRaw', { configurable: true, value: query }); prisma.user.findUnique = find; db.close();
    assert.equal(prisma.$queryRaw, query); assert.equal(prisma.user.findUnique, find);
  }
});

