# Security Specification — Realtime Arena Firestore Rules

## 1. Data Invariants
1. **User Identity**: A user profile at `/users/{userId}` can only be read, created, or updated by `request.auth.uid == userId` with a verified email token, and `uid` is immutable. No PII (`email`, `phone`) is stored in public collections.
2. **Score History Ownership**: Documents in `/users/{userId}/history/{scoreId}` require an existing parent `/users/{userId}` document (`exists()`), `userId == request.auth.uid`, valid game ID, bounded `raw`/`points`, and server timestamp `request.time`.
3. **Leaderboard Integrity**: Entries at `/boards/{boardId}/entries/{userId}` require a parent `/boards/{boardId}` (`exists()` or `existsAfter()`), `userId == request.auth.uid`, monotonic best-score updates (`incoming().points >= existing().points`), and bounded points (`0 <= points <= 25000`).
4. **Immutable Reports**: Snapshots at `/reports/{reportId}` require verified authentication to create, bounded `entries.size() <= 10`, `createdAt == request.time`, and cannot be updated or deleted.

## 2. Adversarial "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. **Identity Spoof (Profile)**: Write `/users/otherUid` while authenticated as `aliceUid`.
2. **Identity Spoof (Entry)**: Create `/boards/global__alltime__alltime/entries/aliceUid` with `{ userId: "bobUid", ... }`.
3. **Shadow Field Injection**: Create `/users/aliceUid` with extra field `isAdmin: true`.
4. **Unverified Email Write**: Submit score with `request.auth.token.email_verified == false`.
5. **Score Downgrade / Tamper**: Update `/boards/.../entries/aliceUid` lowering `points` below `existing().points`.
6. **Out-of-Bounds Points**: Create entry with `points: 9999999` (exceeds `25000` cap).
7. **ID Poisoning**: Create document with `1500`-character `boardId` or non-alphanumeric characters (`../admin`).
8. **Timestamp Forgery**: Create score history with client-forged `createdAt` instead of `request.time`.
9. **Immortal Field Mutation**: Update `/users/aliceUid` modifying `createdAt` or `uid`.
10. **PII / History Scraping**: List `/users/bobUid/history` as `aliceUid`.
11. **Report Tampering**: Update or delete an existing `/reports/{reportId}` document.
12. **Unbounded Report Array**: Create `/reports/r1` with `entries.size() == 50` (exceeds `<= 10`).
