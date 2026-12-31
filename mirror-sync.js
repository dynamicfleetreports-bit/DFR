// mirror-sync.js — owner-only. Loaded by auth-guard.js after the owner signs in.
//
// 1) processInbox(): merges messages visitors left in the create-only "inbox"
//    (partner sign-ups, PIN set-up, agreement signatures, link clicks) into the
//    real data, accepting only safe fields.
// 2) publish(): writes small SANITISED copies of the data that public pages need
//    to the "public-mirror" collection (no bank details, ID numbers, e-mails or
//    client contact details).
const O  = window.__dfrOrigStorage;
const db = window.db;
const MIRROR = 'public-mirror';

function parse(s, fb) { try { var v = JSON.parse(s); return v == null ? fb : v; } catch (e) { return fb; } }
function pick(o, keys) { var r = {}; keys.forEach(function (k) { if (o[k] !== undefined) r[k] = o[k]; }); return r; }

// ── What public pages may see about a partner ──────────────────────────────
const PARTNER_FIELDS = ['id', 'name', 'phone', 'status', 'commRate', 'overrideRate', 'parentPartnerId',
    'createdAt', 'signupDate', 'selfSignup', 'pin', 'principalRole', 'clientsAtYearStart',
    'commissionHistory', 'bonusHistory', 'commissionAmendment', 'commissionAmendment1SignedDate',
    'commissionStructure', 'agreementSignedDate'];
function sanitizePartner(p) { return pick(p, PARTNER_FIELDS); }

function fleetCount(c) {
    if (c.fleet) return Array.isArray(c.fleet) ? c.fleet.length : Object.keys(c.fleet).length;
    return c.fleetSize || 0;
}
// Only clients that came from a partner, and only what the partner portal needs
function sanitizeClient(c) {
    var r = pick(c, ['id', 'company', 'status', 'referralPartnerId', 'referralCode', 'pricing', 'activationDate',
        'onboardingSubmitted', 'reportSchedule', 'slaDate', 'slaExecuted', 'slaReceivedDate', 'slaSentDate']);
    r.fleetSize = fleetCount(c);
    r.contactName = '';
    return r;
}

// ── Publish the mirror ─────────────────────────────────────────────────────
const last = {};
async function publish() {
    var partners = parse(await O.getItem('REFERRAL_PARTNERS'), []);
    var clients  = parse(await O.getItem('FLEET_CLIENTS'), []);
    var clicks   = parse(await O.getItem('LINK_CLICKS'), {});
    var keys     = await O.getAllKeys();
    var settings = {};
    for (var i = 0; i < keys.length; i++) {
        if (/^(GLOBAL_|FX_)/.test(keys[i])) {
            var v = await O.getItem(keys[i]);
            if (v !== null && v !== undefined) settings[keys[i]] = v;
        }
    }
    var out = {
        PUBLIC_PARTNERS:    JSON.stringify(partners.filter(function (p) { return p && p.id; }).map(sanitizePartner)),
        PUBLIC_CLIENTS:     JSON.stringify(clients.filter(function (c) { return c && (c.referralPartnerId || c.referralCode); }).map(sanitizeClient)),
        PUBLIC_LINK_CLICKS: JSON.stringify(clicks),
        PUBLIC_SETTINGS:    JSON.stringify(settings)
    };
    var names = Object.keys(out);
    for (var n = 0; n < names.length; n++) {
        if (last[names[n]] === out[names[n]]) continue;
        await window.firestoreSetDoc(window.firestoreDoc(db, MIRROR, names[n]), { value: out[names[n]], timestamp: new Date().toISOString() });
        last[names[n]] = out[names[n]];
    }
}

// ── Merge visitor messages ─────────────────────────────────────────────────
function cleanDigits(s) { return String(s || '').replace(/\D/g, ''); }

async function processInbox() {
    var snapshot = await window.firestoreGetDocs(window.firestoreCollection(db, 'inbox'));
    if (snapshot.empty) return 0;
    var docs = snapshot.docs.slice().sort(function (a, b) { return String(a.data().createdAt).localeCompare(String(b.data().createdAt)); });

    var partners = parse(await O.getItem('REFERRAL_PARTNERS'), []);
    var clicks   = parse(await O.getItem('LINK_CLICKS'), {});
    var pChanged = false, cChanged = false, merged = 0, finished = [];

    docs.forEach(function (d) {
        var ev = d.data(), payload;
        try { payload = JSON.parse(ev.payload); } catch (e) { finished.push(d); return; }
        try {
            if (ev.type === 'partner_signup' && payload && payload.partner) {
                var p = payload.partner;
                var ok = p && typeof p.id === 'string' && /^partner_\d+$/.test(p.id) && typeof p.name === 'string' && p.name.trim() &&
                         JSON.stringify(p).length < 8000;
                var dup = ok && partners.some(function (x) {
                    return x.id === p.id || (p.phone && cleanDigits(x.phone) === cleanDigits(p.phone)) ||
                           (p.email && x.email && String(x.email).toLowerCase() === String(p.email).toLowerCase());
                });
                if (ok && !dup) {
                    var parentOk = p.parentPartnerId && partners.some(function (x) { return x.id === p.parentPartnerId; });
                    var clean = Object.assign({}, p, {
                        status: 'pending', commRate: 15, commissionHistory: [], bonusHistory: [], clientsAtYearStart: 0,
                        parentPartnerId: parentOk ? p.parentPartnerId : null,
                        overrideRate: parentOk ? 5 : null, selfSignup: true
                    });
                    ['agreementSignedDate', 'commissionAmendment', 'commissionAmendment1SignedDate', 'commissionStructure', 'loginHistory'].forEach(function (k) { delete clean[k]; });
                    partners.push(clean); pChanged = true; merged++;
                }
                finished.push(d);
            } else if (ev.type === 'partner_update' && payload && payload.id && payload.changes) {
                var cur = partners.find(function (x) { return x.id === payload.id; });
                var ch = payload.changes;
                if (cur) {
                    // PIN: only the first time (no PIN on file yet), so nobody can take over a portal
                    if (typeof ch.pin === 'string' && /^\d{4,10}$/.test(ch.pin) && !cur.pin) { cur.pin = ch.pin; pChanged = true; merged++; }
                    // Login history: append one entry
                    if (ch.loginEntry && typeof ch.loginEntry === 'object') {
                        cur.loginHistory = (cur.loginHistory || []).concat([{ date: String(ch.loginEntry.date || '').slice(0, 40), device: String(ch.loginEntry.device || '').slice(0, 120) }]).slice(-500);
                        pChanged = true;
                    }
                    // Agreement signature activates a PENDING partner only (never re-activates a deactivated one)
                    if (ch.status === 'active' && ch.agreementSignedDate && cur.status === 'pending') {
                        cur.status = 'active'; cur.agreementSignedDate = String(ch.agreementSignedDate).slice(0, 40);
                        cur.clientsAtYearStart = 0; pChanged = true; merged++;
                    }
                    // Commission amendment signature
                    if (ch.commissionStructure === 'sliding-scale-v1' && ch.commissionAmendment1SignedDate && !cur.commissionAmendment1SignedDate) {
                        cur.commissionAmendment1SignedDate = String(ch.commissionAmendment1SignedDate).slice(0, 40);
                        cur.commissionStructure = 'sliding-scale-v1'; pChanged = true; merged++;
                    }
                }
                finished.push(d);
            } else if (ev.type === 'clicks' && payload && payload.deltas) {
                Object.keys(payload.deltas).forEach(function (code) {
                    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(code)) return;
                    var dl = payload.deltas[code] || {};
                    var tot = Math.min(Math.max(parseInt(dl.total, 10) || 0, 0), 50);
                    if (!tot) return;
                    var e = clicks[code] = clicks[code] || { total: 0, byLink: {}, days: {}, lastClick: 0 };
                    e.byLink = e.byLink || {}; e.days = e.days || {};
                    e.total = (e.total || 0) + tot;
                    Object.keys(dl.byLink || {}).slice(0, 10).forEach(function (l) { if (/^[A-Za-z0-9_-]{1,30}$/.test(l)) e.byLink[l] = (e.byLink[l] || 0) + Math.min(parseInt(dl.byLink[l], 10) || 0, 50); });
                    Object.keys(dl.days || {}).slice(0, 5).forEach(function (l) { if (/^\d{4}-\d{2}-\d{2}$/.test(l)) e.days[l] = (e.days[l] || 0) + Math.min(parseInt(dl.days[l], 10) || 0, 50); });
                    e.lastClick = Date.now(); cChanged = true;
                });
                finished.push(d);
            } else {
                finished.push(d);   // unknown message: discard
            }
        } catch (e) { console.warn('inbox item skipped', e); }
    });

    var saved = true;
    if (pChanged) saved = (await O.setItem('REFERRAL_PARTNERS', JSON.stringify(partners))) && saved;
    if (cChanged) saved = (await O.setItem('LINK_CLICKS', JSON.stringify(clicks))) && saved;
    if (saved) {
        for (var i = 0; i < finished.length; i++) { try { await window.firestoreDeleteDoc(finished[i].ref); } catch (e) { /* retried next time */ } }
    }
    return merged;
}

// ── Keep the mirror fresh whenever an admin page saves relevant data ───────
var timer = null;
function schedule() { clearTimeout(timer); timer = setTimeout(function () { publish().catch(function (e) { console.error('mirror publish failed', e); }); }, 2500); }
(function wrapSetItem() {
    var cs = window.cloudStorage, orig = cs.setItem;
    cs.setItem = async function (k, v) {
        var r = await orig.call(cs, k, v);
        if (r && /^(REFERRAL_PARTNERS|FLEET_CLIENTS|LINK_CLICKS|GLOBAL_|FX_)/.test(k)) schedule();
        return r;
    };
})();

export async function run() {
    try { await processInbox(); }
    catch (e) { console.error('inbox merge failed', e); }
    finally { if (window.__dfrInboxResolve) window.__dfrInboxResolve(); }
    try { await publish(); } catch (e) { console.error('mirror publish failed', e); }
}
window.DFR_MIRROR = { run: run, publish: publish, processInbox: processInbox };
