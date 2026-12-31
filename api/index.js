// server.ts
import express from "express";
import path7 from "path";
import fs7 from "fs";
import crypto3 from "crypto";
import dotenv from "dotenv";

// firebase-applet-config.json
var firebase_applet_config_default = {
  projectId: "scholarlens-analytics",
  appId: "1:899958699879:web:beb60077afda027ff2a1c2",
  apiKey: "AIzaSyCI7XY1hz100kwY5TjhTcW5tOiq4akxgN8",
  authDomain: "scholarlens-analytics.firebaseapp.com",
  firestoreDatabaseId: "(default)",
  storageBucket: "scholarlens-analytics.firebasestorage.app",
  messagingSenderId: "899958699879",
  measurementId: "",
  oAuthClientId: "899958699879-1dc4kpcgao09i6sravtnjdf4iuojsend.apps.googleusercontent.com",
  recaptchaSiteKey: ""
};

// src/server/orcidAuth.ts
import crypto from "crypto";
var OrcidConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 409;
    this.name = "OrcidConflictError";
  }
};
var OrcidValidationError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
    this.name = "OrcidValidationError";
  }
};
var OrcidUnauthorizedError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 401;
    this.name = "OrcidUnauthorizedError";
  }
};
var ORCID_SESSION_COOKIE_NAME = "scholarlens_session";
var ORCID_STATE_COOKIE_NAME = "scholarlens_orcid_state";
var DEFAULT_STATE_TTL_MS = 10 * 60 * 1e3;
var DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
function getOrcidEndpoints(env = "production") {
  const isSandbox = env === "sandbox";
  const baseDomain = isSandbox ? "sandbox.orcid.org" : "orcid.org";
  const publicDomain = isSandbox ? "pub.sandbox.orcid.org" : "pub.orcid.org";
  return {
    env: isSandbox ? "sandbox" : "production",
    baseDomain,
    issuer: `https://${baseDomain}`,
    authorizeUrl: `https://${baseDomain}/oauth/authorize`,
    tokenUrl: `https://${baseDomain}/oauth/token`,
    userinfoUrl: `https://${baseDomain}/oauth/userinfo`,
    jwksUrl: `https://${baseDomain}/oauth/jwks`,
    publicApiBase: `https://${publicDomain}/v3.0`
  };
}
function normalizeOrcidId(rawInput) {
  if (!rawInput || typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim().replace(/^https?:\/\/(sandbox\.)?orcid\.org\//i, "").replace(/[/?#].*$/, "").toUpperCase();
  const digits = trimmed.replace(/[^0-9X]/g, "");
  if (!/^\d{15}[\dX]$/.test(digits)) {
    return null;
  }
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}`;
}
function orcidIdToUid(orcidId) {
  const normalized = normalizeOrcidId(orcidId);
  if (!normalized) {
    throw new OrcidValidationError("Invalid ORCID iD format.");
  }
  return `orcid_${normalized.replace(/-/g, "")}`;
}
var ORCID_OAUTH_CLIENT_ID_PATTERN = /^APP-[A-Za-z0-9]{12,32}$/;
function validateOrcidClientId(rawClientId) {
  const clientId = String(rawClientId || "").trim();
  if (!clientId || clientId === "MY_ORCID_CLIENT_ID" || clientId === "APP-XXXXXXXXXXXXXXXX") {
    return {
      valid: false,
      clientId: "",
      error: "ORCID OAuth Client ID is missing or still a placeholder. Register an application at https://orcid.org/developer-tools and use its APP-... Client ID."
    };
  }
  if (/orcid\.org/i.test(clientId) || normalizeOrcidId(clientId) !== null) {
    return {
      valid: false,
      clientId,
      error: "Entered a personal ORCID iD / profile URL instead of an OAuth Application Client ID. Do not use your 0000-0000-0000-0000 ORCID iD as client_id; obtain an APP-... Client ID from ORCID Developer Tools."
    };
  }
  if (!ORCID_OAUTH_CLIENT_ID_PATTERN.test(clientId)) {
    return {
      valid: false,
      clientId,
      error: 'Invalid ORCID Client ID format. Official ORCID OAuth Client IDs begin with "APP-" followed by alphanumeric characters (e.g. APP-1234567890ABCDEF) and must match the selected environment (Production or Sandbox).'
    };
  }
  return {
    valid: true,
    clientId
  };
}
function firstHeaderToken(value) {
  if (!value) return "";
  const raw = Array.isArray(value) ? value[0] : value;
  return String(raw || "").split(",")[0].trim();
}
function resolvePublicBaseUrl(params) {
  const appUrl = (params.appUrlEnv || "").trim();
  if (appUrl && !appUrl.includes("MY_APP_URL")) {
    return appUrl.replace(/\/$/, "");
  }
  const forwardedHost = firstHeaderToken(params.headers["x-forwarded-host"]);
  const host = forwardedHost || firstHeaderToken(params.headers.host) || "localhost:3000";
  const forwardedProto = firstHeaderToken(params.headers["x-forwarded-proto"]);
  let proto = forwardedProto || params.protocol || "http";
  if (!forwardedProto && host && !host.startsWith("localhost") && !host.startsWith("127.0.0.1") && proto === "http") {
    proto = "https";
  }
  return `${proto}://${host}`.replace(/\/$/, "");
}
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}
function serializeCookie(name, value, options = {}) {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  segments.push(`Path=${options.path || "/"}`);
  if (options.httpOnly !== false) segments.push("HttpOnly");
  segments.push(`SameSite=${options.sameSite || "Lax"}`);
  if (options.secure) segments.push("Secure");
  if (typeof options.maxAgeSeconds === "number") {
    segments.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  }
  return segments.join("; ");
}
function deriveAuthSecret(env) {
  const explicit = (env.sessionSecret || env.authSecret || "").trim();
  if (explicit) return explicit;
  const seed = [
    "scholarlens-auth-signing-key-v1",
    (env.orcidClientSecret || "").trim(),
    (env.firebaseProjectId || "").trim(),
    (env.firebaseApiKey || "").trim()
  ].join(":");
  return crypto.createHmac("sha256", "scholarlens-root-salt").update(seed).digest("hex");
}
function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64UrlDecodeToBuffer(input) {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  return Buffer.from(padded, "base64");
}
function signTokenPayload(payload, secret) {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(crypto.createHmac("sha256", secret).update(encoded).digest());
  return `${encoded}.${sig}`;
}
function verifyTokenPayload(token, secret, nowMs = Date.now()) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;
  const expectedSig = base64UrlEncode(crypto.createHmac("sha256", secret).update(encoded).digest());
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecodeToBuffer(encoded).toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.exp === "number" && parsed.exp < nowMs) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function createSignedOAuthState(params, secret) {
  const nowMs = params.nowMs ?? Date.now();
  const cleanScholarId = typeof params.scholarUserId === "string" ? params.scholarUserId.trim() : "";
  const cleanScholarQuery = typeof params.scholarQueryName === "string" ? params.scholarQueryName.trim() : "";
  const payload = {
    nonce: base64UrlEncode(crypto.randomBytes(18)),
    csrf: base64UrlEncode(crypto.randomBytes(18)),
    redirectUri: params.redirectUri,
    env: params.env,
    mode: params.mode === "redirect" ? "redirect" : "popup",
    ...params.linkUid ? { linkUid: params.linkUid } : {},
    ...cleanScholarId ? { scholarUserId: cleanScholarId } : {},
    ...cleanScholarQuery ? { scholarQueryName: cleanScholarQuery } : {},
    iat: nowMs,
    exp: nowMs + (params.ttlMs ?? DEFAULT_STATE_TTL_MS)
  };
  return {
    stateToken: signTokenPayload(payload, secret),
    payload
  };
}
function verifySignedOAuthState(stateToken, secret, options = {}) {
  const payload = verifyTokenPayload(stateToken, secret, options.nowMs);
  if (!payload || !payload.csrf || !payload.nonce || !payload.redirectUri) {
    return null;
  }
  if (options.requireCsrf !== false) {
    if (!options.expectedCsrf) {
      return null;
    }
    const a = Buffer.from(payload.csrf, "utf8");
    const b = Buffer.from(options.expectedCsrf, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
  }
  return payload;
}
function createSignedSessionToken(params, secret) {
  const nowMs = params.nowMs ?? Date.now();
  const safeName = typeof params.name === "string" ? params.name.trim().slice(0, 160) : "";
  const payload = {
    uid: params.uid,
    ...params.orcidId ? { orcidId: params.orcidId } : {},
    ...safeName ? { name: safeName } : {},
    provider: params.provider,
    iat: nowMs,
    exp: nowMs + (params.ttlMs ?? DEFAULT_SESSION_TTL_MS)
  };
  return signTokenPayload(payload, secret);
}
function verifySignedSessionToken(token, secret, nowMs = Date.now()) {
  const payload = verifyTokenPayload(token, secret, nowMs);
  if (!payload || !payload.uid || !payload.provider) {
    return null;
  }
  return payload;
}
var EMAIL_OTP_COOKIE_NAME = "scholarlens_email_otp";
function hashEmailOtpCode(email, code, secret) {
  return crypto.createHmac("sha256", secret).update(`${email.trim().toLowerCase()}:${code.trim()}`).digest("hex");
}
function createSignedEmailOtpToken(params, secret) {
  const nowMs = params.nowMs ?? Date.now();
  const cleanEmail = params.email.trim().toLowerCase();
  const payload = {
    email: cleanEmail,
    codeHash: hashEmailOtpCode(cleanEmail, params.code, secret),
    iat: nowMs,
    exp: nowMs + (params.ttlMs ?? 10 * 60 * 1e3)
  };
  return signTokenPayload(payload, secret);
}
function verifySignedEmailOtpToken(token, email, code, secret, nowMs = Date.now()) {
  const payload = verifyTokenPayload(token, secret, nowMs);
  if (!payload || !payload.email || !payload.codeHash) {
    return false;
  }
  const cleanEmail = email.trim().toLowerCase();
  if (payload.email !== cleanEmail) {
    return false;
  }
  const expectedHash = hashEmailOtpCode(cleanEmail, code, secret);
  const a = Buffer.from(payload.codeHash, "utf8");
  const b = Buffer.from(expectedHash, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
var jwksCache = /* @__PURE__ */ new Map();
var JWKS_CACHE_TTL_MS = 60 * 60 * 1e3;
async function fetchJwksKeys(jwksUrl, fetchImpl, forceRefresh = false) {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  const resp = await fetchImpl(jwksUrl, { headers: { Accept: "application/json" } });
  if (!resp.ok) {
    throw new OrcidUnauthorizedError(`Failed to fetch ORCID JWKS (${resp.status}).`);
  }
  const json = await resp.json();
  const keys = Array.isArray(json?.keys) ? json.keys : [];
  jwksCache.set(jwksUrl, { keys, fetchedAt: Date.now() });
  return keys;
}
async function verifyOrcidIdToken(params) {
  const parts = String(params.idToken || "").split(".");
  if (parts.length !== 3) {
    throw new OrcidUnauthorizedError("Malformed ORCID ID token.");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let claims;
  try {
    header = JSON.parse(base64UrlDecodeToBuffer(headerB64).toString("utf8"));
    claims = JSON.parse(base64UrlDecodeToBuffer(payloadB64).toString("utf8"));
  } catch {
    throw new OrcidUnauthorizedError("Unreadable ORCID ID token payload.");
  }
  if (header.alg !== "RS256") {
    throw new OrcidUnauthorizedError(`Unsupported ORCID ID token algorithm: ${header.alg || "none"}`);
  }
  const fetchImpl = params.fetchImpl || fetch;
  let keys = params.jwksOverride || await fetchJwksKeys(params.jwksUrl, fetchImpl, false);
  const findMatchingKey = (keyList) => {
    if (header.kid) {
      return keyList.find((k) => k.kid === header.kid && k.kty === "RSA");
    }
    const rsaKeys = keyList.filter((k) => k.kty === "RSA" && (!k.use || k.use === "sig"));
    return rsaKeys.length === 1 ? rsaKeys[0] : rsaKeys[0];
  };
  let jwk = findMatchingKey(keys);
  if (!jwk && !params.jwksOverride) {
    keys = await fetchJwksKeys(params.jwksUrl, fetchImpl, true);
    jwk = findMatchingKey(keys);
  }
  if (!jwk) {
    throw new OrcidUnauthorizedError("Matching ORCID signing key not found in JWKS.");
  }
  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signatureBuf = base64UrlDecodeToBuffer(signatureB64);
  const signatureValid = crypto.verify("RSA-SHA256", signingInput, publicKey, signatureBuf);
  if (!signatureValid) {
    throw new OrcidUnauthorizedError("Invalid ORCID ID token signature.");
  }
  const normalizedIss = String(claims.iss || "").replace(/\/$/, "");
  const normalizedExpectedIss = params.expectedIssuer.replace(/\/$/, "");
  if (normalizedIss !== normalizedExpectedIss) {
    throw new OrcidUnauthorizedError(`ORCID ID token issuer mismatch: ${normalizedIss}`);
  }
  const audClaim = claims.aud;
  const audMatches = Array.isArray(audClaim) ? audClaim.includes(params.clientId) : audClaim === params.clientId;
  if (!audMatches) {
    throw new OrcidUnauthorizedError("ORCID ID token audience does not match client ID.");
  }
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1e3);
  const exp = Number(claims.exp);
  if (!Number.isFinite(exp) || exp < nowSec - 60) {
    throw new OrcidUnauthorizedError("ORCID ID token has expired.");
  }
  if (claims.nbf !== void 0 && Number(claims.nbf) > nowSec + 60) {
    throw new OrcidUnauthorizedError("ORCID ID token is not yet valid.");
  }
  if (params.expectedNonce && claims.nonce !== params.expectedNonce) {
    throw new OrcidUnauthorizedError("ORCID ID token nonce mismatch.");
  }
  const subOrcid = normalizeOrcidId(String(claims.sub || ""));
  if (!subOrcid) {
    throw new OrcidUnauthorizedError("ORCID ID token subject is missing or malformed.");
  }
  const givenName = typeof claims.given_name === "string" ? claims.given_name.trim() : void 0;
  const familyName = typeof claims.family_name === "string" ? claims.family_name.trim() : void 0;
  const combinedName = typeof claims.name === "string" && claims.name.trim() || [givenName, familyName].filter(Boolean).join(" ").trim() || subOrcid;
  return {
    orcidId: subOrcid,
    name: combinedName,
    ...givenName ? { givenName } : {},
    ...familyName ? { familyName } : {},
    ...typeof claims.auth_time === "number" ? { authTime: claims.auth_time } : {},
    ...Array.isArray(claims.amr) ? { amr: claims.amr.map(String) } : {},
    verifiedVia: "id_token"
  };
}
async function exchangeOrcidAuthorizationCode(params) {
  const endpoints = getOrcidEndpoints(params.env);
  const fetchImpl = params.fetchImpl || fetch;
  const body = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri
  });
  const resp = await fetchImpl(endpoints.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: body.toString()
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.error) {
    throw new OrcidUnauthorizedError(
      data.error_description || data.error || `ORCID token exchange failed (${resp.status}).`
    );
  }
  return data;
}
async function fetchOrcidUserInfo(params) {
  const endpoints = getOrcidEndpoints(params.env);
  const fetchImpl = params.fetchImpl || fetch;
  try {
    const resp = await fetchImpl(endpoints.userinfoUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${params.accessToken}`
      }
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const orcidId = normalizeOrcidId(String(data.sub || ""));
    if (!orcidId) return null;
    const givenName = typeof data.given_name === "string" ? data.given_name.trim() : void 0;
    const familyName = typeof data.family_name === "string" ? data.family_name.trim() : void 0;
    const name = typeof data.name === "string" && data.name.trim() || [givenName, familyName].filter(Boolean).join(" ").trim() || orcidId;
    return {
      orcidId,
      name,
      ...givenName ? { givenName } : {},
      ...familyName ? { familyName } : {},
      verifiedVia: "userinfo"
    };
  } catch {
    return null;
  }
}
async function verifyAndResolveOrcidIdentity(params) {
  const endpoints = getOrcidEndpoints(params.env);
  const tokenOrcid = normalizeOrcidId(params.tokenData.orcid);
  let verifiedFromIdToken = null;
  if (params.tokenData.id_token) {
    verifiedFromIdToken = await verifyOrcidIdToken({
      idToken: params.tokenData.id_token,
      clientId: params.clientId,
      expectedIssuer: endpoints.issuer,
      expectedNonce: params.expectedNonce,
      jwksUrl: endpoints.jwksUrl,
      jwksOverride: params.jwksOverride,
      fetchImpl: params.fetchImpl
    });
    if (tokenOrcid && verifiedFromIdToken.orcidId !== tokenOrcid) {
      throw new OrcidUnauthorizedError("ORCID ID token subject does not match token response ORCID.");
    }
  }
  let verifiedFromUserInfo = null;
  if (params.tokenData.access_token) {
    verifiedFromUserInfo = await fetchOrcidUserInfo({
      accessToken: params.tokenData.access_token,
      env: params.env,
      fetchImpl: params.fetchImpl
    });
    if (verifiedFromUserInfo && verifiedFromIdToken && verifiedFromUserInfo.orcidId !== verifiedFromIdToken.orcidId) {
      throw new OrcidUnauthorizedError("ORCID UserInfo subject mismatch.");
    }
  }
  const primary = verifiedFromIdToken || verifiedFromUserInfo;
  if (primary) {
    const preferredName = verifiedFromUserInfo?.name && verifiedFromUserInfo.name !== primary.orcidId ? verifiedFromUserInfo.name : primary.name !== primary.orcidId ? primary.name : (params.tokenData.name || "").trim() || primary.orcidId;
    return {
      ...primary,
      name: preferredName
    };
  }
  if (!tokenOrcid) {
    throw new OrcidUnauthorizedError("ORCID response did not contain a verified ORCID iD.");
  }
  return {
    orcidId: tokenOrcid,
    name: (params.tokenData.name || "").trim() || tokenOrcid,
    verifiedVia: "token_response"
  };
}
function toFirestoreValue(val) {
  if (val === null || val === void 0) return { nullValue: null };
  if (typeof val === "string") return { stringValue: val };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== void 0) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}
function fromFirestoreFields(fields) {
  const out = {};
  if (!fields) return out;
  for (const [key, val] of Object.entries(fields)) {
    out[key] = decodeFirestoreValue(val);
  }
  return out;
}
function decodeFirestoreValue(val) {
  if (!val) return void 0;
  if ("stringValue" in val) return val.stringValue;
  if ("timestampValue" in val) return val.timestampValue;
  if ("booleanValue" in val) return val.booleanValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return val.doubleValue;
  if ("nullValue" in val) return null;
  if ("mapValue" in val) return fromFirestoreFields(val.mapValue?.fields);
  if ("arrayValue" in val) {
    return Array.isArray(val.arrayValue?.values) ? val.arrayValue.values.map((item) => decodeFirestoreValue(item)) : [];
  }
  return void 0;
}
function createInMemoryAccountMirror() {
  const orcidIndex = /* @__PURE__ */ new Map();
  const users = /* @__PURE__ */ new Map();
  const scholarClaims = /* @__PURE__ */ new Map();
  return {
    getOrcidIndex(orcidId) {
      return orcidIndex.get(orcidId) || null;
    },
    setOrcidIndex(entry) {
      orcidIndex.set(entry.orcidId, { ...entry });
    },
    deleteOrcidIndex(orcidId) {
      orcidIndex.delete(orcidId);
    },
    getUser(uid) {
      const found = users.get(uid);
      return found ? { ...found } : null;
    },
    setUser(user) {
      users.set(user.uid, { ...user });
    },
    deleteUser(uid) {
      users.delete(uid);
    },
    findUidByOrcidInUsers(orcidId) {
      for (const user of users.values()) {
        if (user.orcidId === orcidId) return user.uid;
      }
      return null;
    },
    getScholarClaim(scholarUserId) {
      const found = scholarClaims.get(scholarUserId);
      return found ? { ...found } : null;
    },
    setScholarClaim(claim) {
      scholarClaims.set(claim.scholarUserId, { ...claim });
    },
    deleteScholarClaim(scholarUserId) {
      scholarClaims.delete(scholarUserId);
    }
  };
}
function docFieldsToResearcher(uidFallback, raw) {
  const providerRaw = String(raw.provider || "orcid");
  const provider = providerRaw === "google" || providerRaw === "email" ? providerRaw : "orcid";
  const orcidId = normalizeOrcidId(typeof raw.orcidId === "string" ? raw.orcidId : void 0) || void 0;
  const displayName = String(raw.name || raw.displayName || "").trim() || orcidId || uidFallback;
  const emailOrId = String(raw.emailOrId || raw.email || orcidId || uidFallback).trim();
  return {
    uid: String(raw.uid || uidFallback),
    name: displayName,
    emailOrId,
    ...typeof raw.photoURL === "string" && raw.photoURL ? { photoURL: raw.photoURL } : {},
    ...typeof raw.scholarUrl === "string" && raw.scholarUrl ? { scholarUrl: raw.scholarUrl } : {},
    ...typeof raw.scholarUserId === "string" && raw.scholarUserId ? { scholarUserId: raw.scholarUserId } : {},
    ...orcidId ? { orcidId } : {},
    verified: raw.verified !== void 0 ? Boolean(raw.verified) : Boolean(orcidId),
    provider,
    ...typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {},
    ...typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {},
    ...typeof raw.lastLoginAt === "string" ? { lastLoginAt: raw.lastLoginAt } : {}
  };
}
function researcherToFirestoreUserDoc(user) {
  const safeName = (user.name || user.orcidId || user.uid).trim().slice(0, 160);
  const safeScholarId = user.scholarUserId && /^[a-zA-Z0-9_-]{1,64}$/.test(user.scholarUserId.trim()) ? user.scholarUserId.trim() : "";
  return {
    uid: user.uid,
    name: safeName,
    displayName: safeName,
    email: user.provider === "orcid" ? "" : (user.emailOrId || "").slice(0, 320),
    emailOrId: (user.emailOrId || user.orcidId || user.uid).slice(0, 320),
    photoURL: (user.photoURL || "").slice(0, 15e4),
    scholarUrl: (user.scholarUrl || "").slice(0, 500),
    scholarUserId: safeScholarId,
    orcidId: user.orcidId || "",
    verified: Boolean(user.verified),
    provider: user.provider,
    createdAt: user.createdAt || (/* @__PURE__ */ new Date()).toISOString(),
    updatedAt: user.updatedAt || (/* @__PURE__ */ new Date()).toISOString(),
    lastLoginAt: user.lastLoginAt || (/* @__PURE__ */ new Date()).toISOString()
  };
}
var OrcidAccountStore = class {
  constructor(options) {
    this.firestoreDocBase = options.firestoreDocBase.replace(/\/$/, "");
    this.getBridgeToken = options.getBridgeToken;
    this.mirror = options.mirror || createInMemoryAccountMirror();
    this.fetchImpl = options.fetchImpl || fetch;
    this.onPersistMirror = options.onPersistMirror;
  }
  get firestoreRootDocumentPath() {
    const marker = "/v1/";
    const idx = this.firestoreDocBase.indexOf(marker);
    return idx >= 0 ? this.firestoreDocBase.slice(idx + marker.length) : "";
  }
  async getDoc(collection, docId) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return "UNAVAILABLE";
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      if (resp.status === 404) return null;
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        console.warn(`[OrcidStore] Firestore GET ${collection}/${docId} failed (${resp.status}):`, body.slice(0, 200));
        return "UNAVAILABLE";
      }
      const doc = await resp.json();
      return fromFirestoreFields(doc.fields);
    } catch (err) {
      console.warn(`[OrcidStore] Firestore GET ${collection}/${docId} error:`, err);
      return "UNAVAILABLE";
    }
  }
  async upsertDoc(collection, docId, data) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const fields = {};
      for (const [k, v] of Object.entries(data)) {
        if (v !== void 0) fields[k] = toFirestoreValue(v);
      }
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ fields })
        }
      );
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        console.warn(`[OrcidStore] Firestore PATCH ${collection}/${docId} failed (${resp.status}):`, body.slice(0, 200));
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[OrcidStore] Firestore PATCH ${collection}/${docId} error:`, err);
      return false;
    }
  }
  async deleteDoc(collection, docId) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/${encodeURIComponent(collection)}/${encodeURIComponent(docId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      if (resp.status === 404) return true;
      if (!resp.ok) {
        const body = await resp.text().catch(() => "");
        console.warn(`[OrcidStore] Firestore DELETE ${collection}/${docId} failed (${resp.status}):`, body.slice(0, 200));
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[OrcidStore] Firestore DELETE ${collection}/${docId} error:`, err);
      return false;
    }
  }
  /**
   * Atomically creates `/orcidAccounts/{orcidId}` with precondition `exists: false`
   * and writes the corresponding `/users/{uid}` profile in the same Firestore commit.
   */
  async atomicCreateOrcidBinding(orcidId, indexData, userData) {
    try {
      const token = await this.getBridgeToken();
      if (!token || !this.firestoreRootDocumentPath) return "UNAVAILABLE";
      const toFields = (obj) => {
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v !== void 0) out[k] = toFirestoreValue(v);
        }
        return out;
      };
      const commitUrl = `${this.firestoreDocBase}:commit`;
      const resp = await this.fetchImpl(commitUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          writes: [
            {
              update: {
                name: `${this.firestoreRootDocumentPath}/orcidAccounts/${orcidId}`,
                fields: toFields(indexData)
              },
              currentDocument: { exists: false }
            },
            {
              update: {
                name: `${this.firestoreRootDocumentPath}/users/${String(userData.uid)}`,
                fields: toFields(userData)
              }
            }
          ]
        })
      });
      if (resp.ok) return "OK";
      const errText = await resp.text().catch(() => "");
      if (resp.status === 409 || errText.includes("ALREADY_EXISTS") || errText.includes("already exists")) {
        return "ALREADY_EXISTS";
      }
      console.warn(`[OrcidStore] Firestore atomic commit failed (${resp.status}):`, errText.slice(0, 250));
      return "UNAVAILABLE";
    } catch (err) {
      console.warn("[OrcidStore] Firestore atomic commit error:", err);
      return "UNAVAILABLE";
    }
  }
  /**
   * Authenticates an existing account bound to `orcidId` or creates a brand new one,
   * strictly enforcing that one ORCID iD maps to at most one ScholarLens account.
   */
  async authenticateOrRegisterOrcidUser(params) {
    const canonicalOrcid = normalizeOrcidId(params.orcidId);
    if (!canonicalOrcid) {
      throw new OrcidValidationError("Invalid ORCID iD received from provider.");
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const linkToUid = params.linkToUid?.trim() || void 0;
    const cleanScholarUserId = params.scholarUserId?.trim() || void 0;
    const cleanScholarUrl = params.scholarUrl?.trim() || void 0;
    const cleanPhotoURL = params.photoURL?.trim() || void 0;
    const remoteIndex = await this.getDoc("orcidAccounts", canonicalOrcid);
    let existingUid = null;
    if (remoteIndex && remoteIndex !== "UNAVAILABLE" && typeof remoteIndex.uid === "string") {
      existingUid = remoteIndex.uid;
    } else if (remoteIndex === null) {
      this.mirror.deleteOrcidIndex(canonicalOrcid);
    } else if (remoteIndex === "UNAVAILABLE") {
      const mirrorIndex = this.mirror.getOrcidIndex(canonicalOrcid);
      if (mirrorIndex?.uid) {
        existingUid = mirrorIndex.uid;
      } else {
        existingUid = this.mirror.findUidByOrcidInUsers(canonicalOrcid);
      }
    }
    if (existingUid) {
      if (linkToUid && linkToUid !== existingUid) {
        throw new OrcidConflictError(
          `ORCID iD ${canonicalOrcid} is already associated with another ScholarLens account.`
        );
      }
      const remoteUser = await this.getDoc("users", existingUid);
      const baseUser = remoteUser && remoteUser !== "UNAVAILABLE" ? docFieldsToResearcher(existingUid, remoteUser) : (remoteUser === "UNAVAILABLE" ? this.mirror.getUser(existingUid) : null) || {
        uid: existingUid,
        name: params.verifiedName || canonicalOrcid,
        emailOrId: canonicalOrcid,
        orcidId: canonicalOrcid,
        verified: true,
        provider: "orcid",
        createdAt: nowIso
      };
      const updatedUser = {
        ...baseUser,
        uid: existingUid,
        name: baseUser.name && baseUser.name !== canonicalOrcid ? baseUser.name : params.verifiedName || canonicalOrcid,
        emailOrId: baseUser.emailOrId || canonicalOrcid,
        ...baseUser.photoURL ? { photoURL: baseUser.photoURL } : cleanPhotoURL ? { photoURL: cleanPhotoURL } : {},
        ...cleanScholarUrl ? { scholarUrl: cleanScholarUrl } : baseUser.scholarUrl ? { scholarUrl: baseUser.scholarUrl } : {},
        ...cleanScholarUserId ? { scholarUserId: cleanScholarUserId } : baseUser.scholarUserId ? { scholarUserId: baseUser.scholarUserId } : {},
        orcidId: canonicalOrcid,
        verified: true,
        updatedAt: nowIso,
        lastLoginAt: nowIso
      };
      await this.upsertDoc("users", existingUid, researcherToFirestoreUserDoc(updatedUser));
      this.mirror.setOrcidIndex({
        orcidId: canonicalOrcid,
        uid: existingUid,
        name: updatedUser.name,
        createdAt: updatedUser.createdAt || nowIso,
        updatedAt: nowIso
      });
      this.mirror.setUser(updatedUser);
      this.onPersistMirror?.();
      return { user: updatedUser, isNewAccount: false };
    }
    if (linkToUid) {
      const targetRemote = await this.getDoc("users", linkToUid);
      const targetLocal = this.mirror.getUser(linkToUid);
      const existingTargetUser = targetRemote && targetRemote !== "UNAVAILABLE" ? docFieldsToResearcher(linkToUid, targetRemote) : targetLocal;
      if (existingTargetUser?.orcidId && existingTargetUser.orcidId !== canonicalOrcid) {
        throw new OrcidConflictError(
          `This account is already linked to ORCID iD ${existingTargetUser.orcidId}.`
        );
      }
    }
    const targetUid = linkToUid || orcidIdToUid(canonicalOrcid);
    let existingProfile = null;
    if (linkToUid) {
      const remoteExisting = await this.getDoc("users", linkToUid);
      existingProfile = remoteExisting && remoteExisting !== "UNAVAILABLE" ? docFieldsToResearcher(linkToUid, remoteExisting) : this.mirror.getUser(linkToUid);
    }
    const newUser = {
      uid: targetUid,
      name: existingProfile?.name || params.verifiedName && params.verifiedName.trim() || canonicalOrcid,
      emailOrId: existingProfile?.emailOrId || canonicalOrcid,
      ...cleanPhotoURL || existingProfile?.photoURL ? { photoURL: cleanPhotoURL || existingProfile?.photoURL } : {},
      ...cleanScholarUrl || existingProfile?.scholarUrl ? { scholarUrl: cleanScholarUrl || existingProfile?.scholarUrl } : {},
      ...cleanScholarUserId || existingProfile?.scholarUserId ? { scholarUserId: cleanScholarUserId || existingProfile?.scholarUserId } : {},
      orcidId: canonicalOrcid,
      verified: true,
      provider: existingProfile?.provider || "orcid",
      createdAt: existingProfile?.createdAt || nowIso,
      updatedAt: nowIso,
      lastLoginAt: nowIso
    };
    const indexDoc = {
      orcidId: canonicalOrcid,
      uid: targetUid,
      name: newUser.name,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const commitStatus = await this.atomicCreateOrcidBinding(
      canonicalOrcid,
      indexDoc,
      researcherToFirestoreUserDoc(newUser)
    );
    if (commitStatus === "ALREADY_EXISTS") {
      const winnerIndex = await this.getDoc("orcidAccounts", canonicalOrcid);
      const winnerUid = winnerIndex && winnerIndex !== "UNAVAILABLE" && typeof winnerIndex.uid === "string" ? winnerIndex.uid : null;
      if (linkToUid && winnerUid !== linkToUid) {
        throw new OrcidConflictError(
          `ORCID iD ${canonicalOrcid} is already associated with another ScholarLens account.`
        );
      }
      if (winnerUid) {
        const winnerUser = await this.getUserByUid(winnerUid);
        if (winnerUser) {
          return { user: winnerUser, isNewAccount: false };
        }
      }
      throw new OrcidConflictError(
        `ORCID iD ${canonicalOrcid} is already associated with another ScholarLens account.`
      );
    }
    if (commitStatus === "UNAVAILABLE") {
      const mirrorExisting = this.mirror.getOrcidIndex(canonicalOrcid)?.uid || this.mirror.findUidByOrcidInUsers(canonicalOrcid);
      if (mirrorExisting && mirrorExisting !== targetUid) {
        throw new OrcidConflictError(
          `ORCID iD ${canonicalOrcid} is already associated with another ScholarLens account.`
        );
      }
    }
    this.mirror.setOrcidIndex(indexDoc);
    this.mirror.setUser(newUser);
    this.onPersistMirror?.();
    return { user: newUser, isNewAccount: !linkToUid };
  }
  async getUserLookupResult(uid) {
    if (!uid) return { status: "NOT_FOUND" };
    const remote = await this.getDoc("users", uid);
    if (remote && remote !== "UNAVAILABLE") {
      const record = docFieldsToResearcher(uid, remote);
      this.mirror.setUser(record);
      return { status: "FOUND", user: record };
    }
    if (remote === "UNAVAILABLE") {
      const mirrored = this.mirror.getUser(uid);
      return mirrored ? { status: "FOUND", user: mirrored } : { status: "UNAVAILABLE" };
    }
    this.mirror.deleteUser(uid);
    return { status: "NOT_FOUND" };
  }
  async getUserByUid(uid) {
    const result = await this.getUserLookupResult(uid);
    return result.status === "FOUND" ? result.user : null;
  }
  async updateUserProfile(uid, updates, fallbackUser) {
    const lookup = await this.getUserLookupResult(uid);
    const existing = lookup.status === "FOUND" ? lookup.user : lookup.status === "UNAVAILABLE" && fallbackUser?.uid === uid ? fallbackUser : null;
    if (!existing) return null;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const nextUser = {
      ...existing,
      ...updates.name !== void 0 && updates.name.trim() ? { name: updates.name.trim() } : {},
      ...updates.photoURL !== void 0 ? { photoURL: updates.photoURL.trim() } : {},
      ...updates.scholarUrl !== void 0 ? { scholarUrl: updates.scholarUrl.trim() } : {},
      ...updates.scholarUserId !== void 0 ? { scholarUserId: updates.scholarUserId.trim() } : {},
      updatedAt: nowIso
    };
    await this.upsertDoc("users", uid, researcherToFirestoreUserDoc(nextUser));
    this.mirror.setUser(nextUser);
    this.onPersistMirror?.();
    return nextUser;
  }
  async upsertAuthenticatedUser(user) {
    const existingLookup = await this.getUserLookupResult(user.uid);
    const existingUser = existingLookup.status === "FOUND" ? existingLookup.user : null;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const merged = {
      ...existingUser,
      ...user,
      uid: user.uid,
      name: user.name?.trim() || existingUser?.name || user.emailOrId || "Researcher",
      emailOrId: user.emailOrId || existingUser?.emailOrId || user.uid,
      photoURL: user.photoURL || existingUser?.photoURL || "",
      scholarUrl: user.scholarUrl || existingUser?.scholarUrl || "",
      scholarUserId: user.scholarUserId || existingUser?.scholarUserId || "",
      verified: user.verified !== void 0 ? user.verified : Boolean(existingUser?.verified),
      provider: user.provider || existingUser?.provider || "email",
      createdAt: existingUser?.createdAt || user.createdAt || nowIso,
      updatedAt: nowIso,
      lastLoginAt: nowIso
    };
    await this.upsertDoc("users", merged.uid, researcherToFirestoreUserDoc(merged));
    this.mirror.setUser(merged);
    this.onPersistMirror?.();
    return merged;
  }
  async getScholarClaim(scholarUserId) {
    const cleanId = scholarUserId.trim();
    if (!cleanId) return null;
    const remote = await this.getDoc("scholarClaims", cleanId);
    if (remote && remote !== "UNAVAILABLE" && typeof remote.orcidId === "string") {
      const claim = {
        scholarUserId: String(remote.scholarUserId || cleanId),
        orcidId: String(remote.orcidId),
        claimedByUid: String(remote.claimedByUid || ""),
        researcherName: String(remote.researcherName || ""),
        ...typeof remote.scholarUrl === "string" && remote.scholarUrl ? { scholarUrl: remote.scholarUrl } : {},
        createdAt: String(remote.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
        updatedAt: String(remote.updatedAt || remote.createdAt || (/* @__PURE__ */ new Date()).toISOString())
      };
      this.mirror.setScholarClaim?.(claim);
      return claim;
    }
    if (remote === null) {
      this.mirror.deleteScholarClaim?.(cleanId);
      return null;
    }
    return this.mirror.getScholarClaim?.(cleanId) || null;
  }
  async upsertScholarClaim(params) {
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const cleanScholarId = params.scholarUserId.trim();
    const claim = {
      scholarUserId: cleanScholarId,
      orcidId: params.orcidId.trim(),
      claimedByUid: params.claimedByUid.trim(),
      researcherName: params.researcherName.trim() || params.orcidId.trim(),
      ...params.scholarUrl?.trim() ? { scholarUrl: params.scholarUrl.trim() } : {},
      createdAt: params.createdAt || nowIso,
      updatedAt: nowIso
    };
    await this.upsertDoc("scholarClaims", cleanScholarId, { ...claim });
    this.mirror.setScholarClaim?.(claim);
    this.onPersistMirror?.();
    return claim;
  }
  async deleteScholarClaim(scholarUserId) {
    const cleanId = scholarUserId.trim();
    if (!cleanId) return;
    await this.deleteDoc("scholarClaims", cleanId);
    this.mirror.deleteScholarClaim?.(cleanId);
    this.onPersistMirror?.();
  }
  async deleteUserAccount(uid) {
    const existing = await this.getUserByUid(uid);
    const orcidId = existing?.orcidId ? normalizeOrcidId(existing.orcidId) : null;
    if (orcidId) {
      const remoteIndex = await this.getDoc("orcidAccounts", orcidId);
      const localIndex = this.mirror.getOrcidIndex(orcidId);
      const ownerUid = (remoteIndex && remoteIndex !== "UNAVAILABLE" && typeof remoteIndex.uid === "string" ? remoteIndex.uid : null) || localIndex?.uid;
      if (!ownerUid || ownerUid === uid) {
        await this.deleteDoc("orcidAccounts", orcidId);
        this.mirror.deleteOrcidIndex(orcidId);
      }
    }
    if (existing?.scholarUserId) {
      const claim = await this.getScholarClaim(existing.scholarUserId);
      if (!claim || claim.claimedByUid === uid || orcidId && claim.orcidId === orcidId) {
        await this.deleteDoc("scholarClaims", existing.scholarUserId);
        this.mirror.deleteScholarClaim?.(existing.scholarUserId);
      }
    }
    await this.deleteDoc("users", uid);
    this.mirror.deleteUser(uid);
    this.onPersistMirror?.();
    return true;
  }
};

// src/server/socialStore.ts
import crypto2 from "crypto";
import fs from "fs";
import path from "path";
function canonicalPairId(uidA, uidB) {
  const cleanA = String(uidA || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  const cleanB = String(uidB || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  return [cleanA, cleanB].sort().join("__");
}
function sanitizePostId(rawId) {
  return String(rawId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
}
var SocialValidationError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
    this.name = "SocialValidationError";
  }
};
var SocialForbiddenError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 403;
    this.name = "SocialForbiddenError";
  }
};
var SocialNotFoundError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 404;
    this.name = "SocialNotFoundError";
  }
};
function parseFirestoreString(field) {
  return typeof field?.stringValue === "string" ? field.stringValue : "";
}
function parseFirestoreBoolean(field) {
  return typeof field?.booleanValue === "boolean" ? field.booleanValue : false;
}
function isAllowedImageInput(url) {
  const clean = String(url || "").trim();
  if (!clean || clean.length > 36e4) return false;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(clean)) {
    return true;
  }
  return /^https?:\/\/.+/i.test(clean) && clean.length <= 2e3;
}
function isAllowedVideoInput(url) {
  const clean = String(url || "").trim();
  if (!clean) return { valid: false, kind: "external" };
  if (/^data:video\/(mp4|webm|ogg);base64,[A-Za-z0-9+/=]+$/i.test(clean)) {
    return { valid: clean.length <= 75e4, kind: "upload" };
  }
  if (/^https?:\/\/.+/i.test(clean) && clean.length <= 2e3) {
    return { valid: true, kind: "external" };
  }
  return { valid: false, kind: "external" };
}
var SocialNetworkStore = class {
  constructor(options) {
    this.mirror = {
      connections: [],
      threadsIndex: {},
      threads: {},
      postsOrder: [],
      posts: {},
      worksDigests: {}
    };
    this.firestoreDocBase = options.firestoreDocBase.replace(/\/$/, "");
    this.getBridgeToken = options.getBridgeToken;
    this.fetchImpl = options.fetchImpl || fetch;
    this.mirrorFilePath = options.mirrorFilePath;
    this.fallbackUsersProvider = options.fallbackUsersProvider;
    this.loadMirrorFromDisk();
  }
  loadMirrorFromDisk() {
    if (!this.mirrorFilePath) return;
    try {
      if (fs.existsSync(this.mirrorFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.mirrorFilePath, "utf8"));
        this.mirror = {
          connections: Array.isArray(parsed?.connections) ? parsed.connections : [],
          threadsIndex: parsed?.threadsIndex && typeof parsed.threadsIndex === "object" ? parsed.threadsIndex : {},
          threads: parsed?.threads && typeof parsed.threads === "object" ? parsed.threads : {},
          postsOrder: Array.isArray(parsed?.postsOrder) ? parsed.postsOrder : [],
          posts: parsed?.posts && typeof parsed.posts === "object" ? parsed.posts : {},
          worksDigests: parsed?.worksDigests && typeof parsed.worksDigests === "object" ? parsed.worksDigests : {}
        };
      }
    } catch {
    }
  }
  persistMirrorToDisk() {
    if (!this.mirrorFilePath) return;
    try {
      const dir = path.dirname(this.mirrorFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.mirrorFilePath, JSON.stringify(this.mirror, null, 2), "utf8");
    } catch {
    }
  }
  async readJsonDoc(docKey) {
    try {
      const token = await this.getBridgeToken();
      if (!token || !this.firestoreDocBase) return "UNAVAILABLE";
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/appConfig/${encodeURIComponent(docKey)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(4e3)
        }
      );
      if (resp.status === 404) return null;
      if (!resp.ok) return "UNAVAILABLE";
      const data = await resp.json();
      const rawJson = parseFirestoreString(data?.fields?.payloadJson);
      if (!rawJson) return null;
      return JSON.parse(rawJson);
    } catch {
      return "UNAVAILABLE";
    }
  }
  async writeJsonDoc(docKey, payload) {
    const serialized = JSON.stringify(payload);
    if (serialized.length > 9e5) {
      throw new SocialValidationError(
        "Attachment payload exceeds storage size limit. Please use smaller compressed images or a video link."
      );
    }
    try {
      const token = await this.getBridgeToken();
      if (!token || !this.firestoreDocBase) return false;
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/appConfig/${encodeURIComponent(docKey)}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            fields: {
              key: { stringValue: docKey },
              payloadJson: { stringValue: serialized },
              updatedAtMs: { integerValue: String(Date.now()) }
            }
          }),
          signal: AbortSignal.timeout(4500)
        }
      );
      return resp.ok;
    } catch {
      return false;
    }
  }
  async deleteJsonDoc(docKey) {
    try {
      const token = await this.getBridgeToken();
      if (!token || !this.firestoreDocBase) return false;
      const resp = await this.fetchImpl(
        `${this.firestoreDocBase}/appConfig/${encodeURIComponent(docKey)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(4e3)
        }
      );
      return resp.ok || resp.status === 404;
    } catch {
      return false;
    }
  }
  /**
   * Lists sanitized researcher profiles registered on ScholarLens from Firestore `users` + fallback mirror.
   */
  async listRegisteredResearchers() {
    const byUid = /* @__PURE__ */ new Map();
    const fallbackUsers = this.fallbackUsersProvider?.() || [];
    for (const u of fallbackUsers) {
      if (!u.uid) continue;
      byUid.set(u.uid, { ...u });
    }
    try {
      const token = await this.getBridgeToken();
      if (token && this.firestoreDocBase) {
        const resp = await this.fetchImpl(
          `${this.firestoreDocBase}:runQuery`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: "users" }],
                limit: 120
              }
            }),
            signal: AbortSignal.timeout(4500)
          }
        );
        if (resp.ok) {
          const rows = await resp.json();
          for (const row of Array.isArray(rows) ? rows : []) {
            const docItem = row?.document;
            const fields = docItem?.fields;
            if (!fields) continue;
            const docUid = parseFirestoreString(fields.uid) || String(docItem?.name || "").split("/").pop() || "";
            if (!docUid) continue;
            const name = parseFirestoreString(fields.name) || parseFirestoreString(fields.displayName) || parseFirestoreString(fields.orcidId) || "Researcher";
            const photoURL = parseFirestoreString(fields.photoURL) || void 0;
            const scholarUrl = parseFirestoreString(fields.scholarUrl) || void 0;
            const scholarUserId = parseFirestoreString(fields.scholarUserId) || void 0;
            const orcidId = parseFirestoreString(fields.orcidId) || void 0;
            const verified = parseFirestoreBoolean(fields.verified) || Boolean(orcidId);
            byUid.set(docUid, {
              uid: docUid,
              name,
              ...photoURL ? { photoURL } : {},
              ...scholarUrl ? { scholarUrl } : {},
              ...scholarUserId ? { scholarUserId } : {},
              ...orcidId ? { orcidId } : {},
              verified
            });
          }
        }
      }
    } catch {
    }
    return Array.from(byUid.values()).sort((a, b) => a.name.localeCompare(b.name));
  }
  async loadConnections() {
    const remote = await this.readJsonDoc("social_connections");
    if (remote && remote !== "UNAVAILABLE" && Array.isArray(remote.edges)) {
      this.mirror.connections = remote.edges;
      return remote.edges;
    }
    if (remote === null) {
      this.mirror.connections = [];
      return [];
    }
    return this.mirror.connections;
  }
  async saveConnections(edges) {
    this.mirror.connections = edges;
    this.persistMirrorToDisk();
    await this.writeJsonDoc("social_connections", { edges });
  }
  async getConnectionsOverview(currentUid) {
    const edges = await this.loadConnections();
    const acceptedUids = [];
    const incomingRequests = [];
    const outgoingRequests = [];
    const statusByUid = {};
    for (const edge of edges) {
      if (edge.requesterUid !== currentUid && edge.recipientUid !== currentUid) {
        continue;
      }
      const otherUid = edge.requesterUid === currentUid ? edge.recipientUid : edge.requesterUid;
      if (edge.status === "accepted") {
        acceptedUids.push(otherUid);
        statusByUid[otherUid] = "connected";
      } else if (edge.recipientUid === currentUid) {
        incomingRequests.push(edge);
        statusByUid[otherUid] = "pending_received";
      } else {
        outgoingRequests.push(edge);
        statusByUid[otherUid] = "pending_sent";
      }
    }
    return { acceptedUids, incomingRequests, outgoingRequests, statusByUid };
  }
  async sendConnectionRequest(fromUid, toUid, note) {
    const cleanFrom = String(fromUid || "").trim();
    const cleanTo = String(toUid || "").trim();
    if (!cleanFrom || !cleanTo) {
      throw new SocialValidationError("Both sender and recipient identifiers are required.");
    }
    if (cleanFrom === cleanTo) {
      throw new SocialValidationError("You cannot send a connection request to yourself.");
    }
    const pairId = canonicalPairId(cleanFrom, cleanTo);
    const edges = await this.loadConnections();
    const existingIdx = edges.findIndex((e) => e.id === pairId);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (existingIdx >= 0) {
      const existing = edges[existingIdx];
      if (existing.status === "accepted") {
        return { status: "connected", edge: existing };
      }
      if (existing.requesterUid === cleanTo && existing.recipientUid === cleanFrom) {
        const updated = {
          ...existing,
          status: "accepted",
          updatedAt: nowIso
        };
        edges[existingIdx] = updated;
        await this.saveConnections(edges);
        return { status: "connected", edge: updated };
      }
      return { status: "pending_sent", edge: existing };
    }
    const created = {
      id: pairId,
      requesterUid: cleanFrom,
      recipientUid: cleanTo,
      status: "pending",
      ...note && note.trim() ? { note: note.trim().slice(0, 280) } : {},
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const next = [...edges, created];
    await this.saveConnections(next);
    return { status: "pending_sent", edge: created };
  }
  async respondConnectionRequest(currentUid, requesterUid, action) {
    const pairId = canonicalPairId(currentUid, requesterUid);
    const edges = await this.loadConnections();
    const idx = edges.findIndex((e) => e.id === pairId);
    if (idx < 0) {
      throw new SocialNotFoundError("Connection invitation was not found.");
    }
    const edge = edges[idx];
    if (edge.status === "pending" && edge.recipientUid !== currentUid) {
      throw new SocialForbiddenError("Only the recipient can respond to a connection invitation.");
    }
    if (action === "accept") {
      edges[idx] = {
        ...edge,
        status: "accepted",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await this.saveConnections(edges);
      return { status: "connected" };
    }
    const filtered = edges.filter((e) => e.id !== pairId);
    await this.saveConnections(filtered);
    return { status: "none" };
  }
  async removeConnection(currentUid, otherUid) {
    const pairId = canonicalPairId(currentUid, otherUid);
    const edges = await this.loadConnections();
    const next = edges.filter((e) => e.id !== pairId);
    if (next.length !== edges.length) {
      await this.saveConnections(next);
    }
    return { status: "none" };
  }
  async loadThreadsIndex() {
    const remote = await this.readJsonDoc(
      "social_threads_index"
    );
    if (remote && remote !== "UNAVAILABLE" && remote.threads) {
      this.mirror.threadsIndex = remote.threads;
      return remote.threads;
    }
    if (remote === null) {
      this.mirror.threadsIndex = {};
      return {};
    }
    return this.mirror.threadsIndex;
  }
  async saveThreadsIndex(threads) {
    this.mirror.threadsIndex = threads;
    this.persistMirrorToDisk();
    await this.writeJsonDoc("social_threads_index", { threads });
  }
  async loadThreadMessages(threadId) {
    const remote = await this.readJsonDoc(
      `social_thread_${threadId}`
    );
    if (remote && remote !== "UNAVAILABLE" && Array.isArray(remote.messages)) {
      this.mirror.threads[threadId] = remote.messages;
      return remote.messages;
    }
    if (remote === null) {
      this.mirror.threads[threadId] = [];
      return [];
    }
    return this.mirror.threads[threadId] || [];
  }
  async saveThreadMessages(threadId, messages) {
    const trimmed = messages.slice(-250);
    this.mirror.threads[threadId] = trimmed;
    this.persistMirrorToDisk();
    await this.writeJsonDoc(`social_thread_${threadId}`, { messages: trimmed });
  }
  async listConversationsForUser(currentUid) {
    const index = await this.loadThreadsIndex();
    return Object.values(index).filter((t) => Array.isArray(t.participants) && t.participants.includes(currentUid)).sort((a, b) => String(b.lastMessageAt).localeCompare(String(a.lastMessageAt)));
  }
  async getThreadWithUser(currentUid, partnerUid) {
    const threadId = canonicalPairId(currentUid, partnerUid);
    const [index, messages] = await Promise.all([
      this.loadThreadsIndex(),
      this.loadThreadMessages(threadId)
    ]);
    const summary = index[threadId] || {
      threadId,
      participants: [currentUid, partnerUid].sort(),
      lastMessageText: "",
      lastMessageAt: "",
      lastSenderUid: "",
      unreadBy: {}
    };
    if (summary.unreadBy?.[currentUid]) {
      summary.unreadBy = { ...summary.unreadBy, [currentUid]: 0 };
      index[threadId] = summary;
      await this.saveThreadsIndex(index);
    }
    return {
      ...summary,
      messages
    };
  }
  async sendMessage(senderUid, recipientUid, rawText) {
    const cleanSender = String(senderUid || "").trim();
    const cleanRecipient = String(recipientUid || "").trim();
    const cleanText = String(rawText || "").trim();
    if (!cleanSender || !cleanRecipient) {
      throw new SocialValidationError("Sender and recipient are required.");
    }
    if (cleanSender === cleanRecipient) {
      throw new SocialValidationError("You cannot send direct messages to yourself.");
    }
    if (!cleanText) {
      throw new SocialValidationError("Message cannot be empty.");
    }
    if (cleanText.length > 4e3) {
      throw new SocialValidationError("Message exceeds maximum length of 4,000 characters.");
    }
    const threadId = canonicalPairId(cleanSender, cleanRecipient);
    const [index, existingMessages] = await Promise.all([
      this.loadThreadsIndex(),
      this.loadThreadMessages(threadId)
    ]);
    const msg = {
      id: `msg_${Date.now()}_${crypto2.randomBytes(4).toString("hex")}`,
      senderUid: cleanSender,
      recipientUid: cleanRecipient,
      text: cleanText,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    const nextMessages = [...existingMessages, msg];
    await this.saveThreadMessages(threadId, nextMessages);
    const prevUnread = Number(index[threadId]?.unreadBy?.[cleanRecipient] || 0);
    index[threadId] = {
      threadId,
      participants: [cleanSender, cleanRecipient].sort(),
      lastMessageText: cleanText.slice(0, 140),
      lastMessageAt: msg.createdAt,
      lastSenderUid: cleanSender,
      unreadBy: {
        ...index[threadId]?.unreadBy || {},
        [cleanSender]: 0,
        [cleanRecipient]: prevUnread + 1
      }
    };
    await this.saveThreadsIndex(index);
    return msg;
  }
  async loadPostsOrder() {
    const remote = await this.readJsonDoc("social_posts_index");
    if (remote && remote !== "UNAVAILABLE" && Array.isArray(remote.order)) {
      this.mirror.postsOrder = remote.order;
      return remote.order;
    }
    if (remote === null) {
      this.mirror.postsOrder = [];
      return [];
    }
    return this.mirror.postsOrder;
  }
  async savePostsOrder(order) {
    const trimmed = order.slice(0, 120);
    this.mirror.postsOrder = trimmed;
    this.persistMirrorToDisk();
    await this.writeJsonDoc("social_posts_index", { order: trimmed });
  }
  async loadPostDoc(postId) {
    const cleanId = sanitizePostId(postId);
    if (!cleanId) return null;
    const remote = await this.readJsonDoc(`social_post_${cleanId}`);
    if (remote && remote !== "UNAVAILABLE" && remote.id) {
      this.mirror.posts[cleanId] = remote;
      return remote;
    }
    if (remote === null) return null;
    return this.mirror.posts[cleanId] || null;
  }
  async savePostDoc(post) {
    this.mirror.posts[post.id] = post;
    this.persistMirrorToDisk();
    await this.writeJsonDoc(`social_post_${post.id}`, post);
  }
  async createPost(authorUid, input) {
    const caption = String(input.caption || "").trim().slice(0, 4e3);
    const images = [];
    for (const rawImg of Array.isArray(input.images) ? input.images : []) {
      const cleanImg = String(rawImg || "").trim();
      if (!cleanImg) continue;
      if (!isAllowedImageInput(cleanImg)) {
        throw new SocialValidationError(
          "Each image must be a valid HTTP(S) URL or compressed JPEG/PNG/WebP/GIF under 350 KB."
        );
      }
      images.push(cleanImg);
      if (images.length >= 3) break;
    }
    let video = null;
    if (input.videoUrl && String(input.videoUrl).trim()) {
      const cleanVideo = String(input.videoUrl).trim();
      const check = isAllowedVideoInput(cleanVideo);
      if (!check.valid) {
        throw new SocialValidationError(
          "Video must be a valid HTTP(S) video link (e.g., YouTube/MP4) or uploaded MP4/WebM clip under 750 KB."
        );
      }
      video = { url: cleanVideo, kind: check.kind };
    }
    let mentionedWork = null;
    if (input.mentionedWork && String(input.mentionedWork.title || "").trim()) {
      const w = input.mentionedWork;
      mentionedWork = {
        ...w.id ? { id: String(w.id).slice(0, 80) } : {},
        title: String(w.title).trim().slice(0, 320),
        ...w.venue ? { venue: String(w.venue).trim().slice(0, 200) } : {},
        ...typeof w.year === "number" && Number.isFinite(w.year) ? { year: w.year } : {},
        ...typeof w.citations === "number" && Number.isFinite(w.citations) ? { citations: w.citations } : {},
        ...w.quartile ? { quartile: String(w.quartile).slice(0, 16) } : {},
        ...w.type ? { type: String(w.type).slice(0, 32) } : {},
        ...w.doi ? { doi: String(w.doi).slice(0, 160) } : {},
        ...w.url && /^https?:\/\//i.test(w.url) ? { url: String(w.url).slice(0, 500) } : {}
      };
    }
    const taggedCoAuthors = [];
    const seenTags = /* @__PURE__ */ new Set();
    for (const tag of Array.isArray(input.taggedCoAuthors) ? input.taggedCoAuthors : []) {
      const name = String(tag?.name || "").trim().slice(0, 120);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      taggedCoAuthors.push({
        name,
        ...tag.scholarUserId ? { scholarUserId: String(tag.scholarUserId).slice(0, 64) } : {},
        ...tag.uid ? { uid: String(tag.uid).slice(0, 128) } : {},
        ...tag.university ? { university: String(tag.university).slice(0, 180) } : {}
      });
      if (taggedCoAuthors.length >= 15) break;
    }
    if (!caption && !mentionedWork && images.length === 0 && !video) {
      throw new SocialValidationError(
        "Please add a caption, mention a research work, or attach an image/video before posting."
      );
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const post = {
      id: `post_${Date.now()}_${crypto2.randomBytes(4).toString("hex")}`,
      authorUid,
      caption,
      mentionedWork,
      taggedCoAuthors,
      images,
      video,
      likes: [],
      comments: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };
    await this.savePostDoc(post);
    const order = await this.loadPostsOrder();
    await this.savePostsOrder([post.id, ...order.filter((id) => id !== post.id)]);
    return post;
  }
  async listPosts(limit = 40) {
    const order = await this.loadPostsOrder();
    const slice = order.slice(0, limit);
    const docs = await Promise.all(slice.map((id) => this.loadPostDoc(id)));
    return docs.filter((p) => Boolean(p));
  }
  async toggleLikePost(uid, postId) {
    const post = await this.loadPostDoc(postId);
    if (!post) throw new SocialNotFoundError("Post not found.");
    const likes = Array.isArray(post.likes) ? [...post.likes] : [];
    const idx = likes.indexOf(uid);
    if (idx >= 0) {
      likes.splice(idx, 1);
    } else {
      likes.push(uid);
    }
    const updated = {
      ...post,
      likes,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await this.savePostDoc(updated);
    return updated;
  }
  async addCommentToPost(uid, postId, rawText) {
    const cleanText = String(rawText || "").trim();
    if (!cleanText) throw new SocialValidationError("Comment cannot be empty.");
    if (cleanText.length > 1500) {
      throw new SocialValidationError("Comment exceeds 1,500 characters.");
    }
    const post = await this.loadPostDoc(postId);
    if (!post) throw new SocialNotFoundError("Post not found.");
    const comment = {
      id: `cmt_${Date.now()}_${crypto2.randomBytes(3).toString("hex")}`,
      authorUid: uid,
      text: cleanText,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    const updated = {
      ...post,
      comments: [...post.comments || [], comment].slice(-100),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await this.savePostDoc(updated);
    return updated;
  }
  async deletePost(uid, postId) {
    const post = await this.loadPostDoc(postId);
    if (!post) throw new SocialNotFoundError("Post not found.");
    if (post.authorUid !== uid) {
      throw new SocialForbiddenError("Only the author can delete this post.");
    }
    const cleanId = sanitizePostId(postId);
    delete this.mirror.posts[cleanId];
    const order = await this.loadPostsOrder();
    await this.savePostsOrder(order.filter((id) => id !== cleanId));
    await this.deleteJsonDoc(`social_post_${cleanId}`);
  }
  getMirrorWorksDigests() {
    return this.mirror.worksDigests || {};
  }
  async listResearcherWorksDigests() {
    const remote = await this.readJsonDoc(
      "social_works_digests"
    );
    if (remote && remote !== "UNAVAILABLE" && remote.digests) {
      this.mirror.worksDigests = remote.digests;
      return remote.digests;
    }
    if (remote === null) {
      if (Object.keys(this.mirror.worksDigests || {}).length > 0) {
        return this.mirror.worksDigests;
      }
      this.mirror.worksDigests = {};
      return {};
    }
    return this.mirror.worksDigests;
  }
  async recordResearcherWorksDigest(digest) {
    const cleanId = String(digest.scholarUserId || "").trim();
    if (!cleanId) return;
    const digests = { ...await this.listResearcherWorksDigests() };
    digests[cleanId] = {
      ...digest,
      scholarUserId: cleanId,
      works: (digest.works || []).slice(0, 12)
    };
    const sortedEntries = Object.entries(digests).sort((a, b) => String(b[1].updatedAt).localeCompare(String(a[1].updatedAt))).slice(0, 20);
    const trimmed = Object.fromEntries(sortedEntries);
    this.mirror.worksDigests = trimmed;
    this.persistMirrorToDisk();
    await this.writeJsonDoc("social_works_digests", { digests: trimmed });
  }
  async removeResearcherWorksDigests(scholarUserIds) {
    const cleanIds = new Set(
      scholarUserIds.map((id) => String(id || "").trim()).filter(Boolean)
    );
    if (cleanIds.size === 0) return;
    const digests = { ...await this.listResearcherWorksDigests() };
    let changed = false;
    for (const key of Object.keys(digests)) {
      if (cleanIds.has(key) || cleanIds.has(String(digests[key]?.scholarUserId || "").trim())) {
        delete digests[key];
        changed = true;
      }
    }
    if (changed) {
      this.mirror.worksDigests = digests;
      this.persistMirrorToDisk();
      await this.writeJsonDoc("social_works_digests", { digests });
    }
  }
};

// src/server/feedRanking.ts
function normalizeResearcherKey(name) {
  return String(name || "").toLowerCase().replace(/\./g, " ").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

// src/server/scholarFetchProviders.ts
var SCHOLAR_VALID_MARKERS = [
  "gsc_prf_in",
  "gsc_a_tr",
  "gs_ai_chpr",
  "gsc_uco_b",
  "gsc_1usr",
  "gsc_sa_ccl",
  "gs_ai_name"
];
function isScholarChallengeDocument(html) {
  if (!html) return false;
  const lower = html.toLowerCase();
  const hasValidShell = lower.includes("gsc_prf_in") || lower.includes("gsc_1usr") || lower.includes("gsc_sa_ccl");
  return lower.includes("unusual traffic from your computer") || lower.includes("/sorry/index") || lower.includes("please show you&#39;re not a robot") || lower.includes("please show you're not a robot") || lower.includes("gs_captcha_c") || lower.includes("g-recaptcha") || lower.includes("captcha") && !hasValidShell || lower.includes("our systems have detected unusual traffic") && !hasValidShell;
}
function isValidScholarHtmlDocument(html) {
  if (!html || isScholarChallengeDocument(html)) return false;
  return SCHOLAR_VALID_MARKERS.some((marker) => html.includes(marker));
}
function buildCustomProxyUrl(template, targetUrl) {
  const clean = String(template || "").trim();
  const encoded = encodeURIComponent(targetUrl);
  if (clean.includes("{URL}")) {
    return clean.replaceAll("{URL}", encoded);
  }
  if (clean.includes("{url}")) {
    return clean.replaceAll("{url}", encoded);
  }
  if (clean.endsWith("=") || clean.endsWith("/")) {
    return `${clean}${encoded}`;
  }
  const sep = clean.includes("?") ? "&" : "?";
  return `${clean}${sep}url=${encoded}`;
}
function getConfiguredScholarHtmlProviders(env = process.env) {
  const providers = [];
  const customProxy = String(env.SCHOLAR_PROXY_URL || "").trim();
  if (customProxy && /^https?:\/\//i.test(customProxy)) {
    providers.push({
      id: "custom-proxy",
      buildUrl: (targetUrl) => buildCustomProxyUrl(customProxy, targetUrl)
    });
  }
  const scraperApiKey = String(env.SCRAPERAPI_API_KEY || "").trim();
  if (scraperApiKey) {
    providers.push({
      id: "scraperapi",
      buildUrl: (targetUrl) => `https://api.scraperapi.com/?api_key=${encodeURIComponent(
        scraperApiKey
      )}&url=${encodeURIComponent(targetUrl)}`
    });
  }
  const scrapingBeeKey = String(env.SCRAPINGBEE_API_KEY || "").trim();
  if (scrapingBeeKey) {
    providers.push({
      id: "scrapingbee",
      buildUrl: (targetUrl) => `https://app.scrapingbee.com/api/v1/?api_key=${encodeURIComponent(
        scrapingBeeKey
      )}&render_js=false&url=${encodeURIComponent(targetUrl)}`
    });
  }
  const zenRowsKey = String(env.ZENROWS_API_KEY || "").trim();
  if (zenRowsKey) {
    providers.push({
      id: "zenrows",
      buildUrl: (targetUrl) => `https://api.zenrows.com/v1/?apikey=${encodeURIComponent(
        zenRowsKey
      )}&url=${encodeURIComponent(targetUrl)}`
    });
  }
  return providers;
}
function hasAnyHtmlProxyProvider(env = process.env) {
  return getConfiguredScholarHtmlProviders(env).length > 0;
}
function hasAnyScholarApiProvider(env = process.env) {
  return Boolean(String(env.SERPAPI_API_KEY || "").trim()) || hasAnyHtmlProxyProvider(env);
}
async function fetchScholarHtmlViaProviders(targetUrl, options) {
  const providers = getConfiguredScholarHtmlProviders(options?.env ?? process.env);
  if (providers.length === 0) {
    return { html: null, status: "error" };
  }
  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 12e3;
  let sawRateLimit = false;
  let lastRetryAfter;
  for (const provider of providers) {
    try {
      const resp = await fetchFn(provider.buildUrl(targetUrl), {
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9"
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (resp.status === 404) {
        return { html: null, status: "not_found", provider: provider.id };
      }
      if (resp.status === 429 || resp.status === 503) {
        sawRateLimit = true;
        const retryHeader = Number(resp.headers.get("retry-after") || "");
        if (Number.isFinite(retryHeader) && retryHeader > 0) {
          lastRetryAfter = retryHeader;
        }
        continue;
      }
      if (!resp.ok) {
        continue;
      }
      const html = await resp.text();
      if (isScholarChallengeDocument(html)) {
        sawRateLimit = true;
        continue;
      }
      if (isValidScholarHtmlDocument(html)) {
        return { html, status: "ok", provider: provider.id };
      }
    } catch {
    }
  }
  return {
    html: null,
    status: sawRateLimit ? "rate_limited" : "error",
    ...lastRetryAfter ? { retryAfterSeconds: lastRetryAfter } : {}
  };
}

// src/server/departmentStore.ts
import fs2 from "fs";
import path2 from "path";

// src/utils/scholarAnalytics.ts
var QUARTILE_PRIORITY_RANK = {
  Q1: 1,
  Q2: 2,
  Q3: 3,
  Q4: 4,
  Unranked: 5
};
var AUTHORITATIVE_JOURNAL_IMPACT_FACTORS = {
  // Multidisciplinary / General Science (Official JCR 2025 JIF)
  "nature": 56.1,
  "science": 47.3,
  "nature communications": 18.1,
  "scientific reports": 4.9,
  "science advances": 13.1,
  "pnas": 9.4,
  "proceedings of the national academy of sciences": 9.4,
  "proceedings of the national academy of sciences of the united states of america": 9.4,
  "heliyon": 3.6,
  "plos one": 3,
  // Medical / Neuroscience / Life Sciences (Official JCR 2025 JIF)
  "jama": 65,
  "the lancet": 106.9,
  "lancet": 106.9,
  "neuron": 15,
  "nature reviews. neuroscience": 28.7,
  "nature reviews neuroscience": 28.7,
  "nature biomedical engineering": 27.8,
  "embo reports": 7.4,
  "development": 4.6,
  "biomed research international": 2.6,
  "frontiers in plant science": 4.8,
  "statistics in medicine": 2.4,
  "int j pharm": 5.8,
  "international journal of pharmaceutics": 5.8,
  "neuroimage": 5.7,
  // AI / Computer Science / Vision / Robotics (Official JCR 2025 JIF)
  "ieee transactions on pattern analysis and machine intelligence": 20.8,
  "ieee transactions on neural networks": 10.4,
  "ieee transactions on neural networks and learning systems": 10.4,
  "ieee transactions on communications": 8.3,
  "ieee/acm transactions on audio speech and language processing": 5.4,
  "expert systems with applications": 8.5,
  "knowledge-based systems": 8.8,
  "neural networks": 7.8,
  "journal of machine learning research": 6,
  "neural computation": 2.7,
  "cognitive science": 2.6,
  "trends in cognitive sciences": 16.7,
  "communications of the acm": 11.1,
  "artificial intelligence": 9.1,
  "ieee signal processing magazine": 12.3,
  "computer speech & language": 3.5,
  "array": 3.9,
  "electronics": 2.9,
  "applied sciences": 2.9,
  "ieee access": 4.2,
  "sensors": 4,
  // Materials / Polymers / Composites / Manufacturing (Official JCR 2025 JIF)
  "materials": 3.7,
  "materials & design": 8.4,
  "materials and design": 8.4,
  "polymer testing": 5.4,
  "food hydrocolloids": 11,
  "journal of cleaner production": 10.7,
  "sustainable materials and technologies": 9.6,
  "composites part b: engineering": 13.1,
  "composites part b engineering": 13.1,
  "composites science and technology": 8.3,
  "advanced materials": 27.4,
  "acs applied materials & interfaces": 8.5,
  "acs applied materials and interfaces": 8.5,
  "nanomaterials": 4.8,
  "polymers": 5.8,
  "coatings": 3.4,
  "biomacromolecules": 5.5,
  "carbohydrate polymers": 10.7,
  "international journal of biological macromolecules": 8.2,
  "biomedical materials": 3.7,
  "fuel": 7.4,
  "energy & fuels": 5.2,
  "energy and fuels": 5.2,
  "applied thermal engineering": 6.9,
  "chemical engineering journal": 13.4,
  "journal of hazardous materials": 12.2,
  "bioresource technology": 9.7,
  "desalination": 9.8,
  "environmental and sustainability indicators": 5.4,
  "analytical chemistry": 7.9,
  "trac trends in analytical chemistry": 11.8,
  "ieee journal of biomedical and health informatics": 6.7,
  "multimedia tools and applications": 3,
  "ieee transactions on geoscience and remote sensing": 7.5,
  "journal of chemical information and modeling": 5.6,
  "bioinformatics": 5.4,
  "nucleic acids research": 16.6,
  // Energy / Renewable / Engineering / Physics (Official JCR 2025 JIF)
  "renewable and sustainable energy reviews": 18,
  "applied energy": 12.2,
  "proceedings of the ieee": 23.2,
  "energy": 10.1,
  "ieee transactions on power electronics": 7.1,
  "ieee transactions on industrial electronics": 9.6,
  "ieee transactions on smart grid": 10.1,
  "ieee transactions on sustainable energy": 10.3,
  "renewable energy": 9.1,
  "journal of energy storage": 10.7,
  "sustainable energy technologies and assessments": 8,
  "case studies in thermal engineering": 6.8,
  "composite structures": 6.6,
  "energy conversion and management: x": 8,
  "energy conversion and management": 11.8,
  "energy reports": 5.2,
  "results in engineering": 9.4,
  "remote sensing": 4.3,
  "international journal of thermofluids": 5.4,
  "wind energy": 3.6,
  "energy science & engineering": 4,
  "sustainability": 4.1,
  "energies": 3.9,
  "physica scripta": 2.9,
  "world electric vehicle journal": 3.3,
  "iet generation transmission & distribution": 2.5,
  "symmetry": 2.2,
  "vehicles": 3.2,
  "energy exploration & exploitation": 2.5,
  "journal of renewable and sustainable energy": 2.5,
  "physica d nonlinear phenomena": 2.4,
  "the journal of engineering": 1.5,
  "international journal of electronics": 1.4,
  "data in brief": 1.4,
  "marine technology society journal": 1,
  "international journal of electronics letters": 1.2,
  "psychological review": 7.6,
  "cognition": 2.8,
  "scientific american": 2.3,
  "topics in cognitive science": 2.4,
  "perception": 1.6,
  "journal of motor behavior": 1.1,
  "metals": 3.1,
  "data": 2.4
};
var AUTHORITATIVE_JOURNAL_QUARTILES = {
  // Q1 Journals (Official SCImago SJR 2025)
  "nature": "Q1",
  "science": "Q1",
  "nature communications": "Q1",
  "science advances": "Q1",
  "pnas": "Q1",
  "proceedings of the national academy of sciences": "Q1",
  "proceedings of the national academy of sciences of the united states of america": "Q1",
  "neuron": "Q1",
  "jama": "Q1",
  "the lancet": "Q1",
  "lancet": "Q1",
  "nature reviews neuroscience": "Q1",
  "nature reviews. neuroscience": "Q1",
  "nature biomedical engineering": "Q1",
  "embo reports": "Q1",
  "development": "Q1",
  "ieee transactions on pattern analysis and machine intelligence": "Q1",
  "ieee transactions on neural networks": "Q1",
  "ieee transactions on neural networks and learning systems": "Q1",
  "ieee transactions on communications": "Q1",
  "expert systems with applications": "Q1",
  "knowledge-based systems": "Q1",
  "neural networks": "Q1",
  "journal of machine learning research": "Q1",
  "neural computation": "Q1",
  "cognitive science": "Q1",
  "trends in cognitive sciences": "Q1",
  "communications of the acm": "Q1",
  "artificial intelligence": "Q1",
  "ieee signal processing magazine": "Q1",
  "materials & design": "Q1",
  "materials and design": "Q1",
  "polymer testing": "Q1",
  "food hydrocolloids": "Q1",
  "journal of cleaner production": "Q1",
  "sustainable materials and technologies": "Q1",
  "composites part b: engineering": "Q1",
  "composites part b engineering": "Q1",
  "composites science and technology": "Q1",
  "advanced materials": "Q1",
  "acs applied materials & interfaces": "Q1",
  "acs applied materials and interfaces": "Q1",
  "nanomaterials": "Q1",
  "polymers": "Q1",
  "biomacromolecules": "Q1",
  "carbohydrate polymers": "Q1",
  "international journal of biological macromolecules": "Q1",
  "fuel": "Q1",
  "energy & fuels": "Q1",
  "energy and fuels": "Q1",
  "applied thermal engineering": "Q1",
  "chemical engineering journal": "Q1",
  "journal of hazardous materials": "Q1",
  "bioresource technology": "Q1",
  "desalination": "Q1",
  "environmental and sustainability indicators": "Q1",
  "analytical chemistry": "Q1",
  "trac trends in analytical chemistry": "Q1",
  "ieee journal of biomedical and health informatics": "Q1",
  "multimedia tools and applications": "Q1",
  "ieee transactions on geoscience and remote sensing": "Q1",
  "journal of chemical information and modeling": "Q1",
  "bioinformatics": "Q1",
  "nucleic acids research": "Q1",
  "applied energy": "Q1",
  "renewable and sustainable energy reviews": "Q1",
  "proceedings of the ieee": "Q1",
  "energy": "Q1",
  "ieee transactions on power electronics": "Q1",
  "ieee transactions on industrial electronics": "Q1",
  "ieee transactions on smart grid": "Q1",
  "ieee transactions on sustainable energy": "Q1",
  "renewable energy": "Q1",
  "journal of energy storage": "Q1",
  "sustainable energy technologies and assessments": "Q1",
  "case studies in thermal engineering": "Q1",
  "composite structures": "Q1",
  "energy conversion and management: x": "Q1",
  "energy conversion and management": "Q1",
  "remote sensing": "Q1",
  "energies": "Q1",
  "data in brief": "Q1",
  "results in engineering": "Q1",
  "psychological review": "Q1",
  "ieee access": "Q1",
  "sustainability": "Q1",
  "energy reports": "Q1",
  "international journal of thermofluids": "Q1",
  "sensors": "Q1",
  "plos one": "Q1",
  "scientific reports": "Q1",
  "heliyon": "Q1",
  "frontiers in plant science": "Q1",
  "ieee/acm transactions on audio speech and language processing": "Q1",
  "cognition": "Q1",
  "topics in cognitive science": "Q1",
  "physica d nonlinear phenomena": "Q1",
  "array": "Q1",
  "statistics in medicine": "Q1",
  // Q2 Journals (Official SCImago SJR 2025)
  "materials": "Q2",
  "biomedical materials": "Q2",
  "coatings": "Q2",
  "vehicles": "Q2",
  "wind energy": "Q2",
  "energy science & engineering": "Q2",
  "physica scripta": "Q2",
  "world electric vehicle journal": "Q2",
  "iet generation transmission & distribution": "Q2",
  "symmetry": "Q2",
  "electronics": "Q2",
  "applied sciences": "Q2",
  "biomed research international": "Q2",
  "computer speech & language": "Q2",
  "metals": "Q2",
  "data": "Q2",
  "energy exploration & exploitation": "Q2",
  "the journal of engineering": "Q2",
  "journal of engineering": "Q2",
  // Q3 Journals (Official SCImago SJR 2025)
  "journal of renewable and sustainable energy": "Q3",
  "perception": "Q3",
  "journal of motor behavior": "Q3",
  "international journal of electronics": "Q3",
  "marine technology society journal": "Q3",
  // Q4 Journals (Official SCImago SJR 2025)
  "scientific american": "Q4",
  "international journal of electronics letters": "Q4",
  // Explicitly Unindexed / Non-Scopus Venues
  "international journal of computer science and network security": "Unranked"
};
function normalizeVenueLookupKey(raw) {
  return (raw || "").toLowerCase().replace(/&amp;/g, " and ").replace(/&/g, " and ").replace(/[:\-.,/()[\]'’`]/g, " ").replace(/\s+/g, " ").trim();
}
function getAuthoritativeQuartile(venue) {
  const clean = (venue || "").toLowerCase().trim();
  if (!clean || clean === "academic venue" || clean === "unranked") return void 0;
  if (AUTHORITATIVE_JOURNAL_QUARTILES[clean]) return AUTHORITATIVE_JOURNAL_QUARTILES[clean];
  const simplified = normalizeVenueLookupKey(clean);
  if (!simplified) return void 0;
  const simplifiedNoThe = simplified.startsWith("the ") ? simplified.slice(4) : simplified;
  for (const [vKey, val] of Object.entries(AUTHORITATIVE_JOURNAL_QUARTILES)) {
    const vSimplified = normalizeVenueLookupKey(vKey);
    const vNoThe = vSimplified.startsWith("the ") ? vSimplified.slice(4) : vSimplified;
    if (simplified === vSimplified || simplifiedNoThe === vNoThe) {
      return val;
    }
  }
  return void 0;
}
function getJournalImpactFactor(venue, type, explicitIf) {
  if (type === "Conference" || type === "Preprint" || type === "Book Chapter") {
    return void 0;
  }
  const clean = (venue || "").toLowerCase().trim();
  if (!clean || clean === "academic venue" || clean === "unranked") {
    return void 0;
  }
  if (AUTHORITATIVE_JOURNAL_IMPACT_FACTORS[clean] !== void 0) {
    return AUTHORITATIVE_JOURNAL_IMPACT_FACTORS[clean];
  }
  const simplified = normalizeVenueLookupKey(clean);
  const simplifiedNoThe = simplified.startsWith("the ") ? simplified.slice(4) : simplified;
  for (const [vKey, val] of Object.entries(AUTHORITATIVE_JOURNAL_IMPACT_FACTORS)) {
    const vSimplified = normalizeVenueLookupKey(vKey);
    const vNoThe = vSimplified.startsWith("the ") ? vSimplified.slice(4) : vSimplified;
    if (simplified === vSimplified || simplifiedNoThe === vNoThe) {
      return val;
    }
  }
  if (explicitIf !== void 0 && explicitIf !== null && typeof explicitIf === "number" && explicitIf > 0) {
    return Number(explicitIf.toFixed(1));
  }
  return void 0;
}
function normalizePublicationsVenueConsistency(publications) {
  const byVenue = /* @__PURE__ */ new Map();
  for (const p of publications) {
    const key = (p.venue || "").toLowerCase().trim();
    if (!key) continue;
    if (!byVenue.has(key)) byVenue.set(key, []);
    byVenue.get(key).push(p);
  }
  const canonicalMap = /* @__PURE__ */ new Map();
  for (const [key, pubs] of byVenue.entries()) {
    const qCounts = /* @__PURE__ */ new Map();
    const tCounts = /* @__PURE__ */ new Map();
    for (const p of pubs) {
      qCounts.set(p.quartile, (qCounts.get(p.quartile) || 0) + 1);
      tCounts.set(p.type, (tCounts.get(p.type) || 0) + 1);
    }
    const bestQuartile = [...qCounts.entries()].sort((a, b) => {
      if (a[0] === "Unranked" && b[0] !== "Unranked") return 1;
      if (b[0] === "Unranked" && a[0] !== "Unranked") return -1;
      return b[1] - a[1] || QUARTILE_PRIORITY_RANK[a[0]] - QUARTILE_PRIORITY_RANK[b[0]];
    })[0][0];
    const bestType = [...tCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    canonicalMap.set(key, {
      venue: pubs[0].venue,
      quartile: bestQuartile,
      type: bestType
    });
  }
  return publications.map((p) => {
    const key = (p.venue || "").toLowerCase().trim();
    const canon = canonicalMap.get(key);
    const targetVenue = canon ? canon.venue : p.venue;
    const targetType = canon ? canon.type : p.type;
    const isJournalType = targetType === "Journal" || targetType === "Review";
    const authoritativeQ = isJournalType ? getAuthoritativeQuartile(targetVenue) : void 0;
    const serverQuartile = canon ? canon.quartile : p.quartile;
    const targetQuartile = isJournalType ? authoritativeQ === "Unranked" ? "Unranked" : serverQuartile && serverQuartile !== "Unranked" ? serverQuartile : authoritativeQ || "Unranked" : "Unranked";
    const impactFactor = isJournalType && targetQuartile !== "Unranked" ? getJournalImpactFactor(targetVenue, targetType, p.impactFactor) : void 0;
    if (!canon && p.impactFactor === impactFactor) {
      return p;
    }
    if (p.venue === targetVenue && p.quartile === targetQuartile && p.type === targetType && p.impactFactor === impactFactor) {
      return p;
    }
    return {
      ...p,
      venue: targetVenue,
      quartile: targetQuartile,
      type: targetType,
      impactFactor
    };
  });
}
function parseGoogleScholarInput(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: "Paste a Google Scholar profile link (https://scholar.google.com/citations?user=...) or researcher name."
    };
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.includes("scholar.google.")) {
    try {
      const urlString = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
      const url = new URL(urlString);
      const isScholarDomain = /^scholar\.google\.[a-z.]+$/i.test(url.hostname);
      if (!isScholarDomain) {
        return {
          valid: false,
          error: "URL must be from a Google Scholar domain (scholar.google.com/citations?user=...)."
        };
      }
      const userId = url.searchParams.get("user");
      if (!userId || userId.trim().length < 3) {
        return {
          valid: false,
          error: 'Google Scholar link is missing the "?user=" profile identifier.'
        };
      }
      const cleanId = userId.trim();
      return {
        valid: true,
        userId: cleanId,
        normalizedUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
          cleanId
        )}&hl=en`
      };
    } catch {
      return {
        valid: false,
        error: "Invalid Google Scholar URL format."
      };
    }
  }
  if (trimmed.includes("/") || trimmed.includes(".com") || trimmed.includes(".org")) {
    return {
      valid: false,
      error: "Enter a valid Google Scholar URL (https://scholar.google.com/citations?user=...)."
    };
  }
  if (/^[A-Za-z0-9_-]{6,20}$/.test(trimmed) && !trimmed.includes(" ")) {
    return {
      valid: true,
      userId: trimmed,
      normalizedUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
        trimmed
      )}&hl=en`
    };
  }
  if (trimmed.length >= 3) {
    const cleanQueryId = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
    return {
      valid: true,
      userId: cleanQueryId || "scholar_query",
      queryName: trimmed,
      normalizedUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
        cleanQueryId || "scholar_query"
      )}&hl=en`
    };
  }
  return {
    valid: false,
    error: "Input is too short. Paste a valid Google Scholar profile link."
  };
}
function parseStrictGoogleScholarProfileInput(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: "Please enter your Google Scholar profile link (https://scholar.google.com/citations?user=...) or 12-character Scholar ID."
    };
  }
  const looksLikeUrl = trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.includes("scholar.google.") || trimmed.includes("/") || trimmed.includes(".");
  if (looksLikeUrl) {
    const parsed = parseGoogleScholarInput(trimmed);
    if (!parsed.valid || !parsed.userId || parsed.queryName) {
      return {
        valid: false,
        error: parsed.error || "Enter a valid Google Scholar profile link (e.g. https://scholar.google.com/citations?user=JicYPdAAAAAJ)."
      };
    }
    if (!/^[A-Za-z0-9_-]{8,24}$/.test(parsed.userId)) {
      return {
        valid: false,
        error: 'The Google Scholar "?user=" identifier appears invalid.'
      };
    }
    return parsed;
  }
  if (/^[A-Za-z0-9_-]{12}$/.test(trimmed)) {
    return {
      valid: true,
      userId: trimmed,
      normalizedUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
        trimmed
      )}&hl=en`
    };
  }
  return {
    valid: false,
    error: "Enter a full Google Scholar profile link (https://scholar.google.com/citations?user=...) or a 12-character Scholar ID."
  };
}
function calculateHIndex(citations) {
  const sorted = [...citations].sort((a, b) => b - a);
  let h = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] >= i + 1) {
      h = i + 1;
    } else {
      break;
    }
  }
  return h;
}
function getPublicationPortfolioCategory(pub) {
  if (pub.quartile === "Q1") return "Q1";
  if (pub.quartile === "Q2") return "Q2";
  if (pub.quartile === "Q3") return "Q3";
  if (pub.quartile === "Q4") return "Q4";
  if (pub.type === "Conference") return "Conference";
  return "Non-Indexed";
}
var stripHonorificsCache = /* @__PURE__ */ new Map();
function stripAcademicHonorifics(rawName) {
  const input = String(rawName || "");
  const cached = stripHonorificsCache.get(input);
  if (cached !== void 0) return cached;
  const cleaned = input.replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\borcid(?:\.org)?[:\s/.\w-]*[\d-Xx]+\b/gi, " ").replace(/;.*$/g, " ").replace(
    /,\s*(?:phd|ph\.d\.|smieee|mieee|fieee|freng|fiet|ceng|cmgr|pe|pdf|mrsc|dr\.?|prof\.?|eng\.?|ir\.?|ts\.?|clarivate|world|top|highly|cited)\b.*/gi,
    " "
  ).replace(
    /\b(?:prof(?:essor)?|assoc(?:iate)?\s+prof(?:essor)?|assist(?:ant)?\s+prof(?:essor)?|dr|engr|eng|ir|ts|mr|mrs|ms|md\s+dr|phd|ph\.d\.|msc|b\.sc|fi?eee|smieee|mieee|freng|fiet|ceng|cmgr|pdf|mrsc)\b\.?/gi,
    " "
  ).replace(/\s+[A-Z](?:\s+[A-Z]){1,2}$/, "").replace(/\s+/g, " ").trim();
  stripHonorificsCache.set(input, cleaned);
  return cleaned;
}
var NAME_PREFIX_TOKENS = /* @__PURE__ */ new Set([
  "md",
  "mohammad",
  "muhammad",
  "mohammed",
  "mohamed",
  "al",
  "ul",
  "ur",
  "bin",
  "binti",
  "abdul",
  "abdullah",
  "abdulla",
  "syed",
  "sk",
  "sheikh",
  "dewan",
  "mir",
  "kazi",
  "shah"
]);
function isSameResearcherName(candidateName, targetName) {
  if (!candidateName || !targetName) return false;
  const c = stripAcademicHonorifics(candidateName).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  const t = stripAcademicHonorifics(targetName).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!c || !t) return false;
  if (c === t) return true;
  const cNorm = c.replace(/v|w/g, "b");
  const tNorm = t.replace(/v|w/g, "b");
  if (cNorm === tNorm) return true;
  const cTokens = c.split(/\s+/).filter(Boolean);
  const tTokens = t.split(/\s+/).filter(Boolean);
  if (cTokens.length >= 2 && cTokens.length === tTokens.length && [...cTokens].sort().join(" ") === [...tTokens].sort().join(" ")) {
    return true;
  }
  const tLast = tTokens[tTokens.length - 1];
  const cLast = cTokens[cTokens.length - 1];
  if (tLast && cLast && (tLast === cLast || tLast.replace(/v|w/g, "b") === cLast.replace(/v|w/g, "b"))) {
    const tFirst = tTokens[0] || "";
    const cFirst = cTokens[0] || "";
    const cMid = cTokens.slice(1, -1);
    const tMid = tTokens.slice(1, -1);
    const cFullMid = cMid.filter((w) => w.length >= 2 && !NAME_PREFIX_TOKENS.has(w));
    const tFullMid = tMid.filter((w) => w.length >= 2 && !NAME_PREFIX_TOKENS.has(w));
    const hasConflictingMiddleWords = cMid.length > 0 && tMid.length > 0 && (cFullMid.length > 0 && tFullMid.length > 0 ? cFullMid.some((cm) => !tFullMid.includes(cm)) : cMid.some(
      (cm) => !NAME_PREFIX_TOKENS.has(cm) && !tMid.some((tm) => tm === cm || tm[0] === cm[0])
    ));
    if (tFirst && cFirst && !hasConflictingMiddleWords) {
      if (tFirst === cFirst && !NAME_PREFIX_TOKENS.has(tFirst)) return true;
      if (tFirst[0] === cFirst[0] && (tFirst.length === 1 || cFirst.length === 1)) {
        const singleIsT = tFirst.length === 1 && cFirst.length >= 2 && cMid.length === 0 && tMid.length > 0;
        const singleIsC = cFirst.length === 1 && tFirst.length >= 2 && tMid.length === 0 && cMid.length > 0;
        if (singleIsT && cFirst.length <= 3 && cFirst.length <= 1 + tMid.length) {
          const tInitials = [tFirst, ...tMid].map((w) => w[0]).join("");
          if (!tInitials.startsWith(cFirst)) return false;
        } else if (singleIsC && tFirst.length <= 3 && tFirst.length <= 1 + cMid.length) {
          const cInitials = [cFirst, ...cMid].map((w) => w[0]).join("");
          if (!cInitials.startsWith(tFirst)) return false;
        }
        const prefixInvolved = NAME_PREFIX_TOKENS.has(tFirst) || NAME_PREFIX_TOKENS.has(cFirst);
        if (!prefixInvolved) {
          return true;
        }
        if (cMid.length > 0 && tMid.length > 0) {
          if (cFullMid.length > 0 && tFullMid.length > 0) {
            if (cFullMid.some((cm) => tFullMid.includes(cm))) {
              return true;
            }
          } else if (cMid.some(
            (cm) => !NAME_PREFIX_TOKENS.has(cm) && tMid.some((tm) => tm === cm || tm[0] === cm[0])
          )) {
            return true;
          }
        }
      }
    }
  }
  return false;
}
function isCompactInitialNameMatch(nameA, nameB) {
  if (!nameA || !nameB) return false;
  const norm = (s) => stripAcademicHonorifics(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim().split(/\s+/).filter(Boolean);
  const toksA = norm(nameA);
  const toksB = norm(nameB);
  if (toksA.length < 2 || toksB.length < 2) return false;
  if (toksA[toksA.length - 1] !== toksB[toksB.length - 1]) return false;
  const checkPair = (shortToks, fullToks) => {
    if (shortToks.length !== 2) return false;
    const compact = shortToks[0];
    if (compact.length < 2 || compact.length > 4) return false;
    const fullGiven = fullToks.slice(0, -1);
    if (fullGiven.length < compact.length) return false;
    const fullInitials = fullGiven.map((w) => w[0]).join("");
    return fullInitials === compact || fullGiven.length === compact.length && fullInitials === compact;
  };
  return checkPair(toksA, toksB) || checkPair(toksB, toksA);
}

// src/utils/departmentAnalytics.ts
var QUARTILE_RANK = {
  Q1: 1,
  Q2: 2,
  Q3: 3,
  Q4: 4,
  Unranked: 5
};
function slugifyDepartmentId(universityName, departmentName, suffix) {
  const slugPart = (val, max) => String(val || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, max);
  const uni = slugPart(universityName, 36) || "univ";
  const dept = slugPart(departmentName, 36) || "dept";
  const rand = suffix || Math.random().toString(36).slice(2, 7);
  return `dept_${uni}_${dept}_${rand}`.slice(0, 120);
}
var IDENTITY_STOP_WORDS = /* @__PURE__ */ new Set([
  "of",
  "the",
  "and",
  "for",
  "in",
  "at",
  "on",
  "to",
  "de",
  "la",
  "du"
]);
function normalizeIdentityText(raw) {
  return String(raw || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}
function buildEntityIdentity(raw, stripDepartmentPrefix) {
  const input = String(raw || "").trim();
  const aliases = [];
  const withoutParens = input.replace(/\(([^)]+)\)/g, (_match, inner) => {
    const cleanAlias = normalizeIdentityText(inner);
    if (cleanAlias) aliases.push(cleanAlias);
    return " ";
  });
  let baseRaw = withoutParens.trim() ? withoutParens : input;
  if (stripDepartmentPrefix) {
    baseRaw = baseRaw.replace(/^(?:the\s+)?(?:department|dept\.?)\s+of\s+/i, "").replace(/\s+(?:department|dept\.?)$/i, "");
  }
  const base = normalizeIdentityText(baseRaw) || normalizeIdentityText(input);
  const words = base ? base.split(" ").filter(Boolean) : [];
  const sigWords = words.filter((w) => !IDENTITY_STOP_WORDS.has(w));
  const acronym = sigWords.length >= 2 ? sigWords.map((w) => w[0]).join("") : "";
  return {
    base,
    aliases: Array.from(new Set(aliases)),
    acronym,
    isSingleToken: words.length === 1
  };
}
function isSameEntityIdentity(a, b) {
  if (!a.base || !b.base) return false;
  if (a.base === b.base) return true;
  if (a.isSingleToken && a.base.length >= 2 && b.aliases.includes(a.base)) {
    return true;
  }
  if (b.isSingleToken && b.base.length >= 2 && a.aliases.includes(b.base)) {
    return true;
  }
  if (a.isSingleToken && a.base.length >= 3 && b.acronym === a.base) {
    return true;
  }
  if (b.isSingleToken && b.base.length >= 3 && a.acronym === b.base) {
    return true;
  }
  return false;
}
function isSameDepartmentIdentity(a, b) {
  const uniA = buildEntityIdentity(a.universityName, false);
  const uniB = buildEntityIdentity(b.universityName, false);
  if (!isSameEntityIdentity(uniA, uniB)) return false;
  const deptA = buildEntityIdentity(a.departmentName, true);
  const deptB = buildEntityIdentity(b.departmentName, true);
  return isSameEntityIdentity(deptA, deptB);
}
function normalizeDoiKey(doi) {
  return String(doi || "").trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/\s+/g, "");
}
function normalizeTitleKey(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 110);
}
function isGenericVenueName(venue) {
  const v = String(venue || "").trim().toLowerCase();
  return !v || v === "google scholar" || v === "academic venue" || v === "peer-reviewed publication" || v === "peer-reviewed research" || v === "unknown venue" || v === "preprint";
}
function normalizeFullTitleKey(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}
function hasTrailingTruncation(title) {
  return /[\u2013\u2014\-\u2026]\s*$/.test(String(title || "").trim()) || /\.\.\.\s*$/.test(String(title || "").trim());
}
function arePublicationRecordsDuplicate(a, b) {
  const na = normalizeFullTitleKey(a.title);
  const nb = normalizeFullTitleKey(b.title);
  if (!na || !nb) return false;
  const yearClose = !a.year || !b.year || Math.abs(a.year - b.year) <= 1;
  if (na === nb) return yearClose;
  const shorter = na.length <= nb.length ? a : b;
  const longer = na.length <= nb.length ? b : a;
  const sKey = na.length <= nb.length ? na : nb;
  const lKey = na.length <= nb.length ? nb : na;
  if (sKey.length >= 40 && lKey.startsWith(sKey)) {
    if (yearClose) return true;
    const shorterTruncated = hasTrailingTruncation(shorter.title);
    const shorterGenericVenue = isGenericVenueName(shorter.venue);
    const shorterYearInLongerTitle = shorter.year >= 1950 && lKey.includes(String(shorter.year));
    if (shorterTruncated || shorterGenericVenue && shorterYearInLongerTitle) {
      return true;
    }
  }
  return false;
}
function hasValidInstitutionName(uniName, uniId) {
  const clean = String(uniName || "").trim();
  if (!clean || /unlisted|independent\s*\/\s*unlisted/i.test(clean)) return false;
  if (uniId && uniId.toLowerCase() === "unlisted") return false;
  return true;
}
function isBareInitialName(rawName) {
  const words = String(rawName || "").toLowerCase().replace(/[^\p{L}\s-]/gu, " ").split(/\s+/).filter(Boolean);
  return words.length === 2 && words[0].length === 1;
}
function isSameAuthorOnPaper(nameA, nameB) {
  return isSameResearcherName(nameA, nameB) || isCompactInitialNameMatch(nameA, nameB);
}
function nameCompletenessScore(rawName) {
  const tokens = String(rawName || "").replace(/[^a-zA-Z\s]/g, " ").split(/\s+/).filter(Boolean);
  const fullWords = tokens.filter((t) => t.length >= 3).length;
  return fullWords * 100 + String(rawName || "").trim().length;
}
function hasCompactInitialAbbreviation(authors) {
  return authors.some((a) => {
    if (a.isDepartmentFaculty) return false;
    const words = String(a.name || "").replace(/[^a-zA-Z\s]/g, " ").split(/\s+/).filter(Boolean);
    return words.length === 2 && words[0].length <= 3 && words[0] === words[0].toUpperCase();
  });
}
function mergeCoAuthors(existing, incoming, options) {
  const allowAppendNew = options?.allowAppendNew !== false;
  const merged = [];
  for (const cand of existing) {
    const dupIdx = merged.findIndex((m) => {
      if (cand.scholarUserId && m.scholarUserId && cand.scholarUserId.toLowerCase() === m.scholarUserId.toLowerCase()) {
        return true;
      }
      if (!isSameAuthorOnPaper(m.name, cand.name)) {
        return false;
      }
      const mBare = isBareInitialName(m.name);
      const cBare = isBareInitialName(cand.name);
      if (mBare !== cBare && Boolean(m.scholarUserId) !== Boolean(cand.scholarUserId)) {
        return false;
      }
      return true;
    });
    if (dupIdx === -1) {
      merged.push(cand);
    } else {
      const cur = merged[dupIdx];
      const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
      const candHasValidUni = hasValidInstitutionName(cand.universityName, cand.universityId);
      const preferCandName = nameCompletenessScore(cand.name) > nameCompletenessScore(cur.name);
      const preferCandUni = !curHasValidUni && candHasValidUni;
      merged[dupIdx] = {
        ...cur,
        ...preferCandName ? { name: cand.name } : {},
        ...preferCandUni ? {
          universityId: cand.universityId,
          universityName: cand.universityName,
          city: cand.city,
          country: cand.country,
          countryCode: cand.countryCode,
          continent: cand.continent,
          lat: cand.lat,
          lng: cand.lng,
          isHomeInstitution: Boolean(cand.isHomeInstitution)
        } : {},
        isDepartmentFaculty: Boolean(
          cur.isDepartmentFaculty || cand.isDepartmentFaculty
        ),
        scholarUserId: cur.scholarUserId || cand.scholarUserId,
        orcid: cur.orcid || cand.orcid,
        avatarUrl: cur.avatarUrl || cand.avatarUrl
      };
    }
  }
  for (const cand of incoming) {
    const dupIdx = merged.findIndex((m) => {
      if (cand.scholarUserId && m.scholarUserId && cand.scholarUserId.toLowerCase() === m.scholarUserId.toLowerCase()) {
        return true;
      }
      if (!isSameAuthorOnPaper(m.name, cand.name)) {
        return false;
      }
      const mBare = isBareInitialName(m.name);
      const cBare = isBareInitialName(cand.name);
      if (mBare !== cBare && Boolean(m.scholarUserId) !== Boolean(cand.scholarUserId)) {
        return false;
      }
      return true;
    });
    if (dupIdx === -1) {
      if (allowAppendNew || cand.isDepartmentFaculty) {
        merged.push(cand);
      }
    } else {
      const cur = merged[dupIdx];
      const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
      const candHasValidUni = hasValidInstitutionName(cand.universityName, cand.universityId);
      const preferCandName = nameCompletenessScore(cand.name) > nameCompletenessScore(cur.name);
      const preferCandUni = !curHasValidUni && candHasValidUni;
      merged[dupIdx] = {
        ...cur,
        ...preferCandName ? { name: cand.name } : {},
        ...preferCandUni ? {
          universityId: cand.universityId,
          universityName: cand.universityName,
          city: cand.city,
          country: cand.country,
          countryCode: cand.countryCode,
          continent: cand.continent,
          lat: cand.lat,
          lng: cand.lng,
          isHomeInstitution: Boolean(cand.isHomeInstitution)
        } : {},
        isDepartmentFaculty: Boolean(
          cur.isDepartmentFaculty || cand.isDepartmentFaculty
        ),
        scholarUserId: cur.scholarUserId || cand.scholarUserId,
        orcid: cur.orcid || cand.orcid,
        avatarUrl: cur.avatarUrl || cand.avatarUrl
      };
    }
  }
  return merged;
}
function getPublicationAuthorOrderScore(pub) {
  let score = 0;
  if (typeof pub.authorPosition === "number" && pub.authorPosition >= 0) score += 1e3;
  if (pub.doi) score += 500;
  if (!hasTrailingTruncation(pub.title)) score += 300;
  if (pub.authorshipRole === "First Author") score += 200;
  const list = pub.coAuthors || [];
  if (list.length > 0 && !hasCompactInitialAbbreviation(list)) score += 150;
  score += Math.min(list.length, 40) * 5;
  return score;
}
function insertFacultyAuthorInOrder(externalCoAuthors, facultyAuthor, pub, referenceOrder) {
  const dedupedExternal = mergeCoAuthors(externalCoAuthors, []);
  const existingIdx = dedupedExternal.findIndex(
    (ca) => facultyAuthor.scholarUserId && ca.scholarUserId && ca.scholarUserId.toLowerCase() === facultyAuthor.scholarUserId.toLowerCase() || isSameAuthorOnPaper(ca.name, facultyAuthor.name)
  );
  if (existingIdx !== -1) {
    const mergedList = [...dedupedExternal];
    const cur = mergedList[existingIdx];
    const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
    const facHasValidUni = hasValidInstitutionName(
      facultyAuthor.universityName,
      facultyAuthor.universityId
    );
    mergedList[existingIdx] = {
      ...cur,
      ...facHasValidUni && !curHasValidUni ? {
        universityId: facultyAuthor.universityId,
        universityName: facultyAuthor.universityName,
        city: facultyAuthor.city,
        country: facultyAuthor.country,
        countryCode: facultyAuthor.countryCode,
        continent: facultyAuthor.continent,
        lat: facultyAuthor.lat,
        lng: facultyAuthor.lng,
        isHomeInstitution: Boolean(facultyAuthor.isHomeInstitution)
      } : {},
      name: nameCompletenessScore(facultyAuthor.name) >= nameCompletenessScore(cur.name) ? facultyAuthor.name : cur.name,
      isDepartmentFaculty: true,
      scholarUserId: facultyAuthor.scholarUserId || cur.scholarUserId,
      orcid: facultyAuthor.orcid || cur.orcid,
      avatarUrl: facultyAuthor.avatarUrl || cur.avatarUrl
    };
    return reorderByReferenceList(mergedList, referenceOrder);
  }
  if (referenceOrder && referenceOrder.length > 0) {
    const combined = [...dedupedExternal, facultyAuthor];
    return reorderByReferenceList(combined, referenceOrder);
  }
  if (typeof pub.authorPosition === "number" && pub.authorPosition >= 0) {
    const idx = Math.min(pub.authorPosition, dedupedExternal.length);
    return [
      ...dedupedExternal.slice(0, idx),
      facultyAuthor,
      ...dedupedExternal.slice(idx)
    ];
  }
  if (pub.authorshipRole === "First Author") {
    return [facultyAuthor, ...dedupedExternal];
  }
  return [...dedupedExternal, facultyAuthor];
}
function reorderByReferenceList(authors, referenceOrder) {
  if (!referenceOrder || referenceOrder.length === 0) return authors;
  const getRank = (author) => {
    const idx = referenceOrder.findIndex(
      (refName) => isSameAuthorOnPaper(author.name, refName)
    );
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  return authors.map((author, origIdx) => ({ author, origIdx, rank: getRank(author) })).sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx).map((item) => item.author);
}
function mergePublicationRecords(primary, secondary) {
  const priCit = Number(primary.citations || 0);
  const secCit = Number(secondary.citations || 0);
  const duplicateCitationsRemoved = Math.min(priCit, secCit);
  const bestCit = Math.max(priCit, secCit);
  const priRank = QUARTILE_RANK[primary.quartile] ?? 5;
  const secRank = QUARTILE_RANK[secondary.quartile] ?? 5;
  const bestQuartile = secRank < priRank ? secondary.quartile : primary.quartile;
  const priGeneric = isGenericVenueName(primary.venue);
  const secGeneric = isGenericVenueName(secondary.venue);
  const bestVenue = !priGeneric ? primary.venue : !secGeneric ? secondary.venue : primary.venue || secondary.venue;
  const priTrunc = hasTrailingTruncation(primary.title);
  const secTrunc = hasTrailingTruncation(secondary.title);
  const bestTitle = priTrunc && !secTrunc ? secondary.title : secTrunc && !priTrunc ? primary.title : !priGeneric && secGeneric ? primary.title : priGeneric && !secGeneric ? secondary.title : primary.title.length >= secondary.title.length ? primary.title : secondary.title;
  const bestYear = !priTrunc && !priGeneric && primary.year > 0 ? primary.year : !secTrunc && !secGeneric && secondary.year > 0 ? secondary.year : primary.year > 0 ? primary.year : secondary.year;
  const priOrderScore = getPublicationAuthorOrderScore(primary);
  const secOrderScore = getPublicationAuthorOrderScore(secondary);
  const orderBase = priOrderScore >= secOrderScore ? primary : secondary;
  const orderOther = priOrderScore >= secOrderScore ? secondary : primary;
  const otherIsTruncatedOrAbbrev = hasTrailingTruncation(orderOther.title) || !orderOther.doi && Boolean(orderBase.doi) || hasCompactInitialAbbreviation(orderOther.coAuthors || []);
  const allowAppendFromOther = !otherIsTruncatedOrAbbrev;
  const merged = {
    ...primary,
    title: bestTitle,
    citations: bestCit,
    quartile: bestQuartile,
    venue: bestVenue,
    year: bestYear,
    doi: primary.doi || secondary.doi,
    url: primary.url || secondary.url,
    openAccess: Boolean(primary.openAccess || secondary.openAccess),
    impactFactor: primary.impactFactor !== void 0 && secondary.impactFactor !== void 0 ? Math.max(primary.impactFactor, secondary.impactFactor) : primary.impactFactor ?? secondary.impactFactor,
    authorPosition: orderBase.authorPosition ?? orderOther.authorPosition,
    coAuthors: mergeCoAuthors(orderBase.coAuthors || [], orderOther.coAuthors || [], {
      allowAppendNew: allowAppendFromOther
    })
  };
  return { merged, duplicateCitationsRemoved };
}
function aggregateDepartmentResearcherProfiles(department, facultyEntries, viewerUid, referenceProfiles, authorOrderByDoi) {
  const facultyAnalytics = [];
  const dedupedPublications = [];
  const doiIndex = /* @__PURE__ */ new Map();
  const titleIndex = /* @__PURE__ */ new Map();
  const referenceOrderByDoi = /* @__PURE__ */ new Map();
  const referenceOrderByTitle = /* @__PURE__ */ new Map();
  const referenceOrderScoreByDoi = /* @__PURE__ */ new Map();
  const referenceOrderScoreByTitle = /* @__PURE__ */ new Map();
  if (authorOrderByDoi && authorOrderByDoi.size > 0) {
    for (const [rawDoi, names] of authorOrderByDoi.entries()) {
      const doiKey = normalizeDoiKey(rawDoi);
      if (doiKey && Array.isArray(names) && names.length >= 1) {
        referenceOrderByDoi.set(doiKey, names);
        referenceOrderScoreByDoi.set(doiKey, 1e6);
      }
    }
  }
  const registerReferenceOrder = (ownerName, pub) => {
    const cleanOwner = String(ownerName || "").trim();
    const rawList = (pub.coAuthors || []).map((ca) => String(ca.name || "").trim()).filter(Boolean);
    if (rawList.length === 0 && !cleanOwner) return;
    let fullOrder = null;
    if (cleanOwner) {
      const ownerIdx = rawList.findIndex((nm) => isSameAuthorOnPaper(nm, cleanOwner));
      if (ownerIdx !== -1) {
        fullOrder = rawList;
      } else if (typeof pub.authorPosition === "number" && pub.authorPosition >= 0) {
        const clamped = Math.min(pub.authorPosition, rawList.length);
        fullOrder = [...rawList.slice(0, clamped), cleanOwner, ...rawList.slice(clamped)];
      } else if (pub.authorshipRole === "First Author") {
        fullOrder = [cleanOwner, ...rawList];
      }
    } else if (rawList.length >= 2) {
      fullOrder = rawList;
    }
    if (!fullOrder || fullOrder.length < 2) return;
    const dedupedOrder = [];
    for (const nm of fullOrder) {
      if (!dedupedOrder.some((ex) => isSameAuthorOnPaper(ex, nm))) {
        dedupedOrder.push(nm);
      }
    }
    const score = getPublicationAuthorOrderScore(pub) + (pub.authorshipRole === "First Author" ? 400 : 0) + (typeof pub.authorPosition === "number" && pub.authorPosition >= 0 ? 500 : 0);
    const doiKey = normalizeDoiKey(pub.doi);
    if (doiKey && score > (referenceOrderScoreByDoi.get(doiKey) ?? -1)) {
      referenceOrderScoreByDoi.set(doiKey, score);
      referenceOrderByDoi.set(doiKey, dedupedOrder);
    }
    const tKey = normalizeTitleKey(pub.title);
    if (tKey && score > (referenceOrderScoreByTitle.get(tKey) ?? -1)) {
      referenceOrderScoreByTitle.set(tKey, score);
      referenceOrderByTitle.set(tKey, dedupedOrder);
    }
  };
  for (const fe of facultyEntries) {
    if (!fe.profile) continue;
    const ownerName = fe.profile.name || fe.record.name;
    for (const p of fe.profile.publications || []) {
      registerReferenceOrder(ownerName, p);
    }
  }
  if (referenceProfiles && referenceProfiles.length > 0) {
    for (const rp of referenceProfiles) {
      if (!rp?.publications) continue;
      for (const p of rp.publications) {
        registerReferenceOrder(rp.name, p);
      }
    }
  }
  let combinedPublicationsRaw = 0;
  let sharedDuplicateCitationsRemoved = 0;
  let facultyCombinedCitations = 0;
  const fieldFrequency = /* @__PURE__ */ new Map();
  const rawYearlyCitations = /* @__PURE__ */ new Map();
  const rawYearlyPapers = /* @__PURE__ */ new Map();
  const normalizeUniName = (val) => String(val || "").replace(/\s*\([A-Z]{2,8}\)\s*/g, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const preLocationCandidates = [];
  for (const entry of facultyEntries) {
    const prof = entry.profile;
    if (prof && (prof.homeUniversity || prof.homeCountry)) {
      preLocationCandidates.push({
        homeUniversityId: prof.homeUniversityId,
        homeUniversity: prof.homeUniversity,
        homeCity: prof.homeCity,
        homeCountry: prof.homeCountry,
        homeLat: prof.homeLat,
        homeLng: prof.homeLng,
        verifiedDomain: prof.verifiedDomain
      });
    }
  }
  const normDeptUni = normalizeUniName(department.universityName);
  const preMatchedLocation = preLocationCandidates.find((loc) => {
    const locNorm = normalizeUniName(loc.homeUniversity);
    return Boolean(locNorm && normDeptUni) && (locNorm.includes(normDeptUni) || normDeptUni.includes(locNorm));
  });
  const preFallbackGeo = preLocationCandidates.find(
    (loc) => department.country && loc.homeCountry.toLowerCase().trim() === department.country.toLowerCase().trim()
  ) || preLocationCandidates[0];
  const resolvedHomeLocation = preMatchedLocation || {
    homeUniversityId: department.departmentId,
    homeUniversity: department.universityName,
    homeCity: department.city || preFallbackGeo?.homeCity || "Global",
    homeCountry: department.country || preFallbackGeo?.homeCountry || "Global",
    homeLat: preFallbackGeo?.homeLat || 20,
    homeLng: preFallbackGeo?.homeLng || 0,
    verifiedDomain: department.website || ""
  };
  const deptHomeUniversityId = resolvedHomeLocation.homeUniversityId || department.departmentId;
  const deptHomeUniversity = department.universityName || resolvedHomeLocation.homeUniversity;
  const deptHomeCity = department.city || resolvedHomeLocation.homeCity || "Global";
  const deptHomeCountry = department.country || resolvedHomeLocation.homeCountry || "Global";
  const deptHomeLat = resolvedHomeLocation.homeLat || 20;
  const deptHomeLng = resolvedHomeLocation.homeLng || 0;
  let deptHomeCountryCode = deptHomeCountry ? deptHomeCountry.slice(0, 2).toUpperCase() : "UN";
  let deptHomeContinent = "Asia";
  for (const entry of facultyEntries) {
    const pubs = entry.profile?.publications || [];
    for (const p of pubs) {
      const sample = p.authorAffiliation && p.authorAffiliation.country.toLowerCase().trim() === deptHomeCountry.toLowerCase().trim() && p.authorAffiliation || (p.coAuthors || []).find(
        (ca) => ca.country.toLowerCase().trim() === deptHomeCountry.toLowerCase().trim() && ca.countryCode && ca.countryCode !== "UN"
      );
      if (sample && sample.countryCode && sample.countryCode !== "UN") {
        deptHomeCountryCode = sample.countryCode;
        deptHomeContinent = sample.continent || deptHomeContinent;
        break;
      }
    }
    if (deptHomeCountryCode !== "UN" && deptHomeCountryCode.length === 2) break;
  }
  const isDepartmentHomeUniversity = (uniName) => {
    const norm = normalizeUniName(uniName || "");
    return Boolean(
      norm && normDeptUni && (norm === normDeptUni || norm.includes(normDeptUni) || normDeptUni.includes(norm))
    );
  };
  const compactAvatarUrl = (rawUrl, scholarUserId, name) => {
    const clean = String(rawUrl || "").trim();
    const id = String(scholarUserId || "").trim();
    if (clean && !clean.startsWith("data:")) {
      return clean;
    }
    if (id) {
      return `/api/scholar/avatar?userId=${encodeURIComponent(id)}&name=${encodeURIComponent(
        String(name || "").trim()
      )}`;
    }
    return void 0;
  };
  const deptFacultyLookup = facultyEntries.map((fe) => {
    const sid = String(fe.record.scholarUserId || "").trim();
    const nm = fe.profile?.name || fe.record.name || "";
    return {
      scholarUserIdLower: sid.toLowerCase(),
      scholarUserId: sid,
      name: nm,
      avatarUrl: compactAvatarUrl(fe.profile?.avatarUrl || fe.record.avatarUrl, sid, nm),
      orcid: fe.profile?.orcid || void 0
    };
  });
  const findRegisteredDepartmentFaculty = (name, scholarUserId) => {
    const idLower = String(scholarUserId || "").trim().toLowerCase();
    if (idLower) {
      const byId = deptFacultyLookup.find(
        (f) => f.scholarUserIdLower && f.scholarUserIdLower === idLower
      );
      if (byId) return byId;
    }
    const cleanName = String(name || "").trim();
    if (!cleanName || isBareInitialName(cleanName)) return void 0;
    const matches = deptFacultyLookup.filter(
      (f) => f.name && isSameResearcherName(f.name, cleanName)
    );
    return matches.length === 1 ? matches[0] : void 0;
  };
  for (const entry of facultyEntries) {
    const rec = entry.record;
    const prof = entry.profile;
    if (!prof) {
      facultyAnalytics.push({
        ...rec,
        fields: [],
        totalCitations: 0,
        hIndex: 0,
        i10Index: 0,
        publicationCount: 0,
        q1Count: 0,
        q2Count: 0,
        conferenceCount: 0,
        lastSyncedAt: entry.syncedAt,
        syncStatus: "unavailable"
      });
      continue;
    }
    const pubs = normalizePublicationsVenueConsistency(prof.publications || []);
    combinedPublicationsRaw += pubs.length;
    const pubSumForFaculty = pubs.reduce((acc, p) => acc + (p.citations || 0), 0);
    const officialTotal = prof.officialMetrics?.totalCitations ?? pubSumForFaculty;
    const facultyTotalCitations = Math.max(officialTotal, pubSumForFaculty);
    facultyCombinedCitations += facultyTotalCitations;
    const facultyHIndex = prof.officialMetrics?.hIndex ?? calculateHIndex(pubs.map((p) => p.citations || 0));
    const facultyI10Index = prof.officialMetrics?.i10Index ?? pubs.filter((p) => (p.citations || 0) >= 10).length;
    const facultyDisplayName = prof.name || rec.name;
    const facultyUnlistedAffiliation = {
      name: facultyDisplayName,
      universityId: "unlisted",
      universityName: "",
      city: "",
      country: "",
      countryCode: "UN",
      continent: deptHomeContinent,
      lat: 0,
      lng: 0,
      isHomeInstitution: false,
      isDepartmentFaculty: true,
      scholarUserId: rec.scholarUserId,
      ...prof.orcid ? { orcid: prof.orcid } : {},
      ...compactAvatarUrl(prof.avatarUrl || rec.avatarUrl, rec.scholarUserId, facultyDisplayName) ? {
        avatarUrl: compactAvatarUrl(
          prof.avatarUrl || rec.avatarUrl,
          rec.scholarUserId,
          facultyDisplayName
        )
      } : {}
    };
    let q1Count = 0;
    let q2Count = 0;
    let conferenceCount = 0;
    for (const pub of pubs) {
      const cat = getPublicationPortfolioCategory(pub);
      if (cat === "Q1") q1Count++;
      else if (cat === "Q2") q2Count++;
      else if (cat === "Conference") conferenceCount++;
      const normalizedExternalCoAuthors = (pub.coAuthors || []).map(
        (ca) => {
          const matchesHomeUni = isDepartmentHomeUniversity(ca.universityName);
          const matchedFaculty = findRegisteredDepartmentFaculty(
            ca.name,
            ca.scholarUserId
          );
          const cleanCaAvatar = compactAvatarUrl(
            ca.avatarUrl,
            ca.scholarUserId || matchedFaculty?.scholarUserId,
            ca.name
          );
          const { avatarUrl: _ignoredAvatar, ...caWithoutAvatar } = ca;
          return {
            ...caWithoutAvatar,
            ...cleanCaAvatar ? { avatarUrl: cleanCaAvatar } : {},
            ...matchesHomeUni ? { universityId: deptHomeUniversityId } : {},
            isHomeInstitution: matchesHomeUni,
            ...matchedFaculty ? {
              isDepartmentFaculty: true,
              scholarUserId: ca.scholarUserId || matchedFaculty.scholarUserId,
              ...matchedFaculty.avatarUrl && !cleanCaAvatar ? { avatarUrl: matchedFaculty.avatarUrl } : {},
              ...matchedFaculty.orcid && !ca.orcid ? { orcid: matchedFaculty.orcid } : {}
            } : {}
          };
        }
      );
      const existingSelfOnPaper = normalizedExternalCoAuthors.find(
        (ca) => rec.scholarUserId && ca.scholarUserId && ca.scholarUserId.toLowerCase() === rec.scholarUserId.toLowerCase() || isSameResearcherName(ca.name, facultyDisplayName)
      );
      const paperAffSource = hasValidInstitutionName(
        pub.authorAffiliation?.universityName,
        pub.authorAffiliation?.universityId
      ) ? pub.authorAffiliation : existingSelfOnPaper && hasValidInstitutionName(
        existingSelfOnPaper.universityName,
        existingSelfOnPaper.universityId
      ) ? existingSelfOnPaper : facultyUnlistedAffiliation;
      const paperAffMatchesDept = isDepartmentHomeUniversity(
        paperAffSource.universityName
      );
      const facultyCompactAvatar = compactAvatarUrl(
        prof.avatarUrl || rec.avatarUrl || paperAffSource.avatarUrl,
        rec.scholarUserId,
        facultyDisplayName
      );
      const { avatarUrl: _paperAffAvatar, ...paperAffWithoutAvatar } = paperAffSource;
      const paperFacultyAuthorEntry = {
        ...paperAffWithoutAvatar,
        name: facultyDisplayName,
        ...paperAffMatchesDept ? { universityId: deptHomeUniversityId } : {},
        isHomeInstitution: paperAffMatchesDept,
        isDepartmentFaculty: true,
        scholarUserId: rec.scholarUserId,
        ...prof.orcid || paperAffSource.orcid ? { orcid: prof.orcid || paperAffSource.orcid } : {},
        ...facultyCompactAvatar ? { avatarUrl: facultyCompactAvatar } : {}
      };
      const refOrder = (normalizeDoiKey(pub.doi) ? referenceOrderByDoi.get(normalizeDoiKey(pub.doi)) : void 0) || (normalizeTitleKey(pub.title) ? referenceOrderByTitle.get(normalizeTitleKey(pub.title)) : void 0);
      const pubAffCompactAvatar = pub.authorAffiliation ? compactAvatarUrl(
        pub.authorAffiliation.avatarUrl,
        pub.authorAffiliation.scholarUserId || rec.scholarUserId,
        pub.authorAffiliation.name || facultyDisplayName
      ) : void 0;
      const pubWithFacultyAuthor = {
        ...pub,
        ...pub.authorAffiliation ? {
          authorAffiliation: {
            ...(({ avatarUrl: _a, ...rest }) => rest)(pub.authorAffiliation),
            ...pubAffCompactAvatar ? { avatarUrl: pubAffCompactAvatar } : {},
            ...isDepartmentHomeUniversity(pub.authorAffiliation.universityName) ? { universityId: deptHomeUniversityId, isHomeInstitution: true } : { isHomeInstitution: false },
            isDepartmentFaculty: true
          }
        } : {},
        coAuthors: insertFacultyAuthorInOrder(
          normalizedExternalCoAuthors,
          paperFacultyAuthorEntry,
          pub,
          refOrder
        )
      };
      const doiKey = normalizeDoiKey(pub.doi);
      const tKey = normalizeTitleKey(pub.title);
      let matchIdx;
      if (doiKey && doiIndex.has(doiKey)) {
        matchIdx = doiIndex.get(doiKey);
      } else if (tKey && titleIndex.has(tKey)) {
        const candidates = titleIndex.get(tKey);
        matchIdx = candidates.find(
          (idx) => arePublicationRecordsDuplicate(dedupedPublications[idx], pubWithFacultyAuthor)
        );
      }
      if (matchIdx === void 0) {
        const pubNormLen = normalizeFullTitleKey(pubWithFacultyAuthor.title).length;
        if (pubNormLen >= 40) {
          const prefixIdx = dedupedPublications.findIndex(
            (existingPub) => arePublicationRecordsDuplicate(existingPub, pubWithFacultyAuthor)
          );
          if (prefixIdx !== -1) {
            matchIdx = prefixIdx;
          }
        }
      }
      if (matchIdx !== void 0) {
        const { merged, duplicateCitationsRemoved } = mergePublicationRecords(
          dedupedPublications[matchIdx],
          pubWithFacultyAuthor
        );
        dedupedPublications[matchIdx] = merged;
        sharedDuplicateCitationsRemoved += duplicateCitationsRemoved;
        if (doiKey && !doiIndex.has(doiKey)) {
          doiIndex.set(doiKey, matchIdx);
        }
        const mergedKey = normalizeTitleKey(merged.title);
        if (mergedKey && mergedKey !== tKey) {
          const arr = titleIndex.get(mergedKey) || [];
          if (!arr.includes(matchIdx)) {
            arr.push(matchIdx);
            titleIndex.set(mergedKey, arr);
          }
        }
      } else {
        const nextIdx = dedupedPublications.length;
        const normalizedCopy = {
          ...pubWithFacultyAuthor,
          id: `${prof.scholarUserId || rec.scholarUserId}__${pub.id}`
        };
        dedupedPublications.push(normalizedCopy);
        if (doiKey) doiIndex.set(doiKey, nextIdx);
        if (tKey) {
          const arr = titleIndex.get(tKey) || [];
          arr.push(nextIdx);
          titleIndex.set(tKey, arr);
        }
      }
    }
    for (const f of prof.fields || []) {
      const cleanField = String(f || "").trim();
      if (cleanField) {
        fieldFrequency.set(cleanField, (fieldFrequency.get(cleanField) || 0) + 1);
      }
    }
    if (prof.officialMetrics?.citationsByYear) {
      for (const [yrStr, val] of Object.entries(prof.officialMetrics.citationsByYear)) {
        const yr = Number(yrStr);
        if (Number.isFinite(yr) && yr > 1950) {
          rawYearlyCitations.set(yr, (rawYearlyCitations.get(yr) || 0) + Number(val || 0));
        }
      }
    }
    facultyAnalytics.push({
      ...rec,
      name: prof.name || rec.name,
      affiliation: prof.affiliation || rec.affiliation || "",
      avatarUrl: compactAvatarUrl(
        prof.avatarUrl || rec.avatarUrl,
        rec.scholarUserId,
        prof.name || rec.name
      ) || "",
      scholarUrl: prof.scholarUrl || rec.scholarUrl || "",
      homeUniversity: prof.homeUniversity,
      homeCountry: prof.homeCountry,
      fields: prof.fields || [],
      totalCitations: facultyTotalCitations,
      hIndex: facultyHIndex,
      i10Index: facultyI10Index,
      publicationCount: pubs.length,
      q1Count,
      q2Count,
      conferenceCount,
      lastSyncedAt: entry.syncedAt,
      syncStatus: "live"
    });
  }
  for (let i = 0; i < dedupedPublications.length; i++) {
    const pub = dedupedPublications[i];
    const doiKey = normalizeDoiKey(pub.doi);
    const tKey = normalizeTitleKey(pub.title);
    const refOrder = (doiKey ? referenceOrderByDoi.get(doiKey) : void 0) || (tKey ? referenceOrderByTitle.get(tKey) : void 0);
    if (refOrder && refOrder.length > 0 && pub.coAuthors.length > 1) {
      dedupedPublications[i] = {
        ...pub,
        coAuthors: reorderByReferenceList(pub.coAuthors, refOrder)
      };
    }
  }
  dedupedPublications.sort((a, b) => (b.citations || 0) - (a.citations || 0) || (b.year || 0) - (a.year || 0));
  const hasCustomFacultyOrder = facultyAnalytics.some(
    (f) => typeof f.sortOrder === "number" && Number.isFinite(f.sortOrder)
  );
  facultyAnalytics.sort((a, b) => {
    if (hasCustomFacultyOrder) {
      const orderA = typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const orderB = typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
    }
    return b.totalCitations - a.totalCitations || b.hIndex - a.hIndex;
  });
  const dedupPubCitSum = dedupedPublications.reduce(
    (sum, p) => sum + (p.citations || 0),
    0
  );
  const deduplicatedCitations = facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === "live" ? Math.max(dedupPubCitSum, facultyCombinedCitations) : Math.max(
    dedupPubCitSum,
    Math.max(0, facultyCombinedCitations - sharedDuplicateCitationsRemoved)
  );
  const departmentHIndex = facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === "live" ? Math.max(
    facultyAnalytics[0].hIndex,
    calculateHIndex(dedupedPublications.map((p) => p.citations || 0))
  ) : calculateHIndex(dedupedPublications.map((p) => p.citations || 0));
  const departmentI10Index = facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === "live" ? Math.max(
    facultyAnalytics[0].i10Index,
    dedupedPublications.filter((p) => (p.citations || 0) >= 10).length
  ) : dedupedPublications.filter((p) => (p.citations || 0) >= 10).length;
  for (const pub of dedupedPublications) {
    if (pub.year > 1950 && pub.year <= (/* @__PURE__ */ new Date()).getFullYear() + 1) {
      rawYearlyPapers.set(pub.year, (rawYearlyPapers.get(pub.year) || 0) + 1);
    }
  }
  const dedupRatio = facultyCombinedCitations > 0 && deduplicatedCitations < facultyCombinedCitations ? deduplicatedCitations / facultyCombinedCitations : 1;
  const citationsByYear = {};
  for (const [yr, count] of rawYearlyCitations.entries()) {
    citationsByYear[yr] = Math.round(count * dedupRatio);
  }
  const papersByYear = {};
  for (const [yr, count] of rawYearlyPapers.entries()) {
    papersByYear[yr] = count;
  }
  for (const pub of dedupedPublications) {
    if (pub.authorAffiliation) {
      pub.authorAffiliation = {
        ...pub.authorAffiliation,
        isHomeInstitution: isDepartmentHomeUniversity(
          pub.authorAffiliation.universityName
        )
      };
    }
    pub.coAuthors = (pub.coAuthors || []).map((ca) => ({
      ...ca,
      isHomeInstitution: isDepartmentHomeUniversity(ca.universityName)
    }));
  }
  const bestLocation = resolvedHomeLocation;
  const topFields = Array.from(fieldFrequency.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([field]) => field);
  const officialMetrics = {
    totalCitations: deduplicatedCitations,
    hIndex: departmentHIndex,
    i10Index: departmentI10Index,
    citationsByYear,
    papersByYear
  };
  const aggregatedProfile = {
    id: `dept-${department.departmentId}`,
    scholarUserId: department.departmentId,
    scholarUrl: department.website || "",
    name: department.departmentName,
    affiliation: department.universityName,
    homeUniversityId: bestLocation.homeUniversityId || department.departmentId,
    homeUniversity: department.universityName || bestLocation.homeUniversity,
    homeCity: department.city || bestLocation.homeCity || "Global",
    homeCountry: department.country || bestLocation.homeCountry || "Global",
    homeLat: bestLocation.homeLat || 20,
    homeLng: bestLocation.homeLng || 0,
    verifiedDomain: department.website || bestLocation.verifiedDomain || "",
    fields: topFields,
    officialMetrics,
    publications: dedupedPublications
  };
  const lastUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
  return {
    department: {
      ...department,
      country: department.country || bestLocation.homeCountry || "",
      city: department.city || bestLocation.homeCity || "",
      facultyCount: facultyAnalytics.length
    },
    aggregatedProfile,
    facultyAnalytics,
    metrics: {
      facultyCount: facultyAnalytics.length,
      deduplicatedPublications: dedupedPublications.length,
      combinedPublicationsRaw,
      deduplicatedCitations,
      facultyCombinedCitations,
      departmentHIndex,
      departmentI10Index
    },
    lastUpdatedAt,
    isOwner: Boolean(viewerUid && department.ownerUid === viewerUid)
  };
}
function reconstructFacultyProfileFromDepartmentPayload(payload, faculty) {
  const cleanId = String(faculty?.scholarUserId || "").trim();
  const cleanIdLower = cleanId.toLowerCase();
  if (!payload || !cleanIdLower) return null;
  const row = (payload.facultyAnalytics || []).find(
    (f) => String(f.scholarUserId || "").trim().toLowerCase() === cleanIdLower
  );
  if (!row || row.syncStatus !== "live") return null;
  const prefixLower = `${cleanIdLower}__`;
  const extractedPubs = [];
  for (const pub of payload.aggregatedProfile?.publications || []) {
    const pubIdLower = String(pub.id || "").toLowerCase();
    const matchesOwnerAffil = String(pub.authorAffiliation?.scholarUserId || "").trim().toLowerCase() === cleanIdLower;
    const matchesCoAuthor = (pub.coAuthors || []).some(
      (ca) => String(ca.scholarUserId || "").trim().toLowerCase() === cleanIdLower
    );
    if (pubIdLower.startsWith(prefixLower) || matchesOwnerAffil || matchesCoAuthor) {
      extractedPubs.push(pub);
    }
  }
  if (extractedPubs.length === 0 && (row.publicationCount || 0) > 0) {
    return null;
  }
  const papersByYear = {};
  for (const pub of extractedPubs) {
    if (pub.year > 1950 && pub.year <= (/* @__PURE__ */ new Date()).getFullYear() + 1) {
      papersByYear[pub.year] = (papersByYear[pub.year] || 0) + 1;
    }
  }
  const homeUni = row.homeUniversity || payload.department?.universityName || payload.aggregatedProfile?.homeUniversity || "";
  const homeCountry = row.homeCountry || payload.department?.country || payload.aggregatedProfile?.homeCountry || "Global";
  const profile = {
    id: cleanId,
    scholarUserId: cleanId,
    scholarUrl: row.scholarUrl || faculty.scholarUrl || `https://scholar.google.com/citations?user=${encodeURIComponent(cleanId)}&hl=en`,
    name: row.name || faculty.name || cleanId,
    affiliation: row.affiliation || faculty.affiliation || homeUni,
    avatarUrl: row.avatarUrl || faculty.avatarUrl || `/api/scholar/avatar?userId=${encodeURIComponent(cleanId)}&name=${encodeURIComponent(
      row.name || faculty.name || cleanId
    )}`,
    homeUniversityId: (homeUni ? homeUni.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") : "") || payload.aggregatedProfile?.homeUniversityId || cleanIdLower,
    homeUniversity: homeUni,
    homeCity: payload.department?.city || payload.aggregatedProfile?.homeCity || "Global",
    homeCountry,
    homeLat: payload.aggregatedProfile?.homeLat || 20,
    homeLng: payload.aggregatedProfile?.homeLng || 0,
    verifiedDomain: payload.aggregatedProfile?.verifiedDomain || "",
    fields: Array.isArray(row.fields) ? row.fields : [],
    officialMetrics: {
      totalCitations: row.totalCitations || 0,
      hIndex: row.hIndex || 0,
      i10Index: row.i10Index || 0,
      ...Object.keys(papersByYear).length > 0 ? { papersByYear } : {}
    },
    publications: extractedPubs
  };
  return {
    profile,
    syncedAt: row.lastSyncedAt || payload.lastUpdatedAt || (/* @__PURE__ */ new Date()).toISOString()
  };
}

// src/server/departmentStore.ts
var DepartmentValidationError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 400;
  }
};
var DepartmentForbiddenError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 403;
  }
};
var DepartmentNotFoundError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 404;
  }
};
var DepartmentConflictError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 409;
  }
};
var DepartmentStore = class {
  constructor(options) {
    this.mirror = { departments: {}, faculty: {} };
    this.listCache = null;
    this.listCacheTtlMs = 60 * 1e3;
    this.firestoreDocBase = options.firestoreDocBase.replace(/\/$/, "");
    this.getBridgeToken = options.getBridgeToken;
    this.mirrorFilePath = options.mirrorFilePath || path2.join(process.cwd(), "src/data/departmentsStore.json");
    this.loadMirrorFromDisk();
  }
  loadMirrorFromDisk() {
    try {
      if (fs2.existsSync(this.mirrorFilePath)) {
        const parsed = JSON.parse(fs2.readFileSync(this.mirrorFilePath, "utf8"));
        if (parsed && typeof parsed === "object") {
          if (parsed.departments && typeof parsed.departments === "object") {
            this.mirror.departments = parsed.departments;
          }
          if (parsed.faculty && typeof parsed.faculty === "object") {
            this.mirror.faculty = parsed.faculty;
          }
        }
      }
    } catch {
    }
  }
  persistMirrorToDisk() {
    try {
      const dir = path2.dirname(this.mirrorFilePath);
      if (!fs2.existsSync(dir)) {
        fs2.mkdirSync(dir, { recursive: true });
      }
      fs2.writeFileSync(this.mirrorFilePath, JSON.stringify(this.mirror, null, 2), "utf8");
    } catch {
    }
  }
  invalidateListCache() {
    this.listCache = null;
  }
  findFacultyByScholarId(scholarUserId) {
    const cleanId = String(scholarUserId || "").trim();
    if (!cleanId) return null;
    for (const [deptId, facMap] of Object.entries(this.mirror.faculty || {})) {
      if (!this.mirror.departments?.[deptId]) continue;
      const fac = facMap?.[cleanId];
      if (fac && fac.name) {
        const dept = this.mirror.departments[deptId];
        return {
          name: fac.name,
          affiliation: fac.affiliation || dept?.universityName || "",
          universityName: dept?.universityName || ""
        };
      }
    }
    return null;
  }
  async upsertFirestoreDoc(docPath, data) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const fields = {};
      for (const [k, v] of Object.entries(data)) {
        if (v !== void 0) fields[k] = toFirestoreValue(v);
      }
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fields })
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        console.warn(`[DepartmentStore] Firestore PATCH ${docPath} failed (${resp.status}):`, text.slice(0, 200));
        return false;
      }
      return true;
    } catch (err) {
      console.warn(`[DepartmentStore] Firestore PATCH ${docPath} error:`, err);
      return false;
    }
  }
  async getFirestoreDoc(docPath) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return "UNAVAILABLE";
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (resp.status === 404) return null;
      if (!resp.ok) return "UNAVAILABLE";
      const doc = await resp.json();
      return fromFirestoreFields(doc.fields);
    } catch {
      return "UNAVAILABLE";
    }
  }
  async listFirestoreCollection(collectionPath) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return "UNAVAILABLE";
      const resp = await fetch(`${this.firestoreDocBase}/${collectionPath}?pageSize=200`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (resp.status === 404) return [];
      if (!resp.ok) return "UNAVAILABLE";
      const json = await resp.json();
      const docs = Array.isArray(json.documents) ? json.documents : [];
      return docs.map((d) => ({
        id: String(d.name || "").split("/").pop() || "",
        data: fromFirestoreFields(d.fields)
      }));
    } catch {
      return "UNAVAILABLE";
    }
  }
  async deleteFirestoreDoc(docPath) {
    try {
      const token = await this.getBridgeToken();
      if (!token) return false;
      const resp = await fetch(`${this.firestoreDocBase}/${docPath}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` }
      });
      return resp.ok || resp.status === 404;
    } catch {
      return false;
    }
  }
  sanitizeLogoUrl(raw) {
    const val = String(raw || "").trim();
    if (!val) return "";
    if (val.startsWith("https://") || val.startsWith("http://") || val.startsWith("data:image/") || val.startsWith("/api/") || val.startsWith("/assets/")) {
      return val.slice(0, 15e4);
    }
    return "";
  }
  mapRawDepartment(raw, idFallback) {
    const logoUrl = typeof raw.logoUrl === "string" ? this.sanitizeLogoUrl(raw.logoUrl) : "";
    return {
      departmentId: String(raw.departmentId || idFallback),
      departmentName: String(raw.departmentName || "").trim(),
      universityName: String(raw.universityName || "").trim(),
      ...logoUrl ? { logoUrl } : {},
      ...typeof raw.country === "string" && raw.country ? { country: raw.country } : {},
      ...typeof raw.city === "string" && raw.city ? { city: raw.city } : {},
      ...typeof raw.website === "string" && raw.website ? { website: raw.website } : {},
      ownerUid: String(raw.ownerUid || ""),
      ownerName: String(raw.ownerName || "Department Admin"),
      facultyCount: Number(raw.facultyCount || 0),
      createdAt: String(raw.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      updatedAt: String(raw.updatedAt || raw.createdAt || (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  mapRawFaculty(raw, idFallback, deptId) {
    return {
      scholarUserId: String(raw.scholarUserId || idFallback),
      departmentId: String(raw.departmentId || deptId),
      ...typeof raw.ownerUid === "string" && raw.ownerUid ? { ownerUid: raw.ownerUid } : {},
      name: String(raw.name || idFallback).trim(),
      ...typeof raw.designation === "string" && raw.designation ? { designation: raw.designation } : {},
      ...typeof raw.affiliation === "string" && raw.affiliation ? { affiliation: raw.affiliation } : {},
      ...typeof raw.avatarUrl === "string" && raw.avatarUrl ? { avatarUrl: raw.avatarUrl } : {},
      ...typeof raw.scholarUrl === "string" && raw.scholarUrl ? { scholarUrl: raw.scholarUrl } : {},
      ...typeof raw.addedByUid === "string" && raw.addedByUid ? { addedByUid: raw.addedByUid } : {},
      ...typeof raw.addedAt === "string" && raw.addedAt ? { addedAt: raw.addedAt } : {},
      ...typeof raw.updatedAt === "string" && raw.updatedAt ? { updatedAt: raw.updatedAt } : {},
      ...typeof raw.sortOrder === "number" && Number.isFinite(raw.sortOrder) ? { sortOrder: Math.max(0, Math.min(500, Math.trunc(raw.sortOrder))) } : {}
    };
  }
  async listDepartments(query) {
    const q = String(query || "").trim().toLowerCase();
    let withFaculty;
    if (this.listCache && Date.now() - this.listCache.timestamp < this.listCacheTtlMs) {
      withFaculty = this.listCache.items;
    } else {
      const remote = await this.listFirestoreCollection("departments");
      let departments;
      if (remote !== "UNAVAILABLE") {
        departments = remote.map((row) => this.mapRawDepartment(row.data, row.id)).filter((d) => d.departmentId && d.departmentName && d.universityName);
        const nextMirror = {};
        for (const d of departments) {
          nextMirror[d.departmentId] = d;
        }
        this.mirror.departments = nextMirror;
        this.persistMirrorToDisk();
      } else {
        departments = Object.values(this.mirror.departments);
      }
      withFaculty = await Promise.all(
        departments.map(async (dept) => {
          const fac = await this.listDepartmentFaculty(dept.departmentId);
          return {
            ...dept,
            facultyCount: fac.length || dept.facultyCount,
            faculty: fac
          };
        })
      );
      this.listCache = {
        timestamp: Date.now(),
        items: withFaculty
      };
    }
    const filtered = q ? withFaculty.filter((d) => {
      const hay = [
        d.departmentName,
        d.universityName,
        d.country,
        d.city,
        ...(d.faculty || []).flatMap((f) => [f.name, f.scholarUserId, f.designation])
      ].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    }) : withFaculty;
    return [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async getDepartment(departmentId) {
    const cleanId = departmentId.trim();
    if (!/^[a-zA-Z0-9_-]{2,128}$/.test(cleanId)) return null;
    const remote = await this.getFirestoreDoc(`departments/${encodeURIComponent(cleanId)}`);
    let dept = null;
    if (remote && remote !== "UNAVAILABLE") {
      dept = this.mapRawDepartment(remote, cleanId);
      this.mirror.departments[cleanId] = dept;
    } else if (remote === "UNAVAILABLE") {
      dept = this.mirror.departments[cleanId] || null;
    } else {
      delete this.mirror.departments[cleanId];
      return null;
    }
    if (!dept) return null;
    const faculty = await this.listDepartmentFaculty(cleanId);
    return {
      ...dept,
      facultyCount: faculty.length,
      faculty
    };
  }
  sortFacultyList(list) {
    if (!list.some((f) => typeof f.sortOrder === "number" && Number.isFinite(f.sortOrder))) {
      return list;
    }
    return [...list].sort((a, b) => {
      const orderA = typeof a.sortOrder === "number" && Number.isFinite(a.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const orderB = typeof b.sortOrder === "number" && Number.isFinite(b.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      return orderA - orderB;
    });
  }
  async listDepartmentFaculty(departmentId) {
    const cleanId = departmentId.trim();
    if (!cleanId) return [];
    const remote = await this.listFirestoreCollection(
      `departments/${encodeURIComponent(cleanId)}/faculty`
    );
    if (remote !== "UNAVAILABLE") {
      const list = this.sortFacultyList(
        remote.map((row) => this.mapRawFaculty(row.data, row.id, cleanId)).filter((f) => Boolean(f.scholarUserId))
      );
      const map = {};
      for (const f of list) map[f.scholarUserId] = f;
      this.mirror.faculty[cleanId] = map;
      this.persistMirrorToDisk();
      return list;
    }
    return this.sortFacultyList(Object.values(this.mirror.faculty[cleanId] || {}));
  }
  async findDuplicateDepartment(universityName, departmentName, excludeDepartmentId) {
    const cleanUni = String(universityName || "").trim();
    const cleanDept = String(departmentName || "").trim();
    if (!cleanUni || !cleanDept) return null;
    const remote = await this.listFirestoreCollection("departments");
    let departments;
    if (remote !== "UNAVAILABLE") {
      departments = remote.map((row) => this.mapRawDepartment(row.data, row.id)).filter((d) => d.departmentId && d.departmentName && d.universityName);
      const nextMirror = {};
      for (const d of departments) {
        nextMirror[d.departmentId] = d;
      }
      this.mirror.departments = nextMirror;
    } else {
      departments = Object.values(this.mirror.departments);
    }
    const candidate = { universityName: cleanUni, departmentName: cleanDept };
    return departments.find(
      (d) => d.departmentId !== excludeDepartmentId && isSameDepartmentIdentity(d, candidate)
    ) || null;
  }
  async createDepartment(input) {
    const departmentName = String(input.departmentName || "").trim().slice(0, 160);
    const universityName = String(input.universityName || "").trim().slice(0, 180);
    if (departmentName.length < 2) {
      throw new DepartmentValidationError("Department name must be at least 2 characters.");
    }
    if (universityName.length < 2) {
      throw new DepartmentValidationError("University name must be at least 2 characters.");
    }
    const ownerUid = String(input.ownerUid || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
    if (!ownerUid) {
      throw new DepartmentValidationError("Valid owner UID is required.");
    }
    const dedupFaculty = /* @__PURE__ */ new Map();
    for (const f of input.faculty || []) {
      const sid = String(f.scholarUserId || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) continue;
      if (!dedupFaculty.has(sid)) dedupFaculty.set(sid, { ...f, scholarUserId: sid });
    }
    if (dedupFaculty.size === 0) {
      throw new DepartmentValidationError("Add at least one valid Google Scholar faculty profile.");
    }
    if (dedupFaculty.size > 500) {
      throw new DepartmentValidationError("Departments may link up to 500 faculty profiles.");
    }
    const duplicate = await this.findDuplicateDepartment(universityName, departmentName);
    if (duplicate) {
      throw new DepartmentConflictError(
        `"${duplicate.departmentName}" at "${duplicate.universityName}" is already registered. Please delete the existing department registration before creating a new one.`
      );
    }
    const departmentId = slugifyDepartmentId(universityName, departmentName);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const sanitizedLogo = this.sanitizeLogoUrl(input.logoUrl);
    const deptDoc = {
      departmentId,
      departmentName,
      universityName,
      ...sanitizedLogo ? { logoUrl: sanitizedLogo } : {},
      ...input.country?.trim() ? { country: input.country.trim().slice(0, 100) } : {},
      ...input.city?.trim() ? { city: input.city.trim().slice(0, 100) } : {},
      ...input.website?.trim() ? { website: input.website.trim().slice(0, 300) } : {},
      ownerUid,
      ownerName: String(input.ownerName || "Department Coordinator").trim().slice(0, 160),
      facultyCount: dedupFaculty.size,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const { faculty: _ignored, ...firestoreDeptPayload } = deptDoc;
    await this.upsertFirestoreDoc(`departments/${encodeURIComponent(departmentId)}`, firestoreDeptPayload);
    this.mirror.departments[departmentId] = deptDoc;
    this.mirror.faculty[departmentId] = {};
    const createdFaculty = [];
    for (const f of dedupFaculty.values()) {
      const facDoc = {
        scholarUserId: f.scholarUserId,
        departmentId,
        ownerUid,
        name: String(f.name || f.scholarUserId).trim().slice(0, 160),
        ...f.designation?.trim() ? { designation: f.designation.trim().slice(0, 120) } : {},
        ...f.affiliation?.trim() ? { affiliation: f.affiliation.trim().slice(0, 220) } : {},
        ...f.avatarUrl?.trim() ? { avatarUrl: f.avatarUrl.trim().slice(0, 1500) } : {},
        ...f.scholarUrl?.trim() ? { scholarUrl: f.scholarUrl.trim().slice(0, 500) } : {},
        addedByUid: ownerUid,
        addedAt: nowIso,
        updatedAt: nowIso
      };
      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(departmentId)}/faculty/${encodeURIComponent(facDoc.scholarUserId)}`,
        { ...facDoc }
      );
      this.mirror.faculty[departmentId][facDoc.scholarUserId] = facDoc;
      createdFaculty.push(facDoc);
    }
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...deptDoc, faculty: createdFaculty };
  }
  async updateDepartment(departmentId, actorUid, updates) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can update department details.");
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const nextLogoUrl = updates.logoUrl !== void 0 ? this.sanitizeLogoUrl(updates.logoUrl) : existing.logoUrl;
    const nextDeptBase = {
      departmentId: existing.departmentId,
      departmentName: updates.departmentName !== void 0 && updates.departmentName.trim().length >= 2 ? updates.departmentName.trim().slice(0, 160) : existing.departmentName,
      universityName: updates.universityName !== void 0 && updates.universityName.trim().length >= 2 ? updates.universityName.trim().slice(0, 180) : existing.universityName,
      ...nextLogoUrl ? { logoUrl: nextLogoUrl } : {},
      ...updates.country !== void 0 ? updates.country.trim() ? { country: updates.country.trim().slice(0, 100) } : {} : existing.country ? { country: existing.country } : {},
      ...updates.city !== void 0 ? updates.city.trim() ? { city: updates.city.trim().slice(0, 100) } : {} : existing.city ? { city: existing.city } : {},
      ...updates.website !== void 0 ? updates.website.trim() ? { website: updates.website.trim().slice(0, 300) } : {} : existing.website ? { website: existing.website } : {},
      ownerUid: existing.ownerUid,
      ownerName: existing.ownerName,
      facultyCount: existing.facultyCount,
      createdAt: existing.createdAt,
      updatedAt: nowIso
    };
    const duplicate = await this.findDuplicateDepartment(
      nextDeptBase.universityName,
      nextDeptBase.departmentName,
      existing.departmentId
    );
    if (duplicate) {
      throw new DepartmentConflictError(
        `"${duplicate.departmentName}" at "${duplicate.universityName}" is already registered. Please delete the existing department registration before renaming to the same department.`
      );
    }
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...nextDeptBase }
    );
    this.mirror.departments[existing.departmentId] = nextDeptBase;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...nextDeptBase, faculty: existing.faculty };
  }
  async addFacultyMember(departmentId, actorUid, member) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can add faculty members.");
    }
    const sid = String(member.scholarUserId || "").trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) {
      throw new DepartmentValidationError("Valid Google Scholar User ID is required.");
    }
    const currentFaculty = existing.faculty || [];
    if (currentFaculty.length >= 500 && !currentFaculty.some((f) => f.scholarUserId === sid)) {
      throw new DepartmentValidationError("Maximum department faculty capacity reached.");
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const prevMember = currentFaculty.find((f) => f.scholarUserId === sid);
    const hasCustomOrder = currentFaculty.some((f) => typeof f.sortOrder === "number");
    const maxSortOrder = currentFaculty.reduce(
      (max, f) => typeof f.sortOrder === "number" && f.sortOrder > max ? f.sortOrder : max,
      -1
    );
    const nextSortOrder = typeof prevMember?.sortOrder === "number" ? prevMember.sortOrder : hasCustomOrder ? Math.min(500, maxSortOrder + 1) : void 0;
    const facDoc = {
      scholarUserId: sid,
      departmentId: existing.departmentId,
      ownerUid: existing.ownerUid,
      name: String(member.name || sid).trim().slice(0, 160),
      ...member.designation?.trim() ? { designation: member.designation.trim().slice(0, 120) } : {},
      ...member.affiliation?.trim() ? { affiliation: member.affiliation.trim().slice(0, 220) } : {},
      ...member.avatarUrl?.trim() ? { avatarUrl: member.avatarUrl.trim().slice(0, 1500) } : {},
      ...member.scholarUrl?.trim() ? { scholarUrl: member.scholarUrl.trim().slice(0, 500) } : {},
      ...typeof nextSortOrder === "number" ? { sortOrder: nextSortOrder } : {},
      addedByUid: prevMember?.addedByUid || actorUid,
      addedAt: prevMember?.addedAt || nowIso,
      updatedAt: nowIso
    };
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`,
      { ...facDoc }
    );
    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }
    this.mirror.faculty[existing.departmentId][sid] = facDoc;
    const updatedFaculty = prevMember ? currentFaculty.map((f) => f.scholarUserId === sid ? facDoc : f) : [...currentFaculty, facDoc];
    const updatedDept = {
      ...existing,
      facultyCount: updatedFaculty.length,
      updatedAt: nowIso
    };
    const { faculty: _fac, ...firestoreDeptPayload } = updatedDept;
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      firestoreDeptPayload
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...updatedDept, faculty: updatedFaculty };
  }
  async addFacultyMembersBatch(departmentId, actorUid, members) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can add faculty members.");
    }
    const currentFaculty = [...existing.faculty || []];
    const existingMap = new Map(currentFaculty.map((f) => [f.scholarUserId, f]));
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }
    const hasCustomOrder = currentFaculty.some((f) => typeof f.sortOrder === "number");
    let nextNewSortOrder = currentFaculty.reduce(
      (max, f) => typeof f.sortOrder === "number" && f.sortOrder > max ? f.sortOrder : max,
      -1
    ) + 1;
    for (const member of members) {
      const sid = String(member.scholarUserId || "").trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(sid)) {
        throw new DepartmentValidationError("Valid Google Scholar User ID is required.");
      }
      if (!existingMap.has(sid) && existingMap.size >= 500) {
        throw new DepartmentValidationError("Maximum department faculty capacity reached.");
      }
      const prevMember = existingMap.get(sid);
      const assignedSortOrder = typeof prevMember?.sortOrder === "number" ? prevMember.sortOrder : hasCustomOrder ? Math.min(500, nextNewSortOrder++) : void 0;
      const facDoc = {
        scholarUserId: sid,
        departmentId: existing.departmentId,
        ownerUid: existing.ownerUid,
        name: String(member.name || sid).trim().slice(0, 160),
        ...member.designation?.trim() ? { designation: member.designation.trim().slice(0, 120) } : {},
        ...member.affiliation?.trim() ? { affiliation: member.affiliation.trim().slice(0, 220) } : {},
        ...member.avatarUrl?.trim() ? { avatarUrl: member.avatarUrl.trim().slice(0, 1500) } : {},
        ...member.scholarUrl?.trim() ? { scholarUrl: member.scholarUrl.trim().slice(0, 500) } : {},
        ...typeof assignedSortOrder === "number" ? { sortOrder: assignedSortOrder } : {},
        addedByUid: prevMember?.addedByUid || actorUid,
        addedAt: prevMember?.addedAt || nowIso,
        updatedAt: nowIso
      };
      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`,
        { ...facDoc }
      );
      this.mirror.faculty[existing.departmentId][sid] = facDoc;
      existingMap.set(sid, facDoc);
    }
    const updatedFaculty = Array.from(existingMap.values());
    const { faculty: _oldFac, ...existingDeptFields } = existing;
    const updatedDept = {
      ...existingDeptFields,
      facultyCount: updatedFaculty.length,
      updatedAt: nowIso
    };
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...updatedDept }
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...updatedDept, faculty: updatedFaculty };
  }
  async removeFacultyMember(departmentId, actorUid, scholarUserId) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can remove faculty members.");
    }
    const sid = scholarUserId.trim();
    await this.deleteFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(sid)}`
    );
    if (this.mirror.faculty[existing.departmentId]) {
      delete this.mirror.faculty[existing.departmentId][sid];
    }
    const remaining = (existing.faculty || []).filter((f) => f.scholarUserId !== sid);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const updatedDept = {
      ...existing,
      facultyCount: remaining.length,
      updatedAt: nowIso
    };
    const { faculty: _fac, ...firestoreDeptPayload } = updatedDept;
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      firestoreDeptPayload
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...updatedDept, faculty: remaining };
  }
  async reorderFacultyMembers(departmentId, actorUid, orderedScholarUserIds) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can reorder faculty members.");
    }
    const currentFaculty = existing.faculty || [];
    const byId = new Map(currentFaculty.map((f) => [f.scholarUserId, f]));
    const reorderedBase = [];
    const seen = /* @__PURE__ */ new Set();
    for (const rawId of orderedScholarUserIds || []) {
      const sid = String(rawId || "").trim();
      const record = byId.get(sid);
      if (record && !seen.has(sid)) {
        seen.add(sid);
        reorderedBase.push(record);
      }
    }
    for (const record of currentFaculty) {
      if (!seen.has(record.scholarUserId)) {
        seen.add(record.scholarUserId);
        reorderedBase.push(record);
      }
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!this.mirror.faculty[existing.departmentId]) {
      this.mirror.faculty[existing.departmentId] = {};
    }
    const changedDocs = [];
    const reorderedFaculty = reorderedBase.map((rec, index) => {
      const boundedOrder = Math.max(0, Math.min(500, index));
      if (rec.sortOrder === boundedOrder) {
        return rec;
      }
      const nextRec = {
        ...rec,
        sortOrder: boundedOrder,
        updatedAt: nowIso
      };
      changedDocs.push(nextRec);
      return nextRec;
    });
    await Promise.all(
      changedDocs.map(
        (facDoc) => this.upsertFirestoreDoc(
          `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
            facDoc.scholarUserId
          )}`,
          { ...facDoc }
        )
      )
    );
    for (const facDoc of reorderedFaculty) {
      this.mirror.faculty[existing.departmentId][facDoc.scholarUserId] = facDoc;
    }
    const { faculty: _fac, ...existingDeptFields } = existing;
    const updatedDept = {
      ...existingDeptFields,
      facultyCount: reorderedFaculty.length,
      updatedAt: nowIso
    };
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...updatedDept }
    );
    this.mirror.departments[existing.departmentId] = updatedDept;
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...updatedDept, faculty: reorderedFaculty };
  }
  async deleteDepartment(departmentId, actorUid) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    if (existing.ownerUid !== actorUid) {
      throw new DepartmentForbiddenError("Only the department creator can delete this department.");
    }
    for (const f of existing.faculty || []) {
      await this.deleteFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`
      );
    }
    await this.deleteFirestoreDoc(`departments/${encodeURIComponent(existing.departmentId)}`);
    delete this.mirror.departments[existing.departmentId];
    delete this.mirror.faculty[existing.departmentId];
    this.persistMirrorToDisk();
    this.invalidateListCache();
  }
  async syncFacultySnapshots(departmentId, snapshots) {
    const dept = await this.getDepartment(departmentId);
    if (!dept) return;
    const byId = new Map((dept.faculty || []).map((f) => [f.scholarUserId, f]));
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    let changed = false;
    for (const snap of snapshots) {
      const existing = byId.get(snap.scholarUserId);
      if (!existing) continue;
      const nextName = snap.name?.trim() || existing.name;
      const nextAff = snap.affiliation?.trim() || existing.affiliation || "";
      const nextAvatar = snap.avatarUrl?.trim() || existing.avatarUrl || "";
      const nextUrl = snap.scholarUrl?.trim() || existing.scholarUrl || "";
      if (nextName !== existing.name || nextAff !== (existing.affiliation || "") || nextAvatar !== (existing.avatarUrl || "") || nextUrl !== (existing.scholarUrl || "")) {
        const updated = {
          ...existing,
          name: nextName.slice(0, 160),
          ...nextAff ? { affiliation: nextAff.slice(0, 220) } : {},
          ...nextAvatar ? { avatarUrl: nextAvatar.slice(0, 1500) } : {},
          ...nextUrl ? { scholarUrl: nextUrl.slice(0, 500) } : {},
          updatedAt: nowIso
        };
        await this.upsertFirestoreDoc(
          `departments/${encodeURIComponent(departmentId)}/faculty/${encodeURIComponent(
            snap.scholarUserId
          )}`,
          { ...updated }
        );
        if (!this.mirror.faculty[departmentId]) this.mirror.faculty[departmentId] = {};
        this.mirror.faculty[departmentId][snap.scholarUserId] = updated;
        changed = true;
      }
    }
    if (changed) {
      this.persistMirrorToDisk();
      this.invalidateListCache();
    }
  }
  async transferDepartmentOwnership(departmentId, newOwnerUid, newOwnerName) {
    const existing = await this.getDepartment(departmentId);
    if (!existing) {
      throw new DepartmentNotFoundError("Department not found.");
    }
    const cleanUid = String(newOwnerUid || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
    if (!cleanUid) {
      throw new DepartmentValidationError("Valid owner UID is required.");
    }
    const cleanName = String(newOwnerName || existing.ownerName || "Department Coordinator").trim().slice(0, 160);
    if (existing.ownerUid === cleanUid && existing.ownerName === cleanName) {
      return existing;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const existingFaculty = existing.faculty || [];
    const { faculty: _ignoredFaculty, ...existingDeptFields } = existing;
    const nextDept = {
      ...existingDeptFields,
      ownerUid: cleanUid,
      ownerName: cleanName,
      facultyCount: existingFaculty.length,
      updatedAt: nowIso
    };
    for (const f of existingFaculty) {
      await this.deleteFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`
      );
    }
    await this.deleteFirestoreDoc(`departments/${encodeURIComponent(existing.departmentId)}`);
    await this.upsertFirestoreDoc(
      `departments/${encodeURIComponent(existing.departmentId)}`,
      { ...nextDept }
    );
    this.mirror.departments[existing.departmentId] = nextDept;
    this.mirror.faculty[existing.departmentId] = {};
    const updatedFaculty = [];
    for (const f of existingFaculty) {
      const nextFac = {
        ...f,
        departmentId: existing.departmentId,
        ownerUid: cleanUid,
        addedByUid: f.addedByUid || cleanUid,
        updatedAt: nowIso
      };
      await this.upsertFirestoreDoc(
        `departments/${encodeURIComponent(existing.departmentId)}/faculty/${encodeURIComponent(
          f.scholarUserId
        )}`,
        { ...nextFac }
      );
      this.mirror.faculty[existing.departmentId][f.scholarUserId] = nextFac;
      updatedFaculty.push(nextFac);
    }
    this.persistMirrorToDisk();
    this.invalidateListCache();
    return { ...nextDept, faculty: updatedFaculty };
  }
};

// src/server/registeredDepartments.ts
var DESIGNATED_DEPARTMENT_OWNERS = [
  {
    universityName: "University of Liberal Arts Bangladesh",
    departmentName: "Department of Electrical and Electronic Engineering",
    ownerEmail: "shihav.uddin@ulab.edu.bd",
    ownerUid: "",
    pendingOwnerUid: "pending_shihav_uddin_ulab_edu_bd",
    previousOwnerUids: ["qyswngTMSoY97qWQNlLLQjVWq7E2"],
    ownerName: "ASM Shihavuddin"
  },
  {
    universityName: "Green University of Bangladesh",
    departmentName: "Department of Electrical and Electronic Engineering",
    ownerEmail: "mdsaimon3371@gmail.com",
    ownerUid: "",
    pendingOwnerUid: "pending_mdsaimon3371_gmail_com",
    ownerName: "Md Saimon"
  }
];
var PRE_REGISTERED_DEPARTMENTS = [];

// src/server/dailyAnalysisCache.ts
import fs3 from "fs";
import path3 from "path";
var DAILY_CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
var DEPARTMENT_REFRESH_TTL_MS = DAILY_CACHE_TTL_MS;
var STALE_DEPARTMENT_RETENTION_MS = 7 * DAILY_CACHE_TTL_MS;
var CACHE_SCHEMA_VERSION = 4;
var DEFAULT_MAX_PROFILES = 1e3;
var DEFAULT_MAX_DEPARTMENTS = 100;
function normalizeLookupKey(raw) {
  return String(raw || "").trim().toLowerCase().replace(/\s+/g, " ");
}
var DailyAnalysisCache = class {
  constructor(options = {}) {
    this.profiles = /* @__PURE__ */ new Map();
    this.nameAliases = /* @__PURE__ */ new Map();
    this.departments = /* @__PURE__ */ new Map();
    this.persistTimer = null;
    this.cacheFilePath = options.cacheFilePath || path3.join(process.cwd(), "src/data/dailyAnalysisCache.json");
    this.ttlMs = typeof options.ttlMs === "number" && options.ttlMs > 0 ? options.ttlMs : DAILY_CACHE_TTL_MS;
    this.departmentTtlMs = typeof options.departmentTtlMs === "number" && options.departmentTtlMs > 0 ? options.departmentTtlMs : this.ttlMs;
    this.now = options.now || (() => Date.now());
    this.maxProfiles = options.maxProfiles || DEFAULT_MAX_PROFILES;
    this.maxDepartments = options.maxDepartments || DEFAULT_MAX_DEPARTMENTS;
    this.persistDebounceMs = typeof options.persistDebounceMs === "number" ? options.persistDebounceMs : 1500;
    this.loadFromDisk();
    this.pruneExpired();
  }
  loadFromDisk() {
    try {
      if (!fs3.existsSync(this.cacheFilePath)) return;
      const raw = fs3.readFileSync(this.cacheFilePath, "utf8");
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.schemaVersion !== CACHE_SCHEMA_VERSION) {
        return;
      }
      if (parsed.profiles && typeof parsed.profiles === "object") {
        for (const [key, entry] of Object.entries(parsed.profiles)) {
          if (entry && typeof entry.cachedAt === "number" && typeof entry.expiresAt === "number" && entry.data?.profile) {
            this.profiles.set(key, entry);
          }
        }
      }
      if (parsed.nameAliases && typeof parsed.nameAliases === "object") {
        for (const [alias, meta] of Object.entries(parsed.nameAliases)) {
          if (meta && typeof meta.targetKey === "string" && typeof meta.expiresAt === "number") {
            this.nameAliases.set(alias, meta);
          }
        }
      }
      if (parsed.departments && typeof parsed.departments === "object") {
        for (const [deptId, entry] of Object.entries(parsed.departments)) {
          if (entry && typeof entry.cachedAt === "number" && typeof entry.expiresAt === "number" && entry.data?.department && entry.data?.aggregatedProfile) {
            this.departments.set(deptId, entry);
          }
        }
      }
    } catch {
    }
  }
  schedulePersist() {
    if (this.persistDebounceMs <= 0) {
      this.flushSync();
      return;
    }
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushSync();
    }, this.persistDebounceMs);
    if (typeof this.persistTimer.unref === "function") {
      this.persistTimer.unref();
    }
  }
  flushSync() {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      const dir = path3.dirname(this.cacheFilePath);
      if (!fs3.existsSync(dir)) {
        fs3.mkdirSync(dir, { recursive: true });
      }
      const payload = {
        schemaVersion: CACHE_SCHEMA_VERSION,
        profiles: Object.fromEntries(this.profiles.entries()),
        nameAliases: Object.fromEntries(this.nameAliases.entries()),
        departments: Object.fromEntries(this.departments.entries())
      };
      const tmpPath = `${this.cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs3.writeFileSync(tmpPath, JSON.stringify(payload), "utf8");
      fs3.renameSync(tmpPath, this.cacheFilePath);
    } catch {
    }
  }
  pruneExpired() {
    const currentNow = this.now();
    let removed = 0;
    for (const [key, entry] of this.profiles.entries()) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.profiles.delete(key);
        removed++;
      }
    }
    for (const [alias, meta] of this.nameAliases.entries()) {
      const targetEntry = this.profiles.get(meta.targetKey);
      if (!targetEntry || currentNow >= targetEntry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.nameAliases.delete(alias);
        removed++;
      }
    }
    for (const [deptId, entry] of this.departments.entries()) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.departments.delete(deptId);
        removed++;
      }
    }
    if (removed > 0) {
      this.schedulePersist();
    }
    return removed;
  }
  enforceProfileCap() {
    if (this.profiles.size <= this.maxProfiles) return;
    const sorted = Array.from(this.profiles.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt
    );
    const excess = this.profiles.size - this.maxProfiles;
    const evictedKeys = /* @__PURE__ */ new Set();
    for (let i = 0; i < excess; i++) {
      const [key] = sorted[i];
      this.profiles.delete(key);
      evictedKeys.add(key);
    }
    if (evictedKeys.size > 0) {
      for (const [alias, meta] of this.nameAliases.entries()) {
        if (evictedKeys.has(meta.targetKey)) {
          this.nameAliases.delete(alias);
        }
      }
    }
  }
  enforceDepartmentCap() {
    if (this.departments.size <= this.maxDepartments) return;
    const sorted = Array.from(this.departments.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt
    );
    const excess = this.departments.size - this.maxDepartments;
    for (let i = 0; i < excess; i++) {
      this.departments.delete(sorted[i][0]);
    }
  }
  getProfile(scholarUserId, queryName, maxAgeMs) {
    const currentNow = this.now();
    const cleanId = normalizeLookupKey(scholarUserId);
    const cleanName = normalizeLookupKey(queryName);
    const resolveKey = (candidateKey) => {
      if (!candidateKey) return null;
      if (this.profiles.has(candidateKey)) return candidateKey;
      const alias = this.nameAliases.get(candidateKey);
      if (alias) {
        if (currentNow >= alias.expiresAt) {
          return null;
        }
        if (this.profiles.has(alias.targetKey)) {
          return alias.targetKey;
        }
        this.nameAliases.delete(candidateKey);
      }
      return null;
    };
    const targetKey = resolveKey(cleanId) || resolveKey(cleanName ? `name::${cleanName}` : "") || resolveKey(cleanId || cleanName ? `req::${cleanId}::${cleanName}` : "");
    if (!targetKey) return null;
    const entry = this.profiles.get(targetKey);
    if (!entry) return null;
    const effectiveExpiresAt = typeof maxAgeMs === "number" && maxAgeMs > 0 ? Math.min(entry.expiresAt, entry.cachedAt + maxAgeMs) : entry.expiresAt;
    if (currentNow >= effectiveExpiresAt) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.profiles.delete(targetKey);
        for (const [alias, meta] of this.nameAliases.entries()) {
          if (meta.targetKey === targetKey) {
            this.nameAliases.delete(alias);
          }
        }
        this.schedulePersist();
      }
      return null;
    }
    return {
      data: entry.data,
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt
    };
  }
  getStaleProfile(scholarUserId, queryName) {
    const currentNow = this.now();
    const cleanId = normalizeLookupKey(scholarUserId);
    const cleanName = normalizeLookupKey(queryName);
    const resolveAnyKey = (candidateKey) => {
      if (!candidateKey) return null;
      if (this.profiles.has(candidateKey)) return candidateKey;
      const alias = this.nameAliases.get(candidateKey);
      if (alias && this.profiles.has(alias.targetKey)) {
        return alias.targetKey;
      }
      return null;
    };
    const targetKey = resolveAnyKey(cleanId) || resolveAnyKey(cleanName ? `name::${cleanName}` : "") || resolveAnyKey(cleanId || cleanName ? `req::${cleanId}::${cleanName}` : "");
    if (!targetKey) return null;
    const entry = this.profiles.get(targetKey);
    if (!entry) return null;
    if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
      return null;
    }
    return {
      data: entry.data,
      cachedAt: entry.cachedAt,
      expiresAt: entry.expiresAt,
      isStale: currentNow >= entry.expiresAt
    };
  }
  setProfile(payload, aliases) {
    const cachedAt = this.now();
    const expiresAt = cachedAt + this.ttlMs;
    const canonicalId = normalizeLookupKey(
      payload.profile?.scholarUserId || aliases?.requestedUserId
    );
    const cleanQueryName = normalizeLookupKey(aliases?.queryName);
    const cleanProfileName = normalizeLookupKey(payload.profile?.name);
    const canonicalKey = canonicalId || (cleanProfileName ? `name::${cleanProfileName}` : "") || (cleanQueryName ? `name::${cleanQueryName}` : "");
    if (!canonicalKey) {
      return { cachedAt, expiresAt };
    }
    this.profiles.set(canonicalKey, {
      cachedAt,
      expiresAt,
      data: payload
    });
    const aliasMeta = { targetKey: canonicalKey, expiresAt };
    const reqId = normalizeLookupKey(aliases?.requestedUserId);
    if (reqId && reqId !== canonicalKey) {
      this.nameAliases.set(reqId, aliasMeta);
    }
    if (cleanQueryName) {
      this.nameAliases.set(`name::${cleanQueryName}`, aliasMeta);
    }
    if (cleanProfileName) {
      this.nameAliases.set(`name::${cleanProfileName}`, aliasMeta);
    }
    if (reqId || cleanQueryName) {
      this.nameAliases.set(`req::${reqId}::${cleanQueryName}`, aliasMeta);
    }
    this.pruneExpired();
    this.enforceProfileCap();
    this.schedulePersist();
    return { cachedAt, expiresAt };
  }
  invalidateProfile(scholarUserId) {
    const key = normalizeLookupKey(scholarUserId);
    if (!key) return;
    let changed = this.profiles.delete(key);
    for (const [alias, meta] of this.nameAliases.entries()) {
      if (meta.targetKey === key || alias === key) {
        this.nameAliases.delete(alias);
        changed = true;
      }
    }
    if (changed) {
      this.schedulePersist();
    }
  }
  listFreshProfiles() {
    const currentNow = this.now();
    const list = [];
    for (const entry of this.profiles.values()) {
      if (currentNow < entry.expiresAt) {
        list.push(entry.data);
      }
    }
    return list;
  }
  buildViewerSafeDepartment(entry, viewerUid, currentOwnerUid) {
    const effectiveOwnerUid = currentOwnerUid || entry.data.department.ownerUid;
    return {
      ...entry.data,
      department: currentOwnerUid && currentOwnerUid !== entry.data.department.ownerUid ? { ...entry.data.department, ownerUid: currentOwnerUid } : entry.data.department,
      isOwner: Boolean(viewerUid && effectiveOwnerUid === viewerUid)
    };
  }
  getDepartment(departmentId, viewerUid, currentOwnerUid) {
    const cleanId = String(departmentId || "").trim();
    if (!cleanId) return null;
    const entry = this.departments.get(cleanId);
    if (!entry) return null;
    const effectiveExpiresAt = Math.min(
      entry.expiresAt,
      entry.cachedAt + this.departmentTtlMs
    );
    const currentNow = this.now();
    if (currentNow >= effectiveExpiresAt) {
      return null;
    }
    return {
      data: this.buildViewerSafeDepartment(entry, viewerUid, currentOwnerUid),
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt
    };
  }
  getDepartmentWithStatus(departmentId, viewerUid, currentOwnerUid) {
    const cleanId = String(departmentId || "").trim();
    if (!cleanId) return null;
    const entry = this.departments.get(cleanId);
    if (!entry) return null;
    const currentNow = this.now();
    if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
      this.departments.delete(cleanId);
      this.schedulePersist();
      return null;
    }
    const effectiveExpiresAt = Math.min(
      entry.expiresAt,
      entry.cachedAt + this.departmentTtlMs
    );
    return {
      data: this.buildViewerSafeDepartment(entry, viewerUid, currentOwnerUid),
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt,
      isStale: currentNow >= effectiveExpiresAt
    };
  }
  setDepartment(departmentId, payload, expiresAtOverride) {
    const cleanId = String(departmentId || "").trim();
    const cachedAt = this.now();
    const expiresAt = typeof expiresAtOverride === "number" ? expiresAtOverride : cachedAt + this.departmentTtlMs;
    if (!cleanId) return { cachedAt, expiresAt };
    const viewerNeutralPayload = {
      ...payload,
      isOwner: false
    };
    this.departments.set(cleanId, {
      cachedAt,
      expiresAt,
      data: viewerNeutralPayload
    });
    this.pruneExpired();
    this.enforceDepartmentCap();
    this.schedulePersist();
    return { cachedAt, expiresAt };
  }
  invalidateDepartment(departmentId) {
    const cleanId = String(departmentId || "").trim();
    if (!cleanId) return;
    if (this.departments.delete(cleanId)) {
      this.schedulePersist();
    }
  }
};

// src/server/departmentCacheSync.ts
var DEFAULT_FALLBACK_TTL_MS = 10 * 60 * 1e3;
function extractVerifiedProfile(verifiedSnapshots, scholarUserId) {
  if (!verifiedSnapshots) return null;
  const raw = verifiedSnapshots[scholarUserId];
  const prof = raw?.profile || raw;
  if (prof && Array.isArray(prof.publications) && prof.publications.length > 0) {
    return prof;
  }
  return null;
}
function normalizeFacultySignature(faculty = []) {
  return faculty.map((f) => {
    const id = String(f.scholarUserId || "").trim().toLowerCase();
    const ord = typeof f.sortOrder === "number" && Number.isFinite(f.sortOrder) ? String(f.sortOrder) : "";
    const des = String(f.designation || "").trim();
    return `${id}|${ord}|${des}`;
  }).join(";");
}
function syncDepartmentPayloadWithCache(department, existingEntry, options) {
  const facultyList = department.faculty || [];
  if (facultyList.length === 0) return null;
  const now = options.now ?? Date.now();
  const fallbackTtlMs = options.fallbackTtlMs ?? DEFAULT_FALLBACK_TTL_MS;
  const cachedData = existingEntry.data;
  const analyticsById = new Map(
    (cachedData.facultyAnalytics || []).map((row) => [
      String(row.scholarUserId || "").trim().toLowerCase(),
      row
    ])
  );
  const deptMetaChanged = cachedData.department.updatedAt !== department.updatedAt || normalizeFacultySignature(cachedData.department.faculty || cachedData.facultyAnalytics) !== normalizeFacultySignature(facultyList);
  let needsSync = deptMetaChanged;
  const results = [];
  const isFreshOfficialFlags = [];
  let maxSyncedTimestamp = existingEntry.cachedAt || 0;
  for (const fac of facultyList) {
    const cleanId = String(fac.scholarUserId || "").trim();
    const cleanIdLower = cleanId.toLowerCase();
    const cachedRow = analyticsById.get(cleanIdLower);
    const staleProf = options.dailyCache.getStaleProfile(cleanId);
    const freshProf = options.dailyCache.getProfile(
      cleanId,
      void 0,
      options.profileMaxAgeMs
    );
    const isFreshOfficial = Boolean(
      freshProf && freshProf.data.source === "google-scholar-official"
    );
    const fbRaw = options.fallbackProfiles?.get(cleanIdLower);
    const validFallback = fbRaw && now - fbRaw.timestamp < fallbackTtlMs ? fbRaw : null;
    const verifiedSnap = extractVerifiedProfile(options.verifiedSnapshots, cleanId);
    const priorReconstructed = reconstructFacultyProfileFromDepartmentPayload(
      cachedData,
      fac
    );
    const cachedRowTotalCitations = cachedRow?.totalCitations;
    const cachedRowPubCount = cachedRow?.publicationCount;
    const staleOfficialProf = staleProf?.data?.source === "google-scholar-official" ? staleProf.data.profile : null;
    const staleOfficialPubs = Array.isArray(staleOfficialProf?.publications) ? staleOfficialProf.publications : [];
    const staleOfficialPubSum = staleOfficialPubs.reduce(
      (acc, p) => acc + (p.citations || 0),
      0
    );
    const staleExpectedCitations = staleOfficialProf ? Math.max(
      staleOfficialProf.officialMetrics?.totalCitations ?? staleOfficialPubSum,
      staleOfficialPubSum
    ) : void 0;
    const staleMetricsDiverged = Boolean(
      staleOfficialProf && cachedRow && cachedRow.syncStatus === "live" && (staleExpectedCitations !== cachedRowTotalCitations || staleOfficialPubs.length !== cachedRowPubCount)
    );
    if (staleProf && staleProf.cachedAt > existingEntry.cachedAt && (staleProf.data.source === "google-scholar-official" || cachedRow?.syncStatus !== "live") || staleMetricsDiverged) {
      needsSync = true;
    }
    if (!cachedRow || cachedRow.syncStatus !== "live") {
      const hasRecoverySource = Boolean(
        staleProf?.data?.profile || (validFallback?.data?.profile?.publications?.length ?? 0) > 0 || verifiedSnap
      );
      if (hasRecoverySource) {
        needsSync = true;
      }
    }
    let chosenProfile = null;
    let chosenSyncedAt = cachedRow?.lastSyncedAt || cachedData.lastUpdatedAt;
    if (staleProf?.data?.profile && staleProf.data.source === "google-scholar-official") {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (staleProf?.data?.profile && staleProf.cachedAt >= existingEntry.cachedAt) {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (priorReconstructed?.profile) {
      chosenProfile = priorReconstructed.profile;
      chosenSyncedAt = priorReconstructed.syncedAt;
    } else if (staleProf?.data?.profile) {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (validFallback?.data?.profile) {
      chosenProfile = validFallback.data.profile;
      chosenSyncedAt = new Date(validFallback.timestamp).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, validFallback.timestamp);
    } else if (verifiedSnap) {
      chosenProfile = verifiedSnap;
      chosenSyncedAt = new Date(existingEntry.cachedAt || now).toISOString();
    }
    isFreshOfficialFlags.push(Boolean(chosenProfile) && isFreshOfficial);
    results.push({
      record: fac,
      profile: chosenProfile ? {
        ...chosenProfile,
        avatarUrl: chosenProfile.avatarUrl || `/api/scholar/avatar?userId=${encodeURIComponent(
          chosenProfile.scholarUserId || cleanId
        )}&name=${encodeURIComponent(chosenProfile.name || fac.name)}`
      } : null,
      syncedAt: chosenSyncedAt
    });
  }
  if (!needsSync) {
    return null;
  }
  const allFreshOfficial = results.length > 0 && isFreshOfficialFlags.every(Boolean);
  const referenceProfiles = options.dailyCache.listFreshProfiles().map((entry) => entry.profile).filter(Boolean);
  const aggregated = aggregateDepartmentResearcherProfiles(
    department,
    results,
    options.viewerUid || null,
    referenceProfiles,
    options.authorOrders ? new Map(options.authorOrders) : void 0
  );
  const batchIso = new Date(
    Math.max(maxSyncedTimestamp || 0, existingEntry.cachedAt || 0, now)
  ).toISOString();
  aggregated.lastUpdatedAt = batchIso;
  aggregated.facultyAnalytics = aggregated.facultyAnalytics.map((f) => ({
    ...f,
    lastSyncedAt: f.syncStatus === "live" ? f.lastSyncedAt || batchIso : batchIso
  }));
  const stored = options.dailyCache.setDepartment(
    department.departmentId,
    aggregated,
    allFreshOfficial ? void 0 : now - 1
  );
  const viewerPayload = {
    ...aggregated,
    isOwner: Boolean(
      options.viewerUid && department.ownerUid === options.viewerUid
    )
  };
  return {
    payload: viewerPayload,
    cachedAt: stored.cachedAt,
    expiresAt: stored.expiresAt,
    isStale: !allFreshOfficial,
    allFreshOfficial
  };
}

// src/server/authorOrderResolver.ts
import fs4 from "node:fs";
import path4 from "node:path";
var CACHE_FILE = path4.join(process.cwd(), "src", "data", "authorOrderCache.json");
var OPENALEX_BATCH_SIZE = 40;
var BATCH_CONCURRENCY = 3;
var OPENALEX_TIMEOUT_MS = 7e3;
var CROSSREF_TIMEOUT_MS = 5e3;
var MAX_CROSSREF_FALLBACK_PER_CALL = 15;
function normalizeDoiForOrderLookup(rawDoi) {
  const s = String(rawDoi || "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "").replace(/[.,;)\]]+$/, "").trim();
  return /^10\.\d{4,9}\/\S+$/i.test(s) ? s : "";
}
function isSameAuthorName(a, b) {
  return isSameResearcherName(a, b) || isCompactInitialNameMatch(a, b);
}
function dedupeOrderedNames(names) {
  const out = [];
  for (const raw of names) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    if (!out.some((existing) => isSameAuthorName(existing, clean))) {
      out.push(clean);
    }
  }
  return out;
}
var AuthorOrderResolver = class {
  constructor() {
    this.cache = /* @__PURE__ */ new Map();
    this.missingCache = /* @__PURE__ */ new Map();
    this.loaded = false;
    this.persistTimer = null;
    this.MISSING_TTL_MS = 24 * 60 * 60 * 1e3;
  }
  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs4.existsSync(CACHE_FILE)) {
        const raw = JSON.parse(fs4.readFileSync(CACHE_FILE, "utf8"));
        if (raw && typeof raw === "object") {
          for (const [doi, arr] of Object.entries(raw)) {
            if (Array.isArray(arr) && arr.length > 0) {
              this.cache.set(doi.toLowerCase(), arr.map((x) => String(x)));
            }
          }
        }
      }
    } catch {
    }
  }
  schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 1500);
    if (typeof this.persistTimer.unref === "function") {
      this.persistTimer.unref();
    }
  }
  persistNow() {
    try {
      const obj = {};
      for (const [k, v] of this.cache.entries()) {
        obj[k] = v;
      }
      const dir = path4.dirname(CACHE_FILE);
      if (!fs4.existsSync(dir)) {
        fs4.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
      fs4.writeFileSync(tmp, JSON.stringify(obj));
      fs4.renameSync(tmp, CACHE_FILE);
    } catch {
    }
  }
  getCachedOrders() {
    this.ensureLoaded();
    return this.cache;
  }
  async resolveOrdersForDois(rawDois, options) {
    this.ensureLoaded();
    const result = /* @__PURE__ */ new Map();
    const missing = [];
    const seen = /* @__PURE__ */ new Set();
    const now = Date.now();
    for (const raw of rawDois) {
      const doi = normalizeDoiForOrderLookup(raw);
      if (!doi || seen.has(doi)) continue;
      seen.add(doi);
      const cached = this.cache.get(doi);
      if (cached && cached.length > 0) {
        result.set(doi, cached);
        continue;
      }
      const missAt = this.missingCache.get(doi);
      if (missAt && now - missAt < this.MISSING_TTL_MS) {
        continue;
      }
      missing.push(doi);
    }
    if (missing.length === 0) {
      return result;
    }
    const chunks = [];
    for (let i = 0; i < missing.length; i += OPENALEX_BATCH_SIZE) {
      chunks.push(missing.slice(i, i + OPENALEX_BATCH_SIZE));
    }
    let discoveredAny = false;
    const fetchOpenAlexBatch = async (batch) => {
      const filterVal = batch.map((d) => encodeURIComponent(d)).join("|");
      const url = `https://api.openalex.org/works?filter=doi:${filterVal}&select=doi,authorships&per-page=50&mailto=research@scholarlens.app`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), OPENALEX_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": "ScholarLens/1.0 (mailto:research@scholarlens.app)"
          }
        });
        if (!res.ok) return;
        const json = await res.json();
        const works = Array.isArray(json?.results) ? json.results : [];
        for (const w of works) {
          const doi = normalizeDoiForOrderLookup(w?.doi);
          if (!doi) continue;
          const authorships = Array.isArray(w?.authorships) ? w.authorships : [];
          const names = dedupeOrderedNames(
            authorships.map((a) => String(a?.author?.display_name || "").trim())
          );
          if (names.length > 0) {
            this.cache.set(doi, names);
            result.set(doi, names);
            this.missingCache.delete(doi);
            discoveredAny = true;
          }
        }
      } catch {
      } finally {
        clearTimeout(timer);
      }
    };
    for (let i = 0; i < chunks.length; i += BATCH_CONCURRENCY) {
      await Promise.allSettled(chunks.slice(i, i + BATCH_CONCURRENCY).map(fetchOpenAlexBatch));
    }
    const stillMissing = missing.filter((d) => !result.has(d));
    if (options?.allowCrossrefFallback !== false && stillMissing.length > 0) {
      const fallbackSlice = stillMissing.slice(0, MAX_CROSSREF_FALLBACK_PER_CALL);
      await Promise.allSettled(
        fallbackSlice.map(async (doi) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), CROSSREF_TIMEOUT_MS);
          try {
            const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=research@scholarlens.app`;
            const res = await fetch(url, {
              signal: controller.signal,
              headers: {
                Accept: "application/json",
                "User-Agent": "ScholarLens/1.0 (mailto:research@scholarlens.app)"
              }
            });
            if (!res.ok) return;
            const json = await res.json();
            const rawAuthors = Array.isArray(json?.message?.author) ? json.message.author : [];
            const names = dedupeOrderedNames(
              rawAuthors.map((a) => {
                const given = String(a?.given || "").trim();
                const family = String(a?.family || "").trim();
                return `${given} ${family}`.trim() || String(a?.name || "").trim();
              })
            );
            if (names.length > 0) {
              this.cache.set(doi, names);
              result.set(doi, names);
              this.missingCache.delete(doi);
              discoveredAny = true;
            } else {
              this.missingCache.set(doi, Date.now());
            }
          } catch {
          } finally {
            clearTimeout(timer);
          }
        })
      );
    }
    if (discoveredAny) {
      this.schedulePersist();
    }
    return result;
  }
};
var authorOrderResolver = new AuthorOrderResolver();
function applyAuthorOrderToPublication(pub, ownerName, order) {
  if (!order || order.length === 0) return pub;
  const selfIdx = order.findIndex((nm) => isSameAuthorName(nm, ownerName));
  const getRank = (ca) => {
    const idx = order.findIndex((nm) => isSameAuthorName(ca.name, nm));
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const reorderedCoAuthors = (pub.coAuthors || []).map((ca, origIdx) => ({ ca, origIdx, rank: getRank(ca) })).sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx).map((x) => x.ca);
  return {
    ...pub,
    ...selfIdx >= 0 ? { authorPosition: selfIdx } : {},
    ...selfIdx === 0 ? { authorshipRole: "First Author" } : {},
    coAuthors: reorderedCoAuthors
  };
}

// src/server/adaptiveRateController.ts
import fs5 from "fs";
import path5 from "path";
var CONSISTENT_BROWSER_PROFILES = [
  {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
    secChUa: '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
    secChUaMobile: "?0",
    secChUaPlatform: '"Windows"',
    acceptLanguage: "en-US,en;q=0.9"
  },
  {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    secChUa: '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    secChUaMobile: "?0",
    secChUaPlatform: '"macOS"',
    acceptLanguage: "en-US,en;q=0.9,en-GB;q=0.8"
  },
  {
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
    secChUa: '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
    secChUaMobile: "?0",
    secChUaPlatform: '"Linux"',
    acceptLanguage: "en-US,en;q=0.9"
  },
  {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
    acceptLanguage: "en-US,en;q=0.8"
  }
];
var DEFAULT_SCHOLAR_DIRECT_PROFILE = {
  minDelayMs: 1400,
  baseDelayMs: 1800,
  maxDelayMs: 12e3,
  baseCooldownMs: 90 * 1e3,
  maxCooldownMs: 30 * 60 * 1e3,
  successStreakToSpeedUp: 3,
  slowLatencyThresholdMs: 3800,
  transientErrorsToCooldown: 5,
  jitterRatio: 0.3
};
var DEFAULT_SCHOLAR_RELAY_PROFILE = {
  minDelayMs: 1200,
  baseDelayMs: 1800,
  maxDelayMs: 12e3,
  baseCooldownMs: 3 * 60 * 1e3,
  maxCooldownMs: 20 * 60 * 1e3,
  successStreakToSpeedUp: 3,
  slowLatencyThresholdMs: 4e3,
  transientErrorsToCooldown: 3,
  jitterRatio: 0.3
};
var AdaptiveRateController = class {
  constructor(options) {
    this.consecutiveBlocks = 0;
    this.consecutiveSuccesses = 0;
    this.consecutiveTransientErrors = 0;
    this.blockedUntil = 0;
    this.latencyEmaMs = 0;
    this.headerProfileIndex = 0;
    this.nextSlotAt = 0;
    this.probeInFlight = false;
    this.lastUpdatedAt = 0;
    this.profile = options.profile;
    this.now = options.now || (() => Date.now());
    this.random = options.random || (() => Math.random());
    this.onStateChange = options.onStateChange;
    this.currentDelayMs = options.profile.baseDelayMs;
    this.lastUpdatedAt = this.now();
  }
  getState() {
    const currentNow = this.now();
    if (this.blockedUntil <= 0) return "closed";
    if (currentNow < this.blockedUntil) return "open";
    return "half-open";
  }
  isBlocked() {
    return this.getState() === "open";
  }
  getBlockedUntil() {
    return this.isBlocked() ? this.blockedUntil : 0;
  }
  getCurrentDelayMs() {
    return this.currentDelayMs;
  }
  getSnapshot() {
    return {
      state: this.getState(),
      currentDelayMs: this.currentDelayMs,
      consecutiveBlocks: this.consecutiveBlocks,
      consecutiveSuccesses: this.consecutiveSuccesses,
      consecutiveTransientErrors: this.consecutiveTransientErrors,
      blockedUntil: this.blockedUntil,
      latencyEmaMs: Math.round(this.latencyEmaMs),
      headerProfileIndex: this.headerProfileIndex,
      lastUpdatedAt: this.lastUpdatedAt
    };
  }
  hydrate(raw) {
    if (!raw || typeof raw !== "object") return;
    if (typeof raw.headerProfileIndex === "number" && raw.headerProfileIndex >= 0) {
      this.headerProfileIndex = Math.floor(raw.headerProfileIndex) % CONSISTENT_BROWSER_PROFILES.length;
    }
    const currentNow = this.now();
    const isStaleSnapshot = typeof raw.lastUpdatedAt === "number" && raw.lastUpdatedAt > 0 && currentNow - raw.lastUpdatedAt > 30 * 60 * 1e3;
    if (isStaleSnapshot) {
      this.currentDelayMs = this.profile.baseDelayMs;
      this.consecutiveBlocks = 0;
      this.consecutiveTransientErrors = 0;
      this.blockedUntil = 0;
      this.latencyEmaMs = 0;
      this.lastUpdatedAt = currentNow;
      return;
    }
    if (typeof raw.currentDelayMs === "number" && Number.isFinite(raw.currentDelayMs) && raw.currentDelayMs >= this.profile.minDelayMs) {
      this.currentDelayMs = Math.min(this.profile.maxDelayMs, Math.round(raw.currentDelayMs));
    }
    if (typeof raw.consecutiveBlocks === "number" && raw.consecutiveBlocks >= 0) {
      this.consecutiveBlocks = Math.min(10, Math.floor(raw.consecutiveBlocks));
    }
    if (typeof raw.blockedUntil === "number" && Number.isFinite(raw.blockedUntil)) {
      this.blockedUntil = raw.blockedUntil > currentNow - this.profile.maxCooldownMs ? Math.max(0, raw.blockedUntil) : 0;
    }
    if (typeof raw.latencyEmaMs === "number" && raw.latencyEmaMs >= 0) {
      this.latencyEmaMs = raw.latencyEmaMs;
    }
    if (typeof raw.lastUpdatedAt === "number" && raw.lastUpdatedAt > 0) {
      this.lastUpdatedAt = raw.lastUpdatedAt;
    }
  }
  getBrowserHeaders() {
    const bp = CONSISTENT_BROWSER_PROFILES[this.headerProfileIndex % CONSISTENT_BROWSER_PROFILES.length];
    const headers = {
      "User-Agent": bp.userAgent,
      "Accept-Language": bp.acceptLanguage,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Sec-Fetch-Dest": "document",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "none",
      "Sec-Fetch-User": "?1",
      "Upgrade-Insecure-Requests": "1"
    };
    if (bp.secChUa) headers["Sec-Ch-Ua"] = bp.secChUa;
    if (bp.secChUaMobile) headers["Sec-Ch-Ua-Mobile"] = bp.secChUaMobile;
    if (bp.secChUaPlatform) headers["Sec-Ch-Ua-Platform"] = bp.secChUaPlatform;
    return headers;
  }
  emitChange() {
    this.lastUpdatedAt = this.now();
    this.onStateChange?.(this.getSnapshot());
  }
  /**
   * Reserves the next request slot. Returns false if the circuit is open or
   * another half-open canary probe is already running.
   */
  async tryAcquireSlot() {
    const state = this.getState();
    if (state === "open") {
      return { allowed: false, isCanary: false };
    }
    if (state === "half-open") {
      if (this.probeInFlight) {
        return { allowed: false, isCanary: false };
      }
      this.probeInFlight = true;
      return { allowed: true, isCanary: true };
    }
    const currentNow = this.now();
    if (this.lastUpdatedAt > 0 && currentNow - this.lastUpdatedAt > 15 * 60 * 1e3 && this.currentDelayMs > this.profile.baseDelayMs) {
      this.currentDelayMs = this.profile.baseDelayMs;
      this.consecutiveSuccesses = 0;
      this.consecutiveTransientErrors = 0;
    }
    const waitMs = Math.max(0, this.nextSlotAt - currentNow);
    const jitterMs = Math.floor(
      this.random() * this.currentDelayMs * this.profile.jitterRatio
    );
    this.nextSlotAt = Math.max(currentNow, this.nextSlotAt) + this.currentDelayMs + jitterMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    if (this.isBlocked()) {
      return { allowed: false, isCanary: false };
    }
    return { allowed: true, isCanary: false };
  }
  releaseCanary() {
    this.probeInFlight = false;
  }
  recordSuccess(latencyMs) {
    const wasBlockedOrRecovering = this.blockedUntil > 0 || this.consecutiveBlocks > 0;
    this.probeInFlight = false;
    this.blockedUntil = 0;
    this.consecutiveBlocks = 0;
    this.consecutiveTransientErrors = 0;
    this.consecutiveSuccesses++;
    const safeLatency = Math.max(0, latencyMs);
    this.latencyEmaMs = this.latencyEmaMs <= 0 ? safeLatency : this.latencyEmaMs * 0.7 + safeLatency * 0.3;
    if (this.latencyEmaMs > this.profile.slowLatencyThresholdMs && safeLatency > this.profile.slowLatencyThresholdMs) {
      this.currentDelayMs = Math.min(
        this.profile.maxDelayMs,
        Math.round(this.currentDelayMs * 1.25)
      );
      this.consecutiveSuccesses = 0;
    } else if (this.consecutiveSuccesses >= this.profile.successStreakToSpeedUp) {
      this.currentDelayMs = Math.max(
        this.profile.minDelayMs,
        this.currentDelayMs - 200
      );
      this.consecutiveSuccesses = 0;
    }
    if (wasBlockedOrRecovering) {
      this.emitChange();
    } else {
      this.lastUpdatedAt = this.now();
    }
  }
  recordRateLimit(retryAfterSeconds) {
    this.probeInFlight = false;
    this.consecutiveSuccesses = 0;
    this.consecutiveTransientErrors = 0;
    this.consecutiveBlocks = Math.min(this.consecutiveBlocks + 1, 6);
    this.currentDelayMs = Math.min(
      this.profile.maxDelayMs,
      Math.max(this.profile.baseDelayMs, Math.round(this.currentDelayMs * 2))
    );
    this.headerProfileIndex = (this.headerProfileIndex + 1) % CONSISTENT_BROWSER_PROFILES.length;
    const scaledCooldownMs = Math.min(
      this.profile.maxCooldownMs,
      this.profile.baseCooldownMs * Math.pow(2, this.consecutiveBlocks - 1)
    );
    const headerMs = typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(this.profile.maxCooldownMs, retryAfterSeconds * 1e3) : 0;
    const jitterCooldownMs = Math.floor(this.random() * 60 * 1e3);
    const targetBlockedUntil = this.now() + Math.max(scaledCooldownMs, headerMs) + jitterCooldownMs;
    this.blockedUntil = Math.max(this.blockedUntil, targetBlockedUntil);
    this.emitChange();
  }
  recordTransientError() {
    this.probeInFlight = false;
    this.consecutiveSuccesses = 0;
    this.consecutiveTransientErrors++;
    this.currentDelayMs = Math.min(
      this.profile.maxDelayMs,
      Math.round(this.currentDelayMs * 1.4)
    );
    if (this.consecutiveTransientErrors >= this.profile.transientErrorsToCooldown) {
      this.consecutiveTransientErrors = 0;
      const cooldownMs = Math.min(
        this.profile.maxCooldownMs,
        Math.max(5 * 60 * 1e3, Math.round(this.profile.baseCooldownMs / 2))
      );
      this.blockedUntil = Math.max(this.blockedUntil, this.now() + cooldownMs);
      this.emitChange();
      return;
    }
    this.lastUpdatedAt = this.now();
  }
  /**
   * Computes an adaptive department refresh window within [minMs, maxMs] (default 1h-3h):
   * faster when upstream is healthy and automatically wider when under pressure.
   */
  getAdaptiveRefreshWindowMs(minMs = 60 * 60 * 1e3, baseMs = 2 * 60 * 60 * 1e3, maxMs = 3 * 60 * 60 * 1e3) {
    if (this.isBlocked() || this.consecutiveBlocks > 0) {
      return maxMs;
    }
    const pressureRatio = (this.currentDelayMs - this.profile.minDelayMs) / Math.max(1, this.profile.maxDelayMs - this.profile.minDelayMs);
    if (pressureRatio >= 0.4) {
      return Math.min(maxMs, Math.round(baseMs + (maxMs - baseMs) * Math.min(1, pressureRatio)));
    }
    if (this.latencyEmaMs > 0 && this.latencyEmaMs < 1200 && this.currentDelayMs <= this.profile.baseDelayMs) {
      return Math.max(minMs, Math.round((minMs + baseMs) / 2));
    }
    return baseMs;
  }
};
var AdaptiveRateStateStore = class {
  constructor(filePath) {
    this.filePath = filePath || path5.join(process.cwd(), "src/data/adaptiveRateState.json");
  }
  load() {
    try {
      if (!fs5.existsSync(this.filePath)) return {};
      const raw = fs5.readFileSync(this.filePath, "utf8");
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  save(state) {
    try {
      const dir = path5.dirname(this.filePath);
      if (!fs5.existsSync(dir)) {
        fs5.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs5.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
      fs5.renameSync(tmp, this.filePath);
    } catch {
    }
  }
};

// src/server/affiliationParser.ts
var ISO_COUNTRY_INFO = {
  AF: { country: "Afghanistan", continent: "Asia", lat: 34.5553, lng: 69.2075 },
  AL: { country: "Albania", continent: "Europe", lat: 41.3275, lng: 19.8187 },
  DZ: { country: "Algeria", continent: "Africa", lat: 36.7538, lng: 3.0588 },
  AR: { country: "Argentina", continent: "South America", lat: -34.6037, lng: -58.3816 },
  AM: { country: "Armenia", continent: "Asia", lat: 40.1792, lng: 44.4991 },
  AU: { country: "Australia", continent: "Oceania", lat: -33.8688, lng: 151.2093 },
  AT: { country: "Austria", continent: "Europe", lat: 48.2082, lng: 16.3738 },
  AZ: { country: "Azerbaijan", continent: "Asia", lat: 40.4093, lng: 49.8671 },
  BH: { country: "Bahrain", continent: "Asia", lat: 26.2285, lng: 50.586 },
  BD: { country: "Bangladesh", continent: "Asia", lat: 23.8103, lng: 90.4125 },
  BY: { country: "Belarus", continent: "Europe", lat: 53.9006, lng: 27.559 },
  BE: { country: "Belgium", continent: "Europe", lat: 50.8503, lng: 4.3517 },
  BA: { country: "Bosnia and Herzegovina", continent: "Europe", lat: 43.8563, lng: 18.4131 },
  BR: { country: "Brazil", continent: "South America", lat: -23.5505, lng: -46.6333 },
  BN: { country: "Brunei", continent: "Asia", lat: 4.9031, lng: 114.9398 },
  BG: { country: "Bulgaria", continent: "Europe", lat: 42.6977, lng: 23.3219 },
  KH: { country: "Cambodia", continent: "Asia", lat: 11.5564, lng: 104.9282 },
  CM: { country: "Cameroon", continent: "Africa", lat: 3.848, lng: 11.5021 },
  CA: { country: "Canada", continent: "North America", lat: 45.4215, lng: -75.6972 },
  CL: { country: "Chile", continent: "South America", lat: -33.4489, lng: -70.6693 },
  CN: { country: "China", continent: "Asia", lat: 39.9042, lng: 116.4074 },
  CO: { country: "Colombia", continent: "South America", lat: 4.711, lng: -74.0721 },
  CR: { country: "Costa Rica", continent: "North America", lat: 9.9281, lng: -84.0907 },
  HR: { country: "Croatia", continent: "Europe", lat: 45.815, lng: 15.9819 },
  CU: { country: "Cuba", continent: "North America", lat: 23.1136, lng: -82.3666 },
  CY: { country: "Cyprus", continent: "Europe", lat: 35.1856, lng: 33.3823 },
  CZ: { country: "Czechia", continent: "Europe", lat: 50.0755, lng: 14.4378 },
  DK: { country: "Denmark", continent: "Europe", lat: 55.6761, lng: 12.5683 },
  EC: { country: "Ecuador", continent: "South America", lat: -0.1807, lng: -78.4678 },
  EG: { country: "Egypt", continent: "Africa", lat: 30.0444, lng: 31.2357 },
  EE: { country: "Estonia", continent: "Europe", lat: 59.437, lng: 24.7536 },
  ET: { country: "Ethiopia", continent: "Africa", lat: 9.032, lng: 38.7469 },
  FI: { country: "Finland", continent: "Europe", lat: 60.1699, lng: 24.9384 },
  FR: { country: "France", continent: "Europe", lat: 48.8566, lng: 2.3522 },
  GE: { country: "Georgia", continent: "Asia", lat: 41.7151, lng: 44.8271 },
  DE: { country: "Germany", continent: "Europe", lat: 52.52, lng: 13.405 },
  GH: { country: "Ghana", continent: "Africa", lat: 5.6037, lng: -0.187 },
  GR: { country: "Greece", continent: "Europe", lat: 37.9838, lng: 23.7275 },
  HK: { country: "China (Hong Kong)", continent: "Asia", lat: 22.3193, lng: 114.1694 },
  HU: { country: "Hungary", continent: "Europe", lat: 47.4979, lng: 19.0402 },
  IS: { country: "Iceland", continent: "Europe", lat: 64.1466, lng: -21.9426 },
  IN: { country: "India", continent: "Asia", lat: 28.6139, lng: 77.209 },
  ID: { country: "Indonesia", continent: "Asia", lat: -6.2088, lng: 106.8456 },
  IR: { country: "Iran", continent: "Asia", lat: 35.6892, lng: 51.389 },
  IQ: { country: "Iraq", continent: "Asia", lat: 33.3152, lng: 44.3661 },
  IE: { country: "Ireland", continent: "Europe", lat: 53.3498, lng: -6.2603 },
  IL: { country: "Israel", continent: "Asia", lat: 31.7683, lng: 35.2137 },
  IT: { country: "Italy", continent: "Europe", lat: 41.9028, lng: 12.4964 },
  JP: { country: "Japan", continent: "Asia", lat: 35.6762, lng: 139.6503 },
  JO: { country: "Jordan", continent: "Asia", lat: 31.9454, lng: 35.9284 },
  KZ: { country: "Kazakhstan", continent: "Asia", lat: 51.1694, lng: 71.4491 },
  KE: { country: "Kenya", continent: "Africa", lat: -1.2921, lng: 36.8219 },
  KW: { country: "Kuwait", continent: "Asia", lat: 29.3759, lng: 47.9774 },
  LV: { country: "Latvia", continent: "Europe", lat: 56.9496, lng: 24.1052 },
  LB: { country: "Lebanon", continent: "Asia", lat: 33.8938, lng: 35.5018 },
  LY: { country: "Libya", continent: "Africa", lat: 32.8872, lng: 13.1913 },
  LT: { country: "Lithuania", continent: "Europe", lat: 54.6872, lng: 25.2797 },
  LU: { country: "Luxembourg", continent: "Europe", lat: 49.6116, lng: 6.1319 },
  MO: { country: "Macau", continent: "Asia", lat: 22.1987, lng: 113.5439 },
  MY: { country: "Malaysia", continent: "Asia", lat: 3.139, lng: 101.6869 },
  MT: { country: "Malta", continent: "Europe", lat: 35.8989, lng: 14.5146 },
  MX: { country: "Mexico", continent: "North America", lat: 19.4326, lng: -99.1332 },
  MA: { country: "Morocco", continent: "Africa", lat: 34.0209, lng: -6.8416 },
  MM: { country: "Myanmar", continent: "Asia", lat: 16.8661, lng: 96.1951 },
  MK: { country: "North Macedonia", continent: "Europe", lat: 41.9981, lng: 21.4254 },
  NP: { country: "Nepal", continent: "Asia", lat: 27.7172, lng: 85.324 },
  NL: { country: "Netherlands", continent: "Europe", lat: 52.3676, lng: 4.9041 },
  NZ: { country: "New Zealand", continent: "Oceania", lat: -36.8485, lng: 174.7633 },
  NG: { country: "Nigeria", continent: "Africa", lat: 9.0765, lng: 7.3986 },
  NO: { country: "Norway", continent: "Europe", lat: 59.9139, lng: 10.7522 },
  OM: { country: "Oman", continent: "Asia", lat: 23.588, lng: 58.3829 },
  PK: { country: "Pakistan", continent: "Asia", lat: 33.6844, lng: 73.0479 },
  PS: { country: "Palestine", continent: "Asia", lat: 31.9038, lng: 35.2034 },
  PE: { country: "Peru", continent: "South America", lat: -12.0464, lng: -77.0428 },
  PH: { country: "Philippines", continent: "Asia", lat: 14.5995, lng: 120.9842 },
  PL: { country: "Poland", continent: "Europe", lat: 52.2297, lng: 21.0122 },
  PT: { country: "Portugal", continent: "Europe", lat: 38.7223, lng: -9.1393 },
  QA: { country: "Qatar", continent: "Asia", lat: 25.2854, lng: 51.531 },
  RO: { country: "Romania", continent: "Europe", lat: 44.4268, lng: 26.1025 },
  RU: { country: "Russia", continent: "Europe", lat: 55.7558, lng: 37.6173 },
  RW: { country: "Rwanda", continent: "Africa", lat: -1.9441, lng: 30.0619 },
  SA: { country: "Saudi Arabia", continent: "Asia", lat: 24.7136, lng: 46.6753 },
  SN: { country: "Senegal", continent: "Africa", lat: 14.7167, lng: -17.4677 },
  RS: { country: "Serbia", continent: "Europe", lat: 44.7866, lng: 20.4489 },
  SG: { country: "Singapore", continent: "Asia", lat: 1.3521, lng: 103.8198 },
  SK: { country: "Slovakia", continent: "Europe", lat: 48.1486, lng: 17.1077 },
  SI: { country: "Slovenia", continent: "Europe", lat: 46.0569, lng: 14.5058 },
  ZA: { country: "South Africa", continent: "Africa", lat: -33.9249, lng: 18.4241 },
  KR: { country: "South Korea", continent: "Asia", lat: 37.5665, lng: 126.978 },
  ES: { country: "Spain", continent: "Europe", lat: 40.4168, lng: -3.7038 },
  LK: { country: "Sri Lanka", continent: "Asia", lat: 6.9271, lng: 79.8612 },
  SD: { country: "Sudan", continent: "Africa", lat: 15.5007, lng: 32.5599 },
  SE: { country: "Sweden", continent: "Europe", lat: 59.3293, lng: 18.0686 },
  CH: { country: "Switzerland", continent: "Europe", lat: 47.3769, lng: 8.5417 },
  SY: { country: "Syria", continent: "Asia", lat: 33.5138, lng: 36.2765 },
  TW: { country: "Taiwan", continent: "Asia", lat: 25.033, lng: 121.5654 },
  TZ: { country: "Tanzania", continent: "Africa", lat: -6.163, lng: 35.7516 },
  TH: { country: "Thailand", continent: "Asia", lat: 13.7563, lng: 100.5018 },
  TN: { country: "Tunisia", continent: "Africa", lat: 36.8065, lng: 10.1815 },
  TR: { country: "Turkey", continent: "Asia", lat: 39.9334, lng: 32.8597 },
  UG: { country: "Uganda", continent: "Africa", lat: 0.3476, lng: 32.5825 },
  UA: { country: "Ukraine", continent: "Europe", lat: 50.4501, lng: 30.5234 },
  AE: { country: "United Arab Emirates", continent: "Asia", lat: 24.4539, lng: 54.3773 },
  GB: { country: "United Kingdom", continent: "Europe", lat: 51.5074, lng: -0.1278 },
  US: { country: "United States", continent: "North America", lat: 38.8951, lng: -77.0364 },
  UY: { country: "Uruguay", continent: "South America", lat: -34.9011, lng: -56.1645 },
  UZ: { country: "Uzbekistan", continent: "Asia", lat: 41.2995, lng: 69.2401 },
  VE: { country: "Venezuela", continent: "South America", lat: 10.4806, lng: -66.9036 },
  VN: { country: "Vietnam", continent: "Asia", lat: 21.0278, lng: 105.8342 },
  YE: { country: "Yemen", continent: "Asia", lat: 15.3694, lng: 44.191 },
  ZM: { country: "Zambia", continent: "Africa", lat: -15.3875, lng: 28.3228 },
  ZW: { country: "Zimbabwe", continent: "Africa", lat: -17.8252, lng: 31.0335 }
};
var regionDisplayNames = typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
function getCountryGeoInfo(countryCodeRaw, fallbackCountryName) {
  const cc = String(countryCodeRaw || "").trim().toUpperCase();
  if (cc && ISO_COUNTRY_INFO[cc]) {
    return ISO_COUNTRY_INFO[cc];
  }
  if (/^[A-Z]{2}$/.test(cc) && cc !== "UN") {
    let resolvedName = fallbackCountryName?.trim() || "";
    if (!resolvedName && regionDisplayNames) {
      try {
        resolvedName = regionDisplayNames.of(cc) || "";
      } catch {
      }
    }
    return {
      country: resolvedName || cc,
      continent: "Asia",
      lat: 20,
      lng: 10
    };
  }
  return {
    country: fallbackCountryName?.trim() || "International",
    continent: "Asia",
    lat: 20,
    lng: 10
  };
}
var COUNTRY_NAME_ALIASES = [
  [/\b(?:united states(?: of america)?|u\.s\.a\.|usa|u\.s\.)\b/i, "US"],
  [/\b(?:united kingdom|u\.k\.|england|scotland|wales|northern ireland)\b/i, "GB"],
  [/(?:\b(?:people'?s republic of china|p\.?r\.?\s*china|china)\b|中国|中國)/i, "CN"],
  [/(?:\bhong kong\b|香港)/i, "HK"],
  [/(?:\b(?:republic of korea|south korea)\b|한국|대한민국)/i, "KR"],
  [/(?:\btaiwan\b|台灣|臺灣|台北)/i, "TW"],
  [/\bbangladesh\b/i, "BD"],
  [/\bmalaysia\b/i, "MY"],
  [/\b(?:north macedonia|macedonia)\b/i, "MK"],
  [/\blibya\b/i, "LY"],
  [/\b(?:germany|deutschland)\b/i, "DE"],
  [/\bfrance\b/i, "FR"],
  [/\bcanada\b/i, "CA"],
  [/\baustralia\b/i, "AU"],
  [/(?:\bjapan\b|日本)/i, "JP"],
  [/\bindia\b/i, "IN"],
  [/\bpakistan\b/i, "PK"],
  [/\bsingapore\b/i, "SG"],
  [/\bindonesia\b/i, "ID"],
  [/\bthailand\b/i, "TH"],
  [/(?<![\p{L}\p{N}])(?:vietnam|việt nam)(?![\p{L}\p{N}])/iu, "VN"],
  [/(?:\bsaudi arabia|ksa\b|السعودية)/i, "SA"],
  [/(?:\b(?:united arab emirates|uae)\b|الإمارات)/i, "AE"],
  [/\bqatar\b/i, "QA"],
  [/\boman\b/i, "OM"],
  [/\bkuwait\b/i, "KW"],
  [/\bjordan\b/i, "JO"],
  [/\biran\b/i, "IR"],
  [/\biraq\b/i, "IQ"],
  [/\bisrael\b/i, "IL"],
  [/(?<![\p{L}\p{N}])(?:turkey|türkiye)(?![\p{L}\p{N}])/iu, "TR"],
  [/(?:\begypt\b|مصر)/i, "EG"],
  [/\bmorocco\b/i, "MA"],
  [/\balgeria\b/i, "DZ"],
  [/\btunisia\b/i, "TN"],
  [/\bnigeria\b/i, "NG"],
  [/\bsouth africa\b/i, "ZA"],
  [/\bkenya\b/i, "KE"],
  [/\bethiopia\b/i, "ET"],
  [/\bghana\b/i, "GH"],
  [/(?<![\p{L}\p{N}])(?:spain|españa)(?![\p{L}\p{N}])/iu, "ES"],
  [/\b(?:italy|italia)\b/i, "IT"],
  [/\b(?:(?:the )?netherlands|holland|nederland)\b/i, "NL"],
  [/\b(?:switzerland|schweiz|suisse|svizzera)\b/i, "CH"],
  [/\b(?:sweden|sverige)\b/i, "SE"],
  [/\b(?:norway|norge)\b/i, "NO"],
  [/\b(?:denmark|danmark)\b/i, "DK"],
  [/\b(?:finland|suomi)\b/i, "FI"],
  [/(?<![\p{L}\p{N}])(?:belgium|belgië|belgique)(?![\p{L}\p{N}])/iu, "BE"],
  [/(?<![\p{L}\p{N}])(?:austria|österreich)(?![\p{L}\p{N}])/iu, "AT"],
  [/(?<![\p{L}\p{N}])(?:ireland|éire)(?![\p{L}\p{N}])/iu, "IE"],
  [/\bportugal\b/i, "PT"],
  [/\b(?:poland|polska)\b/i, "PL"],
  [/(?:\bgreece\b|ελλάδα)/i, "GR"],
  [/(?<![\p{L}\p{N}])(?:romania|românia)(?![\p{L}\p{N}])/iu, "RO"],
  [/(?<![\p{L}\p{N}])(?:hungary|magyarország)(?![\p{L}\p{N}])/iu, "HU"],
  [/(?<![\p{L}\p{N}])(?:czech(?:ia| republic)|česká republika)(?![\p{L}\p{N}])/iu, "CZ"],
  [/(?:\brussia(?:n federation)?\b|россия)/i, "RU"],
  [/(?:\bukraine\b|україна)/i, "UA"],
  [/\b(?:brazil|brasil)\b/i, "BR"],
  [/(?<![\p{L}\p{N}])(?:mexico|méxico)(?![\p{L}\p{N}])/iu, "MX"],
  [/\bargentina\b/i, "AR"],
  [/\bchile\b/i, "CL"],
  [/\bcolombia\b/i, "CO"],
  [/\bnew zealand\b/i, "NZ"],
  [/\bnepal\b/i, "NP"],
  [/\bsri lanka\b/i, "LK"],
  [/\bphilippines\b/i, "PH"]
];
var US_STATE_CODES = /* @__PURE__ */ new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "DC"
]);
function inferCountryCodeFromAffiliationString(rawAffil, explicitCountries) {
  for (const rawCode of explicitCountries || []) {
    const upper = String(rawCode || "").trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(upper) && upper !== "UN") {
      return upper;
    }
  }
  const text = String(rawAffil || "").replace(/#TAB#/g, " ").trim();
  if (!text) return "";
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= Math.max(0, parts.length - 3); i--) {
    const seg = parts[i];
    for (const [pattern, code] of COUNTRY_NAME_ALIASES) {
      if (pattern.test(seg)) {
        return code;
      }
    }
    const trailingUsState = seg.match(/\b([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/);
    if (trailingUsState && US_STATE_CODES.has(trailingUsState[1])) {
      return "US";
    }
  }
  for (const [pattern, code] of COUNTRY_NAME_ALIASES) {
    if (pattern.test(text)) {
      return code;
    }
  }
  if (/(?:,|\s)UK\b/.test(text)) return "GB";
  return "";
}
var PURE_SUBUNIT_PREFIX_RE = /^(?:department|dept\.?|school|faculty|division|chair|group|unit|branch|program|programme)\s+of\b/i;
var STRONG_INSTITUTION_KEYWORD_RE = /\b(?:university|universiti|universit[eéaàä]|universitat|universidad|universidade|polytechnic|polytechnique|institute|institut|college|academy|hospital|medical\s+center|medical\s+centre|national\s+laboratory|laboratories|research\s+center|research\s+centre|meta\s+ai|google|deepmind|openai|microsoft|ibm|nvidia|fair|cnrs|inria|csiro|cern|max\s+planck)\b/i;
var STREET_OR_BUILDING_RE = /(?:^\d+\s+[A-Za-z]|\b(?:prosp\.?|prospect|prospekt|ul\.?|ulitsa|street|st\.?|ave\.?|avenue|blvd\.?|boulevard|rd\.?|road|lane|ln\.?|drive|dr\.?|building|bldg\.?|apt\.?|suite|room|rm\.?)\s*#?\d+\b)/i;
var PURE_GEO_OR_POSTAL_RE = /^(?:p\.?\s*o\.?\s*box\b.*|\d{4,6}(?:-\d{4})?|[a-z]{1,2}\d{1,2}\s*\d[a-z]{2}|[A-Z]{2}(?:\s+\d{5})?|usa|u\.s\.a\.|uk|u\.k\.|p\.?r\.?\s*china|china|germany|malaysia|libya|bangladesh|canada|australia|japan|india|france|italy|spain|singapore|south korea|brazil|netherlands|switzerland|sweden|norway|denmark|finland|belgium|austria|ireland|portugal|poland|greece|turkey|egypt|saudi arabia|pakistan|indonesia|thailand|vietnam|taiwan)$/i;
function extractInstitutionFromRawAffiliations(rawStrings, rawCountries) {
  const cleanedLines = (rawStrings || []).map(
    (s) => String(s || "").replace(/#TAB#/g, " ").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim()
  ).filter((s) => s.length >= 3);
  const explicitCC = inferCountryCodeFromAffiliationString("", rawCountries);
  let fallbackCountryCode = explicitCC;
  for (const line of cleanedLines) {
    const countryCode = inferCountryCodeFromAffiliationString(line, rawCountries);
    if (countryCode && !fallbackCountryCode) {
      fallbackCountryCode = countryCode;
    }
    const rawSegments = line.split(/\s*(?:,|;|\|)\s*/).map(
      (seg) => seg.replace(/Universiti\s+Kebagsaan\s+Malaysia/gi, "Universiti Kebangsaan Malaysia").replace(/\b\d{4,6}\b$/g, "").trim()
    ).filter(
      (seg) => seg.length >= 3 && !PURE_GEO_OR_POSTAL_RE.test(seg) && !COUNTRY_NAME_ALIASES.some(
        ([pattern]) => seg.replace(pattern, "").replace(/[\s.,-]+/g, "") === ""
      ) && !/^\d+$/.test(seg)
    );
    const primarySeg = rawSegments.find(
      (seg) => STRONG_INSTITUTION_KEYWORD_RE.test(seg) && !PURE_SUBUNIT_PREFIX_RE.test(seg) && !/^faculty\s+of\b/i.test(seg) && !/^school\s+of\b/i.test(seg)
    ) || rawSegments.find(
      (seg) => STRONG_INSTITUTION_KEYWORD_RE.test(seg) && !PURE_SUBUNIT_PREFIX_RE.test(seg)
    ) || rawSegments.find((seg) => STRONG_INSTITUTION_KEYWORD_RE.test(seg));
    if (primarySeg) {
      return {
        institutionName: primarySeg,
        countryCode
      };
    }
    const firstStreetIdx = rawSegments.findIndex((seg) => STREET_OR_BUILDING_RE.test(seg));
    const preStreetSegments = firstStreetIdx >= 0 ? rawSegments.slice(0, firstStreetIdx) : rawSegments;
    const orgSeg = preStreetSegments.find(
      (seg) => !PURE_SUBUNIT_PREFIX_RE.test(seg) && !STREET_OR_BUILDING_RE.test(seg)
    );
    if (orgSeg && orgSeg.length >= 4) {
      return {
        institutionName: orgSeg,
        countryCode
      };
    }
  }
  if (fallbackCountryCode) {
    return {
      institutionName: "",
      countryCode: fallbackCountryCode
    };
  }
  return null;
}

// src/server/scholarAccuracyHelpers.ts
function parseScholarCitationCount(raw) {
  if (!raw) return 0;
  const trimmed = String(raw).trim();
  const normalizedDots = /^\d{1,3}(?:\.\d{3})+$/.test(trimmed) ? trimmed.replace(/\./g, "") : trimmed;
  const cleaned = normalizedDots.replace(/[,\s\u00A0\u202F]/g, "").trim();
  if (!/^\d+$/.test(cleaned)) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
var EXTENDED_LATIN_MAP = {
  \u00F8: "o",
  \u00D8: "O",
  \u0142: "l",
  \u0141: "L",
  \u0111: "d",
  \u0110: "D",
  \u00F0: "d",
  \u00D0: "D",
  \u00FE: "th",
  \u00DE: "Th",
  \u00DF: "ss",
  "\u1E9E": "Ss",
  \u0131: "i",
  \u0130: "I",
  \u00E6: "ae",
  \u00C6: "Ae",
  \u0153: "oe",
  \u0152: "Oe"
};
function foldLatinExtendedAccents(input) {
  return String(input || "").normalize("NFKC").replace(/[øØłŁđĐðÐþÞßẞıİæÆœŒ]/g, (ch) => EXTENDED_LATIN_MAP[ch] || ch).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function normalizeUnicodeTitleKey(title) {
  return foldLatinExtendedAccents(title).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
var COMMERCIALIZED_CCTLDS = /* @__PURE__ */ new Set([
  "IO",
  "AI",
  "CO",
  "TV",
  "ME",
  "CC",
  "GG",
  "LY",
  "TO",
  "SH",
  "SO",
  "FM",
  "AM",
  "AC",
  "NU",
  "WS",
  "BZ",
  "MS",
  "LA",
  "ST",
  "TK"
]);
function inferCountryCodeFromEmailDomain(rawDomain) {
  if (!rawDomain) return void 0;
  const clean = String(rawDomain).toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (!clean || clean === "scholar.google.com") return void 0;
  const parts = clean.split(".").filter(Boolean);
  if (parts.length < 2) return void 0;
  const tld = parts[parts.length - 1].toUpperCase();
  if (tld === "UK") return "GB";
  if (tld.length !== 2) return void 0;
  if (COMMERCIALIZED_CCTLDS.has(tld)) {
    const sld = parts.length >= 3 ? parts[parts.length - 2] : "";
    if (!["edu", "ac", "gov", "res", "uni"].includes(sld)) {
      return void 0;
    }
  }
  return ISO_COUNTRY_INFO[tld] ? tld : void 0;
}
var INSTITUTION_GENERIC_WORDS = /* @__PURE__ */ new Set([
  "university",
  "universitat",
  "universite",
  "universidad",
  "universidade",
  "universiti",
  "universita",
  "universiteit",
  "institute",
  "institut",
  "institution",
  "college",
  "polytechnic",
  "polytechnique",
  "technology",
  "technological",
  "science",
  "sciences",
  "research",
  "national",
  "international",
  "center",
  "centre",
  "computing",
  "engineering",
  "department",
  "school",
  "academy",
  "foundation",
  "hospital",
  "medical",
  "faculty",
  "laboratory",
  "labs",
  "lab",
  "the",
  "and",
  "for",
  "of",
  "in",
  "at",
  "de",
  "la",
  "del",
  "des",
  "di",
  "du",
  "van",
  "von"
]);
function normalizeInstitutionText(name) {
  return foldLatinExtendedAccents(name).toLowerCase().replace(/[–—-]/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
function extractDistinctiveInstitutionTokens(name) {
  return normalizeInstitutionText(name).split(/\s+/).filter((t) => t.length >= 2 && !INSTITUTION_GENERIC_WORDS.has(t));
}
function areInstitutionNamesEquivalent(nameA, nameB) {
  const normA = normalizeInstitutionText(nameA);
  const normB = normalizeInstitutionText(nameB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");
  if (compactA === compactB) return true;
  const distA = extractDistinctiveInstitutionTokens(normA);
  const distB = extractDistinctiveInstitutionTokens(normB);
  if (distA.length === 0 || distB.length === 0) return false;
  const joinedA = distA.join("");
  const joinedB = distB.join("");
  if (joinedA === joinedB && joinedA.length >= 3) return true;
  const setA = new Set(distA);
  const setB = new Set(distB);
  const aInB = distA.every((t) => setB.has(t) || joinedB.includes(t));
  const bInA = distB.every((t) => setA.has(t) || joinedA.includes(t));
  return aInB && bInA;
}
var INSTITUTION_SUBUNIT_QUALIFIERS = /* @__PURE__ */ new Set([
  "medical",
  "hospital",
  "clinic",
  "dental",
  "pharmacy",
  "nursing",
  "veterinary",
  "school",
  "faculty",
  "department",
  "laboratory",
  "labs",
  "lab",
  "center",
  "centre",
  "press",
  "museum",
  "library",
  "observatory"
]);
function scoreInstitutionCandidate(params) {
  const qNorm = normalizeInstitutionText(params.queryName);
  const qCompact = qNorm.replace(/\s+/g, "");
  const qAllWords = qNorm.split(/\s+/).filter(Boolean);
  const qAllWordSet = new Set(qAllWords);
  const qTokens = extractDistinctiveInstitutionTokens(qNorm);
  const qJoined = qTokens.join("");
  const allNames = [
    params.candidateName,
    ...params.candidateAliases || []
  ].filter(Boolean);
  const candCc = String(params.candidateCountryCode || "").trim().toUpperCase();
  const hintCc = String(params.countryHint || "").trim().toUpperCase();
  const countryMatches = Boolean(hintCc && candCc && candCc === hintCc);
  let bestNameScore = -999;
  let bestTokenHits = 0;
  let bestExact = false;
  let bestExtraDist = 0;
  for (const rawCand of allNames) {
    const cNorm = normalizeInstitutionText(rawCand);
    if (!cNorm) continue;
    const cCompact = cNorm.replace(/\s+/g, "");
    const cAllWords = cNorm.split(/\s+/).filter(Boolean);
    const cAllWordSet = new Set(cAllWords);
    const cTokens = extractDistinctiveInstitutionTokens(cNorm);
    const cJoined = cTokens.join("");
    const unrequestedSubunits = cAllWords.filter(
      (w) => INSTITUTION_SUBUNIT_QUALIFIERS.has(w) && !qAllWordSet.has(w)
    ).length;
    const missingSubunits = qAllWords.filter(
      (w) => INSTITUTION_SUBUNIT_QUALIFIERS.has(w) && !cAllWordSet.has(w)
    ).length;
    const isExact = unrequestedSubunits === 0 && missingSubunits === 0 && (cNorm === qNorm || cCompact === qCompact || qJoined.length >= 4 && qJoined === cJoined);
    let hits = 0;
    for (const qt of qTokens) {
      if (cTokens.includes(qt) || qt.length >= 3 && cCompact.includes(qt)) {
        hits++;
      }
    }
    if (hits < qTokens.length && qTokens.length >= 2) {
      for (let i = 0; i < qTokens.length - 1; i++) {
        const pair = qTokens[i] + qTokens[i + 1];
        if (pair.length >= 5 && cTokens.some((ct) => ct === pair)) {
          hits = Math.min(qTokens.length, hits + 2);
        }
      }
    }
    const extraDist = cTokens.filter(
      (ct) => !qTokens.includes(ct) && !qJoined.includes(ct) && !(ct.length >= 4 && qCompact.includes(ct))
    ).length;
    let score = hits * 25;
    if (isExact) score += 90;
    else if (qTokens.length > 0 && hits === qTokens.length && extraDist === 0 && unrequestedSubunits === 0) {
      score += 55;
    }
    if (extraDist > 0) {
      score -= extraDist * 22;
    }
    if (unrequestedSubunits > 0) {
      score -= unrequestedSubunits * 35;
    }
    if (missingSubunits > 0) {
      score -= missingSubunits * 18;
    }
    if (score > bestNameScore) {
      bestNameScore = score;
      bestTokenHits = hits;
      bestExact = isExact;
      bestExtraDist = extraDist + unrequestedSubunits;
    }
  }
  let totalScore = bestNameScore === -999 ? -100 : bestNameScore;
  if (hintCc) {
    if (candCc === hintCc) totalScore += 95;
    else if (candCc) totalScore -= 95;
  }
  return {
    score: totalScore,
    tokenHits: bestTokenHits,
    exactMatch: bestExact,
    countryMatches,
    extraDistTokens: bestExtraDist
  };
}
function shouldExcludeNonPaperRecord(params) {
  const title = (params.title || "").trim();
  const rawVenue = (params.venue || "").trim();
  const tLower = title.toLowerCase();
  const vLower = rawVenue.toLowerCase();
  const wType = (params.workType || "").toLowerCase();
  const sType = (params.sourceType || "").toLowerCase();
  const fromGs = Boolean(params.fromGoogleScholar);
  if (!title || title.length < 4) return true;
  if (/,\s*0(\s|$)/.test(title) || /,\s*0(\s|$)/.test(rawVenue)) return true;
  if (tLower.includes("the author (s)") || tLower.includes("the author(s)") || /^[a-z]{1,3}\d{4,}$/i.test(title) || /^[a-z]{1,3}\d{4,}\b/i.test(tLower) || /^\[\d+\]\s*/.test(title) || /^\d+$/.test(title) || /\bpp\.\s*\d+/i.test(title) || /\bet\s+al\b/i.test(vLower) || // Venues that are actually author citation headers (e.g., "Surname, F., 2020" or "Surname, A. B.")
  !/journal|conf|proc|trans|ieee|lett|rev|symp|ann|bull|arch|commun|adv|res|rep|chem|phys|eng|med|sci/i.test(
    vLower
  ) && /^[a-z]+,\s*[a-z]\.?(?:\s+[a-z]\.?)?(?:,\s*(?:19|20)\d{2})?$/i.test(
    vLower
  ) || /^seta-d-\d+/i.test(vLower) || !fromGs && (rawVenue.includes("\u2026") || rawVenue.includes("...")) && !/conference|symposium|workshop|proceedings|journal|ieee|international|lecture|transactions|nature|science|acm|springer|elsevier|wiley|mdpi/i.test(
    vLower
  ) && rawVenue.length < 20) {
    return true;
  }
  const strictNonPaperTypes = [
    "dataset",
    "dissertation",
    "thesis",
    "peer-review",
    "component",
    "grant",
    "standard",
    "paratext",
    "erratum",
    "corrigendum",
    "retraction",
    "editorial"
  ];
  const oaOnlyExcludedTypes = [
    "posted-content",
    "preprint",
    "report",
    "letter"
  ];
  const excludedTypes = fromGs ? strictNonPaperTypes : [...strictNonPaperTypes, ...oaOnlyExcludedTypes];
  if (excludedTypes.some((et) => wType === et || wType.includes(et))) {
    return true;
  }
  if (!fromGs && sType === "repository") {
    return true;
  }
  const alwaysExcludedVenuePatterns = [
    "mendeley data",
    "mendeley",
    "dataverse",
    "harvard dataverse",
    "dans data station",
    "data archiving and networked services",
    "(dans)",
    "[google scholar]",
    "stays neutral with regard to jurisdictional claims",
    "zenodo",
    "figshare",
    "dryad",
    "kaggle",
    "github",
    "gitlab",
    "bitbucket",
    "sourceforge",
    "code ocean",
    "open science framework",
    "osf.io",
    "virological"
  ];
  const alwaysExcludedVenueRegexes = [
    /\b(?:phd|master'?s?|bachelor'?s?|doctoral|honor'?s?)?\s*thesis\b/i,
    /\bdissertation\b/i,
    /\bposter(?:s|\s+session|\s+presentation)?\b/i,
    /\b(?:us\s+)?patents?\b/i
  ];
  const oaOnlyPreprintVenuePatterns = [
    "arxiv",
    "biorxiv",
    "medrxiv",
    "techrxiv",
    "chemrxiv",
    "engrxiv",
    "ssrn",
    "research square",
    "preprints",
    "authorea",
    "hal-",
    "technical report",
    "working paper",
    "white paper"
  ];
  const nonPaperVenuePatterns = fromGs ? alwaysExcludedVenuePatterns : [...alwaysExcludedVenuePatterns, ...oaOnlyPreprintVenuePatterns];
  if (nonPaperVenuePatterns.some((pat) => vLower.includes(pat)) || alwaysExcludedVenueRegexes.some((rx) => rx.test(vLower))) {
    return true;
  }
  const repositoryPatterns = [
    "zenodo",
    "dataverse",
    "figshare",
    "dryad",
    "mendeley data",
    "kaggle",
    "github.com",
    "code ocean",
    "[data set]",
    "[dataset]",
    "replication data",
    "open data repository"
  ];
  if (repositoryPatterns.some(
    (pat) => tLower.includes(pat) || vLower.includes(pat)
  )) {
    return true;
  }
  if (/\bversion\s+v?\d+/i.test(vLower) || /\bversion\s+v?\d+/i.test(tLower) || /\bv\d+\.\[google/i.test(vLower) || /^data\s+for:/i.test(tLower) || /^supplementary\s+(data|material|information)/i.test(tLower) || /\bcode\s+repository\b/i.test(tLower) || /\b(phd|master'?s|doctoral)\s+(thesis|dissertation)\b/i.test(tLower)) {
    return true;
  }
  if ((!vLower || vLower === "academic venue") && (params.citations || 0) === 0 && (!params.year || params.year <= 0)) {
    return true;
  }
  if (title.length < 40 && (/,\s*[A-Z]\.?(\s*,\s*|\s+and\s*$|$)/.test(title) || /^(?:[A-Z]\.?\s+){2,}[A-Z][a-z]+(?:\s*,\s*|\s+and\b|$)/.test(title))) {
    return true;
  }
  return false;
}
var CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu;
function tokenizeTitleWords(title) {
  const folded = foldLatinExtendedAccents(title).toLowerCase();
  const tokens = [];
  const seen = /* @__PURE__ */ new Set();
  const addTok = (tok) => {
    if (tok && !seen.has(tok)) {
      seen.add(tok);
      tokens.push(tok);
    }
  };
  for (const rawTok of folded.match(/[\p{L}\p{N}]+/gu) || []) {
    const isAsciiOnly = /^[a-z0-9]+$/.test(rawTok);
    if (isAsciiOnly) {
      if (rawTok.length > 2) addTok(rawTok);
    } else if (rawTok.length >= 2) {
      addTok(rawTok);
    }
  }
  for (const cjkRun of folded.match(CJK_RUN_RE) || []) {
    if (cjkRun.length >= 4) {
      for (let i = 0; i < cjkRun.length - 1; i++) {
        addTok(cjkRun.slice(i, i + 2));
      }
    }
  }
  return tokens;
}
function matchGsTitleToOpenAlexWork(gsTitle, oaWorks, gsYear, excludeOaIds) {
  const gsNorm = normalizeUnicodeTitleKey(gsTitle);
  const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
    gsTitle || ""
  );
  if (gsNorm.length < (hasCjk ? 3 : 4)) return null;
  const hasValidGsYear = typeof gsYear === "number" && gsYear >= 1950;
  const availableWorks = excludeOaIds ? oaWorks.filter((w) => {
    const id = String(w?.id || "");
    return !id || !excludeOaIds.has(id);
  }) : oaWorks;
  const isYearCompatible = (w, isExactTitle) => {
    if (!hasValidGsYear) return true;
    const oaYear = Number(w?.publication_year || 0);
    if (oaYear < 1950) return true;
    const diff = Math.abs(oaYear - gsYear);
    if (!hasCjk && gsNorm.length <= 20) return diff === 0;
    return isExactTitle ? diff <= 2 : diff <= 2;
  };
  const pickClosestYear = (matches) => {
    if (matches.length === 0) return null;
    if (!hasValidGsYear || matches.length === 1) return matches[0];
    return [...matches].sort((a, b) => {
      const da = Math.abs((Number(a?.publication_year) || gsYear) - gsYear);
      const db = Math.abs((Number(b?.publication_year) || gsYear) - gsYear);
      return da - db;
    })[0];
  };
  const exactMatches = [];
  for (const w of availableWorks) {
    const oaTitle = String(w?.title || w?.display_name || "");
    const oaNorm = normalizeUnicodeTitleKey(oaTitle);
    if (!oaNorm) continue;
    if (oaNorm === gsNorm && isYearCompatible(w, true)) {
      exactMatches.push(w);
    }
  }
  if (exactMatches.length > 0) return pickClosestYear(exactMatches);
  const containmentMatches = [];
  const minContainLen = hasCjk ? 10 : 28;
  for (const w of availableWorks) {
    const oaTitle = String(w?.title || w?.display_name || "");
    const oaNorm = normalizeUnicodeTitleKey(oaTitle);
    if (!oaNorm) continue;
    const minLen = Math.min(gsNorm.length, oaNorm.length);
    const maxLen = Math.max(gsNorm.length, oaNorm.length);
    if (minLen >= minContainLen && minLen / maxLen >= 0.7 && (oaNorm.includes(gsNorm) || gsNorm.includes(oaNorm)) && isYearCompatible(w, false)) {
      containmentMatches.push(w);
    }
  }
  if (containmentMatches.length > 0) return pickClosestYear(containmentMatches);
  const gsTokens = new Set(tokenizeTitleWords(gsTitle));
  if (gsTokens.size < 3) return null;
  let bestWork = null;
  let bestScore = 0;
  for (const w of availableWorks) {
    if (!isYearCompatible(w, false)) continue;
    const oaTitle = String(w?.title || w?.display_name || "");
    const oaTokens = Array.from(new Set(tokenizeTitleWords(oaTitle)));
    if (oaTokens.length < 3) continue;
    let overlap = 0;
    for (const t of oaTokens) {
      if (gsTokens.has(t)) overlap++;
    }
    const maxSize = Math.max(gsTokens.size, oaTokens.length);
    const score = overlap / maxSize;
    if (score > bestScore && score >= 0.72) {
      bestScore = score;
      bestWork = w;
    }
  }
  return bestWork;
}
function detectFirstAuthorFromGsText(authorsText, targetName, isSameNameFn) {
  const firstAuthor = String(authorsText || "").split(",")[0]?.replace(/\.\.\./g, "").trim();
  if (!firstAuthor || !targetName) return "Co-Author";
  return isSameNameFn(firstAuthor, targetName) ? "First Author" : "Co-Author";
}

// src/server/openAlexDisambiguation.ts
var AFFIL_STOPWORDS = /* @__PURE__ */ new Set([
  "dept",
  "department",
  "division",
  "unit",
  "group",
  "lab",
  "laboratory",
  "center",
  "centre",
  "research",
  "studies",
  "student",
  "candidate",
  "doctoral",
  "postdoc",
  "postdoctoral",
  "professor",
  "prof",
  "lecturer",
  "instructor",
  "researcher",
  "fellow",
  "senior",
  "junior",
  "principal",
  "lead",
  "visiting",
  "adjunct",
  "honorary",
  "distinguished",
  "post",
  "graduate",
  "undergraduate",
  "postgraduate",
  "associate",
  "assistant",
  "emeritus",
  "dean",
  "head",
  "director",
  "chairman",
  "chair",
  "member",
  "leave",
  "phd",
  "msc",
  "bsc",
  "bachelor",
  "master",
  "masters",
  "engr",
  "eng",
  "beng",
  "meng",
  "btech",
  "mtech",
  "bba",
  "mba",
  "eee",
  "cse",
  "ece",
  "dr",
  "faculty",
  "univ",
  "university",
  "institute",
  "institution",
  "academic",
  "college",
  "school",
  "polytechnic",
  "international",
  "national",
  "state",
  "applied",
  "general",
  "unlisted",
  "technology",
  "technological",
  "science",
  "sciences",
  "engineering",
  "computer",
  "and",
  "the",
  "for",
  "of"
]);
var COUNTRY_AND_DEMONYM_WORDS = /* @__PURE__ */ new Set([
  "bangladesh",
  "bangladeshi",
  "malaysia",
  "malaysian",
  "india",
  "indian",
  "pakistan",
  "pakistani",
  "china",
  "chinese",
  "japan",
  "japanese",
  "korea",
  "korean",
  "indonesia",
  "indonesian",
  "vietnam",
  "vietnamese",
  "thailand",
  "thai",
  "taiwan",
  "taiwanese",
  "singapore",
  "singaporean",
  "denmark",
  "danish",
  "france",
  "french",
  "germany",
  "german",
  "spain",
  "spanish",
  "italy",
  "italian",
  "united",
  "states",
  "kingdom",
  "britain",
  "british",
  "england",
  "english",
  "australia",
  "australian",
  "canada",
  "canadian",
  "america",
  "american",
  "egypt",
  "egyptian",
  "turkey",
  "turkish",
  "iran",
  "iranian",
  "saudi",
  "arabia",
  "arabian",
  "nigeria",
  "nigerian",
  "kenya",
  "kenyan",
  "ghana",
  "ghanaian",
  "ethiopia",
  "ethiopian",
  "russia",
  "russian",
  "brazil",
  "brazilian",
  "mexico",
  "mexican",
  "europe",
  "european",
  "asia",
  "asian",
  "africa",
  "african"
]);
function normalizeAsciiWords(input) {
  return foldLatinExtendedAccents(input).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
function extractAffiliationKeywords(text) {
  const cleaned = normalizeAsciiWords(text).replace(
    /\bindependent\s+(?:researcher|scholar|scientist|author|consultant|unlisted)\b/g,
    " "
  ).replace(/^independent(?:\s+unlisted)?$/g, " ");
  return Array.from(
    new Set(
      cleaned.split(/\s+/).filter((t) => t.length >= 3 && !AFFIL_STOPWORDS.has(t))
    )
  );
}
function countStrictAffiliationKeywordMatches(candidateInstText, affilTokens) {
  const normCand = normalizeAsciiWords(candidateInstText);
  if (!normCand || affilTokens.length === 0) return 0;
  const candWords = new Set(normCand.split(/\s+/).filter(Boolean));
  if (candWords.size === 0) return 0;
  const nonCountryTokens = affilTokens.filter(
    (t) => !COUNTRY_AND_DEMONYM_WORDS.has(t)
  );
  const countryTokens = affilTokens.filter(
    (t) => COUNTRY_AND_DEMONYM_WORDS.has(t)
  );
  const nonCountryHits = nonCountryTokens.filter(
    (t) => candWords.has(t)
  ).length;
  const countryHits = countryTokens.filter((t) => candWords.has(t)).length;
  if (nonCountryTokens.length > 0) {
    const requiredHits = Math.min(2, nonCountryTokens.length);
    if (nonCountryHits < requiredHits) return 0;
    return nonCountryHits + countryHits;
  }
  if (countryHits === countryTokens.length && candWords.size <= countryTokens.length + 3) {
    return countryHits;
  }
  return 0;
}
function doesInstitutionTextStrictlyMatchKeywords(candidateInstText, affilTokens) {
  return countStrictAffiliationKeywordMatches(candidateInstText, affilTokens) > 0;
}
function stripAuthorHonorificsBasic(name) {
  return String(name || "").replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/,\s*(?:phd|ph\.d\.|dr\.?|prof\.?)\b.*/gi, " ").replace(/\b(?:prof(?:essor)?|dr|engr|eng)\b\.?/gi, " ").replace(/\s+/g, " ").trim();
}
var MUHAMMAD_PREFIX_VARIANTS = /* @__PURE__ */ new Set([
  "md",
  "mohd",
  "mohammed",
  "muhammad",
  "mohammad",
  "muhammed",
  "mohamad"
]);
function areGivenNameTokensCompatible(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.replace(/v|w/g, "b") === b.replace(/v|w/g, "b")) return true;
  if (MUHAMMAD_PREFIX_VARIANTS.has(a) && MUHAMMAD_PREFIX_VARIANTS.has(b)) {
    return true;
  }
  if (a.length === 1 || b.length === 1) {
    return a[0] === b[0];
  }
  return false;
}
function isOrderedGivenSubsequence(shortTokens, longTokens) {
  if (shortTokens.length === 0 || longTokens.length < shortTokens.length) {
    return false;
  }
  let j = 0;
  let firstMatchIndex = -1;
  let matchedNonPrefix = false;
  let matchedFullWordToInitial = false;
  const matchedLongIndices = /* @__PURE__ */ new Set();
  for (let i = 0; i < shortTokens.length; i++) {
    const tok = shortTokens[i];
    let found = false;
    while (j < longTokens.length) {
      if (areGivenNameTokensCompatible(tok, longTokens[j])) {
        if (firstMatchIndex === -1) firstMatchIndex = j;
        const targetTok = longTokens[j];
        matchedLongIndices.add(j);
        const bothPrefix = MUHAMMAD_PREFIX_VARIANTS.has(tok) && MUHAMMAD_PREFIX_VARIANTS.has(targetTok);
        if (tok.length >= 2 && targetTok.length === 1 && !MUHAMMAD_PREFIX_VARIANTS.has(tok)) {
          matchedFullWordToInitial = true;
        }
        if (!bothPrefix && !(tok.length >= 2 && targetTok.length === 1)) {
          matchedNonPrefix = true;
        }
        j++;
        found = true;
        break;
      }
      j++;
    }
    if (!found) return false;
  }
  if (firstMatchIndex > 0 && shortTokens[0].length === 1 && shortTokens.length === 1) {
    return false;
  }
  const hasUnmatchedFullLongWord = longTokens.some(
    (t, idx) => !matchedLongIndices.has(idx) && t.length >= 2 && !MUHAMMAD_PREFIX_VARIANTS.has(t)
  );
  if (matchedFullWordToInitial && hasUnmatchedFullLongWord) {
    return false;
  }
  const longHasExtraDistinguishingToken = longTokens.length > shortTokens.length && longTokens.some((t) => t.length >= 2 && !MUHAMMAD_PREFIX_VARIANTS.has(t));
  if (!matchedNonPrefix && longHasExtraDistinguishingToken) {
    return false;
  }
  return true;
}
function isSameResearcherNameMatch(candidateName, targetName) {
  const normForName = (raw) => foldLatinExtendedAccents(raw).toLowerCase().replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const c = normForName(candidateName);
  const t = normForName(targetName);
  if (!c || !t) return false;
  if (c === t) return true;
  const isAsciiName = /^[a-z\s]+$/.test(c) && /^[a-z\s]+$/.test(t);
  if (isAsciiName) {
    const cNorm = c.replace(/v|w/g, "b");
    const tNorm = t.replace(/v|w/g, "b");
    if (cNorm === tNorm) return true;
  }
  const cTokens = c.split(/\s+/).filter(Boolean);
  const tTokens = t.split(/\s+/).filter(Boolean);
  if (cTokens.length < 2 || tTokens.length < 2) {
    return false;
  }
  if (cTokens.length === tTokens.length && [...cTokens].sort().join(" ") === [...tTokens].sort().join(" ")) {
    return true;
  }
  const cLast = cTokens[cTokens.length - 1];
  const tLast = tTokens[tTokens.length - 1];
  const lastTokensEquivalent = cLast === tLast || /^[a-z]+$/.test(cLast) && /^[a-z]+$/.test(tLast) && cLast.replace(/v|w/g, "b") === tLast.replace(/v|w/g, "b");
  if (!lastTokensEquivalent) {
    const getHyphenSurnameParts = (raw) => {
      const lastRaw = String(raw || "").trim().split(/\s+/).pop() || "";
      if (!/[-‐‑‒–—]/.test(lastRaw)) return null;
      const parts = lastRaw.split(/[-‐‑‒–—]+/).map(
        (p) => foldLatinExtendedAccents(p).toLowerCase().replace(/[^\p{L}]/gu, "")
      ).filter((p) => p.length >= 2);
      return parts.length >= 2 ? parts : null;
    };
    const cHyphenParts = getHyphenSurnameParts(candidateName);
    const tHyphenParts = getHyphenSurnameParts(targetName);
    const hyphenLastMatches = cHyphenParts && cHyphenParts.includes(tLast) && cTokens.length >= 3 && cTokens.slice(0, -cHyphenParts.length).join(" ") === tTokens.slice(0, -1).join(" ") || tHyphenParts && tHyphenParts.includes(cLast) && tTokens.length >= 3 && tTokens.slice(0, -tHyphenParts.length).join(" ") === cTokens.slice(0, -1).join(" ");
    if (hyphenLastMatches) {
      return true;
    }
    return false;
  }
  const cGiven = cTokens.slice(0, -1);
  const tGiven = tTokens.slice(0, -1);
  if (cGiven.join("") === tGiven.join("")) return true;
  if (cGiven.length === 1 && cGiven[0].length >= 2 && cGiven[0].length === tGiven.length && tGiven.every((tok, idx) => tok[0] === cGiven[0][idx])) {
    return true;
  }
  if (tGiven.length === 1 && tGiven[0].length >= 2 && tGiven[0].length === cGiven.length && cGiven.every((tok, idx) => tok[0] === tGiven[0][idx])) {
    return true;
  }
  const stripLeadingPrefix = (tokens) => tokens.length >= 2 && MUHAMMAD_PREFIX_VARIANTS.has(tokens[0]) ? tokens.slice(1) : tokens;
  const collapseSingleLetterRuns = (tokens) => {
    const out = [];
    let i = 0;
    while (i < tokens.length) {
      if (tokens[i].length === 1) {
        let j = i;
        while (j < tokens.length && tokens[j].length === 1) j++;
        if (j - i >= 2) {
          out.push(tokens.slice(i, j).join(""));
        } else {
          out.push(tokens[i]);
        }
        i = j;
      } else {
        out.push(tokens[i]);
        i++;
      }
    }
    return out;
  };
  const buildVariants = (tokens) => {
    const variants = [tokens];
    const stripped = stripLeadingPrefix(tokens);
    if (stripped !== tokens) variants.push(stripped);
    const collapsed = collapseSingleLetterRuns(tokens);
    if (collapsed.length !== tokens.length) variants.push(collapsed);
    return variants;
  };
  const cVariants = buildVariants(cGiven);
  const tVariants = buildVariants(tGiven);
  for (const cv of cVariants) {
    for (const tv of tVariants) {
      const [shortTokens, longTokens] = cv.length <= tv.length ? [cv, tv] : [tv, cv];
      if (isOrderedGivenSubsequence(shortTokens, longTokens)) {
        return true;
      }
    }
  }
  return false;
}
function scoreOpenAlexAuthorCandidate(author, cleanSearchName, affilTokens, homeCountryCode, isSameName) {
  const disp = String(author?.display_name || "");
  if (!disp || !isSameName(disp, cleanSearchName)) return null;
  const normSearchExact = normalizeAsciiWords(
    stripAuthorHonorificsBasic(cleanSearchName)
  ).replace(/[0-9]/g, "").replace(/\s+/g, " ").trim();
  const normSearchNoMid = normSearchExact.split(" ").filter((w, i, arr) => i === 0 || i === arr.length - 1 || w.length > 1).join(" ");
  const normDispExact = normalizeAsciiWords(stripAuthorHonorificsBasic(disp)).replace(/[0-9]/g, "").replace(/\s+/g, " ").trim();
  const normDispNoMid = normDispExact.split(" ").filter((w, i, arr) => i === 0 || i === arr.length - 1 || w.length > 1).join(" ");
  const joinCompactInitials = (s) => s.replace(/\b(?:[a-z]\s+)+[a-z]\b/g, (m) => m.replace(/\s+/g, ""));
  const normDispCompact = joinCompactInitials(normDispExact);
  const normSearchCompact = joinCompactInitials(normSearchExact);
  const normDispSorted = normDispNoMid.split(" ").filter(Boolean).sort().join(" ");
  const normSearchSorted = normSearchNoMid.split(" ").filter(Boolean).sort().join(" ");
  let score = 0;
  if (normDispExact === normSearchExact) {
    score += 25;
  } else if (normDispCompact === normSearchCompact || normDispNoMid === normSearchNoMid) {
    score += 24;
  } else if (normDispSorted && normDispSorted === normSearchSorted) {
    score += 23;
  }
  const candidateInstitutions = [];
  if (Array.isArray(author.last_known_institutions)) {
    for (const inst of author.last_known_institutions) {
      if (inst?.display_name || inst?.country_code) {
        candidateInstitutions.push({
          name: normalizeAsciiWords(String(inst.display_name || "")),
          countryCode: String(inst.country_code || "").toUpperCase()
        });
      }
    }
  }
  if (Array.isArray(author.affiliations)) {
    for (const aff of author.affiliations) {
      if (aff?.institution?.display_name || aff?.institution?.country_code) {
        candidateInstitutions.push({
          name: normalizeAsciiWords(String(aff.institution.display_name || "")),
          countryCode: String(aff.institution.country_code || "").toUpperCase()
        });
      }
    }
  }
  let affilMatches = 0;
  for (const ci of candidateInstitutions) {
    const matchedCount = countStrictAffiliationKeywordMatches(ci.name, affilTokens);
    if (matchedCount > affilMatches) {
      affilMatches = matchedCount;
    }
  }
  score += affilMatches * 30;
  let countryMatches = 0;
  const upperHomeCountry = String(homeCountryCode || "").trim().toUpperCase();
  if (upperHomeCountry && candidateInstitutions.some((ci) => ci.countryCode === upperHomeCountry)) {
    countryMatches = 1;
    score += 15;
  }
  const worksCount = Number(author.works_count || 0);
  score += Math.min(25, Math.log10(worksCount + 1) * 8);
  const id = String(author.id || "").replace("https://openalex.org/", "").trim();
  if (!id) return null;
  return {
    author,
    id,
    score,
    affilMatches,
    countryMatches,
    worksCount
  };
}
function pickDisambiguationTitles(publications, limit = 4) {
  const chosen = [];
  const seen = /* @__PURE__ */ new Set();
  const tryAdd = (pub) => {
    const t = String(pub?.title || "").trim();
    const key = t.toLowerCase();
    if (!t || t.length < 10 || seen.has(key)) return false;
    seen.add(key);
    chosen.push(t);
    return true;
  };
  for (const pub of publications.slice(0, 3)) {
    if (chosen.length >= limit) break;
    tryAdd(pub);
  }
  const recentPub = publications.find((p) => (p.year || 0) >= 2018 && p.title.length >= 20);
  if (recentPub && chosen.length < limit) {
    tryAdd(recentPub);
  }
  for (const pub of publications) {
    if (chosen.length >= limit) break;
    tryAdd(pub);
  }
  return chosen;
}
function normalizeOrcidUrl(raw) {
  return String(raw || "").trim().replace(/^https?:\/\/orcid\.org\//i, "").toUpperCase();
}
function areOrcidsConflicting(orcidA, orcidB) {
  const cleanA = normalizeOrcidUrl(orcidA);
  const cleanB = normalizeOrcidUrl(orcidB);
  return Boolean(cleanA && cleanB && cleanA !== cleanB);
}
function rankOpenAlexAuthorsFromWorks(worksByTitle, cleanSearchName, affilTokens, homeCountryCode, isSameName, matchWorkFn, collaboratorNames = []) {
  const upperHomeCountry = String(homeCountryCode || "").trim().toUpperCase();
  const cleanCollaborators = collaboratorNames.map((n) => stripAuthorHonorificsBasic(n).trim()).filter(Boolean);
  const candidates = /* @__PURE__ */ new Map();
  for (const entry of worksByTitle) {
    const titleKey = entry.title.toLowerCase();
    for (const w of entry.works) {
      if (!matchWorkFn(entry.title, [w])) continue;
      const authorships = Array.isArray(w.authorships) ? w.authorships : [];
      const workCollabCount = cleanCollaborators.length > 0 ? authorships.filter((otherAu) => {
        const otherName = String(otherAu.author?.display_name || "").trim();
        return otherName && cleanCollaborators.some((colName) => isSameName(otherName, colName));
      }).length : 0;
      for (const au of authorships) {
        const auName = String(au.author?.display_name || "");
        const auId = String(au.author?.id || "").replace("https://openalex.org/", "").trim();
        if (!auId || !auName || !isSameName(auName, cleanSearchName)) continue;
        let stats = candidates.get(auId);
        if (!stats) {
          stats = {
            id: auId,
            orcid: normalizeOrcidUrl(au.author?.orcid) || void 0,
            affilHits: 0,
            countryHits: 0,
            titleHits: 0,
            collaboratorHits: 0,
            seenTitles: /* @__PURE__ */ new Set()
          };
          candidates.set(auId, stats);
        } else if (!stats.orcid) {
          const normO = normalizeOrcidUrl(au.author?.orcid);
          if (normO) stats.orcid = normO;
        }
        if (!stats.seenTitles.has(titleKey)) {
          stats.seenTitles.add(titleKey);
          stats.titleHits++;
          stats.collaboratorHits += workCollabCount;
        }
        const insts = Array.isArray(au.institutions) ? au.institutions : [];
        let workAffilMatched = false;
        let workCountryMatched = false;
        for (const inst of insts) {
          const iName = normalizeAsciiWords(String(inst?.display_name || ""));
          const iCode = String(inst?.country_code || "").trim().toUpperCase();
          if (doesInstitutionTextStrictlyMatchKeywords(iName, affilTokens)) {
            workAffilMatched = true;
          }
          if (upperHomeCountry && iCode === upperHomeCountry) {
            workCountryMatched = true;
          }
        }
        if (workAffilMatched) stats.affilHits++;
        if (workCountryMatched) stats.countryHits++;
      }
    }
  }
  return Array.from(candidates.values()).map((c) => ({
    id: c.id,
    ...c.orcid ? { orcid: c.orcid } : {},
    affilHits: c.affilHits,
    countryHits: c.countryHits,
    titleHits: c.titleHits,
    collaboratorHits: c.collaboratorHits,
    score: c.affilHits * 60 + c.collaboratorHits * 45 + c.countryHits * 25 + c.titleHits * 15
  })).sort(
    (a, b) => b.score - a.score || b.collaboratorHits - a.collaboratorHits || b.affilHits - a.affilHits || b.titleHits - a.titleHits || (b.orcid ? 1 : 0) - (a.orcid ? 1 : 0)
  );
}
var SKIPPED_PROFILE_HOSTS = [
  "scholar.google",
  "linkedin.com",
  "researchgate.net",
  "scopus.com",
  "twitter.com",
  "x.com",
  "facebook.com",
  "instagram.com",
  "github.com",
  "youtube.com",
  "orcid.org",
  "publons.com",
  "webofscience.com",
  "semanticscholar.org",
  "dblp.org",
  "ieee.org",
  "acm.org",
  "springer.com",
  "elsevier.com",
  "wikipedia.org"
];
var PREFERRED_PROFILE_PATTERNS = [
  /orbit\./i,
  /pure\./i,
  /profiles?\./i,
  /people\./i,
  /faculty/i,
  /staff/i,
  /person/i,
  /\.edu(?:\/|$|\.)/i,
  /\.ac\.[a-z]{2}(?:\/|$)/i,
  /\.dk(?:\/|$)/i,
  /\.se(?:\/|$)/i,
  /\.de(?:\/|$)/i,
  /\.uk(?:\/|$)/i
];
function pickInstitutionalProfileUrls(researcherUrls) {
  const scored = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of researcherUrls || []) {
    const raw = String(item?.url?.value || item?.url || "").trim();
    if (!raw || !/^https?:\/\//i.test(raw)) continue;
    const lower = raw.toLowerCase();
    if (SKIPPED_PROFILE_HOSTS.some((h) => lower.includes(h))) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    let priority = 1;
    if (/\/persons?\//i.test(lower) || /pure|orbit/i.test(lower)) priority += 4;
    if (PREFERRED_PROFILE_PATTERNS.some((re) => re.test(lower))) priority += 2;
    if (raw.startsWith("https://")) priority += 1;
    scored.push({ url: raw, priority });
  }
  return scored.sort((a, b) => b.priority - a.priority).map((s) => s.url);
}
var REJECTED_IMAGE_PATTERNS = /(?:logo|icon|favicon|placeholder|default|avatar_scholar|cleardot|blank|spinner|orcid|banner|badge|wordmark|seal|header|footer|share|\.svg(?:$|\?))/i;
function extractPortraitUrlFromHtml(html, pageUrl) {
  if (!html) return null;
  const candidateAttrRegexes = [
    /<meta[^>]*property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["']/i,
    /<meta[^>]*name=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
    /<img[^>]*class=["'][^"']*(?:portrait|avatar|headshot|profile-?photo|person-?image)[^"']*["'][^>]*src=["']([^"']+)["']/i,
    /<img[^>]*src=["']([^"']*\/files-asset\/[^"']+)["']/i
  ];
  for (const re of candidateAttrRegexes) {
    const match = html.match(re);
    const rawCandidate = match?.[1]?.trim();
    if (!rawCandidate || rawCandidate.startsWith("data:")) continue;
    if (REJECTED_IMAGE_PATTERNS.test(rawCandidate)) continue;
    try {
      const resolved = new URL(rawCandidate, pageUrl).toString();
      if (/^https?:\/\//i.test(resolved) && !REJECTED_IMAGE_PATTERNS.test(resolved)) {
        return resolved;
      }
    } catch {
    }
  }
  return null;
}
function buildYahooScholarSearchQueries(name, university) {
  const cleanName = stripAuthorHonorificsBasic(name);
  if (!cleanName) return [];
  const cleanUni = String(university || "").trim();
  const isGenericUni = !cleanUni || /^(?:independent\s*\/\s*unlisted|unlisted|unknown(?:\s+university)?)$/i.test(
    cleanUni
  );
  const queries = [];
  if (!isGenericUni) {
    const shortUni = cleanUni.split(",")[0].trim();
    queries.push(`"${cleanName}" "${shortUni}" scholar.google.com/citations`);
  }
  queries.push(`${cleanName} scholar.google.com/citations`);
  return queries;
}
function extractSameInstitutionAuthorIds(instAuthors, cleanSearchName, isSameName, maxIds = 8, primaryOrcid) {
  const ids = [];
  const normalizedPrimaryOrcid = normalizeOrcidUrl(primaryOrcid);
  const matching = (instAuthors || []).filter((cand) => {
    const cName = String(cand?.display_name || "").trim();
    const cId = String(cand?.id || "").replace("https://openalex.org/", "").trim();
    return Boolean(cId && cName && isSameName(cName, cleanSearchName));
  });
  const distinctOrcids = new Set(
    matching.map((cand) => normalizeOrcidUrl(cand?.orcid)).filter(Boolean)
  );
  const skipAllOrcids = !normalizedPrimaryOrcid && distinctOrcids.size > 1;
  const sorted = [...matching].sort(
    (a, b) => Number(b?.works_count || 0) - Number(a?.works_count || 0)
  );
  for (const cand of sorted) {
    const cId = String(cand?.id || "").replace("https://openalex.org/", "").trim();
    const candOrcid = normalizeOrcidUrl(cand?.orcid);
    if (normalizedPrimaryOrcid && areOrcidsConflicting(normalizedPrimaryOrcid, candOrcid)) {
      continue;
    }
    if (skipAllOrcids && candOrcid) {
      continue;
    }
    if (!ids.includes(cId)) {
      ids.push(cId);
      if (ids.length >= maxIds) break;
    }
  }
  return ids;
}
function shouldKeepCrossrefFallbackWork(params) {
  const { title, authors, targetName, isSameName, affilTokens, candidateTitles } = params;
  const matchingAuthors = (authors || []).filter((au) => {
    const full = `${au?.given || ""} ${au?.family || ""}`.trim();
    return Boolean(full && isSameName(full, targetName));
  });
  if (matchingAuthors.length === 0) return false;
  const normTitle = normalizeAsciiWords(title);
  if (normTitle && candidateTitles && candidateTitles.length > 0) {
    const titleMatched = candidateTitles.some((cand) => {
      const cNorm = normalizeAsciiWords(cand);
      if (!cNorm) return false;
      if (cNorm === normTitle) return true;
      return Math.min(cNorm.length, normTitle.length) >= 24 && (normTitle.includes(cNorm) || cNorm.includes(normTitle));
    });
    if (titleMatched) return true;
  }
  if (affilTokens.length === 0) return false;
  for (const au of matchingAuthors) {
    const affList = Array.isArray(au?.affiliation) ? au.affiliation : [];
    const matchedAffil = affList.some(
      (af) => doesInstitutionTextStrictlyMatchKeywords(String(af?.name || af || ""), affilTokens)
    );
    if (matchedAffil) {
      return true;
    }
  }
  return false;
}
function mapOrcidWorksSummaryToOpenAlexFormat(worksData, authorName, orcidId, existingKeys = /* @__PURE__ */ new Set(), affiliationHint = "") {
  const groups = Array.isArray(worksData?.group) ? worksData.group : [];
  const cleanOrcid = String(orcidId || "").trim();
  const cleanAffil = String(affiliationHint || "").trim();
  const mapped = [];
  for (const group of groups) {
    const summary = Array.isArray(group?.["work-summary"]) ? group["work-summary"][0] : null;
    if (!summary) continue;
    const title = String(summary?.title?.title?.value || "").trim();
    if (!title) continue;
    const normTitleKey = normalizeAsciiWords(title);
    const extIds = Array.isArray(
      summary?.["external-ids"]?.["external-id"]
    ) ? summary["external-ids"]["external-id"] : [];
    const doiEntry = extIds.find(
      (e) => String(e?.["external-id-type"] || "").toLowerCase() === "doi" && String(e?.["external-id-relationship"] || "").toLowerCase() === "self"
    ) || extIds.find(
      (e) => String(e?.["external-id-type"] || "").toLowerCase() === "doi"
    );
    const rawDoi = String(doiEntry?.["external-id-value"] || "").trim();
    const doiKey = rawDoi.toLowerCase();
    if (doiKey && existingKeys.has(`doi:${doiKey}`) || normTitleKey && existingKeys.has(`title:${normTitleKey}`)) {
      continue;
    }
    if (doiKey) existingKeys.add(`doi:${doiKey}`);
    if (normTitleKey) existingKeys.add(`title:${normTitleKey}`);
    const venue = String(summary?.["journal-title"]?.value || "").trim() || "Academic Venue";
    const year = Number(summary?.["publication-date"]?.year?.value) || 2020;
    const workUrl = String(summary?.url?.value || "").trim() || (rawDoi ? `https://doi.org/${rawDoi}` : void 0);
    mapped.push({
      id: rawDoi ? `orcid:${rawDoi}` : `orcid:${title.slice(0, 48)}`,
      title,
      display_name: title,
      publication_year: year,
      type: String(summary?.type || "journal-article").replace(/-/g, "_"),
      doi: rawDoi ? `https://doi.org/${rawDoi}` : void 0,
      open_access: { is_oa: false },
      cited_by_count: 0,
      primary_location: {
        source: { display_name: venue, type: "journal" },
        landing_page_url: workUrl
      },
      authorships: [
        {
          author_position: "first",
          author: {
            display_name: authorName,
            orcid: cleanOrcid ? `https://orcid.org/${cleanOrcid}` : void 0
          },
          institutions: [],
          raw_affiliation_strings: cleanAffil ? [cleanAffil] : []
        }
      ]
    });
  }
  return mapped;
}

// src/server/scholarIdentityResolver.ts
function decodeHtmlEntitiesBasic(raw) {
  return String(raw || "").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&nbsp;/gi, " ").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(
    /&#x([0-9a-f]+);/gi,
    (_m, h) => String.fromCharCode(parseInt(h, 16))
  );
}
function cleanTextFragment(raw) {
  return decodeHtmlEntitiesBasic(
    String(raw || "").replace(/<[^>]+>/g, " ").replace(/[\u202A-\u202E\u200E\u200F]/g, " ")
  ).replace(/\s+/g, " ").trim();
}
function escapeRegExp(val) {
  return val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function extractNameFromScholarTitle(rawTitle) {
  const cleaned = cleanTextFragment(rawTitle).replace(/\s*[-–|]\s*Google\s+(?:Scholar|Acad[eè]mic|Akademik|Cendekia).*$/i, "").replace(/^Google\s+Scholar(?:\s+Profiles)?$/i, "").replace(/^(?:Citations|Profil)\s*$/i, "").trim();
  if (!cleaned || cleaned.length < 3 || /^google\s*scholar$/i.test(cleaned) || /^citations$/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}
function extractEmbeddedOrcid(text) {
  const match = String(text || "").match(/\b(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\b/i);
  return match ? match[1].toUpperCase() : void 0;
}
var GENERIC_PLACEHOLDER_AFFILS = /* @__PURE__ */ new Set([
  "independent / unlisted",
  "independent",
  "unlisted",
  "unknown",
  "unknown university",
  "international",
  "academic researcher",
  "academic institution",
  "research institution",
  "academic research university",
  "academic university",
  "research university"
]);
function isInformativeAffiliation(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  return Boolean(clean && clean.length >= 3 && !GENERIC_PLACEHOLDER_AFFILS.has(clean));
}
function normalizeCountryCodeOpt(raw) {
  const cc = String(raw || "").trim().toUpperCase();
  if (cc.length === 2 && cc !== "UN") return cc;
  if (raw && raw.length > 2) {
    const inferred = inferCountryCodeFromAffiliationString(raw);
    if (inferred && inferred.length === 2 && inferred !== "UN") return inferred;
  }
  return void 0;
}
function extractScholarIdentityFromYahooHtml(html, scholarId) {
  if (!html || !scholarId) return null;
  const escapedId = escapeRegExp(scholarId.trim());
  const exactUserUrlRe = new RegExp(
    `scholar\\.google\\.[^"'\\s<]*citations[^"'\\s<]*[?&]user=${escapedId}(?:&|$|#|"|')`
  );
  const directUserParamRe = new RegExp(`[?&]user=${escapedId}(?:&|$|#)`);
  const blocks = html.split(/<div[^>]*class="[^"]*algo(?:-sr)?[^"]*"/i).slice(1);
  for (const rawBlock of blocks) {
    const seg = rawBlock.slice(0, 5e3);
    const hrefMatches = [...seg.matchAll(/href="([^"]+)"/gi)].map(
      (m) => m[1]
    );
    let pointsToExactUser = false;
    for (const href of hrefMatches) {
      let decoded = decodeHtmlEntitiesBasic(href);
      try {
        decoded = decodeURIComponent(decoded);
        decoded = decodeURIComponent(decoded);
      } catch {
      }
      if (exactUserUrlRe.test(decoded) || decoded.includes("scholar.google.") && directUserParamRe.test(decoded)) {
        pointsToExactUser = true;
        break;
      }
    }
    if (!pointsToExactUser) continue;
    const titleMatch = seg.match(
      /<h3[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i
    );
    const titleName = titleMatch?.[1] ? extractNameFromScholarTitle(titleMatch[1]) : "";
    const snippetMatch = seg.match(/<div[^>]*class="[^"]*compText[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || seg.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippetText = snippetMatch?.[1] ? cleanTextFragment(snippetMatch[1]) : "";
    let resolvedName = titleName;
    let affiliationHint = "";
    if (snippetText) {
      const beforeCitedBy = snippetText.split(/\bCited\s+by\b/i)[0] || "";
      const cleanParts = beforeCitedBy.split(/\s+[-–]\s+/).map((p) => p.replace(/^Verified email at\s+\S+/i, "").trim()).filter((p) => p && !/^google\s+scholar$/i.test(p));
      if (!resolvedName && cleanParts.length >= 1) {
        const candidateName = extractNameFromScholarTitle(cleanParts[0]);
        if (candidateName && candidateName.split(/\s+/).length <= 6) {
          resolvedName = candidateName;
        }
      }
      if (cleanParts.length >= 2) {
        affiliationHint = cleanParts.slice(resolvedName && cleanParts[0].includes(resolvedName) ? 1 : 0).join(", ").slice(0, 140);
      } else if (resolvedName && cleanParts.length === 1 && cleanParts[0] !== resolvedName) {
        affiliationHint = cleanParts[0].slice(0, 140);
      }
    }
    if (resolvedName) {
      return {
        name: resolvedName,
        ...affiliationHint ? { affiliationHint } : {},
        source: "yahoo-scholar-index"
      };
    }
  }
  return null;
}
function collectScholarStoreIdentityAndEvidence(params) {
  const targetId = String(params.scholarId || "").trim();
  if (!targetId) {
    return { identity: null, knownWorkTitles: [], knownCollaboratorNames: [] };
  }
  const bestName = {
    value: null
  };
  const coAuthorNameCounts = /* @__PURE__ */ new Map();
  const affilVotes = /* @__PURE__ */ new Map();
  const evidenceItems = [];
  let bestOrcid;
  let bestFields;
  const recordName = (name, source, priority) => {
    const clean = String(name || "").trim();
    if (!clean) return;
    const embeddedOrcid = extractEmbeddedOrcid(clean);
    if (embeddedOrcid && !bestOrcid) {
      bestOrcid = embeddedOrcid;
    }
    if (!bestName.value || priority > bestName.value.priority) {
      bestName.value = { name: clean, source, priority };
    }
  };
  const recordCoAuthorName = (name, source, priority) => {
    const clean = String(name || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    const prev = coAuthorNameCounts.get(key);
    if (prev) {
      prev.count++;
      if (priority > prev.priority) {
        prev.priority = priority;
        prev.source = source;
        prev.display = clean;
      }
    } else {
      coAuthorNameCounts.set(key, {
        display: clean,
        count: 1,
        source,
        priority
      });
    }
  };
  const recordAffilVote = (rawAffil, rawCountry, weight) => {
    const cleanAffil = String(rawAffil || "").trim();
    if (!isInformativeAffiliation(cleanAffil)) return;
    const key = cleanAffil.toLowerCase();
    const cc = normalizeCountryCodeOpt(rawCountry);
    const prev = affilVotes.get(key);
    if (prev) {
      prev.weight += weight;
      if (!prev.countryCode && cc) prev.countryCode = cc;
    } else {
      affilVotes.set(key, { affil: cleanAffil, countryCode: cc, weight });
    }
  };
  for (const reg of params.registeredUsers || []) {
    if (String(reg?.scholarUserId || "").trim() === targetId && reg?.name) {
      recordName(reg.name, "registered-user", 10);
      recordAffilVote(reg.affiliation, void 0, 50);
    }
  }
  for (const snapVal of Object.values(params.verifiedSnapshot || {})) {
    const prof = snapVal?.profile || (snapVal?.publications ? snapVal : void 0);
    if (!prof) continue;
    if (String(prof.scholarUserId || "").trim() === targetId && prof.name) {
      recordName(prof.name, "snapshot-profile", 90);
      const snapOrcid = extractEmbeddedOrcid(String(prof.orcid || ""));
      if (snapOrcid && !bestOrcid) bestOrcid = snapOrcid;
      if (Array.isArray(prof.fields) && prof.fields.length > 0 && !bestFields) {
        bestFields = prof.fields;
      }
      recordAffilVote(
        prof.homeUniversity || prof.affiliation,
        void 0,
        500
      );
      for (const pub of prof.publications || []) {
        const title = String(pub?.title || "").trim();
        if (title) {
          evidenceItems.push({
            title,
            affil: String(prof.homeUniversity || prof.affiliation || "").trim(),
            year: Number(pub?.year || 0)
          });
        }
      }
    }
    for (const pub of prof.publications || []) {
      for (const ca of pub?.coAuthors || []) {
        if (String(ca?.scholarUserId || "").trim() === targetId && ca?.name) {
          recordCoAuthorName(String(ca.name), "snapshot-coauthor", 40);
          recordAffilVote(ca.universityName, ca.countryCode, 1);
          const title = String(pub?.title || "").trim();
          if (title) {
            evidenceItems.push({
              title,
              collaborator: String(prof.name || "").trim() || void 0,
              affil: String(ca.universityName || "").trim(),
              year: Number(pub?.year || 0)
            });
          }
        }
      }
    }
  }
  for (const digest of Object.values(params.digests || {})) {
    if (String(digest?.scholarUserId || "").trim() === targetId && digest?.name) {
      recordName(String(digest.name), "works-digest", 80);
      const digestOrcid = extractEmbeddedOrcid(String(digest.orcid || ""));
      if (digestOrcid && !bestOrcid) bestOrcid = digestOrcid;
      if (Array.isArray(digest.fields) && digest.fields.length > 0 && !bestFields) {
        bestFields = digest.fields;
      }
      recordAffilVote(digest.affiliation, digest.country, 300);
      for (const pub of digest?.works || []) {
        const title = String(pub?.title || "").trim();
        if (title) {
          evidenceItems.push({
            title,
            affil: String(digest.affiliation || "").trim(),
            year: Number(pub?.year || 0)
          });
        }
      }
    }
    for (const ca of digest?.coAuthors || []) {
      if (String(ca?.scholarUserId || "").trim() === targetId && ca?.name) {
        recordCoAuthorName(String(ca.name), "digest-coauthor", 45);
        recordAffilVote(ca.universityName, ca.countryCode, 1);
      }
    }
  }
  for (const item of params.colleagueList || []) {
    const id = String(item?.u || item?.userId || "").trim();
    const nm = String(item?.n || item?.name || "").trim();
    if (id === targetId && nm) {
      recordName(nm, "colleague-list", 70);
      recordAffilVote(item?.university, void 0, 2);
    }
  }
  for (const entry of Object.values(params.colleagueDirectory || {})) {
    if (String(entry?.userId || "").trim() === targetId && entry?.name) {
      recordName(String(entry.name), "colleague-directory", 65);
      recordAffilVote(entry.university, void 0, 2);
    }
  }
  for (const [rawKey, entry] of Object.entries(params.coAuthorMap || {})) {
    if (String(entry?.u || "").trim() === targetId && rawKey.trim()) {
      recordName(rawKey.trim(), "coauthor-map", 20);
    }
  }
  if (coAuthorNameCounts.size > 0 && (!bestName.value || bestName.value.priority < 50)) {
    const sortedCo = [...coAuthorNameCounts.values()].sort(
      (a, b) => b.count - a.count || b.priority - a.priority
    );
    bestName.value = {
      name: sortedCo[0].display,
      source: sortedCo[0].source,
      priority: sortedCo[0].priority
    };
  }
  if (!bestName.value) {
    return { identity: null, knownWorkTitles: [], knownCollaboratorNames: [] };
  }
  const topAffil = [...affilVotes.values()].sort((a, b) => b.weight - a.weight)[0];
  const winningAffilLower = topAffil?.affil.toLowerCase();
  const sortedEvidence = [...evidenceItems].sort((a, b) => {
    const aAligned = winningAffilLower && a.affil?.toLowerCase() === winningAffilLower ? 1 : 0;
    const bAligned = winningAffilLower && b.affil?.toLowerCase() === winningAffilLower ? 1 : 0;
    return bAligned - aAligned || b.year - a.year;
  });
  const knownWorkTitles = [];
  const seenTitles = /* @__PURE__ */ new Set();
  const knownCollaboratorNames = [];
  const seenCollabs = /* @__PURE__ */ new Set();
  for (const item of sortedEvidence) {
    if (winningAffilLower && item.affil && isInformativeAffiliation(item.affil) && item.affil.toLowerCase() !== winningAffilLower && knownWorkTitles.length > 0) {
      continue;
    }
    const tKey = item.title.toLowerCase();
    if (!seenTitles.has(tKey) && knownWorkTitles.length < 6) {
      seenTitles.add(tKey);
      knownWorkTitles.push(item.title);
    }
    if (item.collaborator) {
      const cKey = item.collaborator.toLowerCase();
      if (!seenCollabs.has(cKey) && knownCollaboratorNames.length < 6) {
        seenCollabs.add(cKey);
        knownCollaboratorNames.push(item.collaborator);
      }
    }
  }
  const resolvedOrcid = bestOrcid || extractEmbeddedOrcid(bestName.value.name);
  if (!bestFields && bestName.value && params.verifiedSnapshot) {
    for (const snapVal of Object.values(params.verifiedSnapshot)) {
      const prof = snapVal?.profile || (snapVal?.publications ? snapVal : void 0);
      if (prof?.name && isSameResearcherNameMatch(prof.name, bestName.value.name)) {
        if (Array.isArray(prof.fields) && prof.fields.length > 0) {
          bestFields = prof.fields;
          break;
        }
      }
    }
  }
  return {
    identity: {
      name: bestName.value.name,
      ...topAffil?.affil ? { affiliationHint: topAffil.affil } : {},
      ...topAffil?.countryCode ? { countryCodeHint: topAffil.countryCode } : {},
      ...resolvedOrcid ? { orcid: resolvedOrcid } : {},
      ...bestFields && bestFields.length > 0 ? { fields: bestFields } : {},
      source: bestName.value.source
    },
    knownWorkTitles,
    knownCollaboratorNames
  };
}
function lookupScholarIdentityInStores(params) {
  return collectScholarStoreIdentityAndEvidence(params).identity;
}
function lookupScholarWorkEvidenceInStores(params) {
  const res = collectScholarStoreIdentityAndEvidence(params);
  return {
    knownWorkTitles: res.knownWorkTitles,
    knownCollaboratorNames: res.knownCollaboratorNames,
    ...res.identity?.affiliationHint ? { affiliationHint: res.identity.affiliationHint } : {},
    ...res.identity?.countryCodeHint ? { countryCodeHint: res.identity.countryCodeHint } : {}
  };
}
function decodeSearchRedirectUrl(rawHref) {
  const unescaped = decodeHtmlEntitiesBasic(rawHref);
  try {
    const uddgMatch = unescaped.match(/[?&]uddg=([^&]+)/i);
    if (uddgMatch?.[1]) {
      return decodeURIComponent(decodeURIComponent(uddgMatch[1]));
    }
  } catch {
  }
  try {
    const uddgMatch = unescaped.match(/[?&]uddg=([^&]+)/i);
    if (uddgMatch?.[1]) {
      return decodeURIComponent(uddgMatch[1]);
    }
  } catch {
  }
  try {
    return decodeURIComponent(unescaped);
  } catch {
    return unescaped;
  }
}
function extractScholarIdentityFromDdgHtml(html, scholarId) {
  if (!html || !scholarId) return null;
  const escapedId = escapeRegExp(scholarId.trim());
  const exactUserParamRe = new RegExp(`[?&]user=${escapedId}(?:&|$|#)`);
  const titleAnchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i;
  const snippetRe = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i;
  const blocks = html.split(/<div[^>]*class="[^"]*results_links[^"]*"/i).slice(1);
  const segments = blocks.length > 0 ? blocks : [...html.matchAll(/<h2[^>]*class="[^"]*result__title[^"]*"[\s\S]{0,1800}/gi)].map(
    (m) => m[0]
  );
  for (const rawSeg of segments) {
    const seg = rawSeg.slice(0, 4e3);
    const anchor = seg.match(titleAnchorRe);
    if (!anchor) continue;
    const decodedHref = decodeSearchRedirectUrl(anchor[1] || "");
    const hrefMatchesExact = decodedHref.includes("scholar.google.") && exactUserParamRe.test(decodedHref);
    if (!hrefMatchesExact) continue;
    const titleName = extractNameFromScholarTitle(anchor[2] || "");
    const snippetRaw = seg.match(snippetRe)?.[1] || "";
    const snippetText = snippetRaw ? cleanTextFragment(snippetRaw) : "";
    let resolvedName = titleName;
    let affiliationHint = "";
    if (snippetText) {
      const beforeCitedBy = snippetText.split(/\bCited\s+by\b/i)[0] || "";
      const cleanParts = beforeCitedBy.split(/\s+[-–]\s+/).map((p) => p.replace(/^Verified email at\s+\S+/i, "").trim()).filter((p) => p && !/^google\s+scholar$/i.test(p));
      if (!resolvedName && cleanParts.length >= 1) {
        const candidateName = extractNameFromScholarTitle(cleanParts[0]);
        if (candidateName && candidateName.split(/\s+/).length <= 6) {
          resolvedName = candidateName;
        }
      }
      if (cleanParts.length >= 2) {
        affiliationHint = cleanParts.slice(resolvedName && cleanParts[0].includes(resolvedName) ? 1 : 0).join(", ").slice(0, 140);
      } else if (resolvedName && cleanParts.length === 1 && cleanParts[0] !== resolvedName) {
        affiliationHint = cleanParts[0].slice(0, 140);
      }
    }
    if (resolvedName) {
      return {
        name: resolvedName,
        ...affiliationHint ? { affiliationHint } : {},
        source: "ddg-scholar-index"
      };
    }
  }
  return null;
}
function extractCandidateScholarIdsFromGsAuthorSearchHtml(html, researcherName, affiliationHint, nameMatcher) {
  if (!html || !researcherName) return [];
  const cleanTarget = researcherName.trim();
  const affTokens = foldLatinExtendedAccents(affiliationHint || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(
    (t) => t.length >= 4 && !(/* @__PURE__ */ new Set([
      "university",
      "institute",
      "college",
      "department",
      "research",
      "school",
      "center",
      "centre",
      "national",
      "international"
    ])).has(t)
  );
  const cards = html.split(/<div[^>]*class="[^"]*(?:gsc_1usr|gs_ai\s+gs_scl)[^"]*"/i).slice(1);
  const candidates = [];
  const seenIds = /* @__PURE__ */ new Set();
  const foldedTarget = foldLatinExtendedAccents(cleanTarget).toLowerCase().replace(/\s+/g, " ").trim();
  for (const rawCard of cards) {
    const seg = rawCard.slice(0, 4e3);
    const nameBlockMatch = seg.match(/class="[^"]*gs_ai_name[^"]*"[^>]*>[\s\S]{0,600}?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i) || seg.match(/<a[^>]*href="([^"]*citations[^"]*user=[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!nameBlockMatch) continue;
    const href = decodeHtmlEntitiesBasic(nameBlockMatch[1] || "");
    const userMatch = href.match(/[?&]user=([a-zA-Z0-9_-]{8,16})/i);
    const userId = userMatch?.[1]?.trim();
    if (!userId || seenIds.has(userId)) continue;
    const candName = cleanTextFragment(nameBlockMatch[2] || "").replace(/,\s*(?:Ph\.?D\.?|SMIEEE|MIEEE|FIEEE|Dr\.?|Prof\.?)\b.*/gi, "").trim();
    if (!candName) continue;
    const matchesName = nameMatcher ? nameMatcher(candName, cleanTarget) : isSameResearcherNameMatch(candName, cleanTarget);
    if (!matchesName) continue;
    const affMatch = seg.match(/class="[^"]*gs_ai_aff[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const affiliation = affMatch?.[1] ? cleanTextFragment(affMatch[1]) : "";
    const emlMatch = seg.match(/class="[^"]*gs_ai_eml[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const emlText = emlMatch?.[1] ? cleanTextFragment(emlMatch[1]) : "";
    const domainMatch = emlText.match(/Verified email at\s+([a-zA-Z0-9.-]+)/i);
    const verifiedDomain = domainMatch?.[1]?.replace(/\.$/, "") || void 0;
    const cbyMatch = seg.match(/class="[^"]*gs_ai_cby[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const cbyDigits = cbyMatch?.[1] ? cleanTextFragment(cbyMatch[1]).replace(/[^\d,\s.\u00A0\u202F]/g, "").trim() : "";
    const citedBy = parseScholarCitationCount(cbyDigits);
    const foldedCand = foldLatinExtendedAccents(candName).toLowerCase().replace(/\s+/g, " ").trim();
    const foldedAff = foldLatinExtendedAccents(`${affiliation} ${emlText}`).toLowerCase();
    const affHits = affTokens.filter((tok) => foldedAff.includes(tok)).length;
    let score = 40;
    if (foldedCand === foldedTarget) score += 60;
    score += affHits * 45;
    if (verifiedDomain) score += 10;
    score += Math.min(25, Math.log10(citedBy + 1) * 5);
    seenIds.add(userId);
    candidates.push({
      userId,
      name: candName,
      affiliation,
      ...verifiedDomain ? { verifiedDomain } : {},
      citedBy,
      score
    });
  }
  return candidates.sort((a, b) => b.score - a.score || b.citedBy - a.citedBy);
}
function extractCandidateScholarIdsFromSearchHtml(html, researcherName, affiliationHint, nameMatcher) {
  if (!html || !researcherName) return [];
  const cleanTarget = researcherName.trim();
  const affTokens = foldLatinExtendedAccents(affiliationHint || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(
    (t) => t.length >= 4 && !(/* @__PURE__ */ new Set([
      "university",
      "institute",
      "college",
      "department",
      "research",
      "school",
      "center",
      "centre",
      "national",
      "international"
    ])).has(t)
  );
  const scored = [];
  const seen = /* @__PURE__ */ new Set();
  const ddgBlocks = html.split(/<div[^>]*class="[^"]*results_links[^"]*"/i).slice(1);
  const yahooBlocks = html.split(/<div[^>]*class="[^"]*algo(?:-sr)?[^"]*"/i).slice(1);
  const blocks = ddgBlocks.length > 0 ? ddgBlocks : yahooBlocks;
  for (const rawBlock of blocks) {
    const seg = rawBlock.slice(0, 4500);
    const hrefs = [...seg.matchAll(/href="([^"]+)"/gi)].map(
      (m) => decodeSearchRedirectUrl(m[1])
    );
    const scholarHref = hrefs.find(
      (h) => h.includes("scholar.google.") && /[?&]user=([a-zA-Z0-9_-]{10,14})/.test(h)
    );
    if (!scholarHref) continue;
    const idMatch = scholarHref.match(/[?&]user=([a-zA-Z0-9_-]{10,14})/);
    const candId = idMatch?.[1]?.trim();
    if (!candId || seen.has(candId)) continue;
    const titleHtml = seg.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1] || seg.match(/<h3[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || "";
    const titleName = extractNameFromScholarTitle(titleHtml);
    if (!titleName) continue;
    const matchesName = nameMatcher ? nameMatcher(titleName, cleanTarget) : isSameResearcherNameMatch(titleName, cleanTarget);
    if (!matchesName) continue;
    const fullText = foldLatinExtendedAccents(cleanTextFragment(seg)).toLowerCase();
    const affHits = affTokens.filter((tok) => fullText.includes(tok)).length;
    seen.add(candId);
    scored.push({
      id: candId,
      score: 10 + affHits * 15
    });
  }
  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.id);
}
function extractGeneralUrlsFromDdgHtml(html) {
  if (!html) return [];
  const urls = [];
  const seen = /* @__PURE__ */ new Set();
  const matches = html.matchAll(
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"/gi
  );
  for (const m of matches) {
    const decoded = decodeSearchRedirectUrl(m[1] || "").trim();
    if (!decoded || !/^https?:\/\//i.test(decoded)) continue;
    if (/duckduckgo\.com|google\.com\/search|scholar\.google\.|youtube\.com|facebook\.com|twitter\.com|x\.com|linkedin\.com\/pub\/dir/i.test(
      decoded
    )) {
      continue;
    }
    if (!seen.has(decoded)) {
      seen.add(decoded);
      urls.push(decoded);
    }
  }
  return urls;
}

// src/server/scimagoIndex.ts
import fs6 from "fs";
import path6 from "path";
var COUNTRY_SUFFIX_REGEX = /\s*\((?:switzerland|united kingdom|uk|united states|usa|netherlands|the netherlands|germany|france|japan|china|india|singapore|brazil|italy|spain|canada|australia|south korea|korea|poland|russia|russian federation|iran|turkey|malaysia|indonesia|taiwan|sweden|norway|denmark|belgium|austria|czech republic|romania|greece|portugal|mexico|egypt|saudi arabia|pakistan|bangladesh|hong kong|new zealand|ireland|finland|hungary|ukraine|serbia|croatia|bulgaria|slovakia|slovenia|lithuania|estonia|latvia|south africa|nigeria|argentina|chile|colombia|peru|ecuador|cambridge|bristol|london|oxford|basingstoke|bingley|new york|moscow|basel|berlin|tokyo|beijing|paris|amsterdam|banja luka)\)\s*$/i;
var EXACT_ABBREVIATION_EXPANSIONS = {
  "nat commun": "nature communications",
  "nat mach intell": "nature machine intelligence",
  "nat biomed eng": "nature biomedical engineering",
  "nat rev neurosci": "nature reviews neuroscience",
  "nat methods": "nature methods",
  "nat photonics": "nature photonics",
  "nat energy": "nature energy",
  "nat mater": "nature materials",
  "nat electron": "nature electronics",
  "sci rep": "scientific reports",
  "sci adv": "science advances",
  "proc natl acad sci": "proceedings of the national academy of sciences of the united states of america",
  "proc natl acad sci u s a": "proceedings of the national academy of sciences of the united states of america",
  "pnas": "proceedings of the national academy of sciences of the united states of america",
  "proceedings of the national academy of sciences": "proceedings of the national academy of sciences of the united states of america",
  "proc ieee": "proceedings of the ieee",
  "ieee trans pattern anal mach intell": "ieee transactions on pattern analysis and machine intelligence",
  "ieee trans neural netw": "ieee transactions on neural networks and learning systems",
  "ieee transactions on neural networks": "ieee transactions on neural networks and learning systems",
  "ieee trans neural netw learn syst": "ieee transactions on neural networks and learning systems",
  "ieee trans image process": "ieee transactions on image processing",
  "ieee trans signal process": "ieee transactions on signal processing",
  "ieee trans power electron": "ieee transactions on power electronics",
  "ieee trans ind electron": "ieee transactions on industrial electronics",
  "ieee trans ind appl": "ieee transactions on industry applications",
  "ieee trans smart grid": "ieee transactions on smart grid",
  "ieee trans sustain energy": "ieee transactions on sustainable energy",
  "ieee trans energy convers": "ieee transactions on energy conversion",
  "ieee trans power syst": "ieee transactions on power systems",
  "ieee trans power deliv": "ieee transactions on power delivery",
  "ieee trans commun": "ieee transactions on communications",
  "ieee trans wirel commun": "ieee transactions on wireless communications",
  "ieee trans veh technol": "ieee transactions on vehicular technology",
  "ieee trans geosci remote sens": "ieee transactions on geoscience and remote sensing",
  "ieee trans med imaging": "ieee transactions on medical imaging",
  "ieee trans biomed eng": "ieee transactions on biomedical engineering",
  "ieee j biomed health inform": "ieee journal of biomedical and health informatics",
  "ieee j emerg sel top power electron": "ieee journal of emerging and selected topics in power electronics",
  "ieee internet things j": "ieee internet of things journal",
  "ieee signal process mag": "ieee signal processing magazine",
  "ieee signal process lett": "ieee signal processing letters",
  "ieee commun surv tutor": "ieee communications surveys and tutorials",
  "ieee commun mag": "ieee communications magazine",
  "ieee trans audio speech lang process": "ieee/acm transactions on audio speech and language processing",
  "ieee acm trans audio speech lang process": "ieee/acm transactions on audio speech and language processing",
  "appl energy": "applied energy",
  "renew energy": "renewable energy",
  "renew sustain energy rev": "renewable and sustainable energy reviews",
  "energy convers manag": "energy conversion and management",
  "energy convers manag x": "energy conversion and management x",
  "energy rep": "energy reports",
  "j energy storage": "journal of energy storage",
  "j clean prod": "journal of cleaner production",
  "j hazard mater": "journal of hazardous materials",
  "chem eng j": "chemical engineering journal",
  "expert syst appl": "expert systems with applications",
  "knowl based syst": "knowledge based systems",
  "pattern recognit": "pattern recognition",
  "pattern recognit lett": "pattern recognition letters",
  "comput vis image underst": "computer vision and image understanding",
  "int j comput vis": "international journal of computer vision",
  "j mach learn res": "journal of machine learning research",
  "front plant sci": "frontiers in plant science",
  "int j pharm": "international journal of pharmaceutics",
  "int j biol macromol": "international journal of biological macromolecules",
  "int j hydrogen energy": "international journal of hydrogen energy",
  "int j electr power energy syst": "international journal of electrical power and energy systems",
  "sustain energy technol assess": "sustainable energy technologies and assessments",
  "case stud therm eng": "case studies in thermal engineering",
  "appl therm eng": "applied thermal engineering",
  "compos part b eng": "composites part b engineering",
  "compos sci technol": "composites science and technology",
  "compos struct": "composite structures",
  "mater des": "materials and design",
  "adv mater": "advanced materials",
  "acs appl mater interfaces": "acs applied materials and interfaces",
  "bioresour technol": "bioresource technology",
  "anal chem": "analytical chemistry",
  "nucleic acids res": "nucleic acids research",
  "commun acm": "communications of the acm",
  "artif intell": "artificial intelligence",
  "neural netw": "neural networks",
  "neural comput": "neural computation",
  "multimed tools appl": "multimedia tools and applications",
  "iet gener transm distrib": "iet generation transmission and distribution",
  "iet power electron": "iet power electronics",
  "iet renew power gener": "iet renewable power generation",
  "j renew sustain energy": "journal of renewable and sustainable energy",
  "energy explor exploit": "energy exploration and exploitation",
  "int j electron": "international journal of electronics",
  "int j electron lett": "international journal of electronics letters",
  "phys scr": "physica scripta",
  "stat med": "statistics in medicine",
  "biomed res int": "biomed research international",
  "world electr veh j": "world electric vehicle journal",
  "int j thermofluids": "international journal of thermofluids",
  "data brief": "data in brief",
  "results eng": "results in engineering",
  "remote sens": "remote sensing",
  "remote sens environ": "remote sensing of environment"
};
function normalizeJournalTitleKey(raw) {
  const base = String(raw || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&amp;/g, " and ").replace(/&/g, " and ").replace(/[’'`]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return base;
}
function normalizeIssn(raw) {
  const clean = String(raw || "").replace(/[^0-9Xx]/g, "").toUpperCase();
  if (clean.length !== 8) return "";
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}
var ScimagoSjrIndex = class {
  constructor() {
    this.loaded = false;
    this.byIssn = /* @__PURE__ */ new Map();
    this.byExactTitle = /* @__PURE__ */ new Map();
    this.byCleanTitle = /* @__PURE__ */ new Map();
  }
  ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    const candidatePaths = [
      path6.resolve(process.cwd(), "src/data/scimagoSjrIndex.tsv"),
      path6.resolve(process.cwd(), "data/scimagoSjrIndex.tsv")
    ];
    let filePath = "";
    for (const p of candidatePaths) {
      if (fs6.existsSync(p)) {
        filePath = p;
        break;
      }
    }
    if (!filePath) return;
    try {
      const content = fs6.readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line || line.startsWith("#")) continue;
        const parts = line.split("	");
        if (parts.length < 4) continue;
        const title = parts[0].trim();
        const rawIssns = parts[1].trim();
        const type = (parts[2] || "journal").trim().toLowerCase();
        const q = parts[3].trim().toUpperCase();
        if (q !== "Q1" && q !== "Q2" && q !== "Q3" && q !== "Q4") continue;
        const cites2yr = Number(parts[4]) || 0;
        const sjr = Number(parts[5]) || 0;
        const hIndex = Number(parts[6]) || 0;
        const issns = rawIssns ? rawIssns.split(",").map(normalizeIssn).filter(Boolean) : [];
        const rec = {
          title,
          issns,
          type,
          quartile: q,
          cites2yr,
          sjr,
          hIndex
        };
        for (const issn of issns) {
          const prev = this.byIssn.get(issn);
          if (!prev || rec.hIndex > prev.hIndex) {
            this.byIssn.set(issn, rec);
          }
        }
        const exactKey = normalizeJournalTitleKey(title);
        if (exactKey) {
          const prev = this.byExactTitle.get(exactKey);
          if (!prev || rec.hIndex > prev.hIndex) {
            this.byExactTitle.set(exactKey, rec);
          }
        }
        const strippedCountry = title.replace(COUNTRY_SUFFIX_REGEX, "").trim();
        const cleanVariants = /* @__PURE__ */ new Set();
        const k1 = normalizeJournalTitleKey(strippedCountry);
        if (k1) cleanVariants.add(k1);
        if (k1.startsWith("the ")) cleanVariants.add(k1.slice(4));
        if (exactKey.startsWith("the ")) cleanVariants.add(exactKey.slice(4));
        for (const variant of cleanVariants) {
          const prev = this.byCleanTitle.get(variant);
          const recScore = (rec.type === "journal" ? 1e5 : 0) + rec.hIndex * 10 + rec.sjr;
          const prevScore = prev ? (prev.type === "journal" ? 1e5 : 0) + prev.hIndex * 10 + prev.sjr : -1;
          if (!prev || recScore > prevScore) {
            this.byCleanTitle.set(variant, rec);
          }
        }
      }
    } catch {
    }
  }
  lookup(params) {
    this.ensureLoaded();
    if (Array.isArray(params.issns)) {
      for (const raw of params.issns) {
        if (!raw) continue;
        const norm = normalizeIssn(raw);
        if (norm && this.byIssn.has(norm)) {
          return this.byIssn.get(norm);
        }
      }
    }
    const rawVenue = String(params.venue || "").trim();
    if (!rawVenue) return void 0;
    const key = normalizeJournalTitleKey(rawVenue);
    if (!key || key === "academic venue" || key === "unranked") return void 0;
    const expanded = EXACT_ABBREVIATION_EXPANSIONS[key] || key;
    const exactHit = this.byExactTitle.get(expanded);
    const cleanHit = this.byCleanTitle.get(expanded) || (expanded.startsWith("the ") ? this.byCleanTitle.get(expanded.slice(4)) : void 0);
    if (exactHit && cleanHit) {
      if (cleanHit !== exactHit && cleanHit.type === "journal" && cleanHit.hIndex >= Math.max(exactHit.hIndex * 2, 40)) {
        return cleanHit;
      }
      return exactHit;
    }
    return exactHit || cleanHit;
  }
  size() {
    this.ensureLoaded();
    return this.byIssn.size;
  }
};
var scimagoSjrIndex = new ScimagoSjrIndex();

// server.ts
dotenv.config();
function slugifyInstitution(name) {
  return name.toLowerCase().replace(/–|—/g, "-").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "institution";
}
function normalizeUniversityDisplayName(name) {
  const cleaned = name.replace(/East–West University/gi, "East West University").replace(/\s*\([A-Z0-9-]{2,10}\)\s*$/g, "").trim();
  if (/^university of girona$/i.test(cleaned)) return "Universitat de Girona";
  if (/^university politehnica timisoara$/i.test(cleaned))
    return "Politehnica University of Timisoara";
  if (/^cnrs$/i.test(cleaned))
    return "Centre National de la Recherche Scientifique";
  return cleaned;
}
function cleanVenueName(rawVenue) {
  if (!rawVenue) return "Academic Venue";
  let v = rawVenue.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#0*39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&nbsp;/gi, " ").replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec) || 32)).replace(
    /&#x([0-9a-f]+);/gi,
    (_m, hex) => String.fromCodePoint(parseInt(hex, 16) || 32)
  ).replace(/\s+/g, " ").replace(/,\s*(19|20)\d{2}\s*$/, "").trim();
  const dashSplit = v.split(/\s+-\s+/);
  if (dashSplit.length === 2 && dashSplit[0].trim().toLowerCase() === dashSplit[1].trim().toLowerCase()) {
    v = dashSplit[0].trim();
  }
  v = v.replace(/\/Proceedings$/i, "").trim();
  v = v.replace(/,?\s*\bvol\.?\s*\d+.*$/i, "").replace(/,?\s*\bno\.?\s*\d+.*$/i, "").replace(/,?\s*\bpp\.?\s*\d+.*$/i, "").replace(/\s*\((?:cat\.?\s*no\.?|vol\.?|pp\.?|no\.?)[^)]*\)/i, "").replace(/(?:,\s*|\s+)\b(?:cat\.?\s*no\.?|vol\.?|pp\.?|no\.?)\s*[:#]?\s*\d+.*$/i, "").replace(/\s+\d+\s*\([^)]+\).*$/i, "").replace(/\s+\d+\s*,\s*[\d–eE.-]+.*$/i, "").replace(/,\s*\d+-\d+.*$/i, "").replace(/,\s*[A-Za-z]?\d{4,8}\s*$/i, "").replace(/\s+\(\d{4}\)\s*$/i, "").replace(/\s+\d{1,4}\s*$/i, "").replace(/[…\.\s\(]+$/, "").replace(/^[,\s\)-]+|[,\s\(-]+$/g, "").trim();
  const openCount = (v.match(/\(/g) || []).length;
  const closeCount = (v.match(/\)/g) || []).length;
  if (closeCount > openCount && v.endsWith(")")) {
    v = v.replace(/\)+$/, "").trim();
  }
  if (openCount > closeCount && /\([^)]*$/.test(v)) {
    const trailingOpenIdx = v.lastIndexOf("(");
    const trailingFragment = v.slice(trailingOpenIdx + 1).trim();
    if (!trailingFragment || trailingFragment.length <= 2) {
      v = v.slice(0, trailingOpenIdx).trim();
    }
  }
  if (/^renewable\s+(and\s+)?sustainable\s+energy\s+rev/i.test(v))
    return "Renewable and Sustainable Energy Reviews";
  if (/^applied\s+energy/i.test(v) || /^appl\.\s*energy/i.test(v))
    return "Applied Energy";
  if (/^proceedings\s+of\s+the\s+ieee/i.test(v) || /^proc\.\s*ieee/i.test(v))
    return "Proceedings of the IEEE";
  if (/^nature communications/i.test(v) || /^nat\.\s*commun/i.test(v)) return "Nature Communications";
  if (/^the embo journal$/i.test(v)) return "The EMBO Journal";
  if (/^ieee access$/i.test(v)) return "IEEE Access";
  if (/^plos one$/i.test(v)) return "PLOS ONE";
  if (/^scientific reports$/i.test(v)) return "Scientific Reports";
  if (/^front(\.|iers in)\s*plant\s*sci/i.test(v)) return "Frontiers in Plant Science";
  if (/^(sustainable\s+)?energy\s+technol(\.|ogies)\s*(and\s+)?assess/i.test(v))
    return "Sustainable Energy Technologies and Assessments";
  if (/^energy conversion and management:?\s*x$/i.test(v))
    return "Energy Conversion and Management: X";
  if (/^energy conversion and management$/i.test(v))
    return "Energy Conversion and Management";
  if (/^energy$/i.test(v)) return "Energy";
  if (/^gub journal of science and engineering/i.test(v))
    return "GUB Journal of Science and Engineering";
  if (/^journal of engineering and technology\s*(\(jet\))?$/i.test(v))
    return "Journal of Engineering and Technology";
  if (/^int\.\s*j\.\s*comput\.\s*sci\.\s*netw/i.test(v) || /^international journal of computer science and network security/i.test(v)) {
    return "International Journal of Computer Science and Network Security";
  }
  if (!v || v.length <= 2) return "Academic Venue";
  return v;
}
var officialInstitutionGeoCache = /* @__PURE__ */ new Map();
async function queryWikidataInstitutionCoords(institutionName, rorId) {
  try {
    const cleanRor = rorId ? rorId.replace("https://ror.org/", "").trim() : "";
    const sparql = cleanRor ? `SELECT ?coord WHERE { ?item wdt:P6782 "${cleanRor}". ?item wdt:P625 ?coord. } LIMIT 1` : `SELECT ?coord WHERE { ?item rdfs:label "${institutionName.replace(
      /"/g,
      ""
    )}"@en. ?item wdt:P625 ?coord. } LIMIT 1`;
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
        sparql
      )}`,
      {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(3600)
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const wkt = String(data?.results?.bindings?.[0]?.coord?.value || "");
    const m = wkt.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
    if (m) {
      const lng = Number(m[1]);
      const lat = Number(m[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng };
      }
    }
  } catch {
  }
  return null;
}
var openAlexJsonCache = /* @__PURE__ */ new Map();
var nextOpenAlexDirectSlotAt = 0;
var openAlexBudgetExhaustedUntil = 0;
async function acquireOpenAlexDirectSlot() {
  const now = Date.now();
  const waitMs = Math.max(0, nextOpenAlexDirectSlotAt - now);
  nextOpenAlexDirectSlotAt = Math.max(now, nextOpenAlexDirectSlotAt) + 85;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
}
async function fetchOpenAlexJson(url, timeoutMs = 3800) {
  const canonicalUrl = url.replace(
    /([?&])(mailto|api_key)=[^&]+(&|$)/gi,
    (_m, p1, _k, p3) => p3 === "&" ? p1 : ""
  ).replace(/[?&]$/, "");
  const cached = openAlexJsonCache.get(canonicalUrl);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1e3) {
    return cached.data;
  }
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const fullUrl = apiKey ? `${canonicalUrl}${canonicalUrl.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(apiKey)}` : canonicalUrl;
  const searchMatch = canonicalUrl.match(
    /^https:\/\/api\.openalex\.org\/(sources|institutions|works|authors)\?(?:.*&)?search=([^&]+)/i
  );
  const resolveSearchViaZeroCreditAutocomplete = async (entity, encodedQuery) => {
    try {
      await acquireOpenAlexDirectSlot();
      const autoUrl = `https://api.openalex.org/autocomplete/${entity}?q=${encodedQuery}`;
      const autoRes = await fetch(autoUrl, {
        headers: { "User-Agent": "ScholarLens/2.0" },
        signal: AbortSignal.timeout(Math.min(timeoutMs, 3200))
      });
      if (!autoRes.ok) return null;
      const autoData = await autoRes.json();
      let autoItems = Array.isArray(autoData?.results) ? [...autoData.results] : [];
      if (entity === "authors") {
        const decoded = decodeURIComponent(encodedQuery.replace(/\+/g, " ")).trim();
        const words = decoded.split(/\s+/).filter(Boolean);
        if (words.length === 2) {
          const invertedQuery = encodeURIComponent(`${words[1]} ${words[0]}`);
          try {
            const invUrl = `https://api.openalex.org/autocomplete/authors?q=${invertedQuery}`;
            const invRes = await fetch(invUrl, {
              headers: { "User-Agent": "ScholarLens/2.0" },
              signal: AbortSignal.timeout(Math.min(timeoutMs, 2500))
            });
            if (invRes.ok) {
              const invData = await invRes.json();
              const invItems = Array.isArray(invData?.results) ? invData.results : [];
              const seenIds = new Set(autoItems.map((x) => String(x?.id || "")));
              for (const it of invItems) {
                const iId = String(it?.id || "");
                if (iId && !seenIds.has(iId)) {
                  seenIds.add(iId);
                  autoItems.push(it);
                }
              }
            }
          } catch {
          }
        }
        autoItems.sort((a, b) => {
          const aNameMatch = a?.display_name && isSameResearcherName2(a.display_name, decoded) ? 1 : 0;
          const bNameMatch = b?.display_name && isSameResearcherName2(b.display_name, decoded) ? 1 : 0;
          if (aNameMatch !== bNameMatch) return bNameMatch - aNameMatch;
          return Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
        });
      }
      if (autoItems.length === 0) {
        const emptyResult = { results: [] };
        openAlexJsonCache.set(canonicalUrl, {
          ts: Date.now(),
          data: emptyResult
        });
        return emptyResult;
      }
      const maxSingletons = entity === "authors" ? 10 : entity === "institutions" ? 3 : 2;
      const shortIds = autoItems.slice(0, maxSingletons).map(
        (item) => String(item?.id || "").replace("https://openalex.org/", "").trim()
      ).filter(Boolean);
      const fullItems = (await Promise.all(
        shortIds.map(
          (sId) => fetchOpenAlexJson(
            `https://api.openalex.org/${entity}/${sId}`,
            Math.min(timeoutMs, 3200)
          )
        )
      )).filter((item) => Boolean(item?.id));
      const payload = { results: fullItems };
      openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: payload });
      return payload;
    } catch {
      return null;
    }
  };
  const batchFilterMatch = canonicalUrl.match(
    /^https:\/\/api\.openalex\.org\/(institutions|authors|sources|works)\?filter=(?:ids\.)?openalex:([A-Za-z0-9|/https:._-]+?)(?:&|$)/i
  );
  const resolveBatchViaZeroCreditSingletons = async (entity, rawPipeIds) => {
    const ids = decodeURIComponent(rawPipeIds).split("|").map((x) => x.replace("https://openalex.org/", "").trim()).filter(Boolean);
    if (ids.length === 0) return { results: [] };
    const items = [];
    const chunkSize = 10;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const slice = ids.slice(i, i + chunkSize);
      const chunkItems = await Promise.all(
        slice.map(
          (sId) => fetchOpenAlexJson(
            `https://api.openalex.org/${entity}/${sId}`,
            Math.min(timeoutMs, 3e3)
          )
        )
      );
      for (const it of chunkItems) {
        if (it?.id) items.push(it);
      }
    }
    const payload = { results: items };
    openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: payload });
    return payload;
  };
  if (searchMatch && !/[?&]filter=/i.test(canonicalUrl)) {
    const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
      searchMatch[1].toLowerCase(),
      searchMatch[2]
    );
    if (zeroCredResult) return zeroCredResult;
  }
  const isBudgetExhausted = !apiKey && Date.now() < openAlexBudgetExhaustedUntil;
  const isZeroCreditEndpoint = /^https:\/\/api\.openalex\.org\/(?:institutions|authors|sources|works)\/(?:[A-Za-z0-9]+|https?:\/\/doi\.org\/.+|doi:.+|issn:[0-9Xx-]+|orcid:.+)(?:\?|$)/i.test(
    canonicalUrl
  ) || /^https:\/\/api\.openalex\.org\/autocomplete\//i.test(canonicalUrl);
  if (isBudgetExhausted && !isZeroCreditEndpoint) {
    if (batchFilterMatch) {
      const zeroCredBatch = await resolveBatchViaZeroCreditSingletons(
        batchFilterMatch[1].toLowerCase(),
        batchFilterMatch[2]
      );
      if (zeroCredBatch) return zeroCredBatch;
    }
    if (searchMatch) {
      const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
        searchMatch[1].toLowerCase(),
        searchMatch[2]
      );
      if (zeroCredResult) {
        const ccFilterMatch = canonicalUrl.match(
          /[?&]filter=[^&]*country_code:([A-Z]{2})/i
        );
        if (ccFilterMatch && Array.isArray(zeroCredResult.results)) {
          const reqCc = ccFilterMatch[1].toUpperCase();
          const filtered = zeroCredResult.results.filter(
            (r) => String(r?.geo?.country_code || r?.country_code || "").trim().toUpperCase() === reqCc
          );
          return { results: filtered };
        }
        return zeroCredResult;
      }
    }
  }
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await acquireOpenAlexDirectSlot();
      const res = await fetch(fullUrl, {
        headers: {
          "User-Agent": "ScholarLens/2.0"
        },
        signal: AbortSignal.timeout(
          attempt === 0 ? timeoutMs : Math.min(timeoutMs + 1500, 6500)
        )
      });
      if (res.ok) {
        const data = await res.json();
        openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data });
        return data;
      }
      if (res.status === 429) {
        const retryAfterSec = Number(res.headers.get("retry-after") || "");
        let isDailyBudget = false;
        try {
          const errText = await res.text();
          if (/insufficient\s+budget|budget\s+is\s+used\s+up|daily_budget|creditsRemaining":\s*0|dailyRemainingUsd":\s*0/i.test(
            errText
          )) {
            isDailyBudget = true;
          }
        } catch {
        }
        if (isDailyBudget && !apiKey) {
          const cooldownSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? Math.min(Math.max(retryAfterSec, 120), 600) : 600;
          openAlexBudgetExhaustedUntil = Date.now() + cooldownSec * 1e3;
          break;
        }
        if (attempt + 1 < maxAttempts) {
          const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 4 ? retryAfterSec * 1e3 : 350 * (attempt + 1);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        if (!apiKey) {
          openAlexBudgetExhaustedUntil = Math.max(
            openAlexBudgetExhaustedUntil,
            Date.now() + 20 * 1e3
          );
        }
        break;
      } else if (res.status < 500) {
        return null;
      } else if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        continue;
      }
    } catch {
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        continue;
      }
    }
  }
  if (searchMatch) {
    const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
      searchMatch[1].toLowerCase(),
      searchMatch[2]
    );
    if (zeroCredResult) {
      const ccFilterMatch = canonicalUrl.match(
        /[?&]filter=[^&]*country_code:([A-Z]{2})/i
      );
      if (ccFilterMatch && Array.isArray(zeroCredResult.results)) {
        const reqCc = ccFilterMatch[1].toUpperCase();
        const filtered = zeroCredResult.results.filter(
          (r) => String(r?.geo?.country_code || r?.country_code || "").trim().toUpperCase() === reqCc
        );
        return { results: filtered };
      }
      return zeroCredResult;
    }
  }
  if (batchFilterMatch) {
    const zeroCredBatch = await resolveBatchViaZeroCreditSingletons(
      batchFilterMatch[1].toLowerCase(),
      batchFilterMatch[2]
    );
    if (zeroCredBatch) return zeroCredBatch;
  }
  if (!process.env.VERCEL) {
    const relayTargets = [
      {
        type: "raw",
        url: `https://allorigins.hexlet.app/raw?url=${encodeURIComponent(
          fullUrl
        )}`
      },
      {
        type: "wrapped",
        url: `https://allorigins.hexlet.app/get?disableCache=true&url=${encodeURIComponent(
          fullUrl
        )}`
      },
      {
        type: "raw",
        url: `https://scholarlens-analytics.vercel.app/api/scholar/openalex-proxy?url=${encodeURIComponent(
          fullUrl
        )}`
      }
    ];
    try {
      const relayData = await Promise.any(
        relayTargets.map(async (rt) => {
          const rRes = await fetch(rt.url, {
            signal: AbortSignal.timeout(Math.max(timeoutMs, 5500))
          });
          if (!rRes.ok) throw new Error(`status ${rRes.status}`);
          const parsed = rt.type === "wrapped" ? JSON.parse(String((await rRes.json())?.contents || "")) : await rRes.json();
          if (!parsed || parsed.error) throw new Error("invalid payload");
          return parsed;
        })
      );
      if (relayData) {
        openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: relayData });
        return relayData;
      }
    } catch {
    }
  }
  return null;
}
async function resolveInstitutionFromOfficialSources(rawInstName, rawCountryCode, openAlexId, geoCache, allowDirectIdLookup = false) {
  const cleanName = normalizeUniversityDisplayName(rawInstName);
  const normCountryHint = String(rawCountryCode || "").trim().toUpperCase();
  const effectiveCountryHint = normCountryHint.length === 2 && normCountryHint !== "UN" ? normCountryHint : "";
  const lowerClean = cleanName.toLowerCase();
  const isPlaceholderInst = !cleanName || cleanName.length < 3 || (/* @__PURE__ */ new Set([
    "academic research university",
    "research university",
    "academic researcher",
    "academic institution",
    "independent / unlisted",
    "unlisted",
    "unknown",
    "unknown university"
  ])).has(lowerClean);
  if (isPlaceholderInst) {
    const cc = effectiveCountryHint || "UN";
    const countryInfo = cc !== "UN" ? getCountryGeoInfo(cc) : { country: "International", continent: "Asia", lat: 20, lng: 0 };
    return {
      universityId: "unlisted",
      universityName: cleanName || "Academic Institution",
      city: countryInfo.country,
      country: countryInfo.country,
      countryCode: cc,
      continent: countryInfo.continent,
      lat: countryInfo.lat,
      lng: countryInfo.lng
    };
  }
  const cacheKey = `${lowerClean}::${openAlexId || effectiveCountryHint}`;
  if (officialInstitutionGeoCache.has(cacheKey)) {
    const cachedInst = officialInstitutionGeoCache.get(cacheKey);
    if (!allowDirectIdLookup || cachedInst.city !== cachedInst.country) {
      return cachedInst;
    }
  }
  let rec = openAlexId && geoCache?.has(openAlexId) ? geoCache.get(openAlexId) : void 0;
  if (!rec && allowDirectIdLookup && openAlexId && /^I\d+$/i.test(openAlexId)) {
    const directInst = await fetchOpenAlexJson(
      `https://api.openalex.org/institutions/${openAlexId}`,
      2600
    );
    if (directInst?.id) {
      rec = directInst;
      geoCache?.set(openAlexId, directInst);
    }
  }
  if (rec) {
    const cc = (rec.geo?.country_code || rec.country_code || effectiveCountryHint || "UN").toUpperCase();
    const countryInfo = getCountryGeoInfo(cc, rec.geo?.country);
    let lat = typeof rec.geo?.latitude === "number" ? rec.geo.latitude : countryInfo.lat;
    let lng = typeof rec.geo?.longitude === "number" ? rec.geo.longitude : countryInfo.lng;
    if (allowDirectIdLookup && (typeof rec.geo?.latitude !== "number" || typeof rec.geo?.longitude !== "number")) {
      const wdCoords = await queryWikidataInstitutionCoords(
        rec.display_name || cleanName,
        rec.ror
      );
      if (wdCoords) {
        lat = wdCoords.lat;
        lng = wdCoords.lng;
      }
    }
    const resolved = {
      universityId: slugifyInstitution(rec.display_name || cleanName),
      universityName: normalizeUniversityDisplayName(
        rec.display_name || cleanName
      ),
      city: rec.geo?.city || rec.geo?.country || countryInfo.country,
      country: rec.geo?.country || countryInfo.country,
      countryCode: cc,
      continent: countryInfo.continent,
      lat,
      lng
    };
    officialInstitutionGeoCache.set(cacheKey, resolved);
    if (!effectiveCountryHint || cc === effectiveCountryHint) {
      officialInstitutionGeoCache.set(
        `${resolved.universityName.toLowerCase()}::`,
        resolved
      );
    }
    return resolved;
  }
  if (!allowDirectIdLookup && effectiveCountryHint) {
    const countryInfo = getCountryGeoInfo(effectiveCountryHint);
    return {
      universityId: slugifyInstitution(cleanName),
      universityName: cleanName,
      city: countryInfo.country,
      country: countryInfo.country,
      countryCode: effectiveCountryHint,
      continent: countryInfo.continent,
      lat: countryInfo.lat,
      lng: countryInfo.lng
    };
  }
  try {
    const rorHeaders = {
      "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)",
      Accept: "application/json"
    };
    const [rorRes, oaData] = await Promise.all([
      fetch(
        `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
          cleanName
        )}${effectiveCountryHint ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
          effectiveCountryHint
        )}` : ""}`,
        {
          headers: rorHeaders,
          signal: AbortSignal.timeout(3200)
        }
      ).catch(() => null),
      fetchOpenAlexJson(
        `https://api.openalex.org/institutions?search=${encodeURIComponent(
          cleanName
        )}${effectiveCountryHint ? `&filter=country_code:${encodeURIComponent(effectiveCountryHint)}` : ""}&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
        3200
      )
    ]);
    let oaResults = Array.isArray(oaData?.results) ? oaData.results : [];
    let rorItems = [];
    if (rorRes?.ok) {
      const rorData = await rorRes.json();
      rorItems = Array.isArray(rorData?.items) ? rorData.items : [];
    }
    if (effectiveCountryHint && oaResults.length === 0 && rorItems.length === 0) {
      const [globalRorRes, globalOaData] = await Promise.all([
        fetch(
          `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
            cleanName
          )}`,
          {
            headers: rorHeaders,
            signal: AbortSignal.timeout(3e3)
          }
        ).catch(() => null),
        fetchOpenAlexJson(
          `https://api.openalex.org/institutions?search=${encodeURIComponent(
            cleanName
          )}&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
          3e3
        )
      ]);
      oaResults = Array.isArray(globalOaData?.results) ? globalOaData.results : [];
      if (globalRorRes?.ok) {
        const gRor = await globalRorRes.json();
        rorItems = Array.isArray(gRor?.items) ? gRor.items : [];
      }
    }
    const parentOrgQuery = cleanName.replace(
      /\s+(?:cloud|ai|research|labs?|research\s+cent(?:er|re)|brain|health|deepmind)$/i,
      ""
    ).trim();
    if ((rorItems.length === 0 || oaResults.length === 0) && parentOrgQuery.length >= 3 && parentOrgQuery.toLowerCase() !== cleanName.toLowerCase()) {
      const [parentRorRes, parentOaData] = await Promise.all([
        rorItems.length === 0 ? fetch(
          `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
            parentOrgQuery
          )}${effectiveCountryHint ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
            effectiveCountryHint
          )}` : ""}`,
          {
            headers: rorHeaders,
            signal: AbortSignal.timeout(2600)
          }
        ).catch(() => null) : Promise.resolve(null),
        oaResults.length === 0 ? fetchOpenAlexJson(
          `https://api.openalex.org/institutions?search=${encodeURIComponent(
            parentOrgQuery
          )}${effectiveCountryHint ? `&filter=country_code:${encodeURIComponent(
            effectiveCountryHint
          )}` : ""}&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
          2600
        ) : Promise.resolve(null)
      ]);
      if (parentRorRes?.ok) {
        const pRor = await parentRorRes.json();
        const pItems = Array.isArray(pRor?.items) ? pRor.items : [];
        if (pItems.length > 0) {
          rorItems = pItems;
        }
      }
      if (Array.isArray(parentOaData?.results) && parentOaData.results.length > 0) {
        oaResults = parentOaData.results;
      }
    }
    const cleanNameLower = cleanName.toLowerCase();
    const scoredOa = oaResults.map((cand) => {
      const candName = String(cand?.display_name || "");
      const candCc = String(
        cand?.geo?.country_code || cand?.country_code || ""
      ).trim().toUpperCase();
      const scored = scoreInstitutionCandidate({
        queryName: cleanName,
        candidateName: candName,
        candidateCountryCode: candCc,
        countryHint: effectiveCountryHint
      });
      const branchParenMatch = !effectiveCountryHint && /\(([^)]+)\)\s*$/.exec(candName);
      const branchPenalty = branchParenMatch && !cleanNameLower.includes(branchParenMatch[1].toLowerCase()) ? 12 : 0;
      const worksTieBreak = Math.min(
        18,
        Math.log10(Math.max(0, Number(cand?.works_count || 0)) + 1) * 3.5
      );
      return { cand, candCc, ...scored, score: scored.score - branchPenalty + worksTieBreak };
    }).filter((x) => x.tokenHits > 0 || x.exactMatch).sort((a, b) => b.score - a.score);
    const scoredRor = rorItems.map((cand) => {
      const allNames = (cand?.names || []).map((n) => String(n?.value || "").trim()).filter(Boolean);
      const rorDisplay = cand?.names?.find(
        (n) => n.types?.includes("ror_display") && n.lang === "en"
      )?.value || cand?.names?.find((n) => n.types?.includes("ror_display"))?.value || allNames[0] || "";
      const cc = String(
        cand?.locations?.[0]?.geonames_details?.country_code || ""
      ).trim().toUpperCase();
      const scored = scoreInstitutionCandidate({
        queryName: cleanName,
        candidateName: rorDisplay,
        candidateAliases: allNames,
        candidateCountryCode: cc,
        countryHint: effectiveCountryHint
      });
      const branchParenMatch = !effectiveCountryHint && /\(([^)]+)\)\s*$/.exec(rorDisplay);
      const branchPenalty = branchParenMatch && !cleanNameLower.includes(branchParenMatch[1].toLowerCase()) ? 12 : 0;
      return { cand, rorDisplay, cc, ...scored, score: scored.score - branchPenalty };
    }).filter((x) => x.tokenHits > 0 || x.exactMatch).sort((a, b) => b.score - a.score);
    const bestOa = scoredOa[0];
    const bestRor = scoredRor[0];
    const preferRor = bestRor && (!bestOa || bestRor.score >= bestOa.score || bestRor.countryMatches && !bestOa.countryMatches);
    if (preferRor && bestRor) {
      const item = bestRor.cand;
      const loc = item?.locations?.[0]?.geonames_details;
      if (loc && (!effectiveCountryHint || bestRor.countryMatches || bestRor.extraDistTokens === 0)) {
        const cc = String(
          loc.country_code || effectiveCountryHint || "UN"
        ).toUpperCase();
        const countryInfo = getCountryGeoInfo(cc, loc.country_name);
        const rorDisplay = bestRor.rorDisplay || cleanName;
        let lat = typeof loc.lat === "number" ? loc.lat : countryInfo.lat;
        let lng = typeof loc.lng === "number" ? loc.lng : countryInfo.lng;
        if (typeof loc.lat !== "number" || typeof loc.lng !== "number") {
          const wdCoords = await queryWikidataInstitutionCoords(
            rorDisplay,
            item.id
          );
          if (wdCoords) {
            lat = wdCoords.lat;
            lng = wdCoords.lng;
          }
        }
        const resolved = {
          universityId: slugifyInstitution(rorDisplay),
          universityName: normalizeUniversityDisplayName(rorDisplay),
          city: loc.name || loc.country_name || countryInfo.country,
          country: loc.country_name || countryInfo.country,
          countryCode: cc,
          continent: countryInfo.continent,
          lat,
          lng
        };
        officialInstitutionGeoCache.set(cacheKey, resolved);
        return resolved;
      }
    }
    if (bestOa?.cand && (!effectiveCountryHint || bestOa.countryMatches || bestOa.extraDistTokens === 0)) {
      const topInst = bestOa.cand;
      const cc = String(
        topInst.geo?.country_code || topInst.country_code || effectiveCountryHint || "UN"
      ).toUpperCase();
      const countryInfo = getCountryGeoInfo(cc, topInst.geo?.country);
      let lat = typeof topInst.geo?.latitude === "number" ? topInst.geo.latitude : countryInfo.lat;
      let lng = typeof topInst.geo?.longitude === "number" ? topInst.geo.longitude : countryInfo.lng;
      if (typeof topInst.geo?.latitude !== "number" || typeof topInst.geo?.longitude !== "number") {
        const wdCoords = await queryWikidataInstitutionCoords(
          topInst.display_name || cleanName,
          topInst.ror
        );
        if (wdCoords) {
          lat = wdCoords.lat;
          lng = wdCoords.lng;
        }
      }
      const resolved = {
        universityId: slugifyInstitution(topInst.display_name || cleanName),
        universityName: normalizeUniversityDisplayName(
          topInst.display_name || cleanName
        ),
        city: topInst.geo?.city || topInst.geo?.country || countryInfo.country,
        country: topInst.geo?.country || countryInfo.country,
        countryCode: cc,
        continent: countryInfo.continent,
        lat,
        lng
      };
      officialInstitutionGeoCache.set(cacheKey, resolved);
      return resolved;
    }
  } catch {
  }
  const wdFallback = await queryWikidataInstitutionCoords(cleanName);
  let resolvedCC = (effectiveCountryHint || "").toUpperCase();
  if (!resolvedCC) {
    resolvedCC = inferCountryCodeFromAffiliationString(cleanName) || "";
  }
  if (!resolvedCC) {
    const cLower = cleanName.toLowerCase();
    if (cLower.includes("girona") || cLower.includes("catalonia") || cLower.includes("barcelona") || cLower.includes("madrid")) resolvedCC = "ES";
    else if (cLower.includes("bergen") || cLower.includes("oslo") || cLower.includes("trondheim")) resolvedCC = "NO";
    else if (cLower.includes("paris") || cLower.includes("cnrs") || cLower.includes("inria") || cLower.includes("grenoble") || cLower.includes("sorbonne")) resolvedCC = "FR";
    else if (cLower.includes("berlin") || cLower.includes("munich") || cLower.includes("m\xFCnchen") || cLower.includes("kiel") || cLower.includes("max planck") || cLower.includes("fraunhofer")) resolvedCC = "DE";
    else if (cLower.includes("toronto") || cLower.includes("mcgill") || cLower.includes("montreal") || cLower.includes("waterloo") || cLower.includes("ubc") || cLower.includes("calgary")) resolvedCC = "CA";
    else if (cLower.includes("dhaka") || cLower.includes("chittagong") || cLower.includes("rajshahi")) resolvedCC = "BD";
    else if (cLower.includes("london") || cLower.includes("oxford") || cLower.includes("cambridge") || cLower.includes("edinburgh") || cLower.includes("manchester")) resolvedCC = "GB";
    else if (cLower.includes("tokyo") || cLower.includes("kyoto") || cLower.includes("osaka") || cLower.includes("tohoku") || cLower.includes("riken")) resolvedCC = "JP";
    else if (cLower.includes("beijing") || cLower.includes("shanghai") || cLower.includes("tsinghua") || cLower.includes("peking") || cLower.includes("zhejiang") || cLower.includes("fudan")) resolvedCC = "CN";
    else if (cLower.includes("seoul") || cLower.includes("kaist") || cLower.includes("yonsei") || cLower.includes("postech")) resolvedCC = "KR";
    else if (cLower.includes("zurich") || cLower.includes("z\xFCrich") || cLower.includes("lausanne") || cLower.includes("eth ") || cLower.includes("epfl")) resolvedCC = "CH";
    else if (cLower.includes("melbourne") || cLower.includes("sydney") || cLower.includes("queensland") || cLower.includes("csiro") || cLower.includes("monash")) resolvedCC = "AU";
    else if (cLower.includes("delhi") || cLower.includes("bombay") || cLower.includes("madras") || cLower.includes("bangalore") || cLower.includes("bengaluru") || cLower.includes("kharagpur") || cLower.includes("kanpur")) resolvedCC = "IN";
    else resolvedCC = "UN";
  }
  const base = getCountryGeoInfo(resolvedCC);
  const fallbackResolved = {
    universityId: slugifyInstitution(cleanName),
    universityName: cleanName,
    city: base.country,
    country: base.country,
    countryCode: resolvedCC,
    continent: base.continent,
    lat: wdFallback?.lat ?? base.lat,
    lng: wdFallback?.lng ?? base.lng
  };
  officialInstitutionGeoCache.set(cacheKey, fallbackResolved);
  return fallbackResolved;
}
async function resolveInstitutionByVerifiedDomain(rawDomain) {
  if (!rawDomain) return null;
  const clean = rawDomain.toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (!clean || clean === "scholar.google.com" || clean.endsWith("gmail.com") || clean.endsWith("yahoo.com") || clean.endsWith("outlook.com") || clean.endsWith("hotmail.com") || clean.endsWith("icloud.com") || clean.endsWith("ieee.org") || clean.endsWith("acm.org")) {
    return null;
  }
  const cacheKey = `domain:${clean}`;
  const cached = officialInstitutionGeoCache.get(cacheKey);
  if (cached) return cached;
  const parts = clean.split(".");
  let rootDomain = clean;
  if (parts.length >= 3) {
    const lastTwo = parts.slice(-2).join(".");
    if (/^(edu|ac|org|gov|res)\.[a-z]{2}$/.test(lastTwo)) {
      rootDomain = parts.slice(-3).join(".");
    } else {
      rootDomain = lastTwo;
    }
  }
  const altRootDomain = rootDomain.includes(".ac.") ? rootDomain.replace(".ac.", ".edu.") : rootDomain.includes(".edu.") ? rootDomain.replace(".edu.", ".ac.") : rootDomain;
  const slug = rootDomain.split(".")[0];
  if (!slug || slug.length < 2) return null;
  const domainCountryHint = inferCountryCodeFromEmailDomain(clean);
  const rorUrls = [
    `https://api.ror.org/v2/organizations?query.advanced=${encodeURIComponent(
      `domains:${rootDomain}`
    )}`,
    ...altRootDomain !== rootDomain ? [
      `https://api.ror.org/v2/organizations?query.advanced=${encodeURIComponent(
        `domains:${altRootDomain}`
      )}`
    ] : [],
    `https://api.ror.org/v2/organizations?query=${encodeURIComponent(slug)}${domainCountryHint ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
      domainCountryHint
    )}` : ""}`,
    `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
      rootDomain
    )}`
  ];
  for (const rorUrl of rorUrls) {
    try {
      const rorResp = await fetch(rorUrl, {
        headers: {
          Accept: "application/json",
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(3500)
      });
      if (!rorResp.ok) continue;
      const rorData = await rorResp.json();
      const items = Array.isArray(rorData?.items) ? rorData.items : [];
      const matched = items.find((it) => {
        const doms = (it.domains || []).map(
          (d) => String(d).toLowerCase()
        );
        if (doms.some(
          (d) => d === rootDomain || d === altRootDomain || d === clean || clean.endsWith(`.${d}`) || rootDomain.endsWith(`.${d}`)
        )) {
          return true;
        }
        const links = (it.links || []).map(
          (l) => String(l.value || "").toLowerCase()
        );
        return links.some((u) => {
          try {
            const h = new URL(u).hostname.replace(/^www\./, "");
            return h === rootDomain || h === altRootDomain || h === clean || clean.endsWith(`.${h}`) || h.endsWith(`.${rootDomain}`) || h.endsWith(`.${altRootDomain}`);
          } catch {
            return false;
          }
        });
      });
      if (matched) {
        let targetRor = matched;
        const rawMatchedName = String(
          matched?.names?.find((n) => n.types?.includes("ror_display"))?.value || matched?.names?.[0]?.value || ""
        ).trim();
        if (!domainCountryHint && /\([^)]+\)\s*$/.test(rawMatchedName)) {
          const parentRel = (matched.relationships || []).find(
            (rel) => String(rel?.type || "").toLowerCase() === "parent" && rel?.id
          );
          if (parentRel?.id) {
            try {
              const parentResp = await fetch(String(parentRel.id).replace("https://ror.org/", "https://api.ror.org/v2/organizations/"), {
                headers: {
                  Accept: "application/json",
                  "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
                },
                signal: AbortSignal.timeout(2500)
              });
              if (parentResp.ok) {
                const parentJson = await parentResp.json();
                if (parentJson?.id) targetRor = parentJson;
              }
            } catch {
            }
          }
        }
        const names = Array.isArray(targetRor.names) ? targetRor.names : [];
        const dispObj = names.find(
          (n) => (n.types || []).includes("ror_display") && n.lang === "en"
        ) || names.find((n) => (n.types || []).includes("ror_display")) || names.find((n) => (n.types || []).includes("label") && n.lang === "en") || names[0];
        const rorName = String(dispObj?.value || "").trim();
        const loc = targetRor.locations?.[0]?.geonames_details;
        const rorCC = String(
          loc?.country_code || loc?.country_subdivision_code || domainCountryHint || "UN"
        ).toUpperCase();
        const base = getCountryGeoInfo(rorCC, loc?.country_name);
        const rorLat = Number(loc?.lat);
        const rorLng = Number(loc?.lng);
        if (rorName) {
          const resolved = {
            universityId: slugifyInstitution(rorName),
            universityName: rorName,
            city: String(loc?.name || base.country),
            country: String(loc?.country_name || base.country),
            countryCode: rorCC,
            continent: base.continent,
            lat: Number.isFinite(rorLat) ? rorLat : base.lat,
            lng: Number.isFinite(rorLng) ? rorLng : base.lng
          };
          officialInstitutionGeoCache.set(cacheKey, resolved);
          return resolved;
        }
      }
    } catch {
    }
  }
  return null;
}
function decodeHtmlEntities(str) {
  return str.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code))).trim();
}
var scholarCookieJar = "";
var adaptiveRateStateStore = new AdaptiveRateStateStore();
var persistedAdaptiveRateState = process.env.NODE_ENV === "test" ? {} : adaptiveRateStateStore.load();
var persistAdaptiveRateState = () => {
};
var scholarDirectController = new AdaptiveRateController({
  profile: DEFAULT_SCHOLAR_DIRECT_PROFILE,
  onStateChange: () => persistAdaptiveRateState()
});
var scholarRelayController = new AdaptiveRateController({
  profile: DEFAULT_SCHOLAR_RELAY_PROFILE,
  onStateChange: () => persistAdaptiveRateState()
});
persistAdaptiveRateState = () => {
  if (process.env.NODE_ENV === "test") return;
  adaptiveRateStateStore.save({
    scholarDirect: scholarDirectController.getSnapshot(),
    scholarRelay: scholarRelayController.getSnapshot()
  });
};
if (process.env.NODE_ENV !== "test") {
  scholarDirectController.hydrate(persistedAdaptiveRateState.scholarDirect);
  scholarRelayController.hydrate(persistedAdaptiveRateState.scholarRelay);
}
function recordScholarRateLimit(retryAfterSeconds) {
  scholarCookieJar = "";
  scholarDirectController.recordRateLimit(retryAfterSeconds);
}
function isScholarChallengeHtml(html) {
  if (!html) return false;
  return html.includes("gs_captcha_f") || html.includes("/sorry/index") || /unusual traffic from your computer/i.test(html) || /automated queries/i.test(html);
}
function updateScholarCookies(resp) {
  try {
    const rawCookies = typeof resp.headers.getSetCookie === "function" ? resp.headers.getSetCookie() : resp.headers.get("set-cookie") ? [String(resp.headers.get("set-cookie"))] : [];
    if (rawCookies.length === 0) return;
    const cookiePairs = rawCookies.map((c) => c.split(";")[0]?.trim()).filter(Boolean);
    if (cookiePairs.length > 0) {
      scholarCookieJar = cookiePairs.join("; ");
    }
  } catch {
  }
}
async function fetchScholarPageResult(url, allowRelayFallback = true) {
  let sawRateLimit = false;
  const htmlProxyConfigured = hasAnyHtmlProxyProvider();
  if (process.env.VERCEL && htmlProxyConfigured) {
    const proxyRes = await fetchScholarHtmlViaProviders(url, { timeoutMs: 12e3 });
    if (proxyRes.status === "ok" && proxyRes.html) {
      return { html: proxyRes.html, status: "ok" };
    }
    if (proxyRes.status === "not_found") {
      return { html: null, status: "not_found" };
    }
    if (proxyRes.status === "rate_limited") {
      sawRateLimit = true;
    }
  }
  const directSlot = await scholarDirectController.tryAcquireSlot();
  if (directSlot.allowed) {
    let settled = false;
    const reqStart = Date.now();
    try {
      const headers = scholarDirectController.getBrowserHeaders();
      if (scholarCookieJar) {
        headers.Cookie = scholarCookieJar;
      }
      const resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(allowRelayFallback ? 6e3 : 5200)
      });
      if (resp.status === 404) {
        settled = true;
        scholarDirectController.recordSuccess(Date.now() - reqStart);
        return { html: null, status: "not_found" };
      }
      if (resp.status === 429 || resp.status === 503) {
        const retryAfter = Number(resp.headers.get("retry-after") || "");
        settled = true;
        sawRateLimit = true;
        recordScholarRateLimit(Number.isFinite(retryAfter) ? retryAfter : void 0);
      } else if (resp.ok) {
        updateScholarCookies(resp);
        const html = await resp.text();
        if (isScholarChallengeHtml(html)) {
          settled = true;
          sawRateLimit = true;
          recordScholarRateLimit();
        } else if (isValidScholarHtmlDocument(html)) {
          settled = true;
          scholarDirectController.recordSuccess(Date.now() - reqStart);
          return { html, status: "ok" };
        }
      }
    } catch {
      settled = true;
      scholarDirectController.recordTransientError();
    } finally {
      if (!settled && directSlot.isCanary) {
        scholarDirectController.releaseCanary();
      }
    }
  } else if (scholarDirectController.isBlocked()) {
    sawRateLimit = true;
  }
  if (!process.env.VERCEL && htmlProxyConfigured) {
    const proxyRes = await fetchScholarHtmlViaProviders(url, { timeoutMs: 12e3 });
    if (proxyRes.status === "ok" && proxyRes.html) {
      return { html: proxyRes.html, status: "ok" };
    }
    if (proxyRes.status === "not_found") {
      return { html: null, status: "not_found" };
    }
    if (proxyRes.status === "rate_limited") {
      sawRateLimit = true;
    }
    return {
      html: null,
      status: sawRateLimit ? "rate_limited" : "error",
      retryAfterSeconds: proxyRes.retryAfterSeconds
    };
  }
  if (!allowRelayFallback || htmlProxyConfigured) {
    return {
      html: null,
      status: sawRateLimit ? "rate_limited" : "error"
    };
  }
  const relaySlot = await scholarRelayController.tryAcquireSlot();
  if (!relaySlot.allowed) {
    const blockedUntil2 = scholarDirectController.getBlockedUntil();
    const retryAfterSeconds2 = blockedUntil2 > Date.now() ? Math.max(10, Math.ceil((blockedUntil2 - Date.now()) / 1e3)) : 30;
    return {
      html: null,
      status: sawRateLimit || scholarRelayController.isBlocked() ? "rate_limited" : "error",
      retryAfterSeconds: retryAfterSeconds2
    };
  }
  const fallbackEndpoints = [
    {
      type: "json",
      url: `https://allorigins.hexlet.app/get?disableCache=true&url=${encodeURIComponent(
        url
      )}`
    },
    {
      type: "raw",
      url: `https://allorigins.hexlet.app/raw?disableCache=true&url=${encodeURIComponent(
        url
      )}`
    }
  ];
  const isScholarHtmlValid = (pHtml) => isValidScholarHtmlDocument(pHtml);
  const relayHeadersFull = scholarRelayController.getBrowserHeaders();
  const relayHeaders = {
    "User-Agent": relayHeadersFull["User-Agent"],
    "Accept-Language": relayHeadersFull["Accept-Language"]
  };
  let relaySettled = false;
  const relayStart = Date.now();
  try {
    const relayHtml = await Promise.any(
      fallbackEndpoints.map(async (endpoint) => {
        const pResp = await fetch(endpoint.url, {
          headers: relayHeaders,
          signal: AbortSignal.timeout(3400)
        });
        if (!pResp.ok) throw new Error("relay status");
        const pHtml = endpoint.type === "json" ? String((await pResp.json())?.contents || "") : await pResp.text();
        if (!isScholarHtmlValid(pHtml)) throw new Error("relay challenge shell");
        return pHtml;
      })
    );
    if (relayHtml) {
      relaySettled = true;
      scholarRelayController.recordSuccess(Date.now() - relayStart);
      return { html: relayHtml, status: "ok" };
    }
  } catch {
    relaySettled = true;
    scholarRelayController.recordRateLimit();
  } finally {
    if (!relaySettled && relaySlot.isCanary) {
      scholarRelayController.releaseCanary();
    }
  }
  const blockedUntil = scholarDirectController.getBlockedUntil();
  const retryAfterSeconds = blockedUntil > Date.now() ? Math.max(10, Math.ceil((blockedUntil - Date.now()) / 1e3)) : 30;
  return {
    html: null,
    status: sawRateLimit ? "rate_limited" : "error",
    retryAfterSeconds
  };
}
var scholarExtractedPhotoUrlsCache = /* @__PURE__ */ new Map();
function isDefaultScholarPlaceholderUrl(url) {
  return /avatar_scholar|cleardot\.gif|\/images\/branding/i.test(url);
}
function normalizeScholarImageUrl(rawUrl) {
  const decoded = decodeHtmlEntities(rawUrl || "").trim();
  if (!decoded || decoded.startsWith("data:")) return "";
  if (decoded.startsWith("//")) return `https:${decoded}`;
  if (decoded.startsWith("/")) return `https://scholar.google.com${decoded}`;
  if (/^https?:\/\//i.test(decoded)) return decoded;
  return "";
}
function extractScholarPhotoUrlsFromHtml(html, userId) {
  const rawCandidates = [];
  let sawPlaceholderInProfileImg = false;
  const pushRaw = (raw) => {
    if (!raw) return;
    const norm = normalizeScholarImageUrl(raw);
    if (!norm) return;
    if (isDefaultScholarPlaceholderUrl(norm)) {
      sawPlaceholderInProfileImg = true;
      return;
    }
    rawCandidates.push(norm);
  };
  const imgTagMatch = html.match(/<img[^>]*id=["']gsc_prf_pup-img["'][^>]*>/i) || html.match(/<img[^>]*id=["']gsc_prf_pup["'][^>]*>/i) || html.match(/<div[^>]*id=["']gsc_prf_pua["'][^>]*>[\s\S]{0,600}?(<img[^>]*>)/i);
  const imgTag = imgTagMatch?.[1] || imgTagMatch?.[0] || "";
  if (imgTag) {
    const srcsetMatch = imgTag.match(/\bsrcset=["']([^"']+)["']/i);
    if (srcsetMatch?.[1]) {
      const entries = srcsetMatch[1].split(",").map((part) => {
        const tokens = part.trim().split(/\s+/);
        const url = tokens[0] || "";
        const descriptor = tokens[1] || "";
        const weight = parseFloat(descriptor) || 0;
        return { url, weight };
      }).filter((e) => Boolean(e.url)).sort((a, b) => b.weight - a.weight);
      for (const e of entries) {
        pushRaw(e.url);
      }
    }
    const srcMatch = imgTag.match(/\bsrc=["']([^"']+)["']/i);
    pushRaw(srcMatch?.[1]);
    const dataSrcMatch = imgTag.match(/\bdata-src=["']([^"']+)["']/i);
    pushRaw(dataSrcMatch?.[1]);
  }
  const ogMatch = html.match(
    /<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["'][^>]*>/i
  ) || html.match(
    /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["'][^>]*>/i
  );
  pushRaw(ogMatch?.[1]);
  const ordered = [];
  const seen = /* @__PURE__ */ new Set();
  const addUnique = (u) => {
    if (!u || seen.has(u) || isDefaultScholarPlaceholderUrl(u)) return;
    seen.add(u);
    ordered.push(u);
  };
  for (const url of rawCandidates) {
    if (url.includes("view_op=view_photo") || url.includes("view_op=small_photo")) {
      const med = url.replace(/view_op=(view_photo|small_photo)/i, "view_op=medium_photo");
      if (med.startsWith("https://scholar.google.com/citations?")) {
        addUnique(
          med.replace(
            "https://scholar.google.com/citations?",
            "https://scholar.googleusercontent.com/citations?"
          )
        );
      }
      addUnique(med);
    }
    if (url.startsWith("https://scholar.google.com/citations?")) {
      addUnique(
        url.replace(
          "https://scholar.google.com/citations?",
          "https://scholar.googleusercontent.com/citations?"
        )
      );
    }
    addUnique(url);
  }
  const isExplicitDefault = sawPlaceholderInProfileImg && ordered.length === 0;
  if (userId) {
    scholarExtractedPhotoUrlsCache.set(userId.trim(), {
      urls: ordered,
      isExplicitDefault,
      timestamp: Date.now()
    });
  }
  return { urls: ordered, isExplicitDefault };
}
async function fetchScholarPhotoBuffer(initialUrl, timeoutMs = 4200, allowRelayFallback = false) {
  let currentUrl = initialUrl;
  const maxRedirects = 4;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    try {
      const resp = await fetch(currentUrl, {
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9"
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const status = resp.status;
      const loc = String(resp.headers.get("location") || "").trim();
      if (status >= 300 && status < 400 && loc) {
        if (isDefaultScholarPlaceholderUrl(loc)) {
          return {
            contentType: "",
            buffer: Buffer.alloc(0),
            status,
            isDefaultAvatar: true
          };
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      const ct = String(resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (status === 200 && ct.startsWith("image/") && !ct.includes("svg")) {
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > 250) {
          return { contentType: ct, buffer: buf, status: 200 };
        }
      }
      break;
    } catch {
      break;
    }
  }
  if (allowRelayFallback && initialUrl.startsWith("https://")) {
    try {
      const relayResp = await fetch(
        `https://allorigins.hexlet.app/raw?url=${encodeURIComponent(initialUrl)}`,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
          },
          signal: AbortSignal.timeout(Math.max(timeoutMs, 3800))
        }
      );
      const rct = String(relayResp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (relayResp.status === 200 && rct.startsWith("image/") && !rct.includes("svg")) {
        const buf = Buffer.from(await relayResp.arrayBuffer());
        if (buf.length > 250) {
          return { contentType: rct, buffer: buf, status: 200 };
        }
      }
    } catch {
    }
  }
  return null;
}
async function scrapeGoogleScholarViaSerpApi(userId, onPartialProfile) {
  const apiKey = String(process.env.SERPAPI_API_KEY || "").trim();
  if (!apiKey) return null;
  const stripBidi = (s) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  try {
    const firstUrl = `https://serpapi.com/search.json?engine=google_scholar_author&author_id=${encodeURIComponent(
      userId
    )}&hl=en&num=100&start=0&api_key=${encodeURIComponent(apiKey)}`;
    const firstResp = await fetch(firstUrl, { signal: AbortSignal.timeout(1e4) });
    if (!firstResp.ok) return null;
    const firstJson = await firstResp.json();
    const author = firstJson?.author;
    if (!author?.name) return null;
    const name = stripBidi(String(author.name));
    const affiliation = stripBidi(String(author.affiliations || "Academic Researcher"));
    const emailText = String(author.email || "");
    const domainMatch = emailText.match(/Verified email at\s+([a-zA-Z0-9.-]+)/i);
    const verifiedDomain = domainMatch?.[1]?.replace(/\.$/, "") || "";
    const fields = Array.isArray(author.interests) ? author.interests.map((item) => stripBidi(String(item?.title || ""))).filter(Boolean) : [];
    let totalCitations = 0;
    let hIndex = 0;
    let i10Index = 0;
    const table = Array.isArray(firstJson?.cited_by?.table) ? firstJson.cited_by.table : [];
    for (const row of table) {
      if (row?.citations?.all !== void 0) {
        totalCitations = Number(row.citations.all) || 0;
      } else if (row?.h_index?.all !== void 0) {
        hIndex = Number(row.h_index.all) || 0;
      } else if (row?.i10_index?.all !== void 0) {
        i10Index = Number(row.i10_index.all) || 0;
      }
    }
    const citationsByYear = {};
    const graph = Array.isArray(firstJson?.cited_by?.graph) ? firstJson.cited_by.graph : [];
    for (const point of graph) {
      const yr = Number(point?.year);
      if (Number.isFinite(yr) && yr >= 1950) {
        citationsByYear[yr] = Number(point?.citations) || 0;
      }
    }
    const sidebarCoAuthors = [];
    const coAuthorsRaw = Array.isArray(firstJson?.co_authors) ? firstJson.co_authors : [];
    for (const co of coAuthorsRaw) {
      const coName = stripBidi(String(co?.name || ""));
      if (!coName) continue;
      const coUserId = co?.author_id ? String(co.author_id).trim() : void 0;
      const coEmail = String(co?.email || "");
      const coDomMatch = coEmail.match(/Verified email at\s+([a-zA-Z0-9.-]+)/i);
      const coDom = coDomMatch?.[1]?.replace(/\.$/, "") || void 0;
      if (coUserId) {
        registerScholarColleague(coName, coUserId, true);
      }
      sidebarCoAuthors.push({
        name: coName,
        affiliation: stripBidi(String(co?.affiliations || "")),
        ...coDom ? { verifiedDomain: coDom } : {},
        ...coUserId ? { scholarUserId: coUserId } : {}
      });
    }
    let avatarDataUrl;
    const thumbUrl = String(author.thumbnail || "").trim();
    if (thumbUrl.startsWith("https://")) {
      const fetchedAvatar = await fetchScholarPhotoBuffer(thumbUrl, 3e3, false);
      if (fetchedAvatar && fetchedAvatar.status === 200 && fetchedAvatar.buffer.length > 250) {
        avatarDataUrl = `data:${fetchedAvatar.contentType};base64,${fetchedAvatar.buffer.toString(
          "base64"
        )}`;
        avatarBufferCache.set(userId.trim(), {
          contentType: fetchedAvatar.contentType,
          buffer: fetchedAvatar.buffer,
          timestamp: Date.now()
        });
      }
    }
    const publications = [];
    const seenNormTitles = /* @__PURE__ */ new Set();
    const appendArticles = (articles) => {
      for (const art of articles) {
        const rawTitle = stripBidi(String(art?.title || ""));
        if (!rawTitle || rawTitle.length < 4) continue;
        const year = Number(art?.year) || 0;
        const citations = Number(art?.cited_by?.value) || 0;
        const venueText = cleanVenueName(
          stripBidi(String(art?.publication || "")).replace(/,\s*\d{4}\s*$/, "")
        );
        if (shouldExcludeNonPaperRecord({
          title: rawTitle,
          venue: venueText,
          citations,
          year,
          fromGoogleScholar: true
        })) {
          continue;
        }
        const normKey = `${normalizeUnicodeTitleKey(rawTitle)}::${year}`;
        if (seenNormTitles.has(normKey)) continue;
        seenNormTitles.add(normKey);
        publications.push({
          title: rawTitle,
          authorsText: stripBidi(String(art?.authors || "")),
          venueText,
          year,
          citations,
          scholarUrl: art?.link ? String(art.link) : void 0
        });
      }
    };
    const firstArticles = Array.isArray(firstJson?.articles) ? firstJson.articles : [];
    appendArticles(firstArticles);
    const buildSerpSnapshot = () => ({
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics: {
        totalCitations,
        hIndex,
        i10Index,
        ...Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}
      },
      sidebarCoAuthors,
      publications: [...publications]
    });
    onPartialProfile?.(buildSerpSnapshot());
    let hasNext = Boolean(firstJson?.serpapi_pagination?.next) && firstArticles.length >= 100;
    for (let page = 1; page < 15 && hasNext; page++) {
      const pageUrl = `https://serpapi.com/search.json?engine=google_scholar_author&author_id=${encodeURIComponent(
        userId
      )}&hl=en&num=100&start=${page * 100}&api_key=${encodeURIComponent(apiKey)}`;
      const pageResp = await fetch(pageUrl, { signal: AbortSignal.timeout(9e3) }).catch(
        () => null
      );
      if (!pageResp?.ok) break;
      const pageJson = await pageResp.json();
      const articles = Array.isArray(pageJson?.articles) ? pageJson.articles : [];
      if (articles.length === 0) break;
      appendArticles(articles);
      onPartialProfile?.(buildSerpSnapshot());
      hasNext = Boolean(pageJson?.serpapi_pagination?.next) && articles.length >= 100;
    }
    return {
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics: {
        totalCitations,
        hIndex,
        i10Index,
        ...Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}
      },
      sidebarCoAuthors,
      publications
    };
  } catch {
    return null;
  }
}
async function scrapeGoogleScholarFullProfile(userId, onStatus, onPartialProfile, options) {
  if (process.env.SERPAPI_API_KEY) {
    const serpResult = await scrapeGoogleScholarViaSerpApi(userId, onPartialProfile);
    if (serpResult) {
      onStatus?.("ok");
      return serpResult;
    }
  }
  try {
    const stripBidi = (s) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
    const makePageUrl = (cstart) => `https://scholar.google.com/citations?user=${encodeURIComponent(
      userId
    )}&hl=en&cstart=${cstart}&pagesize=100`;
    const firstRes = await fetchScholarPageResult(makePageUrl(0), true);
    onStatus?.(firstRes.status, firstRes.retryAfterSeconds);
    const firstPageHtml = firstRes.html;
    if (!firstPageHtml) return null;
    const pagesHtml = [firstPageHtml];
    const firstRows = [...firstPageHtml.matchAll(/<tr class="gsc_a_tr">/g)];
    const firstPage = pagesHtml[0];
    const nameMatch = firstPage.match(/id="gsc_prf_in"[^>]*>([^<]+)</i);
    const titleMatch = firstPage.match(
      /<title>([^<-]+)\s*[-–]\s*Google Scholar/i
    );
    const name = stripBidi(decodeHtmlEntities(nameMatch?.[1] || titleMatch?.[1] || ""));
    if (!name) return null;
    const affilMatch = firstPage.match(
      /class="gsc_prf_il"[^>]*>([\s\S]*?)<\/div>/i
    );
    const affiliation = stripBidi(
      decodeHtmlEntities(
        (affilMatch?.[1] || "Academic Researcher").replace(/<[^>]+>/g, "")
      )
    );
    const ivhBlock = firstPage.match(/id="gsc_prf_ivh"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    const domainMatch = ivhBlock.match(
      /Verified email at\s+([a-zA-Z0-9.-]+)/i
    );
    const verifiedDomain = domainMatch?.[1]?.replace(/\.$/, "") || "";
    const fieldMatches = [
      ...firstPage.matchAll(
        /<a[^>]*class=["'][^"']*gsc_prf_inta[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi
      )
    ];
    const fields = fieldMatches.map((m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, "")).trim()).filter(Boolean);
    const stdCells = [
      ...firstPage.matchAll(/class="gsc_rsb_std"[^>]*>([\d,.\s\u00A0\u202F]+)<\/td>/gi)
    ].map((m) => parseScholarCitationCount(m[1]));
    const citationsByYear = {};
    const histBlockMatch = firstPage.match(
      /class="gsc_md_hist_b"[^>]*>([\s\S]*?)<\/div>/i
    );
    if (histBlockMatch?.[1]) {
      const histHtml = histBlockMatch[1];
      const histYears = [
        ...histHtml.matchAll(/class="gsc_g_t"[^>]*>(\d{4})<\/span>/gi)
      ].map((m) => Number(m[1]));
      for (const y of histYears) {
        if (y >= 1950) citationsByYear[y] = 0;
      }
      const barAnchors = [
        ...histHtml.matchAll(
          /<a[^>]*class="gsc_g_a"[^>]*style="[^"]*z-index:\s*(\d+)[^"]*"[^>]*>\s*<span[^>]*class="gsc_g_al"[^>]*>([\d,.\s\u00A0\u202F]+)<\/span>\s*<\/a>/gi
        )
      ];
      if (barAnchors.length > 0 && histYears.length > 0) {
        for (const aMatch of barAnchors) {
          const zIdx = Number(aMatch[1]);
          const citVal = parseScholarCitationCount(aMatch[2]);
          const yrIdx = histYears.length - zIdx;
          if (yrIdx >= 0 && yrIdx < histYears.length) {
            citationsByYear[histYears[yrIdx]] = citVal;
          }
        }
      } else {
        const rawCits = [
          ...histHtml.matchAll(/class="gsc_g_al"[^>]*>([\d,.\s\u00A0\u202F]+)<\/span>/gi)
        ].map((m) => parseScholarCitationCount(m[1]));
        if (rawCits.length === histYears.length) {
          for (let i = 0; i < histYears.length; i++) {
            citationsByYear[histYears[i]] = rawCits[i];
          }
        }
      }
    }
    const officialMetrics = {
      totalCitations: stdCells[0] || 0,
      hIndex: stdCells[2] || 0,
      i10Index: stdCells[4] || 0,
      ...Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}
    };
    const sidebarCoAuthors = [];
    const seenSidebarNames = /* @__PURE__ */ new Set();
    const coDescBlocks = [
      ...firstPage.matchAll(
        /class="gsc_rsb_a_desc"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/gi
      )
    ];
    for (const block of coDescBlocks) {
      const inner = block[1];
      const coHrefMatch = inner.match(/<a[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/i);
      const coNameRaw = coHrefMatch?.[2] || inner.match(/<a[^>]*>([^<]+)<\/a>/i)?.[1];
      const coUserIdMatch = (coHrefMatch?.[1] || "").match(/[?&]user=([a-zA-Z0-9_-]+)/i);
      const coUserId = coUserIdMatch?.[1] || void 0;
      const extMatches = [
        ...inner.matchAll(/class="gsc_rsb_a_ext"[^>]*>([^<]+)<\/span>/gi)
      ].map((m) => decodeHtmlEntities(m[1]));
      if (coNameRaw) {
        const cleanCoName = decodeHtmlEntities(coNameRaw).replace(/,\s*(PhD|SMIEEE|MIEEE|FIEEE|Dr\.|Prof\.)/gi, "").trim();
        const coAff = extMatches[0] || "";
        const coDomainMatch = inner.match(
          /Verified email at\s+([a-zA-Z0-9.-]+)/i
        );
        const coDomain = coDomainMatch?.[1]?.replace(/\.$/, "") || void 0;
        if (coUserId) {
          registerScholarColleague(cleanCoName, coUserId, true);
        }
        seenSidebarNames.add(cleanCoName.toLowerCase());
        sidebarCoAuthors.push({
          name: cleanCoName,
          affiliation: coAff,
          ...coDomain ? { verifiedDomain: coDomain } : {},
          ...coUserId ? { scholarUserId: coUserId } : {}
        });
      }
    }
    const parsePublicationsFromPagesHtml = (targetPagesHtml) => {
      const parsed = [];
      const seenNormTitles = /* @__PURE__ */ new Set();
      for (const pageHtml of targetPagesHtml) {
        const rowMatches = [
          ...pageHtml.matchAll(/<tr class="gsc_a_tr">([\s\S]*?)<\/tr>/gi)
        ];
        for (const row of rowMatches) {
          const rowHtml = row[1];
          if (rowHtml.includes('class="gsc_a_e"')) continue;
          const hrefMatch = rowHtml.match(
            /<a[^>]*href="([^"]+)"[^>]*class="gsc_a_at"/i
          );
          const rawHref = hrefMatch?.[1] ? decodeHtmlEntities(hrefMatch[1]) : "";
          const scholarUrl = rawHref ? rawHref.startsWith("http") ? rawHref : `https://scholar.google.com${rawHref}` : void 0;
          const tMatch = rowHtml.match(/class="gsc_a_at"[^>]*>([\s\S]*?)<\/a>/i);
          const rawTitle = decodeHtmlEntities(
            (tMatch?.[1] || "").replace(/<[^>]+>/g, " ")
          ).replace(/\s+/g, " ");
          if (!rawTitle || rawTitle.length < 4) continue;
          const grays = [
            ...rowHtml.matchAll(/class="gs_gray"[^>]*>([\s\S]*?)<\/div>/gi)
          ].map(
            (m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ")
          );
          const authorsText = grays[0] || "";
          const rawVenueLine = grays[1] || "";
          const venueText = rawVenueLine.replace(/,\s*\d{4}\s*$/, "").trim();
          const citMatch = rowHtml.match(
            /class="gsc_a_ac[^"]*"[^>]*>([\d,\s\u00A0\u202F]+)<\/a>/i
          );
          const citations = parseScholarCitationCount(citMatch?.[1]);
          const yrMatch = rowHtml.match(
            /class="gsc_a_h gsc_a_hc[^"]*"[^>]*>(\d{4})<\/span>/i
          );
          let year = yrMatch?.[1] ? Number(yrMatch[1]) : 0;
          if (!year) {
            const fallbackYr = rawVenueLine.match(/\b(19[5-9]\d|20[0-3]\d)\b/) || rawTitle.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
            year = fallbackYr?.[1] ? Number(fallbackYr[1]) : 0;
          }
          if (shouldExcludeNonPaperRecord({
            title: rawTitle,
            venue: venueText,
            citations,
            year,
            fromGoogleScholar: true
          })) {
            continue;
          }
          const fullNormTitle = normalizeUnicodeTitleKey(rawTitle);
          const normTitleKey = `${fullNormTitle || rawTitle.trim().toLowerCase()}::${year || 0}`;
          if (seenNormTitles.has(normTitleKey)) {
            continue;
          }
          seenNormTitles.add(normTitleKey);
          parsed.push({
            title: rawTitle,
            authorsText,
            venueText: cleanVenueName(venueText),
            year,
            citations,
            scholarUrl
          });
        }
      }
      return parsed;
    };
    let avatarDataUrl;
    const emitPartial = () => {
      if (!onPartialProfile) return;
      onPartialProfile({
        userId,
        name,
        affiliation,
        verifiedDomain,
        fields,
        avatarDataUrl,
        officialMetrics,
        sidebarCoAuthors,
        publications: parsePublicationsFromPagesHtml(pagesHtml)
      });
    };
    emitPartial();
    const extractedPhotoMeta = extractScholarPhotoUrlsFromHtml(firstPage, userId);
    const extraPagesTask = (async () => {
      if (firstRows.length < 100) return;
      const MAX_PAGES = 25;
      const BATCH_SIZE = 2;
      const paginationDeadline = Date.now() + 24e3;
      let consecutiveFailures = 0;
      for (let startPage = 1; startPage < MAX_PAGES; startPage += BATCH_SIZE) {
        if (Date.now() > paginationDeadline || scholarDirectController.isBlocked() && scholarRelayController.isBlocked()) {
          break;
        }
        const batchIndices = [];
        for (let p = startPage; p < Math.min(MAX_PAGES, startPage + BATCH_SIZE); p++) {
          batchIndices.push(p);
        }
        const batchResults = await Promise.all(
          batchIndices.map(async (pageIdx) => {
            const url = makePageUrl(pageIdx * 100);
            let res = await fetchScholarPageResult(url, false);
            if (!res.html && res.status !== "rate_limited" && res.status !== "not_found") {
              await new Promise((r) => setTimeout(r, 250));
              res = await fetchScholarPageResult(url, true);
            }
            return { pageIdx, html: res.html, status: res.status };
          })
        );
        let reachedEnd = false;
        let addedAny = false;
        for (const item of batchResults) {
          if (item.status === "rate_limited" || item.status === "not_found") {
            reachedEnd = true;
            break;
          }
          if (!item.html) {
            consecutiveFailures++;
            if (consecutiveFailures >= 2) {
              reachedEnd = true;
              break;
            }
            continue;
          }
          consecutiveFailures = 0;
          const rowsInPage = [...item.html.matchAll(/<tr class="gsc_a_tr">/g)];
          const hasEmptyMarker = item.html.includes('class="gsc_a_e"');
          if (rowsInPage.length > 0 && !hasEmptyMarker) {
            pagesHtml.push(item.html);
            addedAny = true;
          }
          if (rowsInPage.length < 100 || hasEmptyMarker) {
            reachedEnd = true;
          }
        }
        if (addedAny) emitPartial();
        if (reachedEnd) break;
      }
    })();
    const avatarTask = options?.skipAvatarFetch ? Promise.resolve() : (async () => {
      if (extractedPhotoMeta.isExplicitDefault) return;
      const photoCandidateUrls = [];
      const seenCandidate = /* @__PURE__ */ new Set();
      const pushCand = (u) => {
        if (!u || seenCandidate.has(u)) return;
        if (/^https?:\/\/scholar\.google\.com\//i.test(u)) return;
        seenCandidate.add(u);
        photoCandidateUrls.push(u);
      };
      for (const u of extractedPhotoMeta.urls) {
        pushCand(u);
      }
      pushCand(
        `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(
          userId
        )}`
      );
      pushCand(
        `https://scholar.googleusercontent.com/citations?view_op=view_photo&user=${encodeURIComponent(
          userId
        )}`
      );
      pushCand(
        `https://scholar.googleusercontent.com/citations?view_op=small_photo&user=${encodeURIComponent(
          userId
        )}`
      );
      if (photoCandidateUrls.length > 0) {
        const saveFetched = (fetched) => {
          avatarDataUrl = `data:${fetched.contentType};base64,${fetched.buffer.toString(
            "base64"
          )}`;
          avatarBufferCache.set(userId.trim(), {
            contentType: fetched.contentType,
            buffer: fetched.buffer,
            timestamp: Date.now()
          });
          negativeScholarPhotoCache.delete(userId.trim());
          emitPartial();
        };
        try {
          const fastWinner = await Promise.any(
            photoCandidateUrls.slice(0, 2).map(async (pUrl) => {
              const res = await fetchScholarPhotoBuffer(pUrl, 2200, false);
              if (res && res.status === 200 && res.buffer.length > 250) {
                return res;
              }
              throw new Error("no-fast-avatar");
            })
          );
          saveFetched(fastWinner);
        } catch {
          for (let i = 0; i < photoCandidateUrls.length; i++) {
            const fetched = await fetchScholarPhotoBuffer(
              photoCandidateUrls[i],
              2400,
              i === 0
            );
            if (fetched && fetched.status === 200 && fetched.buffer.length > 250) {
              saveFetched(fetched);
              break;
            }
          }
        }
      }
    })();
    await Promise.race([
      extraPagesTask,
      new Promise(
        (resolve) => setTimeout(resolve, firstRows.length >= 100 ? 25e3 : 1e3)
      )
    ]);
    if (!options?.skipAvatarFetch) {
      await Promise.race([
        avatarTask,
        new Promise((resolve) => setTimeout(resolve, 2600))
      ]);
    }
    const publications = parsePublicationsFromPagesHtml(pagesHtml);
    return {
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics,
      sidebarCoAuthors,
      publications
    };
  } catch {
    return null;
  }
}
async function fetchScholarCitationDetail(scholarUrl) {
  if (!scholarUrl || !scholarUrl.includes("view_op=view_citation")) {
    return null;
  }
  const directSlot = await scholarDirectController.tryAcquireSlot();
  if (!directSlot.allowed) {
    return null;
  }
  let settled = false;
  const reqStart = Date.now();
  try {
    const headers = scholarDirectController.getBrowserHeaders();
    if (scholarCookieJar) {
      headers.Cookie = scholarCookieJar;
    }
    const resp = await fetch(scholarUrl, {
      headers,
      signal: AbortSignal.timeout(2600)
    });
    if (resp.status === 429 || resp.status === 503) {
      const retryAfter = Number(resp.headers.get("retry-after") || "");
      settled = true;
      recordScholarRateLimit(Number.isFinite(retryAfter) ? retryAfter : void 0);
      return null;
    }
    updateScholarCookies(resp);
    if (!resp.ok) return null;
    const html = await resp.text();
    if (isScholarChallengeHtml(html)) {
      settled = true;
      recordScholarRateLimit();
      return null;
    }
    if (!html.includes("gsc_oci_field")) return null;
    settled = true;
    scholarDirectController.recordSuccess(Date.now() - reqStart);
    const fields = [
      ...html.matchAll(
        /<div class="gsc_oci_field">([\s\S]*?)<\/div>\s*<div class="gsc_oci_value">([\s\S]*?)<\/div>/gi
      )
    ];
    let authorsText;
    let venue;
    let year;
    for (const m of fields) {
      const label = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, "")).trim().toLowerCase();
      const val = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      if (!val) continue;
      if (label === "authors" || label === "inventors") {
        authorsText = val;
      } else if (!venue && (label === "journal" || label === "conference" || label === "book" || label === "source")) {
        venue = cleanVenueName(val);
      } else if (label === "publication date") {
        const yMatch = val.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
        if (yMatch?.[1]) year = Number(yMatch[1]);
      }
    }
    if (!authorsText && !venue && !year) return null;
    return { authorsText, venue, year };
  } catch {
    settled = true;
    scholarDirectController.recordTransientError();
    return null;
  } finally {
    if (!settled && directSlot.isCanary) {
      scholarDirectController.releaseCanary();
    }
  }
}
function tokenizeTitle(title) {
  return tokenizeTitleWords(title);
}
var officialSourceByNameCache = /* @__PURE__ */ new Map();
var negativeSourceNameCache = /* @__PURE__ */ new Set();
async function resolveOfficialJournalMetricsByVenue(venueName, issn) {
  const clean = cleanVenueName(venueName);
  const key = clean.toLowerCase();
  if (!clean || key === "academic venue") return void 0;
  const cacheKey = issn ? `${key}::${issn}` : key;
  if (officialSourceByNameCache.has(cacheKey)) {
    return officialSourceByNameCache.get(cacheKey);
  }
  if (!issn && officialSourceByNameCache.has(key)) {
    return officialSourceByNameCache.get(key);
  }
  const scimagoHit = scimagoSjrIndex.lookup({
    venue: clean,
    issns: issn ? [issn] : void 0
  });
  if (scimagoHit) {
    const metrics = {
      id: scimagoHit.issns[0] ? `SCIMAGO:${scimagoHit.issns[0]}` : `SCIMAGO:${key}`,
      display_name: scimagoHit.title,
      type: scimagoHit.type,
      issn_l: scimagoHit.issns[0] || issn || null,
      issns: scimagoHit.issns.length > 0 ? scimagoHit.issns : issn ? [issn] : [],
      is_in_doaj: false,
      is_core: true,
      twoYrMeanCitedness: scimagoHit.cites2yr,
      hIndex: scimagoHit.hIndex,
      worksCount: 0,
      scimagoQuartile: scimagoHit.quartile,
      scimagoType: scimagoHit.type,
      scimagoSjr: scimagoHit.sjr
    };
    officialSourceByNameCache.set(cacheKey, metrics);
    officialSourceByNameCache.set(key, metrics);
    return metrics;
  }
  if (negativeSourceNameCache.has(cacheKey)) {
    return void 0;
  }
  const targetTitleKey = normalizeJournalTitleKey(clean);
  try {
    if (issn) {
      const exactByIssn = await fetchOpenAlexJson(
        `https://api.openalex.org/sources/issn:${encodeURIComponent(issn)}`,
        2600
      );
      if (exactByIssn?.id) {
        const oaIssns = Array.isArray(exactByIssn.issn) ? exactByIssn.issn : exactByIssn.issn_l ? [exactByIssn.issn_l] : [issn];
        const scimagoFromOa = scimagoSjrIndex.lookup({
          venue: String(exactByIssn.display_name || clean),
          issns: oaIssns
        });
        const metrics = {
          id: String(exactByIssn.id).replace("https://openalex.org/", ""),
          display_name: String(exactByIssn.display_name || clean),
          type: exactByIssn.type ? String(exactByIssn.type) : void 0,
          issn_l: exactByIssn.issn_l || issn,
          issns: oaIssns,
          is_in_doaj: Boolean(exactByIssn.is_in_doaj),
          is_core: Boolean(exactByIssn.is_core || scimagoFromOa),
          twoYrMeanCitedness: scimagoFromOa?.cites2yr || Number(exactByIssn.summary_stats?.["2yr_mean_citedness"] || 0),
          hIndex: scimagoFromOa?.hIndex || Number(exactByIssn.summary_stats?.h_index || 0),
          worksCount: Number(exactByIssn.works_count || 0),
          ...scimagoFromOa ? {
            scimagoQuartile: scimagoFromOa.quartile,
            scimagoType: scimagoFromOa.type,
            scimagoSjr: scimagoFromOa.sjr
          } : {}
        };
        officialSourceByNameCache.set(cacheKey, metrics);
        officialSourceByNameCache.set(key, metrics);
        return metrics;
      }
    } else {
      const queryUrl = `https://api.openalex.org/sources?search=${encodeURIComponent(
        clean
      )}&per-page=5&select=id,display_name,type,issn_l,issn,is_in_doaj,is_core,summary_stats,works_count`;
      const data = await fetchOpenAlexJson(queryUrl, 2800);
      const results = Array.isArray(data?.results) ? data.results : [];
      const exactMatch = results.find((r) => {
        const candKey = normalizeJournalTitleKey(String(r.display_name || ""));
        return candKey === targetTitleKey || candKey.replace(/^the\s+/, "") === targetTitleKey.replace(/^the\s+/, "");
      });
      if (exactMatch) {
        const oaIssns = Array.isArray(exactMatch.issn) ? exactMatch.issn : exactMatch.issn_l ? [exactMatch.issn_l] : [];
        const scimagoFromOa = scimagoSjrIndex.lookup({
          venue: String(exactMatch.display_name || clean),
          issns: oaIssns
        });
        const metrics = {
          id: String(exactMatch.id || "").replace("https://openalex.org/", ""),
          display_name: String(exactMatch.display_name || clean),
          type: exactMatch.type ? String(exactMatch.type) : void 0,
          issn_l: exactMatch.issn_l || null,
          issns: oaIssns,
          is_in_doaj: Boolean(exactMatch.is_in_doaj),
          is_core: Boolean(exactMatch.is_core || scimagoFromOa),
          twoYrMeanCitedness: scimagoFromOa?.cites2yr || Number(exactMatch.summary_stats?.["2yr_mean_citedness"] || 0),
          hIndex: scimagoFromOa?.hIndex || Number(exactMatch.summary_stats?.h_index || 0),
          worksCount: Number(exactMatch.works_count || 0),
          ...scimagoFromOa ? {
            scimagoQuartile: scimagoFromOa.quartile,
            scimagoType: scimagoFromOa.type,
            scimagoSjr: scimagoFromOa.sjr
          } : {}
        };
        officialSourceByNameCache.set(cacheKey, metrics);
        officialSourceByNameCache.set(key, metrics);
        return metrics;
      }
    }
  } catch {
  }
  try {
    if (!issn) {
      const crJRes = await fetch(
        `https://api.crossref.org/journals?query=${encodeURIComponent(
          clean
        )}&rows=5&mailto=research@scholarlens.org`,
        {
          headers: {
            "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
          },
          signal: AbortSignal.timeout(2200)
        }
      );
      if (crJRes.ok) {
        const crJData = await crJRes.json();
        const items = crJData?.message?.items || [];
        const exact = items.find((it) => {
          const candKey = normalizeJournalTitleKey(String(it.title || ""));
          return candKey === targetTitleKey || candKey.replace(/^the\s+/, "") === targetTitleKey.replace(/^the\s+/, "");
        });
        if (exact && Array.isArray(exact.ISSN) && exact.ISSN.length > 0) {
          const resolvedIssns = exact.ISSN.map((x) => String(x));
          const scimagoFromCr = scimagoSjrIndex.lookup({
            venue: String(exact.title || clean),
            issns: resolvedIssns
          });
          if (scimagoFromCr) {
            const metrics = {
              id: `SCIMAGO:${resolvedIssns[0]}`,
              display_name: scimagoFromCr.title,
              type: scimagoFromCr.type,
              issn_l: resolvedIssns[0],
              issns: resolvedIssns,
              is_in_doaj: false,
              is_core: true,
              twoYrMeanCitedness: scimagoFromCr.cites2yr,
              hIndex: scimagoFromCr.hIndex,
              worksCount: Number(exact.counts?.["total-dois"] || 0),
              scimagoQuartile: scimagoFromCr.quartile,
              scimagoType: scimagoFromCr.type,
              scimagoSjr: scimagoFromCr.sjr
            };
            officialSourceByNameCache.set(cacheKey, metrics);
            officialSourceByNameCache.set(key, metrics);
            return metrics;
          }
        }
      }
    }
  } catch {
  }
  negativeSourceNameCache.add(cacheKey);
  return void 0;
}
async function queryCrossrefWorkByTitle(title, expectedAuthorName, expectedYear) {
  try {
    const res = await fetch(
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(
        title
      )}&rows=3&mailto=research@scholarlens.org`,
      {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(3200)
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const items = data?.message?.items || [];
    const gsTokens = new Set(tokenizeTitle(title));
    const gsNorm = normalizeUnicodeTitleKey(title);
    for (const item of items) {
      const crTitle = String(item.title?.[0] || "");
      const crNorm = normalizeUnicodeTitleKey(crTitle);
      const crTokens = tokenizeTitle(crTitle);
      let titleMatched = gsNorm.length >= 4 && crNorm === gsNorm;
      if (!titleMatched && crTokens.length >= 3 && gsTokens.size >= 3) {
        let overlap = 0;
        for (const t of crTokens) {
          if (gsTokens.has(t)) overlap++;
        }
        const score = overlap / Math.max(gsTokens.size, crTokens.length);
        const minScore = overlap / Math.min(gsTokens.size, crTokens.length);
        if (score >= 0.72 || minScore >= 0.85 && Math.min(gsTokens.size, crTokens.length) >= 5) {
          titleMatched = true;
        }
      }
      if (!titleMatched) continue;
      const year = Number(
        item.published?.["date-parts"]?.[0]?.[0] || item["published-print"]?.["date-parts"]?.[0]?.[0] || item["published-online"]?.["date-parts"]?.[0]?.[0] || item.issued?.["date-parts"]?.[0]?.[0]
      ) || void 0;
      if (expectedYear && expectedYear >= 1950 && year && Math.abs(year - expectedYear) > 2) {
        continue;
      }
      const rawAuthors = Array.isArray(item.author) ? item.author : [];
      const authors = rawAuthors.map((au) => {
        const fullName = `${String(au?.given || "").trim()} ${String(
          au?.family || ""
        ).trim()}`.trim();
        const orcid = au?.ORCID ? String(au.ORCID).replace(/^https?:\/\/orcid\.org\//i, "").trim() : void 0;
        const affiliations = Array.isArray(au?.affiliation) ? au.affiliation.map((af) => String(af?.name || "").trim()).filter(Boolean) : [];
        return { name: fullName, ...orcid ? { orcid } : {}, affiliations };
      }).filter((a) => a.name.length >= 2);
      if (expectedAuthorName && authors.length > 0 && crNorm !== gsNorm) {
        const hasTarget = authors.some(
          (a) => isSameResearcherName2(a.name, expectedAuthorName)
        );
        if (!hasTarget) continue;
      }
      const doi = item.DOI ? String(item.DOI).trim() : void 0;
      const url = item.resource?.primary?.URL || item.URL || (doi ? `https://doi.org/${doi}` : void 0);
      const venue = item["container-title"]?.[0] ? cleanVenueName(String(item["container-title"][0])) : void 0;
      const workType = item.type ? String(item.type) : void 0;
      const issns = Array.isArray(item.ISSN) ? item.ISSN.map((x) => String(x)).filter(Boolean) : [];
      const issn = issns[0];
      return { doi, url, venue, workType, issn, issns, year, authors };
    }
  } catch {
  }
  return null;
}
function classifyPublicationType(sourceType, workType, venue, title) {
  const vLower = venue.toLowerCase();
  const tLower = title.toLowerCase();
  const isJournalProceedings = vLower.startsWith("proceedings of the ieee") || vLower.startsWith("proceedings of the national academy of sciences") || vLower.startsWith("proceedings of the royal society") || vLower.startsWith("proceedings of the acm") || vLower.startsWith("proceedings of the american mathematical society") || vLower.startsWith("proceedings of the institution of mechanical");
  if (isJournalProceedings) {
    return "Journal";
  }
  if (sourceType.includes("conference") || workType.includes("proceedings") || vLower.includes("conference") || vLower.includes("symposium") || vLower.includes("workshop") || vLower.includes("proceedings") || vLower.includes("congress") || vLower.includes("colloquium") || vLower.includes("oceans") || vLower === "ike" || vLower.startsWith("ike ") || vLower === "cisst" || vLower.startsWith("cisst ") || vLower.includes("power and energy systems") || vLower.includes("cinti") || vLower.includes("icacte") || vLower.includes("caepia") || vLower.includes("society:") || vLower.includes("cvpr") || vLower.includes("neurips") || vLower.includes("neural information processing") || vLower.includes("icml") || vLower.includes("iclr") || vLower.includes("iccv") || vLower.includes("eccv") || vLower.includes("icassp") || vLower.includes("igarss") || vLower.includes("globecom") || vLower.includes("infocom") || vLower.includes("icra") || vLower.includes("iros") || vLower.includes("tencon") || vLower.includes("iccit") || vLower.includes("iceee") || vLower.includes("icrest") || vLower.includes("ic4ir") || vLower.includes("sti ") || vLower.includes("ieee") && (vLower.includes("international") || vLower.includes("conf") || vLower.includes("region") || vLower.includes("annual") || /\b20\d{2}\b/.test(vLower))) {
    return "Conference";
  }
  if (workType === "review" || tLower.includes("a review") || tLower.includes("comprehensive review") || tLower.includes("systematic review") || tLower.includes("survey")) {
    return "Review";
  }
  if (workType.includes("book") || sourceType.includes("book") || vLower.includes("lecture notes") || vLower.includes("advances in intelligent systems") || vLower.includes("springer nature") || vLower.includes("john wiley & sons") || vLower.includes("mit press") || vLower.includes("cambridge university press") || vLower.includes("oxford university press") || vLower.includes("handbook of") || vLower.includes("computer vision in vehicle technology") || vLower.includes("biometrics under biomedical")) {
    return "Book Chapter";
  }
  return "Journal";
}
function classifyQuartileFromOfficialMetrics(type, venue, sourceMetrics) {
  if (type !== "Journal" && type !== "Review") {
    return "Unranked";
  }
  const v = venue.toLowerCase().trim();
  if (!v || v === "academic venue" || sourceMetrics?.type === "repository") {
    return "Unranked";
  }
  if (sourceMetrics?.scimagoQuartile) {
    if (sourceMetrics.scimagoType === "conference and proceedings") {
      return "Unranked";
    }
    return sourceMetrics.scimagoQuartile;
  }
  const candidateIssns = [];
  if (sourceMetrics?.issn_l) candidateIssns.push(sourceMetrics.issn_l);
  if (Array.isArray(sourceMetrics?.issns)) candidateIssns.push(...sourceMetrics.issns);
  const scimagoHit = scimagoSjrIndex.lookup({
    venue,
    issns: candidateIssns
  }) || (sourceMetrics?.display_name && sourceMetrics.display_name.toLowerCase() !== v ? scimagoSjrIndex.lookup({
    venue: sourceMetrics.display_name,
    issns: candidateIssns
  }) : void 0);
  if (scimagoHit) {
    if (scimagoHit.type === "conference and proceedings") {
      return "Unranked";
    }
    return scimagoHit.quartile;
  }
  const authQ = getAuthoritativeQuartile(venue);
  if (authQ) {
    return authQ;
  }
  if (!sourceMetrics || sourceMetrics.is_core === false) {
    return "Unranked";
  }
  const hasIssn = Boolean(
    sourceMetrics.issn_l || sourceMetrics.issns && sourceMetrics.issns.length > 0
  );
  if (!hasIssn) {
    return "Unranked";
  }
  const impact2Yr = sourceMetrics.twoYrMeanCitedness || 0;
  if (impact2Yr >= 6.5) return "Q1";
  if (impact2Yr >= 3.2) return "Q2";
  if (impact2Yr >= 1.4) return "Q3";
  if (impact2Yr >= 0.25) return "Q4";
  return "Unranked";
}
function stripAcademicHonorifics2(rawName) {
  return rawName.replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\borcid[:\s/.\w-]*[\d-Xx]+\b/gi, " ").replace(/\b\d{4}-\d{4}-\d{4}-\d{3}[\dX]\b/gi, " ").replace(
    /[,;|/]\s*(?:phd|ph\.?d\.?|smieee|mieee|fieee|fiet|dr\.?|prof\.?|eng\.?|ir\.?|ts\.?|ceng|pe|clarivate\b|highly\s+cited\b|top\s+\d|stanford\b|scopus\b|orcid\b|fellow\b|twas\b|fasc\b|member\b).*/gi,
    " "
  ).replace(
    /\b(?:assoc(?:iate)?\s+prof(?:essor)?|assist(?:ant)?\s+prof(?:essor)?|prof(?:essor)?|dr|engr|eng|ir|ts|mr|mrs|ms|md\s+dr|phd|ph\.d\.|msc|b\.sc|fi?eee|smieee|mieee|fiet)\b\.?/gi,
    " "
  ).replace(/[,;|]+/g, " ").replace(/\s+/g, " ").trim();
}
function isSameResearcherName2(candidateName, targetName) {
  return isSameResearcherNameMatch(
    stripAcademicHonorifics2(candidateName),
    stripAcademicHonorifics2(targetName)
  );
}
async function resolveScholarIdViaWikidata(scholarId) {
  try {
    const cleanId = scholarId.replace(/"/g, "");
    const sparql = `SELECT ?itemLabel ?employerLabel ?eduLabel ?countryCode ?orcid WHERE {
      ?item wdt:P1960 "${cleanId}".
      OPTIONAL {
        ?item wdt:P108 ?employer.
        OPTIONAL { ?employer wdt:P17 ?empCountry. ?empCountry wdt:P297 ?countryCode. }
      }
      OPTIONAL { ?item wdt:P69 ?edu. }
      OPTIONAL { ?item wdt:P496 ?orcid. }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 1`;
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
        sparql
      )}`,
      {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(3600)
      }
    );
    if (res.ok) {
      const data = await res.json();
      const row = data?.results?.bindings?.[0];
      const label = row?.itemLabel?.value;
      if (label && typeof label === "string" && !/^Q\d+$/.test(label)) {
        const employer = row?.employerLabel?.value;
        const edu = row?.eduLabel?.value;
        const affil = (employer && !/^Q\d+$/.test(employer) ? employer : "") || (edu && !/^Q\d+$/.test(edu) ? edu : "");
        const cc = String(row?.countryCode?.value || "").trim().toUpperCase();
        const orcid = extractEmbeddedOrcid(String(row?.orcid?.value || ""));
        return {
          name: label,
          ...affil ? { affiliationHint: affil } : {},
          ...cc.length === 2 ? { countryCodeHint: cc } : {},
          ...orcid ? { orcid } : {},
          source: "wikidata"
        };
      }
    }
  } catch {
  }
  return null;
}
async function resolveScholarIdViaWikipedia(scholarId) {
  const cleanId = scholarId.trim();
  if (!cleanId) return null;
  try {
    const queries = [
      `scholar.google.com/citations?user=${cleanId}`,
      `https://scholar.google.com/citations?user=${cleanId}`,
      `http://scholar.google.com/citations?user=${cleanId}`
    ];
    const idRegex = new RegExp(
      `[?&]user=${cleanId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[&#]|$)`,
      "i"
    );
    const results = await Promise.all(
      queries.map(async (euq) => {
        const res = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=exturlusage&eunamespace=0&eulimit=5&format=json&euquery=${encodeURIComponent(
            euq
          )}`,
          {
            headers: {
              "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
            },
            signal: AbortSignal.timeout(2200)
          }
        ).catch(() => null);
        if (!res?.ok) return "";
        const data = await res.json().catch(() => null);
        const hits = data?.query?.exturlusage || [];
        const firstValid = hits.find((h) => {
          const url = String(h?.url || "");
          const title = String(h?.title || "").trim();
          return Boolean(title) && idRegex.test(url);
        });
        return firstValid?.title ? String(firstValid.title).trim() : "";
      })
    );
    const matchedPageTitle = results.find(Boolean) || "";
    if (!matchedPageTitle) return null;
    const cleanName = matchedPageTitle.replace(/\s*\([^)]+\)\s*$/, "").trim();
    if (!cleanName) return null;
    let affiliationHint;
    let countryCodeHint;
    let orcid;
    try {
      const ppRes = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&prop=pageprops&ppprop=wikibase_item&titles=${encodeURIComponent(
          matchedPageTitle
        )}&format=json`,
        {
          headers: {
            "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
          },
          signal: AbortSignal.timeout(2e3)
        }
      ).catch(() => null);
      if (ppRes?.ok) {
        const ppJson = await ppRes.json();
        const pages = Object.values(ppJson?.query?.pages || {});
        const qid = String(pages?.[0]?.pageprops?.wikibase_item || "").trim();
        if (/^Q\d+$/.test(qid)) {
          const sparql = `SELECT ?employerLabel ?countryCode ?orcid WHERE {
            OPTIONAL {
              wd:${qid} wdt:P108 ?employer.
              OPTIONAL { ?employer wdt:P17 ?empCountry. ?empCountry wdt:P297 ?countryCode. }
            }
            OPTIONAL { wd:${qid} wdt:P496 ?orcid. }
            SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
          } LIMIT 1`;
          const wdRes = await fetch(
            `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
              sparql
            )}`,
            {
              headers: {
                "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
              },
              signal: AbortSignal.timeout(2e3)
            }
          ).catch(() => null);
          if (wdRes?.ok) {
            const wdData = await wdRes.json();
            const row = wdData?.results?.bindings?.[0];
            const employer = String(row?.employerLabel?.value || "").trim();
            if (employer && !/^Q\d+$/.test(employer)) {
              affiliationHint = employer;
            }
            const cc = String(row?.countryCode?.value || "").trim().toUpperCase();
            if (cc.length === 2) {
              countryCodeHint = cc;
            }
            orcid = extractEmbeddedOrcid(String(row?.orcid?.value || ""));
          }
        }
      }
    } catch {
    }
    return {
      name: cleanName,
      ...affiliationHint ? { affiliationHint } : {},
      ...countryCodeHint ? { countryCodeHint } : {},
      ...orcid ? { orcid } : {},
      source: "wikipedia-exturl"
    };
  } catch {
    return null;
  }
}
function isValidScholarId(id) {
  if (!id) return false;
  const trimmed = id.trim();
  return /^[a-zA-Z0-9_-]{8,14}$/.test(trimmed) && !trimmed.includes(" ");
}
function isDerivedNameSlug(id, queryName) {
  const cleanId = String(id || "").trim();
  if (!cleanId) return true;
  if (cleanId === "scholar_query") return true;
  const cleanName = String(queryName || "").trim();
  if (!cleanName) return false;
  const slugA = cleanName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
  const slugB = slugifyInstitution(cleanName).slice(0, 12);
  const lowerId = cleanId.toLowerCase();
  if (lowerId === slugA || lowerId === slugB) return true;
  if (cleanName.includes(" ") && /^[a-z0-9-]+$/.test(cleanId) && !/aaaaj$/i.test(cleanId)) {
    return true;
  }
  return false;
}
var ddgHtmlCache = /* @__PURE__ */ new Map();
var ddgQueueChain = Promise.resolve();
var ddgLastRequestAt = 0;
var ddgConsecutiveFailures = 0;
var ddgCircuitOpenUntil = 0;
async function fetchDuckDuckGoHtmlWithQueue(query, timeoutMs = 2400) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) return null;
  const cached = ddgHtmlCache.get(cleanQuery);
  if (cached && Date.now() - cached.timestamp < 1e3 * 60 * 15) {
    return cached.html || null;
  }
  if (Date.now() < ddgCircuitOpenUntil) {
    return null;
  }
  let releaseSlot;
  const prevSlot = ddgQueueChain;
  ddgQueueChain = new Promise((resolve) => {
    releaseSlot = resolve;
  });
  await prevSlot;
  try {
    if (Date.now() < ddgCircuitOpenUntil) {
      return null;
    }
    const gapMs = Date.now() - ddgLastRequestAt;
    if (gapMs < 250) {
      await new Promise((r) => setTimeout(r, 250 - gapMs));
    }
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(
      cleanQuery
    )}`;
    ddgLastRequestAt = Date.now();
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml"
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.status === 202 || res.status === 429 || !res.ok) {
        ddgConsecutiveFailures++;
        ddgCircuitOpenUntil = Date.now() + 90 * 1e3;
        return null;
      }
      const html = await res.text();
      if (html && (html.includes("result__a") || html.length > 2500)) {
        ddgConsecutiveFailures = 0;
        ddgHtmlCache.set(cleanQuery, { html, timestamp: Date.now() });
        return html;
      }
      ddgConsecutiveFailures++;
      ddgCircuitOpenUntil = Date.now() + 90 * 1e3;
      return null;
    } catch {
      ddgConsecutiveFailures++;
      ddgCircuitOpenUntil = Date.now() + 90 * 1e3;
      return null;
    }
  } finally {
    releaseSlot();
  }
}
async function findCandidateScholarIdsViaDdg(researcherName, affiliationHint) {
  const clean = stripAcademicHonorifics2(researcherName).trim();
  if (!clean || clean.length < 3) return [];
  const queries = buildYahooScholarSearchQueries(clean, affiliationHint).slice(
    0,
    2
  );
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  for (const q of queries) {
    const html = await fetchDuckDuckGoHtmlWithQueue(q, 4200);
    if (!html) continue;
    const ids = extractCandidateScholarIdsFromSearchHtml(
      html,
      clean,
      affiliationHint,
      isStrictSameResearcherForAvatar
    );
    for (const id of ids) {
      if (!seen.has(id) && isValidScholarId(id)) {
        seen.add(id);
        found.push(id);
      }
    }
    if (found.length > 0) break;
  }
  return found;
}
async function resolveGoogleScholarCandidatesByName(researcherName, affiliationHint) {
  const clean = stripAcademicHonorifics2(researcherName).trim();
  if (!clean || clean.length < 3) return [];
  const candidates = [];
  const seen = /* @__PURE__ */ new Set();
  const pushCandidate = (id) => {
    const trimmed = String(id || "").trim();
    if (trimmed && isValidScholarId(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      candidates.push(trimmed);
    }
  };
  const knownColleague = lookupColleagueAvatarMeta(clean, affiliationHint);
  if (knownColleague?.userId) {
    pushCandidate(knownColleague.userId);
  }
  const affLower = foldLatinExtendedAccents(affiliationHint || "").toLowerCase();
  const matchesAffilOpt = (affText) => !affLower || (affText ? foldLatinExtendedAccents(affText).toLowerCase().includes(affLower) : false);
  const storeMatches = [];
  for (const entry of profileCache.values()) {
    const prof = entry?.data?.profile;
    if (prof?.scholarUserId && isValidScholarId(prof.scholarUserId) && isSameResearcherName2(prof.name, clean)) {
      storeMatches.push({
        id: prof.scholarUserId,
        score: matchesAffilOpt(prof.affiliation || prof.homeUniversity) ? 20 : 10
      });
    }
  }
  try {
    const social = getSocialStore();
    const [digests, registered, departments] = await Promise.all([
      social.listResearcherWorksDigests().catch(() => ({})),
      social.listRegisteredResearchers().catch(() => []),
      getDepartmentStore().listDepartments().catch(() => [])
    ]);
    for (const d of Object.values(digests || {})) {
      if (d?.scholarUserId && isValidScholarId(d.scholarUserId) && isSameResearcherName2(String(d.name || ""), clean)) {
        storeMatches.push({
          id: String(d.scholarUserId).trim(),
          score: matchesAffilOpt(String(d.affiliation || "")) ? 19 : 9
        });
      }
    }
    for (const u of registered || []) {
      if (u?.scholarUserId && isValidScholarId(u.scholarUserId) && isSameResearcherName2(String(u.name || ""), clean)) {
        storeMatches.push({
          id: String(u.scholarUserId).trim(),
          score: matchesAffilOpt(String(u.affiliation || "")) ? 18 : 8
        });
      }
    }
    for (const dept of departments || []) {
      for (const fac of dept?.faculty || []) {
        if (fac?.scholarUserId && isValidScholarId(fac.scholarUserId) && isSameResearcherName2(String(fac.name || ""), clean)) {
          storeMatches.push({
            id: String(fac.scholarUserId).trim(),
            score: matchesAffilOpt(String(fac.affiliation || dept.universityName || "")) ? 17 : 7
          });
        }
      }
    }
  } catch {
  }
  for (const m of storeMatches.sort((a, b) => b.score - a.score)) {
    pushCandidate(m.id);
  }
  if (candidates.length > 0 && !affiliationHint) {
    return candidates;
  }
  const authorQueryVariants = [clean];
  const foldedClean = foldLatinExtendedAccents(clean);
  if (foldedClean.toLowerCase() !== clean.toLowerCase()) {
    authorQueryVariants.push(foldedClean);
  }
  const noMidInitial = foldedClean.replace(/\s+[A-Za-z]\.?\s+/g, " ").replace(/\s+/g, " ").trim();
  if (noMidInitial !== foldedClean && noMidInitial.split(/\s+/).length >= 2) {
    authorQueryVariants.push(noMidInitial);
  }
  if (process.env.SERPAPI_API_KEY) {
    try {
      const serpProfUrl = `https://serpapi.com/search.json?engine=google_scholar_profiles&mauthors=${encodeURIComponent(
        clean
      )}&hl=en&api_key=${encodeURIComponent(process.env.SERPAPI_API_KEY.trim())}`;
      const sResp = await fetch(serpProfUrl, { signal: AbortSignal.timeout(4500) });
      if (sResp.ok) {
        const sJson = await sResp.json();
        const profiles = Array.isArray(sJson?.profiles) ? sJson.profiles : [];
        for (const p of profiles) {
          if (p?.author_id && p?.name && isSameResearcherName2(String(p.name), clean)) {
            pushCandidate(String(p.author_id));
          }
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
    }
  }
  if (!scholarDirectController.isBlocked() || hasAnyHtmlProxyProvider()) {
    for (const qVariant of authorQueryVariants.slice(0, 2)) {
      const searchUrl = `https://scholar.google.com/citations?view_op=search_authors&hl=en&mauthors=${encodeURIComponent(
        qVariant
      )}`;
      const gsRes = await fetchScholarPageResult(searchUrl, true);
      if (gsRes.html) {
        const gsMatches = extractCandidateScholarIdsFromGsAuthorSearchHtml(
          gsRes.html,
          clean,
          affiliationHint,
          isSameResearcherName2
        );
        for (const m of gsMatches) {
          pushCandidate(m.userId);
        }
        if (gsMatches.length > 0) break;
      }
      if (gsRes.status === "rate_limited" && !hasAnyHtmlProxyProvider()) {
        break;
      }
    }
  }
  if (candidates.length > 0) return candidates;
  for (const wdQuery of authorQueryVariants.slice(0, 2)) {
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        wdQuery
      )}&language=en&format=json&limit=6`;
      const searchRes = await fetch(searchUrl, {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(2400)
      });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        const entities = searchData?.search || [];
        for (const ent of entities) {
          const qid = ent?.id;
          const label = String(ent?.label || "").trim();
          if (!qid || label && !isSameResearcherName2(label, clean)) continue;
          const claimsUrl = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(
            qid
          )}&property=P1960&format=json`;
          const claimsRes = await fetch(claimsUrl, {
            headers: {
              "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
            },
            signal: AbortSignal.timeout(2e3)
          }).catch(() => null);
          if (!claimsRes?.ok) continue;
          const claimsData = await claimsRes.json();
          const scholarId = claimsData?.claims?.P1960?.[0]?.mainsnak?.datavalue?.value;
          if (typeof scholarId === "string" && scholarId.trim().length >= 8) {
            pushCandidate(scholarId);
          }
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
    }
  }
  try {
    const wpSearchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        clean
      )}&srlimit=3&format=json`,
      {
        headers: { "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)" },
        signal: AbortSignal.timeout(2200)
      }
    ).catch(() => null);
    if (wpSearchRes?.ok) {
      const wpJson = await wpSearchRes.json();
      const hits = wpJson?.query?.search || [];
      const matchingPage = hits.find((h) => {
        const titleClean = String(h?.title || "").replace(/\s*\([^)]+\)\s*$/, "").trim();
        return Boolean(titleClean && isSameResearcherName2(titleClean, clean));
      });
      if (matchingPage?.title) {
        const extRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&prop=extlinks&ellimit=50&titles=${encodeURIComponent(
            matchingPage.title
          )}&format=json`,
          {
            headers: { "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)" },
            signal: AbortSignal.timeout(2200)
          }
        ).catch(() => null);
        if (extRes?.ok) {
          const extJson = await extRes.json();
          const pages = Object.values(extJson?.query?.pages || {});
          for (const pg of pages) {
            for (const link of pg?.extlinks || []) {
              const rawUrl = String(link?.url || link?.["*"] || "");
              if (rawUrl.includes("scholar.google.")) {
                const uMatch = rawUrl.match(/[?&]user=([a-zA-Z0-9_-]{8,16})/i);
                if (uMatch?.[1]) pushCandidate(uMatch[1]);
              }
            }
          }
          if (candidates.length > 0) return candidates;
        }
      }
    }
  } catch {
  }
  const ddgCandidates = await findCandidateScholarIdsViaDdg(
    clean,
    affiliationHint
  );
  for (const id of ddgCandidates) {
    pushCandidate(id);
  }
  if (candidates.length > 0) return candidates;
  const yQueries = buildYahooScholarSearchQueries(clean, affiliationHint);
  for (const yQuery of yQueries) {
    try {
      const yahooUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(
        yQuery
      )}`;
      const yRes = await fetch(yahooUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        },
        signal: AbortSignal.timeout(2200)
      });
      if (yRes.ok) {
        const html = await yRes.text();
        const extracted = extractCandidateScholarIdsFromSearchHtml(
          html,
          clean,
          affiliationHint,
          isSameResearcherName2
        );
        for (const id of extracted) {
          pushCandidate(id);
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
    }
  }
  return candidates;
}
async function resolveGoogleScholarIdByName(researcherName, affiliationHint) {
  const candidates = await resolveGoogleScholarCandidatesByName(
    researcherName,
    affiliationHint
  );
  return candidates[0] || null;
}
async function resolveScholarIdentityViaDdg(scholarId) {
  const cleanId = String(scholarId || "").trim();
  if (!isValidScholarId(cleanId)) return null;
  const queries = [
    `site:scholar.google.com "user=${cleanId}"`,
    `"user=${cleanId}" "Google Scholar"`
  ];
  for (const q of queries) {
    const html = await fetchDuckDuckGoHtmlWithQueue(q, 4200);
    if (!html) continue;
    const extracted = extractScholarIdentityFromDdgHtml(html, cleanId);
    if (extracted?.name) return extracted;
  }
  return null;
}
async function resolveScholarIdentityViaYahoo(scholarId) {
  const cleanId = String(scholarId || "").trim();
  if (!isValidScholarId(cleanId)) return null;
  const queries = [
    `site:scholar.google.com "user=${cleanId}"`,
    `site:scholar.google.com "${cleanId}"`
  ];
  for (const q of queries) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(
        `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
        {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9"
          },
          signal: controller.signal
        }
      );
      clearTimeout(t);
      if (!res.ok) continue;
      const html = await res.text();
      const extracted = extractScholarIdentityFromYahooHtml(html, cleanId);
      if (extracted?.name) return extracted;
    } catch {
    }
  }
  return null;
}
async function resolveScholarIdentityViaOrcid(scholarId) {
  const cleanId = String(scholarId || "").trim();
  if (!isValidScholarId(cleanId)) return null;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 3300);
    const res = await fetch(
      `https://pub.orcid.org/v3.0/expanded-search/?q=${encodeURIComponent(
        `"${cleanId}"`
      )}&rows=3`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "ScholarLens/1.0"
        },
        signal: controller.signal
      }
    );
    clearTimeout(t);
    if (!res.ok) return null;
    const data = await res.json();
    const rows = Array.isArray(data?.["expanded-result"]) ? data["expanded-result"] : [];
    for (const row of rows) {
      const given = String(row?.["given-names"] || "").trim();
      const family = String(row?.["family-names"] || "").trim();
      const credit = String(row?.["credit-name"] || "").trim();
      const name = credit || [given, family].filter(Boolean).join(" ").trim();
      if (!name) continue;
      const inst = Array.isArray(row?.["institution-name"]) ? String(row["institution-name"][0] || "").trim() : "";
      const orcid = extractEmbeddedOrcid(String(row?.["orcid-id"] || ""));
      return {
        name,
        ...inst ? { affiliationHint: inst } : {},
        ...orcid ? { orcid } : {},
        source: "orcid-search"
      };
    }
  } catch {
  }
  return null;
}
var verifiedScholarCacheMap = null;
function getVerifiedScholarSnapshots() {
  if (verifiedScholarCacheMap !== null) return verifiedScholarCacheMap;
  try {
    const filePath = path7.join(process.cwd(), "src/data/verifiedScholarCache.json");
    if (fs7.existsSync(filePath)) {
      const parsed = JSON.parse(fs7.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        verifiedScholarCacheMap = parsed;
        return verifiedScholarCacheMap;
      }
    }
  } catch {
  }
  verifiedScholarCacheMap = {};
  return verifiedScholarCacheMap;
}
function getDepartmentFacultyRegisteredList(scholarId) {
  try {
    const fac = scholarId ? getDepartmentStore().findFacultyByScholarId(scholarId) : null;
    if (fac) {
      return [
        {
          scholarUserId: scholarId,
          name: fac.name,
          affiliation: fac.affiliation || fac.universityName
        }
      ];
    }
  } catch {
  }
  return [];
}
async function resolveScholarIdentityByUserIdFallback(scholarId) {
  const cleanId = String(scholarId || "").trim();
  if (!isValidScholarId(cleanId)) return null;
  const verifiedSnapshot = getVerifiedScholarSnapshots();
  const deptFacultyRegs = getDepartmentFacultyRegisteredList(cleanId);
  const fromBundledStores = lookupScholarIdentityInStores({
    scholarId: cleanId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    registeredUsers: deptFacultyRegs
  });
  if (fromBundledStores?.name && fromBundledStores?.affiliationHint && fromBundledStores?.orcid) {
    return fromBundledStores;
  }
  let registeredUsers = [...deptFacultyRegs];
  let digests = {};
  try {
    const store = getSocialStore();
    const [regs, digMap] = await Promise.all([
      store.listRegisteredResearchers().catch(() => []),
      store.listResearcherWorksDigests().catch(() => ({}))
    ]);
    registeredUsers = [...deptFacultyRegs, ...regs];
    digests = digMap;
  } catch {
  }
  const fromCombinedStores = lookupScholarIdentityInStores({
    scholarId: cleanId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    digests,
    registeredUsers
  });
  if (fromCombinedStores?.name && fromCombinedStores?.affiliationHint && fromCombinedStores?.orcid) {
    return fromCombinedStores;
  }
  const withTimeout = (p, ms) => Promise.race([
    p.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), ms))
  ]);
  const needSlowWebLookup = !(fromCombinedStores?.name && fromCombinedStores?.affiliationHint);
  const fastPromise = Promise.all([
    withTimeout(resolveScholarIdViaWikidata(cleanId), 3800),
    withTimeout(resolveScholarIdViaWikipedia(cleanId), 3800),
    withTimeout(resolveScholarIdentityViaOrcid(cleanId), 3500)
  ]);
  const slowPromise = needSlowWebLookup ? Promise.all([
    withTimeout(resolveScholarIdentityViaDdg(cleanId), 2600),
    withTimeout(resolveScholarIdentityViaYahoo(cleanId), 2600)
  ]) : Promise.resolve([null, null]);
  const [wikidataHit, wikipediaHit, orcidHit] = await fastPromise;
  const fastHits = [wikidataHit, wikipediaHit, orcidHit].filter(
    (x) => Boolean(x?.name)
  );
  const slowSettled = !needSlowWebLookup || fastHits.some((x) => Boolean(x.affiliationHint)) ? [null, null] : await Promise.race([
    slowPromise,
    new Promise(
      (resolve) => setTimeout(
        () => resolve([null, null]),
        fastHits.length > 0 ? 700 : 2700
      )
    )
  ]);
  const [ddgHit, yahooHit] = slowSettled;
  const externalHits = [
    wikidataHit,
    wikipediaHit,
    ddgHit,
    orcidHit,
    yahooHit
  ].filter((x) => Boolean(x?.name));
  const externalOrcid = externalHits.find((x) => Boolean(x.orcid))?.orcid;
  const externalCc = externalHits.find((x) => Boolean(x.countryCodeHint))?.countryCodeHint;
  const externalWithAffil = externalHits.find((x) => Boolean(x.affiliationHint));
  if (externalWithAffil) {
    return {
      ...externalWithAffil,
      name: fromCombinedStores?.name || externalWithAffil.name,
      ...fromCombinedStores?.orcid || externalOrcid ? { orcid: fromCombinedStores?.orcid || externalOrcid } : {},
      ...fromCombinedStores?.countryCodeHint || externalCc ? { countryCodeHint: fromCombinedStores?.countryCodeHint || externalCc } : {}
    };
  }
  if (fromCombinedStores?.name) {
    return {
      ...fromCombinedStores,
      ...fromCombinedStores.orcid || externalOrcid ? { orcid: fromCombinedStores.orcid || externalOrcid } : {},
      ...fromCombinedStores.countryCodeHint || externalCc ? { countryCodeHint: fromCombinedStores.countryCodeHint || externalCc } : {}
    };
  }
  if (externalHits[0]) {
    return {
      ...externalHits[0],
      ...externalOrcid && !externalHits[0].orcid ? { orcid: externalOrcid } : {}
    };
  }
  return null;
}
async function buildLiveResearcherProfile(userIdInput, queryNameInput, options) {
  const cleanQueryNameInput = String(queryNameInput || "").trim();
  const effectiveQueryName = cleanQueryNameInput && cleanQueryNameInput !== String(userIdInput || "").trim() && !isValidScholarId(cleanQueryNameInput) ? cleanQueryNameInput : "";
  let effectiveUserId = isDerivedNameSlug(userIdInput, effectiveQueryName) ? "" : String(userIdInput || "").trim();
  let resolvedCandidates = [];
  if (effectiveQueryName && !isValidScholarId(effectiveUserId)) {
    resolvedCandidates = await resolveGoogleScholarCandidatesByName(
      effectiveQueryName
    );
    if (resolvedCandidates.length > 0) {
      effectiveUserId = resolvedCandidates[0];
    }
  }
  const bundledMirrorDigests = getSocialStore().getMirrorWorksDigests();
  const verifiedSnapshot = getVerifiedScholarSnapshots();
  const deptFacultyRegs = isValidScholarId(effectiveUserId) ? getDepartmentFacultyRegisteredList(effectiveUserId) : [];
  const hintName = String(options?.facultyHint?.name || "").trim();
  const hintAffil = String(options?.facultyHint?.affiliation || "").trim();
  const combinedFacultyRegs = isValidScholarId(effectiveUserId) && (hintName || hintAffil) ? [
    ...deptFacultyRegs,
    {
      scholarUserId: effectiveUserId,
      name: hintName || void 0,
      affiliation: hintAffil || void 0
    }
  ] : deptFacultyRegs;
  const fastStoreIdentity = !effectiveQueryName && isValidScholarId(effectiveUserId) ? lookupScholarIdentityInStores({
    scholarId: effectiveUserId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    digests: bundledMirrorDigests,
    registeredUsers: combinedFacultyRegs
  }) : null;
  const fastStoreEvidence = !effectiveQueryName && isValidScholarId(effectiveUserId) ? lookupScholarWorkEvidenceInStores({
    scholarId: effectiveUserId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    digests: bundledMirrorDigests,
    registeredUsers: combinedFacultyRegs
  }) : { knownWorkTitles: [], knownCollaboratorNames: [] };
  const needParallelFallback = !effectiveQueryName && isValidScholarId(effectiveUserId) && (!fastStoreIdentity?.name || !fastStoreIdentity?.affiliationHint || !fastStoreIdentity?.orcid);
  const parallelFallbackPromise = needParallelFallback ? resolveScholarIdentityByUserIdFallback(effectiveUserId).catch(() => null) : Promise.resolve(null);
  const directScholarState = { status: "error" };
  let partialScraped = null;
  let scraped = effectiveUserId ? await Promise.race([
    scrapeGoogleScholarFullProfile(
      effectiveUserId,
      (status, retryAfter) => {
        directScholarState.status = status;
        options?.onScholarStatus?.(status, retryAfter);
      },
      (partial) => {
        partialScraped = partial;
      },
      { skipAvatarFetch: options?.skipAvatarFetch }
    ),
    new Promise((resolve) => setTimeout(() => resolve(null), 48e3))
  ]) : null;
  if (!scraped && partialScraped) {
    scraped = partialScraped;
  }
  if (scraped && effectiveQueryName && !isSameResearcherName2(scraped.name, effectiveQueryName)) {
    scraped = null;
  }
  if (!scraped && effectiveQueryName && resolvedCandidates.length > 1) {
    for (const altId of resolvedCandidates.slice(1, 3)) {
      if (directScholarState.status === "rate_limited" && !hasAnyScholarApiProvider()) {
        break;
      }
      let altPartial = null;
      const altScraped = await Promise.race([
        scrapeGoogleScholarFullProfile(
          altId,
          (status, retryAfter) => {
            directScholarState.status = status;
            options?.onScholarStatus?.(status, retryAfter);
          },
          (p) => {
            altPartial = p;
          }
        ),
        new Promise((resolve) => setTimeout(() => resolve(null), 2e4))
      ]);
      const chosenAlt = altScraped || altPartial;
      if (chosenAlt && isSameResearcherName2(chosenAlt.name, effectiveQueryName)) {
        scraped = chosenAlt;
        effectiveUserId = altId;
        break;
      }
    }
  }
  if (!scraped && options?.strictScholarForId && isValidScholarId(effectiveUserId) && directScholarState.status === "not_found") {
    return null;
  }
  if (!scraped && !effectiveQueryName && effectiveUserId && !isValidScholarId(effectiveUserId)) {
    const byNameId = await resolveGoogleScholarIdByName(effectiveUserId);
    if (byNameId && byNameId !== effectiveUserId) {
      effectiveUserId = byNameId;
      scraped = await scrapeGoogleScholarFullProfile(
        effectiveUserId,
        options?.onScholarStatus,
        void 0,
        { skipAvatarFetch: options?.skipAvatarFetch }
      );
    }
  }
  let fallbackIdentity = fastStoreIdentity;
  if (!scraped && !effectiveQueryName && effectiveUserId && (!fallbackIdentity?.name || !fallbackIdentity?.affiliationHint || !fallbackIdentity?.orcid)) {
    const enrichedFallback = needParallelFallback ? await parallelFallbackPromise : await resolveScholarIdentityByUserIdFallback(effectiveUserId);
    if (enrichedFallback) {
      fallbackIdentity = {
        name: fallbackIdentity?.name || enrichedFallback.name,
        affiliationHint: fallbackIdentity?.affiliationHint || enrichedFallback.affiliationHint,
        countryCodeHint: fallbackIdentity?.countryCodeHint || enrichedFallback.countryCodeHint,
        ...fallbackIdentity?.orcid || enrichedFallback.orcid ? { orcid: fallbackIdentity?.orcid || enrichedFallback.orcid } : {},
        source: enrichedFallback.affiliationHint ? enrichedFallback.source : fallbackIdentity?.source || enrichedFallback.source
      };
    }
  }
  const resolvedCandidateName = (scraped && (!effectiveQueryName || isSameResearcherName2(scraped.name, effectiveQueryName)) ? scraped.name : "") || effectiveQueryName || (fallbackIdentity?.name && (!effectiveQueryName || isSameResearcherName2(fallbackIdentity.name, effectiveQueryName)) ? fallbackIdentity.name : "") || "";
  const targetName = resolvedCandidateName || (!isValidScholarId(effectiveUserId) || /^[a-z]{6,14}$/.test(effectiveUserId) ? effectiveUserId : "");
  if (!targetName) return null;
  const cleanScholarId = (scraped?.userId && (!effectiveQueryName || isSameResearcherName2(scraped.name, effectiveQueryName)) ? scraped.userId : "") || (isValidScholarId(effectiveUserId) ? effectiveUserId : "") || (isValidScholarId(userIdInput) && !effectiveQueryName ? userIdInput : "") || slugifyInstitution(targetName).slice(0, 12);
  let orcidHint = extractEmbeddedOrcid(scraped?.name || "") || extractEmbeddedOrcid(effectiveQueryName) || fallbackIdentity?.orcid || extractEmbeddedOrcid(fallbackIdentity?.name || "") || "";
  const earlyStoreDigest = bundledMirrorDigests[cleanScholarId] || (cleanScholarId ? bundledMirrorDigests[`scholar-${cleanScholarId}`] : void 0);
  const earlyVerifiedSnap = cleanScholarId ? verifiedSnapshot[cleanScholarId]?.profile || verifiedSnapshot[cleanScholarId] : void 0;
  const isDirectNameOrcid = Boolean(
    extractEmbeddedOrcid(scraped?.name || "") || extractEmbeddedOrcid(effectiveQueryName)
  );
  const refKnownWorksCount = (scraped && scraped.publications.length > 0 ? scraped.publications.length : 0) || Number(earlyVerifiedSnap?.publications?.length || 0) || Number(earlyStoreDigest?.publicationCount || 0) || fastStoreEvidence.knownWorkTitles.length;
  const refKnownCitations = scraped?.officialMetrics && typeof scraped.officialMetrics.totalCitations === "number" ? scraped.officialMetrics.totalCitations : earlyVerifiedSnap?.officialMetrics && typeof earlyVerifiedSnap.officialMetrics.totalCitations === "number" ? earlyVerifiedSnap.officialMetrics.totalCitations : earlyStoreDigest && typeof earlyStoreDigest.totalCitations === "number" ? earlyStoreDigest.totalCitations : -1;
  const refKnownI10 = scraped?.officialMetrics && typeof scraped.officialMetrics.i10Index === "number" ? scraped.officialMetrics.i10Index : earlyVerifiedSnap?.officialMetrics && typeof earlyVerifiedSnap.officialMetrics.i10Index === "number" ? earlyVerifiedSnap.officialMetrics.i10Index : earlyStoreDigest && typeof earlyStoreDigest.i10Index === "number" ? earlyStoreDigest.i10Index : -1;
  const domainResolvedHome = await resolveInstitutionByVerifiedDomain(
    scraped?.verifiedDomain
  );
  const rawAffilHintText = `${scraped?.affiliation || ""} ${fallbackIdentity?.affiliationHint || ""} ${domainResolvedHome?.universityName || ""}`.trim();
  const explicitAffilCountryHint = inferCountryCodeFromAffiliationString(
    scraped?.affiliation || ""
  );
  const domainCountryHint = domainResolvedHome?.countryCode || inferCountryCodeFromEmailDomain(scraped?.verifiedDomain);
  const effectiveCountryHint = explicitAffilCountryHint || domainCountryHint || fallbackIdentity?.countryCodeHint || fastStoreEvidence.countryCodeHint || inferCountryCodeFromAffiliationString(rawAffilHintText) || void 0;
  const openAlexAuthorIds = [];
  let primaryOpenAlexAuthor = null;
  let bestOaCandidateScore = -1;
  let bestAffilMatches = 0;
  let affilMatchedCandidateCount = 0;
  let weakFallbackAuthor = null;
  let weakFallbackId = "";
  let weakFallbackScore = -1;
  let weakFallbackCountryMatched = false;
  let openAlexCandidateCount = 0;
  let lockedByOrcid = false;
  const cleanSearchName = stripAcademicHonorifics2(targetName) || targetName;
  const affilTokens = extractAffiliationKeywords(rawAffilHintText);
  const hasAnyDisambigSignal = Boolean(
    scraped && scraped.publications.length > 0 || orcidHint || affilTokens.length > 0 || effectiveCountryHint || fastStoreEvidence.knownWorkTitles.length > 0
  );
  try {
    if (orcidHint) {
      let orcidAuthor = await fetchOpenAlexJson(
        `https://api.openalex.org/authors/https://orcid.org/${orcidHint}`,
        4e3
      );
      if (!orcidAuthor?.id) {
        const orcidSearch = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=orcid:${encodeURIComponent(
            orcidHint
          )}`,
          4e3
        );
        orcidAuthor = orcidSearch?.results?.[0] || null;
      }
      const orcidCandidateNames = [
        String(orcidAuthor?.display_name || ""),
        ...Array.isArray(orcidAuthor?.display_name_alternatives) ? orcidAuthor.display_name_alternatives.map((x) => String(x || "")) : []
      ].filter(Boolean);
      const cleanTokensForHyphen = cleanSearchName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[\s\u2010-\u2015-]+/).filter((t) => t.length >= 2);
      const oaDispNormTokens = String(orcidAuthor?.display_name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[\s\u2010-\u2015-]+/).filter((t) => t.length >= 2);
      const matchesByHyphenToken = cleanTokensForHyphen.length >= 2 && cleanTokensForHyphen.every((t) => oaDispNormTokens.includes(t));
      let orcidVerifiedAgainstProfile = true;
      if (orcidAuthor?.id && !isDirectNameOrcid && affilTokens.length > 0 && refKnownWorksCount > 0) {
        const oaCandidateCheck = scoreOpenAlexAuthorCandidate(
          orcidAuthor,
          cleanSearchName || targetName,
          affilTokens,
          effectiveCountryHint,
          isSameResearcherName2
        );
        const oaAffHits = oaCandidateCheck?.affilMatches || 0;
        const oaAuthorWorksCount = Number(orcidAuthor.works_count || 0);
        const oaAuthorCitedCount = Number(orcidAuthor.cited_by_count || 0);
        const oaAuthorI10 = Number(orcidAuthor.summary_stats?.i10_index || 0);
        const hasMassInflation = oaAffHits === 0 && (oaAuthorWorksCount > Math.max(refKnownWorksCount * 5, 25) || refKnownI10 >= 0 && oaAuthorI10 > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3) || refKnownCitations >= 0 && oaAuthorCitedCount > Math.max(refKnownCitations * 8, 120) && oaAuthorWorksCount > Math.max(refKnownWorksCount * 3, 12));
        if (hasMassInflation) {
          orcidVerifiedAgainstProfile = false;
          orcidHint = "";
        } else if (oaAffHits === 0 && oaAuthorWorksCount > Math.max(refKnownWorksCount * 3, 12)) {
          const shortVerifyId = String(orcidAuthor.id).replace("https://openalex.org/", "").trim();
          const verifyWorksData = shortVerifyId ? await fetchOpenAlexJson(
            `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
              shortVerifyId
            )}&per-page=50&select=id,title,display_name,publication_year&mailto=research@scholarlens.org`,
            3500
          ) : null;
          const verifyWorksList = Array.isArray(verifyWorksData?.results) ? verifyWorksData.results : [];
          const refTitles = scraped && scraped.publications.length > 0 ? scraped.publications.map((p) => ({ title: p.title, year: p.year })) : fastStoreEvidence.knownWorkTitles.map((t) => ({ title: t, year: void 0 }));
          const hasTitleOverlap = refTitles.some(
            (rt) => Boolean(matchGsTitleToOpenAlexWork(rt.title, verifyWorksList, rt.year))
          );
          if (!hasTitleOverlap) {
            orcidVerifiedAgainstProfile = false;
            orcidHint = "";
          }
        }
      }
      if (orcidAuthor?.id && orcidVerifiedAgainstProfile && (!cleanSearchName || matchesByHyphenToken || orcidCandidateNames.some(
        (nm) => isSameResearcherName2(nm, cleanSearchName)
      ))) {
        const shortId = String(orcidAuthor.id).replace("https://openalex.org/", "").trim();
        if (shortId) {
          primaryOpenAlexAuthor = orcidAuthor;
          openAlexAuthorIds.push(shortId);
          bestOaCandidateScore = 1e3;
          bestAffilMatches = Math.max(1, affilTokens.length);
          affilMatchedCandidateCount = 1;
          lockedByOrcid = true;
          const autoSplitData = await fetchOpenAlexJson(
            `https://api.openalex.org/autocomplete/authors?q=${encodeURIComponent(
              cleanSearchName
            )}`,
            2600
          );
          const autoSplitItems = Array.isArray(autoSplitData?.results) ? autoSplitData.results : [];
          for (const item of autoSplitItems) {
            if (openAlexAuthorIds.length >= 4) break;
            const candId = String(item?.id || "").replace("https://openalex.org/", "").trim();
            if (!candId || openAlexAuthorIds.includes(candId)) continue;
            const itemName = String(item?.display_name || "").trim();
            if (itemName && !isSameResearcherName2(itemName, cleanSearchName)) {
              continue;
            }
            const extOrcid = extractEmbeddedOrcid(String(item?.external_id || ""));
            if (extOrcid && extOrcid === orcidHint) {
              openAlexAuthorIds.push(candId);
              continue;
            }
            if (!extOrcid && affilTokens.length > 0) {
              const hintRaw = String(item?.hint || "").trim();
              if (hintRaw && doesInstitutionTextStrictlyMatchKeywords(hintRaw, affilTokens)) {
                const splitFull = await fetchOpenAlexJson(
                  `https://api.openalex.org/authors/${candId}`,
                  2600
                );
                const splitOrcid = extractEmbeddedOrcid(
                  String(splitFull?.orcid || "")
                );
                const splitLki = Array.isArray(
                  splitFull?.last_known_institutions
                ) ? splitFull.last_known_institutions : [];
                const splitAffs = Array.isArray(splitFull?.affiliations) ? splitFull.affiliations.map((af) => af?.institution).filter(Boolean) : [];
                const splitAffilMatches = [...splitLki, ...splitAffs].some(
                  (inst) => doesInstitutionTextStrictlyMatchKeywords(
                    String(inst?.display_name || ""),
                    affilTokens
                  )
                );
                if (splitFull?.id && (splitOrcid ? splitOrcid === orcidHint : splitAffilMatches)) {
                  openAlexAuthorIds.push(candId);
                }
              }
            }
          }
        }
      }
    }
    let authorData = lockedByOrcid ? null : await fetchOpenAlexJson(
      `https://api.openalex.org/authors?search=${encodeURIComponent(
        cleanSearchName
      )}&per-page=50`,
      5500
    );
    const suffixStrippedName = cleanSearchName.replace(/,?\s+\b(?:jr\.?|sr\.?|ii|iii|iv|phd|m\.?d\.?)\b\.?$/gi, "").trim();
    if (!lockedByOrcid && (!Array.isArray(authorData?.results) || authorData.results.length === 0) && suffixStrippedName && suffixStrippedName !== cleanSearchName) {
      authorData = await fetchOpenAlexJson(
        `https://api.openalex.org/authors?search=${encodeURIComponent(
          suffixStrippedName
        )}&per-page=50&mailto=research@scholarlens.org`,
        5500
      );
    }
    const rawResults = Array.isArray(authorData?.results) ? [...authorData.results] : [];
    const scoreCandidateList = (candList) => candList.map(
      (a) => scoreOpenAlexAuthorCandidate(
        a,
        cleanSearchName,
        affilTokens,
        effectiveCountryHint,
        isSameResearcherName2
      )
    ).filter((x) => Boolean(x)).sort((x, y) => y.score - x.score || y.worksCount - x.worksCount);
    let scoredCandidates = lockedByOrcid ? [] : scoreCandidateList(rawResults);
    const spacedInitialQuery = cleanSearchName.replace(
      /\b([A-Z]{2,3})\b/g,
      (m) => /^(?:II|III|IV|VI|MD)$/i.test(m) ? m : m.split("").join(" ")
    ).replace(/\s+/g, " ").trim();
    if (!lockedByOrcid && spacedInitialQuery && spacedInitialQuery !== cleanSearchName && (scoredCandidates.length === 0 || !scoredCandidates[0]?.author?.orcid || (scoredCandidates[0]?.worksCount || 0) <= 15 || affilTokens.length > 0 && !scoredCandidates.some((c) => c.affilMatches > 0))) {
      const spacedData = await fetchOpenAlexJson(
        `https://api.openalex.org/authors?search=${encodeURIComponent(
          spacedInitialQuery
        )}&per-page=50&mailto=research@scholarlens.org`,
        4500
      );
      const seenAuthorIds = new Set(
        rawResults.map((r) => String(r?.id || "")).filter(Boolean)
      );
      for (const rec of Array.isArray(spacedData?.results) ? spacedData.results : []) {
        const rid = String(rec?.id || "");
        if (rid && !seenAuthorIds.has(rid)) {
          seenAuthorIds.add(rid);
          rawResults.push(rec);
        }
      }
      scoredCandidates = scoreCandidateList(rawResults);
    }
    if (!lockedByOrcid && (affilTokens.length > 0 || effectiveCountryHint) && !scoredCandidates.some((c) => c.affilMatches > 0)) {
      const seenAuthorIds = new Set(
        rawResults.map((r) => String(r?.id || "")).filter(Boolean)
      );
      const scopedLookups = [];
      if (effectiveCountryHint) {
        scopedLookups.push(
          fetchOpenAlexJson(
            `https://api.openalex.org/authors?search=${encodeURIComponent(
              cleanSearchName
            )}&filter=affiliations.institution.country_code:${encodeURIComponent(
              effectiveCountryHint
            )}&per-page=25&mailto=research@scholarlens.org`,
            4500
          ).then((d) => Array.isArray(d?.results) ? d.results : []).catch(() => [])
        );
      }
      const primaryInstQuery = String(
        scraped?.affiliation || fallbackIdentity?.affiliationHint || domainResolvedHome?.universityName || ""
      ).trim();
      if (primaryInstQuery && affilTokens.length > 0) {
        scopedLookups.push(
          (async () => {
            try {
              const instSearch = await fetchOpenAlexJson(
                `https://api.openalex.org/institutions?search=${encodeURIComponent(
                  primaryInstQuery
                )}&per-page=3&select=id,display_name,country_code&mailto=research@scholarlens.org`,
                3500
              );
              const matchedInst = (instSearch?.results || []).find(
                (ins) => doesInstitutionTextStrictlyMatchKeywords(
                  String(ins?.display_name || ""),
                  affilTokens
                )
              );
              const instShortId = String(matchedInst?.id || "").replace("https://openalex.org/", "").trim();
              if (!instShortId) return [];
              const scopedAuth = await fetchOpenAlexJson(
                `https://api.openalex.org/authors?search=${encodeURIComponent(
                  cleanSearchName
                )}&filter=affiliations.institution.id:${encodeURIComponent(
                  instShortId
                )}&per-page=25&mailto=research@scholarlens.org`,
                4e3
              );
              return Array.isArray(scopedAuth?.results) ? scopedAuth.results : [];
            } catch {
              return [];
            }
          })()
        );
      }
      const scopedBatches = await Promise.all(scopedLookups);
      for (const batch of scopedBatches) {
        for (const rec of batch) {
          const rid = String(rec?.id || "");
          if (rid && !seenAuthorIds.has(rid)) {
            seenAuthorIds.add(rid);
            rawResults.push(rec);
          }
        }
      }
      scoredCandidates = scoreCandidateList(rawResults);
    }
    openAlexCandidateCount = scoredCandidates.length > 0 ? scoredCandidates.length : rawResults.length;
    if (scoredCandidates.length > 0) {
      const top = scoredCandidates[0];
      bestAffilMatches = top.affilMatches;
      affilMatchedCandidateCount = scoredCandidates.filter(
        (c) => c.affilMatches > 0
      ).length;
      weakFallbackAuthor = top.author;
      weakFallbackId = top.id;
      weakFallbackScore = top.score;
      weakFallbackCountryMatched = top.countryMatches > 0;
      if (affilTokens.length === 0 && (hasAnyDisambigSignal || scoredCandidates.length <= 2) || top.affilMatches > 0) {
        primaryOpenAlexAuthor = top.author;
        bestOaCandidateScore = top.score;
        openAlexAuthorIds.push(top.id);
        const primaryOrcid = normalizeOrcidUrl(top.author?.orcid);
        for (const sc of scoredCandidates.slice(1)) {
          if (openAlexAuthorIds.length >= 4) break;
          if (areOrcidsConflicting(primaryOrcid, sc.author?.orcid)) continue;
          const scOrcid = normalizeOrcidUrl(sc.author?.orcid);
          const sameExactOrcid = Boolean(primaryOrcid && scOrcid && primaryOrcid === scOrcid);
          if (sameExactOrcid || affilTokens.length > 0 && sc.affilMatches > 0) {
            if (!openAlexAuthorIds.includes(sc.id)) {
              openAlexAuthorIds.push(sc.id);
            }
          }
        }
      }
    } else if (rawResults[0] && affilTokens.length === 0 && (hasAnyDisambigSignal || rawResults.length <= 2)) {
      weakFallbackAuthor = rawResults[0];
      weakFallbackId = String(rawResults[0].id || "").replace("https://openalex.org/", "").trim();
      if (weakFallbackId) {
        primaryOpenAlexAuthor = weakFallbackAuthor;
        openAlexAuthorIds.push(weakFallbackId);
      }
    }
  } catch {
  }
  const disambigCandidateTitles = scraped && scraped.publications.length > 0 ? pickDisambiguationTitles(scraped.publications, 4) : fastStoreEvidence.knownWorkTitles.slice(0, 4);
  if (disambigCandidateTitles.length > 0 && (openAlexAuthorIds.length === 0 || !primaryOpenAlexAuthor || bestOaCandidateScore < 40 || affilTokens.length > 0 && bestAffilMatches === 0 || affilMatchedCandidateCount > 1)) {
    try {
      const worksByTitle = await Promise.all(
        disambigCandidateTitles.map(async (title) => {
          const wSearch = await fetchOpenAlexJson(
            `https://api.openalex.org/works?search=${encodeURIComponent(
              title
            )}&per-page=5&select=id,title,display_name,publication_year,authorships&mailto=research@scholarlens.org`,
            4200
          );
          return {
            title,
            works: Array.isArray(wSearch?.results) ? wSearch.results : []
          };
        })
      );
      const rankedFromWorks = rankOpenAlexAuthorsFromWorks(
        worksByTitle,
        cleanSearchName,
        affilTokens,
        effectiveCountryHint,
        isSameResearcherName2,
        matchGsTitleToOpenAlexWork,
        fastStoreEvidence.knownCollaboratorNames
      );
      if (rankedFromWorks.length > 0) {
        const topRanked = rankedFromWorks[0];
        const topRankedOrcid = topRanked.orcid;
        let verifiedIds = [
          topRanked.id,
          ...rankedFromWorks.slice(1).filter(
            (r) => !areOrcidsConflicting(topRankedOrcid, r.orcid) && (r.affilHits > 0 || r.titleHits >= 2 || r.collaboratorHits > 0)
          ).slice(0, 4).map((r) => r.id)
        ];
        const batchAuthors = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=openalex:${encodeURIComponent(
            verifiedIds.join("|")
          )}&per-page=10&mailto=research@scholarlens.org`,
          3800
        );
        const batchResults = Array.isArray(batchAuthors?.results) ? batchAuthors.results : [];
        if (batchResults.length > 0) {
          const rankById = new Map(rankedFromWorks.map((r) => [r.id, r]));
          const nonConflictingBatch = batchResults.filter((cand) => {
            if (!cand?.id) return false;
            return !areOrcidsConflicting(topRankedOrcid, cand?.orcid);
          });
          const hasAffilEvidence = (cand) => {
            const cId = String(cand?.id || "").replace("https://openalex.org/", "").trim();
            if ((rankById.get(cId)?.affilHits || 0) > 0) return 1;
            const lki = Array.isArray(cand?.last_known_institutions) ? cand.last_known_institutions : [];
            return lki.some(
              (inst) => doesInstitutionTextStrictlyMatchKeywords(
                String(inst?.display_name || ""),
                affilTokens
              )
            ) ? 1 : 0;
          };
          const isUninflatedVsRef = (cand) => {
            if (hasAffilEvidence(cand) > 0 || refKnownWorksCount <= 0) return 1;
            const w = Number(cand?.works_count || 0);
            const i = Number(cand?.summary_stats?.i10_index || 0);
            if (w > Math.max(refKnownWorksCount * 5, 25)) return 0;
            if (refKnownI10 >= 0 && i > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3)) {
              return 0;
            }
            return 1;
          };
          nonConflictingBatch.sort((a, b) => {
            const affDiff = hasAffilEvidence(b) - hasAffilEvidence(a);
            if (affDiff !== 0) return affDiff;
            const inflDiff = isUninflatedVsRef(b) - isUninflatedVsRef(a);
            if (inflDiff !== 0) return inflDiff;
            const orcidDiff = (normalizeOrcidUrl(b?.orcid) ? 1 : 0) - (normalizeOrcidUrl(a?.orcid) ? 1 : 0);
            if (orcidDiff !== 0) return orcidDiff;
            const citDiff = Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
            if (citDiff !== 0) return citDiff;
            return Number(b?.works_count || 0) - Number(a?.works_count || 0);
          });
          const canonicalAuthor = nonConflictingBatch[0];
          if (canonicalAuthor?.id) {
            primaryOpenAlexAuthor = canonicalAuthor;
            const canonicalId = String(canonicalAuthor.id).replace("https://openalex.org/", "").trim();
            const canonicalOrcid = normalizeOrcidUrl(canonicalAuthor?.orcid);
            verifiedIds = verifiedIds.filter((vid) => {
              const cand = batchResults.find(
                (r) => String(r?.id || "").replace("https://openalex.org/", "").trim() === vid
              );
              return !areOrcidsConflicting(canonicalOrcid, cand?.orcid);
            });
            if (canonicalId && !verifiedIds.includes(canonicalId)) {
              verifiedIds.unshift(canonicalId);
            }
            const canonicalRank = rankById.get(canonicalId) || topRanked;
            bestOaCandidateScore = 100;
            if (canonicalRank.affilHits > 0) {
              bestAffilMatches = Math.max(bestAffilMatches, canonicalRank.affilHits);
            }
          }
        } else {
          const directAuthor = await fetchOpenAlexJson(
            `https://api.openalex.org/authors/${encodeURIComponent(
              topRanked.id
            )}?mailto=research@scholarlens.org`,
            3500
          );
          if (directAuthor?.id) {
            primaryOpenAlexAuthor = directAuthor;
            bestOaCandidateScore = 100;
            if (topRanked.affilHits > 0) {
              bestAffilMatches = Math.max(bestAffilMatches, topRanked.affilHits);
            }
          }
        }
        openAlexAuthorIds.splice(0, openAlexAuthorIds.length, ...verifiedIds);
      }
    } catch {
    }
  }
  if (openAlexAuthorIds.length === 0 && weakFallbackId && (affilTokens.length === 0 && (hasAnyDisambigSignal || openAlexCandidateCount <= 2) || bestAffilMatches > 0)) {
    openAlexAuthorIds.push(weakFallbackId);
    if (!primaryOpenAlexAuthor && weakFallbackAuthor) {
      primaryOpenAlexAuthor = weakFallbackAuthor;
      bestOaCandidateScore = weakFallbackScore;
    }
  }
  void weakFallbackCountryMatched;
  if (primaryOpenAlexAuthor && cleanSearchName) {
    try {
      const lki = Array.isArray(primaryOpenAlexAuthor.last_known_institutions) ? primaryOpenAlexAuthor.last_known_institutions : [];
      const matchingInst = affilTokens.length > 0 ? lki.find(
        (inst) => doesInstitutionTextStrictlyMatchKeywords(
          String(inst?.display_name || ""),
          affilTokens
        )
      ) : lki[0];
      const primaryInstId = String(matchingInst?.id || "").replace("https://openalex.org/", "").trim();
      const primaryOrcid = normalizeOrcidUrl(primaryOpenAlexAuthor?.orcid);
      if (primaryInstId) {
        const splitAuthorsData = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=display_name.search:${encodeURIComponent(
            cleanSearchName
          )},affiliations.institution.id:${encodeURIComponent(
            primaryInstId
          )}&per-page=25&select=id,display_name,orcid,works_count,cited_by_count,last_known_institutions&mailto=research@scholarlens.org`,
          3800
        );
        const sameInstIds = extractSameInstitutionAuthorIds(
          Array.isArray(splitAuthorsData?.results) ? splitAuthorsData.results : [],
          cleanSearchName,
          isSameResearcherName2,
          8,
          primaryOrcid || void 0
        );
        for (const extraId of sameInstIds) {
          if (!openAlexAuthorIds.includes(extraId) && openAlexAuthorIds.length < 8) {
            openAlexAuthorIds.push(extraId);
          }
        }
        const primaryWorks = Number(primaryOpenAlexAuthor?.works_count || 0);
        const primaryCits = Number(primaryOpenAlexAuthor?.cited_by_count || 0);
        const splitResults = Array.isArray(splitAuthorsData?.results) ? splitAuthorsData.results : [];
        const hasHigherImpactSibling = splitResults.some((cand) => {
          if (!cand?.id) return false;
          const cid = String(cand.id).replace("https://openalex.org/", "").trim();
          if (!sameInstIds.includes(cid)) return false;
          if (areOrcidsConflicting(primaryOrcid, cand?.orcid)) return false;
          return !primaryOrcid && Boolean(normalizeOrcidUrl(cand?.orcid)) || Number(cand?.cited_by_count || 0) >= Math.max(primaryCits * 3, 25) || Number(cand?.works_count || 0) >= Math.max(primaryWorks * 3, 15);
        });
        if (openAlexAuthorIds.length > 1 && (!primaryOrcid || primaryWorks <= 5 || hasHigherImpactSibling)) {
          const promotedBatch = await fetchOpenAlexJson(
            `https://api.openalex.org/authors?filter=openalex:${encodeURIComponent(
              openAlexAuthorIds.join("|")
            )}&per-page=10&mailto=research@scholarlens.org`,
            3500
          );
          const promotedList = Array.isArray(promotedBatch?.results) ? promotedBatch.results.filter(
            (c) => !areOrcidsConflicting(primaryOrcid, c?.orcid)
          ) : [];
          if (promotedList.length > 0) {
            promotedList.sort((a, b) => {
              const orcidDiff = (normalizeOrcidUrl(b?.orcid) ? 1 : 0) - (normalizeOrcidUrl(a?.orcid) ? 1 : 0);
              if (orcidDiff !== 0) return orcidDiff;
              const citDiff = Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
              if (citDiff !== 0) return citDiff;
              return Number(b?.works_count || 0) - Number(a?.works_count || 0);
            });
            if (promotedList[0]?.id) {
              primaryOpenAlexAuthor = promotedList[0];
            }
          }
        }
      }
    } catch {
    }
  }
  let rawOaWorks = [];
  if (openAlexAuthorIds.length > 0) {
    try {
      const filterIds = openAlexAuthorIds.slice(0, 8).join("|");
      const selectFields = "id,title,display_name,publication_year,type,type_crossref,doi,open_access,primary_location,authorships,cited_by_count";
      const baseRecentUrl = `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
        filterIds
      )}&sort=publication_year:desc,cited_by_count:desc&per-page=200&select=${selectFields}&mailto=research@scholarlens.org`;
      const knownOaWorksCount = openAlexAuthorIds.length === 1 ? Number(primaryOpenAlexAuthor?.works_count || 0) : 0;
      const fetchUrls = [
        `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
          filterIds
        )}&sort=cited_by_count:desc&per-page=200&page=1&select=${selectFields}&mailto=research@scholarlens.org`
      ];
      if (knownOaWorksCount === 0 || knownOaWorksCount > 200) {
        fetchUrls.push(`${baseRecentUrl}&page=1`);
      }
      if (knownOaWorksCount === 0 || knownOaWorksCount > 400) {
        fetchUrls.push(`${baseRecentUrl}&page=2`);
      }
      const pageMetaResults = await Promise.all(
        fetchUrls.map(async (url) => {
          const worksData = await fetchOpenAlexJson(url, 6500);
          return {
            results: Array.isArray(worksData?.results) ? worksData.results : [],
            count: Number(worksData?.meta?.count || 0)
          };
        })
      );
      const recent2Len = pageMetaResults[2]?.results.length || 0;
      const combinedOa = pageMetaResults.flatMap((p) => p.results);
      const seenOaWorkIdSet = /* @__PURE__ */ new Set();
      rawOaWorks = [];
      for (const w of combinedOa) {
        const wid = String(w.id || "");
        if (wid && seenOaWorkIdSet.has(wid)) continue;
        if (wid) seenOaWorkIdSet.add(wid);
        rawOaWorks.push(w);
      }
      void recent2Len;
    } catch {
      rawOaWorks = [];
    }
  }
  if ((!lockedByOrcid || !isDirectNameOrcid) && primaryOpenAlexAuthor && refKnownWorksCount > 0) {
    const refTitlesToCheck = scraped && scraped.publications.length > 0 ? scraped.publications.map((p) => ({ title: p.title, year: p.year })) : fastStoreEvidence.knownWorkTitles.map((t) => ({ title: t, year: void 0 }));
    let oaOverlapCount = 0;
    for (const rt of refTitlesToCheck) {
      if (matchGsTitleToOpenAlexWork(rt.title, rawOaWorks, rt.year)) {
        oaOverlapCount++;
      }
    }
    const oaWorksCount = Number(primaryOpenAlexAuthor.works_count || 0);
    const oaCitedCount = Number(primaryOpenAlexAuthor.cited_by_count || 0);
    const oaI10 = Number(primaryOpenAlexAuthor.summary_stats?.i10_index || 0);
    const hasZeroOverlapContradiction = refTitlesToCheck.length > 0 && oaOverlapCount === 0 && (rawOaWorks.length >= 2 || affilTokens.length > 0 && bestAffilMatches === 0 || oaWorksCount > Math.max(refKnownWorksCount * 3, 12) || refKnownCitations >= 0 && oaCitedCount > Math.max(refKnownCitations * 5, 50) || refKnownI10 >= 0 && oaI10 > Math.max(refKnownWorksCount, refKnownI10 * 3 + 2));
    const hasSevereInflationContradiction = bestAffilMatches === 0 && (oaWorksCount > Math.max(refKnownWorksCount * 5, 25) && (oaOverlapCount <= 1 || oaWorksCount > Math.max(refKnownWorksCount * 8, 40)) || refKnownI10 >= 0 && oaI10 > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3) || refKnownCitations >= 0 && oaCitedCount > Math.max(refKnownCitations * 8, 120) && oaWorksCount > Math.max(refKnownWorksCount * 3, 12));
    if (hasZeroOverlapContradiction || hasSevereInflationContradiction) {
      primaryOpenAlexAuthor = null;
      openAlexAuthorIds.length = 0;
      rawOaWorks = [];
      if (!isDirectNameOrcid) {
        orcidHint = "";
      }
    }
  }
  if ((!scraped || scraped.publications.length === 0) && rawOaWorks.length === 0) {
    try {
      const crOrcid = extractEmbeddedOrcid(String(primaryOpenAlexAuthor?.orcid || "")) || orcidHint;
      const crossrefAffilHint = String(
        scraped?.affiliation || fallbackIdentity?.affiliationHint || domainResolvedHome?.universityName || ""
      ).trim();
      const crUrl = crOrcid ? `https://api.crossref.org/works?filter=orcid:${encodeURIComponent(
        crOrcid
      )}&rows=100&mailto=research@scholarlens.org` : `https://api.crossref.org/works?query.author=${encodeURIComponent(
        cleanSearchName
      )}${crossrefAffilHint ? `&query.affiliation=${encodeURIComponent(crossrefAffilHint)}` : ""}&rows=40&mailto=research@scholarlens.org`;
      const seenFallbackKeys = /* @__PURE__ */ new Set();
      const crRes = await fetch(crUrl, {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(4800)
      });
      if (crRes.ok) {
        const crData = await crRes.json();
        const items = Array.isArray(crData?.message?.items) ? crData.message.items : [];
        for (const item of items) {
          const title = String(
            Array.isArray(item.title) ? item.title[0] : item.title || ""
          ).trim();
          if (!title) continue;
          const authors = Array.isArray(item.author) ? item.author : [];
          if (!crOrcid && !shouldKeepCrossrefFallbackWork({
            title,
            authors,
            targetName,
            isSameName: isSameResearcherName2,
            affilTokens,
            candidateTitles: disambigCandidateTitles
          })) {
            continue;
          }
          const venue = String(
            (Array.isArray(item["container-title"]) ? item["container-title"][0] : item["container-title"]) || "Academic Venue"
          ).trim();
          const yearParts = item?.published?.["date-parts"]?.[0] || item?.["published-print"]?.["date-parts"]?.[0] || item?.["published-online"]?.["date-parts"]?.[0] || [];
          const year = Number(yearParts[0]) || 2020;
          const doi = item.DOI ? String(item.DOI).trim() : void 0;
          if (doi) seenFallbackKeys.add(`doi:${doi.toLowerCase()}`);
          const normT = normalizeAsciiWords(title);
          if (normT) seenFallbackKeys.add(`title:${normT}`);
          rawOaWorks.push({
            id: doi ? `crossref:${doi}` : `crossref:${title.slice(0, 48)}`,
            title,
            display_name: title,
            publication_year: year,
            type: String(item.type || "journal-article").replace(/-/g, "_"),
            doi: doi ? `https://doi.org/${doi}` : void 0,
            open_access: { is_oa: false },
            cited_by_count: Number(item["is-referenced-by-count"]) || 0,
            primary_location: {
              source: { display_name: venue, type: "journal" },
              landing_page_url: item.URL || (doi ? `https://doi.org/${doi}` : void 0)
            },
            authorships: authors.map((au) => ({
              author_position: au?.sequence === "first" ? "first" : "middle",
              author: {
                display_name: `${au?.given || ""} ${au?.family || ""}`.trim(),
                orcid: au?.ORCID || void 0
              },
              institutions: [],
              raw_affiliation_strings: Array.isArray(au?.affiliation) ? au.affiliation.map((af) => String(af?.name || "").trim()).filter(Boolean) : []
            }))
          });
        }
      }
      if (crOrcid && rawOaWorks.length < 3) {
        try {
          const orcidWorksRes = await fetch(
            `https://pub.orcid.org/v3.0/${encodeURIComponent(crOrcid)}/works`,
            {
              headers: {
                Accept: "application/json",
                "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
              },
              signal: AbortSignal.timeout(4200)
            }
          );
          if (orcidWorksRes.ok) {
            const orcidWorksData = await orcidWorksRes.json();
            const orcidFallbackWorks = mapOrcidWorksSummaryToOpenAlexFormat(
              orcidWorksData,
              cleanSearchName || targetName,
              crOrcid,
              seenFallbackKeys,
              crossrefAffilHint
            );
            rawOaWorks.push(...orcidFallbackWorks);
          }
        } catch {
        }
      }
    } catch {
    }
  }
  const gsMatchedOaWorkByIndex = /* @__PURE__ */ new Map();
  const strictScholarOaWorks = [];
  const seenOaWorkIds = /* @__PURE__ */ new Set();
  if (scraped && scraped.publications.length > 0) {
    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      const gsPub = scraped.publications[gIdx];
      const matchedW = matchGsTitleToOpenAlexWork(
        gsPub.title,
        rawOaWorks,
        gsPub.year,
        seenOaWorkIds
      );
      if (matchedW) {
        gsMatchedOaWorkByIndex.set(gIdx, matchedW);
        const wId = String(matchedW.id || "");
        if (wId && !seenOaWorkIds.has(wId)) {
          seenOaWorkIds.add(wId);
          strictScholarOaWorks.push(matchedW);
        }
      }
    }
    const minRecentYear = (/* @__PURE__ */ new Date()).getFullYear() - 2;
    const unmatchedRecentIndices = [];
    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      if (gsMatchedOaWorkByIndex.has(gIdx)) continue;
      const gsPub = scraped.publications[gIdx];
      if ((gsPub.year || 0) >= minRecentYear && String(gsPub.title || "").trim().length >= 12) {
        unmatchedRecentIndices.push(gIdx);
        if (unmatchedRecentIndices.length >= 8) break;
      }
    }
    if (unmatchedRecentIndices.length > 0) {
      const recoveredEntries = await Promise.all(
        unmatchedRecentIndices.map(async (gIdx) => {
          const gsPub = scraped.publications[gIdx];
          try {
            const wData = await fetchOpenAlexJson(
              `https://api.openalex.org/works?search=${encodeURIComponent(
                gsPub.title
              )}&per-page=3&select=id,title,display_name,publication_year,type,type_crossref,doi,open_access,primary_location,authorships,cited_by_count&mailto=research@scholarlens.org`,
              3800
            );
            const candidates = Array.isArray(wData?.results) ? wData.results : [];
            const matched = matchGsTitleToOpenAlexWork(
              gsPub.title,
              candidates,
              gsPub.year,
              seenOaWorkIds
            );
            if (!matched) return null;
            const authorships = Array.isArray(matched.authorships) ? matched.authorships : [];
            const hasTargetAuthor = authorships.some((au) => {
              const auName = String(au?.author?.display_name || "").trim();
              const auId = String(au?.author?.id || "").replace("https://openalex.org/", "").trim();
              return auId && openAlexAuthorIds.includes(auId) || auName && isSameResearcherName2(auName, targetName);
            });
            return hasTargetAuthor ? { gIdx, matched } : null;
          } catch {
            return null;
          }
        })
      );
      for (const entry of recoveredEntries) {
        if (!entry) continue;
        gsMatchedOaWorkByIndex.set(entry.gIdx, entry.matched);
        const wId = String(entry.matched.id || "");
        if (wId && !seenOaWorkIds.has(wId)) {
          seenOaWorkIds.add(wId);
          strictScholarOaWorks.push(entry.matched);
        }
      }
    }
  }
  if (!(scraped && scraped.publications.length > 0)) {
    for (const w of rawOaWorks) {
      const wId = String(w.id || "");
      if (wId && seenOaWorkIds.has(wId)) continue;
      const wTitle = String(w.title || w.display_name || "");
      const wVenue = String(w.primary_location?.source?.display_name || "");
      const wType = String(w.type || "");
      const sType = String(w.primary_location?.source?.type || "");
      if (!shouldExcludeNonPaperRecord({
        title: wTitle,
        venue: wVenue,
        workType: wType,
        sourceType: sType,
        citations: Number(w.cited_by_count || 0),
        year: Number(w.publication_year || 0)
      })) {
        if (wId) seenOaWorkIds.add(wId);
        strictScholarOaWorks.push(w);
      }
    }
  }
  const instIdsSet = /* @__PURE__ */ new Set();
  const sourceIdsSet = /* @__PURE__ */ new Set();
  const coAuthorIdsNeedingAffil = /* @__PURE__ */ new Set();
  const coAuthorInstsFromAuthorsApi = /* @__PURE__ */ new Map();
  const coAuthorOrcidByOaId = /* @__PURE__ */ new Map();
  const oaAuthorIdHasWorkInst = /* @__PURE__ */ new Set();
  if (primaryOpenAlexAuthor?.last_known_institutions) {
    for (const inst of primaryOpenAlexAuthor.last_known_institutions) {
      if (inst?.id) {
        instIdsSet.add(String(inst.id).replace("https://openalex.org/", ""));
      }
    }
  }
  const worksSortedByCitations = [...strictScholarOaWorks].sort(
    (a, b) => (Number(b?.cited_by_count) || 0) - (Number(a?.cited_by_count) || 0)
  );
  for (const w of worksSortedByCitations) {
    const srcId = w.primary_location?.source?.id;
    const srcType = String(w.primary_location?.source?.type || "").toLowerCase();
    if (srcId && srcType !== "repository") {
      sourceIdsSet.add(String(srcId).replace("https://openalex.org/", ""));
    }
    for (const a of w.authorships || []) {
      const aId = String(a.author?.id || "").replace("https://openalex.org/", "").trim();
      const rawOrcid = a.author?.orcid ? String(a.author.orcid).replace(/^https?:\/\/orcid\.org\//i, "").trim() : "";
      if (aId && rawOrcid && !coAuthorOrcidByOaId.has(aId)) {
        coAuthorOrcidByOaId.set(aId, rawOrcid);
      }
      const insts = Array.isArray(a.institutions) ? a.institutions : [];
      for (const inst of insts) {
        if (inst?.id) {
          instIdsSet.add(String(inst.id).replace("https://openalex.org/", ""));
        }
      }
      if (insts.some((inst) => inst?.display_name)) {
        if (aId) oaAuthorIdHasWorkInst.add(aId);
      } else if (aId && /^A\d+$/i.test(aId) && !openAlexAuthorIds.includes(aId) && !(Array.isArray(a.raw_affiliation_strings) && a.raw_affiliation_strings.some((s) => String(s || "").trim()))) {
        coAuthorIdsNeedingAffil.add(aId);
      }
    }
  }
  const geoCache = /* @__PURE__ */ new Map();
  const sourceMetricsCache = /* @__PURE__ */ new Map();
  const allSourceIds = Array.from(sourceIdsSet).slice(0, 60);
  const missingCoAuthorIds = Array.from(coAuthorIdsNeedingAffil).filter((id) => !oaAuthorIdHasWorkInst.has(id)).slice(0, 36);
  const authorEnrichmentTask = (async () => {
    if (missingCoAuthorIds.length === 0) return;
    const authorBatches = [];
    for (let i = 0; i < missingCoAuthorIds.length; i += 50) {
      const chunk = missingCoAuthorIds.slice(i, i + 50);
      authorBatches.push(
        (async () => {
          try {
            const authData = await fetchOpenAlexJson(
              `https://api.openalex.org/authors?filter=openalex:${chunk.join(
                "|"
              )}&per-page=50&select=id,display_name,orcid,last_known_institutions&mailto=research@scholarlens.org`,
              4200
            );
            for (const rec of authData?.results || []) {
              const shortAId = String(rec.id || "").replace("https://openalex.org/", "").trim();
              if (!shortAId) continue;
              const rawOrcid = rec.orcid ? String(rec.orcid).replace(/^https?:\/\/orcid\.org\//i, "").trim() : "";
              if (rawOrcid && !coAuthorOrcidByOaId.has(shortAId)) {
                coAuthorOrcidByOaId.set(shortAId, rawOrcid);
              }
              const lastInsts = Array.isArray(rec.last_known_institutions) ? rec.last_known_institutions.filter((i2) => i2?.display_name) : [];
              if (lastInsts.length > 0) {
                coAuthorInstsFromAuthorsApi.set(shortAId, lastInsts);
                for (const inst of lastInsts) {
                  if (inst?.id) {
                    instIdsSet.add(
                      String(inst.id).replace("https://openalex.org/", "")
                    );
                  }
                }
              }
            }
          } catch {
          }
        })()
      );
    }
    await Promise.race([
      Promise.allSettled(authorBatches),
      new Promise((resolve) => setTimeout(resolve, 3200))
    ]);
  })();
  const sourceEnrichmentTask = (async () => {
    if (allSourceIds.length === 0) return;
    const sourceBatchPromises = [];
    for (let i = 0; i < allSourceIds.length; i += 40) {
      const chunk = allSourceIds.slice(i, i + 40);
      sourceBatchPromises.push(
        (async () => {
          try {
            const srcData = await fetchOpenAlexJson(
              `https://api.openalex.org/sources?filter=openalex:${chunk.join(
                "|"
              )}&per-page=40&select=id,display_name,type,issn_l,issn,is_in_doaj,is_core,summary_stats,works_count`,
              4500
            );
            for (const rec of srcData?.results || []) {
              const shortId = String(rec.id).replace(
                "https://openalex.org/",
                ""
              );
              const m = {
                id: shortId,
                display_name: cleanVenueName(String(rec.display_name || "")),
                type: rec.type ? String(rec.type) : void 0,
                issn_l: rec.issn_l || null,
                issns: Array.isArray(rec.issn) ? rec.issn : [],
                is_in_doaj: Boolean(rec.is_in_doaj),
                is_core: Boolean(rec.is_core),
                twoYrMeanCitedness: Number(
                  rec.summary_stats?.["2yr_mean_citedness"] || 0
                ),
                hIndex: Number(rec.summary_stats?.h_index || 0),
                worksCount: Number(rec.works_count || 0)
              };
              sourceMetricsCache.set(shortId, m);
              if (m.display_name) {
                officialSourceByNameCache.set(
                  m.display_name.toLowerCase(),
                  m
                );
              }
            }
          } catch {
          }
        })()
      );
    }
    await Promise.race([
      Promise.allSettled(sourceBatchPromises),
      new Promise((resolve) => setTimeout(resolve, 4800))
    ]);
  })();
  await Promise.all([authorEnrichmentTask, sourceEnrichmentTask]);
  const allInstIds = Array.from(instIdsSet).slice(0, 80);
  const instBatchPromises = [];
  for (let i = 0; i < allInstIds.length; i += 40) {
    const chunk = allInstIds.slice(i, i + 40);
    instBatchPromises.push(
      (async () => {
        try {
          const instData = await fetchOpenAlexJson(
            `https://api.openalex.org/institutions?filter=openalex:${chunk.join(
              "|"
            )}&per-page=40&select=id,display_name,ror,country_code,geo`,
            4e3
          );
          for (const rec of instData?.results || []) {
            const shortId = String(rec.id).replace(
              "https://openalex.org/",
              ""
            );
            geoCache.set(shortId, rec);
          }
        } catch {
        }
      })()
    );
  }
  if (instBatchPromises.length > 0) {
    await Promise.race([
      Promise.allSettled(instBatchPromises),
      new Promise((resolve) => setTimeout(resolve, 3800))
    ]);
  }
  let homeMapped;
  const rawAffil = scraped?.affiliation || "";
  const hasTrustedFallbackAffil = Boolean(
    fallbackIdentity?.affiliationHint && fallbackIdentity?.source !== "coauthor-map"
  );
  const effectiveAffilForParsing = rawAffil || (hasTrustedFallbackAffil ? String(fallbackIdentity?.affiliationHint || "") : "");
  const hintAffilForMatch = (rawAffil || fallbackIdentity?.affiliationHint || "").toLowerCase();
  const affilParts = effectiveAffilForParsing.split(/(?:,|\s+-\s+|\||&)/).map(
    (s) => s.replace(
      /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished|executive|senior|lead|principal|post-graduate|postgraduate|undergraduate|graduate|phd|doctoral|postdoc)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chairman|chair|dean|director|head|scientist)\s*(?:of\s+[A-Za-z\s]+)?\s*(?:at\s+)?/i,
      ""
    ).trim()
  ).filter(Boolean);
  const primaryUniCandidate = affilParts.find(
    (p) => /\b(?:university|universitat|universiti|universit[a-z]*|universidad|universidade|polytechnic\s+institute|polytechnic|polytechnique|institute\s+of\s+technology|hochschule)\b/i.test(
      p
    )
  );
  const secondaryInstCandidate = affilParts.find(
    (p) => /\b(?:institute|institut|college|academy|centre|center|laboratory|labs?|hospital|clinic|medical\s+school|school\s+of|mit|eth\s+zurich|epfl|kaist|cnrs|inria|cern|deepmind|meta\s+ai|google|microsoft\s+research|ibm\s+research|openai|anthropic|nvidia)\b/i.test(
      p
    ) && !/\b(?:post-graduate|postgraduate|graduate|undergraduate|department|dept)\b/i.test(
      p
    )
  );
  const currentYear = (/* @__PURE__ */ new Date()).getFullYear();
  let bdWorksCount = 0;
  const selfWorkInstVotes = /* @__PURE__ */ new Map();
  const primaryOaFullId = primaryOpenAlexAuthor?.id ? String(primaryOpenAlexAuthor.id).trim() : "";
  for (const w of strictScholarOaWorks) {
    const pubYear = Number(w.publication_year || 0);
    const hasBdAuthor = (w.authorships || []).some(
      (au) => (au.institutions || []).some(
        (ins) => String(ins.country_code || "").toUpperCase() === "BD"
      )
    );
    if (hasBdAuthor) bdWorksCount++;
    const recencyWeight = pubYear >= currentYear - 2 ? 6 : pubYear >= currentYear - 5 ? 4 : pubYear >= currentYear - 10 ? 2 : 1;
    for (const a of w.authorships || []) {
      const aId = String(a.author?.id || "").trim();
      const aName = String(a.author?.display_name || "").trim();
      const isTargetAuthorship = primaryOaFullId && aId === primaryOaFullId || aId && openAlexAuthorIds.includes(aId.replace("https://openalex.org/", "")) || aName && isSameResearcherName2(aName, cleanSearchName);
      if (!isTargetAuthorship) continue;
      for (const ins of a.institutions || []) {
        if (!ins?.display_name) continue;
        let shortId = String(ins.id || "").replace("https://openalex.org/", "").trim();
        let dispName = String(ins.display_name).trim();
        let cCode = String(ins.country_code || "").trim().toUpperCase();
        if ((shortId === "I4210135468" || dispName === "East\u2013West University") && (hasBdAuthor || effectiveCountryHint === "BD")) {
          shortId = "I885507782";
          dispName = "East West University";
          cCode = "BD";
        }
        const key = shortId || dispName.toLowerCase();
        const prev = selfWorkInstVotes.get(key);
        if (prev) {
          prev.weight += recencyWeight;
          if (pubYear > prev.latestYear) prev.latestYear = pubYear;
        } else {
          selfWorkInstVotes.set(key, {
            id: shortId,
            display_name: dispName,
            country_code: cCode,
            weight: recencyWeight,
            latestYear: pubYear
          });
        }
      }
    }
  }
  const hasBangladeshiSignal = effectiveCountryHint === "BD" || bdWorksCount >= 2 || strictScholarOaWorks.length > 0 && bdWorksCount / strictScholarOaWorks.length >= 0.35;
  const normalizeInstForHomonym = (inst) => {
    if (!inst) return inst;
    const shortId = String(inst.id || "").replace("https://openalex.org/", "").trim();
    const dispName = String(inst.display_name || "").trim();
    if (hasBangladeshiSignal && (shortId === "I4210135468" || dispName === "East\u2013West University")) {
      return {
        ...inst,
        id: "https://openalex.org/I885507782",
        display_name: "East West University",
        country_code: "BD"
      };
    }
    return inst;
  };
  const bestAffiliationHistoryInst = (() => {
    const affs = Array.isArray(primaryOpenAlexAuthor?.affiliations) ? primaryOpenAlexAuthor.affiliations : [];
    const ranked = affs.map((entry) => {
      const inst = normalizeInstForHomonym(entry?.institution);
      const years = Array.isArray(entry?.years) ? entry.years.map(Number).filter((n) => !Number.isNaN(n)) : [];
      const maxYear = years.length > 0 ? Math.max(...years) : 0;
      const cc = String(inst?.country_code || "").toUpperCase();
      const ccBoost = effectiveCountryHint && cc === effectiveCountryHint ? 5 : 0;
      return { inst, maxYear, count: years.length, ccBoost };
    }).filter((x) => Boolean(x.inst?.display_name)).sort(
      (a, b) => b.maxYear - a.maxYear || b.ccBoost - a.ccBoost || b.count - a.count
    );
    return ranked[0]?.inst || null;
  })();
  const bestWorkInferredInst = (() => {
    const sorted = [...selfWorkInstVotes.values()].sort((a, b) => {
      const aHint = effectiveCountryHint && a.country_code === effectiveCountryHint ? 1 : 0;
      const bHint = effectiveCountryHint && b.country_code === effectiveCountryHint ? 1 : 0;
      return b.weight - a.weight || b.latestYear - a.latestYear || bHint - aHint;
    });
    return sorted[0] || null;
  })();
  const GENERIC_INST_WORDS = /* @__PURE__ */ new Set([
    "university",
    "universitat",
    "universidad",
    "universiti",
    "institute",
    "college",
    "school",
    "academy",
    "centre",
    "center",
    "department",
    "faculty",
    "laboratory",
    "national",
    "state",
    "international",
    "american",
    "science",
    "technology",
    "engineering",
    "business",
    "bangladesh",
    "india",
    "united",
    "states",
    "kingdom",
    "australia",
    "canada",
    "china",
    "japan",
    "korea",
    "malaysia",
    "spain",
    "france",
    "germany"
  ]);
  const normalizedLastKnown = (Array.isArray(primaryOpenAlexAuthor?.last_known_institutions) ? primaryOpenAlexAuthor.last_known_institutions : []).map(normalizeInstForHomonym);
  let matchedInstRecord = null;
  if (normalizedLastKnown.length > 0) {
    if (hintAffilForMatch) {
      matchedInstRecord = normalizedLastKnown.find((inst) => {
        const name = String(inst?.display_name || "").toLowerCase();
        if (!name) return false;
        if (hintAffilForMatch.includes(name)) return true;
        const distinctiveTokens = name.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC_INST_WORDS.has(w));
        return distinctiveTokens.length > 0 && distinctiveTokens.every((w) => hintAffilForMatch.includes(w));
      });
    }
    if (!matchedInstRecord && !rawAffil && !primaryUniCandidate && !domainResolvedHome) {
      matchedInstRecord = effectiveCountryHint && normalizedLastKnown.find(
        (ins) => String(ins?.country_code || "").toUpperCase() === effectiveCountryHint
      ) || bestWorkInferredInst && normalizedLastKnown.find(
        (ins) => String(ins?.id || "").replace("https://openalex.org/", "") === bestWorkInferredInst.id
      ) || normalizedLastKnown[0];
    }
  }
  let orcidCurrentEmployment = null;
  const resolvedOrcidForEmp = extractEmbeddedOrcid(String(primaryOpenAlexAuthor?.orcid || "")) || orcidHint;
  if ((!rawAffil || !primaryUniCandidate && !secondaryInstCandidate && !domainResolvedHome && !matchedInstRecord) && fallbackIdentity?.source !== "registered-user" && resolvedOrcidForEmp) {
    try {
      const empRes = await fetch(
        `https://pub.orcid.org/v3.0/${resolvedOrcidForEmp}/employments`,
        {
          headers: { Accept: "application/json", "User-Agent": "ScholarLens/2.0" },
          signal: AbortSignal.timeout(2200)
        }
      );
      if (empRes.ok) {
        const empJson = await empRes.json();
        const groups = Array.isArray(empJson?.["affiliation-group"]) ? empJson["affiliation-group"] : [];
        const knownOaInstNames = (Array.isArray(primaryOpenAlexAuthor?.last_known_institutions) ? primaryOpenAlexAuthor.last_known_institutions : []).map((inst) => String(inst?.display_name || "").toLowerCase());
        const hintLowerForEmp = `${fallbackIdentity?.affiliationHint || ""} ${knownOaInstNames.join(" ")}`.toLowerCase();
        const fallbackAffilLower = (fallbackIdentity?.affiliationHint || "").toLowerCase().trim();
        const scoreActiveOrcidEmp = (s) => {
          const orgLower = String(s?.organization?.name || "").toLowerCase();
          const roleLower = String(s?.["role-title"] || "").toLowerCase();
          let score = 0;
          if (fallbackAffilLower && orgLower && (orgLower.includes(fallbackAffilLower) || fallbackAffilLower.includes(orgLower))) {
            score += 60;
          } else if (hintLowerForEmp && orgLower && (hintLowerForEmp.includes(orgLower) || orgLower.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC_INST_WORDS.has(w)).some((w) => hintLowerForEmp.includes(w)))) {
            score += 30;
          }
          if (/\b(?:visiting|adjunct|honorary|affiliate)\b/.test(
            roleLower
          )) {
            score -= 12;
          } else if (/\b(?:professor|chair|chairman|chairperson|dean|director|lecturer|provost|rector|vice\s+chancellor|fellow)\b/.test(
            roleLower
          )) {
            score += 12;
          }
          return score;
        };
        const currentEmp = groups.map((g) => g?.summaries?.[0]?.["employment-summary"]).filter((s) => s && s?.organization?.name && !s?.["end-date"]).sort(
          (a, b) => scoreActiveOrcidEmp(b) - scoreActiveOrcidEmp(a) || Number(b?.["start-date"]?.year?.value || 0) - Number(a?.["start-date"]?.year?.value || 0) || Number(b?.["start-date"]?.month?.value || 0) - Number(a?.["start-date"]?.month?.value || 0)
        )[0];
        if (currentEmp?.organization?.name) {
          orcidCurrentEmployment = {
            name: String(currentEmp.organization.name).trim(),
            countryCode: String(currentEmp.organization.address?.country || "").trim().toUpperCase()
          };
        }
      }
    } catch {
    }
  }
  const matchedInstNameLower = String(matchedInstRecord?.display_name || "").toLowerCase();
  const rawAffilLowerForSubUnit = `${rawAffil || ""} ${primaryUniCandidate || ""}`.toLowerCase();
  const matchedInstIsUnrequestedSubUnit = Boolean(
    matchedInstRecord && primaryUniCandidate && /\b(medical\s+cent(?:re|er)|hospital|clinic|dental|pharmacy|nursing|laboratory|lab|media\s+lab|press)\b/.test(
      matchedInstNameLower
    ) && !/\b(medical\s+cent(?:re|er)|hospital|clinic|dental|pharmacy|nursing|laboratory|lab|media\s+lab|press)\b/.test(
      rawAffilLowerForSubUnit
    )
  );
  if (orcidCurrentEmployment?.name) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      orcidCurrentEmployment.name,
      orcidCurrentEmployment.countryCode || effectiveCountryHint || "",
      void 0,
      geoCache,
      true
    );
  } else if (matchedInstRecord && !matchedInstIsUnrequestedSubUnit) {
    const shortId = String(matchedInstRecord.id || "").replace(
      "https://openalex.org/",
      ""
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(matchedInstRecord.display_name || effectiveAffilForParsing || "Research University"),
      String(matchedInstRecord.country_code || effectiveCountryHint || ""),
      shortId,
      geoCache,
      true
    );
  } else if (primaryUniCandidate) {
    const explicitAffilCc = inferCountryCodeFromAffiliationString(
      rawAffil || effectiveAffilForParsing
    );
    const domainMatchesPrimaryUni = Boolean(
      domainResolvedHome && areInstitutionNamesEquivalent(
        primaryUniCandidate,
        domainResolvedHome.universityName
      )
    );
    if (domainMatchesPrimaryUni && domainResolvedHome) {
      homeMapped = domainResolvedHome;
    } else {
      const domainCountryHint2 = inferCountryCodeFromEmailDomain(
        scraped?.verifiedDomain
      );
      homeMapped = await resolveInstitutionFromOfficialSources(
        primaryUniCandidate,
        explicitAffilCc || (domainResolvedHome && areInstitutionNamesEquivalent(
          primaryUniCandidate,
          domainResolvedHome.universityName
        ) ? domainResolvedHome.countryCode : !domainResolvedHome && domainCountryHint2 ? domainCountryHint2 : "") || "",
        void 0,
        geoCache,
        true
      );
    }
  } else if (domainResolvedHome) {
    homeMapped = domainResolvedHome;
  } else if (secondaryInstCandidate) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      secondaryInstCandidate,
      inferCountryCodeFromAffiliationString(rawAffil || effectiveAffilForParsing) || effectiveCountryHint || "",
      void 0,
      geoCache,
      true
    );
  } else if (bestWorkInferredInst) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      bestWorkInferredInst.display_name,
      bestWorkInferredInst.country_code || effectiveCountryHint || "",
      bestWorkInferredInst.id || void 0,
      geoCache,
      true
    );
  } else if (bestAffiliationHistoryInst) {
    const shortId = String(bestAffiliationHistoryInst.id || "").replace(
      "https://openalex.org/",
      ""
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(bestAffiliationHistoryInst.display_name),
      String(bestAffiliationHistoryInst.country_code || effectiveCountryHint || ""),
      shortId || void 0,
      geoCache,
      true
    );
  } else if (normalizedLastKnown[0]) {
    const fallbackInst = normalizedLastKnown[0];
    const shortId = String(fallbackInst.id || "").replace(
      "https://openalex.org/",
      ""
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(fallbackInst.display_name || "Research University"),
      String(fallbackInst.country_code || effectiveCountryHint || ""),
      shortId,
      geoCache,
      true
    );
  } else {
    homeMapped = await resolveInstitutionFromOfficialSources(
      effectiveAffilForParsing || "Academic Institution",
      effectiveCountryHint || "",
      void 0,
      geoCache,
      true
    );
  }
  const sidebarAuthorInstitution = /* @__PURE__ */ new Map();
  const knownByOaAuthorId = /* @__PURE__ */ new Map();
  const oaAuthorIdInstSet = /* @__PURE__ */ new Map();
  function indexSidebarAuthorKeys(rawSidebarName, mappedInst) {
    const addKey = (k) => {
      const clean = foldLatinExtendedAccents(k).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
      if (clean && !sidebarAuthorInstitution.has(clean)) {
        sidebarAuthorInstitution.set(clean, mappedInst);
      }
      const compact = clean.replace(/\s+/g, "");
      if (compact && !sidebarAuthorInstitution.has(compact)) {
        sidebarAuthorInstitution.set(compact, mappedInst);
      }
    };
    const stripped = rawSidebarName.replace(/\([^)]*\)/g, "").trim();
    addKey(stripped);
    const folded = foldLatinExtendedAccents(stripped);
    addKey(folded);
    const parts = folded.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const firstInit = parts[0][0];
      const last = parts[parts.length - 1];
      addKey(`${firstInit} ${last}`);
      if (parts.length >= 3) {
        const mid = parts[1];
        addKey(`${firstInit} ${mid}`);
        addKey(`${firstInit}${mid[0]} ${last}`);
        addKey(`${firstInit} ${mid} ${last}`);
        addKey(`${parts[0]} ${mid}`);
      }
    }
  }
  function matchAuthorToSidebar(rawAuthorName) {
    const clean = foldLatinExtendedAccents(rawAuthorName).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
    if (!clean) return null;
    if (sidebarAuthorInstitution.has(clean)) {
      return sidebarAuthorInstitution.get(clean);
    }
    const compact = clean.replace(/\s+/g, "");
    if (sidebarAuthorInstitution.has(compact)) {
      return sidebarAuthorInstitution.get(compact);
    }
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const initLast = `${parts[0][0]} ${parts[parts.length - 1]}`;
      if (sidebarAuthorInstitution.has(initLast)) {
        return sidebarAuthorInstitution.get(initLast);
      }
    }
    return null;
  }
  if (scraped?.sidebarCoAuthors && scraped.sidebarCoAuthors.length > 0) {
    await Promise.race([
      Promise.allSettled(
        scraped.sidebarCoAuthors.slice(0, 40).map(async (sAuth) => {
          if (!sAuth.affiliation && !sAuth.verifiedDomain) return;
          const cleanedAffil = (sAuth.affiliation || "").replace(
            /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished|lead|senior|principal)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chair|chairman|dean|director|head|scientist)\s*(?:and\s+head)?(?:\s+of\s+[^,|-]+)?(?:,|\s+-\s+|\||\bat\b)?\s*/i,
            ""
          ).replace(
            /^(?:ph\.?d\.?|post-?graduate|undergraduate|graduate|master'?s?|doctoral|postdoc(?:toral)?)\s+(?:researcher|student|fellow|candidate|assistant|scholar)\s*(?:,|\s+-\s+|\||\bat\b)?\s*/i,
            ""
          ).trim();
          const parts = cleanedAffil.split(/(?:,|\s+-\s+|\|)/).map(
            (p) => p.replace(
              /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chair|chairman|dean|director|head)\s*(?:of\s+[A-Za-z&\s]+)?\s*(?:at\s+)?/i,
              ""
            ).replace(
              /^(?:ph\.?d\.?|post-?graduate|undergraduate|graduate|master'?s?|doctoral|postdoc(?:toral)?)\s+(?:researcher|student|fellow|candidate|assistant|scholar)\s*(?:at\s+)?/i,
              ""
            ).trim()
          ).filter(Boolean);
          const primaryUniPart = parts.find(
            (p) => /\b(?:university|universitat|universiti|universit[a-z]*|universidad|universidade|institute of technology|polytechnic\s+institute|polytechnic|polytechnique|hochschule|uclouvain|politehnica|cnrs|inria|ifremer|csiro|cern|max planck)\b/i.test(
              p
            )
          );
          const secondaryInstPart = parts.find(
            (p) => /\b(?:institute|institut|college|academy|centre|center|laboratory|hospital|institution)\b/i.test(
              p
            ) && !/\b(?:post-graduate|postgraduate|graduate|undergraduate|department|dept)\b/i.test(
              p
            )
          );
          let mapped = null;
          if (primaryUniPart && primaryUniPart.length >= 3) {
            mapped = await resolveInstitutionFromOfficialSources(
              primaryUniPart,
              "",
              void 0,
              geoCache
            );
          } else if (sAuth.verifiedDomain) {
            mapped = await resolveInstitutionByVerifiedDomain(sAuth.verifiedDomain);
          }
          if (!mapped && secondaryInstPart && secondaryInstPart.length >= 3) {
            mapped = await resolveInstitutionFromOfficialSources(
              secondaryInstPart,
              "",
              void 0,
              geoCache
            );
          }
          if (mapped && mapped.universityId !== "unlisted") {
            indexSidebarAuthorKeys(sAuth.name, mapped);
          }
        })
      ),
      new Promise((resolve) => setTimeout(resolve, 3600))
    ]);
  }
  const knownCoAuthorByName = /* @__PURE__ */ new Map();
  const knownAbbrevEntryMap = /* @__PURE__ */ new Map();
  const knownAbbrevOwnerMap = /* @__PURE__ */ new Map();
  const ambiguousKnownAbbrev = /* @__PURE__ */ new Set();
  function resolveKnownCoAuthorStrict(rawName) {
    const clean = String(rawName || "").trim();
    if (!clean) return void 0;
    const lower = clean.toLowerCase();
    const exact = knownCoAuthorByName.get(lower);
    if (exact) return exact;
    const words = foldLatinExtendedAccents(lower).replace(/[^\p{L}\s-]/gu, " ").split(/\s+/).filter(Boolean);
    if (words.length === 2 && words[0].length === 1) {
      const abbrev = `${words[0][0]} ${words[1]}`;
      if (ambiguousKnownAbbrev.has(abbrev)) return void 0;
      const ownerName = knownAbbrevOwnerMap.get(abbrev);
      const entry = knownAbbrevEntryMap.get(abbrev);
      if (ownerName && entry && isSameResearcherName2(clean, ownerName)) {
        if (isStrictSameResearcherForAvatar(clean, ownerName)) {
          return entry;
        }
        return entry.mapped ? { mapped: entry.mapped } : void 0;
      }
    }
    return void 0;
  }
  function indexKnownCoAuthorProfile(fullName, mapped, orcid, scholarUserId) {
    const clean = fullName.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const prev = knownCoAuthorByName.get(lower);
    const mergedMapped = mapped && mapped.universityId !== "unlisted" ? mapped : prev?.mapped;
    const mergedOrcid = orcid || prev?.orcid;
    const mergedUserId = scholarUserId || prev?.scholarUserId;
    if (!mergedMapped && !mergedOrcid && !mergedUserId) return;
    const entry = {
      ...mergedMapped ? { mapped: mergedMapped } : {},
      ...mergedOrcid ? { orcid: mergedOrcid } : {},
      ...mergedUserId ? { scholarUserId: mergedUserId } : {}
    };
    knownCoAuthorByName.set(lower, entry);
    const words = foldLatinExtendedAccents(lower).replace(/[^\p{L}\s-]/gu, " ").split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      const firstInit = words[0][0];
      const last = words[words.length - 1];
      const abbrev = `${firstInit} ${last}`;
      const existingOwner = knownAbbrevOwnerMap.get(abbrev);
      if (existingOwner && existingOwner !== lower) {
        ambiguousKnownAbbrev.add(abbrev);
        knownAbbrevEntryMap.delete(abbrev);
      } else if (!ambiguousKnownAbbrev.has(abbrev)) {
        knownAbbrevOwnerMap.set(abbrev, lower);
        knownAbbrevEntryMap.set(abbrev, entry);
      }
    }
  }
  for (const w of strictScholarOaWorks) {
    const hasBangladeshiAuthor = (w.authorships || []).some(
      (au) => (au.institutions || []).some(
        (ins) => String(ins.country_code || "").toUpperCase() === "BD"
      )
    );
    for (const a of w.authorships || []) {
      const aName = String(a.author?.display_name || "").trim();
      const aId = String(a.author?.id || "").replace(
        "https://openalex.org/",
        ""
      );
      if (!aName || isSameResearcherName2(aName, targetName)) continue;
      const authorOrcid = (a.author?.orcid ? String(a.author.orcid).replace(/^https?:\/\/orcid\.org\//i, "").trim() : "") || (aId ? coAuthorOrcidByOaId.get(aId) : "") || "";
      const colMeta = lookupColleagueAvatarMeta(aName);
      for (const inst of a.institutions || []) {
        if (!inst?.display_name) continue;
        let dispName = String(inst.display_name);
        let cCode = String(inst.country_code || "");
        let shortId = String(inst.id || "").replace(
          "https://openalex.org/",
          ""
        );
        if ((dispName === "East\u2013West University" || shortId === "I4210135468") && hasBangladeshiAuthor) {
          dispName = "East West University";
          cCode = "BD";
          shortId = "I885507782";
        }
        const mapped = await resolveInstitutionFromOfficialSources(
          dispName,
          cCode,
          shortId,
          geoCache
        );
        if (mapped.universityId !== "unlisted" && aId) {
          if (!oaAuthorIdInstSet.has(aId)) {
            oaAuthorIdInstSet.set(aId, /* @__PURE__ */ new Set());
          }
          oaAuthorIdInstSet.get(aId).add(mapped.universityId);
          if (!knownByOaAuthorId.has(aId)) {
            knownByOaAuthorId.set(aId, mapped);
          }
        }
        indexKnownCoAuthorProfile(
          aName,
          mapped.universityId !== "unlisted" ? mapped : void 0,
          authorOrcid || void 0,
          colMeta?.userId
        );
      }
      if ((!Array.isArray(a.institutions) || a.institutions.length === 0) && aId && !knownByOaAuthorId.has(aId) && coAuthorInstsFromAuthorsApi.has(aId)) {
        const lastInsts = coAuthorInstsFromAuthorsApi.get(aId);
        for (const inst of lastInsts) {
          if (!inst?.display_name) continue;
          const shortId = String(inst.id || "").replace(
            "https://openalex.org/",
            ""
          );
          const mapped = await resolveInstitutionFromOfficialSources(
            String(inst.display_name),
            String(inst.country_code || ""),
            shortId,
            geoCache
          );
          if (mapped.universityId !== "unlisted") {
            knownByOaAuthorId.set(aId, mapped);
            indexKnownCoAuthorProfile(
              aName,
              mapped,
              authorOrcid || void 0,
              colMeta?.userId
            );
            break;
          }
        }
      } else if (authorOrcid || colMeta?.userId) {
        indexKnownCoAuthorProfile(
          aName,
          void 0,
          authorOrcid || void 0,
          colMeta?.userId
        );
      }
    }
  }
  async function extractOaWorkDetails(w) {
    const year = Number(w.publication_year) || 0;
    const source = w.primary_location?.source;
    const sourceId = source?.id ? String(source.id).replace("https://openalex.org/", "") : void 0;
    const venue = cleanVenueName(
      String(source?.display_name || w.type_crossref || "Academic Venue")
    );
    const sourceType = String(source?.type || "").toLowerCase();
    const workType = String(w.type || "").toLowerCase();
    const authorships = Array.isArray(w.authorships) ? w.authorships : [];
    let authorshipRole = "Co-Author";
    const selfAuthorshipIdx = authorships.findIndex((a) => {
      const aId = String(a.author?.id || "").replace(
        "https://openalex.org/",
        ""
      );
      const aName = String(a.author?.display_name || "");
      return openAlexAuthorIds.includes(aId) || isSameResearcherName2(aName, targetName);
    });
    const selfAuthorship = selfAuthorshipIdx >= 0 ? authorships[selfAuthorshipIdx] : void 0;
    if (selfAuthorship?.author_position === "first") {
      authorshipRole = "First Author";
    } else if (selfAuthorship?.is_corresponding || selfAuthorship?.author_position === "last") {
      authorshipRole = "Corresponding Author";
    }
    const hasBangladeshiAuthor = authorships.some(
      (au) => (au.institutions || []).some(
        (ins) => String(ins.country_code || "").toUpperCase() === "BD"
      )
    );
    let authorAffiliation = void 0;
    const selfRawInsts = Array.isArray(selfAuthorship?.institutions) ? selfAuthorship.institutions.filter((i) => i?.display_name) : [];
    const selfFilteredInsts = selfRawInsts.filter((inst) => {
      const dName = String(inst.display_name || "");
      if (/\bsystem$/i.test(dName) && selfRawInsts.length > 1) {
        return false;
      }
      return true;
    });
    const primarySelfInst = selfFilteredInsts[0] || selfRawInsts[0];
    if (primarySelfInst) {
      let dispName = String(primarySelfInst.display_name);
      let cCode = String(primarySelfInst.country_code || "");
      let shortId = String(primarySelfInst.id || "").replace(
        "https://openalex.org/",
        ""
      );
      if ((dispName === "East\u2013West University" || shortId === "I4210135468") && hasBangladeshiAuthor) {
        dispName = "East West University";
        cCode = "BD";
        shortId = "I885507782";
      }
      const mapped = await resolveInstitutionFromOfficialSources(
        dispName,
        cCode,
        shortId,
        geoCache
      );
      authorAffiliation = {
        name: targetName,
        ...mapped,
        isHomeInstitution: mapped.universityId === homeMapped.universityId
      };
    }
    const coAuthors = [];
    const seenAuthorInstKeys = /* @__PURE__ */ new Set();
    for (const a of authorships) {
      const aName = String(a.author?.display_name || "").trim();
      const aId = String(a.author?.id || "").replace(
        "https://openalex.org/",
        ""
      );
      if (!aName || /\b(?:university|universidad|universite|universitat|institute|society|academy|association|foundation|consortium|committee|editorial|collaboration|council|ministry|department|faculty|laboratory|hospital|publishing)\b/i.test(
        aName
      ) || aId && openAlexAuthorIds.includes(aId) || isSameResearcherName2(aName, targetName)) {
        continue;
      }
      const cleanOrcid = (a.author?.orcid ? String(a.author.orcid).replace(/^https?:\/\/orcid\.org\//i, "").trim() : "") || (aId ? coAuthorOrcidByOaId.get(aId) : "") || "";
      const rawInsts = Array.isArray(a.institutions) ? a.institutions.filter((i) => i?.display_name) : [];
      const filteredInsts = rawInsts.filter((inst) => {
        const dName = String(inst.display_name || "");
        if (/\bsystem$/i.test(dName) && rawInsts.length > 1) {
          return false;
        }
        return true;
      });
      if (filteredInsts.length > 0) {
        for (const inst of filteredInsts) {
          let dispName = String(inst.display_name);
          let cCode = String(inst.country_code || "");
          let shortId = String(inst.id || "").replace(
            "https://openalex.org/",
            ""
          );
          if ((dispName === "East\u2013West University" || shortId === "I4210135468") && hasBangladeshiAuthor) {
            dispName = "East West University";
            cCode = "BD";
            shortId = "I885507782";
          }
          const mapped = await resolveInstitutionFromOfficialSources(
            dispName,
            cCode,
            shortId,
            geoCache
          );
          const dedupKey = `${aName.toLowerCase()}::${mapped.universityId}`;
          if (seenAuthorInstKeys.has(dedupKey)) continue;
          seenAuthorInstKeys.add(dedupKey);
          const colMeta = lookupColleagueAvatarMeta(aName, mapped.countryCode);
          coAuthors.push({
            name: aName,
            ...mapped,
            isHomeInstitution: mapped.universityId === homeMapped.universityId,
            ...cleanOrcid ? { orcid: cleanOrcid } : {},
            ...colMeta?.userId ? { scholarUserId: colMeta.userId } : {}
          });
        }
      } else {
        let mapped = null;
        const rawAffilInfo = extractInstitutionFromRawAffiliations(
          a.raw_affiliation_strings,
          a.countries
        );
        if (rawAffilInfo?.institutionName) {
          const rawCacheKey = `${rawAffilInfo.institutionName.toLowerCase().trim()}::${(rawAffilInfo.countryCode || "").toUpperCase()}`;
          if (officialInstitutionGeoCache.has(rawCacheKey) || rawAffilFallbackLookups < 5) {
            if (!officialInstitutionGeoCache.has(rawCacheKey)) {
              rawAffilFallbackLookups++;
            }
            const resolvedFromRaw = await resolveInstitutionFromOfficialSources(
              rawAffilInfo.institutionName,
              rawAffilInfo.countryCode || "",
              void 0,
              geoCache
            );
            if (resolvedFromRaw.universityId !== "unlisted") {
              mapped = resolvedFromRaw;
              if (aId && !knownByOaAuthorId.has(aId)) {
                knownByOaAuthorId.set(aId, resolvedFromRaw);
              }
            }
          }
        }
        if (!mapped && aId && knownByOaAuthorId.has(aId)) {
          mapped = knownByOaAuthorId.get(aId);
        }
        if (!mapped) {
          mapped = matchAuthorToSidebar(aName);
        }
        const inferredCountryCode = rawAffilInfo?.countryCode ? rawAffilInfo.countryCode.trim().toUpperCase() : "";
        if (!mapped && inferredCountryCode && inferredCountryCode !== "UN") {
          const geo = getCountryGeoInfo(inferredCountryCode);
          if (geo) {
            mapped = {
              universityId: "unlisted",
              universityName: "Independent / Unlisted",
              city: geo.country,
              country: geo.country,
              countryCode: inferredCountryCode,
              continent: geo.continent,
              lat: geo.lat,
              lng: geo.lng
            };
          }
        }
        const dedupKey = `${aName.toLowerCase()}::${mapped?.universityId || "unlisted"}::${mapped?.countryCode || "UN"}`;
        if (seenAuthorInstKeys.has(dedupKey)) continue;
        seenAuthorInstKeys.add(dedupKey);
        const colMeta = lookupColleagueAvatarMeta(aName, mapped?.countryCode);
        if (mapped) {
          if (mapped.universityId !== "unlisted") {
            indexKnownCoAuthorProfile(
              aName,
              mapped,
              cleanOrcid || void 0,
              colMeta?.userId
            );
          }
          coAuthors.push({
            name: aName,
            ...mapped,
            isHomeInstitution: mapped.universityId !== "unlisted" && mapped.universityId === homeMapped.universityId,
            ...cleanOrcid ? { orcid: cleanOrcid } : {},
            ...colMeta?.userId ? { scholarUserId: colMeta.userId } : {}
          });
        } else {
          coAuthors.push({
            name: aName,
            universityId: "unlisted",
            universityName: "Independent / Unlisted",
            city: "Unlisted",
            country: "Unlisted",
            countryCode: "UN",
            continent: "Asia",
            lat: 0,
            lng: 0,
            isHomeInstitution: false,
            ...cleanOrcid ? { orcid: cleanOrcid } : {},
            ...colMeta?.userId ? { scholarUserId: colMeta.userId } : {}
          });
        }
      }
    }
    const rawLanding = w.primary_location?.landing_page_url ? String(w.primary_location.landing_page_url) : void 0;
    const cleanDoi = w.doi ? String(w.doi).replace("https://doi.org/", "") : void 0;
    return {
      venue,
      sourceId,
      sourceType,
      workType,
      authorshipRole,
      openAccess: Boolean(w.open_access?.is_oa),
      doi: cleanDoi,
      landingPageUrl: (cleanDoi ? `https://doi.org/${cleanDoi}` : void 0) || rawLanding,
      year,
      coAuthors,
      authorAffiliation,
      ...selfAuthorshipIdx >= 0 ? { authorPosition: selfAuthorshipIdx } : {}
    };
  }
  function parseScholarCoAuthors(authorsText) {
    const rawAuthorParts = authorsText.split(",").map((s) => s.trim()).filter((s) => s && s !== "..." && !isSameResearcherName2(s, targetName));
    const coAuthors = [];
    const seenCoAuthorNames = /* @__PURE__ */ new Set();
    for (const rawAuth of rawAuthorParts) {
      const lower = rawAuth.toLowerCase().trim();
      if (seenCoAuthorNames.has(lower)) continue;
      seenCoAuthorNames.add(lower);
      const knownEntry = resolveKnownCoAuthorStrict(rawAuth);
      const matchedInst = matchAuthorToSidebar(rawAuth) || knownEntry?.mapped;
      const colMeta = lookupColleagueAvatarMeta(
        rawAuth,
        matchedInst?.countryCode || homeMapped.countryCode
      );
      const resolvedUserId = colMeta?.userId || knownEntry?.scholarUserId;
      const resolvedOrcid = knownEntry?.orcid;
      if (matchedInst) {
        coAuthors.push({
          name: rawAuth,
          ...matchedInst,
          isHomeInstitution: matchedInst.universityId === homeMapped.universityId,
          ...resolvedOrcid ? { orcid: resolvedOrcid } : {},
          ...resolvedUserId ? { scholarUserId: resolvedUserId } : {}
        });
      } else {
        coAuthors.push({
          name: rawAuth,
          universityId: "unlisted",
          universityName: "Independent / Unlisted",
          city: "Unlisted",
          country: "Unlisted",
          countryCode: "UN",
          continent: "Asia",
          lat: 0,
          lng: 0,
          isHomeInstitution: false,
          ...resolvedOrcid ? { orcid: resolvedOrcid } : {},
          ...resolvedUserId ? { scholarUserId: resolvedUserId } : {}
        });
      }
    }
    return coAuthors;
  }
  const finalPublications = [];
  const normalizeTitleDedup = (t) => normalizeUnicodeTitleKey(t) || t.toLowerCase().trim();
  const publishedTitleKeys = /* @__PURE__ */ new Set();
  const consumedOaWorks = /* @__PURE__ */ new Set();
  let rawAffilFallbackLookups = 0;
  async function prewarmOpenAlexWorksVenuesAndAffils(works) {
    const venuesToWarm = /* @__PURE__ */ new Set();
    const affilsToWarm = /* @__PURE__ */ new Map();
    for (const w of works) {
      const src = w.primary_location?.source;
      const srcId = src?.id ? String(src.id).replace("https://openalex.org/", "") : "";
      const rawVenue = cleanVenueName(
        String(
          src?.display_name || w.primary_location?.raw_source_name || w.biblio?.container_title || ""
        )
      );
      if (venuesToWarm.size < 20 && rawVenue && rawVenue !== "Academic Venue" && (!srcId || !sourceMetricsCache.has(srcId)) && !officialSourceByNameCache.has(rawVenue.toLowerCase())) {
        const wType = classifyPublicationType(
          String(src?.type || ""),
          String(w.type || ""),
          rawVenue,
          String(w.title || "")
        );
        if (wType === "Journal" || wType === "Review") {
          venuesToWarm.add(rawVenue);
        }
      }
      if (affilsToWarm.size < 24) {
        for (const a of w.authorships || []) {
          if (affilsToWarm.size >= 24) break;
          if (Array.isArray(a.institutions) && a.institutions.length > 0) {
            continue;
          }
          const rawAffilInfo = extractInstitutionFromRawAffiliations(
            a.raw_affiliation_strings,
            a.countries
          );
          if (rawAffilInfo?.institutionName) {
            const cCode = (rawAffilInfo.countryCode || "").toUpperCase();
            const key = `${rawAffilInfo.institutionName.toLowerCase().trim()}::${cCode}`;
            if (!officialInstitutionGeoCache.has(key) && !affilsToWarm.has(key)) {
              affilsToWarm.set(key, {
                name: rawAffilInfo.institutionName,
                countryCode: cCode
              });
            }
          }
        }
      }
      if (venuesToWarm.size >= 20 && affilsToWarm.size >= 24) break;
    }
    const warmTasks = [
      ...Array.from(venuesToWarm).map(
        (v) => resolveOfficialJournalMetricsByVenue(v).catch(() => void 0)
      ),
      ...Array.from(affilsToWarm.values()).map(
        (a) => resolveInstitutionFromOfficialSources(
          a.name,
          a.countryCode,
          void 0,
          geoCache
        ).catch(() => void 0)
      )
    ];
    if (warmTasks.length > 0) {
      await Promise.race([
        Promise.allSettled(warmTasks),
        new Promise((resolve) => setTimeout(resolve, 2e3))
      ]);
    }
  }
  async function appendOpenAlexWorkAsPublication(w, idx) {
    const title = String(
      w.title || w.display_name || `Publication #${idx + 1}`
    ).trim();
    const titleKey = normalizeTitleDedup(title);
    if (!title || titleKey && publishedTitleKeys.has(titleKey)) return;
    const oaDetails = await extractOaWorkDetails(w);
    const citations = Number(w.cited_by_count) || 0;
    if (shouldExcludeNonPaperRecord({
      title,
      venue: oaDetails.venue,
      workType: oaDetails.workType,
      sourceType: oaDetails.sourceType,
      citations,
      year: oaDetails.year
    })) {
      return;
    }
    const type = classifyPublicationType(
      oaDetails.sourceType,
      oaDetails.workType,
      oaDetails.venue,
      title
    );
    let srcMetrics = (oaDetails.sourceId ? sourceMetricsCache.get(oaDetails.sourceId) : void 0) || (oaDetails.venue !== "Academic Venue" ? officialSourceByNameCache.get(oaDetails.venue.toLowerCase()) : void 0);
    if (!srcMetrics && oaDetails.venue && oaDetails.venue !== "Academic Venue" && (type === "Journal" || type === "Review")) {
      srcMetrics = await resolveOfficialJournalMetricsByVenue(oaDetails.venue) || void 0;
      if (srcMetrics) {
        if (oaDetails.sourceId) {
          sourceMetricsCache.set(oaDetails.sourceId, srcMetrics);
        }
        if (oaDetails.venue) {
          officialSourceByNameCache.set(oaDetails.venue.toLowerCase(), srcMetrics);
        }
      }
    }
    const quartile = classifyQuartileFromOfficialMetrics(
      type,
      oaDetails.venue,
      srcMetrics
    );
    const paperUrl = oaDetails.landingPageUrl || `https://scholar.google.com/scholar?q=${encodeURIComponent(title)}`;
    if (titleKey) publishedTitleKeys.add(titleKey);
    finalPublications.push({
      id: String(w.id || `oa-${idx}`).replace("https://openalex.org/", ""),
      title,
      year: oaDetails.year || 0,
      citations,
      venue: oaDetails.venue,
      quartile,
      type,
      authorshipRole: oaDetails.authorshipRole,
      openAccess: oaDetails.openAccess,
      doi: oaDetails.doi,
      url: paperUrl,
      coAuthors: oaDetails.coAuthors,
      authorAffiliation: oaDetails.authorAffiliation,
      ...typeof oaDetails.authorPosition === "number" ? { authorPosition: oaDetails.authorPosition } : {},
      impactFactor: quartile !== "Unranked" ? getJournalImpactFactor(
        oaDetails.venue,
        type,
        srcMetrics?.twoYrMeanCitedness
      ) : void 0
    });
  }
  if (scraped && scraped.publications.length > 0) {
    const crossrefByGsIndex = /* @__PURE__ */ new Map();
    const gsDetailByGsIndex = /* @__PURE__ */ new Map();
    const unmatchedIndices = scraped.publications.map((pub, idx) => {
      const isTruncatedAuthors = pub.authorsText.includes("...") || pub.authorsText.includes("\u2026");
      const isMissingOrTruncVenue = !pub.venueText || pub.venueText === "Academic Venue" || pub.venueText.endsWith("...") || pub.venueText.endsWith("\u2026");
      return {
        idx,
        pub,
        priority: (isTruncatedAuthors ? 1e3 : 0) + (isMissingOrTruncVenue ? 500 : 0) + Math.min(400, pub.citations)
      };
    }).filter((x) => !gsMatchedOaWorkByIndex.has(x.idx)).sort((a, b) => b.priority - a.priority || b.pub.year - a.pub.year);
    const crossrefCandidates = unmatchedIndices.slice(0, 36);
    if (crossrefCandidates.length > 0) {
      const crQueue = [...crossrefCandidates];
      const crConcurrency = 6;
      const crDeadline = Date.now() + 6200;
      await Promise.all(
        Array.from({ length: Math.min(crConcurrency, crQueue.length) }, async () => {
          while (crQueue.length > 0 && Date.now() < crDeadline) {
            const item = crQueue.shift();
            if (!item) break;
            const cr = await queryCrossrefWorkByTitle(
              item.pub.title,
              targetName,
              item.pub.year
            );
            if (cr) {
              crossrefByGsIndex.set(item.idx, cr);
            }
          }
        })
      );
    }
    const doiLookupEntries = [...crossrefByGsIndex.entries()].filter(([, cr]) => Boolean(cr.doi)).slice(0, 28);
    if (doiLookupEntries.length > 0) {
      const doiQueue = [...doiLookupEntries];
      const doiDeadline = Date.now() + 4500;
      const doiWorkers = 6;
      await Promise.all(
        Array.from({ length: Math.min(doiWorkers, doiQueue.length) }, async () => {
          while (doiQueue.length > 0 && Date.now() < doiDeadline) {
            const entry = doiQueue.shift();
            if (!entry) break;
            const [gIdx, cr] = entry;
            if (!cr.doi) continue;
            const oaWork = await fetchOpenAlexJson(
              `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(
                cr.doi
              )}`,
              2400
            );
            if (oaWork?.id && Array.isArray(oaWork.authorships) && oaWork.authorships.length > 0) {
              gsMatchedOaWorkByIndex.set(gIdx, oaWork);
              const srcId = oaWork.primary_location?.source?.id ? String(oaWork.primary_location.source.id).replace(
                "https://openalex.org/",
                ""
              ) : "";
              const srcIssns = Array.isArray(oaWork.primary_location?.source?.issn) ? oaWork.primary_location.source.issn : cr.issns || [];
              const srcName = cleanVenueName(
                String(oaWork.primary_location?.source?.display_name || cr.venue || "")
              );
              const scimagoHit = scimagoSjrIndex.lookup({
                venue: srcName,
                issns: srcIssns
              });
              if (srcId && scimagoHit && !sourceMetricsCache.has(srcId)) {
                sourceMetricsCache.set(srcId, {
                  id: srcId,
                  display_name: scimagoHit.title,
                  type: scimagoHit.type,
                  issn_l: scimagoHit.issns[0] || srcIssns[0] || null,
                  issns: scimagoHit.issns.length > 0 ? scimagoHit.issns : srcIssns,
                  is_in_doaj: Boolean(oaWork.primary_location?.source?.is_in_doaj),
                  is_core: true,
                  twoYrMeanCitedness: scimagoHit.cites2yr,
                  hIndex: scimagoHit.hIndex,
                  worksCount: 0,
                  scimagoQuartile: scimagoHit.quartile,
                  scimagoType: scimagoHit.type,
                  scimagoSjr: scimagoHit.sjr
                });
              }
            }
          }
        })
      );
    }
    const stillTruncated = scraped.publications.length < 100 && !scholarDirectController.isBlocked() && scholarDirectController.getCurrentDelayMs() <= 2e3 ? unmatchedIndices.filter((x) => {
      if (gsMatchedOaWorkByIndex.has(x.idx)) return false;
      const cr = crossrefByGsIndex.get(x.idx);
      if (cr?.authors && cr.authors.length > 0 && cr.venue) return false;
      const hasTruncAuthors = x.pub.authorsText.includes("...") || x.pub.authorsText.includes("\u2026");
      const hasMissingVenue = !x.pub.venueText || x.pub.venueText === "Academic Venue" || x.pub.venueText.endsWith("...") || x.pub.venueText.endsWith("\u2026");
      return Boolean(x.pub.scholarUrl) && (hasTruncAuthors || hasMissingVenue);
    }).slice(0, 3) : [];
    if (stillTruncated.length > 0) {
      const gsDetailDeadline = Date.now() + 4500;
      for (const item of stillTruncated) {
        if (Date.now() >= gsDetailDeadline || scholarDirectController.isBlocked()) break;
        if (!item.pub.scholarUrl) continue;
        const detail = await fetchScholarCitationDetail(item.pub.scholarUrl);
        if (detail) {
          gsDetailByGsIndex.set(item.idx, detail);
        }
      }
    }
    const candidateVenues = /* @__PURE__ */ new Map();
    const gsIndicesByCitations = scraped.publications.map((pub, idx) => ({ idx, citations: pub.citations })).sort((a, b) => b.citations - a.citations);
    for (const { idx: gIdx } of gsIndicesByCitations) {
      const gsPub = scraped.publications[gIdx];
      const matchedOa = gsMatchedOaWorkByIndex.get(gIdx);
      const cr = crossrefByGsIndex.get(gIdx);
      const detail = gsDetailByGsIndex.get(gIdx);
      const oaSrc = matchedOa?.primary_location?.source;
      const oaSrcId = oaSrc?.id ? String(oaSrc.id).replace("https://openalex.org/", "") : "";
      if (oaSrcId && sourceMetricsCache.has(oaSrcId)) continue;
      const oaSrcName = oaSrc?.display_name && String(oaSrc?.type || "").toLowerCase() !== "repository" ? cleanVenueName(String(oaSrc.display_name)) : "";
      const v = oaSrcName || cr?.venue || detail?.venue || cleanVenueName(gsPub.venueText || "");
      const t = classifyPublicationType(
        String(oaSrc?.type || "").toLowerCase(),
        String(matchedOa?.type || cr?.workType || "").toLowerCase(),
        v,
        gsPub.title
      );
      const issnHint = oaSrc?.issn_l || oaSrc?.issn?.[0] || cr?.issn;
      if ((t === "Journal" || t === "Review") && v && v !== "Academic Venue" && !scimagoSjrIndex.lookup({ venue: v, issns: issnHint ? [issnHint] : void 0 }) && !officialSourceByNameCache.has(v.toLowerCase())) {
        if (!candidateVenues.has(v)) {
          candidateVenues.set(v, issnHint);
        }
        if (candidateVenues.size >= 28) break;
      }
    }
    if (candidateVenues.size > 0) {
      await Promise.race([
        Promise.allSettled(
          Array.from(candidateVenues.entries()).map(
            ([v, issnHint]) => resolveOfficialJournalMetricsByVenue(v, issnHint).catch(() => void 0)
          )
        ),
        new Promise((resolve) => setTimeout(resolve, 3500))
      ]);
    }
    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      const gsPub = scraped.publications[gIdx];
      const matchedOaWork = gsMatchedOaWorkByIndex.get(gIdx);
      const crossref = crossrefByGsIndex.get(gIdx) || null;
      const gsDetail = gsDetailByGsIndex.get(gIdx) || null;
      if (matchedOaWork) {
        consumedOaWorks.add(matchedOaWork);
        const oaDetails = await extractOaWorkDetails(matchedOaWork);
        const oaVenueIsRepo = oaDetails.sourceType === "repository" || /\b(?:arxiv|biorxiv|medrxiv|hal\s|pubmed\s+central|europe\s+pmc|citeseerx|zenodo)\b/i.test(
          oaDetails.venue || ""
        );
        const cleanGsVenue = cleanVenueName(
          gsDetail?.venue || crossref?.venue || gsPub.venueText || ""
        );
        const venue = cleanVenueName(
          !oaVenueIsRepo && oaDetails.venue && oaDetails.venue !== "Academic Venue" ? oaDetails.venue : cleanGsVenue && cleanGsVenue !== "Academic Venue" && !cleanGsVenue.endsWith("...") ? cleanGsVenue : oaDetails.venue || cleanGsVenue || "Academic Venue"
        );
        const year = gsPub.year || oaDetails.year || crossref?.year || gsDetail?.year || 0;
        const citations = gsPub.citations;
        if (shouldExcludeNonPaperRecord({
          title: gsPub.title,
          venue,
          workType: oaDetails.workType,
          sourceType: oaDetails.sourceType,
          citations,
          year,
          fromGoogleScholar: true
        })) {
          continue;
        }
        const oaSourceIssns = [];
        if (matchedOaWork.primary_location?.source?.issn_l) {
          oaSourceIssns.push(String(matchedOaWork.primary_location.source.issn_l));
        }
        if (Array.isArray(matchedOaWork.primary_location?.source?.issn)) {
          oaSourceIssns.push(
            ...matchedOaWork.primary_location.source.issn.map((x) => String(x))
          );
        }
        if (crossref?.issns) oaSourceIssns.push(...crossref.issns);
        const scimagoDirect = scimagoSjrIndex.lookup({
          venue,
          issns: oaSourceIssns
        });
        const cachedSrcMetrics = (oaDetails.sourceId ? sourceMetricsCache.get(oaDetails.sourceId) : void 0) || officialSourceByNameCache.get(venue.toLowerCase());
        const srcMetrics = scimagoDirect ? {
          ...cachedSrcMetrics || {
            id: oaDetails.sourceId || `SCIMAGO:${scimagoDirect.issns[0] || venue}`,
            display_name: scimagoDirect.title,
            worksCount: 0
          },
          type: scimagoDirect.type,
          issn_l: scimagoDirect.issns[0] || cachedSrcMetrics?.issn_l || null,
          issns: scimagoDirect.issns.length > 0 ? scimagoDirect.issns : cachedSrcMetrics?.issns || oaSourceIssns,
          is_core: true,
          twoYrMeanCitedness: scimagoDirect.cites2yr,
          hIndex: scimagoDirect.hIndex,
          scimagoQuartile: scimagoDirect.quartile,
          scimagoType: scimagoDirect.type,
          scimagoSjr: scimagoDirect.sjr
        } : cachedSrcMetrics;
        const effectiveSourceType = oaVenueIsRepo ? "" : oaDetails.sourceType;
        const type = classifyPublicationType(
          effectiveSourceType,
          oaDetails.workType,
          venue,
          gsPub.title
        );
        const quartile = classifyQuartileFromOfficialMetrics(
          type,
          venue,
          srcMetrics
        );
        const effectiveCoAuthors = oaDetails.coAuthors.length > 0 ? oaDetails.coAuthors : parseScholarCoAuthors(gsDetail?.authorsText || gsPub.authorsText);
        const paperUrl = oaDetails.landingPageUrl || crossref?.url || gsPub.scholarUrl || `https://scholar.google.com/scholar?q=${encodeURIComponent(
          gsPub.title
        )}`;
        const gsKey = normalizeTitleDedup(gsPub.title);
        if (gsKey) publishedTitleKeys.add(gsKey);
        finalPublications.push({
          id: `gs-${gIdx}`,
          title: gsPub.title,
          year,
          citations,
          venue,
          quartile,
          type,
          authorshipRole: oaDetails.authorshipRole,
          openAccess: oaDetails.openAccess,
          doi: oaDetails.doi || crossref?.doi,
          url: paperUrl,
          coAuthors: effectiveCoAuthors,
          authorAffiliation: oaDetails.authorAffiliation,
          ...typeof oaDetails.authorPosition === "number" ? { authorPosition: oaDetails.authorPosition } : {},
          impactFactor: quartile !== "Unranked" ? getJournalImpactFactor(
            venue,
            type,
            srcMetrics?.twoYrMeanCitedness
          ) : void 0
        });
      } else {
        const cleanVenue = cleanVenueName(
          crossref?.venue || gsDetail?.venue || gsPub.venueText || "Academic Venue"
        );
        if (shouldExcludeNonPaperRecord({
          title: gsPub.title,
          venue: cleanVenue,
          workType: crossref?.workType,
          citations: gsPub.citations,
          year: gsPub.year || crossref?.year || gsDetail?.year || 0,
          fromGoogleScholar: true
        })) {
          continue;
        }
        let coAuthors;
        let authorshipRole = detectFirstAuthorFromGsText(
          gsDetail?.authorsText || gsPub.authorsText,
          targetName,
          isSameResearcherName2
        );
        let authorPosition = void 0;
        if (crossref?.authors && crossref.authors.length > 0) {
          const crSelfIdx = crossref.authors.findIndex(
            (a) => Boolean(a?.name && isSameResearcherName2(a.name, targetName))
          );
          if (crSelfIdx >= 0) {
            authorPosition = crSelfIdx;
          }
          if (isSameResearcherName2(crossref.authors[0].name, targetName)) {
            authorshipRole = "First Author";
          }
          coAuthors = [];
          const seenCrNames = /* @__PURE__ */ new Set();
          for (const crAuth of crossref.authors) {
            if (!crAuth.name || isSameResearcherName2(crAuth.name, targetName)) {
              continue;
            }
            const lower = crAuth.name.toLowerCase().trim();
            if (seenCrNames.has(lower)) continue;
            seenCrNames.add(lower);
            const knownEntry = resolveKnownCoAuthorStrict(crAuth.name);
            let matchedInst = matchAuthorToSidebar(crAuth.name) || knownEntry?.mapped;
            if (!matchedInst && crAuth.affiliations.length > 0) {
              const rawAffInfo = extractInstitutionFromRawAffiliations(
                crAuth.affiliations,
                void 0
              );
              if (rawAffInfo?.institutionName && rawAffilFallbackLookups < 10) {
                rawAffilFallbackLookups++;
                const resolved = await resolveInstitutionFromOfficialSources(
                  rawAffInfo.institutionName,
                  rawAffInfo.countryCode || "",
                  void 0,
                  geoCache
                );
                if (resolved.universityId !== "unlisted") {
                  matchedInst = resolved;
                }
              }
            }
            const colMeta = lookupColleagueAvatarMeta(
              crAuth.name,
              matchedInst?.countryCode || homeMapped.countryCode
            );
            const resolvedUserId = colMeta?.userId || knownEntry?.scholarUserId;
            const resolvedOrcid = crAuth.orcid || knownEntry?.orcid;
            if (matchedInst) {
              coAuthors.push({
                name: crAuth.name,
                ...matchedInst,
                isHomeInstitution: matchedInst.universityId === homeMapped.universityId,
                ...resolvedOrcid ? { orcid: resolvedOrcid } : {},
                ...resolvedUserId ? { scholarUserId: resolvedUserId } : {}
              });
            } else {
              coAuthors.push({
                name: crAuth.name,
                universityId: "unlisted",
                universityName: "Independent / Unlisted",
                city: "Unlisted",
                country: "Unlisted",
                countryCode: "UN",
                continent: "Asia",
                lat: 0,
                lng: 0,
                isHomeInstitution: false,
                ...resolvedOrcid ? { orcid: resolvedOrcid } : {},
                ...resolvedUserId ? { scholarUserId: resolvedUserId } : {}
              });
            }
          }
        } else {
          const rawAuthorParts = (gsDetail?.authorsText || gsPub.authorsText || "").split(",").map((s) => s.trim()).filter((s) => s && s !== "...");
          const gsSelfIdx = rawAuthorParts.findIndex(
            (s) => isSameResearcherName2(s, targetName)
          );
          if (gsSelfIdx >= 0) {
            authorPosition = gsSelfIdx;
          }
          coAuthors = parseScholarCoAuthors(
            gsDetail?.authorsText || gsPub.authorsText
          );
        }
        const type = classifyPublicationType(
          "",
          crossref?.workType || "",
          cleanVenue,
          gsPub.title
        );
        const scimagoDirect = scimagoSjrIndex.lookup({
          venue: cleanVenue,
          issns: crossref?.issns || (crossref?.issn ? [crossref.issn] : void 0)
        });
        const srcMetrics = scimagoDirect ? {
          id: scimagoDirect.issns[0] ? `SCIMAGO:${scimagoDirect.issns[0]}` : `SCIMAGO:${cleanVenue.toLowerCase()}`,
          display_name: scimagoDirect.title,
          type: scimagoDirect.type,
          issn_l: scimagoDirect.issns[0] || crossref?.issn || null,
          issns: scimagoDirect.issns.length > 0 ? scimagoDirect.issns : crossref?.issns || [],
          is_in_doaj: false,
          is_core: true,
          twoYrMeanCitedness: scimagoDirect.cites2yr,
          hIndex: scimagoDirect.hIndex,
          worksCount: 0,
          scimagoQuartile: scimagoDirect.quartile,
          scimagoType: scimagoDirect.type,
          scimagoSjr: scimagoDirect.sjr
        } : officialSourceByNameCache.get(cleanVenue.toLowerCase());
        const quartile = classifyQuartileFromOfficialMetrics(
          type,
          cleanVenue,
          srcMetrics
        );
        const paperUrl = crossref?.url || gsPub.scholarUrl || `https://scholar.google.com/scholar?q=${encodeURIComponent(
          gsPub.title
        )}`;
        const gsKey = normalizeTitleDedup(gsPub.title);
        if (gsKey) publishedTitleKeys.add(gsKey);
        finalPublications.push({
          id: `gs-${gIdx}`,
          title: gsPub.title,
          year: gsPub.year || crossref?.year || gsDetail?.year || 0,
          citations: gsPub.citations,
          venue: cleanVenue,
          quartile,
          type,
          authorshipRole,
          openAccess: Boolean(srcMetrics?.is_in_doaj),
          doi: crossref?.doi,
          url: paperUrl,
          coAuthors,
          ...typeof authorPosition === "number" ? { authorPosition } : {},
          impactFactor: quartile !== "Unranked" ? getJournalImpactFactor(
            cleanVenue,
            type,
            srcMetrics?.twoYrMeanCitedness
          ) : void 0
        });
      }
    }
  } else {
    await prewarmOpenAlexWorksVenuesAndAffils(strictScholarOaWorks);
    for (let idx = 0; idx < strictScholarOaWorks.length; idx++) {
      await appendOpenAlexWorkAsPublication(strictScholarOaWorks[idx], idx);
    }
    const effectiveLookupId = cleanScholarId || userIdInput || effectiveUserId;
    const storeDigest2 = bundledMirrorDigests[effectiveLookupId] || (effectiveLookupId ? bundledMirrorDigests[`scholar-${effectiveLookupId}`] : void 0);
    const digestName = String(
      storeDigest2?.name || storeDigest2?.authorName || ""
    ).trim();
    const isStoreDigestMatching = digestName && targetName ? isSameResearcherName2(digestName, targetName) : true;
    const verifiedSnapForId = cleanScholarId ? verifiedSnapshot[cleanScholarId]?.profile || verifiedSnapshot[cleanScholarId] : void 0;
    const isVerifiedSnapMatching = verifiedSnapForId?.name && targetName ? isSameResearcherName2(verifiedSnapForId.name, targetName) : Boolean(verifiedSnapForId?.publications?.length);
    const verifiedSnapWorks = isVerifiedSnapMatching && Array.isArray(verifiedSnapForId?.publications) ? verifiedSnapForId.publications : [];
    const candidateStoreWorks = verifiedSnapWorks.length > 0 ? verifiedSnapWorks : (isStoreDigestMatching ? storeDigest2?.works : []) || [];
    for (let sIdx = 0; sIdx < candidateStoreWorks.length; sIdx++) {
      const sw = candidateStoreWorks[sIdx];
      const sTitle = String(sw.title || "").trim();
      const sKey = normalizeTitleDedup(sTitle);
      if (sKey && !publishedTitleKeys.has(sKey)) {
        publishedTitleKeys.add(sKey);
        const sVenue = cleanVenueName(sw.venue || "Academic Venue");
        const sType = sw.type || "Journal";
        const sQuartile = sw.quartile || classifyQuartileFromOfficialMetrics(sType, sVenue, void 0);
        finalPublications.push({
          id: String(sw.id || `verified-${sIdx}`),
          title: sTitle,
          year: Number(sw.year) || 0,
          citations: Number(sw.citations) || 0,
          venue: sVenue,
          quartile: sQuartile,
          type: sType,
          authorshipRole: sw.authorshipRole || (Array.isArray(sw.coAuthorNames) && sw.coAuthorNames[0] && isSameResearcherName2(sw.coAuthorNames[0], targetName) ? "First Author" : "Co-Author"),
          openAccess: Boolean(sw.openAccess),
          doi: sw.doi,
          url: sw.url || (sw.doi ? `https://doi.org/${sw.doi}` : void 0),
          coAuthors: Array.isArray(sw.coAuthors) ? sw.coAuthors : Array.isArray(sw.coAuthorNames) ? sw.coAuthorNames.map((n) => ({ name: n, universityName: "Independent / Unlisted", country: "Unlisted" })) : [],
          authorAffiliation: sw.authorAffiliation,
          ...typeof sw.authorPosition === "number" ? { authorPosition: sw.authorPosition } : {},
          impactFactor: typeof sw.impactFactor === "number" ? sw.impactFactor : getJournalImpactFactor(sVenue, sType, void 0)
        });
      }
    }
  }
  if (finalPublications.length === 0) {
    return null;
  }
  finalPublications.sort(
    (a, b) => b.citations - a.citations || b.year - a.year
  );
  const orcidRaw = primaryOpenAlexAuthor?.orcid ? String(primaryOpenAlexAuthor.orcid).replace("https://orcid.org/", "") : orcidHint || void 0;
  const openAlexTopics = Array.isArray(primaryOpenAlexAuthor?.topics) ? primaryOpenAlexAuthor.topics.slice(0, 4).map((t) => String(t.display_name)) : [];
  let finalOfficialMetrics = scraped?.officialMetrics;
  const storeDigest = bundledMirrorDigests[cleanScholarId] || (cleanScholarId ? bundledMirrorDigests[`scholar-${cleanScholarId}`] : void 0);
  const digestNameForMetrics = String(
    storeDigest?.name || storeDigest?.authorName || ""
  ).trim();
  const isStoreDigestMatchingForMetrics = Boolean(
    storeDigest && (!digestNameForMetrics || !targetName || isSameResearcherName2(digestNameForMetrics, targetName))
  );
  const verifiedSnapProfile = cleanScholarId ? verifiedSnapshot[cleanScholarId]?.profile || verifiedSnapshot[cleanScholarId] : void 0;
  const hasVerifiedSnapMetrics = Boolean(
    verifiedSnapProfile?.officialMetrics && (!verifiedSnapProfile.name || !targetName || isSameResearcherName2(verifiedSnapProfile.name, targetName))
  );
  const verifiedStoreFields = (verifiedSnapProfile?.fields && Array.isArray(verifiedSnapProfile.fields) && verifiedSnapProfile.fields.length > 0 ? verifiedSnapProfile.fields : void 0) || (fallbackIdentity?.fields && Array.isArray(fallbackIdentity.fields) && fallbackIdentity.fields.length > 0 ? fallbackIdentity.fields : void 0) || (storeDigest?.fields && Array.isArray(storeDigest.fields) && storeDigest.fields.length > 0 ? storeDigest.fields : void 0);
  const oaCitByYr = {};
  if (Array.isArray(primaryOpenAlexAuthor?.counts_by_year)) {
    for (const row of primaryOpenAlexAuthor.counts_by_year) {
      const y = Number(row?.year);
      const c = Number(row?.cited_by_count || 0);
      if (y >= 1980 && c >= 0) {
        oaCitByYr[y] = c;
      }
    }
  }
  if (scraped?.officialMetrics) {
    finalOfficialMetrics = {
      totalCitations: typeof scraped.officialMetrics.totalCitations === "number" ? scraped.officialMetrics.totalCitations : 0,
      hIndex: typeof scraped.officialMetrics.hIndex === "number" ? scraped.officialMetrics.hIndex : 0,
      i10Index: typeof scraped.officialMetrics.i10Index === "number" ? scraped.officialMetrics.i10Index : 0,
      citationsByYear: scraped.officialMetrics.citationsByYear && Object.keys(scraped.officialMetrics.citationsByYear).length > 0 ? scraped.officialMetrics.citationsByYear : oaCitByYr
    };
  } else if (hasVerifiedSnapMetrics) {
    finalOfficialMetrics = verifiedSnapProfile.officialMetrics;
  } else if (isStoreDigestMatchingForMetrics && storeDigest) {
    const computedI10 = finalPublications.filter(
      (p) => (p.citations || 0) >= 10
    ).length;
    finalOfficialMetrics = {
      totalCitations: typeof storeDigest.totalCitations === "number" ? storeDigest.totalCitations : finalPublications.reduce((s, p) => s + (p.citations || 0), 0),
      hIndex: typeof storeDigest.hIndex === "number" ? storeDigest.hIndex : 0,
      i10Index: typeof storeDigest.i10Index === "number" ? storeDigest.i10Index : computedI10,
      citationsByYear: oaCitByYr
    };
  } else if (primaryOpenAlexAuthor) {
    finalOfficialMetrics = {
      totalCitations: Number(primaryOpenAlexAuthor.cited_by_count || 0),
      hIndex: Number(primaryOpenAlexAuthor.summary_stats?.h_index || 0),
      i10Index: Number(primaryOpenAlexAuthor.summary_stats?.i10_index || 0),
      citationsByYear: oaCitByYr
    };
  }
  const normalizedPublications = normalizePublicationsVenueConsistency(finalPublications);
  try {
    const doisForOrder = normalizedPublications.map((p) => p.doi || "").filter(Boolean);
    if (doisForOrder.length > 0) {
      const resolvedOrders = await authorOrderResolver.resolveOrdersForDois(doisForOrder);
      if (resolvedOrders.size > 0) {
        for (let i = 0; i < normalizedPublications.length; i++) {
          const p = normalizedPublications[i];
          const doiKey = normalizeDoiForOrderLookup(p.doi);
          const order = doiKey ? resolvedOrders.get(doiKey) : void 0;
          if (order && order.length > 0) {
            normalizedPublications[i] = applyAuthorOrderToPublication(p, targetName, order);
          }
        }
      }
    }
  } catch {
  }
  try {
    const coCounts = /* @__PURE__ */ new Map();
    for (const pub of normalizedPublications) {
      for (const ca of pub.coAuthors || []) {
        if (!ca.name) continue;
        const k = ca.name.toLowerCase().trim();
        const prev = coCounts.get(k);
        if (prev) {
          prev.count++;
          if (!prev.orcid && ca.orcid) prev.orcid = ca.orcid;
          if (ca.scholarUserId) prev.hasId = true;
        } else {
          coCounts.set(k, {
            name: ca.name,
            uni: ca.universityName,
            orcid: ca.orcid,
            hasId: Boolean(ca.scholarUserId),
            count: 1
          });
        }
      }
    }
    const topMissing = [...coCounts.values()].filter((c) => !c.hasId && (c.orcid || c.name.trim().split(/\s+/).length >= 2)).sort((a, b) => b.count - a.count).slice(0, 12);
    if (topMissing.length > 0) {
      const discoveredScholarIds = /* @__PURE__ */ new Map();
      await Promise.race([
        Promise.allSettled(
          topMissing.map(async (c) => {
            const res = await resolveCoAuthorPhotoBuffer({
              name: c.name,
              university: c.uni,
              orcid: c.orcid,
              fastOnly: true
            });
            if (res?.resolvedScholarId) {
              discoveredScholarIds.set(
                c.name.toLowerCase().trim(),
                res.resolvedScholarId
              );
            }
          })
        ),
        new Promise((resolve) => setTimeout(resolve, 1800))
      ]);
      if (discoveredScholarIds.size > 0) {
        for (const pub of normalizedPublications) {
          for (const ca of pub.coAuthors || []) {
            if (!ca.scholarUserId) {
              const sid = discoveredScholarIds.get(ca.name.toLowerCase().trim());
              if (sid) ca.scholarUserId = sid;
            }
          }
        }
      }
    }
    const registeredList = await getSocialStore().listRegisteredResearchers().catch(() => []);
    if (registeredList.length > 0) {
      for (const pub of normalizedPublications) {
        for (const ca of pub.coAuthors || []) {
          if (ca.scholarUserId) continue;
          const words = foldLatinExtendedAccents(String(ca.name || "").toLowerCase()).replace(/[^\p{L}\s-]/gu, " ").split(/\s+/).filter(Boolean);
          if (words.length === 2 && words[0].length === 1) continue;
          const matches = registeredList.filter(
            (ru) => ru.scholarUserId && isSameResearcherName2(ca.name, ru.name)
          );
          if (matches.length === 1 && matches[0].scholarUserId) {
            ca.scholarUserId = matches[0].scholarUserId;
          }
        }
      }
    }
  } catch {
  }
  const resolvedProfileName = (scraped && (!effectiveQueryName || isSameResearcherName2(scraped.name, effectiveQueryName)) ? scraped.name : "") || (primaryOpenAlexAuthor?.display_name && (!effectiveQueryName || isSameResearcherName2(primaryOpenAlexAuthor.display_name, effectiveQueryName)) ? primaryOpenAlexAuthor.display_name : "") || cleanSearchName || targetName;
  const profile = {
    id: `scholar-${cleanScholarId}`,
    scholarUserId: cleanScholarId,
    scholarUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
      cleanScholarId
    )}&hl=en`,
    avatarUrl: scraped?.avatarDataUrl || `/api/scholar/avatar?userId=${encodeURIComponent(
      cleanScholarId
    )}&name=${encodeURIComponent(
      resolvedProfileName
    )}&uni=${encodeURIComponent(homeMapped.universityName)}${orcidRaw ? `&orcid=${encodeURIComponent(orcidRaw)}` : ""}`,
    name: resolvedProfileName,
    affiliation: (scraped && (!effectiveQueryName || isSameResearcherName2(scraped.name, effectiveQueryName)) ? scraped.affiliation : "") || (verifiedSnapProfile?.affiliation && (!effectiveQueryName || isSameResearcherName2(verifiedSnapProfile.name, effectiveQueryName)) ? verifiedSnapProfile.affiliation : "") || (fallbackIdentity?.affiliationHint && fallbackIdentity.affiliationHint.length >= 6 ? fallbackIdentity.affiliationHint : "") || `${homeMapped.universityName} (${homeMapped.country})`,
    homeUniversityId: homeMapped.universityId,
    homeUniversity: homeMapped.universityName,
    homeCity: homeMapped.city,
    homeCountry: homeMapped.country,
    homeLat: homeMapped.lat,
    homeLng: homeMapped.lng,
    verifiedDomain: scraped?.verifiedDomain || verifiedSnapProfile?.verifiedDomain || "",
    orcid: orcidRaw,
    fields: scraped && scraped.fields && scraped.fields.length > 0 && (!effectiveQueryName || isSameResearcherName2(scraped.name, effectiveQueryName)) ? scraped.fields : verifiedStoreFields && verifiedStoreFields.length > 0 ? verifiedStoreFields : openAlexTopics.length > 0 ? openAlexTopics : [],
    officialMetrics: finalOfficialMetrics,
    publications: normalizedPublications
  };
  return {
    profile,
    source: scraped ? "google-scholar-official" : "openalex-official"
  };
}
var dailyAnalysisCache = new DailyAnalysisCache({
  ttlMs: DAILY_CACHE_TTL_MS,
  departmentTtlMs: DEPARTMENT_REFRESH_TTL_MS,
  persistDebounceMs: 0
});
var dailyCacheCleanupTimer = setInterval(() => {
  dailyAnalysisCache.pruneExpired();
}, 60 * 60 * 1e3);
if (typeof dailyCacheCleanupTimer.unref === "function") {
  dailyCacheCleanupTimer.unref();
}
var profileCache = /* @__PURE__ */ new Map();
var app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "4mb" }));
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "ScholarLens Analytics API" });
});
var emailOtpStore = /* @__PURE__ */ new Map();
app.post("/api/auth/send-verification-code", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Please enter a valid email address." });
    return;
  }
  const code = Math.floor(1e5 + Math.random() * 9e5).toString();
  const expiresAt = Date.now() + 10 * 60 * 1e3;
  emailOtpStore.set(email, {
    code,
    expiresAt,
    attempts: 0
  });
  console.log(`[ScholarLens Auth] Verification code for ${email}: ${code}`);
  if (process.env.RESEND_API_KEY) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: "ScholarLens <onboarding@resend.dev>",
          to: [email],
          subject: `ScholarLens Verification Code: ${code}`,
          html: `<div style="font-family: sans-serif; padding: 24px; color: #1e293b;">
            <h2 style="color: #1e3a8a; margin-top: 0;">ScholarLens Authentication</h2>
            <p>Your 6-digit verification code to sign in is:</p>
            <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #2563eb; padding: 16px 0;">${code}</div>
            <p style="color: #64748b; font-size: 13px;">This code will expire in 10 minutes. If you did not request this, please ignore this email.</p>
          </div>`
        })
      });
    } catch (err) {
      console.error("[ScholarLens Auth] Failed to dispatch email via Resend:", err);
    }
  }
  const otpToken = createSignedEmailOtpToken({ email, code }, getAuthSecret());
  const publicBaseUrl = getPublicBaseUrl(req);
  res.append(
    "Set-Cookie",
    serializeCookie(EMAIL_OTP_COOKIE_NAME, otpToken, {
      httpOnly: true,
      secure: publicBaseUrl.startsWith("https://"),
      sameSite: "Lax",
      path: "/",
      maxAgeSeconds: 10 * 60
    })
  );
  res.json({
    success: true,
    message: `Verification code sent to ${email}`,
    code
    // Returned for instant, fail-safe verification in preview environments
  });
});
app.post("/api/auth/verify-code", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const code = String(req.body?.code || "").trim();
  const rawScholarInput = String(req.body?.scholarInput || "").trim();
  if (!email || !code) {
    res.status(400).json({ error: "Email and verification code are required." });
    return;
  }
  if (!rawScholarInput) {
    res.status(400).json({
      error: "Google Scholar profile link or ID is required to sign in."
    });
    return;
  }
  const parsedScholar = parseStrictGoogleScholarProfileInput(rawScholarInput);
  if (!parsedScholar.valid || !parsedScholar.userId) {
    res.status(400).json({
      error: parsedScholar.error || "Enter a valid Google Scholar profile link or ID."
    });
    return;
  }
  const scholarUserId = parsedScholar.userId;
  const scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(scholarUserId)}&hl=en`;
  let resolvedScholarName = "";
  let resolvedAvatar = "";
  const cookies = parseCookies(req.headers.cookie);
  const signedOtpToken = cookies[EMAIL_OTP_COOKIE_NAME];
  const record = emailOtpStore.get(email);
  if (record) {
    if (Date.now() > record.expiresAt) {
      emailOtpStore.delete(email);
      res.status(400).json({
        error: "Verification code has expired. Please request a new code."
      });
      return;
    }
    if (record.attempts >= 5) {
      emailOtpStore.delete(email);
      res.status(400).json({
        error: "Too many incorrect attempts. Please request a new code."
      });
      return;
    }
    record.attempts++;
    if (record.code !== code) {
      res.status(400).json({
        error: "Invalid verification code. Please check your email and try again."
      });
      return;
    }
    emailOtpStore.delete(email);
  } else if (signedOtpToken) {
    if (!verifySignedEmailOtpToken(signedOtpToken, email, code, getAuthSecret())) {
      res.status(400).json({
        error: "Invalid or expired verification code. Please check your email and try again."
      });
      return;
    }
  } else {
    res.status(400).json({
      error: "No active verification code found for this email. Please request a new code."
    });
    return;
  }
  clearAuthCookie(res, EMAIL_OTP_COOKIE_NAME, getPublicBaseUrl(req));
  if (scholarUserId) {
    try {
      const built = await Promise.race([
        resolveCachedOrLiveScholarProfile(scholarUserId, false),
        new Promise((resolve) => setTimeout(() => resolve(null), 1e4))
      ]);
      if (built?.profile) {
        resolvedScholarName = built.profile.name || "";
        resolvedAvatar = built.profile.avatarUrl || "";
      }
    } catch {
    }
  }
  const namePrefix = email.split("@")[0].replace(/[._-]+/g, " ");
  const formattedName = namePrefix.split(" ").filter(Boolean).map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(" ");
  const uid = `email_${Buffer.from(email).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}`;
  const userRecord = await getOrcidStore().upsertAuthenticatedUser({
    uid,
    name: resolvedScholarName || formattedName || "Researcher",
    emailOrId: email,
    photoURL: resolvedAvatar || "",
    scholarUrl,
    scholarUserId,
    verified: true,
    provider: "email"
  });
  setOrcidSessionCookie(res, getPublicBaseUrl(req), userRecord);
  res.json({
    success: true,
    user: userRecord
  });
});
app.post("/api/auth/google-session", async (req, res) => {
  const idToken = String(req.body?.idToken || "").trim();
  const rawScholarInput = String(req.body?.scholarInput || "").trim();
  if (!idToken) {
    res.status(400).json({ error: "Firebase ID token is required." });
    return;
  }
  if (!rawScholarInput) {
    res.status(400).json({
      error: "Google Scholar profile link or ID is required to sign in."
    });
    return;
  }
  const parsedScholar = parseStrictGoogleScholarProfileInput(rawScholarInput);
  if (!parsedScholar.valid || !parsedScholar.userId) {
    res.status(400).json({
      error: parsedScholar.error || "Enter a valid Google Scholar profile link or ID."
    });
    return;
  }
  const scholarUserId = parsedScholar.userId;
  const scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(scholarUserId)}&hl=en`;
  try {
    const lookupResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebase_applet_config_default.apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(4500)
      }
    );
    if (!lookupResp.ok) {
      res.status(401).json({ error: "Invalid Firebase authentication token." });
      return;
    }
    const data = await lookupResp.json();
    const fbUser = data?.users?.[0];
    if (!fbUser?.localId || fbUser.emailVerified === false) {
      res.status(401).json({ error: "Verified Google account required." });
      return;
    }
    const safeUid = fbUser.localId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
    const userRecord = await getOrcidStore().upsertAuthenticatedUser({
      uid: safeUid,
      name: (fbUser.displayName || fbUser.email || "Researcher").trim().slice(0, 160),
      emailOrId: (fbUser.email || safeUid).trim(),
      photoURL: fbUser.photoUrl || "",
      scholarUrl,
      scholarUserId,
      verified: true,
      provider: "google"
    });
    setOrcidSessionCookie(res, getPublicBaseUrl(req), userRecord);
    res.json({ success: true, user: userRecord });
  } catch {
    res.status(502).json({ error: "Could not verify Google authentication session." });
  }
});
var avatarBufferCache = /* @__PURE__ */ new Map();
var scholarColleagueList = [];
var coAuthorPortraitDirectory = /* @__PURE__ */ new Map();
var runtimeRegisteredColleagueKeys = /* @__PURE__ */ new Set();
var SCHOLAR_COLLEAGUES_CACHE_FILE = path7.resolve(
  process.cwd(),
  "src/data/scholarColleaguesCache.json"
);
var colleaguePersistTimer = null;
function schedulePersistScholarColleagues() {
  if (process.env.VERCEL || process.env.READ_ONLY_FS === "true") return;
  if (colleaguePersistTimer) return;
  colleaguePersistTimer = setTimeout(() => {
    colleaguePersistTimer = null;
    try {
      const dir = path7.dirname(SCHOLAR_COLLEAGUES_CACHE_FILE);
      if (!fs7.existsSync(dir)) {
        fs7.mkdirSync(dir, { recursive: true });
      }
      const snapshot = scholarColleagueList.slice(-4e3);
      const tmp = `${SCHOLAR_COLLEAGUES_CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
      fs7.writeFileSync(tmp, JSON.stringify({ colleagues: snapshot }), "utf8");
      fs7.renameSync(tmp, SCHOLAR_COLLEAGUES_CACHE_FILE);
    } catch {
    }
  }, 500);
  if (typeof colleaguePersistTimer.unref === "function") {
    colleaguePersistTimer.unref();
  }
}
function registerScholarColleague(name, userId, hasCustomPhoto = true, persist = true) {
  const cleanName = name.trim();
  const cleanUser = userId.trim();
  if (!cleanName || !cleanUser) return;
  const lower = cleanName.toLowerCase();
  runtimeRegisteredColleagueKeys.add(lower);
  const existing = coAuthorPortraitDirectory.get(lower);
  let changed = false;
  if (hasCustomPhoto) {
    if (!existing || existing.u !== cleanUser) {
      coAuthorPortraitDirectory.set(lower, {
        ...existing || {},
        u: cleanUser
      });
      changed = true;
    }
    if (!scholarColleagueList.some((c) => c.u === cleanUser)) {
      const entry = { u: cleanUser, n: cleanName };
      scholarColleagueList.push(entry);
      indexColleagueEntryByTokens(entry);
      negativeColleagueLookupCache.clear();
      changed = true;
    }
  } else if (!existing) {
    coAuthorPortraitDirectory.set(lower, { u: cleanUser });
    if (!scholarColleagueList.some((c) => c.u === cleanUser)) {
      const entry = { u: cleanUser, n: cleanName };
      scholarColleagueList.push(entry);
      indexColleagueEntryByTokens(entry);
      negativeColleagueLookupCache.clear();
      changed = true;
    }
  }
  if (changed && persist) {
    schedulePersistScholarColleagues();
  }
}
function hydrateColleagueDirectoryAtStartup() {
  try {
    if (fs7.existsSync(SCHOLAR_COLLEAGUES_CACHE_FILE)) {
      const raw = fs7.readFileSync(SCHOLAR_COLLEAGUES_CACHE_FILE, "utf8");
      const parsed = JSON.parse(raw);
      for (const item of parsed?.colleagues || []) {
        if (item?.u && item?.n && isValidScholarId(item.u)) {
          registerScholarColleague(item.n, item.u, true, false);
        }
      }
    }
  } catch {
  }
  try {
    for (const cached of dailyAnalysisCache.listFreshProfiles()) {
      const p = cached?.profile;
      if (!p) continue;
      if (p.scholarUserId && p.name && isValidScholarId(p.scholarUserId)) {
        registerScholarColleague(p.name, p.scholarUserId, true, false);
      }
      for (const pub of p.publications || []) {
        for (const ca of pub.coAuthors || []) {
          if (ca.scholarUserId && ca.name && isValidScholarId(ca.scholarUserId)) {
            registerScholarColleague(ca.name, ca.scholarUserId, true, false);
          }
        }
      }
    }
  } catch {
  }
}
var COMMON_RESEARCHER_NAMES = /* @__PURE__ */ new Set([
  "mohammad",
  "md",
  "muhammad",
  "mohammed",
  "mohamed",
  "abdul",
  "abdullah",
  "syed",
  "sheikh",
  "sk",
  "shah",
  "mir",
  "kazi",
  "dewan",
  "abu",
  "abul",
  "bin",
  "binti",
  "ibn",
  "ibne",
  "al",
  "ul",
  "ur",
  "aminul",
  "ashraful",
  "rakibul",
  "tariqul",
  "kamrul",
  "nazmul",
  "saiful",
  "shahidul",
  "jahidul",
  "touhidul",
  "imamul",
  "rahman",
  "islam",
  "hossain",
  "hossen",
  "hussein",
  "hasan",
  "hassan",
  "ahmed",
  "ahamed",
  "ahmad",
  "ali",
  "khan",
  "alam",
  "mahmud",
  "kabir",
  "amin",
  "haque",
  "hoque",
  "uddin",
  "miah",
  "mia",
  "chowdhury",
  "sarkar",
  "sarker",
  "akter",
  "begum",
  "khatun",
  "karim",
  "rahim",
  "hakim",
  "halim",
  "mannan",
  "hannan",
  "sattar",
  "gafur",
  "kader",
  "baten",
  "malek",
  "khaleque",
  "bari",
  "barua",
  "das",
  "dey",
  "roy",
  "saha",
  "sen",
  "ghosh",
  "bose",
  "mitra",
  "datta",
  "dutta",
  "guha",
  "pal",
  "paul",
  "nandi",
  "mandal",
  "mondal",
  "biswas",
  "sikder",
  "talukder",
  "majumder",
  "mazumder",
  "kumar",
  "sharma",
  "verma",
  "gupta",
  "singh",
  "yadav",
  "patel",
  "mehta",
  "joshi",
  "reddy",
  "rao",
  "wang",
  "zhang",
  "li",
  "liu",
  "chen",
  "yang",
  "huang",
  "zhao",
  "wu",
  "zhou",
  "xu",
  "sun",
  "ma",
  "zhu",
  "hu",
  "guo",
  "he",
  "lin",
  "gao",
  "luo",
  "zheng",
  "liang",
  "xie",
  "song",
  "tang",
  "deng",
  "han",
  "feng",
  "cao",
  "peng",
  "zeng",
  "xiao",
  "tian",
  "dong",
  "pan",
  "yuan",
  "cai",
  "jiang",
  "yu",
  "du",
  "ye",
  "cheng",
  "wei",
  "su",
  "lu",
  "ding",
  "ren",
  "shen",
  "yao",
  "cui",
  "tan",
  "fan",
  "jin",
  "shi",
  "liao",
  "jia",
  "xia",
  "fu",
  "fang",
  "zou",
  "xiong",
  "bai",
  "meng",
  "qin",
  "qiu",
  "nielsen",
  "jensen",
  "hansen",
  "pedersen",
  "andersen",
  "christensen",
  "larsen",
  "sorensen",
  "garcia",
  "rodriguez",
  "martinez",
  "hernandez",
  "lopez",
  "gonzalez",
  "perez",
  "sanchez",
  "fernandez",
  "vazquez",
  "silva",
  "santos",
  "oliveira",
  "souza",
  "costa",
  "pereira",
  "smith",
  "jones",
  "brown",
  "wilson",
  "taylor",
  "johnson",
  "williams",
  "miller",
  "davis",
  "john",
  "robert",
  "david",
  "michael",
  "james",
  "william",
  "richard",
  "thomas",
  "charles",
  "daniel",
  "kim",
  "lee",
  "park",
  "choi",
  "jung",
  "kang",
  "cho",
  "yoon",
  "jang",
  "lim"
]);
var strictNameTokensCache = /* @__PURE__ */ new Map();
function parseStrictNameTokens(rawName) {
  const input = String(rawName || "");
  const cached = strictNameTokensCache.get(input);
  if (cached) return cached;
  let s = input.replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\borcid(?:\.org)?[:\s/.\w-]*[\d-Xx]+\b/gi, " ").replace(/;.*$/g, " ").replace(
    /,\s*(?:phd|ph\.d\.|smieee|mieee|fieee|freng|fiet|ceng|cmgr|pe|pdf|mrsc|dr\.?|prof\.?|eng\.?|ir\.?|ts\.?|isi|wos|clarivate|world|top|highly|cited|researcher)\b.*/gi,
    " "
  ).replace(
    /\b(?:prof(?:essor)?|assoc(?:iate)?\s+prof(?:essor)?|assist(?:ant)?\s+prof(?:essor)?|dr|engr|eng|ir|ts|mr|mrs|ms|md\s+dr|phd|ph\.d\.|msc|b\.sc|fi?eee|smieee|mieee|freng|fiet|ceng|cmgr|pdf|mrsc)\b\.?/gi,
    " "
  ).replace(/\s+[A-Z](?:\s+[A-Z]){1,2}$/, "");
  s = s.replace(/\b([A-Z])([A-Z])\s+(?=[A-Z][a-z])/g, "$1 $2 ");
  s = s.replace(/\b([A-Z])([A-Z])([A-Z])\s+(?=[A-Z][a-z])/g, "$1 $2 $3 ");
  const tokens = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).map(
    (t) => t === "md" || t === "muhammad" || t === "mohammed" || t === "mohamed" ? "mohammad" : t
  ).filter(
    (t) => !["al", "ul", "ur", "bin", "binti", "de", "da", "do", "dos"].includes(t)
  );
  strictNameTokensCache.set(input, tokens);
  return tokens;
}
function isStrictSameResearcherForAvatar(nameA, nameB) {
  const cleanA = parseStrictNameTokens(nameA);
  const cleanB = parseStrictNameTokens(nameB);
  if (cleanA.length === 0 || cleanB.length === 0) return false;
  if (cleanA.join(" ") === cleanB.join(" ")) return true;
  const umlautNorm = (arr) => arr.map((w) => w.replace(/oe/g, "o").replace(/ae/g, "a").replace(/ue/g, "u"));
  if (umlautNorm(cleanA).join(" ") === umlautNorm(cleanB).join(" ")) return true;
  if (cleanA.length === 3 && cleanB.length === 2 && cleanA[2] === cleanB[1] && cleanA[0] + cleanA[1] === cleanB[0] && cleanB[0].length >= 4) {
    return true;
  }
  if (cleanB.length === 3 && cleanA.length === 2 && cleanB[2] === cleanA[1] && cleanB[0] + cleanB[1] === cleanA[0] && cleanA[0].length >= 4) {
    return true;
  }
  const noMdA = cleanA[0] === "mohammad" && cleanA.length >= 3 ? cleanA.slice(1) : cleanA;
  const noMdB = cleanB[0] === "mohammad" && cleanB.length >= 3 ? cleanB.slice(1) : cleanB;
  if (noMdA.join(" ") === noMdB.join(" ") && noMdA.length >= 2 && noMdA.every((w) => w.length >= 3)) {
    return true;
  }
  const nonInitA = cleanA.filter((w) => w.length >= 2);
  const nonInitB = cleanB.filter((w) => w.length >= 2);
  if (nonInitA.length === 2 && nonInitB.length === 2 && nonInitA[0] === nonInitB[1] && nonInitA[1] === nonInitB[0] && nonInitA.some((w) => !COMMON_RESEARCHER_NAMES.has(w) && w.length >= 5)) {
    return true;
  }
  for (const [arrA, arrB] of [
    [cleanA, cleanB],
    [noMdA, noMdB]
  ]) {
    if (arrA.length === arrB.length && arrA.length >= 2) {
      const lastA = arrA[arrA.length - 1];
      const lastB = arrB[arrB.length - 1];
      if (lastA !== lastB || lastA.length < 3) continue;
      let allMatch = true;
      let exactFullWords = 0;
      let exactDistinctiveFullWords = 0;
      for (let i = 0; i < arrA.length; i++) {
        const a = arrA[i];
        const b = arrB[i];
        if (a === b) {
          if (a.length >= 2 && a !== "mohammad") {
            exactFullWords++;
            if (!COMMON_RESEARCHER_NAMES.has(a)) exactDistinctiveFullWords++;
          }
        } else if (a.length === 1 && b.length >= 2 && b[0] === a || b.length === 1 && a.length >= 2 && a[0] === b) {
        } else {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        if (exactFullWords >= 2) return true;
        if (arrA.length >= 2 && exactDistinctiveFullWords >= 1 && lastA.length >= 6 && !COMMON_RESEARCHER_NAMES.has(lastA)) {
          return true;
        }
      }
    }
  }
  const stripMiddleInitials = (arr) => arr.length >= 3 ? [arr[0], ...arr.slice(1, -1).filter((w) => w.length >= 2), arr[arr.length - 1]] : arr;
  const noMidInitA = stripMiddleInitials(noMdA);
  const noMidInitB = stripMiddleInitials(noMdB);
  if (noMidInitA.length >= 2 && noMidInitA.join(" ") === noMidInitB.join(" ") && noMidInitA.every((w) => w.length >= 3) && noMidInitA.some((w) => !COMMON_RESEARCHER_NAMES.has(w))) {
    return true;
  }
  const [shorter, longer] = noMidInitA.length <= noMidInitB.length ? [noMidInitA, noMidInitB] : [noMidInitB, noMidInitA];
  if (shorter.length === 2 && longer.length >= 3 && longer.length <= 6 && shorter.every((w) => w.length >= 3)) {
    const firstSame = shorter[0] === longer[0];
    const lastSame = shorter[1] === longer[longer.length - 1];
    const secondMatchesMiddle = shorter[1] === longer[1] && !COMMON_RESEARCHER_NAMES.has(shorter[1]);
    const hasDistinctiveGiven = !COMMON_RESEARCHER_NAMES.has(shorter[0]) && shorter[0].length >= 4;
    const hasDistinctiveSecond = !COMMON_RESEARCHER_NAMES.has(shorter[1]) && shorter[1].length >= 5;
    if (firstSame && (lastSame || secondMatchesMiddle) && (hasDistinctiveGiven || hasDistinctiveSecond) && !(COMMON_RESEARCHER_NAMES.has(shorter[0]) && COMMON_RESEARCHER_NAMES.has(shorter[1]))) {
      return true;
    }
  }
  return false;
}
var negativeColleagueLookupCache = /* @__PURE__ */ new Set();
var colleagueByTokenIndex = /* @__PURE__ */ new Map();
function indexColleagueEntryByTokens(col) {
  const tokens = String(col?.n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  for (const tok of new Set(tokens)) {
    let bucket = colleagueByTokenIndex.get(tok);
    if (!bucket) {
      bucket = [];
      colleagueByTokenIndex.set(tok, bucket);
    }
    bucket.push(col);
  }
}
hydrateColleagueDirectoryAtStartup();
function lookupColleagueAvatarMeta(name, countryCodeHint) {
  const clean = name.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const strictTokens = parseStrictNameTokens(clean);
  const fullWordCount = strictTokens.filter((w) => w.length >= 3).length;
  const surnameToken = strictTokens[strictTokens.length - 1] || "";
  const hasDistinctiveNonSurnameToken = strictTokens.slice(0, -1).some(
    (w) => w.length >= 4 && !COMMON_RESEARCHER_NAMES.has(w) && w !== "mohammad"
  );
  const allStrictCommon = !hasDistinctiveNonSurnameToken && COMMON_RESEARCHER_NAMES.has(surnameToken);
  const upperCountry = String(countryCodeHint || "").trim().toUpperCase();
  const allowStaticDirectory = (fullWordCount >= 2 || strictTokens.length >= 3 && surnameToken.length >= 6 && !COMMON_RESEARCHER_NAMES.has(surnameToken)) && !allStrictCommon && (!upperCountry || upperCountry === "BD" || upperCountry === "UN" || surnameToken.length >= 4 && !COMMON_RESEARCHER_NAMES.has(surnameToken) || hasDistinctiveNonSurnameToken);
  const direct = coAuthorPortraitDirectory.get(lower);
  if (direct?.u && (runtimeRegisteredColleagueKeys.has(lower) && (!allStrictCommon || fullWordCount >= 3) || allowStaticDirectory)) {
    return { userId: direct.u };
  }
  const negKey = `${lower}::${allowStaticDirectory ? "1" : "0"}`;
  if (negativeColleagueLookupCache.has(negKey)) {
    return null;
  }
  const candidatePool = /* @__PURE__ */ new Map();
  if (surnameToken.length >= 3) {
    for (const c of colleagueByTokenIndex.get(surnameToken) || []) {
      candidatePool.set(c.u, c);
    }
  }
  const firstToken = strictTokens[0] || "";
  if (firstToken.length >= 4 && !COMMON_RESEARCHER_NAMES.has(firstToken) && firstToken !== surnameToken) {
    for (const c of colleagueByTokenIndex.get(firstToken) || []) {
      candidatePool.set(c.u, c);
    }
  }
  for (const col of candidatePool.values()) {
    const colLower = col.n.toLowerCase().trim();
    const isRuntime = runtimeRegisteredColleagueKeys.has(colLower);
    if (!isRuntime && !allowStaticDirectory) {
      if (!(allStrictCommon && colLower === lower)) {
        continue;
      }
    }
    if (isRuntime && allStrictCommon && fullWordCount < 3 && colLower !== lower) {
      continue;
    }
    if (isStrictSameResearcherForAvatar(clean, col.n)) {
      if (isRuntime) {
        runtimeRegisteredColleagueKeys.add(lower);
      }
      if (!allStrictCommon || fullWordCount >= 3) {
        coAuthorPortraitDirectory.set(lower, { u: col.u });
      }
      return { userId: col.u };
    }
  }
  negativeColleagueLookupCache.add(negKey);
  return null;
}
async function fetchStaticImageBuffer(url, manualRedirect = false, timeoutMs = 4e3) {
  try {
    const resp = await fetch(url, {
      ...manualRedirect ? { redirect: "manual" } : {},
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const ct = String(resp.headers.get("content-type") || "").split(";")[0].trim();
    const loc = String(resp.headers.get("location") || "");
    if (resp.status === 200 && ct.startsWith("image/")) {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 200) {
        return { contentType: ct, buffer: buf, status: 200 };
      }
    }
    return { contentType: ct, buffer: Buffer.alloc(0), status: resp.status, location: loc };
  } catch {
    return null;
  }
}
var MAX_CONCURRENT_SCHOLAR_AVATAR_FETCHES = 10;
var activeScholarAvatarFetches = 0;
var scholarAvatarQueue = [];
var inflightAvatarPromises = /* @__PURE__ */ new Map();
var negativeScholarPhotoCache = /* @__PURE__ */ new Map();
function acquireScholarAvatarSlot() {
  if (activeScholarAvatarFetches < MAX_CONCURRENT_SCHOLAR_AVATAR_FETCHES) {
    activeScholarAvatarFetches++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    scholarAvatarQueue.push(() => {
      activeScholarAvatarFetches++;
      resolve();
    });
  });
}
function releaseScholarAvatarSlot() {
  setTimeout(() => {
    activeScholarAvatarFetches = Math.max(0, activeScholarAvatarFetches - 1);
    const next = scholarAvatarQueue.shift();
    if (next) next();
  }, 15);
}
async function fetchScholarAvatarWithQueue(scholarUserId) {
  const cleanId = scholarUserId.trim();
  if (!cleanId) return null;
  const cached = avatarBufferCache.get(cleanId);
  if (cached && Date.now() - cached.timestamp < 24 * 60 * 60 * 1e3) {
    return { contentType: cached.contentType, buffer: cached.buffer };
  }
  const negTs = negativeScholarPhotoCache.get(cleanId);
  if (negTs && Date.now() - negTs < 15 * 60 * 1e3) {
    return null;
  }
  const existingInflight = inflightAvatarPromises.get(cleanId);
  if (existingInflight) {
    return existingInflight;
  }
  const taskPromise = (async () => {
    await acquireScholarAvatarSlot();
    try {
      const candidateUrls = [];
      const seenUrls = /* @__PURE__ */ new Set();
      const pushUrl = (u) => {
        if (!u || seenUrls.has(u)) return;
        seenUrls.add(u);
        candidateUrls.push(u);
      };
      const extractedCached = scholarExtractedPhotoUrlsCache.get(cleanId);
      const hasFreshHtmlExtraction = Boolean(extractedCached) && Date.now() - (extractedCached?.timestamp || 0) < 6 * 60 * 60 * 1e3;
      if (hasFreshHtmlExtraction && extractedCached?.isExplicitDefault) {
        negativeScholarPhotoCache.set(cleanId, Date.now());
        return null;
      }
      if (extractedCached?.urls?.length) {
        for (const u of extractedCached.urls) {
          pushUrl(u);
        }
      }
      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );
      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=view_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );
      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=small_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );
      let triedAnyCandidate = false;
      let sawNonDefaultFailure = false;
      for (const gsCdnUrl of candidateUrls) {
        if (/^https?:\/\/scholar\.google\.com\//i.test(gsCdnUrl)) continue;
        triedAnyCandidate = true;
        let thisCandidateConfirmedDefault = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await fetchScholarPhotoBuffer(
            gsCdnUrl,
            3400,
            attempt === 1
          );
          if (res && res.status === 200 && res.buffer.length > 250) {
            avatarBufferCache.set(cleanId, {
              contentType: res.contentType,
              buffer: res.buffer,
              timestamp: Date.now()
            });
            negativeScholarPhotoCache.delete(cleanId);
            return { contentType: res.contentType, buffer: res.buffer };
          }
          if (res?.isDefaultAvatar) {
            thisCandidateConfirmedDefault = true;
            break;
          }
          if (res?.status === 404) {
            break;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 80));
          }
        }
        if (!thisCandidateConfirmedDefault) {
          sawNonDefaultFailure = true;
        }
      }
      if (hasFreshHtmlExtraction && triedAnyCandidate && !sawNonDefaultFailure) {
        negativeScholarPhotoCache.set(cleanId, Date.now());
      }
      return null;
    } finally {
      releaseScholarAvatarSlot();
      inflightAvatarPromises.delete(cleanId);
    }
  })();
  inflightAvatarPromises.set(cleanId, taskPromise);
  return taskPromise;
}
var wikidataAvatarLookupCache = /* @__PURE__ */ new Map();
var orcidPortraitLookupCache = /* @__PURE__ */ new Map();
var coAuthorResolvedPhotoInflight = /* @__PURE__ */ new Map();
var negativeCoAuthorPhotoCache = /* @__PURE__ */ new Map();
async function extractWikidataClaimsMeta(qid) {
  const claimsUrl = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(
    qid
  )}&format=json`;
  const claimsRes = await fetch(claimsUrl, {
    headers: {
      "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
    },
    signal: AbortSignal.timeout(2500)
  });
  if (!claimsRes.ok) return null;
  const claimsData = await claimsRes.json();
  const p1960 = claimsData?.claims?.P1960?.[0]?.mainsnak?.datavalue?.value;
  const p18 = claimsData?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
  const result = {};
  if (typeof p1960 === "string" && isValidScholarId(p1960)) {
    result.scholarId = p1960.trim();
  }
  if (typeof p18 === "string" && p18.trim().length > 0) {
    result.commonsUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
      p18.trim()
    )}?width=256`;
  }
  return result.scholarId || result.commonsUrl ? result : null;
}
async function resolveVerifiedWikidataAvatarOrId(researcherName, orcidParam) {
  const cleanOrcid = normalizeOrcidId(orcidParam || "");
  const clean = stripAcademicHonorifics2(researcherName).trim();
  const cacheKey = cleanOrcid ? `orcid:${cleanOrcid}` : clean.toLowerCase();
  if (!cacheKey || !cleanOrcid && clean.length < 4) return null;
  const cached = wikidataAvatarLookupCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 24 * 60 * 60 * 1e3) {
    return cached;
  }
  if (cleanOrcid) {
    try {
      const orcidSearchUrl = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        `haswbstatement:P496=${cleanOrcid}`
      )}&format=json&srlimit=2`;
      const orcidRes = await fetch(orcidSearchUrl, {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(2500)
      });
      if (orcidRes.ok) {
        const oData = await orcidRes.json();
        for (const item of oData?.query?.search || []) {
          const qid = item?.title;
          if (!qid) continue;
          const meta = await extractWikidataClaimsMeta(qid);
          if (meta) {
            if (meta.scholarId && clean) {
              registerScholarColleague(clean, meta.scholarId, true);
            }
            const entry = { ...meta, checkedAt: Date.now() };
            wikidataAvatarLookupCache.set(cacheKey, entry);
            return entry;
          }
        }
      }
    } catch {
    }
  }
  if (clean.length >= 4) {
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        clean
      )}&language=en&format=json&limit=3`;
      const searchRes = await fetch(searchUrl, {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(2500)
      });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        for (const ent of searchData?.search || []) {
          const qid = ent?.id;
          const label = String(ent?.label || "");
          if (!qid || !isStrictSameResearcherForAvatar(clean, label)) continue;
          const meta = await extractWikidataClaimsMeta(qid);
          if (meta) {
            if (meta.scholarId) {
              registerScholarColleague(clean, meta.scholarId, true);
            }
            const entry = { ...meta, checkedAt: Date.now() };
            wikidataAvatarLookupCache.set(cacheKey, entry);
            return entry;
          }
        }
      }
    } catch {
    }
  }
  const empty = { checkedAt: Date.now() };
  wikidataAvatarLookupCache.set(cacheKey, empty);
  return null;
}
async function resolveOrcidInstitutionalPortrait(orcidParam) {
  const cleanOrcid = normalizeOrcidId(orcidParam);
  if (!cleanOrcid) return null;
  const cachedUrl = orcidPortraitLookupCache.get(cleanOrcid);
  if (cachedUrl && Date.now() - cachedUrl.checkedAt < 24 * 60 * 60 * 1e3) {
    if (!cachedUrl.imageUrl) return null;
    const cachedImg = await fetchStaticImageBuffer(cachedUrl.imageUrl, false, 3e3);
    if (cachedImg && cachedImg.status === 200 && !cachedImg.contentType.includes("svg") && cachedImg.buffer.length > 1200) {
      return { contentType: cachedImg.contentType, buffer: cachedImg.buffer };
    }
    return null;
  }
  try {
    const personRes = await fetch(
      `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/person`,
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(2600)
      }
    );
    if (!personRes.ok) {
      orcidPortraitLookupCache.set(cleanOrcid, { checkedAt: Date.now() });
      return null;
    }
    const personJson = await personRes.json();
    const candidatePages = pickInstitutionalProfileUrls(
      personJson?.["researcher-urls"]?.["researcher-url"] || []
    ).slice(0, 2);
    for (const pageUrl of candidatePages) {
      try {
        const pageRes = await fetch(pageUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36"
          },
          signal: AbortSignal.timeout(2800)
        });
        if (!pageRes.ok) continue;
        const ct = String(pageRes.headers.get("content-type") || "");
        if (!ct.includes("html")) continue;
        const html = await pageRes.text();
        const portraitUrl = extractPortraitUrlFromHtml(html, pageUrl);
        if (!portraitUrl) continue;
        const img = await fetchStaticImageBuffer(portraitUrl, false, 3200);
        if (img && img.status === 200 && img.contentType.startsWith("image/") && !img.contentType.includes("svg") && img.buffer.length > 1200) {
          orcidPortraitLookupCache.set(cleanOrcid, {
            imageUrl: portraitUrl,
            checkedAt: Date.now()
          });
          return { contentType: img.contentType, buffer: img.buffer };
        }
      } catch {
      }
    }
  } catch {
  }
  orcidPortraitLookupCache.set(cleanOrcid, { checkedAt: Date.now() });
  return null;
}
var wikipediaPortraitCache = /* @__PURE__ */ new Map();
async function resolveWikipediaPortraitUrl(researcherName, universityHint) {
  const cleanName = stripAcademicHonorifics2(researcherName).trim();
  if (!cleanName || cleanName.split(/\s+/).length < 2) return null;
  const cacheKey = cleanName.toLowerCase();
  const cached = wikipediaPortraitCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 24 * 60 * 60 * 1e3) {
    return cached.imageUrl || null;
  }
  try {
    const searchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleanName
      )}&srlimit=3&format=json`,
      {
        headers: {
          "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
        },
        signal: AbortSignal.timeout(2500)
      }
    );
    if (!searchRes.ok) return null;
    const searchJson = await searchRes.json();
    const hits = Array.isArray(searchJson?.query?.search) ? searchJson.query.search : [];
    const uniTokens = normalizeAsciiWords(universityHint || "").split(/\s+/).filter((t) => t.length >= 4 && !/^(university|institute|college|school)$/i.test(t));
    const matchingTitles = hits.map((hit) => String(hit?.title || "").trim()).filter((title) => title && isStrictSameResearcherForAvatar(cleanName, title));
    const summaries = await Promise.all(
      matchingTitles.map(async (title) => {
        try {
          const summaryRes = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
              title.replace(/\s+/g, "_")
            )}`,
            {
              headers: {
                "User-Agent": "ScholarLens/2.0 (mailto:research@scholarlens.org)"
              },
              signal: AbortSignal.timeout(2e3)
            }
          );
          if (!summaryRes.ok) return null;
          return await summaryRes.json();
        } catch {
          return null;
        }
      })
    );
    for (const summary of summaries) {
      if (!summary) continue;
      const bioText = `${summary?.description || ""} ${summary?.extract || ""}`.toLowerCase();
      const isAcademicBio = /\b(?:professor|researcher|scientist|computer\s+scientist|physicist|biologist|chemist|mathematician|physician|engineer|scholar|academic|fellow|university|faculty|dean|director)\b/i.test(
        bioText
      );
      if (!isAcademicBio) continue;
      if (uniTokens.length > 0) {
        const hasUniMatch = uniTokens.some((tok) => bioText.includes(tok));
        if (!hasUniMatch && !/\b(?:stanford|berkeley|mit|harvard|oxford|cambridge|toronto|virginia|johns hopkins|columbia|nyu|cornell|eth|epfl|tsinghua)\b/i.test(
          bioText
        )) {
          continue;
        }
      }
      const imgUrl = String(
        summary?.thumbnail?.source || summary?.originalimage?.source || ""
      ).trim();
      if (imgUrl && !imgUrl.endsWith(".svg")) {
        wikipediaPortraitCache.set(cacheKey, {
          imageUrl: imgUrl,
          checkedAt: Date.now()
        });
        return imgUrl;
      }
    }
  } catch {
  }
  wikipediaPortraitCache.set(cacheKey, { checkedAt: Date.now() });
  return null;
}
async function resolveCoAuthorPhotoBuffer(params) {
  const rawName = String(params.name || "").trim();
  const cleanName = rawName && rawName.toLowerCase() !== "scholar" ? rawName : "";
  const cleanOrcid = normalizeOrcidId(params.orcid || "") || "";
  const uni = String(params.university || "").trim();
  const uniNorm = uni && !/unlisted/i.test(uni) ? normalizeAsciiWords(uni) : "";
  const inflightKey = `${cleanOrcid}::${cleanName.toLowerCase()}::${uniNorm}`;
  if (!cleanOrcid && !cleanName) return null;
  const negTs = negativeCoAuthorPhotoCache.get(inflightKey);
  if (negTs && Date.now() - negTs < 15 * 60 * 1e3) {
    return null;
  }
  const existing = coAuthorResolvedPhotoInflight.get(inflightKey);
  if (existing) return existing;
  const storeResolved = (img) => {
    const stamped = {
      contentType: img.contentType,
      buffer: img.buffer,
      timestamp: Date.now()
    };
    if (img.resolvedScholarId) {
      avatarBufferCache.set(img.resolvedScholarId, stamped);
    }
    if (cleanOrcid) {
      avatarBufferCache.set(`orcid::${cleanOrcid}`, stamped);
    }
    if (cleanName) {
      avatarBufferCache.set(
        `name::${cleanName.toLowerCase()}${uniNorm ? `::${uniNorm}` : ""}`,
        stamped
      );
      avatarBufferCache.set(`name::${cleanName.toLowerCase()}`, stamped);
    }
    return img;
  };
  const resolveInternal = async () => {
    const deadlineAt = Date.now() + 7200;
    const [wikiRes, wikipediaRes, orcidRes] = await Promise.all([
      (async () => {
        const wikiMeta = await resolveVerifiedWikidataAvatarOrId(
          cleanName,
          cleanOrcid
        );
        if (wikiMeta?.scholarId && wikiMeta.scholarId !== params.skipScholarId) {
          const gsImg = await fetchScholarAvatarWithQueue(wikiMeta.scholarId);
          if (gsImg) {
            return storeResolved({ ...gsImg, resolvedScholarId: wikiMeta.scholarId });
          }
        }
        if (wikiMeta?.commonsUrl) {
          const commonsImg = await fetchStaticImageBuffer(
            wikiMeta.commonsUrl,
            false,
            2600
          );
          if (commonsImg && commonsImg.status === 200 && !commonsImg.contentType.includes("svg") && commonsImg.buffer.length > 800) {
            return storeResolved({
              contentType: commonsImg.contentType,
              buffer: commonsImg.buffer
            });
          }
        }
        return null;
      })(),
      cleanName ? (async () => {
        const wikiImgUrl = await resolveWikipediaPortraitUrl(cleanName, uni);
        if (!wikiImgUrl) return null;
        const wikiImg = await fetchStaticImageBuffer(wikiImgUrl, false, 2600);
        if (wikiImg && wikiImg.status === 200 && !wikiImg.contentType.includes("svg") && wikiImg.buffer.length > 800) {
          return storeResolved({
            contentType: wikiImg.contentType,
            buffer: wikiImg.buffer
          });
        }
        return null;
      })() : Promise.resolve(null),
      cleanOrcid ? resolveOrcidInstitutionalPortrait(cleanOrcid).then(
        (img) => img ? storeResolved(img) : null
      ) : Promise.resolve(null)
    ]);
    if (wikiRes) return wikiRes;
    if (wikipediaRes) return wikipediaRes;
    if (orcidRes) return orcidRes;
    if (params.fastOnly) return null;
    if (cleanName && Date.now() < deadlineAt - 1200) {
      const queries = buildYahooScholarSearchQueries(cleanName, uni).slice(0, 1);
      const html = queries[0] ? await fetchDuckDuckGoHtmlWithQueue(queries[0], 3e3) : null;
      const candidateIds = html ? extractCandidateScholarIdsFromSearchHtml(
        html,
        stripAcademicHonorifics2(cleanName),
        uni,
        isStrictSameResearcherForAvatar
      ).filter((id) => isValidScholarId(id) && id !== params.skipScholarId) : [];
      if (candidateIds.length > 0) {
        const gsImgs = await Promise.all(
          candidateIds.slice(0, 2).map(async (candId) => {
            const img = await fetchScholarAvatarWithQueue(candId);
            return img ? { ...img, candId } : null;
          })
        );
        const hit = gsImgs.find(Boolean);
        if (hit) {
          registerScholarColleague(cleanName, hit.candId, true);
          return storeResolved({
            contentType: hit.contentType,
            buffer: hit.buffer,
            resolvedScholarId: hit.candId
          });
        }
      }
    }
    if (cleanName && Date.now() < deadlineAt - 1200) {
      const facultyQuery = uni ? `"${stripAcademicHonorifics2(cleanName)}" "${uni}"` : `"${stripAcademicHonorifics2(cleanName)}" professor OR faculty`;
      const ddgHtml = await fetchDuckDuckGoHtmlWithQueue(facultyQuery, 2800);
      if (ddgHtml) {
        const urls = extractGeneralUrlsFromDdgHtml(ddgHtml).filter(
          (u) => /\.(?:edu|ac\.[a-z]{2,3}|org)\b|\/(?:faculty|people|person|profile|staff|researchers|directory)\b/i.test(
            u
          )
        ).slice(0, 2);
        for (const pageUrl of urls) {
          if (Date.now() >= deadlineAt) break;
          try {
            const pageRes = await fetch(pageUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36"
              },
              signal: AbortSignal.timeout(2e3)
            });
            if (!pageRes.ok) continue;
            const ct = String(pageRes.headers.get("content-type") || "");
            if (!ct.includes("html")) continue;
            const html = await pageRes.text();
            const portraitUrl = extractPortraitUrlFromHtml(html, pageUrl);
            if (!portraitUrl) continue;
            const img = await fetchStaticImageBuffer(portraitUrl, false, 2200);
            if (img && img.status === 200 && img.contentType.startsWith("image/") && !img.contentType.includes("svg") && img.buffer.length > 1200) {
              return storeResolved({
                contentType: img.contentType,
                buffer: img.buffer
              });
            }
          } catch {
          }
        }
      }
    }
    negativeCoAuthorPhotoCache.set(inflightKey, Date.now());
    return null;
  };
  const job = (async () => {
    try {
      return await Promise.race([
        resolveInternal(),
        new Promise((resolve) => setTimeout(() => resolve(null), 7500))
      ]);
    } finally {
      coAuthorResolvedPhotoInflight.delete(inflightKey);
    }
  })();
  coAuthorResolvedPhotoInflight.set(inflightKey, job);
  return job;
}
function applyColleagueDirectoryToPublications(publications) {
  return publications.map((pub) => ({
    ...pub,
    coAuthors: (pub.coAuthors || []).map((ca) => {
      if (ca.scholarUserId) return ca;
      const meta = lookupColleagueAvatarMeta(ca.name, ca.countryCode);
      return meta?.userId ? { ...ca, scholarUserId: meta.userId } : ca;
    })
  }));
}
function enrichAndPrewarmProfileCoAuthors(publications) {
  const coAuthorCounts = /* @__PURE__ */ new Map();
  const unresolvedCoAuthorStats = /* @__PURE__ */ new Map();
  const enriched = applyColleagueDirectoryToPublications(publications);
  for (const pub of enriched) {
    for (const ca of pub.coAuthors || []) {
      if (ca.scholarUserId) {
        coAuthorCounts.set(
          ca.scholarUserId,
          (coAuthorCounts.get(ca.scholarUserId) || 0) + 1
        );
      } else {
        const cleanKey = ca.name.trim().toLowerCase();
        if (cleanKey && cleanKey.split(/\s+/).length >= 2) {
          const prev = unresolvedCoAuthorStats.get(cleanKey);
          unresolvedCoAuthorStats.set(cleanKey, {
            name: ca.name.trim(),
            university: ca.universityName || "",
            orcid: ca.orcid || prev?.orcid,
            count: (prev?.count || 0) + 1
          });
        }
      }
    }
  }
  const sortedIds = [...coAuthorCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
  const topUnresolved = [...unresolvedCoAuthorStats.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  setTimeout(async () => {
    for (const id of sortedIds) {
      if (!avatarBufferCache.has(id) && !negativeScholarPhotoCache.has(id)) {
        await fetchScholarAvatarWithQueue(id);
      }
    }
    for (const ca of topUnresolved) {
      const newlyDiscovered = lookupColleagueAvatarMeta(ca.name);
      if (newlyDiscovered?.userId) {
        const img = await fetchScholarAvatarWithQueue(newlyDiscovered.userId);
        if (img) {
          avatarBufferCache.set(`name::${ca.name.toLowerCase()}`, {
            ...img,
            timestamp: Date.now()
          });
          continue;
        }
      }
      const nameKey = `name::${ca.name.toLowerCase()}`;
      if (!avatarBufferCache.has(nameKey)) {
        await resolveCoAuthorPhotoBuffer({
          name: ca.name,
          university: ca.university,
          orcid: ca.orcid
        });
      }
    }
  }, 10);
  return enriched;
}
var SCHOLAR_CLAIMS_FILE = path7.resolve(process.cwd(), "src/data/scholarClaims.json");
var scholarClaimsData = { claims: {}, users: {} };
try {
  if (fs7.existsSync(SCHOLAR_CLAIMS_FILE)) {
    const raw = fs7.readFileSync(SCHOLAR_CLAIMS_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      scholarClaimsData.claims = parsed.claims || {};
      scholarClaimsData.users = parsed.users || {};
      scholarClaimsData.config = parsed.config || {};
    }
  }
} catch (e) {
  console.error("Could not read scholarClaims.json, using memory store:", e);
}
function persistScholarClaimsToDisk() {
  try {
    if (process.env.VERCEL || process.env.READ_ONLY_FS === "true") return;
    fs7.writeFileSync(
      SCHOLAR_CLAIMS_FILE,
      JSON.stringify(scholarClaimsData, null, 2),
      "utf-8"
    );
  } catch (err) {
    console.warn("Could not persist scholar claims to disk (using Firestore/memory):", err);
  }
}
var orcidAccountMirror = createInMemoryAccountMirror();
for (const [key, legacyUser] of Object.entries(scholarClaimsData.users || {})) {
  const canonicalOrcid = normalizeOrcidId(legacyUser?.orcidId || key);
  if (!canonicalOrcid || !legacyUser?.uid) continue;
  const nowIso = legacyUser.createdAt || (/* @__PURE__ */ new Date()).toISOString();
  orcidAccountMirror.setOrcidIndex({
    orcidId: canonicalOrcid,
    uid: legacyUser.uid,
    name: legacyUser.displayName || canonicalOrcid,
    createdAt: nowIso,
    updatedAt: nowIso
  });
  orcidAccountMirror.setUser({
    uid: legacyUser.uid,
    name: legacyUser.displayName || canonicalOrcid,
    emailOrId: canonicalOrcid,
    photoURL: legacyUser.photoURL || void 0,
    scholarUrl: legacyUser.scholarUrl || void 0,
    scholarUserId: legacyUser.scholarUserId || void 0,
    orcidId: canonicalOrcid,
    verified: Boolean(legacyUser.verified ?? true),
    provider: "orcid",
    createdAt: nowIso,
    updatedAt: nowIso
  });
}
function getAuthSecret() {
  return deriveAuthSecret({
    sessionSecret: process.env.SESSION_SECRET,
    authSecret: process.env.AUTH_SECRET,
    orcidClientSecret: (process.env.ORCID_CLIENT_SECRET || "").trim(),
    firebaseProjectId: firebase_applet_config_default.projectId,
    firebaseApiKey: firebase_applet_config_default.apiKey
  });
}
var _orcidStore = null;
function getOrcidStore() {
  if (!_orcidStore) {
    _orcidStore = new OrcidAccountStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirror: orcidAccountMirror,
      onPersistMirror: () => {
        persistScholarClaimsToDisk();
      }
    });
  }
  return _orcidStore;
}
var SOCIAL_STORE_FILE = path7.resolve(process.cwd(), "src/data/scholarSocial.json");
var _socialStore = null;
function getSocialStore() {
  if (!_socialStore) {
    _socialStore = new SocialNetworkStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirrorFilePath: SOCIAL_STORE_FILE,
      fallbackUsersProvider: () => Object.values(scholarClaimsData.users || {}).filter((u) => Boolean(u?.uid)).map((u) => ({
        uid: u.uid,
        name: u.displayName || u.orcidId || "Researcher",
        ...u.photoURL ? { photoURL: u.photoURL } : {},
        ...u.scholarUrl ? { scholarUrl: u.scholarUrl } : {},
        ...u.scholarUserId ? { scholarUserId: u.scholarUserId } : {},
        ...u.orcidId ? { orcidId: u.orcidId } : {},
        verified: Boolean(u.verified ?? true)
      }))
    });
  }
  return _socialStore;
}
var DEPARTMENTS_STORE_FILE = path7.resolve(process.cwd(), "src/data/departmentsStore.json");
var _departmentStore = null;
var _preRegisteredDeptsPromise = null;
function getDepartmentStore() {
  if (!_departmentStore) {
    _departmentStore = new DepartmentStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirrorFilePath: DEPARTMENTS_STORE_FILE
    });
  }
  return _departmentStore;
}
async function ensurePreRegisteredDepartments() {
  if (_preRegisteredDeptsPromise) return _preRegisteredDeptsPromise;
  _preRegisteredDeptsPromise = (async () => {
    const store = getDepartmentStore();
    try {
      const existingDepts = await store.listDepartments();
      for (const seed of PRE_REGISTERED_DEPARTMENTS) {
        const alreadyExists = existingDepts.some(
          (d) => isSameDepartmentIdentity(d, seed)
        );
        if (!alreadyExists) {
          const created = await store.createDepartment(seed);
          existingDepts.push(created);
        }
      }
      for (const designated of DESIGNATED_DEPARTMENT_OWNERS) {
        const match = existingDepts.find(
          (d) => isSameDepartmentIdentity(d, designated)
        );
        if (!match) continue;
        if (designated.ownerUid && match.ownerUid !== designated.ownerUid) {
          await store.transferDepartmentOwnership(
            match.departmentId,
            designated.ownerUid,
            designated.ownerName
          );
          dailyAnalysisCache.invalidateDepartment(match.departmentId);
        } else if (!designated.ownerUid && designated.pendingOwnerUid && designated.previousOwnerUids?.includes(match.ownerUid)) {
          await store.transferDepartmentOwnership(
            match.departmentId,
            designated.pendingOwnerUid,
            designated.ownerName
          );
          dailyAnalysisCache.invalidateDepartment(match.departmentId);
        }
      }
    } catch (err) {
      console.warn("[DepartmentStore] Pre-registration check skipped:", err);
    }
  })();
  return _preRegisteredDeptsPromise;
}
async function syncDesignatedDepartmentOwnership(dept, sessionUser) {
  if (!dept || !sessionUser) return dept;
  const userEmail = String(sessionUser.emailOrId || "").trim().toLowerCase();
  if (!userEmail) return dept;
  const designated = DESIGNATED_DEPARTMENT_OWNERS.find(
    (entry) => entry.ownerEmail.toLowerCase() === userEmail && isSameDepartmentIdentity(entry, dept)
  );
  if (!designated || dept.ownerUid === sessionUser.uid) {
    return dept;
  }
  const transferred = await getDepartmentStore().transferDepartmentOwnership(
    dept.departmentId,
    sessionUser.uid,
    sessionUser.name || designated.ownerName
  );
  dailyAnalysisCache.invalidateDepartment(dept.departmentId);
  return transferred;
}
function buildWorksDigestFromProfile(profile) {
  const cleanId = String(profile.scholarUserId || "").trim();
  if (!cleanId || !Array.isArray(profile.publications)) return null;
  const works = [...profile.publications].sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0)).slice(0, 60).map((p) => ({
    id: p.id,
    title: p.title,
    venue: p.venue,
    year: p.year,
    citations: p.citations || 0,
    quartile: p.quartile,
    type: p.type,
    ...p.doi ? { doi: p.doi } : {},
    ...p.url ? { url: p.url } : {},
    coAuthorNames: (p.coAuthors || []).map((c) => c.name).filter((n) => Boolean(n && !isSameResearcherName2(n, profile.name))).slice(0, 8)
  }));
  const coAuthorMap = /* @__PURE__ */ new Map();
  for (const pub of profile.publications) {
    for (const ca of pub.coAuthors || []) {
      const cleanName = String(ca.name || "").trim();
      if (!cleanName || isSameResearcherName2(cleanName, profile.name)) continue;
      const key = normalizeResearcherKey(cleanName);
      if (!key) continue;
      const existing = coAuthorMap.get(key);
      if (!existing) {
        coAuthorMap.set(key, {
          name: cleanName,
          ...ca.scholarUserId ? { scholarUserId: ca.scholarUserId } : {},
          ...ca.universityName ? { universityName: ca.universityName } : {},
          ...ca.country ? { country: ca.country } : {}
        });
      } else if (!existing.scholarUserId && ca.scholarUserId) {
        existing.scholarUserId = ca.scholarUserId;
      }
    }
  }
  return {
    scholarUserId: cleanId,
    name: profile.name,
    affiliation: profile.homeUniversity || profile.affiliation || "Academic Researcher",
    country: profile.homeCountry || "",
    avatarUrl: profile.avatarUrl,
    ...profile.orcid ? { orcid: profile.orcid } : {},
    ...Array.isArray(profile.fields) && profile.fields.length > 0 ? { fields: profile.fields.slice(0, 12) } : {},
    totalCitations: profile.officialMetrics?.totalCitations || 0,
    hIndex: profile.officialMetrics?.hIndex || 0,
    i10Index: profile.officialMetrics?.i10Index ?? 0,
    publicationCount: profile.publications.length,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    coAuthors: Array.from(coAuthorMap.values()).slice(0, 60),
    works
  };
}
function isLocalHostname(req) {
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").toLowerCase();
  return host.startsWith("localhost") || host.startsWith("127.0.0.1");
}
function setOrcidSessionCookie(res, baseUrl, user) {
  const sessionToken = createSignedSessionToken(
    { uid: user.uid, orcidId: user.orcidId, name: user.name, provider: user.provider },
    getAuthSecret()
  );
  res.append(
    "Set-Cookie",
    serializeCookie(ORCID_SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      secure: baseUrl.startsWith("https://"),
      sameSite: "Lax",
      path: "/",
      maxAgeSeconds: 7 * 24 * 60 * 60
    })
  );
}
function clearAuthCookie(res, name, baseUrl) {
  res.append(
    "Set-Cookie",
    serializeCookie(name, "", {
      httpOnly: true,
      secure: baseUrl.startsWith("https://"),
      sameSite: "Lax",
      path: "/",
      maxAgeSeconds: 0
    })
  );
}
var VERIFIED_BEARER_TOKEN_TTL_MS = 5 * 60 * 1e3;
var verifiedBearerTokenCache = /* @__PURE__ */ new Map();
var VERIFIED_SESSION_UID_TTL_MS = 2 * 60 * 1e3;
var verifiedSessionUidCache = /* @__PURE__ */ new Map();
function cacheVerifiedRecord(map, key, user, ttlMs) {
  if (map.size >= 500) {
    const now = Date.now();
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    if (map.size >= 500) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) map.delete(oldestKey);
    }
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, user });
}
function invalidateVerifiedUserCache(uid) {
  if (!uid) return;
  verifiedSessionUidCache.delete(uid);
  for (const [tokenHash, entry] of verifiedBearerTokenCache.entries()) {
    if (entry.user.uid === uid) {
      verifiedBearerTokenCache.delete(tokenHash);
    }
  }
}
async function verifySessionUserFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[ORCID_SESSION_COOKIE_NAME];
  if (rawToken) {
    const session = verifySignedSessionToken(rawToken, getAuthSecret());
    if (session?.uid) {
      const cachedCookieUser = verifiedSessionUidCache.get(session.uid);
      if (cachedCookieUser && cachedCookieUser.expiresAt > Date.now()) {
        return cachedCookieUser.user;
      }
      const lookup = await getOrcidStore().getUserLookupResult(session.uid);
      if (lookup.status === "FOUND") {
        cacheVerifiedRecord(
          verifiedSessionUidCache,
          session.uid,
          lookup.user,
          VERIFIED_SESSION_UID_TTL_MS
        );
        return lookup.user;
      }
      if (lookup.status === "UNAVAILABLE") {
        const canonicalOrcid = normalizeOrcidId(session.orcidId) || void 0;
        return {
          uid: session.uid,
          name: session.name || canonicalOrcid || "Researcher",
          emailOrId: canonicalOrcid || session.uid,
          ...canonicalOrcid ? { orcidId: canonicalOrcid } : {},
          verified: Boolean(canonicalOrcid || session.provider !== "email"),
          provider: session.provider
        };
      }
    }
  }
  const authHeader = String(req.headers.authorization || "").trim();
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      const tokenHash = crypto3.createHash("sha256").update(idToken).digest("hex");
      const cachedBearer = verifiedBearerTokenCache.get(tokenHash);
      if (cachedBearer && cachedBearer.expiresAt > Date.now()) {
        return cachedBearer.user;
      }
      try {
        const resp = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebase_applet_config_default.apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken }),
            signal: AbortSignal.timeout(3500)
          }
        );
        if (resp.ok) {
          const data = await resp.json();
          const fbUser = data?.users?.[0];
          if (fbUser?.localId && fbUser.emailVerified !== false) {
            const safeUid = fbUser.localId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 128);
            const lookup = await getOrcidStore().getUserLookupResult(safeUid);
            const resolvedUser = lookup.status === "FOUND" ? {
              ...lookup.user,
              emailOrId: lookup.user.emailOrId && lookup.user.emailOrId.includes("@") ? lookup.user.emailOrId : fbUser.email || lookup.user.emailOrId
            } : {
              uid: safeUid,
              name: fbUser.displayName || fbUser.email || "Researcher",
              emailOrId: fbUser.email || safeUid,
              photoURL: fbUser.photoUrl || "",
              verified: true,
              provider: "google"
            };
            cacheVerifiedRecord(
              verifiedBearerTokenCache,
              tokenHash,
              resolvedUser,
              VERIFIED_BEARER_TOKEN_TTL_MS
            );
            return resolvedUser;
          }
        }
      } catch {
      }
    }
  }
  return null;
}
function escapeHtml(text) {
  return String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function serializeForInlineScript(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function getPublicBaseUrl(req) {
  return resolvePublicBaseUrl({
    appUrlEnv: process.env.APP_URL,
    headers: req.headers,
    protocol: req.protocol
  });
}
function parseOrcidRecordJson(orcidId, data) {
  const names = [];
  const employments = [];
  const works = [];
  const researcherUrls = [];
  const person = data?.person || {};
  const nameObj = person?.name || {};
  const given = nameObj["given-names"]?.value || "";
  const family = nameObj["family-name"]?.value || "";
  const credit = nameObj["credit-name"]?.value || "";
  if (given && family) names.push(`${given} ${family}`.trim());
  if (family && given) names.push(`${family} ${given}`.trim());
  if (credit) names.push(credit.trim());
  if (given && !family) names.push(given.trim());
  if (family && !given) names.push(family.trim());
  const otherNames = person["other-names"]?.["other-name"] || [];
  for (const o of otherNames) {
    if (o?.content) names.push(o.content.trim());
  }
  const empGroups = data["activities-summary"]?.employments?.["affiliation-group"] || [];
  for (const g of empGroups) {
    for (const s of g?.summaries || []) {
      const org = s?.["employment-summary"]?.organization?.name;
      if (org) employments.push(org.trim());
    }
  }
  const workGroups = data["activities-summary"]?.works?.group || [];
  for (const g of workGroups.slice(0, 50)) {
    for (const w of g?.["work-summary"] || []) {
      const title = w?.title?.title?.value;
      if (title) works.push(title.trim());
    }
  }
  const urls = person["researcher-urls"]?.["researcher-url"] || [];
  for (const u of urls) {
    const rawUrl = u?.url?.value;
    const labelVal = u?.["url-name"]?.value;
    if (rawUrl) researcherUrls.push(String(rawUrl).trim());
    if (labelVal && labelVal !== rawUrl) researcherUrls.push(String(labelVal).trim());
  }
  return { orcidId, names, employments, works, researcherUrls };
}
async function fetchOrcidPublicRecord(cleanOrcid) {
  try {
    const resp = await fetch(
      `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/record`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "ScholarLens/2.0 (Academic Identity Verification; https://scholarlens.org)"
        },
        signal: AbortSignal.timeout(6e3)
      }
    );
    if (!resp.ok) {
      if (resp.status === 404) return null;
      const retry = await fetch(
        `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/record`,
        {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(6e3)
        }
      );
      if (!retry.ok) return null;
      return parseOrcidRecordJson(cleanOrcid, await retry.json());
    }
    return parseOrcidRecordJson(cleanOrcid, await resp.json());
  } catch {
    return null;
  }
}
async function getOrBuildProfileForVerification(scholarUserId, authorName) {
  const result = await buildLiveResearcherProfile(
    scholarUserId,
    authorName || ""
  );
  return result?.profile || null;
}
var NAME_PREFIX_WORDS = /* @__PURE__ */ new Set([
  "md",
  "mohammad",
  "muhammad",
  "mohammed",
  "mohamed",
  "al",
  "ul",
  "ur",
  "bin",
  "binti",
  "abdul",
  "abdullah",
  "abdulla",
  "syed",
  "sk",
  "sheikh",
  "dewan",
  "mir",
  "kazi",
  "shah"
]);
function verifyAuthenticityBetweenOrcidAndScholar(orcidData, scholarProfile) {
  const scholarNameClean = stripAcademicHonorifics2(scholarProfile.name).toLowerCase().trim();
  const scholarTokens = scholarNameClean.split(/\s+/).filter((w) => w.length >= 2);
  const cleanScholarId = scholarProfile.scholarUserId.toLowerCase().trim();
  let matchedDirectUrl = false;
  for (const u of orcidData.researcherUrls) {
    const lowerU = u.toLowerCase();
    if (lowerU.includes("scholar.google.") && (lowerU.includes(`user=${cleanScholarId}`) || lowerU.includes(cleanScholarId))) {
      matchedDirectUrl = true;
      break;
    }
  }
  let bestNameMatch;
  let nameMatchScore = 0;
  for (const rawOrcidName of orcidData.names) {
    const cleanOrcidName = stripAcademicHonorifics2(rawOrcidName).toLowerCase().trim();
    if (!cleanOrcidName) continue;
    if (isStrictSameResearcherForAvatar(cleanOrcidName, scholarNameClean)) {
      nameMatchScore = Math.max(nameMatchScore, 95);
      bestNameMatch = rawOrcidName;
    }
    const orcidTokens = cleanOrcidName.split(/\s+/).filter((w) => w.length >= 2);
    const commonTokens = orcidTokens.filter((t) => scholarTokens.includes(t));
    if (commonTokens.length >= 2) {
      nameMatchScore = Math.max(nameMatchScore, 90);
      bestNameMatch = rawOrcidName;
    } else if (commonTokens.length === 1 && orcidTokens.length >= 1 && scholarTokens.length >= 1) {
      const token = commonTokens[0];
      if (!NAME_PREFIX_WORDS.has(token) && token.length >= 4) {
        nameMatchScore = Math.max(nameMatchScore, 70);
        if (!bestNameMatch) bestNameMatch = rawOrcidName;
      }
    }
  }
  const normalizeTitle = (t) => t.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const scholarTitleTokensList = (scholarProfile.publications || []).slice(0, 100).map((p) => {
    return new Set(
      normalizeTitle(p.title).split(" ").filter((w) => w.length >= 4)
    );
  });
  let matchedWorksCount = 0;
  for (const orcidWorkTitle of orcidData.works) {
    const orcidTokens = new Set(
      normalizeTitle(orcidWorkTitle).split(" ").filter((w) => w.length >= 4)
    );
    if (orcidTokens.size < 3) continue;
    for (const scholarTokensSet of scholarTitleTokensList) {
      let intersection = 0;
      for (const t of orcidTokens) {
        if (scholarTokensSet.has(t)) intersection++;
      }
      const jaccard = intersection / Math.max(orcidTokens.size, scholarTokensSet.size);
      if (jaccard >= 0.55 || intersection >= 5) {
        matchedWorksCount++;
        break;
      }
    }
    if (matchedWorksCount >= 3) break;
  }
  let matchedAffiliation;
  const scholarUniClean = (scholarProfile.homeUniversity || scholarProfile.affiliation || "").toLowerCase();
  for (const emp of orcidData.employments) {
    const empLower = emp.toLowerCase();
    const uniTokens = scholarUniClean.split(/\s+/).filter(
      (w) => w.length >= 4 && !["university", "institute", "department", "faculty"].includes(w)
    );
    if (uniTokens.some((t) => empLower.includes(t))) {
      matchedAffiliation = emp;
      break;
    }
  }
  let isVerified = false;
  let reason = "";
  let overallScore = 0;
  if (matchedDirectUrl) {
    isVerified = true;
    overallScore = 100;
    reason = "Direct Google Scholar profile link verified on ORCID record.";
  } else if (nameMatchScore >= 80 && matchedWorksCount >= 1) {
    isVerified = true;
    overallScore = 95;
    reason = `Verified: Researcher name and ${matchedWorksCount} publication(s) match between ORCID and Google Scholar.`;
  } else if (nameMatchScore >= 80 && matchedAffiliation) {
    isVerified = true;
    overallScore = 90;
    reason = `Verified: Researcher name and institutional affiliation (${matchedAffiliation}) match between ORCID and Google Scholar.`;
  } else if (nameMatchScore >= 90) {
    isVerified = true;
    overallScore = 85;
    reason = "Verified: Exact researcher identity and author name confirmed on ORCID.";
  } else if (nameMatchScore < 50) {
    isVerified = false;
    overallScore = 10;
    reason = `Name mismatch: ORCID name (${orcidData.names.join(", ") || "Unknown"}) does not match Google Scholar profile (${scholarProfile.name}).`;
  } else {
    isVerified = false;
    overallScore = 40;
    reason = "Insufficient verification signals: Name similarity is weak, and no shared publications or institutions were found.";
  }
  return {
    verified: isVerified,
    score: overallScore,
    reason,
    matchedDetails: {
      matchedName: bestNameMatch,
      matchedWorksCount,
      matchedAffiliation,
      matchedDirectUrl
    }
  };
}
function parseRequiredScholarInput(rawInput) {
  const parsed = parseStrictGoogleScholarProfileInput(String(rawInput || "").trim());
  if (!parsed.valid || !parsed.userId) {
    return {
      ok: false,
      error: parsed.error || "Please enter a valid Google Scholar profile link (e.g. https://scholar.google.com/citations?user=...) or Scholar ID before continuing to ORCID."
    };
  }
  const scholarUserId = parsed.userId.trim();
  return {
    ok: true,
    scholarUserId,
    ...parsed.queryName?.trim() ? { scholarQueryName: parsed.queryName.trim() } : {},
    scholarUrl: `https://scholar.google.com/citations?user=${scholarUserId}`
  };
}
async function verifyOrcidMatchesGoogleScholar(params) {
  const scholarUserId = params.scholarUserId.trim();
  const scholarUrl = `https://scholar.google.com/citations?user=${scholarUserId}`;
  const existingClaim = await getOrcidStore().getScholarClaim(scholarUserId) || scholarClaimsData.claims[scholarUserId] || null;
  if (existingClaim && existingClaim.orcidId !== params.orcidId) {
    throw new OrcidConflictError(
      `This Google Scholar profile has already been claimed and verified by another authentic researcher (ORCID: ${existingClaim.orcidId.slice(
        0,
        4
      )}****${existingClaim.orcidId.slice(-4)}).`
    );
  }
  const [scholarProfile, rawOrcidRecord] = await Promise.all([
    getOrBuildProfileForVerification(scholarUserId, params.scholarQueryName),
    fetchOrcidPublicRecord(params.orcidId)
  ]);
  if (!scholarProfile) {
    throw new OrcidUnauthorizedError(
      `Could not retrieve Google Scholar profile for ID '${scholarUserId}'. Account creation rejected.`
    );
  }
  const fallbackName = String(params.orcidFallbackName || "").trim();
  const hasUsableFallbackName = Boolean(fallbackName && fallbackName !== params.orcidId);
  let effectiveOrcidData = rawOrcidRecord;
  if (effectiveOrcidData) {
    if (hasUsableFallbackName && !effectiveOrcidData.names.some((n) => n.toLowerCase() === fallbackName.toLowerCase())) {
      effectiveOrcidData = {
        ...effectiveOrcidData,
        names: [...effectiveOrcidData.names, fallbackName]
      };
    }
  } else if (hasUsableFallbackName) {
    effectiveOrcidData = {
      orcidId: params.orcidId,
      names: [fallbackName],
      employments: [],
      works: [],
      researcherUrls: []
    };
  }
  if (!effectiveOrcidData) {
    throw new OrcidUnauthorizedError(
      `ORCID iD '${params.orcidId}' details could not be retrieved from the official ORCID registry to verify profile ownership.`
    );
  }
  const isSyntheticEmptyStub = scholarProfile.name.trim().toLowerCase() === scholarUserId.toLowerCase() && (scholarProfile.publications?.length || 0) === 0;
  const authCheck = verifyAuthenticityBetweenOrcidAndScholar(
    effectiveOrcidData,
    scholarProfile
  );
  if (isSyntheticEmptyStub && !authCheck.matchedDetails.matchedDirectUrl) {
    throw new OrcidUnauthorizedError(
      `Could not load Google Scholar profile metadata for '${scholarUserId}' to verify ownership against your ORCID account. Account creation rejected.`
    );
  }
  if (!authCheck.verified) {
    throw new OrcidUnauthorizedError(
      `Verification failed: Your ORCID profile does not match the submitted Google Scholar profile (${scholarProfile.name || scholarUserId}). ${authCheck.reason} Account creation was rejected.`
    );
  }
  return {
    scholarUserId,
    scholarUrl,
    scholarProfile,
    authCheck
  };
}
function getEffectiveOrcidConfig(req) {
  const envClientId = (process.env.ORCID_CLIENT_ID || "").trim();
  const envClientSecret = (process.env.ORCID_CLIENT_SECRET || "").trim();
  const savedConfig = scholarClaimsData.config || {};
  const rawClientId = envClientId && envClientId !== "MY_ORCID_CLIENT_ID" ? envClientId : (savedConfig.orcidClientId || "").trim();
  const rawClientSecret = envClientSecret && envClientSecret !== "MY_ORCID_CLIENT_SECRET" ? envClientSecret : (savedConfig.orcidClientSecret || "").trim();
  const environment = process.env.ORCID_ENVIRONMENT === "sandbox" ? "sandbox" : savedConfig.orcidEnvironment === "sandbox" ? "sandbox" : "production";
  const clientIdCheck = validateOrcidClientId(rawClientId);
  const clientId = clientIdCheck.valid ? clientIdCheck.clientId : "";
  const hasSecret = Boolean(
    rawClientSecret && rawClientSecret !== "MY_ORCID_CLIENT_SECRET" && rawClientSecret.length > 5
  );
  const clientSecret = hasSecret ? rawClientSecret : "";
  const isConfigured = Boolean(clientIdCheck.valid && hasSecret);
  const configError = !clientIdCheck.valid ? clientIdCheck.error : !hasSecret ? "ORCID_CLIENT_SECRET is missing or invalid. Copy your Client Secret from ORCID Developer Tools." : void 0;
  const endpoints = getOrcidEndpoints(environment);
  const baseUrl = getPublicBaseUrl(req);
  const redirectUri = `${baseUrl}/auth/orcid/callback`;
  return {
    clientId,
    clientSecret,
    environment,
    isConfigured,
    configError,
    configuredViaEnv: Boolean(
      envClientId && envClientId !== "MY_ORCID_CLIENT_ID" && envClientSecret && envClientSecret !== "MY_ORCID_CLIENT_SECRET"
    ),
    domain: endpoints.baseDomain,
    endpoints,
    baseUrl,
    redirectUri
  };
}
function buildOrcidAuthorizationRequest(req, res, config, options = {}) {
  const { stateToken, payload } = createSignedOAuthState(
    {
      redirectUri: config.redirectUri,
      env: config.environment,
      mode: options.mode === "redirect" ? "redirect" : "popup",
      linkUid: options.linkUid,
      scholarUserId: options.scholarUserId,
      scholarQueryName: options.scholarQueryName
    },
    getAuthSecret()
  );
  res.append(
    "Set-Cookie",
    serializeCookie(ORCID_STATE_COOKIE_NAME, payload.csrf, {
      httpOnly: true,
      secure: config.baseUrl.startsWith("https://"),
      sameSite: "Lax",
      path: "/",
      maxAgeSeconds: 10 * 60
    })
  );
  const authParams = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    scope: "openid",
    redirect_uri: config.redirectUri,
    state: stateToken,
    nonce: payload.nonce
  });
  return `${config.endpoints.authorizeUrl}?${authParams.toString()}`;
}
app.get("/api/auth/orcid/url", async (req, res) => {
  const config = getEffectiveOrcidConfig(req);
  const mode = req.query.mode === "redirect" ? "redirect" : "popup";
  const wantsLink = req.query.link === "1" || req.query.link === "true";
  if (!config.isConfigured) {
    res.json({
      url: `${config.baseUrl}/auth/orcid/setup`,
      configured: false,
      configError: config.configError,
      redirectUri: config.redirectUri,
      environment: config.environment,
      mode
    });
    return;
  }
  const rawScholarInput = String(
    req.query.scholarInput || req.query.scholarUrl || req.query.scholarUserId || ""
  ).trim();
  const parsedScholar = parseRequiredScholarInput(rawScholarInput);
  if (!parsedScholar.ok) {
    res.status(400).json({ error: parsedScholar.error });
    return;
  }
  let linkUid;
  if (wantsLink) {
    const existingSession = await verifySessionUserFromRequest(req);
    if (existingSession?.uid) {
      linkUid = existingSession.uid;
    }
  }
  const authUrl = buildOrcidAuthorizationRequest(req, res, config, {
    mode,
    linkUid,
    scholarUserId: parsedScholar.scholarUserId,
    scholarQueryName: parsedScholar.scholarQueryName
  });
  res.json({
    url: authUrl,
    configured: true,
    redirectUri: config.redirectUri,
    environment: config.environment,
    mode,
    scholarUserId: parsedScholar.scholarUserId
  });
});
app.get(["/auth/orcid/authorize", "/auth/orcid/login"], async (req, res) => {
  const config = getEffectiveOrcidConfig(req);
  const mode = req.query.mode === "popup" ? "popup" : "redirect";
  if (!config.isConfigured) {
    res.redirect(`${config.baseUrl}/auth/orcid/setup`);
    return;
  }
  const rawScholarInput = String(
    req.query.scholarInput || req.query.scholarUrl || req.query.scholarUserId || ""
  ).trim();
  const parsedScholar = parseRequiredScholarInput(rawScholarInput);
  if (!parsedScholar.ok) {
    if (mode === "popup") {
      res.status(400).send(renderOrcidCallbackHtml({ ok: false, error: parsedScholar.error }));
    } else {
      res.redirect(302, `/?orcid_auth_error=${encodeURIComponent(parsedScholar.error)}`);
    }
    return;
  }
  const authUrl = buildOrcidAuthorizationRequest(req, res, config, {
    mode,
    scholarUserId: parsedScholar.scholarUserId,
    scholarQueryName: parsedScholar.scholarQueryName
  });
  res.redirect(authUrl);
});
app.post("/api/auth/orcid/save-config", (req, res) => {
  const currentConfig = getEffectiveOrcidConfig(req);
  if (currentConfig.configuredViaEnv) {
    res.status(403).json({
      error: "ORCID credentials are managed via server environment variables."
    });
    return;
  }
  if (!isLocalHostname(req)) {
    res.status(403).json({
      error: "Runtime credential setup is restricted to localhost. Configure ORCID_CLIENT_ID and ORCID_CLIENT_SECRET in your deployment environment variables."
    });
    return;
  }
  const { clientId, clientSecret, environment } = req.body || {};
  const cleanClientId = String(clientId || "").trim();
  const cleanClientSecret = String(clientSecret || "").trim();
  const cleanEnv = environment === "sandbox" ? "sandbox" : "production";
  const clientIdCheck = validateOrcidClientId(cleanClientId);
  if (!clientIdCheck.valid) {
    res.status(400).json({
      error: clientIdCheck.error || "Please enter a valid ORCID Client ID (e.g. APP-1234567890ABCDEF)."
    });
    return;
  }
  if (!cleanClientSecret || cleanClientSecret.length < 5) {
    res.status(400).json({
      error: "Please enter your ORCID Client Secret."
    });
    return;
  }
  scholarClaimsData.config = {
    orcidClientId: clientIdCheck.clientId,
    orcidClientSecret: cleanClientSecret,
    orcidEnvironment: cleanEnv
  };
  persistScholarClaimsToDisk();
  const updatedConfig = getEffectiveOrcidConfig(req);
  const authUrl = buildOrcidAuthorizationRequest(req, res, updatedConfig, { mode: "popup" });
  res.json({
    success: true,
    authUrl
  });
});
app.get(
  ["/auth/orcid/setup", "/auth/orcid/bridge", "/auth/orcid/bridge/"],
  (req, res) => {
    const config = getEffectiveOrcidConfig(req);
    if (config.isConfigured) {
      const authUrl = buildOrcidAuthorizationRequest(req, res, config, { mode: "popup" });
      res.redirect(authUrl);
      return;
    }
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect Official ORCID OAuth</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 24px;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.05);
      max-width: 520px;
      width: 100%;
      padding: 36px 32px 32px 32px;
    }
    .header {
      text-align: center;
      margin-bottom: 24px;
    }
    .logo {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: #A6CE39;
      color: #ffffff;
      font-weight: 800;
      font-size: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 16px;
    }
    h2 {
      font-size: 21px;
      margin: 0 0 8px 0;
      color: #0f172a;
      font-weight: 700;
    }
    .subtitle {
      font-size: 13px;
      color: #475569;
      line-height: 1.45;
    }
    .uri-box {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 12px;
      margin: 20px 0;
      text-align: left;
    }
    .uri-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      font-weight: 700;
      color: #475569;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .uri-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      color: #0369a1;
      word-break: break-all;
      line-height: 1.4;
    }
    .copy-btn {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 11px;
      font-weight: 600;
      color: #334155;
      cursor: pointer;
    }
    .copy-btn:hover { background: #f8fafc; }
    .form-group {
      margin-bottom: 14px;
      text-align: left;
    }
    label {
      display: block;
      font-size: 12.5px;
      color: #1e293b;
      margin-bottom: 5px;
      font-weight: 600;
    }
    input[type="text"], input[type="password"] {
      width: 100%;
      padding: 9px 12px;
      font-size: 13.5px;
      font-family: ui-monospace, monospace;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      outline: none;
      background: #ffffff;
      color: #0f172a;
    }
    input:focus {
      border-color: #0284c7;
      box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.15);
    }
    .radio-group {
      display: flex;
      gap: 16px;
      margin-top: 4px;
      font-size: 13px;
    }
    .radio-group label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 500;
      cursor: pointer;
    }
    .btn {
      width: 100%;
      background: #004e64;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 12px 16px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      margin-top: 14px;
      transition: background 0.15s;
    }
    .btn:hover { background: #003e50; }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .status {
      margin-top: 12px;
      font-size: 12.5px;
      padding: 8px 12px;
      border-radius: 6px;
      display: none;
      line-height: 1.4;
    }
    .status.error {
      display: block;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #b91c1c;
    }
    .status.loading {
      display: block;
      background: #f0fdf4;
      border: 1px solid #bbf7d0;
      color: #166534;
    }
    .footer-help {
      margin-top: 18px;
      font-size: 12px;
      color: #64748b;
      line-height: 1.4;
    }
    .footer-help a {
      color: #0284c7;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="logo">iD</div>
      <h2>Connect Official ORCID OAuth</h2>
      <p class="subtitle">To authenticate passwords directly on orcid.org without third-party exposure, connect your free ORCID Developer credentials.</p>
    </div>

    <div class="uri-box">
      <div class="uri-label">
        <span>Required Redirect URI for ORCID</span>
        <button id="copyBtn" class="copy-btn" type="button">Copy</button>
      </div>
      <div id="redirectUriText" class="uri-code">${escapeHtml(config.redirectUri)}</div>
    </div>

    ${isLocalHostname(req) ? `${(process.env.ORCID_CLIENT_ID || scholarClaimsData.config?.orcidClientId) && config.configError ? `<div class="status error" style="display:block; margin-bottom: 14px;"><strong>Configuration Issue:</strong> ${escapeHtml(config.configError)}</div>` : `<div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e40af; border-radius:8px; padding:10px 12px; font-size:12px; line-height:1.45; margin-bottom:14px;"><strong>Site Owner Setup Only:</strong> Enter your ORCID Developer Tools <strong>OAuth Application Client ID</strong> (starts with <code>APP-...</code>), not your personal <code>0000-...</code> ORCID profile URL.</div>`}<form id="configForm">` : `<div class="status error" style="display:block; margin-bottom: 14px;">
            <strong>Production Configuration Required:</strong> ${escapeHtml(
      config.configError || "Configure ORCID_CLIENT_ID (starting with APP-...) and ORCID_CLIENT_SECRET in your Vercel Environment Variables, then redeploy."
    )}
          </div><form id="configForm" style="display:none;">`}
      <div class="form-group">
        <label for="clientId">ORCID OAuth Client ID (starts with APP-)</label>
        <input id="clientId" type="text" placeholder="APP-1234567890ABCDEF" pattern="^APP-[A-Za-z0-9]{12,32}$" required />
      </div>
      <div class="form-group">
        <label for="clientSecret">ORCID Client Secret</label>
        <input id="clientSecret" type="password" placeholder="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" required />
      </div>
      <div class="form-group">
        <label>ORCID Environment (must match where you created the APP-... client)</label>
        <div class="radio-group">
          <label>
            <input type="radio" name="env" value="production" checked /> Production (orcid.org)
          </label>
          <label>
            <input type="radio" name="env" value="sandbox" /> Sandbox (sandbox.orcid.org)
          </label>
        </div>
      </div>

      <button type="submit" id="saveBtn" class="btn">
        Save &amp; Continue to Official ORCID Sign-In
      </button>
      <div id="status" class="status"></div>
    </form>

    <div class="footer-help">
      Site owners: get OAuth credentials at <a href="https://orcid.org/developer-tools" target="_blank" rel="noopener">orcid.org/developer-tools</a> (or <a href="https://sandbox.orcid.org/developer-tools" target="_blank" rel="noopener">sandbox.orcid.org/developer-tools</a>), add the Redirect URI above, and paste the generated <code>APP-...</code> Client ID &amp; Client Secret.
    </div>
  </div>

  <script>
    const copyBtn = document.getElementById('copyBtn');
    const redirectUriText = document.getElementById('redirectUriText').innerText;
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(redirectUriText).then(() => {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
      });
    });

    const form = document.getElementById('configForm');
    const saveBtn = document.getElementById('saveBtn');
    const status = document.getElementById('status');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const clientId = document.getElementById('clientId').value.trim();
      const clientSecret = document.getElementById('clientSecret').value.trim();
      const env = document.querySelector('input[name="env"]:checked').value;

      if (/orcid.org/i.test(clientId) || /^d{4}-d{4}-d{4}-[dX]{4}$/i.test(clientId)) {
        status.className = 'status error';
        status.textContent = 'Do not enter your personal ORCID iD or profile URL here. Obtain an OAuth Application Client ID starting with "APP-" from ORCID Developer Tools.';
        return;
      }
      if (!/^APP-[A-Za-z0-9]{12,32}$/.test(clientId)) {
        status.className = 'status error';
        status.textContent = 'ORCID Client ID must start with "APP-" followed by 12-32 alphanumeric characters (from ORCID Developer Tools).';
        return;
      }

      status.className = 'status loading';
      status.textContent = 'Saving configuration and redirecting to ORCID...';
      saveBtn.disabled = true;

      try {
        const resp = await fetch('/api/auth/orcid/save-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, clientSecret, environment: env })
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) {
          throw new Error(data.error || 'Failed to save configuration');
        }

        // Immediately redirect the popup window to official ORCID sign-in
        window.location.href = data.authUrl;
      } catch (err) {
        status.className = 'status error';
        status.textContent = err.message || 'Error saving configuration';
        saveBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`);
  }
);
function renderOrcidCallbackHtml(params) {
  const safeMessage = params.ok ? {
    type: "ORCID_AUTH_SUCCESS",
    user: params.user,
    orcidId: params.user?.orcidId || "",
    name: params.user?.name || "",
    isNewAccount: Boolean(params.isNewAccount)
  } : {
    type: "ORCID_AUTH_ERROR",
    error: params.error || "ORCID authentication failed."
  };
  const fallbackRedirect = params.ok ? "/?orcid_auth=success" : `/?orcid_auth_error=${encodeURIComponent(params.error || "ORCID authentication failed.")}`;
  const heading = params.ok ? "ORCID Authentication Successful" : "ORCID Authentication Failed";
  const subtext = params.ok ? `Signed in as ${params.user?.name || params.user?.orcidId || "Researcher"}. Completing sign-in...` : params.error || "Could not complete ORCID authentication.";
  const headingColor = params.ok ? "#0f172a" : "#e11d48";
  const badge = params.ok ? "\u2705" : "\u26A0\uFE0F";
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ORCID Authentication \u2014 ScholarLens</title>
  </head>
  <body style="font-family: system-ui, -apple-system, sans-serif; text-align: center; padding: 48px 24px; color: #334155; background: #f8fafc;">
    <div style="max-width: 420px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px; box-shadow: 0 4px 24px rgba(15, 23, 42, 0.06);">
      <div style="font-size: 32px; margin-bottom: 12px;">${badge}</div>
      <h3 style="color: ${headingColor}; margin: 0 0 8px 0; font-size: 18px;">${escapeHtml(heading)}</h3>
      <p style="color: #64748b; font-size: 14px; line-height: 1.5; margin: 0 0 20px 0;">${escapeHtml(subtext)}</p>
      <a href="${escapeHtml(fallbackRedirect)}" style="display: inline-block; background: #0f172a; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; padding: 10px 18px; border-radius: 10px;">
        Continue to ScholarLens
      </a>
    </div>
    <script>
      (function() {
        var payload = ${serializeForInlineScript(safeMessage)};
        var fallbackUrl = ${serializeForInlineScript(fallbackRedirect)};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, window.location.origin);
            setTimeout(function() { window.close(); }, 180);
            return;
          }
        } catch (e) {}
        setTimeout(function() {
          window.location.replace(fallbackUrl);
        }, ${params.ok ? "200" : "2200"});
      })();
    </script>
  </body>
</html>`;
}
app.get(
  ["/auth/orcid/callback", "/auth/orcid/callback/"],
  async (req, res) => {
    const config = getEffectiveOrcidConfig(req);
    const code = String(req.query.code || "").trim();
    const stateParam = String(req.query.state || "").trim();
    const oauthError = String(req.query.error || "").trim();
    const oauthErrorDesc = String(req.query.error_description || "").trim();
    const cookies = parseCookies(req.headers.cookie);
    const csrfCookie = cookies[ORCID_STATE_COOKIE_NAME];
    clearAuthCookie(res, ORCID_STATE_COOKIE_NAME, config.baseUrl);
    if (oauthError || !code) {
      const reason = oauthError === "access_denied" ? "ORCID sign-in was cancelled." : oauthErrorDesc || oauthError || "No authorization code was returned by ORCID.";
      res.status(400).send(renderOrcidCallbackHtml({ ok: false, error: reason }));
      return;
    }
    const verifiedState = verifySignedOAuthState(stateParam, getAuthSecret(), {
      expectedCsrf: csrfCookie
    });
    if (!verifiedState) {
      res.status(400).send(
        renderOrcidCallbackHtml({
          ok: false,
          error: "OAuth security verification failed (invalid or expired state). Please try Continue with ORCID again."
        })
      );
      return;
    }
    if (!config.isConfigured || config.environment !== verifiedState.env) {
      res.status(500).send(
        renderOrcidCallbackHtml({
          ok: false,
          error: config.configError || "ORCID OAuth credentials are not configured on the server."
        })
      );
      return;
    }
    try {
      const tokenData = await exchangeOrcidAuthorizationCode({
        code,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        redirectUri: verifiedState.redirectUri,
        env: verifiedState.env
      });
      const verifiedIdentity = await verifyAndResolveOrcidIdentity({
        tokenData,
        clientId: config.clientId,
        env: verifiedState.env,
        expectedNonce: verifiedState.nonce
      });
      if (!verifiedState.scholarUserId) {
        throw new OrcidValidationError(
          "A valid Google Scholar profile link or Scholar ID is required before signing in with ORCID."
        );
      }
      const matchResult = await verifyOrcidMatchesGoogleScholar({
        orcidId: verifiedIdentity.orcidId,
        orcidFallbackName: verifiedIdentity.name,
        scholarUserId: verifiedState.scholarUserId,
        scholarQueryName: verifiedState.scholarQueryName
      });
      const { user, isNewAccount } = await getOrcidStore().authenticateOrRegisterOrcidUser({
        orcidId: verifiedIdentity.orcidId,
        verifiedName: verifiedIdentity.name,
        linkToUid: verifiedState.linkUid,
        scholarUserId: matchResult.scholarUserId,
        scholarUrl: matchResult.scholarUrl,
        photoURL: matchResult.scholarProfile.avatarUrl || void 0
      });
      const persistedClaim = await getOrcidStore().upsertScholarClaim({
        scholarUserId: matchResult.scholarUserId,
        orcidId: verifiedIdentity.orcidId,
        claimedByUid: user.uid,
        researcherName: matchResult.scholarProfile.name || user.name || verifiedIdentity.orcidId,
        scholarUrl: matchResult.scholarUrl
      });
      scholarClaimsData.claims[matchResult.scholarUserId] = {
        scholarUserId: persistedClaim.scholarUserId,
        orcidId: persistedClaim.orcidId,
        claimedByUid: persistedClaim.claimedByUid,
        researcherName: persistedClaim.researcherName,
        scholarUrl: persistedClaim.scholarUrl || matchResult.scholarUrl,
        createdAt: persistedClaim.createdAt
      };
      persistScholarClaimsToDisk();
      setOrcidSessionCookie(res, config.baseUrl, user);
      if (verifiedState.mode === "redirect") {
        res.redirect(302, "/?orcid_auth=success");
        return;
      }
      res.send(
        renderOrcidCallbackHtml({
          ok: true,
          user,
          isNewAccount
        })
      );
    } catch (err) {
      const errorMsg = err instanceof OrcidConflictError || err instanceof OrcidUnauthorizedError || err instanceof OrcidValidationError ? err.message : String(err?.message || "ORCID token verification failed.");
      const status = err instanceof OrcidConflictError ? 409 : err instanceof OrcidUnauthorizedError ? 401 : 400;
      if (verifiedState.mode === "redirect") {
        res.redirect(302, `/?orcid_auth_error=${encodeURIComponent(errorMsg)}`);
        return;
      }
      res.status(status).send(renderOrcidCallbackHtml({ ok: false, error: errorMsg }));
    }
  }
);
app.get("/api/auth/session", async (req, res) => {
  const user = await verifySessionUserFromRequest(req);
  if (!user) {
    res.json({ authenticated: false, user: null });
    return;
  }
  if (!user.scholarUserId && user.name) {
    const autoScholarId = await resolveGoogleScholarIdByName(user.name);
    if (autoScholarId && isValidScholarId(autoScholarId)) {
      user.scholarUserId = autoScholarId;
      user.scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(autoScholarId)}&hl=en`;
    }
  }
  res.json({ authenticated: true, user });
});
app.post("/api/auth/logout", (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[ORCID_SESSION_COOKIE_NAME];
  if (rawToken) {
    const session = verifySignedSessionToken(rawToken, getAuthSecret());
    if (session?.uid) invalidateVerifiedUserCache(session.uid);
  }
  const baseUrl = getPublicBaseUrl(req);
  clearAuthCookie(res, ORCID_SESSION_COOKIE_NAME, baseUrl);
  res.json({ success: true });
});
app.post("/api/auth/profile", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Authentication required. Please sign in first." });
    return;
  }
  const { name, photoURL, scholarUrl } = req.body || {};
  let cleanScholarUrl = sessionUser.scholarUrl || "";
  let cleanScholarUserId = sessionUser.scholarUserId || "";
  if (scholarUrl !== void 0) {
    const trimmedScholar = String(scholarUrl || "").trim();
    if (sessionUser.provider === "orcid" && sessionUser.scholarUserId) {
      const parsedIncoming = trimmedScholar ? parseStrictGoogleScholarProfileInput(trimmedScholar) : null;
      const incomingId = parsedIncoming?.valid ? parsedIncoming.userId?.trim() || "" : "";
      if (!trimmedScholar || incomingId !== sessionUser.scholarUserId) {
        res.status(403).json({
          error: "Google Scholar profile is locked to your verified ORCID sign-in and cannot be changed."
        });
        return;
      }
    } else if (!trimmedScholar) {
      res.status(400).json({
        error: "Google Scholar profile link or ID is required."
      });
      return;
    } else {
      const parsed = parseStrictGoogleScholarProfileInput(trimmedScholar);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: parsed.error || "Please enter a valid Google Scholar profile link or ID."
        });
        return;
      }
      cleanScholarUserId = parsed.userId.trim();
      cleanScholarUrl = `https://scholar.google.com/citations?user=${cleanScholarUserId}`;
      const existingClaim = await getOrcidStore().getScholarClaim(cleanScholarUserId) || scholarClaimsData.claims[cleanScholarUserId] || null;
      if (existingClaim && existingClaim.claimedByUid !== sessionUser.uid) {
        res.status(409).json({
          error: "This Google Scholar profile has already been verified and claimed by another researcher account."
        });
        return;
      }
    }
  }
  const updated = await getOrcidStore().updateUserProfile(
    sessionUser.uid,
    {
      ...name !== void 0 ? { name: String(name || "").trim() } : {},
      ...photoURL !== void 0 ? { photoURL: String(photoURL || "").trim() } : {},
      scholarUrl: cleanScholarUrl,
      scholarUserId: cleanScholarUserId
    },
    sessionUser
  );
  if (!updated) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  invalidateVerifiedUserCache(sessionUser.uid);
  setOrcidSessionCookie(res, getPublicBaseUrl(req), updated);
  res.json({ success: true, user: updated });
});
app.delete("/api/auth/account", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  await getOrcidStore().deleteUserAccount(sessionUser.uid);
  invalidateVerifiedUserCache(sessionUser.uid);
  for (const [scholarId, claim] of Object.entries(scholarClaimsData.claims)) {
    if (claim.claimedByUid === sessionUser.uid || sessionUser.orcidId && claim.orcidId === sessionUser.orcidId) {
      delete scholarClaimsData.claims[scholarId];
    }
  }
  if (sessionUser.orcidId) {
    delete scholarClaimsData.users[sessionUser.orcidId];
  }
  persistScholarClaimsToDisk();
  const baseUrl = getPublicBaseUrl(req);
  clearAuthCookie(res, ORCID_SESSION_COOKIE_NAME, baseUrl);
  res.json({ success: true });
});
app.post("/api/auth/orcid/verify-claim", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser || !sessionUser.orcidId) {
    res.status(401).json({
      error: "Please complete official ORCID OAuth sign-in before claiming a Scholar profile."
    });
    return;
  }
  const cleanOrcid = sessionUser.orcidId;
  const { scholarInput } = req.body || {};
  const parsedScholar = parseRequiredScholarInput(String(scholarInput || ""));
  if (!parsedScholar.ok) {
    res.status(400).json({ error: parsedScholar.error });
    return;
  }
  try {
    const matchResult = await verifyOrcidMatchesGoogleScholar({
      orcidId: cleanOrcid,
      orcidFallbackName: sessionUser.name,
      scholarUserId: parsedScholar.scholarUserId,
      scholarQueryName: parsedScholar.scholarQueryName
    });
    const updatedUser = await getOrcidStore().updateUserProfile(
      sessionUser.uid,
      {
        scholarUserId: matchResult.scholarUserId,
        scholarUrl: matchResult.scholarUrl,
        photoURL: sessionUser.photoURL || matchResult.scholarProfile.avatarUrl || ""
      },
      sessionUser
    );
    const persistedClaim = await getOrcidStore().upsertScholarClaim({
      scholarUserId: matchResult.scholarUserId,
      orcidId: cleanOrcid,
      claimedByUid: sessionUser.uid,
      researcherName: updatedUser?.name || matchResult.scholarProfile.name || cleanOrcid,
      scholarUrl: matchResult.scholarUrl
    });
    scholarClaimsData.claims[matchResult.scholarUserId] = {
      scholarUserId: persistedClaim.scholarUserId,
      orcidId: persistedClaim.orcidId,
      claimedByUid: persistedClaim.claimedByUid,
      researcherName: persistedClaim.researcherName,
      scholarUrl: persistedClaim.scholarUrl || matchResult.scholarUrl,
      createdAt: persistedClaim.createdAt
    };
    persistScholarClaimsToDisk();
    res.json({
      success: true,
      verified: true,
      message: matchResult.authCheck.reason,
      user: updatedUser,
      profile: matchResult.scholarProfile
    });
  } catch (err) {
    const status = err instanceof OrcidConflictError ? 409 : 400;
    res.status(status).json({
      error: String(err?.message || "Authenticity verification failed.")
    });
  }
});
app.post("/api/auth/orcid/login", (_req, res) => {
  res.status(410).json({
    error: "Direct unauthenticated ORCID login is disabled. Use official OAuth 2.0 flow via /api/auth/orcid/url."
  });
});
app.get("/api/scholar/claim-status", async (req, res) => {
  const scholarUserId = String(req.query.scholarUserId || "").trim();
  if (!scholarUserId) {
    res.json({ isClaimed: false });
    return;
  }
  const claim = await getOrcidStore().getScholarClaim(scholarUserId) || scholarClaimsData.claims[scholarUserId];
  if (!claim) {
    res.json({ isClaimed: false });
    return;
  }
  res.json({
    isClaimed: true,
    researcherName: claim.researcherName,
    orcidIdMasked: `${claim.orcidId.slice(0, 4)}-****-****-${claim.orcidId.slice(
      -4
    )}`,
    verifiedAt: claim.createdAt
  });
});
var PROFILE_FRESH_TTL_MS = DAILY_CACHE_TTL_MS;
var DEPARTMENT_PROFILE_MAX_AGE_MS = DEPARTMENT_REFRESH_TTL_MS;
var IN_MEMORY_FALLBACK_TTL_MS = 10 * 60 * 1e3;
var inMemoryFallbackProfiles = /* @__PURE__ */ new Map();
var inFlightProfileResolves = /* @__PURE__ */ new Map();
var inFlightDepartmentDashboards = /* @__PURE__ */ new Map();
var departmentSyncProgress = /* @__PURE__ */ new Map();
async function resolveCachedOrLiveScholarProfile(scholarUserId, forceRefresh = false, maxAgeMs, options) {
  const cleanId = scholarUserId.trim();
  if (!isValidScholarId(cleanId)) return null;
  const cleanIdLower = cleanId.toLowerCase();
  const cacheKey = `${cleanIdLower}::`;
  if (!forceRefresh) {
    const dailyCached = dailyAnalysisCache.getProfile(cleanId, void 0, maxAgeMs);
    if (dailyCached && dailyCached.data.source === "google-scholar-official") {
      return {
        ...dailyCached.data,
        usedStaleFallback: false,
        wasFreshlyFetched: false
      };
    }
    const memCached = profileCache.get(cacheKey);
    const effectiveMemTtl = typeof maxAgeMs === "number" && maxAgeMs > 0 ? Math.min(PROFILE_FRESH_TTL_MS, maxAgeMs) : PROFILE_FRESH_TTL_MS;
    if (memCached && memCached.data.source === "google-scholar-official" && Date.now() - memCached.timestamp < effectiveMemTtl) {
      return {
        ...memCached.data,
        usedStaleFallback: false,
        wasFreshlyFetched: false
      };
    }
  }
  const inflightKey = `${cacheKey}:${forceRefresh ? "refresh" : "normal"}`;
  const existingFlight = inFlightProfileResolves.get(inflightKey);
  if (existingFlight) {
    return existingFlight;
  }
  const promise = (async () => {
    try {
      const gsRateLimited = scholarDirectController.isBlocked() && !hasAnyScholarApiProvider();
      let built = null;
      let usedStaleFallback = false;
      if (gsRateLimited) {
        const staleEntry = dailyAnalysisCache.getStaleProfile(cleanId, options?.facultyName);
        if (staleEntry?.data?.source === "google-scholar-official" && staleEntry.data.profile?.publications?.length > 0) {
          built = staleEntry.data;
          usedStaleFallback = true;
        } else {
          const verifiedSnap = getVerifiedScholarSnapshots()[cleanId]?.profile || getVerifiedScholarSnapshots()[cleanId];
          if (verifiedSnap?.publications?.length > 0) {
            built = {
              profile: verifiedSnap,
              source: "google-scholar-official"
            };
            usedStaleFallback = true;
          } else {
            const memFallback = inMemoryFallbackProfiles.get(cleanIdLower);
            if (memFallback && Date.now() - memFallback.timestamp < IN_MEMORY_FALLBACK_TTL_MS && memFallback.data.profile?.publications?.length > 0) {
              built = memFallback.data;
              usedStaleFallback = true;
            }
          }
        }
      }
      if (!built) {
        built = await buildLiveResearcherProfile(cleanId, "", {
          strictScholarForId: true,
          skipAvatarFetch: options?.skipAvatarFetch,
          facultyHint: options ? { name: options.facultyName, affiliation: options.affiliationHint } : void 0
        });
      }
      if (!built || built.source !== "google-scholar-official") {
        const staleEntry = dailyAnalysisCache.getStaleProfile(cleanId, options?.facultyName);
        const verifiedSnap = getVerifiedScholarSnapshots()[cleanId]?.profile || getVerifiedScholarSnapshots()[cleanId];
        if (staleEntry?.data?.source === "google-scholar-official" && staleEntry.data.profile?.publications?.length > 0) {
          built = staleEntry.data;
          usedStaleFallback = true;
        } else if (verifiedSnap?.publications?.length > 0) {
          built = {
            profile: verifiedSnap,
            source: "google-scholar-official"
          };
          usedStaleFallback = true;
        }
      }
      if (!built?.profile) return null;
      built.profile.publications = enrichAndPrewarmProfileCoAuthors(
        built.profile.publications || []
      );
      const isFreshOfficial = !usedStaleFallback && built.source === "google-scholar-official";
      if (isFreshOfficial) {
        dailyAnalysisCache.setProfile(built, {
          requestedUserId: cleanId,
          queryName: built.profile.name
        });
        const digest = buildWorksDigestFromProfile(built.profile);
        if (digest) {
          void getSocialStore().recordResearcherWorksDigest(digest).catch(() => {
          });
        }
        profileCache.set(cacheKey, { timestamp: Date.now(), data: built });
        inMemoryFallbackProfiles.delete(cleanIdLower);
      } else if ((built.profile.publications || []).length > 0) {
        inMemoryFallbackProfiles.set(cleanIdLower, {
          timestamp: Date.now(),
          data: built
        });
      }
      return {
        ...built,
        usedStaleFallback: !isFreshOfficial,
        wasFreshlyFetched: isFreshOfficial
      };
    } finally {
      inFlightProfileResolves.delete(inflightKey);
    }
  })();
  inFlightProfileResolves.set(inflightKey, promise);
  return promise;
}
var DEPARTMENT_PARTIAL_COOLDOWN_MS = 10 * 60 * 1e3;
async function buildLiveDepartmentDashboardPayload(department, options) {
  const forceRefresh = Boolean(options?.forceRefresh);
  const viewerUid = options?.viewerUid || null;
  const profileMaxAgeMs = typeof options?.profileMaxAgeMs === "number" && options.profileMaxAgeMs > 0 ? options.profileMaxAgeMs : void 0;
  const skipDepartmentCache = Boolean(
    options?.skipDepartmentCache || forceRefresh
  );
  const maxDurationMs = typeof options?.maxDurationMs === "number" && options.maxDurationMs > 0 ? options.maxDurationMs : void 0;
  const isBudgeted = typeof maxDurationMs === "number";
  const deadlineAt = isBudgeted ? Date.now() + maxDurationMs : Infinity;
  const isRefreshPass = skipDepartmentCache || Boolean(profileMaxAgeMs);
  const priorExistingCache = dailyAnalysisCache.getDepartmentWithStatus(
    department.departmentId,
    null,
    department.ownerUid
  );
  if (!skipDepartmentCache) {
    const cachedDept = dailyAnalysisCache.getDepartment(
      department.departmentId,
      viewerUid,
      department.ownerUid
    );
    if (cachedDept) {
      const synced = syncDepartmentPayloadWithCache(
        department,
        { ...cachedDept, isStale: false },
        {
          dailyCache: dailyAnalysisCache,
          fallbackProfiles: inMemoryFallbackProfiles,
          fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
          verifiedSnapshots: getVerifiedScholarSnapshots(),
          authorOrders: authorOrderResolver.getCachedOrders(),
          profileMaxAgeMs: profileMaxAgeMs || DEPARTMENT_PROFILE_MAX_AGE_MS,
          viewerUid
        }
      );
      return synced ? synced.payload : cachedDept.data;
    }
  }
  const inflightKey = `${department.departmentId}:${isRefreshPass ? "refresh" : "normal"}`;
  let buildPromise = inFlightDepartmentDashboards.get(inflightKey);
  if (!buildPromise) {
    buildPromise = (async () => {
      try {
        const facultyList = department.faculty || [];
        const skipAvatarFetch = options?.skipAvatarFetch ?? facultyList.length > 1;
        const verifiedSnapshots = getVerifiedScholarSnapshots();
        const priorLiveCount = priorExistingCache?.data.facultyAnalytics?.filter(
          (f) => f.syncStatus === "live"
        ).length ?? 0;
        const results = new Array(facultyList.length);
        const facultyIsOfficialFresh = new Array(facultyList.length).fill(false);
        const seedMeta = new Array(facultyList.length);
        for (let idx = 0; idx < facultyList.length; idx++) {
          const fac = facultyList[idx];
          const existing = dailyAnalysisCache.getStaleProfile(fac.scholarUserId, fac.name);
          const freshForWindow = !forceRefresh && Boolean(
            dailyAnalysisCache.getProfile(
              fac.scholarUserId,
              void 0,
              profileMaxAgeMs
            )
          );
          const reconstructed = !existing?.data?.profile && priorExistingCache ? reconstructFacultyProfileFromDepartmentPayload(
            priorExistingCache.data,
            fac
          ) : null;
          const verifiedRaw = verifiedSnapshots?.[fac.scholarUserId];
          const verifiedProf = verifiedRaw?.profile || verifiedRaw;
          const memFallback = inMemoryFallbackProfiles.get(
            fac.scholarUserId.trim().toLowerCase()
          );
          const seededProfile = existing?.data?.profile || reconstructed?.profile || (verifiedProf && Array.isArray(verifiedProf.publications) && verifiedProf.publications.length > 0 ? verifiedProf : null) || (memFallback && Date.now() - memFallback.timestamp < IN_MEMORY_FALLBACK_TTL_MS ? memFallback.data.profile : null);
          if (seededProfile) {
            results[idx] = {
              record: fac,
              profile: {
                ...seededProfile,
                avatarUrl: seededProfile.avatarUrl || `/api/scholar/avatar?userId=${encodeURIComponent(
                  seededProfile.scholarUserId || fac.scholarUserId
                )}&name=${encodeURIComponent(seededProfile.name || fac.name)}`
              },
              syncedAt: existing?.cachedAt ? new Date(existing.cachedAt).toISOString() : reconstructed?.syncedAt || (/* @__PURE__ */ new Date()).toISOString()
            };
            facultyIsOfficialFresh[idx] = freshForWindow && existing?.data?.source === "google-scholar-official";
            seedMeta[idx] = {
              isFreshWithinMaxAge: facultyIsOfficialFresh[idx],
              citations: seededProfile.officialMetrics?.totalCitations || 0,
              cachedAt: existing?.cachedAt || 0,
              hadPriorProfile: true
            };
          } else {
            results[idx] = {
              record: fac,
              profile: null,
              syncedAt: (/* @__PURE__ */ new Date()).toISOString()
            };
            seedMeta[idx] = {
              isFreshWithinMaxAge: false,
              citations: 0,
              cachedAt: 0,
              hadPriorProfile: false
            };
          }
        }
        const orderedIndices = facultyList.map((_, idx) => idx).sort((a, b) => {
          const ma = seedMeta[a];
          const mb = seedMeta[b];
          if (ma.isFreshWithinMaxAge !== mb.isFreshWithinMaxAge) {
            return ma.isFreshWithinMaxAge ? 1 : -1;
          }
          if (ma.hadPriorProfile !== mb.hadPriorProfile) {
            return ma.hadPriorProfile ? 1 : -1;
          }
          if (mb.citations !== ma.citations) {
            return mb.citations - ma.citations;
          }
          return ma.cachedAt - mb.cachedAt;
        });
        let newlyUpdatedOfficialCount = 0;
        let staleFallbackCount = 0;
        let unattemptedStaleCount = 0;
        let completedFaculty = 0;
        let startedLiveCount = 0;
        let lastCheckpointOfficialCount = 0;
        const buildStartedAt = Date.now();
        const snapshotsToSync = [];
        departmentSyncProgress.set(department.departmentId, {
          completedFaculty: 0,
          totalFaculty: facultyList.length,
          startedAt: buildStartedAt
        });
        const workerCount = facultyList.length <= 1 ? 1 : 3;
        let nextCursor = 0;
        const runWorker = async () => {
          while (true) {
            const cursor = nextCursor++;
            if (cursor >= orderedIndices.length) return;
            const idx = orderedIndices[cursor];
            const fac = facultyList[idx];
            const needsLiveFetch = !seedMeta[idx].isFreshWithinMaxAge;
            if (needsLiveFetch && Date.now() >= deadlineAt && startedLiveCount > 0) {
              unattemptedStaleCount++;
              completedFaculty++;
              departmentSyncProgress.set(department.departmentId, {
                completedFaculty,
                totalFaculty: facultyList.length,
                startedAt: buildStartedAt
              });
              continue;
            }
            if (needsLiveFetch) {
              startedLiveCount++;
            }
            const syncedAt = (/* @__PURE__ */ new Date()).toISOString();
            try {
              const live = await resolveCachedOrLiveScholarProfile(
                fac.scholarUserId,
                forceRefresh,
                profileMaxAgeMs,
                {
                  facultyName: fac.name,
                  affiliationHint: fac.affiliation || department.universityName,
                  skipAvatarFetch
                }
              );
              let fellBack = Boolean(live?.usedStaleFallback);
              if (!live?.profile && results[idx]?.profile) {
                fellBack = true;
                staleFallbackCount++;
              } else if (live?.profile) {
                if (live.source !== "google-scholar-official" || fellBack) {
                  staleFallbackCount++;
                  facultyIsOfficialFresh[idx] = false;
                } else {
                  facultyIsOfficialFresh[idx] = true;
                  if (live.wasFreshlyFetched || !priorExistingCache || seedMeta[idx].cachedAt > (priorExistingCache?.cachedAt || 0) || !seedMeta[idx].hadPriorProfile) {
                    newlyUpdatedOfficialCount++;
                  }
                }
                const p = live.profile;
                const resolved = {
                  ...p,
                  avatarUrl: p.avatarUrl || `/api/scholar/avatar?userId=${encodeURIComponent(
                    p.scholarUserId || fac.scholarUserId
                  )}&name=${encodeURIComponent(p.name || fac.name)}`
                };
                results[idx] = { record: fac, profile: resolved, syncedAt };
                if (!fellBack && live.source === "google-scholar-official" && (!fac.name || isSameResearcherName2(p.name, fac.name))) {
                  snapshotsToSync.push({
                    scholarUserId: fac.scholarUserId,
                    name: p.name || fac.name,
                    affiliation: p.affiliation || fac.affiliation || "",
                    avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
                      fac.scholarUserId
                    )}&name=${encodeURIComponent(p.name || fac.name)}`,
                    scholarUrl: p.scholarUrl || `https://scholar.google.com/citations?user=${encodeURIComponent(
                      fac.scholarUserId
                    )}&hl=en`
                  });
                }
              } else if (results[idx]?.profile) {
                staleFallbackCount++;
              }
            } catch {
              if (results[idx]?.profile) {
                staleFallbackCount++;
              }
            } finally {
              completedFaculty++;
            }
            departmentSyncProgress.set(department.departmentId, {
              completedFaculty,
              totalFaculty: facultyList.length,
              startedAt: buildStartedAt
            });
            const isFinalItem = completedFaculty >= orderedIndices.length;
            const progressiveLiveCount = results.filter((r) => Boolean(r?.profile)).length;
            if (!isFinalItem && newlyUpdatedOfficialCount > lastCheckpointOfficialCount && (newlyUpdatedOfficialCount === 1 || newlyUpdatedOfficialCount % 3 === 0) && progressiveLiveCount >= priorLiveCount && results.some((r) => Boolean(r?.profile))) {
              lastCheckpointOfficialCount = newlyUpdatedOfficialCount;
              const partialPayload = aggregateDepartmentResearcherProfiles(
                department,
                results,
                null,
                void 0,
                authorOrderResolver.getCachedOrders()
              );
              partialPayload.lastUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
              dailyAnalysisCache.setDepartment(
                department.departmentId,
                partialPayload,
                Date.now() - 1
              );
            }
          }
        };
        await Promise.all(
          Array.from({ length: workerCount }, () => runWorker())
        );
        const batchSyncedAt = (/* @__PURE__ */ new Date()).toISOString();
        const currentLiveCount = results.filter((r) => Boolean(r?.profile)).length;
        const metadataChanged = Boolean(
          priorExistingCache && (priorExistingCache.data.department.updatedAt !== department.updatedAt || priorLiveCount !== currentLiveCount)
        );
        const wouldRegressLiveCount = Boolean(
          priorExistingCache && currentLiveCount < priorLiveCount && (priorExistingCache.data.department.faculty?.length ?? 0) === facultyList.length
        );
        const allFellBackWithoutProgress = Boolean(priorExistingCache) && isRefreshPass && facultyList.length > 0 && newlyUpdatedOfficialCount === 0 && unattemptedStaleCount === 0 && !metadataChanged;
        if (allFellBackWithoutProgress || wouldRegressLiveCount) {
          const prevBackoff = departmentRetryBackoff.get(department.departmentId) || 0;
          const directBlockedUntil = scholarDirectController.getBlockedUntil();
          const baseBackoff = directBlockedUntil > Date.now() ? Math.max(DEPARTMENT_RETRY_BACKOFF_MS, directBlockedUntil - Date.now()) : DEPARTMENT_RETRY_BACKOFF_MS;
          const nextRetryAt = Math.max(prevBackoff, Date.now() + baseBackoff);
          departmentRetryBackoff.set(department.departmentId, nextRetryAt);
          if (priorExistingCache) {
            return priorExistingCache.data;
          }
        }
        if (snapshotsToSync.length > 0) {
          void getDepartmentStore().syncFacultySnapshots(department.departmentId, snapshotsToSync).catch(() => {
          });
        }
        for (const r of results) {
          if (r) r.syncedAt = batchSyncedAt;
        }
        const referenceProfiles = dailyAnalysisCache.listFreshProfiles().map((entry) => entry.profile).filter(Boolean);
        const deptDois = /* @__PURE__ */ new Set();
        for (const r of results) {
          for (const p of r?.profile?.publications || []) {
            if (p.doi) deptDois.add(p.doi);
          }
        }
        const resolvedDeptAuthorOrders = deptDois.size > 0 ? isBudgeted ? await Promise.race([
          authorOrderResolver.resolveOrdersForDois([...deptDois], {
            allowCrossrefFallback: true
          }),
          new Promise(
            (resolve) => setTimeout(
              () => resolve(authorOrderResolver.getCachedOrders()),
              3500
            )
          )
        ]) : await authorOrderResolver.resolveOrdersForDois([...deptDois], {
          allowCrossrefFallback: true
        }) : /* @__PURE__ */ new Map();
        for (const r of results) {
          const prof = r?.profile;
          if (!prof || !Array.isArray(prof.publications)) continue;
          const ownerName = prof.name || r.record.name;
          for (let i = 0; i < prof.publications.length; i++) {
            const p = prof.publications[i];
            const dk = normalizeDoiForOrderLookup(p.doi);
            const ord = dk ? resolvedDeptAuthorOrders.get(dk) : void 0;
            if (ord && ord.length > 0) {
              prof.publications[i] = applyAuthorOrderToPublication(p, ownerName, ord);
            }
          }
        }
        const aggregated = aggregateDepartmentResearcherProfiles(
          department,
          results,
          null,
          referenceProfiles,
          resolvedDeptAuthorOrders
        );
        aggregated.lastUpdatedAt = batchSyncedAt;
        const hasUnavailableFaculty = results.some((r) => !r?.profile);
        const hasFallbackOrStaleFaculty = staleFallbackCount > 0 || facultyIsOfficialFresh.some((ok) => !ok);
        const budgetStoppedEarly = unattemptedStaleCount > 0;
        const gsBlockedNow = scholarDirectController.isBlocked();
        let targetExpiresAt;
        if (budgetStoppedEarly) {
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = Date.now() - 1;
        } else if (!hasUnavailableFaculty && !hasFallbackOrStaleFaculty) {
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = void 0;
        } else if (newlyUpdatedOfficialCount > 0 && !gsBlockedNow) {
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = Date.now() + DEPARTMENT_PARTIAL_COOLDOWN_MS;
        } else {
          const directBlockedUntil = scholarDirectController.getBlockedUntil();
          const baseBackoff = directBlockedUntil > Date.now() ? Math.max(DEPARTMENT_RETRY_BACKOFF_MS, directBlockedUntil - Date.now()) : 5 * 60 * 1e3;
          departmentRetryBackoff.set(
            department.departmentId,
            Math.max(
              departmentRetryBackoff.get(department.departmentId) || 0,
              Date.now() + baseBackoff
            )
          );
          targetExpiresAt = Date.now() - 1;
        }
        dailyAnalysisCache.setDepartment(
          department.departmentId,
          aggregated,
          targetExpiresAt
        );
        return aggregated;
      } finally {
        departmentSyncProgress.delete(department.departmentId);
        inFlightDepartmentDashboards.delete(inflightKey);
      }
    })();
    inFlightDepartmentDashboards.set(inflightKey, buildPromise);
  }
  const baseDashboard = await buildPromise;
  const effectiveDepartment = baseDashboard.department.ownerUid === department.ownerUid && baseDashboard.department.updatedAt === department.updatedAt ? baseDashboard.department : department;
  return {
    ...baseDashboard,
    department: effectiveDepartment,
    isOwner: Boolean(viewerUid && department.ownerUid === viewerUid)
  };
}
var DAILY_DEPARTMENT_SWEEP_INTERVAL_MS = 15 * 60 * 1e3;
var DEPARTMENT_RETRY_BACKOFF_MS = 15 * 60 * 1e3;
var DAILY_DEPARTMENT_SCHEDULE_PATH = path7.join(
  process.cwd(),
  "src/data/dailyDepartmentSchedule.json"
);
function loadDailyDepartmentSchedule() {
  if (process.env.NODE_ENV === "test") {
    return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
  }
  try {
    if (!fs7.existsSync(DAILY_DEPARTMENT_SCHEDULE_PATH)) {
      return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
    }
    const raw = JSON.parse(fs7.readFileSync(DAILY_DEPARTMENT_SCHEDULE_PATH, "utf8"));
    return {
      lastAttemptAt: typeof raw?.lastAttemptAt === "number" ? raw.lastAttemptAt : null,
      lastCompletedAt: typeof raw?.lastCompletedAt === "number" ? raw.lastCompletedAt : null,
      nextRunAt: typeof raw?.nextRunAt === "number" ? raw.nextRunAt : 0
    };
  } catch {
    return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
  }
}
function saveDailyDepartmentSchedule(state) {
  if (process.env.NODE_ENV === "test") return;
  try {
    const dir = path7.dirname(DAILY_DEPARTMENT_SCHEDULE_PATH);
    if (!fs7.existsSync(dir)) {
      fs7.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${DAILY_DEPARTMENT_SCHEDULE_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs7.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs7.renameSync(tmp, DAILY_DEPARTMENT_SCHEDULE_PATH);
  } catch {
  }
}
var dailyDepartmentSchedule = loadDailyDepartmentSchedule();
var departmentRetryBackoff = /* @__PURE__ */ new Map();
var inFlightDailyDepartmentSyncs = /* @__PURE__ */ new Map();
var departmentRefreshQueue = Promise.resolve();
var dailyDepartmentSweepPromise = null;
var dailyDepartmentSweepTimer = null;
function isDepartmentInRetryBackoff(departmentId) {
  const retryAt = departmentRetryBackoff.get(departmentId);
  if (!retryAt) return false;
  if (Date.now() >= retryAt) {
    departmentRetryBackoff.delete(departmentId);
    return false;
  }
  return true;
}
function isDepartmentCacheDueForDailyRefresh(dept) {
  const cached = dailyAnalysisCache.getDepartmentWithStatus(
    dept.departmentId,
    null,
    dept.ownerUid
  );
  if (!cached) {
    return !isDepartmentInRetryBackoff(dept.departmentId);
  }
  if (cached.data.department.updatedAt !== dept.updatedAt) return true;
  const cachedFacCount = cached.data.department.faculty?.length ?? cached.data.metrics.facultyCount;
  const currentFacCount = dept.faculty?.length ?? dept.facultyCount;
  if (cachedFacCount !== currentFacCount) return true;
  if (cached.isStale || Date.now() >= cached.expiresAt || Date.now() - cached.cachedAt >= DEPARTMENT_REFRESH_TTL_MS) {
    return !isDepartmentInRetryBackoff(dept.departmentId);
  }
  return false;
}
async function refreshRegisteredDepartmentById(departmentOrId, forceFacultyRefresh = false, profileMaxAgeMs = DEPARTMENT_PROFILE_MAX_AGE_MS) {
  const cleanId = typeof departmentOrId === "string" ? departmentOrId.trim() : String(departmentOrId.departmentId || "").trim();
  if (!cleanId) return;
  const existing = inFlightDailyDepartmentSyncs.get(cleanId);
  if (existing) {
    return existing;
  }
  const job = departmentRefreshQueue.catch(() => {
  }).then(async () => {
    try {
      const fullDept = typeof departmentOrId !== "string" && Array.isArray(departmentOrId.faculty) ? departmentOrId : await getDepartmentStore().getDepartment(cleanId);
      if (!fullDept) return;
      await buildLiveDepartmentDashboardPayload(fullDept, {
        forceRefresh: forceFacultyRefresh,
        profileMaxAgeMs,
        skipDepartmentCache: true,
        skipAvatarFetch: true,
        viewerUid: null
      });
    } catch (err) {
      console.warn(
        `[ScholarLens DailySync] Failed to refresh department "${cleanId}":`,
        err instanceof Error ? err.message : err
      );
    } finally {
      inFlightDailyDepartmentSyncs.delete(cleanId);
    }
  });
  departmentRefreshQueue = job;
  inFlightDailyDepartmentSyncs.set(cleanId, job);
  return job;
}
function refreshDueRegisteredDepartments(forceAllNow = false) {
  if (dailyDepartmentSweepPromise) {
    return dailyDepartmentSweepPromise;
  }
  dailyDepartmentSweepPromise = (async () => {
    try {
      await ensurePreRegisteredDepartments();
      const departments = await getDepartmentStore().listDepartments();
      const dueDepartments = forceAllNow ? departments : departments.filter((dept) => isDepartmentCacheDueForDailyRefresh(dept));
      if (dueDepartments.length === 0) return;
      const attemptStartedAt = Date.now();
      let updatedCount = 0;
      let earliestBackoffAt = 0;
      for (let i = 0; i < dueDepartments.length; i++) {
        const dept = dueDepartments[i];
        const beforeMeta = dailyAnalysisCache.getDepartmentWithStatus(
          dept.departmentId,
          null,
          dept.ownerUid
        );
        await refreshRegisteredDepartmentById(
          dept,
          forceAllNow,
          DEPARTMENT_PROFILE_MAX_AGE_MS
        );
        const afterMeta = dailyAnalysisCache.getDepartmentWithStatus(
          dept.departmentId,
          null,
          dept.ownerUid
        );
        if (afterMeta && afterMeta.cachedAt !== beforeMeta?.cachedAt) {
          updatedCount++;
        } else {
          const retryAt = departmentRetryBackoff.get(dept.departmentId) || 0;
          if (retryAt > Date.now()) {
            earliestBackoffAt = earliestBackoffAt === 0 ? retryAt : Math.min(earliestBackoffAt, retryAt);
          }
        }
        if (i < dueDepartments.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
      const now = Date.now();
      if (updatedCount > 0 && earliestBackoffAt === 0) {
        dailyDepartmentSchedule = {
          lastAttemptAt: attemptStartedAt,
          lastCompletedAt: now,
          nextRunAt: now + DEPARTMENT_REFRESH_TTL_MS
        };
      } else {
        const nextRetryAt = earliestBackoffAt > now ? earliestBackoffAt : now + DEPARTMENT_RETRY_BACKOFF_MS;
        dailyDepartmentSchedule = {
          lastAttemptAt: attemptStartedAt,
          lastCompletedAt: updatedCount > 0 ? now : dailyDepartmentSchedule.lastCompletedAt,
          nextRunAt: nextRetryAt
        };
      }
      saveDailyDepartmentSchedule(dailyDepartmentSchedule);
      console.log(
        `[ScholarLens DailySync] Updated ${updatedCount}/${dueDepartments.length} registered department(s). Next run at ${new Date(
          dailyDepartmentSchedule.nextRunAt
        ).toISOString()}.`
      );
    } catch (err) {
      console.warn(
        "[ScholarLens DailySync] Sweep error:",
        err instanceof Error ? err.message : err
      );
    } finally {
      dailyDepartmentSweepPromise = null;
    }
  })();
  return dailyDepartmentSweepPromise;
}
function scheduleDailyRegisteredDepartmentsRefresh() {
  if (dailyDepartmentSweepTimer) return;
  const startupTimer = setTimeout(() => {
    void refreshDueRegisteredDepartments();
  }, 3e3);
  if (typeof startupTimer.unref === "function") {
    startupTimer.unref();
  }
  dailyDepartmentSweepTimer = setInterval(() => {
    void refreshDueRegisteredDepartments();
  }, DAILY_DEPARTMENT_SWEEP_INTERVAL_MS);
  if (typeof dailyDepartmentSweepTimer.unref === "function") {
    dailyDepartmentSweepTimer.unref();
  }
}
function sendDepartmentError(res, err) {
  if (err instanceof DepartmentValidationError || err instanceof DepartmentForbiddenError || err instanceof DepartmentNotFoundError || err instanceof DepartmentConflictError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: String(err?.message || "Department service error.") });
}
app.get("/api/scholar/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase();
    if (q) {
      await ensurePreRegisteredDepartments();
    }
    const [digests, departments] = await Promise.all([
      getSocialStore().listResearcherWorksDigests(),
      q ? getDepartmentStore().listDepartments(q) : Promise.resolve([])
    ]);
    const seenScholarIds = /* @__PURE__ */ new Set();
    const scholarProfiles = [];
    if (q) {
      for (const digest of Object.values(digests || {})) {
        const sid = String(digest?.scholarUserId || "").trim();
        const sidLower = sid.toLowerCase();
        if (!sid || seenScholarIds.has(sidLower)) continue;
        const name = String(digest?.name || "").trim();
        const affiliation = String(digest?.affiliation || "").trim();
        const country = String(digest?.country || "").trim();
        if (name.toLowerCase().includes(q) || affiliation.toLowerCase().includes(q) || country.toLowerCase().includes(q) || sidLower.includes(q)) {
          seenScholarIds.add(sidLower);
          scholarProfiles.push({
            scholarUserId: sid,
            name,
            affiliation,
            country,
            totalCitations: Number(digest?.totalCitations || 0),
            hIndex: Number(digest?.hIndex || 0),
            publicationCount: Number(digest?.publicationCount || 0)
          });
        }
      }
      for (const entry of profileCache.values()) {
        const prof = entry?.data?.profile;
        if (!prof) continue;
        const sid = String(prof.scholarUserId || "").trim();
        const sidLower = sid.toLowerCase();
        if (sid && !seenScholarIds.has(sidLower)) {
          const aff = String(prof.homeUniversity || prof.affiliation || "").trim();
          const cty = String(prof.homeCountry || "").trim();
          if (prof.name.toLowerCase().includes(q) || aff.toLowerCase().includes(q) || cty.toLowerCase().includes(q) || sidLower.includes(q)) {
            seenScholarIds.add(sidLower);
            scholarProfiles.push({
              scholarUserId: sid,
              name: prof.name,
              affiliation: aff,
              country: cty,
              totalCitations: Number(prof.officialMetrics?.totalCitations || 0),
              hIndex: Number(prof.officialMetrics?.hIndex || 0),
              publicationCount: Array.isArray(prof.publications) ? prof.publications.length : 0
            });
          }
        }
        for (const pub of prof.publications || []) {
          for (const ca of pub.coAuthors || []) {
            const coSid = String(ca.scholarUserId || "").trim();
            const coSidLower = coSid.toLowerCase();
            if (!coSid || seenScholarIds.has(coSidLower)) continue;
            const coAff = String(ca.universityName || "").trim();
            const coCty = String(ca.country || "").trim();
            if (ca.name.toLowerCase().includes(q) || coAff.toLowerCase().includes(q) || coSidLower.includes(q)) {
              seenScholarIds.add(coSidLower);
              scholarProfiles.push({
                scholarUserId: coSid,
                name: ca.name,
                affiliation: coAff,
                country: coCty,
                totalCitations: 0,
                hIndex: 0,
                publicationCount: 1
              });
            }
          }
        }
        if (scholarProfiles.length >= 10) break;
      }
    }
    res.json({
      scholarProfiles: scholarProfiles.slice(0, 8),
      departments: departments.slice(0, 8)
    });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.get("/api/departments", async (req, res) => {
  try {
    await ensurePreRegisteredDepartments();
    const q = String(req.query.q || "").trim();
    const departments = await getDepartmentStore().listDepartments(q);
    const enrichedDepartments = departments.map((dept) => {
      const cachedStatus = dailyAnalysisCache.getDepartmentWithStatus(
        dept.departmentId,
        null,
        dept.ownerUid
      );
      if (!cachedStatus) return dept;
      return {
        ...dept,
        cacheUpdatedAt: cachedStatus.data.lastUpdatedAt || new Date(cachedStatus.cachedAt).toISOString(),
        cacheExpiresAt: cachedStatus.expiresAt
      };
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({ departments: enrichedDepartments });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.post("/api/departments/validate-scholar", async (req, res) => {
  const rawInput = String(req.body?.scholarInput || "").trim();
  const parsed = parseStrictGoogleScholarProfileInput(rawInput);
  if (!parsed.valid || !parsed.userId) {
    res.status(400).json({
      error: parsed.error || "Enter a valid Google Scholar profile URL or User ID."
    });
    return;
  }
  try {
    const live = await resolveCachedOrLiveScholarProfile(parsed.userId, false);
    if (!live?.profile) {
      res.status(404).json({
        error: `Could not locate a public Google Scholar profile for ID "${parsed.userId}".`
      });
      return;
    }
    const p = live.profile;
    const pubCitSum = (p.publications || []).reduce((acc, item) => acc + (item.citations || 0), 0);
    res.json({
      faculty: {
        scholarUserId: p.scholarUserId || parsed.userId,
        name: p.name || parsed.userId,
        affiliation: p.affiliation || p.homeUniversity || "",
        country: p.homeCountry || "",
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || parsed.userId
        )}&name=${encodeURIComponent(p.name || "")}`,
        scholarUrl: p.scholarUrl || `https://scholar.google.com/citations?user=${encodeURIComponent(
          p.scholarUserId || parsed.userId
        )}&hl=en`,
        totalCitations: Math.max(p.officialMetrics?.totalCitations ?? 0, pubCitSum),
        hIndex: p.officialMetrics?.hIndex ?? 0,
        publicationCount: (p.publications || []).length
      }
    });
  } catch {
    res.status(502).json({ error: "Unable to validate Google Scholar profile right now." });
  }
});
app.post("/api/departments", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to create a department profile." });
    return;
  }
  try {
    const requestedDepartmentName = String(req.body?.departmentName || "").trim();
    const requestedUniversityName = String(req.body?.universityName || "").trim();
    if (requestedDepartmentName.length >= 2 && requestedUniversityName.length >= 2) {
      const existingDuplicate = await getDepartmentStore().findDuplicateDepartment(
        requestedUniversityName,
        requestedDepartmentName
      );
      if (existingDuplicate) {
        res.status(409).json({
          error: `"${existingDuplicate.departmentName}" at "${existingDuplicate.universityName}" is already registered. Please delete the existing department registration before creating a new one.`
        });
        return;
      }
    }
    const rawFaculty = Array.isArray(req.body?.faculty) ? req.body.faculty : [];
    const parsedItems = [];
    const seenIds = /* @__PURE__ */ new Set();
    for (const item of rawFaculty) {
      const rawIdOrUrl = String(
        typeof item === "string" ? item : item?.scholarUserId || item?.scholarUrl || item?.scholarInput || ""
      ).trim();
      if (!rawIdOrUrl) continue;
      const parsed = parseStrictGoogleScholarProfileInput(rawIdOrUrl);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: `Invalid Google Scholar profile entry: "${rawIdOrUrl}".`
        });
        return;
      }
      const sid = parsed.userId;
      if (seenIds.has(sid)) continue;
      seenIds.add(sid);
      parsedItems.push({
        sid,
        designation: typeof item === "object" && item?.designation ? String(item.designation).trim() : void 0,
        name: typeof item === "object" && item?.name ? String(item.name).trim() : "",
        affiliation: typeof item === "object" && item?.affiliation ? String(item.affiliation).trim() : ""
      });
    }
    const normalizedFaculty = new Array(parsedItems.length);
    const requestedUniName = String(req.body?.universityName || "").trim();
    for (let i = 0; i < parsedItems.length; i++) {
      const entry = parsedItems[i];
      let resolvedName = entry.name || "";
      let resolvedAff = entry.affiliation || "";
      const live = await resolveCachedOrLiveScholarProfile(entry.sid, false, void 0, {
        facultyName: resolvedName || void 0,
        affiliationHint: resolvedAff || requestedUniName || void 0,
        skipAvatarFetch: true
      });
      if (live?.profile) {
        resolvedName = live.profile.name || resolvedName || entry.sid;
        resolvedAff = live.profile.affiliation || live.profile.homeUniversity || resolvedAff;
      }
      normalizedFaculty[i] = {
        scholarUserId: entry.sid,
        name: resolvedName || entry.sid,
        designation: entry.designation,
        affiliation: resolvedAff || void 0,
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          entry.sid
        )}&name=${encodeURIComponent(resolvedName || entry.sid)}`,
        scholarUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
          entry.sid
        )}&hl=en`
      };
    }
    const created = await getDepartmentStore().createDepartment({
      departmentName: String(req.body?.departmentName || ""),
      universityName: String(req.body?.universityName || ""),
      logoUrl: typeof req.body?.logoUrl === "string" ? req.body.logoUrl : "",
      country: typeof req.body?.country === "string" ? req.body.country : "",
      city: typeof req.body?.city === "string" ? req.body.city : "",
      website: typeof req.body?.website === "string" ? req.body.website : "",
      ownerUid: sessionUser.uid,
      ownerName: sessionUser.name,
      faculty: normalizedFaculty
    });
    const dashboard = await buildLiveDepartmentDashboardPayload(created, {
      forceRefresh: false,
      viewerUid: sessionUser.uid
    });
    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.get("/api/departments/:departmentId/sync-status", (req, res) => {
  const departmentId = String(req.params.departmentId || "").trim();
  res.setHeader("Cache-Control", "no-store");
  if (!departmentId) {
    res.status(400).json({ error: "Department ID is required." });
    return;
  }
  let meta = dailyAnalysisCache.getDepartmentWithStatus(departmentId, null);
  if (meta) {
    const synced = syncDepartmentPayloadWithCache(meta.data.department, meta, {
      dailyCache: dailyAnalysisCache,
      fallbackProfiles: inMemoryFallbackProfiles,
      fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
      verifiedSnapshots: getVerifiedScholarSnapshots(),
      authorOrders: authorOrderResolver.getCachedOrders(),
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      viewerUid: null
    });
    if (synced) {
      meta = {
        data: synced.payload,
        cachedAt: synced.cachedAt,
        expiresAt: synced.expiresAt,
        isStale: synced.isStale
      };
      if (synced.allFreshOfficial) {
        departmentRetryBackoff.delete(departmentId);
      }
    }
  }
  const progress = departmentSyncProgress.get(departmentId);
  const isSyncing = Boolean(
    progress || inFlightDailyDepartmentSyncs.has(departmentId) || inFlightDepartmentDashboards.has(`${departmentId}:refresh`) || inFlightDepartmentDashboards.has(`${departmentId}:normal`)
  );
  const directBlockedUntil = scholarDirectController.getBlockedUntil();
  const isRateLimited = scholarDirectController.isBlocked();
  const retryAt = departmentRetryBackoff.get(departmentId) || null;
  const activeRetryAt = retryAt && retryAt > Date.now() ? retryAt : isRateLimited ? directBlockedUntil : null;
  res.json({
    departmentId,
    lastUpdatedAt: meta?.data.lastUpdatedAt || null,
    cachedAt: meta?.cachedAt ?? null,
    expiresAt: meta ? meta.expiresAt : null,
    isStale: meta ? meta.isStale : true,
    isSyncing,
    completedFaculty: progress?.completedFaculty ?? null,
    totalFaculty: progress?.totalFaculty ?? null,
    nextRetryAt: activeRetryAt,
    rateLimited: isRateLimited,
    adaptiveRefreshWindowMs: DEPARTMENT_REFRESH_TTL_MS,
    nextScheduledSyncAt: meta ? meta.cachedAt + DEPARTMENT_REFRESH_TTL_MS : dailyDepartmentSchedule.nextRunAt || null
  });
});
app.post("/api/departments/:departmentId/sync-step", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    if (!departmentId) {
      res.status(400).json({ error: "Department ID is required." });
      return;
    }
    await ensurePreRegisteredDepartments();
    const [sessionUser, fetchedDept] = await Promise.all([
      verifySessionUserFromRequest(req),
      getDepartmentStore().getDepartment(departmentId)
    ]);
    const dept = await syncDesignatedDepartmentOwnership(fetchedDept, sessionUser);
    if (!dept) {
      res.status(404).json({ error: "Department not found." });
      return;
    }
    let meta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      sessionUser?.uid || null,
      dept.ownerUid
    );
    if (meta) {
      const synced = syncDepartmentPayloadWithCache(dept, meta, {
        dailyCache: dailyAnalysisCache,
        fallbackProfiles: inMemoryFallbackProfiles,
        fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
        verifiedSnapshots: getVerifiedScholarSnapshots(),
        authorOrders: authorOrderResolver.getCachedOrders(),
        profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
        viewerUid: sessionUser?.uid || null
      });
      if (synced) {
        meta = {
          data: synced.payload,
          cachedAt: synced.cachedAt,
          expiresAt: synced.expiresAt,
          isStale: synced.isStale
        };
        if (synced.allFreshOfficial) {
          departmentRetryBackoff.delete(departmentId);
        }
      }
    }
    const progress = departmentSyncProgress.get(departmentId);
    const alreadySyncing = Boolean(
      progress || inFlightDailyDepartmentSyncs.has(departmentId) || inFlightDepartmentDashboards.has(`${departmentId}:refresh`) || inFlightDepartmentDashboards.has(`${departmentId}:normal`)
    );
    const directBlockedUntil = scholarDirectController.getBlockedUntil();
    const isRateLimited = scholarDirectController.isBlocked();
    const retryAt = departmentRetryBackoff.get(departmentId) || null;
    const activeRetryAt = retryAt && retryAt > Date.now() ? retryAt : isRateLimited ? directBlockedUntil : null;
    if (alreadySyncing || meta && !meta.isStale || Boolean(activeRetryAt && activeRetryAt > Date.now())) {
      res.json({
        departmentId,
        payload: meta ? stripInlineAvatarsFromDepartmentPayload(meta.data) : null,
        lastUpdatedAt: meta?.data.lastUpdatedAt || null,
        cachedAt: meta?.cachedAt ?? null,
        expiresAt: meta?.expiresAt ?? null,
        isStale: meta ? meta.isStale : true,
        isSyncing: alreadySyncing,
        completedFaculty: progress?.completedFaculty ?? null,
        totalFaculty: progress?.totalFaculty ?? null,
        nextRetryAt: activeRetryAt,
        rateLimited: isRateLimited
      });
      return;
    }
    const payload = await buildLiveDepartmentDashboardPayload(dept, {
      forceRefresh: false,
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      skipDepartmentCache: true,
      maxDurationMs: 18e3,
      skipAvatarFetch: true,
      viewerUid: sessionUser?.uid || null
    });
    const latestMeta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      sessionUser?.uid || null,
      dept.ownerUid
    );
    const latestRetryAt = departmentRetryBackoff.get(departmentId) || null;
    const latestRateLimited = scholarDirectController.isBlocked();
    const latestBlockedUntil = scholarDirectController.getBlockedUntil();
    const latestActiveRetryAt = latestRetryAt && latestRetryAt > Date.now() ? latestRetryAt : latestRateLimited ? latestBlockedUntil : null;
    res.json({
      departmentId,
      payload: stripInlineAvatarsFromDepartmentPayload(payload),
      lastUpdatedAt: payload.lastUpdatedAt || latestMeta?.data.lastUpdatedAt || null,
      cachedAt: latestMeta?.cachedAt ?? Date.now(),
      expiresAt: latestMeta?.expiresAt ?? Date.now() - 1,
      isStale: latestMeta ? latestMeta.isStale : true,
      isSyncing: false,
      completedFaculty: null,
      totalFaculty: dept.faculty?.length ?? dept.facultyCount,
      nextRetryAt: latestActiveRetryAt,
      rateLimited: latestRateLimited
    });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
var stripInlineAvatarsFromDepartmentPayload = (payload) => {
  const compact = (url, sid, nm) => {
    const clean = String(url || "").trim();
    if (clean && !clean.startsWith("data:")) return clean;
    if (sid) {
      return `/api/scholar/avatar?userId=${encodeURIComponent(sid)}&name=${encodeURIComponent(
        String(nm || "").trim()
      )}`;
    }
    return void 0;
  };
  return {
    ...payload,
    department: {
      ...payload.department,
      ...Array.isArray(payload.department.faculty) ? {
        faculty: payload.department.faculty.map((f) => {
          const av = compact(f.avatarUrl, f.scholarUserId, f.name);
          const { avatarUrl: _old, ...rest } = f;
          return av ? { ...rest, avatarUrl: av } : rest;
        })
      } : {}
    },
    facultyAnalytics: (payload.facultyAnalytics || []).map((f) => {
      const av = compact(f.avatarUrl, f.scholarUserId, f.name);
      const { avatarUrl: _old, ...rest } = f;
      return av ? { ...rest, avatarUrl: av } : rest;
    }),
    aggregatedProfile: {
      ...payload.aggregatedProfile,
      publications: (payload.aggregatedProfile?.publications || []).map((pub) => ({
        ...pub,
        ...pub.authorAffiliation ? {
          authorAffiliation: (() => {
            const av = compact(
              pub.authorAffiliation.avatarUrl,
              pub.authorAffiliation.scholarUserId,
              pub.authorAffiliation.name
            );
            const { avatarUrl: _old, ...rest } = pub.authorAffiliation;
            return av ? { ...rest, avatarUrl: av } : rest;
          })()
        } : {},
        coAuthors: (pub.coAuthors || []).map((ca) => {
          const av = compact(ca.avatarUrl, ca.scholarUserId, ca.name);
          const { avatarUrl: _old, ...rest } = ca;
          return av ? { ...rest, avatarUrl: av } : rest;
        })
      }))
    }
  };
};
app.get("/api/departments/:departmentId", async (req, res) => {
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const forceRefresh = req.query.refresh === "1";
    const isPrefetch = req.query.prefetch === "1";
    if (!forceRefresh && departmentId) {
      let freshCached = dailyAnalysisCache.getDepartment(departmentId, null);
      if (freshCached) {
        const syncedFresh = syncDepartmentPayloadWithCache(
          freshCached.data.department,
          { ...freshCached, isStale: false },
          {
            dailyCache: dailyAnalysisCache,
            fallbackProfiles: inMemoryFallbackProfiles,
            fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
            verifiedSnapshots: getVerifiedScholarSnapshots(),
            authorOrders: authorOrderResolver.getCachedOrders(),
            profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
            viewerUid: null
          }
        );
        if (syncedFresh) {
          freshCached = syncedFresh.isStale ? null : {
            data: syncedFresh.payload,
            cachedAt: syncedFresh.cachedAt,
            expiresAt: syncedFresh.expiresAt
          };
        }
      }
      const hasUnavailableInFresh = Boolean(
        freshCached?.data.facultyAnalytics?.some((f) => f.syncStatus === "unavailable")
      );
      if (freshCached && !hasUnavailableInFresh) {
        const hasAuthCredentials = Boolean(req.headers.authorization?.toLowerCase().startsWith("bearer ")) || Boolean(parseCookies(req.headers.cookie)[ORCID_SESSION_COOKIE_NAME]);
        const sessionUser2 = hasAuthCredentials ? await verifySessionUserFromRequest(req) : null;
        const userEmail = String(sessionUser2?.emailOrId || "").trim().toLowerCase();
        const needsDesignatedSync = Boolean(sessionUser2 && userEmail) && DESIGNATED_DEPARTMENT_OWNERS.some(
          (entry) => entry.ownerEmail.toLowerCase() === userEmail && isSameDepartmentIdentity(entry, freshCached.data.department) && freshCached.data.department.ownerUid !== sessionUser2.uid
        );
        if (!needsDesignatedSync) {
          const viewerDashboard = dailyAnalysisCache.getDepartment(
            departmentId,
            sessionUser2?.uid || null
          );
          if (viewerDashboard) {
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("X-ScholarLens-Cache", "HIT");
            res.setHeader(
              "X-Cache-Updated-At",
              viewerDashboard.data.lastUpdatedAt || new Date(viewerDashboard.cachedAt).toISOString()
            );
            res.setHeader("X-Cache-Expires-At", String(viewerDashboard.expiresAt));
            res.json(stripInlineAvatarsFromDepartmentPayload(viewerDashboard.data));
            return;
          }
        }
      }
    }
    await ensurePreRegisteredDepartments();
    const [sessionUser, fetchedDept] = await Promise.all([
      verifySessionUserFromRequest(req),
      getDepartmentStore().getDepartment(departmentId)
    ]);
    const dept = await syncDesignatedDepartmentOwnership(fetchedDept, sessionUser);
    if (!dept) {
      res.status(404).json({ error: "Department not found." });
      return;
    }
    if (!forceRefresh) {
      let staleMeta = dailyAnalysisCache.getDepartmentWithStatus(
        departmentId,
        null,
        dept.ownerUid
      );
      if (staleMeta) {
        const synced = syncDepartmentPayloadWithCache(dept, staleMeta, {
          dailyCache: dailyAnalysisCache,
          fallbackProfiles: inMemoryFallbackProfiles,
          fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
          verifiedSnapshots: getVerifiedScholarSnapshots(),
          authorOrders: authorOrderResolver.getCachedOrders(),
          profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
          viewerUid: sessionUser?.uid || null
        });
        if (synced) {
          staleMeta = {
            data: synced.payload,
            cachedAt: synced.cachedAt,
            expiresAt: synced.expiresAt,
            isStale: synced.isStale
          };
          if (synced.allFreshOfficial) {
            departmentRetryBackoff.delete(departmentId);
          }
        }
      }
      const currentFacultyCount = dept.faculty?.length ?? dept.facultyCount;
      const staleFacultyCount = staleMeta?.data.department.faculty?.length ?? staleMeta?.data.metrics.facultyCount;
      if (staleMeta && staleFacultyCount === currentFacultyCount && staleMeta.data.department.ownerUid === dept.ownerUid) {
        const hasUnavailableCachedFaculty = Boolean(
          staleMeta.data.facultyAnalytics?.some((f) => f.syncStatus === "unavailable")
        );
        const effectiveStale = staleMeta.isStale || hasUnavailableCachedFaculty;
        if (effectiveStale && !isPrefetch && !isDepartmentInRetryBackoff(departmentId)) {
          void refreshRegisteredDepartmentById(
            dept,
            false,
            DEPARTMENT_PROFILE_MAX_AGE_MS
          );
        }
        res.setHeader("Cache-Control", "no-store");
        res.setHeader(
          "X-ScholarLens-Cache",
          effectiveStale ? "STALE-REVALIDATING" : "HIT"
        );
        res.setHeader(
          "X-Cache-Updated-At",
          staleMeta.data.lastUpdatedAt || new Date(staleMeta.cachedAt).toISOString()
        );
        res.setHeader("X-Cache-Expires-At", String(staleMeta.expiresAt));
        res.json(
          stripInlineAvatarsFromDepartmentPayload({
            ...staleMeta.data,
            department: dept,
            isOwner: Boolean(sessionUser?.uid && dept.ownerUid === sessionUser.uid)
          })
        );
        return;
      }
      const facultyList = dept.faculty || [];
      if (facultyList.length > 0) {
        const verifiedSnapshots = getVerifiedScholarSnapshots();
        const hydratedResults = [];
        let hydratedCount = 0;
        let hasMissingOrStale = false;
        for (const fac of facultyList) {
          const cachedFac = dailyAnalysisCache.getStaleProfile(fac.scholarUserId, fac.name);
          if (cachedFac?.data?.profile) {
            hydratedCount++;
            if (cachedFac.isStale || cachedFac.data.source !== "google-scholar-official") {
              hasMissingOrStale = true;
            }
            hydratedResults.push({
              record: fac,
              profile: cachedFac.data.profile,
              syncedAt: cachedFac.cachedAt ? new Date(cachedFac.cachedAt).toISOString() : (/* @__PURE__ */ new Date()).toISOString()
            });
          } else {
            const memFb = inMemoryFallbackProfiles.get(
              fac.scholarUserId.trim().toLowerCase()
            );
            const snapRaw = verifiedSnapshots?.[fac.scholarUserId];
            const snapProfile = snapRaw?.profile || snapRaw;
            if (memFb && Date.now() - memFb.timestamp < IN_MEMORY_FALLBACK_TTL_MS && memFb.data.profile?.publications?.length > 0) {
              hydratedCount++;
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: memFb.data.profile,
                syncedAt: new Date(memFb.timestamp).toISOString()
              });
            } else if (snapProfile && Array.isArray(snapProfile.publications)) {
              hydratedCount++;
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: snapProfile,
                syncedAt: (/* @__PURE__ */ new Date()).toISOString()
              });
            } else {
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: null,
                syncedAt: (/* @__PURE__ */ new Date()).toISOString()
              });
            }
          }
        }
        if (hydratedCount > 0) {
          const referenceProfiles = dailyAnalysisCache.listFreshProfiles().map((entry) => entry.profile).filter(Boolean);
          const hydratedPayload = stripInlineAvatarsFromDepartmentPayload(
            aggregateDepartmentResearcherProfiles(
              dept,
              hydratedResults,
              sessionUser?.uid || null,
              referenceProfiles,
              authorOrderResolver.getCachedOrders()
            )
          );
          hydratedPayload.lastUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
          dailyAnalysisCache.setDepartment(
            departmentId,
            hydratedPayload,
            hasMissingOrStale ? Date.now() - 1 : void 0
          );
          if (hasMissingOrStale && !isPrefetch && !isDepartmentInRetryBackoff(departmentId)) {
            void refreshRegisteredDepartmentById(
              dept,
              false,
              DEPARTMENT_PROFILE_MAX_AGE_MS
            );
          }
          res.setHeader("Cache-Control", "no-store");
          res.setHeader(
            "X-ScholarLens-Cache",
            hasMissingOrStale ? "STALE-HYDRATED" : "HIT-HYDRATED"
          );
          res.setHeader("X-Cache-Updated-At", hydratedPayload.lastUpdatedAt);
          res.setHeader(
            "X-Cache-Expires-At",
            String(Date.now() + DEPARTMENT_REFRESH_TTL_MS)
          );
          res.json(hydratedPayload);
          return;
        }
      }
    }
    if (isPrefetch) {
      res.status(202).json({ departmentId, deferred: true });
      return;
    }
    const responseBudgetMs = process.env.VERCEL ? 25e3 : 4e4;
    const liveBuildPromise = buildLiveDepartmentDashboardPayload(dept, {
      forceRefresh,
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      skipDepartmentCache: forceRefresh,
      maxDurationMs: process.env.VERCEL ? 2e4 : void 0,
      skipAvatarFetch: true,
      viewerUid: sessionUser?.uid || null
    });
    const budgetResult = await Promise.race([
      liveBuildPromise.then((dashboard2) => ({ timedOut: false, dashboard: dashboard2 })),
      new Promise(
        (resolve) => setTimeout(() => resolve({ timedOut: true }), responseBudgetMs)
      )
    ]);
    if (budgetResult.timedOut) {
      const progressiveMeta = dailyAnalysisCache.getDepartmentWithStatus(
        departmentId,
        sessionUser?.uid || null,
        dept.ownerUid
      );
      if (progressiveMeta) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-ScholarLens-Cache", "STALE-HYDRATED");
        res.setHeader(
          "X-Cache-Updated-At",
          progressiveMeta.data.lastUpdatedAt || (/* @__PURE__ */ new Date()).toISOString()
        );
        res.setHeader("X-Cache-Expires-At", String(Date.now() + 30 * 1e3));
        res.json(stripInlineAvatarsFromDepartmentPayload(progressiveMeta.data));
        return;
      }
      const fallbackDashboard = await liveBuildPromise;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-ScholarLens-Cache", "MISS");
      res.setHeader(
        "X-Cache-Updated-At",
        fallbackDashboard.lastUpdatedAt || (/* @__PURE__ */ new Date()).toISOString()
      );
      res.setHeader(
        "X-Cache-Expires-At",
        String(Date.now() + DEPARTMENT_REFRESH_TTL_MS)
      );
      res.json(stripInlineAvatarsFromDepartmentPayload(fallbackDashboard));
      return;
    }
    const dashboard = budgetResult.dashboard;
    const storedMeta = dailyAnalysisCache.getDepartmentWithStatus(departmentId, null);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "X-ScholarLens-Cache",
      storedMeta?.isStale ? "STALE" : "MISS"
    );
    res.setHeader(
      "X-Cache-Updated-At",
      dashboard.lastUpdatedAt || (storedMeta?.cachedAt ? new Date(storedMeta.cachedAt).toISOString() : (/* @__PURE__ */ new Date()).toISOString())
    );
    res.setHeader(
      "X-Cache-Expires-At",
      String(storedMeta?.expiresAt || Date.now() + DEPARTMENT_REFRESH_TTL_MS)
    );
    res.json(stripInlineAvatarsFromDepartmentPayload(dashboard));
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.patch("/api/departments/:departmentId", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to edit this department." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updated = await getDepartmentStore().updateDepartment(departmentId, sessionUser.uid, {
      departmentName: req.body?.departmentName,
      universityName: req.body?.universityName,
      logoUrl: req.body?.logoUrl,
      country: req.body?.country,
      city: req.body?.city,
      website: req.body?.website
    });
    const dashboard = await buildLiveDepartmentDashboardPayload(updated, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid
    });
    res.json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.delete("/api/departments/:departmentId", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    await getDepartmentStore().deleteDepartment(departmentId, sessionUser.uid);
    dailyAnalysisCache.invalidateDepartment(departmentId);
    res.json({ success: true });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.post("/api/departments/:departmentId/faculty", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to add faculty members." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const rawScholar = String(
      req.body?.scholarInput || req.body?.scholarUserId || req.body?.scholarUrl || ""
    ).trim();
    const parsed = parseStrictGoogleScholarProfileInput(rawScholar);
    if (!parsed.valid || !parsed.userId) {
      res.status(400).json({
        error: parsed.error || "Enter a valid Google Scholar profile link or User ID."
      });
      return;
    }
    const sid = parsed.userId;
    const live = await resolveCachedOrLiveScholarProfile(sid, false);
    if (!live?.profile) {
      res.status(404).json({
        error: `Could not locate a public Google Scholar profile for ID "${sid}".`
      });
      return;
    }
    const p = live.profile;
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().addFacultyMember(
      departmentId,
      sessionUser.uid,
      {
        scholarUserId: p.scholarUserId || sid,
        name: p.name || sid,
        designation: typeof req.body?.designation === "string" ? req.body.designation.trim() : "",
        affiliation: p.affiliation || p.homeUniversity || "",
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || sid
        )}&name=${encodeURIComponent(p.name || sid)}`,
        scholarUrl: p.scholarUrl || `https://scholar.google.com/citations?user=${encodeURIComponent(sid)}&hl=en`
      }
    );
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid
    });
    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.post("/api/departments/:departmentId/faculty/batch", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to add faculty members." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const rawMembers = Array.isArray(req.body?.members) ? req.body.members : [];
    if (rawMembers.length === 0) {
      res.status(400).json({ error: "Add at least one Google Scholar profile link or User ID." });
      return;
    }
    const parsedMembers = [];
    const seen = /* @__PURE__ */ new Set();
    for (const item of rawMembers.slice(0, 100)) {
      const rawScholar = String(
        item?.scholarInput || item?.scholarUserId || item?.scholarUrl || ""
      ).trim();
      if (!rawScholar) continue;
      const parsed = parseStrictGoogleScholarProfileInput(rawScholar);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: parsed.error || `Invalid Google Scholar profile entry: "${rawScholar}".`
        });
        return;
      }
      if (seen.has(parsed.userId)) continue;
      seen.add(parsed.userId);
      parsedMembers.push({
        sid: parsed.userId,
        designation: typeof item?.designation === "string" ? item.designation.trim() : ""
      });
    }
    if (parsedMembers.length === 0) {
      res.status(400).json({ error: "Add at least one Google Scholar profile link or User ID." });
      return;
    }
    const resolvedMembers = new Array(parsedMembers.length);
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    if (!existingDept) {
      res.status(404).json({ error: "Department not found." });
      return;
    }
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    for (let i = 0; i < parsedMembers.length; i++) {
      const entry = parsedMembers[i];
      const live = await resolveCachedOrLiveScholarProfile(entry.sid, false, void 0, {
        affiliationHint: existingDept.universityName,
        skipAvatarFetch: true
      });
      if (!live?.profile) {
        throw new DepartmentValidationError(
          `Could not locate a public Google Scholar profile for ID "${entry.sid}".`
        );
      }
      const p = live.profile;
      resolvedMembers[i] = {
        scholarUserId: p.scholarUserId || entry.sid,
        name: p.name || entry.sid,
        designation: entry.designation || void 0,
        affiliation: p.affiliation || p.homeUniversity || "",
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || entry.sid
        )}&name=${encodeURIComponent(p.name || entry.sid)}`,
        scholarUrl: p.scholarUrl || `https://scholar.google.com/citations?user=${encodeURIComponent(entry.sid)}&hl=en`
      };
    }
    const updatedDept = await getDepartmentStore().addFacultyMembersBatch(
      departmentId,
      sessionUser.uid,
      resolvedMembers
    );
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid
    });
    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.delete("/api/departments/:departmentId/faculty/:scholarUserId", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to remove faculty members." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const scholarUserId = String(req.params.scholarUserId || "").trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().removeFacultyMember(
      departmentId,
      sessionUser.uid,
      scholarUserId
    );
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid
    });
    res.json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.patch("/api/departments/:departmentId/faculty/order", async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: "Please sign in to reorder faculty members." });
    return;
  }
  try {
    const departmentId = String(req.params.departmentId || "").trim();
    const rawIds = req.body?.orderedScholarUserIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      res.status(400).json({ error: "orderedScholarUserIds array is required." });
      return;
    }
    const orderedIds = rawIds.map((id) => String(id || "").trim()).filter(Boolean);
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().reorderFacultyMembers(
      departmentId,
      sessionUser.uid,
      orderedIds
    );
    const cachedMeta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      null,
      updatedDept.ownerUid
    );
    if (cachedMeta?.data) {
      const orderMap = new Map(
        (updatedDept.faculty || []).map((f, idx) => [f.scholarUserId, f.sortOrder ?? idx])
      );
      const reorderedAnalytics = [...cachedMeta.data.facultyAnalytics || []].map((f) => ({
        ...f,
        ...orderMap.has(f.scholarUserId) ? { sortOrder: orderMap.get(f.scholarUserId) } : {}
      })).sort((a, b) => {
        const idxA = orderMap.get(a.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
        const idxB = orderMap.get(b.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
        return idxA - idxB;
      });
      const updatedPayload = {
        ...cachedMeta.data,
        department: updatedDept,
        facultyAnalytics: reorderedAnalytics,
        isOwner: updatedDept.ownerUid === sessionUser.uid
      };
      dailyAnalysisCache.setDepartment(
        departmentId,
        updatedPayload,
        cachedMeta.isStale ? Date.now() - 1 : cachedMeta.expiresAt
      );
      res.json(stripInlineAvatarsFromDepartmentPayload(updatedPayload));
      return;
    }
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      viewerUid: sessionUser.uid
    });
    res.json(stripInlineAvatarsFromDepartmentPayload(dashboard));
  } catch (err) {
    sendDepartmentError(res, err);
  }
});
app.get("/api/scholar/avatar", async (req, res) => {
  const userId = String(req.query.userId || "").trim();
  const orcidParam = normalizeOrcidId(String(req.query.orcid || "").trim()) || "";
  const uniParam = String(req.query.uni || "").trim();
  const rawName = String(req.query.name || "").trim();
  const fallbackName = rawName || "Scholar";
  res.setHeader("Access-Control-Allow-Origin", "*");
  const nameKey = rawName && rawName.toLowerCase() !== "scholar" ? rawName.toLowerCase() : "";
  const uniKey = uniParam && !/unlisted/i.test(uniParam) ? normalizeAsciiWords(uniParam) : "";
  const nameUniCacheKey = nameKey ? `name::${nameKey}${uniKey ? `::${uniKey}` : ""}` : "";
  const cacheAndSend = (entry) => {
    const stamped = { ...entry, timestamp: Date.now() };
    if (userId) avatarBufferCache.set(userId, stamped);
    if (orcidParam) avatarBufferCache.set(`orcid::${orcidParam}`, stamped);
    if (nameUniCacheKey) avatarBufferCache.set(nameUniCacheKey, stamped);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Type", entry.contentType);
    res.send(entry.buffer);
  };
  if (userId) {
    const cachedByUser = avatarBufferCache.get(userId);
    if (cachedByUser && Date.now() - cachedByUser.timestamp < 24 * 60 * 60 * 1e3) {
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Content-Type", cachedByUser.contentType);
      res.send(cachedByUser.buffer);
      return;
    }
  }
  if (orcidParam) {
    const cachedByOrcid = avatarBufferCache.get(`orcid::${orcidParam}`);
    if (cachedByOrcid && Date.now() - cachedByOrcid.timestamp < 24 * 60 * 60 * 1e3) {
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Content-Type", cachedByOrcid.contentType);
      res.send(cachedByOrcid.buffer);
      return;
    }
  }
  if (nameKey) {
    const cachedByName = (nameUniCacheKey ? avatarBufferCache.get(nameUniCacheKey) : void 0) || avatarBufferCache.get(`name::${nameKey}`) || avatarBufferCache.get(nameKey);
    if (cachedByName && Date.now() - cachedByName.timestamp < 24 * 60 * 60 * 1e3) {
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Content-Type", cachedByName.contentType);
      res.send(cachedByName.buffer);
      return;
    }
    if (!userId && !orcidParam) {
      const colMeta = lookupColleagueAvatarMeta(rawName);
      if (colMeta?.userId) {
        const cachedByColId = avatarBufferCache.get(colMeta.userId);
        if (cachedByColId) {
          if (nameUniCacheKey) avatarBufferCache.set(nameUniCacheKey, cachedByColId);
          res.setHeader("Cache-Control", "public, max-age=86400");
          res.setHeader("Content-Type", cachedByColId.contentType);
          res.send(cachedByColId.buffer);
          return;
        }
      }
    }
  }
  if (userId) {
    const lowerId = userId.toLowerCase();
    const cachedProf = dailyAnalysisCache.getStaleProfile(userId)?.data?.profile || profileCache.get(`${lowerId}::`)?.data?.profile;
    if (cachedProf?.avatarUrl && cachedProf.avatarUrl.startsWith("data:image/")) {
      const m = cachedProf.avatarUrl.match(/^data:(image\/[^;]+);base64,(.+)$/);
      if (m) {
        cacheAndSend({ contentType: m[1], buffer: Buffer.from(m[2], "base64") });
        return;
      }
    }
  }
  let resolvedFallbackId = "";
  if (!userId && nameKey) {
    const colleagueMeta = lookupColleagueAvatarMeta(rawName);
    if (colleagueMeta?.userId) {
      resolvedFallbackId = colleagueMeta.userId;
    } else {
      for (const cachedEntry of dailyAnalysisCache.listFreshProfiles()) {
        const p = cachedEntry?.profile;
        if (p?.scholarUserId && p.name && isSameResearcherName2(p.name, rawName)) {
          resolvedFallbackId = p.scholarUserId;
          registerScholarColleague(p.name, p.scholarUserId, true);
          break;
        }
      }
      if (!resolvedFallbackId) {
        const depts = await getDepartmentStore().listDepartments().catch(() => []);
        for (const dept of depts) {
          for (const fac of dept.faculty || []) {
            if (fac.scholarUserId && fac.name && isSameResearcherName2(fac.name, rawName)) {
              resolvedFallbackId = fac.scholarUserId;
              registerScholarColleague(fac.name, fac.scholarUserId, true);
              break;
            }
          }
          if (resolvedFallbackId) break;
        }
      }
    }
  }
  const effectiveUserId = userId || resolvedFallbackId || "";
  if (effectiveUserId) {
    const gsImg = await fetchScholarAvatarWithQueue(effectiveUserId);
    if (gsImg) {
      cacheAndSend(gsImg);
      return;
    }
    const extractedMeta = scholarExtractedPhotoUrlsCache.get(effectiveUserId);
    if (extractedMeta && !extractedMeta.isExplicitDefault && extractedMeta.urls[0] && !isDefaultScholarPlaceholderUrl(extractedMeta.urls[0])) {
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.redirect(302, extractedMeta.urls[0]);
      return;
    }
  }
  if (orcidParam || nameKey) {
    const resolvedPhoto = await resolveCoAuthorPhotoBuffer({
      name: rawName,
      university: uniParam,
      orcid: orcidParam,
      skipScholarId: effectiveUserId
    });
    if (resolvedPhoto) {
      if (resolvedPhoto.resolvedScholarId) {
        if (rawName) {
          registerScholarColleague(rawName, resolvedPhoto.resolvedScholarId, true);
        }
        avatarBufferCache.set(resolvedPhoto.resolvedScholarId, {
          contentType: resolvedPhoto.contentType,
          buffer: resolvedPhoto.buffer,
          timestamp: Date.now()
        });
      }
      cacheAndSend(resolvedPhoto);
      return;
    }
  }
  const initials = stripAcademicHonorifics2(fallbackName).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "RS";
  const hash = fallbackName.split("").reduce((acc, c) => acc + c.charCodeAt(0), 0);
  const palette = [
    ["#1e3a8a", "#2563eb"],
    // Blue
    ["#065f46", "#059669"],
    // Emerald
    ["#4c1d95", "#7c3aed"],
    // Purple
    ["#7c2d12", "#ea580c"],
    // Amber
    ["#831843", "#db2777"],
    // Rose
    ["#134e4a", "#0d9488"],
    // Teal
    ["#1e293b", "#475569"]
    // Slate
  ];
  const [stop1, stop2] = palette[hash % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${stop1}"/>
        <stop offset="100%" stop-color="${stop2}"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" rx="64" fill="url(#g)"/>
    <text x="64" y="78" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="44" font-weight="700" letter-spacing="1">${initials}</text>
  </svg>`;
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Content-Type", "image/svg+xml");
  res.send(svg);
});
app.get("/api/scholar/avatar/ai-fit", async (req, res) => {
  const userId = String(req.query.userId || "").trim();
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=86400");
  const candidateUrls = [
    `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(userId)}&citpid=1`,
    `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(userId)}`
  ];
  const results = [];
  for (const u of candidateUrls) {
    try {
      const resp = await fetch(u, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
        },
        signal: AbortSignal.timeout(5e3)
      });
      results.push({ url: u, status: resp.status, contentType: resp.headers.get("content-type") });
    } catch (e) {
      results.push({ url: u, error: e.message || String(e) });
    }
  }
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY;
  res.json({
    supported: true,
    geminiEnabled: Boolean(geminiKey),
    facialIdentityProtected: true,
    expansionEngine: "Generative ambient outpainting + portrait safe-zone headroom centering",
    description: "Fits researcher portrait inside circular avatar without modifying facial identity or portrait pixels",
    userId,
    fetchTest: results
  });
});
var cachedBridgeToken = null;
async function getBridgeIdToken() {
  if (cachedBridgeToken && Date.now() < cachedBridgeToken.expiresAt) {
    return cachedBridgeToken.token;
  }
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebase_applet_config_default.apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "worker-bridge@scholarlens.org",
          password: "ScholarBridge#2026!Secure",
          returnSecureToken: true
        }),
        signal: AbortSignal.timeout(3e3)
      }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data?.idToken) {
      cachedBridgeToken = {
        token: String(data.idToken),
        expiresAt: Date.now() + 45 * 60 * 1e3
      };
      return cachedBridgeToken.token;
    }
  } catch {
  }
  return null;
}
var FIRESTORE_DOC_BASE = `https://firestore.googleapis.com/v1/projects/${firebase_applet_config_default.projectId}/databases/${firebase_applet_config_default.firestoreDatabaseId}/documents`;
app.get("/api/scholar/openalex-proxy", async (req, res) => {
  const rawTargetUrl = String(req.query.url || "").trim();
  if (!rawTargetUrl.startsWith("https://api.openalex.org/")) {
    res.status(400).json({ error: "Invalid OpenAlex URL" });
    return;
  }
  const cleanUrl = rawTargetUrl.replace(
    /([?&])(mailto|api_key)=[^&]+(&|$)/gi,
    (_m, p1, _k, p3) => p3 === "&" ? p1 : ""
  ).replace(/[?&]$/, "");
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const targetUrl = apiKey ? `${cleanUrl}${cleanUrl.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(apiKey)}` : cleanUrl;
  try {
    const oaRes = await fetch(targetUrl, {
      headers: {
        "User-Agent": "ScholarLens/2.0"
      },
      signal: AbortSignal.timeout(6500)
    });
    const text = await oaRes.text();
    res.status(oaRes.status).type("application/json").send(text);
  } catch {
    res.status(502).json({ error: "OpenAlex relay timeout" });
  }
});
app.get("/api/scholar/analyze", async (req, res) => {
  const userId = String(req.query.userId || "").trim();
  const queryName = String(req.query.queryName || "").trim();
  const forceRefresh = req.query.refresh === "1";
  if (!userId && !queryName) {
    res.status(400).json({ error: "Paste a Google Scholar profile link or researcher name." });
    return;
  }
  const cacheKey = `${userId.toLowerCase()}::${queryName.toLowerCase()}`;
  if (!forceRefresh) {
    const dailyCached = dailyAnalysisCache.getProfile(userId, queryName);
    if (dailyCached && dailyCached.data.source === "google-scholar-official") {
      res.setHeader("X-ScholarLens-Cache", "HIT");
      res.setHeader("X-Cache-Expires-At", String(dailyCached.expiresAt));
      res.json(dailyCached.data);
      return;
    }
    const memCached = profileCache.get(cacheKey);
    if (memCached && memCached.data.source === "google-scholar-official" && Date.now() - memCached.timestamp < PROFILE_FRESH_TTL_MS) {
      res.setHeader("X-ScholarLens-Cache", "HIT");
      res.setHeader(
        "X-Cache-Expires-At",
        String(memCached.timestamp + PROFILE_FRESH_TTL_MS)
      );
      res.json(memCached.data);
      return;
    }
  }
  try {
    const hasRealUserId = isValidScholarId(userId) && !isDerivedNameSlug(userId, queryName);
    const resolvedId = hasRealUserId ? userId : queryName ? await resolveGoogleScholarIdByName(queryName) || "" : userId;
    if (!forceRefresh && resolvedId) {
      const resolvedCached = dailyAnalysisCache.getProfile(resolvedId, queryName);
      if (resolvedCached && resolvedCached.data.source === "google-scholar-official") {
        dailyAnalysisCache.setProfile(resolvedCached.data, {
          requestedUserId: userId || resolvedId,
          queryName
        });
        res.setHeader("X-ScholarLens-Cache", "HIT");
        res.setHeader("X-Cache-Expires-At", String(resolvedCached.expiresAt));
        res.json(resolvedCached.data);
        return;
      }
    }
    const inflightKey = `${(resolvedId || userId).toLowerCase()}::${queryName.toLowerCase()}:${forceRefresh ? "refresh" : "normal"}`;
    const isDirectScholarIdLookup = isValidScholarId(resolvedId || userId);
    const scholarOutcome = {
      status: "error"
    };
    let analysisPromise = inFlightProfileResolves.get(inflightKey);
    if (!analysisPromise) {
      analysisPromise = (async () => {
        try {
          const isRateLimitedLookup = scholarDirectController.isBlocked() && !hasAnyScholarApiProvider();
          let built = null;
          let usedStaleFallback = false;
          const lookupId = resolvedId || userId;
          const lookupIdLower = lookupId.trim().toLowerCase();
          if (isRateLimitedLookup && isValidScholarId(lookupId)) {
            const staleEntry = dailyAnalysisCache.getStaleProfile(lookupId, queryName);
            if (staleEntry?.data?.source === "google-scholar-official" && staleEntry.data.profile?.publications?.length > 0 && (!queryName || isSameResearcherName2(staleEntry.data.profile.name, queryName))) {
              built = staleEntry.data;
              usedStaleFallback = true;
              scholarOutcome.status = "rate_limited";
            } else {
              const memFb = inMemoryFallbackProfiles.get(lookupIdLower);
              if (memFb && Date.now() - memFb.timestamp < IN_MEMORY_FALLBACK_TTL_MS && memFb.data.profile?.publications?.length > 0 && (!queryName || isSameResearcherName2(memFb.data.profile.name, queryName))) {
                built = memFb.data;
                usedStaleFallback = true;
                scholarOutcome.status = "rate_limited";
              }
            }
          }
          if (!built) {
            built = await buildLiveResearcherProfile(resolvedId, queryName, {
              strictScholarForId: isDirectScholarIdLookup,
              onScholarStatus: (status, retryAfter) => {
                scholarOutcome.status = status;
                scholarOutcome.retryAfterSeconds = retryAfter;
              }
            });
          }
          if ((!built || built.source !== "google-scholar-official") && isValidScholarId(lookupId) && scholarOutcome.status !== "not_found") {
            const staleEntry = dailyAnalysisCache.getStaleProfile(lookupId, queryName);
            if (staleEntry?.data?.source === "google-scholar-official" && staleEntry.data.profile?.publications?.length > 0 && (!queryName || isSameResearcherName2(staleEntry.data.profile.name, queryName))) {
              built = staleEntry.data;
              usedStaleFallback = true;
            }
          }
          if (!built) return null;
          built.profile.publications = enrichAndPrewarmProfileCoAuthors(
            built.profile.publications || []
          );
          const isFreshOfficial = !usedStaleFallback && built.source === "google-scholar-official";
          if (isFreshOfficial) {
            dailyAnalysisCache.setProfile(built, {
              requestedUserId: userId || resolvedId,
              queryName
            });
            const digest = buildWorksDigestFromProfile(built.profile);
            if (digest) {
              void getSocialStore().recordResearcherWorksDigest(digest).catch(() => {
              });
            }
            profileCache.set(cacheKey, {
              timestamp: Date.now(),
              data: built
            });
            if (built.profile.scholarUserId) {
              const canonLower = built.profile.scholarUserId.toLowerCase();
              profileCache.set(`${canonLower}::`, {
                timestamp: Date.now(),
                data: built
              });
              inMemoryFallbackProfiles.delete(canonLower);
            }
            if (lookupIdLower) {
              inMemoryFallbackProfiles.delete(lookupIdLower);
            }
          } else if ((built.profile.publications || []).length > 0) {
            const fbKey = (built.profile.scholarUserId || lookupId).trim().toLowerCase();
            if (fbKey) {
              inMemoryFallbackProfiles.set(fbKey, {
                timestamp: Date.now(),
                data: built
              });
            }
          }
          return { ...built, usedStaleFallback: !isFreshOfficial };
        } finally {
          inFlightProfileResolves.delete(inflightKey);
        }
      })();
      inFlightProfileResolves.set(inflightKey, analysisPromise);
    }
    const finalResult = await analysisPromise;
    if (!finalResult) {
      if (scholarOutcome.status === "rate_limited" || scholarDirectController.isBlocked()) {
        const blockedUntil = scholarDirectController.getBlockedUntil();
        const retryAfter = scholarOutcome.retryAfterSeconds || (blockedUntil > Date.now() ? Math.max(10, Math.ceil((blockedUntil - Date.now()) / 1e3)) : 30);
        res.setHeader("Retry-After", String(retryAfter));
        res.status(503).json({
          error: "Google Scholar is temporarily rate-limiting requests right now. Please try again in a moment.",
          code: "SCHOLAR_RATE_LIMITED",
          retryAfterSeconds: retryAfter
        });
        return;
      }
      if (scholarOutcome.status === "not_found") {
        res.status(404).json({
          error: "No public Google Scholar profile was found for that ID.",
          code: "SCHOLAR_NOT_FOUND"
        });
        return;
      }
      res.status(404).json({
        error: "Could not find public publications for that Google Scholar profile."
      });
      return;
    }
    const isStaleOrFallback = Boolean(finalResult.usedStaleFallback) || finalResult.source !== "google-scholar-official";
    const storedProfileMeta = !isStaleOrFallback ? dailyAnalysisCache.getProfile(
      finalResult.profile.scholarUserId || resolvedId || userId,
      queryName
    ) : null;
    res.setHeader("X-ScholarLens-Cache", isStaleOrFallback ? "STALE" : "MISS");
    res.setHeader(
      "X-Cache-Expires-At",
      String(
        isStaleOrFallback ? Date.now() + 2 * 60 * 1e3 : storedProfileMeta?.expiresAt || Date.now() + DAILY_CACHE_TTL_MS
      )
    );
    res.json({
      ...finalResult,
      profile: {
        ...finalResult.profile,
        publications: (finalResult.profile.publications || []).map((pub) => ({
          ...pub,
          ...pub.authorAffiliation ? {
            authorAffiliation: (() => {
              const av = pub.authorAffiliation.avatarUrl;
              if (typeof av === "string" && av.startsWith("data:")) {
                const { avatarUrl: _old, ...rest } = pub.authorAffiliation;
                const sid = pub.authorAffiliation.scholarUserId;
                return sid ? {
                  ...rest,
                  avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(sid)}&name=${encodeURIComponent(pub.authorAffiliation.name || "")}`
                } : rest;
              }
              return pub.authorAffiliation;
            })()
          } : {},
          coAuthors: (pub.coAuthors || []).map((ca) => {
            if (typeof ca.avatarUrl === "string" && ca.avatarUrl.startsWith("data:")) {
              const { avatarUrl: _old, ...rest } = ca;
              return ca.scholarUserId ? {
                ...rest,
                avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(ca.scholarUserId)}&name=${encodeURIComponent(ca.name || "")}`
              } : rest;
            }
            return ca;
          })
        }))
      }
    });
  } catch {
    res.status(500).json({ error: "Failed to analyze Google Scholar profile." });
  }
});
async function startServer() {
  const PORT = Number(process.env.PORT) || 3e3;
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path7.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*all", (_req, res) => {
      res.sendFile(path7.join(distPath, "index.html"));
    });
  }
  if (!process.env.VERCEL) {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`ScholarLens server running on http://localhost:${PORT}`);
      if (process.env.NODE_ENV !== "test") {
        scheduleDailyRegisteredDepartmentsRefresh();
      }
    });
  }
}
if (!process.env.VERCEL && !process.env.SKIP_SERVER_LISTEN) {
  void startServer();
}
var server_default = app;
export {
  app,
  buildLiveResearcherProfile,
  cleanVenueName,
  server_default as default,
  shouldExcludeNonPaperRecord
};
