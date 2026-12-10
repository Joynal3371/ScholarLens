import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesContent = fs.readFileSync('firestore.rules', 'utf8');
const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));

test('firestore.rules has global default deny and zero open reads/writes', () => {
  assert.match(rulesContent, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.doesNotMatch(rulesContent, /allow\s+(read|get|list|write|create|update|delete)\s*:\s*if\s+true\s*;/);
});

test('every collection in firebase-blueprint.json has a matching rule block and validators', () => {
  for (const collectionPath of Object.keys(blueprint.firestore)) {
    const topSegment = collectionPath.split('/').filter(Boolean)[0];
    assert.ok(
      rulesContent.includes(`match /${topSegment}/{`),
      `Missing rule match block for ${collectionPath}`
    );
  }
  assert.match(rulesContent, /function isValidDepartment\(/);
  assert.match(rulesContent, /function isValidDepartmentFacultyMember\(/);
});

test('Dirty Dozen safeguards are enforced in department and faculty rules', () => {
  // 1 & 3: Verified user required for client writes
  assert.match(rulesContent, /isVerifiedUser\(\)/);
  // 2 & 5: Owner UID verified and immutable
  assert.match(rulesContent, /incoming\(\)\.ownerUid == request\.auth\.uid/);
  assert.match(rulesContent, /incoming\(\)\.ownerUid == existing\(\)\.ownerUid/);
  // 4: Strict allowed keys + affectedKeys().hasOnly()
  assert.match(rulesContent, /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(\[/);
  // 6: Server timestamp enforcement
  assert.match(rulesContent, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesContent, /incoming\(\)\.updatedAt == request\.time/);
  // 7: Path ID validation
  assert.match(rulesContent, /isValidId\(departmentId\)/);
  assert.match(rulesContent, /isValidId\(scholarUserId\)/);
  // 8: facultyCount integer bounds
  assert.match(rulesContent, /data\.facultyCount is int\s+&& data\.facultyCount >= 0\s+&& data\.facultyCount <= 500/);
  // 9 & 10: Master Gate relational lookup and ID equality
  assert.match(rulesContent, /get\(\/databases\/\$\(database\)\/documents\/departments\/\$\(departmentId\)\)\.data\.ownerUid == request\.auth\.uid/);
  assert.match(rulesContent, /data\.departmentId == departmentId/);
  assert.match(rulesContent, /data\.scholarUserId == scholarUserId/);
  // 11 & 12: PII & list query enforcement
  assert.match(rulesContent, /match \/users\/\{userId\}[\s\S]*allow get: if isValidId\(userId\) && \(isBridgeWorker\(\) \|\| isOwner\(userId\)\)/);
  assert.match(rulesContent, /allow list: if isBridgeWorker\(\) \|\| \(isVerifiedUser\(\) && resource\.data\.ownerUid == request\.auth\.uid\)/);
});
