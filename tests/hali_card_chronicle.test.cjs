const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = { HALI: {} }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(process.env.HALI_EVENTS_FILE || path.join(__dirname, '../web/hali/js/hali-events.js'), 'utf8'), ctx);
const events = ctx.HALI.events;
function state() {
 return {phase:'PLAYERS', players:{P1:{room:'A',sanity:3,keys:0}}, rooms:{A:{deck:{top:0,cards:['X','Y']}},B:{deck:{top:1,cards:['Q','R']}}}, boxes:{a:{deck:{top:0,cards:['X','Y']}},b:{deck:{top:1,cards:['Q','R']}}}, box_at_room:{A:'a',B:'b'},action_log:[]};
}
test('live box rotation cannot fabricate a card reveal',()=>{
 const prev=state(), cur=state(); cur.box_at_room={A:'b',B:'a'};
 cur.rooms.A.deck=cur.boxes.b.deck; cur.rooms.B.deck=cur.boxes.a.deck;
 assert.equal(events.infer(events.richFromLiveState(prev),events.richFromLiveState(cur)).filter(e=>e.t==='CARD').length,0);
});
test('explicit reveal has engine actor/card and is not duplicated by deck diff',()=>{
 const prev=state(), cur=state();
 cur.boxes.a.deck.top=cur.rooms.A.deck.top=1;
 cur.action_log=[{event:'CARD_REVEALED',actor:'P2',room:'A',card:'X'}];
 const cards=events.infer(events.richFromLiveState(prev),events.richFromLiveState(cur)).filter(e=>e.t==='CARD');
 assert.equal(cards.length,1); assert.equal(cards[0].p,'P2'); assert.equal(cards[0].card,'X');
});
test('repeated identical frame has no new card',()=>{
 const cur=state(); cur.action_log=[{event:'CARD_REVEALED',actor:'P2',room:'A',card:'X'}];
 const rich=events.richFromLiveState(cur);
 assert.equal(events.infer(rich,rich).filter(e=>e.t==='CARD').length,0);
});
