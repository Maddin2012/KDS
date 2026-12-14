import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, collection, getDocs, addDoc, writeBatch, runTransaction, deleteField } from 'firebase/firestore';
import { createHash } from 'crypto';

// Gleiche Berechnung wie in der App: SHA-256 aus Werkstatt-Code, Kürzel und PIN
const pinHash = (wid, code, pin) => createHash('sha256').update(`kds:${wid}:${code}:${pin}`).digest('hex');

const env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
const W = 'TESTWERKSTATT001';
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'workshops', W), { name: 'T', members: { se: true, pe: true } });
  await setDoc(doc(db, 'workshops', W, 'members', 'se'), { monteur: 'SE' });
  await setDoc(doc(db, 'workshops', W, 'members', 'pe'), { monteur: 'PE' });
  await setDoc(doc(db, 'workshops', W, 'pins', 'SE'), { hash: pinHash(W, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W, 'adminClaims', 'se'), { monteur: 'SE', hash: pinHash(W, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W, 'protocols', 'p1'), { category: 'Kran', ts: 1 });
});
const se = env.authenticatedContext('se').firestore();
const pe = env.authenticatedContext('pe').firestore();
const fremd = env.authenticatedContext('fremd').firestore();
const anon = env.unauthenticatedContext().firestore();
let n = 0, ok = 0;
async function t(name, p) { n++; try { await p; ok++; console.log('✓', name); } catch (e) { console.log('✗', name, e.message); } }

await t('Admin SE darf Vorlage schreiben', assertSucceeds(setDoc(doc(se, 'workshops', W, 'templates', 'Kran'), { groups: [] })));
await t('Monteur PE darf Vorlage NICHT schreiben', assertFails(setDoc(doc(pe, 'workshops', W, 'templates', 'Kran'), { groups: [] })));
await t('PE darf Vorlagen lesen', assertSucceeds(getDocs(collection(pe, 'workshops', W, 'templates'))));
await t('PE darf Protokoll anlegen', assertSucceeds(addDoc(collection(pe, 'workshops', W, 'protocols'), { ts: 2 })));
await t('PE darf Protokoll NICHT ändern', assertFails(updateDoc(doc(pe, 'workshops', W, 'protocols', 'p1'), { ts: 9 })));
await t('PE darf Protokoll NICHT löschen', assertFails(deleteDoc(doc(pe, 'workshops', W, 'protocols', 'p1'))));
await t('Admin SE darf Abschlusszeit NICHT ändern', assertFails(updateDoc(doc(se, 'workshops', W, 'protocols', 'p1'), { ts: 9 })));
await t('Admin SE darf „abgeschlossen von“ NICHT ändern', assertFails(updateDoc(doc(se, 'workshops', W, 'protocols', 'p1'), { closedBy: 'XX' })));
await t('Admin SE darf Kategorie NICHT ändern', assertFails(updateDoc(doc(se, 'workshops', W, 'protocols', 'p1'), { category: 'PKW' })));
await t('Admin SE darf Protokoll bearbeiten (Kopf, Haken, Bemerkungen, Monteure)', assertSucceeds(updateDoc(doc(se, 'workshops', W, 'protocols', 'p1'),
  { header: { fId: 'MK 88' }, monteure: ['SE'], groups: [], editedBy: 'SE', editedAt: 5, edits: [{ by: 'SE', ts: 5 }] })));
await t('PE darf Protokoll NICHT bearbeiten', assertFails(updateDoc(doc(pe, 'workshops', W, 'protocols', 'p1'), { header: { fId: 'X' } })));
await t('SE darf Protokoll löschen', assertSucceeds(deleteDoc(doc(se, 'workshops', W, 'protocols', 'p1'))));
await t('PE darf fremden „Ich bin“-Eintrag NICHT ändern', assertFails(setDoc(doc(pe, 'workshops', W, 'members', 'se'), { monteur: 'PE' })));
await t('Fremder sieht keine Protokolle', assertFails(getDocs(collection(fremd, 'workshops', W, 'protocols'))));
await t('Fremder sieht keine Vorlagen', assertFails(getDocs(collection(fremd, 'workshops', W, 'templates'))));
await t('Fremder darf nur sich selbst beitreten lassen', assertSucceeds(updateDoc(doc(fremd, 'workshops', W), { 'members.fremd': true })));
await t('Mitglied darf andere nicht hinauswerfen (Beitritt fremd2 mit Änderung an pe)', assertFails(updateDoc(doc(env.authenticatedContext('fremd2').firestore(), 'workshops', W), { 'members.pe': false, 'members.fremd2': true })));
await t('Nicht angemeldet: kein Zugriff', assertFails(getDoc(doc(anon, 'workshops', W))));
await t('Werkstätten auflisten verboten', assertFails(getDocs(collection(se, 'workshops'))));
await t('Werkstatt löschen verboten', assertFails(deleteDoc(doc(se, 'workshops', W))));
await t('Außerhalb von workshops alles zu', assertFails(setDoc(doc(se, 'irgendwas', 'x'), { a: 1 })));
// ---------- PIN-Schutz ----------
const claimRef = (db, uid) => doc(db, 'workshops', W, 'adminClaims', uid);
const memberRef = (db, uid) => doc(db, 'workshops', W, 'members', uid);
async function claim(db, uid, code, pin) {
  const b = writeBatch(db);
  b.set(claimRef(db, uid), { monteur: code, hash: pinHash(W, code, pin) });
  b.set(memberRef(db, uid), { monteur: code });
  return b.commit();
}
await t('PIN-Prüfwerte sind für niemanden lesbar (auch nicht für Admin)', assertFails(getDoc(doc(se, 'workshops', W, 'pins', 'SE'))));
await t('PE kann sich ohne PIN nicht als SE eintragen', assertFails(setDoc(memberRef(pe, 'pe'), { monteur: 'SE' })));
await t('PE mit falscher PIN → kein Admin-Nachweis', assertFails(claim(pe, 'pe', 'SE', '9999')));
await t('PE darf sich nicht selbst eine neue SE-PIN setzen', assertFails(setDoc(doc(pe, 'workshops', W, 'pins', 'SE'), { hash: pinHash(W, 'SE', '0000') })));
await t('PE darf keine KÖ-PIN setzen (es gibt schon eine PIN)', assertFails(setDoc(doc(pe, 'workshops', W, 'pins', 'KÖ'), { hash: pinHash(W, 'KÖ', '0000') })));
await t('PE darf fremden Admin-Nachweis nicht lesen', assertFails(getDoc(claimRef(pe, 'se'))));
await t('Admin-Nachweis mit erfundenem Prüfwert scheitert', assertFails(setDoc(claimRef(pe, 'pe'), { monteur: 'SE', hash: 'a'.repeat(64) })));
const pe2 = env.authenticatedContext('pe').firestore();
await t('PE mit richtiger PIN wird Admin (Nachweis + Ich bin)', assertSucceeds(claim(pe2, 'pe', 'SE', '1111')));
await t('… und darf danach Vorlagen schreiben', assertSucceeds(setDoc(doc(pe2, 'workshops', W, 'templates', 'LKW'), { groups: [] })));
await t('Admin SE setzt PIN für KÖ', assertSucceeds((async () => { const b = writeBatch(se); b.set(doc(se, 'workshops', W, 'pins', 'KÖ'), { hash: pinHash(W, 'KÖ', '4242') }); b.set(doc(se, 'workshops', W, 'pinFlags', 'KÖ'), { set: true }); await b.commit(); })()));
await t('pinFlag ohne zugehörige PIN nicht möglich', assertFails(setDoc(doc(pe, 'workshops', W, 'pinFlags', 'XX'), { set: true })));
await t('Mitglieder sehen, für welche Kürzel es eine PIN gibt', assertSucceeds(getDoc(doc(pe, 'workshops', W, 'pinFlags', 'KÖ'))));
await t('SE ändert eigene PIN', assertSucceeds(setDoc(doc(se, 'workshops', W, 'pins', 'SE'), { hash: pinHash(W, 'SE', '2222') })));
await t('Alter Nachweis von PE gilt nach PIN-Änderung nicht mehr', assertFails(setDoc(doc(pe2, 'workshops', W, 'templates', 'LKW'), { groups: [1] })));
await t('Auch SE muss sich nach eigener PIN-Änderung neu nachweisen', assertFails(setDoc(doc(se, 'workshops', W, 'templates', 'LKW'), { groups: [2] })));
await t('SE mit neuer PIN wieder Admin', assertSucceeds(claim(se, 'se', 'SE', '2222')));
await t('Ich bin auf PE zurück + Nachweis löschen erlaubt', assertSucceeds((async () => { await setDoc(memberRef(pe2, 'pe'), { monteur: 'PE' }); await deleteDoc(claimRef(pe2, 'pe')); })()));

// Einrichtung: neue Werkstatt ohne PINs – erste PIN darf gesetzt werden, zweite „erste“ nicht mehr
const W2 = 'NEUEWERKSTATT002';
const a = env.authenticatedContext('a').firestore(), bb = env.authenticatedContext('b').firestore();
await t('Neue Werkstatt anlegen', assertSucceeds(setDoc(doc(a, 'workshops', W2), { name: 'N', members: { a: true } })));
await env.withSecurityRulesDisabled(async (c) => setDoc(doc(c.firestore(), 'workshops', W2), { name: 'N', members: { a: true, b: true } }));
await t('Erste PIN (SE) bei Einrichtung', assertSucceeds((async () => { const b = writeBatch(a); b.set(doc(a, 'workshops', W2, 'pins', 'SE'), { hash: pinHash(W2, 'SE', '2721') }); b.set(doc(a, 'workshops', W2, 'pinFlags', 'SE'), { set: true }); await b.commit(); })()));
await t('Danach kann ein anderes Mitglied keine „erste“ PIN mehr setzen (KÖ)', assertFails(setDoc(doc(bb, 'workshops', W2, 'pins', 'KÖ'), { hash: pinHash(W2, 'KÖ', '0000') })));
await t('… und die SE-PIN nicht überschreiben', assertFails(setDoc(doc(bb, 'workshops', W2, 'pins', 'SE'), { hash: pinHash(W2, 'SE', '0000') })));
await t('KÖ kann sich ohne festgelegte KÖ-PIN nicht als Admin nachweisen', assertFails((async () => { const b = writeBatch(bb); b.set(doc(bb, 'workshops', W2, 'adminClaims', 'b'), { monteur: 'KÖ', hash: pinHash(W2, 'KÖ', '') }); b.set(doc(bb, 'workshops', W2, 'members', 'b'), { monteur: 'KÖ' }); await b.commit(); })()));

// ---------- Wiederherstellungs-Code ----------
const recHash = (wid, code, rc) => createHash('sha256').update(`kds-rec:${wid}:${code}:${rc}`).digest('hex');
const W3 = 'RECOVERYWERKST03';
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'workshops', W3), { name: 'R', members: { se: true, pe: true, ko: true } });
  await setDoc(doc(db, 'workshops', W3, 'pins', 'SE'), { hash: pinHash(W3, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W3, 'recoveries', 'SE'), { hash: recHash(W3, 'SE', 'ALTCODE') });
  await setDoc(doc(db, 'workshops', W3, 'pins', 'KÖ'), { hash: pinHash(W3, 'KÖ', '3333') });
  await setDoc(doc(db, 'workshops', W3, 'adminClaims', 'ko'), { monteur: 'KÖ', hash: pinHash(W3, 'KÖ', '3333') });
});
const reset = (db, rc, newPin, newRc) => { const b = writeBatch(db);
  b.set(doc(db, 'workshops', W3, 'pins', 'SE'), { hash: pinHash(W3, 'SE', newPin), rec: recHash(W3, 'SE', rc) });
  b.set(doc(db, 'workshops', W3, 'recoveries', 'SE'), { hash: recHash(W3, 'SE', newRc), prev: recHash(W3, 'SE', rc) });
  return b.commit(); };
const seR = env.authenticatedContext('se').firestore(), peR = env.authenticatedContext('pe').firestore(), koR = env.authenticatedContext('ko').firestore();
await t('Wiederherstellungs-Codes sind nicht lesbar', assertFails(getDoc(doc(seR, 'workshops', W3, 'recoveries', 'SE'))));
await t('PIN zurücksetzen mit falschem Code scheitert', assertFails(reset(peR, 'FALSCH', '9999', 'NEU1')));
await t('Code erneuern ohne alten Code scheitert (Nicht-Admin)', assertFails(setDoc(doc(peR, 'workshops', W3, 'recoveries', 'SE'), { hash: recHash(W3, 'SE', 'X') })));
await t('PIN zurücksetzen mit richtigem Code klappt', assertSucceeds(reset(seR, 'ALTCODE', '2721', 'NEUCODE')));
await t('… danach Anmeldung mit neuer PIN', assertSucceeds((async () => { const b = writeBatch(seR); b.set(doc(seR, 'workshops', W3, 'adminClaims', 'se'), { monteur: 'SE', hash: pinHash(W3, 'SE', '2721') }); b.set(doc(seR, 'workshops', W3, 'members', 'se'), { monteur: 'SE' }); await b.commit(); })()));
await t('Alter Code ist danach verbraucht', assertFails(reset(peR, 'ALTCODE', '0000', 'NEU2')));
await t('Admin KÖ setzt PIN von SE zurück (anderer Admin)', assertSucceeds(setDoc(doc(koR, 'workshops', W3, 'pins', 'SE'), { hash: pinHash(W3, 'SE', '4444') })));
await t('Admin KÖ erstellt neuen Code für SE', assertSucceeds(setDoc(doc(koR, 'workshops', W3, 'recoveries', 'SE'), { hash: recHash(W3, 'SE', 'KOCODE') })));
await t('Nicht-Admin kann keine PIN ohne Code setzen', assertFails(setDoc(doc(peR, 'workshops', W3, 'pins', 'SE'), { hash: pinHash(W3, 'SE', '5555') })));

// ---------- Fuhrpark ----------
const W4 = 'FUHRPARKWERKST04';
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'workshops', W4), { name: 'F', members: { se: true, pe: true } });
  await setDoc(doc(db, 'workshops', W4, 'pins', 'SE'), { hash: pinHash(W4, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W4, 'adminClaims', 'se'), { monteur: 'SE', hash: pinHash(W4, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W4, 'fahrzeuge', 'v1'), { code: '088', typ: 'MK 88 Plus', kz: 'OD-KS 088', letzterService: '' });
});
const seF = env.authenticatedContext('se').firestore(), peF = env.authenticatedContext('pe').firestore(), frF = env.authenticatedContext('fremd').firestore();
const vRef = (db, id) => doc(db, 'workshops', W4, 'fahrzeuge', id);
await t('Mitglied liest Fuhrpark', assertSucceeds(getDocs(collection(peF, 'workshops', W4, 'fahrzeuge'))));
await t('Fremder liest Fuhrpark NICHT', assertFails(getDocs(collection(frF, 'workshops', W4, 'fahrzeuge'))));
await t('Admin legt Fahrzeug an', assertSucceeds(setDoc(vRef(seF, 'v2'), { code: '100', typ: 'MK 100' })));
await t('Admin ändert Fahrzeug', assertSucceeds(updateDoc(vRef(seF, 'v2'), { kz: 'HH-KS 100', hu: '2027-05-01' })));
await t('Mitarbeiter legt KEIN Fahrzeug an', assertFails(setDoc(vRef(peF, 'v3'), { code: '1', typ: 'X' })));
await t('Mitarbeiter ändert KEIN Kennzeichen', assertFails(updateDoc(vRef(peF, 'v1'), { kz: 'XX' })));
await t('Mitarbeiter setzt „letzter Service“', assertSucceeds(updateDoc(vRef(peF, 'v1'), { letzterService: '2026-11-22', letzterServiceVon: 'PE' })));
await t('… aber nicht zusammen mit anderen Feldern', assertFails(updateDoc(vRef(peF, 'v1'), { letzterService: '2026-11-23', hu: '2030-01-01' })));
await t('Mitarbeiter löscht KEIN Fahrzeug', assertFails(deleteDoc(vRef(peF, 'v1'))));
await t('Admin löscht Fahrzeug', assertSucceeds(deleteDoc(vRef(seF, 'v2'))));

// ---------- Werkstattaufträge ----------
const oRef = (db, id) => doc(db, 'workshops', W4, 'auftraege', id);
const zRef = (db, k) => doc(db, 'workshops', W4, 'zaehler', k);
await t('Mitarbeiter legt Auftrag an', assertSucceeds(setDoc(oRef(peF, 'a1'), { nr: '088-20261122-001', status: 'offen', rows: [] })));
await t('Auftrag ohne Nummer abgelehnt', assertFails(setDoc(oRef(peF, 'a2'), { status: 'offen' })));
await t('Mitarbeiter bearbeitet Auftrag', assertSucceeds(updateDoc(oRef(peF, 'a1'), { status: 'arbeit', km: '120000' })));
await t('Nummer nachträglich ändern abgelehnt', assertFails(updateDoc(oRef(peF, 'a1'), { nr: '999' })));
await t('Fremder liest keine Aufträge', assertFails(getDocs(collection(frF, 'workshops', W4, 'auftraege'))));
await t('Mitarbeiter löscht KEINEN Auftrag', assertFails(deleteDoc(oRef(peF, 'a1'))));
await t('Mitarbeiter schließt Auftrag ab (1/2)', assertSucceeds(updateDoc(oRef(peF, 'a1'), { status: 'erledigt' })));
await t('Admin schließt Auftrag endgültig ab (2/2)', assertSucceeds(updateDoc(oRef(seF, 'a1'), { status: 'fertig' })));
await t('Mitarbeiter ändert abgeschlossenen Auftrag NICHT', assertFails(updateDoc(oRef(peF, 'a1'), { km: '1' })));
await t('Mitarbeiter öffnet abgeschlossenen Auftrag NICHT wieder', assertFails(updateDoc(oRef(peF, 'a1'), { status: 'offen' })));
await t('Admin ändert abgeschlossenen Auftrag', assertSucceeds(updateDoc(oRef(seF, 'a1'), { km: '2', status: 'offen' })));
await t('… danach wieder offen: Mitarbeiter darf ändern', assertSucceeds(updateDoc(oRef(peF, 'a1'), { km: '3' })));
await t('Admin löscht Auftrag', assertSucceeds(deleteDoc(oRef(seF, 'a1'))));
await t('Zähler startet bei 1', assertSucceeds(setDoc(zRef(peF, '088-20261122'), { n: 1 })));
await t('Zähler +1', assertSucceeds(setDoc(zRef(peF, '088-20261122'), { n: 2 })));
await t('Zähler springen abgelehnt', assertFails(setDoc(zRef(peF, '088-20261122'), { n: 5 })));
await t('Zähler zurücksetzen abgelehnt', assertFails(setDoc(zRef(peF, '088-20261122'), { n: 1 })));

// ---------- Lager ----------
const aRef = (db, id) => doc(db, 'workshops', W4, 'artikel', id);
const bRef = (db, aid, bid) => doc(db, 'workshops', W4, 'artikel', aid, 'buchungen', bid);
async function book(db, aid, bid, typ, menge, { fakeNeu, skipBooking } = {}) {
  return runTransaction(db, async (tx) => {
    const s = await tx.get(aRef(db, aid)); const cur = s.data().bestand;
    const neu = fakeNeu !== undefined ? fakeNeu : (typ === 'Zulauf' ? cur + menge : typ === 'Entnahme' ? cur - menge : menge);
    tx.update(aRef(db, aid), { bestand: neu, bestandVon: 'PE', lastBooking: bid });
    if (!skipBooking) tx.set(bRef(db, aid, bid), { typ, menge: typ === 'Korrektur' ? neu - cur : menge, grund: '', ts: 1, bestandVorher: cur, bestandNachher: neu, von: 'PE' });
  });
}
await t('Admin legt Artikel an', assertSucceeds(setDoc(aRef(seF, 'oel'), { sku: 'HLP46', name: 'Hydrauliköl', bestand: 0, minBestand: 50, preis: 3.5 })));
await t('Mitarbeiter legt KEINEN Artikel an', assertFails(setDoc(aRef(peF, 'x'), { name: 'X', bestand: 0 })));
await t('Mitarbeiter ändert KEINEN Preis', assertFails(updateDoc(aRef(peF, 'oel'), { preis: 1 })));
await t('Mitarbeiter bucht Zulauf 100', assertSucceeds(book(peF, 'oel', 'b1', 'Zulauf', 100)));
await t('Mitarbeiter bucht Entnahme 20,5', assertSucceeds(book(peF, 'oel', 'b2', 'Entnahme', 20.5)));
await t('Zulauf mit Kommazahlen 0,1 + 0,2', assertSucceeds(book(peF, 'oel', 'b2b', 'Zulauf', 0.1)));
await t('Bestand ändern OHNE Buchung abgelehnt', assertFails(book(peF, 'oel', 'b3', 'Zulauf', 5, { skipBooking: true })));
await t('Falsche Rechnung abgelehnt (Zulauf 5, Bestand +500)', assertFails(book(peF, 'oel', 'b4', 'Zulauf', 5, { fakeNeu: 999 })));
await t('Entnahme unter 0 abgelehnt', assertFails(book(peF, 'oel', 'b5', 'Entnahme', 1000)));
await t('Korrektur (Inventur) durch Mitarbeiter abgelehnt', assertFails(book(peF, 'oel', 'b6', 'Korrektur', 10)));
await t('Korrektur (Inventur) durch Admin', assertSucceeds(book(seF, 'oel', 'b7', 'Korrektur', 75)));
await t('Alte Buchung wiederverwenden abgelehnt', assertFails(book(peF, 'oel', 'b1', 'Zulauf', 1)));
await t('Buchung nachträglich ändern abgelehnt', assertFails(updateDoc(bRef(peF, 'oel', 'b1'), { menge: 1 })));
await t('Mitarbeiter liest Historie', assertSucceeds(getDocs(collection(peF, 'workshops', W4, 'artikel', 'oel', 'buchungen'))));
await t('Mitarbeiter ändert KEINE Lagerorte', assertFails(setDoc(doc(peF, 'workshops', W4, 'einstellungen', 'lager'), { lagerorte: ['X'] })));
await t('Admin ändert Lagerorte', assertSucceeds(setDoc(doc(seF, 'workshops', W4, 'einstellungen', 'lager'), { lagerorte: ['Halle 2'] })));
await t('Mitarbeiter löscht KEINEN Artikel', assertFails(deleteDoc(aRef(peF, 'oel'))));

// ---------- Nutzer sperren ----------
const W5 = 'SPERRWERKSTATT05';
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'workshops', W5), { name: 'S', members: { se: true, pe: true, br: true } });
  await setDoc(doc(db, 'workshops', W5, 'members', 'se'), { monteur: 'SE' });
  await setDoc(doc(db, 'workshops', W5, 'members', 'pe'), { monteur: 'PE' });
  await setDoc(doc(db, 'workshops', W5, 'members', 'br'), { monteur: 'BR' });
  await setDoc(doc(db, 'workshops', W5, 'pins', 'SE'), { hash: pinHash(W5, 'SE', '1111') });
  await setDoc(doc(db, 'workshops', W5, 'adminClaims', 'se'), { monteur: 'SE', hash: pinHash(W5, 'SE', '1111') });
});
const ws5 = (db) => doc(db, 'workshops', W5);
const peS = env.authenticatedContext('pe').firestore(), brS = env.authenticatedContext('br').firestore(), seS = env.authenticatedContext('se').firestore();
await t('Mitarbeiter sperrt KEINEN anderen', assertFails(updateDoc(ws5(brS), { gesperrt: ['PE'], 'members.pe': false })));
await t('Mitarbeiter setzt KEINE Sperrliste', assertFails(updateDoc(ws5(brS), { gesperrt: ['PE'] })));
await t('Admin kann KEIN Admin-Kürzel sperren', assertFails(updateDoc(ws5(seS), { gesperrt: ['KÖ'] })));
await t('Admin sperrt PE (Kürzel + Gerät)', assertSucceeds(updateDoc(ws5(seS), { gesperrt: ['PE'], 'members.pe': false })));
await t('Gesperrtes Gerät liest nichts mehr', assertFails(getDocs(collection(peS, 'workshops', W5, 'members'))));
await t('Gesperrtes Gerät tritt NICHT erneut bei', assertFails(updateDoc(ws5(peS), { 'members.pe': true })));
await t('Anderes Gerät wählt gesperrtes Kürzel NICHT', assertFails(setDoc(doc(brS, 'workshops', W5, 'members', 'br'), { monteur: 'PE' })));
await t('Anderes Kürzel weiterhin wählbar', assertSucceeds(setDoc(doc(brS, 'workshops', W5, 'members', 'br'), { monteur: 'KE' })));
await t('Mitarbeiter hebt Sperre NICHT auf', assertFails(updateDoc(ws5(brS), { gesperrt: [], 'members.pe': true })));
await t('Neues Gerät tritt normal bei', assertSucceeds(updateDoc(ws5(env.authenticatedContext('neu').firestore()), { 'members.neu': true })));
await t('Admin entsperrt PE', assertSucceeds(updateDoc(ws5(seS), { gesperrt: [], 'members.pe': deleteField() })));
await t('Entsperrtes Gerät tritt wieder bei', assertSucceeds(updateDoc(ws5(peS), { 'members.pe': true })));

// ---------- Fahrzeugakte ----------
const ak = (db, ...p) => doc(db, 'workshops', W5, 'akten', 'v1', ...p);
const brA = env.authenticatedContext('br').firestore(), seA = env.authenticatedContext('se').firestore(), keA = env.authenticatedContext('neu').firestore();
await t('Admin pflegt Ersatzteile/Ölsorten', assertSucceeds(setDoc(ak(seA), { teile: [{ name: 'Filter' }], oele: [] })));
await t('Mitarbeiter ändert Ersatzteile NICHT', assertFails(setDoc(ak(brA), { teile: [] }, { merge: true })));
await t('Mitarbeiter liest Akte', assertSucceeds(getDoc(ak(brA))));
await t('Mitarbeiter schreibt Notiz', assertSucceeds(setDoc(ak(brA, 'notizen', 'n1'), { text: 'Ölverlust', uid: 'br', von: 'BR', ts: 1 })));
await t('Notiz im fremden Namen abgelehnt', assertFails(setDoc(ak(brA, 'notizen', 'n2'), { text: 'x', uid: 'se', ts: 1 })));
await t('Anderer Mitarbeiter löscht fremde Notiz NICHT', assertFails(deleteDoc(ak(keA, 'notizen', 'n1'))));
await t('Admin löscht Notiz', assertSucceeds(deleteDoc(ak(seA, 'notizen', 'n1'))));

// ---------- To-Do-Liste (nur SE/KÖ) ----------
const td = (db, id) => doc(db, 'workshops', W5, 'todos', id);
const tdo = { text: 'Spiegel tauschen', code: '243', vehId: '', done: false, uid: 'se', von: 'SE', ts: 1 };
await t('Admin trägt To-Do ein', assertSucceeds(setDoc(td(seA, 't1'), tdo)));
await t('Admin liest To-Dos', assertSucceeds(getDoc(td(seA, 't1'))));
await t('To-Do im fremden Namen abgelehnt', assertFails(setDoc(td(seA, 't2'), { ...tdo, uid: 'br' })));
await t('Leeres To-Do abgelehnt', assertFails(setDoc(td(seA, 't3'), { ...tdo, text: '' })));
await t('Admin hakt To-Do ab', assertSucceeds(setDoc(td(seA, 't1'), { ...tdo, done: true, doneVon: 'SE' })));
await t('Mitarbeiter liest To-Dos NICHT', assertFails(getDoc(td(brA, 't1'))));
await t('Mitarbeiter listet To-Dos NICHT', assertFails(getDocs(collection(brA, 'workshops', W5, 'todos'))));
await t('Mitarbeiter trägt KEIN To-Do ein', assertFails(setDoc(td(brA, 't5'), { ...tdo, uid: 'br' })));
await t('Mitarbeiter hakt NICHT ab', assertFails(setDoc(td(brA, 't1'), { ...tdo, done: false })));
await t('Mitarbeiter löscht NICHT', assertFails(deleteDoc(td(brA, 't1'))));
await t('Admin löscht To-Do', assertSucceeds(deleteDoc(td(seA, 't1'))));
// ---------- Artikel-Fotos ----------
const abi = (db, id) => doc(db, 'workshops', W5, 'artikel', 'fotoA', 'bilder', id);
const jpg = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
await t('Admin legt Artikel für Foto an', assertSucceeds(setDoc(doc(seA, 'workshops', W5, 'artikel', 'fotoA'), { name: 'Filter', bestand: 0 })));
await t('Admin speichert Artikel-Foto', assertSucceeds(setDoc(abi(seA, 'b1'), { data: jpg, thumb: jpg, name: 'Typenschild', von: 'SE', ts: 1 })));
await t('Mitarbeiter sieht Artikel-Foto', assertSucceeds(getDoc(abi(brA, 'b1'))));
await t('Mitarbeiter speichert KEIN Artikel-Foto', assertFails(setDoc(abi(brA, 'b2'), { data: jpg, von: 'BR', ts: 1 })));
await t('Kein Bild (falscher Inhalt) abgelehnt', assertFails(setDoc(abi(seA, 'b3'), { data: 'hallo', ts: 1 })));
await t('Mitarbeiter löscht Artikel-Foto NICHT', assertFails(deleteDoc(abi(brA, 'b1'))));
await t('Admin löscht Artikel-Foto', assertSucceeds(deleteDoc(abi(seA, 'b1'))));
const ps = (db, id) => doc(db, 'workshops', W5, 'pruefskip', id);
await t('Admin hakt Prüfung ab', assertSucceeds(setDoc(ps(seA, 'v1'), { code: '063', tacho: 'nie', hu: '2025-01-01', grund: { tacho: 'Selbstfahrende Arbeitsmaschine' }, von: 'SE', ts: 1 })));
await t('Admin liest abgehakte Prüfungen', assertSucceeds(getDoc(ps(seA, 'v1'))));
await t('Unbekanntes Feld in Prüf-Abhaken abgelehnt', assertFails(setDoc(ps(seA, 'v2'), { code: '1', foo: 'x' })));
await t('Mitarbeiter liest abgehakte Prüfungen NICHT', assertFails(getDoc(ps(brA, 'v1'))));
await t('Mitarbeiter hakt Prüfung NICHT ab', assertFails(setDoc(ps(brA, 'v3'), { code: '1', sp: 'nie' })));
await t('Mitarbeiter löscht Prüf-Abhaken NICHT', assertFails(deleteDoc(ps(brA, 'v1'))));
await t('Admin nimmt Abhaken zurück', assertSucceeds(deleteDoc(ps(seA, 'v1'))));
await t('Mitarbeiter lädt Datei-Stück hoch', assertSucceeds(setDoc(ak(brA, 'dateien', 'f1', 'teile', '0000'), { data: 'AAAA', n: 0 })));
await t('Mitarbeiter legt Datei an', assertSucceeds(setDoc(ak(brA, 'dateien', 'f1'), { kind: 'bild', name: 'a.jpg', uid: 'br', chunks: 1, ts: 1 })));
await t('Ersteller benennt eigene Datei um', assertSucceeds(updateDoc(ak(brA, 'dateien', 'f1'), { name: 'Typenschild.jpg', renamedBy: 'BR', renamedAt: 2 })));
await t('Anderer Mitarbeiter benennt fremde Datei NICHT um', assertFails(updateDoc(ak(keA, 'dateien', 'f1'), { name: 'x.jpg' })));
await t('Admin benennt Datei um', assertSucceeds(updateDoc(ak(seA, 'dateien', 'f1'), { name: 'Kran vorne.jpg', renamedBy: 'SE', renamedAt: 3 })));
await t('Umbenennen ändert sonst nichts (Art)', assertFails(updateDoc(ak(seA, 'dateien', 'f1'), { kind: 'dok' })));
await t('Leerer Dateiname abgelehnt', assertFails(updateDoc(ak(seA, 'dateien', 'f1'), { name: '' })));
await t('Stück nach Fertigstellung nicht mehr anhängen', assertFails(setDoc(ak(brA, 'dateien', 'f1', 'teile', '0001'), { data: 'BBBB', n: 1 })));
await t('Falsche Dateiart abgelehnt', assertFails(setDoc(ak(brA, 'dateien', 'f2'), { kind: 'exe', name: 'x', uid: 'br' })));
await t('Anderer Mitarbeiter löscht fremde Datei NICHT', assertFails(deleteDoc(ak(keA, 'dateien', 'f1'))));
await t('Mitarbeiter liest Datei-Stücke', assertSucceeds(getDocs(collection(keA, 'workshops', W5, 'akten', 'v1', 'dateien', 'f1', 'teile'))));
await t('Ersteller löscht eigene Datei samt Stücken', assertSucceeds((async () => { const b = writeBatch(brA); b.delete(ak(brA, 'dateien', 'f1', 'teile', '0000')); b.delete(ak(brA, 'dateien', 'f1')); await b.commit(); })()));
await t('Fremder liest keine Akte', assertFails(getDoc(ak(env.authenticatedContext('fremdX').firestore()))));

// ---------- Laufende Servicelisten ----------
const lf = (db, id) => doc(db, 'workshops', W5, 'laufend', id);
await t('Gerät veröffentlicht eigene laufende Liste', assertSucceeds(setDoc(lf(brA, 'br_Kran'), { uid: 'br', cat: 'Kran', draft: {}, ts: 1 })));
await t('Fremde Kennung abgelehnt', assertFails(setDoc(lf(brA, 'se_Kran'), { uid: 'br', cat: 'Kran' })));
await t('Fremde uid im Inhalt abgelehnt', assertFails(setDoc(lf(brA, 'br_LKW'), { uid: 'se', cat: 'LKW' })));
await t('Andere Mitglieder lesen live mit', assertSucceeds(getDoc(lf(keA, 'br_Kran'))));
await t('Anderer Mitarbeiter löscht fremde Liste NICHT', assertFails(deleteDoc(lf(keA, 'br_Kran'))));
await t('Admin räumt fremde Liste auf', assertSucceeds(deleteDoc(lf(seA, 'br_Kran'))));
await t('Fremder liest keine laufenden Listen', assertFails(getDoc(lf(env.authenticatedContext('fremdY').firestore(), 'br_Kran'))));

// ---------- Anhänge an Aufträgen ----------
await env.withSecurityRulesDisabled(async (c) => { const db = c.firestore();
  await setDoc(doc(db, 'workshops', W5, 'auftraege', 'a1'), { nr: 'X-1', status: 'offen' });
  await setDoc(doc(db, 'workshops', W5, 'auftraege', 'a2'), { nr: 'X-2', status: 'fertig' }); });
const ad = (db, oid, ...p) => doc(db, 'workshops', W5, 'auftraege', oid, 'dateien', ...p);
await t('Mitarbeiter lädt Stück zum offenen Auftrag hoch', assertSucceeds(setDoc(ad(brA, 'a1', 'f1', 'teile', '0000'), { data: 'AAAA', n: 0 })));
await t('Mitarbeiter hängt Datei an offenen Auftrag', assertSucceeds(setDoc(ad(brA, 'a1', 'f1'), { name: 'foto.jpg', kind: 'bild', uid: 'br', ts: 1 })));
await t('Anderer Mitarbeiter löscht fremden Anhang NICHT', assertFails(deleteDoc(ad(keA, 'a1', 'f1'))));
await t('Mitarbeiter sieht Anhänge', assertSucceeds(getDocs(collection(keA, 'workshops', W5, 'auftraege', 'a1', 'dateien'))));
await t('Anhang an abgeschlossenen Auftrag (Mitarbeiter) abgelehnt', assertFails(setDoc(ad(brA, 'a2', 'f2'), { name: 'x.pdf', uid: 'br' })));
await t('Admin hängt an abgeschlossenen Auftrag an', assertSucceeds(setDoc(ad(seA, 'a2', 'f3'), { name: 'x.pdf', uid: 'se' })));
await t('Ersteller löscht eigenen Anhang', assertSucceeds((async () => { const b = writeBatch(brA); b.delete(ad(brA, 'a1', 'f1', 'teile', '0000')); b.delete(ad(brA, 'a1', 'f1')); await b.commit(); })()));

// ---------- Zweistufiger Abschluss ----------
await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), 'workshops', W5, 'auftraege', 'a3'), { nr: 'X-3', status: 'arbeit' }); });
const a3 = (db) => doc(db, 'workshops', W5, 'auftraege', 'a3');
await t('Mitarbeiter schließt ab (1/2)', assertSucceeds(updateDoc(a3(brA), { status: 'erledigt' })));
await t('Mitarbeiter darf nach 1/2 noch ändern', assertSucceeds(updateDoc(a3(brA), { notes: 'Nachtrag' })));
await t('Mitarbeiter schließt NICHT endgültig ab (2/2)', assertFails(updateDoc(a3(brA), { status: 'fertig' })));
await t('Admin schließt endgültig ab (2/2)', assertSucceeds(updateDoc(a3(seA), { status: 'fertig' })));
await t('Nach 2/2 ändert Mitarbeiter nichts mehr', assertFails(updateDoc(a3(brA), { notes: 'x' })));

console.log(`\n${ok}/${n} Regeltests bestanden`);
await env.cleanup();
process.exit(ok === n ? 0 : 1);
