import {createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT} from 'jose';
import {googleEmail, makeKey} from '../src/ledger.js';
import {HttpError} from './errors.js';

const keys = createRemoteJWKSet(
    new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);
const oauthUrl = 'https://oauth2.googleapis.com/token';
const accessTokens = new Map();

export function serviceAccount(secret) {
    if (secret === undefined || secret === '') throw new HttpError(503, 'service-account-missing');
    let account;
    try {
        account = JSON.parse(secret.trim());
    } catch {
        throw new HttpError(503, 'service-account-invalid');
    }
    if (
        account?.type !== 'service_account' ||
        !/^[a-z][a-z0-9-]{4,29}$/u.test(account.project_id) ||
        typeof account.client_email !== 'string' ||
        !account.client_email ||
        typeof account.private_key !== 'string' ||
        !account.private_key.startsWith('-----BEGIN PRIVATE KEY-----')
    )
        throw new HttpError(503, 'service-account-invalid');
    return account;
}

export async function authenticate(request, projectId) {
    const match = /^Bearer ([\w.-]+)$/u.exec(request.headers.get('Authorization') ?? '');
    if (!match) throw new HttpError(401, 'auth-required');
    let payload;
    try {
        ({payload} = await jwtVerify(match[1], keys, {
            algorithms: ['RS256'],
            issuer: 'https://securetoken.google.com/' + projectId,
            audience: projectId,
            requiredClaims: ['sub', 'iat', 'exp', 'auth_time']
        }));
    } catch {
        throw new HttpError(401, 'auth-required');
    }
    if (
        payload.aud !== projectId ||
        !/^[\w-]{1,128}$/u.test(payload.sub) ||
        payload.firebase?.sign_in_provider !== 'google.com' ||
        payload.email_verified !== true ||
        typeof payload.email !== 'string' ||
        typeof payload.auth_time !== 'number' ||
        typeof payload.iat !== 'number' ||
        payload.auth_time * 1000 > Date.now() ||
        payload.iat * 1000 > Date.now()
    )
        throw new HttpError(401, 'auth-required');
    const email = googleEmail(payload.email);
    return {uid: payload.sub, email, key: await makeKey(email)};
}

export async function firestoreToken(account) {
    const cacheKey = account.client_email + '/' + account.private_key_id;
    const cached = accessTokens.get(cacheKey);
    if (cached?.expiry > Date.now()) return cached.token;
    const key = await importPKCS8(account.private_key, 'RS256');
    const assertion = await new SignJWT({scope: 'https://www.googleapis.com/auth/datastore'})
        .setProtectedHeader({alg: 'RS256'})
        .setIssuer(account.client_email)
        .setAudience(oauthUrl)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(key);
    const response = await fetch(oauthUrl, {
        method: 'POST',
        body: new URLSearchParams({grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion}),
        signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new HttpError(503, 'history-unavailable');
    const {access_token: token, expires_in: seconds} = await response.json();
    if (!token || !seconds) throw new HttpError(503, 'history-unavailable');
    accessTokens.set(cacheKey, {token, expiry: Date.now() + (seconds - 60) * 1000});
    return token;
}
