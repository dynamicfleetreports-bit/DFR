// public-storage.js  —  database access for pages that visitors use (no login).
//
// Visitors can NO LONGER read or write the real database. This file gives public
// pages the same `cloudStorage` calls they already use, but:
//   * reads come from small, sanitised "public-mirror" copies the owner's admin
//     pages publish (no bank details, ID numbers, e-mails, client contacts)
//   * writes become create-only "inbox" messages that the owner's admin pages
//     check and merge (visitors can never overwrite real data)
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.8.0/firebase-app.js";
import { getFirestore, collection, doc, getDoc, setDoc, addDoc } from "https://www.gstatic.com/firebasejs/12.8.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyC7wWkArf06LSrJnqNRYxjPJJyV659Z2gw",
    authDomain: "dynamic-fleet-reporting.firebaseapp.com",
    projectId: "dynamic-fleet-reporting",
    storageBucket: "dynamic-fleet-reporting.firebasestorage.app",
    messagingSenderId: "167911673918",
    appId: "1:167911673918:web:8315ef1ba74b78b949c16f"
};

const app = initializeApp(firebaseConfig);
const db  = getFirestore(app);
window.db = db;

const MIRROR = 'public-mirror';
// Shared marketing text that visitors may still read/write directly (no sensitive data)
const PASSTHROUGH = ['DFR_MARKETING_POSTS', 'PARTNER_MARKETING_SCRIPTS', 'DFR_REEL_SCRIPTS', 'DFR_REEL_PENDING'];
const MAP = { REFERRAL_PARTNERS: 'PUBLIC_PARTNERS', FLEET_CLIENTS: 'PUBLIC_CLIENTS', LINK_CLICKS: 'PUBLIC_LINK_CLICKS' };

const cache = {};          // mirror doc name -> string | null
const snap  = {};          // last value each page read/wrote (used to work out what changed)

async function mirrorGet(name) {
    if (Object.prototype.hasOwnProperty.call(cache, name)) return cache[name];
    try {
        const s = await getDoc(doc(db, MIRROR, name));
        cache[name] = s.exists() ? s.data().value : null;
    } catch (e) {
        console.error('Error loading ' + name + ':', e);
        cache[name] = null;
    }
    return cache[name];
}

async function inbox(type, payload) {
    try {
        await addDoc(collection(db, 'inbox'), {
            type: type,
            payload: JSON.stringify(payload),
            createdAt: new Date().toISOString()
        });
        return true;
    } catch (e) {
        console.error('Could not send ' + type + ':', e);
        return false;
    }
}

function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

window.cloudStorage = {
    async getItem(key) {
        if (MAP[key]) {
            const v = await mirrorGet(MAP[key]);
            try { snap[key] = v ? JSON.parse(v) : null; } catch (e) { snap[key] = null; }
            return v;
        }
        if (/^(GLOBAL_|FX_)/.test(key)) {
            const raw = await mirrorGet('PUBLIC_SETTINGS');
            try { const o = raw ? JSON.parse(raw) : {}; return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : null; }
            catch (e) { return null; }
        }
        if (PASSTHROUGH.indexOf(key) > -1) {
            try { const s = await getDoc(doc(db, 'fleet-storage', key)); return s.exists() ? s.data().value : null; }
            catch (e) { console.error('Error loading ' + key + ':', e); return null; }
        }
        return null;   // anything else (e.g. the admin PIN) is not available to visitors
    },

    async setItem(key, value) {
        if (key === 'REFERRAL_PARTNERS') {
            let next; try { next = JSON.parse(value) || []; } catch (e) { return false; }
            const prev = Array.isArray(snap.REFERRAL_PARTNERS) ? snap.REFERRAL_PARTNERS : [];
            const prevById = {}; prev.forEach(p => { prevById[p.id] = p; });
            let ok = true;
            for (const p of next) {
                const old = prevById[p.id];
                if (!old) { ok = (await inbox('partner_signup', { partner: p })) && ok; continue; }
                const changes = {};
                Object.keys(p).forEach(k => { if (!same(p[k], old[k])) changes[k] = p[k]; });
                if (changes.loginHistory) {
                    changes.loginEntry = p.loginHistory[p.loginHistory.length - 1];
                    delete changes.loginHistory;
                }
                if (Object.keys(changes).length) ok = (await inbox('partner_update', { id: p.id, changes: changes })) && ok;
            }
            snap.REFERRAL_PARTNERS = next;
            cache.PUBLIC_PARTNERS = value;      // so this page sees its own change straight away
            return ok;
        }
        if (key === 'LINK_CLICKS') {
            let next; try { next = JSON.parse(value) || {}; } catch (e) { return false; }
            const prev = snap.LINK_CLICKS || {};
            const deltas = {};
            Object.keys(next).forEach(code => {
                const n = next[code] || {}, o = prev[code] || {};
                const dTotal = (n.total || 0) - (o.total || 0);
                if (dTotal <= 0) return;
                const d = { total: dTotal, byLink: {}, days: {}, lastClick: n.lastClick || Date.now() };
                Object.keys(n.byLink || {}).forEach(l => { const x = (n.byLink[l] || 0) - ((o.byLink || {})[l] || 0); if (x > 0) d.byLink[l] = x; });
                Object.keys(n.days || {}).forEach(l => { const x = (n.days[l] || 0) - ((o.days || {})[l] || 0); if (x > 0) d.days[l] = x; });
                deltas[code] = d;
            });
            snap.LINK_CLICKS = next;
            cache.PUBLIC_LINK_CLICKS = value;
            if (!Object.keys(deltas).length) return true;
            return await inbox('clicks', { deltas: deltas });
        }
        if (PASSTHROUGH.indexOf(key) > -1) {
            try { await setDoc(doc(db, 'fleet-storage', key), { value: value, timestamp: new Date().toISOString() }); return true; }
            catch (e) { console.error('Error saving ' + key + ':', e); return false; }
        }
        console.warn('Visitors cannot save ' + key);
        return false;
    },
    async removeItem() { return false; },
    async clear() { return false; },
    async getAllKeys() { return []; }
};
