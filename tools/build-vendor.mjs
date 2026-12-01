// vendor/ 폴더에 Firebase(필요한 함수만)와 SheetJS를 넣는다.
// 외부 CDN에 의존하지 않게 GitHub Pages에 같이 올린다.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('vendor', { recursive: true });
await build({
  stdin: {
    contents: `
export { initializeApp } from 'firebase/app';
export { getAuth, connectAuthEmulator, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut } from 'firebase/auth';
export { getFirestore, connectFirestoreEmulator, doc, collection, onSnapshot, setDoc, writeBatch, serverTimestamp, deleteField, query, orderBy, limit, addDoc, updateDoc } from 'firebase/firestore';
`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'esm',
  minify: true,
  target: ['es2020', 'safari15'],
  outfile: 'vendor/firebase.js',
  legalComments: 'eof',
});
copyFileSync('node_modules/xlsx/dist/xlsx.full.min.js', 'vendor/xlsx.full.min.js');
console.log('vendor built');
