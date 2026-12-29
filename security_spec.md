# Security Specification — MadarHost (Discord Bot Hosting)

## 1. Data Invariants
1. **Default-Deny Gate**: Unauthenticated clients have zero read or write access to any document.
2. **Authoritative Subscription Gate**: Access to `/bots/{botId}` and all nested subcollections (`files`, `envVars`, `logs`) requires either `isAdmin()` or an active, unexpired `/subscriptions/{request.auth.uid}` document (`status == 'active' && expiresAt > request.time`).
3. **Zero Privilege Escalation**: Users cannot write to `/admins/{uid}`, cannot self-assign `planId` or `status: 'active'` on `/subscriptions/{uid}` without atomically redeeming a valid unused `/activation_codes/{codeId}` in the exact same transaction, and cannot read or list other users' profiles or PII.
4. **Master Gate Sync**: Every subcollection under `/bots/{botId}` (`files`, `envVars`, `logs`) validates ownership and active subscription status against the parent `/bots/{botId}` document via `get()`.
5. **Single-Use Atomic Activation Codes**: Non-admin users may `get` a specific activation code ID to validate it, cannot `list` codes, and may only update an unused code to `isUsed: true` when atomically creating/updating their own matching `/subscriptions/{uid}` document (`getAfter`).
6. **Strict Schema & Bounds**: Every create and update invokes a standalone `isValid[Entity]` helper enforcing required/allowed keys (`hasAll` + `hasOnly`), string `.size()` limits, numeric bounds, regex ID/key guards, and immutable owner/creation fields.
7. **Temporal Integrity**: `createdAt` and `updatedAt` are strictly validated against `request.time`.

## 2. Dirty Dozen Adversarial Payloads
1. **Self-Activated Subscription (No Code)**: User writes `/subscriptions/{uid}` with `status: 'active', planId: 'enterprise'` without redeeming an unused code. -> MUST DENY.
2. **Unverified Admin Email Spoof**: Request carries `token.email: 'saeedmazen467@gmail.com'` with `token.email_verified: false`. -> MUST DENY.
3. **Cross-User Bot Read**: Active subscriber A calls `get` or `list` on bots with `ownerId == uid_B`. -> MUST DENY.
4. **Expired Subscription Bot Write**: User whose `/subscriptions/{uid}.expiresAt < request.time` attempts to create or update a bot. -> MUST DENY.
5. **Suspended Subscription Bot Access**: User whose `/subscriptions/{uid}.status == 'suspended'` attempts to read or list `/bots`. -> MUST DENY.
6. **Code Scraping (`list`)**: Non-admin calls `list` on `/activation_codes`. -> MUST DENY.
7. **Code Plan Upgrade Tampering**: User redeems a `starter` activation code while attempting to set `/subscriptions/{uid}.planId = 'enterprise'`. -> MUST DENY.
8. **Shadow Field Injection**: User updates `/bots/{botId}` adding ghost field `isVerified: true` or `ramLimitMb: 999999`. -> MUST DENY.
9. **Request Auto-Approval**: User creates `/subscription_requests/{id}` with `status: 'approved'` instead of `'pending'`. -> MUST DENY.
10. **PII Scraping**: User A calls `get` on `/users/{uid_B}` or `list` on `/users`. -> MUST DENY.
11. **Path Traversal / ID Poisoning**: Client writes to `/bots/{1500_char_id}` or sets env var key to lowercase `discord_token`. -> MUST DENY.
12. **Client-Forged Timestamp**: Client submits `createdAt: "2099-01-01T00:00:00Z"` instead of `request.time`. -> MUST DENY.
