// Smoke-test the Python bridge in Pyodide under Node: same runtime the browser uses.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide } from 'pyodide';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const py = await loadPyodide();
py.unpackArchive(new Uint8Array(fs.readFileSync(path.join(root, 'web/py/fdb.zip'))), 'zip', { extractDir: '/home/pyodide/lib' });
py.FS.writeFile('/home/pyodide/lib/bridge.py', fs.readFileSync(path.join(root, 'web/py/bridge.py')));
py.runPython("import sys; sys.path.insert(0, '/home/pyodide/lib')");
const bridge = py.pyimport('bridge');

const call = (name, ...args) => {
  const out = JSON.parse(bridge[name](...args));
  if (!out.ok) throw new Error(`${name}: ${out.error}`);
  return out.value;
};

const info = call('info');
console.log('upstream version', info.version, '| places', info.places.length);

console.log('bad profile ->', JSON.parse(bridge.save_profile(JSON.stringify({ name: 'X', email: 'nope', place: 'eu' }))).error);
const prof = call('save_profile', JSON.stringify({ name: 'Jane Doe', email: 'jane@example.com', country: 'Poland', city: 'Krakow', place: 'eu' }));
console.log('profile saved', prof.profile.name, prof.lookup_emails);

let t = Date.now();
const loaded = call('load_brokers');
console.log('brokers', loaded.brokers_known, 'with email', loaded.brokers_with_email, 'from', loaded.from, `${Date.now() - t}ms`);

const written = call('write_letters', 5, '', false);
console.log('written', written.written, 'unsent', written.unsent, 'law', written.law);

const q = call('queue');
console.log('first:', q[0].id, q[0].to, '|', q[0].subject, '| paste?', q[0].mailto_paste, '| body chars', q[0].body.length);
console.log(q[0].body.slice(0, 400));

console.log('mark sent', call('mark_sent', JSON.stringify([q[0].id, q[1].id])));
console.log('skip', call('skip', q[2].ref));
const after = call('summary');
console.log('unsent now', after.unsent, 'status', after.status.by_state);
const exported = call('export_state');
call('reset');
console.log('after reset profile', call('summary').profile);
call('import_state', exported);
console.log('after import unsent', call('summary').unsent);
