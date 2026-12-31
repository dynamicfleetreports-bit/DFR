// Firebase Helper - Drop-in replacement for localStorage
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.8.0/firebase-app.js";
import { getFirestore, collection, doc, getDoc, setDoc, getDocs, deleteDoc, updateDoc } from "https://www.gstatic.com/firebasejs/12.8.0/firebase-firestore.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/12.8.0/firebase-auth.js";

const firebaseConfig = {
    apiKey: "AIzaSyC7wWkArf06LSrJnqNRYxjPJJyV659Z2gw",
    authDomain: "dynamic-fleet-reporting.firebaseapp.com",
    projectId: "dynamic-fleet-reporting",
    storageBucket: "dynamic-fleet-reporting.firebasestorage.app",
    messagingSenderId: "167911673918",
    appId: "1:167911673918:web:8315ef1ba74b78b949c16f"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// Owner login (used to gate internal-only admin pages — see auth-guard.js).
// window.dfrAuthReady resolves once with the current user (or null) the first
// time Firebase reports auth state, so pages awaiting it never race the check.
window.dfrAuth = auth;
window.dfrCurrentUser = null;
window.dfrAuthReady = new Promise(function(resolve){
    onAuthStateChanged(auth, function(user){
        window.dfrCurrentUser = user;
        resolve(user);
        document.dispatchEvent(new CustomEvent('dfr-auth-changed', { detail: { user: user } }));
    });
});
window.dfrSignIn = function(email, password){ return signInWithEmailAndPassword(auth, email, password); };
window.dfrSignOut = function(){ return signOut(auth); };

window.cloudStorage = {
    async setItem(key, value) {
        try {
            const docRef = doc(db, 'fleet-storage', key);
            await setDoc(docRef, { value: value, timestamp: new Date().toISOString() });
            return true;
        } catch (error) {
            console.error(`Error saving ${key}:`, error);
            return false;
        }
    },
    async getItem(key) {
        try {
            const docRef = doc(db, 'fleet-storage', key);
            const docSnap = await getDoc(docRef);
            return docSnap.exists() ? docSnap.data().value : null;
        } catch (error) {
            console.error(`Error loading ${key}:`, error);
            return null;
        }
    },
    async removeItem(key) {
        try {
            const docRef = doc(db, 'fleet-storage', key);
            await deleteDoc(docRef);
            return true;
        } catch (error) {
            console.error(`Error deleting ${key}:`, error);
            return false;
        }
    },
    async clear() {
        try {
            const querySnapshot = await getDocs(collection(db, 'fleet-storage'));
            await Promise.all(querySnapshot.docs.map(d => deleteDoc(d.ref)));
            return true;
        } catch (error) {
            console.error('Error clearing storage:', error);
            return false;
        }
    },
    async getAllKeys() {
        try {
            const querySnapshot = await getDocs(collection(db, 'fleet-storage'));
            return querySnapshot.docs.map(d => d.id);
        } catch (error) {
            console.error('Error loading keys:', error);
            return [];
        }
    }
};

// ── Inbox gate (owner pages) ────────────────────────────────────────────────
// Visitors' partner sign-ups / PIN changes / agreement signatures arrive as
// "inbox" messages. mirror-sync.js merges them into REFERRAL_PARTNERS right
// after the owner signs in. The first read of REFERRAL_PARTNERS on a page waits
// (max 15 s) for that merge so no page ever works from stale partner data.
(function () {
    var cs = window.cloudStorage;
    window.__dfrOrigStorage = {
        getItem:    cs.getItem.bind(cs),
        setItem:    cs.setItem.bind(cs),
        removeItem: cs.removeItem.bind(cs),
        getAllKeys: cs.getAllKeys.bind(cs)
    };
    window.DFR_INBOX_DONE = new Promise(function (res) { window.__dfrInboxResolve = res; });
    window.dfrAuthReady.then(function (u) { if (!u) window.__dfrInboxResolve(); });
    cs.getItem = async function (key) {
        if (key === 'REFERRAL_PARTNERS') {
            await Promise.race([window.DFR_INBOX_DONE, new Promise(function (r) { setTimeout(r, 15000); })]);
        }
        return window.__dfrOrigStorage.getItem(key);
    };
})();

window.db = db;
window.firestoreDoc = doc;
window.firestoreGetDoc = getDoc;
window.firestoreSetDoc = setDoc;
window.firestoreCollection = collection;
window.firestoreGetDocs = getDocs;
window.firestoreDeleteDoc = deleteDoc;
window.firestoreUpdateDoc = updateDoc;
