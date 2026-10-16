const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const analysis = require('../web/hali/js/hali-analysis.js');
function data() {
 const ctx={HALI:{},console}; vm.createContext(ctx);
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/hali/js/hali-data.js'),'utf8'),ctx);
 return ctx.HALI.data;
}
test('missing monster stun stays unknown through adapter, report, note and export',()=>{
 const frame=data().adaptLiveState({players:{},rooms:{},monsters:[{monster_id:'GOBLIN',room:'F1_R1'}]});
 assert.equal(frame.M[0][2],null);
 const report=analysis.report(null,frame);
 assert.equal(report.monsters[0].stunnedRounds,null);
 assert.equal(report.monsters[0].stunned,null);
 assert.match(analysis.renderHtml(report),/aturdimiento no disponible/);
 assert.match(analysis.noteText(report),/aturdimiento no disponible/);
 assert.equal(analysis.observation(frame).monsters[0].stunnedRounds,null);
});
test('known zero stun is distinct from missing',()=>{
 const frame=data().adaptLiveState({players:{},rooms:{},monsters:[{monster_id:'GOBLIN',room:'F1_R1',stunned_remaining_rounds:0}]});
 const report=analysis.report(null,frame);
 assert.equal(report.monsters[0].stunnedRounds,0);
 assert.equal(report.monsters[0].stunned,false);
 assert.match(analysis.renderHtml(report),/sin aturdir/);
});
