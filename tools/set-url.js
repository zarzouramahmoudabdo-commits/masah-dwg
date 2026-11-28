const fs = require('fs');
const f = 'capacitor.config.json';
const c = JSON.parse(fs.readFileSync(f, 'utf8'));
let u = process.argv[2];
if (!u.includes('?') && !u.endsWith('/')) u += '/';
c.server = c.server || {}; c.server.url = u;
fs.writeFileSync(f, JSON.stringify(c, null, 2));
console.log('server.url =', u);
