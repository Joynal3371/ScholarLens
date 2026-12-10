# Firestore Security Specification

## 1. Data Invariants
1. User profiles (`/users/{userId}`) store private PII (email, emailOrId) and are strictly readable only by `request.auth.uid == userId` or the backend bridge worker (`isBridgeWorker()`). Clients cannot self-assign `verified` or `orcidId`.
2. Export audit records (`/exports/{exportId}`) are immutable append-only records where `ownerId == request.auth.uid` and `createdAt == request.time`.
3. ORCID bindings (`/orcidAccounts/{orcidId}`) enforce a 1-to-1 binding and are written exclusively by the backend worker (`isBridgeWorker()`).
4. Google Scholar claims (`/scholarClaims/{scholarUserId}`) enforce a 1-to-1 claim per Google Scholar ID (`claimedByUid == request.auth.uid`, immutable once claimed).
5. Departments (`/departments/{departmentId}`) belong to a single verified creator/owner (`ownerUid == request.auth.uid`, immutable after creation). Public directory search is served through the backend API (`isBridgeWorker()`), while direct client SDK reads/writes are restricted to `ownerUid == request.auth.uid`.
6. Department Faculty Members (`/departments/{departmentId}/faculty/{scholarUserId}`) follow the Master Gate invariant: creation, modification, or removal requires the caller to match the parent department's `ownerUid` via `get(/databases/$(database)/documents/departments/$(departmentId)).data.ownerUid == request.auth.uid` (or `isBridgeWorker()`).
7. Every string ID passes `isValidId()` (`^[a-zA-Z0-9_\-]+$`, length 1..128) on single-document rules, every string field enforces explicit `.size()` bounds, and every timestamp enforces `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Department Create**: Anonymous client attempts `POST /departments/dept_cse` -> Rejected by `!isSignedIn()`.
2. **Identity Spoofing on Department Create**: Signed-in user `alice` creates `/departments/dept_cse` with `ownerUid: "bob"` -> Rejected by `incoming().ownerUid == request.auth.uid`.
3. **Unverified Email Spoofing**: Signed-in user with `email_verified: false` attempts to create `/departments/dept_cse` -> Rejected by `isVerifiedUser()`.
4. **Shadow / Ghost Field Injection**: Owner updates `/departments/dept_cse` injecting `"isFeatured": true` or `"adminOverride": true` -> Rejected by `hasOnly(...)` and `affectedKeys().hasOnly(...)`.
5. **Owner Transfer Hijack**: Owner updates `/departments/dept_cse` trying to change `ownerUid` -> Rejected by `incoming().ownerUid == existing().ownerUid` and allowed affectedKeys check.
6. **Timestamp Forgery (Temporal Integrity)**: Client attempts `create` on `/departments/dept_cse` with `createdAt` in 2020 instead of `request.time` -> Rejected by `incoming().createdAt == request.time`.
7. **ID Poisoning / Resource Exhaustion**: Client creates `/departments/` with a 300-character ID or invalid characters (`dept/../../etc`) -> Rejected by `isValidId(departmentId)`.
8. **Type Poisoning**: Client sets `facultyCount: "many"` or `facultyCount: 999999` -> Rejected by `data.facultyCount is int && data.facultyCount >= 0 && data.facultyCount <= 500`.
9. **Unauthorized Faculty Addition (Master Gate Bypass)**: Non-owner `eve` attempts to add a faculty document under `/departments/dept_cse/faculty/3nI1dHsAAAAJ` -> Rejected by parent `get(...).data.ownerUid == request.auth.uid`.
10. **Cross-Department Faculty Orphan/Spoof**: Owner creates `/departments/dept_cse/faculty/3nI1dHsAAAAJ` with `departmentId: "other_dept"` or mismatched `scholarUserId` -> Rejected by `data.departmentId == departmentId && data.scholarUserId == scholarUserId`.
11. **PII Blanket Read on `/users/{uid}`**: Authenticated user `bob` tries `get` or `list` on `/users/alice` -> Rejected by `isOwner(userId)` / `isBridgeWorker()`.
12. **Client Query Scraping on `/departments`**: Unauthenticated or non-owner client tries `list` on `/departments` -> Rejected because client `allow list` enforces `isVerifiedUser() && resource.data.ownerUid == request.auth.uid`.
