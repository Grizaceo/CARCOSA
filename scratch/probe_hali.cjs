'use strict';
// Probe: cómo se exponen los módulos HALI en node (hali-core declara `const HALI`
// en el ámbito del script clásico; hay que leerlo tras la ejecución).
const vm = require('node:vm');
const fs = require('node:fs');
const ROOT = '/home/gris96/.hermes/workspace/ACTIVE/CARCOSA';
const sb = vm.createContext({ console });
for (const f of ['hali-core.js', 'hali-rules.js', 'hali-cards.js', 'hali-events.js']) {
  vm.runInContext(fs.readFileSync(ROOT + '/web/hali/js/' + f, 'utf8'), sb);
}
const k = vm.runInContext('Object.keys(this).filter(x => x === "HALI")', sb);
console.log('this.HALI?', k);
const k2 = vm.runInContext('typeof HALI !== "undefined" ? Object.keys(HALI) : "no-lexical"', sb);
console.log('lexical HALI keys:', k2);
console.log('iso:', vm.runInContext('JSON.stringify(HALI.iso(2,3,1))', sb));
console.log('rules esc:', vm.runInContext('HALI.rules.esc("<b>x</b>")', sb));
