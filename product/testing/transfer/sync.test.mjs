import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSync, createShortcutSync} from '../../live/phone-sync.js';

const payload = (days, events = []) => ({version:1, days, events});
const event = {id:'123e4567-e89b-42d3-a456-426614174000', at:'2026-12-20T00:00:00Z', kind:'craving'};
function harness(initial, incoming) {
  let saved = structuredClone(initial), pending = {id:'one',data:incoming}, acks = 0, fail = false;
  const app = createSync({
    async control(req) { if (req.action === 'status') return {paired:true,pending}; if (req.action === 'ack') { assert.equal(req.id, pending.id); acks++; pending = null; return {}; } return {}; },
    async load() { return structuredClone(saved); },
    async save(data) { if (fail) { fail = false; throw Error('conflict'); } saved = structuredClone(data); },
    update() {}
  });
  return {app, get saved(){return saved;}, get acks(){return acks;}, fail(){fail=true;}};
}
test('new readings and events save once and acknowledge after saving', async () => {
  const h = harness({},payload([{date:'2026-12-20',steps:20}],[event]));
  await h.app.poll(); await h.app.poll();
  assert.equal(h.saved.days[0].steps,20); assert.equal(h.saved.events.length,1); assert.equal(h.acks,1);
});
test('changed reading waits for choice while new data is saved', async () => {
  const h = harness(payload([{date:'2026-12-20',steps:5000,sleepMinutes:90}]),payload([{date:'2026-12-20',steps:6000}],[event]));
  await h.app.poll();
  assert.equal(h.saved.days[0].steps,5000); assert.equal(h.saved.days[0].sleepMinutes,90);
  assert.equal(h.saved.events.length,1); assert.equal(h.acks,0); assert.equal(h.app.state.changes.length,1);
  await h.app.choose('phone'); assert.equal(h.saved.days[0].steps,6000); assert.equal(h.acks,1);
});
test('failed save stays pending and retry uses freshly loaded data', async () => {
  const h = harness({},payload([{date:'2026-12-20',steps:20}],[event])); h.fail();
  await h.app.poll(); assert.equal(h.acks,0); assert.match(h.app.state.message,/retry/i);
  await h.app.poll(); assert.equal(h.acks,1); assert.equal(h.saved.events.length,1);
});

test('review is refreshed if another save changes a reading before choice', async () => {
  let saved = payload([{date:'2026-12-20',steps:5000}]);
  let acked = false;
  const app = createSync({
    async control(req) { if (req.action === 'status') return {paired:true,pending:{id:'one',data:payload([{date:'2026-12-20',steps:6000}])}}; if (req.action === 'ack') acked = true; return {}; },
    async load() { return structuredClone(saved); },
    async save(data) { saved = structuredClone(data); },
    update() {}
  });
  await app.poll();
  saved.days[0].steps = 5500;
  await app.choose('phone');
  assert.equal(saved.days[0].steps,5500);
  assert.equal(acked,false);
  assert.equal(app.state.changes[0].saved,5500);
});

test('pending state remains false if status fails and pairing can be cancelled', async () => {
  let revoked = false;
  const app = createSync({
    async control(req) {
      if (req.action === 'status') throw Error('offline');
      if (req.action === 'pair') return {qr:'data:image/png;base64,AA==', expiresIn:300};
      if (req.action === 'revoke') {revoked = true; return {};}
    },
    async load(){ return {}; }, async save(){}, update(){}
  });
  await app.poll();
  assert.equal(app.state.hasPending, false);
  await app.action('pair');
  assert.ok(app.state.qr);
  await app.action('revoke');
  assert.equal(revoked,true);
  assert.equal(app.state.qr,null);
});

test('shortcut authorization exposes connection details and reports invalid keys', async () => {
  let calls = [];
  const app = createShortcutSync({
    async control(request) {
      calls.push(request);
      if (request.action === 'authorize' && request.key === 'invalid') {
        const error = new Error('invalid'); error.status = 400; throw error;
      }
      return {paired:true,running:true,host:'mac.local',address:'192.168.1.20',port:8744,user:'person',hostFingerprint:'SHA256:example',keyFingerprint:'SHA256:key'};
    },
    async load() { return {}; }, async save() {}, update() {}
  });
  await app.action('authorize',{key:'invalid'});
  assert.equal(app.state.error,'key');
  await app.action('authorize',{key:'ssh-ed25519 test'});
  assert.deepEqual(calls.at(-1),{action:'authorize',key:'ssh-ed25519 test'});
  assert.equal(app.state.host,'mac.local');
  assert.equal(app.state.running,true);
  assert.equal(app.state.error,null);
});

test('independent shortcut and phone controllers retry competing saves without overwriting', async () => {
  let saved = {}, revision = 0, acks = 0;
  const create = (factory, steps, date) => {
    let expected, pending = {id:String(steps),data:payload([{date,steps}])};
    return factory({
      async control(req) {
        if (req.action === 'status') return {paired:true,running:true,pending,lastSync:'2026-12-20T00:00:00Z'};
        if (req.action === 'ack') { acks++; pending = null; return {}; }
      },
      async load() { expected = revision; await new Promise(resolve => setImmediate(resolve)); return structuredClone(saved); },
      async save(data) {
        if (expected !== revision) throw Error('revision conflict');
        saved = structuredClone(data); revision++;
      },
      update() {}
    });
  };
  const phone = create(createSync,20,'2026-12-20');
  const shortcut = create(createShortcutSync,30,'2026-12-21');
  await Promise.all([phone.poll(), shortcut.poll()]);
  assert.equal(acks,1);
  await phone.poll(); await shortcut.poll();
  assert.equal(acks,2);
  assert.deepEqual(saved.days.map(d => d.steps).sort(),[20,30]);
});

test('first shortcut reading stays pending until checked against Health', async () => {
  let saved = {}, acked = false;
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,running:true,pending:{id:'first',data:payload([{date:'2026-12-20',steps:100}])}};
      if (req.action === 'ack') { acked = true; return {}; }
    },
    async load() { return structuredClone(saved); },
    async save(data) { saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.deepEqual(saved,{}); assert.equal(acked,false);
  assert.deepEqual(app.state.firstReading,{date:'2026-12-20',steps:100});
  await app.confirmFirst();
  assert.equal(saved.days[0].steps,100); assert.equal(acked,true);
});

test('a failed first save followed by a new pairing requires a fresh Health comparison', async () => {
  let paired = true, fail = true, saved = {}, acked = false;
  const item = {id:'same',data:payload([{date:'2026-12-20',steps:100}])};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'revoke') { paired = false; return {paired}; }
      if (req.action === 'authorize') { paired = true; return {paired}; }
      if (req.action === 'status') return {paired,running:paired,...(paired ? {pending:item} : {})};
      if (req.action === 'ack') { acked = true; return {}; }
    },
    async load() { return structuredClone(saved); },
    async save(data) { if (fail) { fail = false; throw Error('save failed'); } saved = structuredClone(data); },
    update() {}
  });
  await app.poll(); await app.confirmFirst();
  assert.equal(acked,false);
  await app.action('revoke'); await app.action('authorize',{key:'new key'}); await app.poll();
  assert.deepEqual(saved,{}); assert.equal(acked,false);
  assert.deepEqual(app.state.firstReading,{date:'2026-12-20',steps:100});
});

test('a new health metric needs comparison even after steps were approved', async () => {
  let saved = payload([{date:'2026-12-20',steps:100}]), acked = false;
  const incoming = {version:3,days:[{date:'2026-12-20',steps:100,activeEnergyKcal:45}],events:[]};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,running:true,lastSync:'2026-12-20T00:00:00Z',knownFields:['steps'],pending:{id:'health',data:incoming,skipped:2}};
      if (req.action === 'ack') acked = true;
    },
    async load() { return structuredClone(saved); }, async save(data) { saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.equal(acked,false);
  assert.equal(saved.days[0].activeEnergyKcal,undefined);
  assert.deepEqual(app.state.firstReading,{date:'2026-12-20',steps:100,activeEnergyKcal:45});
  assert.equal(app.state.skipped,2);
  await app.confirmFirst();
  assert.equal(saved.days[0].activeEnergyKcal,45);
  assert.equal(acked,true);
});

test('a new metric on a later day holds the complete batch for comparison', async () => {
  let saved = {}, acked = 0;
  const days = [{date:'2026-12-20',steps:100},{date:'2026-12-21',steps:120,activeEnergyKcal:0}];
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:['steps'],healthStart:{health:'2026-12-20'},pending:{id:'range',data:{version:3,days,events:[]}}};
      if (req.action === 'ack') { acked++; return {healthStart:{health:'2026-12-21'}}; }
    },
    async load() { return structuredClone(saved); }, async save(data) { saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.deepEqual(saved,{});
  assert.equal(acked,0);
  assert.deepEqual(app.state.firstReadings,days);
  assert.deepEqual(app.state.firstReading,days[1]);
  assert.deepEqual(app.state.healthStart,{health:'2026-12-20'});
  await app.confirmFirst();
  assert.equal(acked,1);
  assert.deepEqual(saved.days,days);
  assert.deepEqual(app.state.firstReadings,[]);
  assert.deepEqual(app.state.healthStart,{health:'2026-12-21'});
  assert.equal(app.state.paired,true);
});

test('a pending range never acknowledges on failed save or unresolved conflict', async () => {
  let saved = {version:3,days:[{date:'2026-12-20',steps:50}],events:[]}, fail = true, acks = 0;
  const incoming = {version:3,days:[{date:'2026-12-20',steps:60},{date:'2026-12-21',steps:0}],events:[]};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:['steps'],healthStart:{activity:'2026-12-20'},pending:{id:'range',data:incoming}};
      if (req.action === 'ack') acks++;
    },
    async load() { return structuredClone(saved); },
    async save(data) { if (fail) { fail = false; throw Error('save failed'); } saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.equal(acks,0);
  assert.deepEqual(app.state.healthStart,{activity:'2026-12-20'});
  await app.poll();
  assert.equal(acks,0);
  assert.equal(app.state.changes.length,1);
  assert.equal(saved.days[0].steps,50);
  await app.choose('phone');
  assert.equal(acks,1);
  assert.deepEqual(saved.days,incoming.days);
});

test('a later status without a range clears the old start date', async () => {
  let hasStart = true;
  const app = createShortcutSync({
    async control() { return hasStart ? {paired:true,healthStart:{health:'2026-12-20'}} : {paired:true}; },
    async load() { return {}; }, async save() {}, update() {}
  });
  await app.poll();
  assert.deepEqual(app.state.healthStart,{health:'2026-12-20'});
  hasStart = false;
  await app.poll();
  assert.deepEqual(app.state.healthStart,{});
});

test('removing a pending batch clears all of its review days', async () => {
  let pending = {id:'range',data:{version:3,days:[{date:'2026-12-20',steps:20},{date:'2026-12-21',steps:30}],events:[]}};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:[],pending};
      if (req.action === 'discard') { pending = null; return {paired:true}; }
    },
    async load() { return {}; }, async save() { assert.fail('discarded data was saved'); }, update() {}
  });
  await app.poll();
  assert.equal(app.state.firstReadings.length,2);
  await app.action('discard');
  assert.equal(app.state.firstReading,null);
  assert.deepEqual(app.state.firstReadings,[]);
  assert.equal(app.state.hasPending,false);
});

test('Strong imports require a preview and accept repeated identical sessions only once', async () => {
  let saved = {}, pending = {id:'strong',data:{version:3,days:[],events:[],strongSessions:[{start:'2026-12-20 09:00:00',sets:[{exercise:'Squat',reps:5,load:40}]}]}}, acks = 0;
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,running:true,knownFields:['steps'],pending};
      if (req.action === 'ack') { acks++; pending = null; }
    },
    async load() { return structuredClone(saved); }, async save(data) { saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.deepEqual(saved,{});
  assert.equal(acks,0);
  assert.deepEqual(app.state.strongReview,pending.data.strongSessions);
  await app.confirmFirst();
  assert.equal(saved.strongSessions.length,1);
  assert.equal(acks,1);
  pending = {id:'duplicate',data:structuredClone(saved)};
  await app.poll();
  assert.equal(acks,2);
  assert.equal(saved.strongSessions.length,1);
});

test('changed Strong sessions wait for a choice after preview', async () => {
  const oldSession = {start:'2026-12-20 09:00:00',sets:[{exercise:'Squat',reps:5,load:40}]};
  const changed = {start:oldSession.start,sets:[{exercise:'Squat',reps:5,load:50}]};
  let saved = {version:3,days:[],events:[],strongSessions:[oldSession]}, acked = false;
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:['steps'],pending:{id:'changed',data:{version:3,days:[],events:[],strongSessions:[changed]}}};
      if (req.action === 'ack') acked = true;
    },
    async load() { return structuredClone(saved); }, async save(data) { saved = structuredClone(data); }, update() {}
  });
  await app.poll();
  assert.deepEqual(app.state.strongReview,[changed]);
  await app.confirmFirst();
  assert.equal(acked,false);
  assert.equal(saved.strongSessions[0].sets[0].load,40);
  assert.equal(app.state.changes[0].field,'strongSessions');
  await app.choose('phone');
  assert.equal(saved.strongSessions[0].sets[0].load,50);
  assert.equal(acked,true);
});

test('a mixed first Health and Strong submission requires both reviews before saving', async () => {
  let saved = {}, acked = false;
  const session = {start:'2026-12-20 09:00:00',sets:[{exercise:'Squat',reps:5,load:40}]};
  const data = {version:3,days:[{date:'2026-12-20',steps:100}],events:[],strongSessions:[session]};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:[],pending:{id:'both',data}};
      if (req.action === 'ack') acked = true;
    },
    async load() { return structuredClone(saved); }, async save(value) { saved = structuredClone(value); }, update() {}
  });
  await app.poll();
  assert.deepEqual(app.state.firstReading,data.days[0]);
  await app.confirmFirst();
  assert.deepEqual(saved,{});
  assert.deepEqual(app.state.strongReview,[session]);
  assert.equal(acked,false);
  await app.confirmFirst();
  assert.equal(saved.days[0].steps,100);
  assert.equal(saved.strongSessions.length,1);
  assert.equal(acked,true);
});

test('Health coverage remembers only field names until pairing is removed', async () => {
  let pending = {id:'health',data:{version:3,days:[{date:'2026-12-20',steps:100,activeEnergyKcal:45}],events:[]}}, paired = true;
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired,knownFields:['steps','activeEnergyKcal'],pending};
      if (req.action === 'ack') { pending = null; return {}; }
      if (req.action === 'revoke') { paired = false; return {paired}; }
    },
    async load() { return {}; }, async save() {}, update() {}
  });
  assert.equal(app.state.healthFields,null);
  await app.poll();
  assert.deepEqual(app.state.healthFields,['steps','activeEnergyKcal']);
  assert(!JSON.stringify(app.state.healthFields).includes('100'));
  await app.poll();
  assert.deepEqual(app.state.healthFields,['steps','activeEnergyKcal']);
  await app.action('revoke');
  assert.equal(app.state.healthFields,null);
});

test('discard and a new pairing clear Health coverage', async () => {
  let pending = {id:'health',data:{version:3,days:[{date:'2026-12-20',steps:100}],events:[]}};
  const app = createShortcutSync({
    async control(req) {
      if (req.action === 'status') return {paired:true,knownFields:[],pending};
      if (req.action === 'discard') { pending = null; return {paired:true}; }
      if (req.action === 'authorize') return {paired:true};
    }, async load() { return {}; }, async save() {}, update() {}
  });
  await app.poll();
  assert.deepEqual(app.state.healthFields,['steps']);
  await app.action('discard');
  assert.equal(app.state.healthFields,null);
  pending = {id:'health-again',data:{version:3,days:[{date:'2026-12-20',steps:100}],events:[]}};
  await app.poll();
  await app.action('authorize',{key:'new key'});
  assert.equal(app.state.healthFields,null);
});

