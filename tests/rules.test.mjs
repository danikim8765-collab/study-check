// Firestore 보안 규칙 테스트 (에뮬레이터에서 실행: npm run test:rules)
import test, { before, beforeEach, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, addDoc, collection, getDoc, serverTimestamp } from 'firebase/firestore';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-study-check',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
beforeEach(async () => { await env.clearFirestore(); });
after(async () => { await env.cleanup(); });

const anon = () => env.unauthenticatedContext().firestore();
const as = (uid) => env.authenticatedContext(uid).firestore();
const seedParent = (uid = 'mom') => env.withSecurityRulesDisabled((c) =>
  setDoc(doc(c.firestore(), 'meta/parent'), { uid, createdAt: new Date() }));
const seedRequest = (data = {}) => env.withSecurityRulesDisabled((c) =>
  setDoc(doc(c.firestore(), 'requests/r1'), { kind: 'change', days: {}, note: '', status: 'pending', createdAt: new Date(), ...data }));
const req = (extra = {}) => ({ kind: 'initial', days: { '2027-01-04': [{ id: 'a', s: '', t: 'x' }] }, note: '', status: 'pending', createdAt: serverTimestamp(), ...extra });

test('누구나 읽기 가능', async () => {
  await seedParent();
  await assertSucceeds(getDoc(doc(anon(), 'state/plan')));
  await assertSucceeds(getDoc(doc(anon(), 'meta/parent')));
});

test('부모님 등록: 로그인 필요, 한 번만, 자기 uid로만', async () => {
  await assertFails(setDoc(doc(anon(), 'meta/parent'), { uid: 'x', createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as('kid'), 'meta/parent'), { uid: 'mom', createdAt: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(as('mom'), 'meta/parent'), { uid: 'mom', createdAt: serverTimestamp() }));
  // 이미 등록되면 아무도 바꿀 수 없음 (부모님 본인도)
  await assertFails(setDoc(doc(as('kid'), 'meta/parent'), { uid: 'kid', createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as('mom'), 'meta/parent'), { uid: 'mom', createdAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(as('mom'), 'meta/parent')));
});

test('체크와 진도표는 부모님만 쓸 수 있음', async () => {
  await seedParent('mom');
  const check = { c: { '2027-01-04': { a: Date.now() } } };
  await assertFails(setDoc(doc(anon(), 'state/checks'), check));
  await assertFails(setDoc(doc(as('kid'), 'state/checks'), check));
  await assertFails(setDoc(doc(as('kid'), 'state/plan'), { days: {} }));
  await assertSucceeds(setDoc(doc(as('mom'), 'state/checks'), check));
  await assertSucceeds(setDoc(doc(as('mom'), 'state/plan'), { days: {} }));
  await assertFails(setDoc(doc(as('mom'), 'state/other'), { x: 1 }));
});

test('부모님 등록 전에는 아무도 체크 불가', async () => {
  await assertFails(setDoc(doc(as('mom'), 'state/checks'), { c: {} }));
});

test('학생은 대기 상태 요청만 만들 수 있음', async () => {
  await assertSucceeds(addDoc(collection(anon(), 'requests'), req()));
  await assertSucceeds(addDoc(collection(anon(), 'requests'), req({ kind: 'change' })));
  await assertFails(addDoc(collection(anon(), 'requests'), req({ status: 'approved' })));
  await assertFails(addDoc(collection(anon(), 'requests'), req({ kind: 'other' })));
  await assertFails(addDoc(collection(anon(), 'requests'), req({ extra: 1 })));
  await assertFails(addDoc(collection(anon(), 'requests'), req({ note: 'x'.repeat(501) })));
});

test('학생은 스스로 승인할 수 없고 취소만 가능', async () => {
  await seedParent('mom');
  await seedRequest();
  const r = (db) => doc(db, 'requests/r1');
  await assertFails(updateDoc(r(anon()), { status: 'approved', decidedAt: serverTimestamp() }));
  await assertFails(updateDoc(r(as('kid')), { status: 'approved', decidedAt: serverTimestamp() }));
  await assertFails(updateDoc(r(anon()), { days: { x: [] } }));
  await assertFails(deleteDoc(r(anon())));
  await assertSucceeds(updateDoc(r(anon()), { status: 'cancelled', decidedAt: serverTimestamp() }));
  // 이미 처리된 요청은 다시 못 바꿈
  await assertFails(updateDoc(r(as('mom')), { status: 'approved', decidedAt: serverTimestamp() }));
});

test('부모님은 대기 요청을 승인/거절', async () => {
  await seedParent('mom');
  await seedRequest();
  await assertFails(updateDoc(doc(as('mom'), 'requests/r1'), { status: 'approved', decidedAt: serverTimestamp(), days: { '2027-01-09': [] } }));
  await assertSucceeds(updateDoc(doc(as('mom'), 'requests/r1'), { status: 'approved', decidedAt: serverTimestamp() }));
});
