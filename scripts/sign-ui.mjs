// Sign the exact compressed bytes. The installer and Android signing identities are independent.
import { sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
const key = process.env.NOTE_UI_SIGNING_KEY || homedir() + '/.config/note/ui-signing/private.pem';
const [kind, file] = process.argv.slice(2);
if (kind !== 'desktop' || !file) throw Error('usage: sign-ui.mjs desktop package.zip');
const data = Buffer.concat([Buffer.from('note-' + kind + '-v1\0'), readFileSync(file)]);
const signature = sign(null, data, readFileSync(key));
if (!verify(null, data, readFileSync(new URL('./ui-public.pem', import.meta.url)), signature)) throw Error('wrong UI signing key');
console.log(signature.toString('base64'));
