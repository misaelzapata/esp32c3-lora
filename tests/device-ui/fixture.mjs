// Intercepted by Playwright. This fake never loads the production USB transport.
export const pins = [0,1,3,4,5,6,7,10];
export const adcPins = [0,1,3,4];
export const relayPins = [0,1,3,4,5];
export const kinds = ['Relé','Contacto digital','Entrada analógica','SHT31','AHT20','BH1750']
  .map((label,i)=>({label,id:i+1}));

const names = ['Luz del patio','Portón','Humedad del suelo','Invernadero','Quincho','Luz ambiente'];
const signals = [[0],[1],[1045],[23.45,68.1],[-5.25,90],[98.55]];
const make = (i,role='owner',grants=[]) => ({
  id:'test'+i,kind:i+1,name:names[i],role,grants,
  pin:role==='owner' ? 3 : null,aux:role==='owner' ? i===0?1:i<3?0:4 : null,
});
const fixture=window.fixture;
const later=async ()=>new Promise(done=>setTimeout(done,fixture.wait || 8));
const issued = (verb,...args) => { window.calls.push([verb,...args]); };
export class Devices {
  constructor() {
    this.native = Boolean(fixture.native);
    this.supported = !fixture.unsupported;
    this.persistent = !fixture.session;
    this.connected=false;
    this.board=null;
    this.items=fixture.records==='all' ? names.map((_,i)=>make(i)) :
      fixture.records==='guests' ? [make(0,'view'),make(3,'view')] :
      fixture.records==='shared' ? [make(0,'owner',[{slot:1,role:'view',label:'Ana'},{slot:3,role:'control',label:''}])] : [];
    window.apiFixture=this;
  }
  async init() {}
  async list() {return structuredClone(this.items);}
  async connect() {
    issued('connect');
    this.board=fixture.board || 'gateway';
    this.connected=true;
    return this.board;
  }
  async close() {
    issued('close');
    this.connected=false;
    this.board=null;
  }
  async unplug() {
    await this.close();
    this.onDisconnect?.();
  }
  async configure(c) {
    issued('configure',c);
    if (!fixture.boot) throw new Error('Mantené BOOT en la C3.');
    if (!this.connected || this.native) throw new Error('Solo USB local.');
    this.board=c.board;
    if (c.board!=='output') return null;
    const d={...make(c.kind-1),...c};
    this.items.push(d);
    return d;
  }
  async recover() {issued('recover'); return 'TEST-OWNER-BACKUP';}
  async importCode(s) {
    issued('import');
    if (s!=='shared-guest') throw new Error('El código no es válido.');
    const record={...make(0,'control'),name:fixture.guestName||names[0]};
    this.items.push(record);
    return record;
  }
  async act(id,op) {
    issued('act',id,op);
    this.onProgress('Esperando respuesta…');
    await later();
    if (fixture.reverse) this.items.reverse();
    if (fixture.unplug) await this.unplug();
    if (fixture.fail || !this.connected) throw new Error('La C3 no respondió.');
    const {kind}=this.items.find(d=>d.id===id);
    const values = fixture.malformed ? [] : op==='read'?signals[kind-1]:[op==='on'?1:0];
    return {values,hops:fixture.hops||0,elapsedMs:3082,at:Date.now()};
  }
  async remove(id) {
    issued('remove',id);
    this.items=this.items.filter(x=>x.id!==id);
  }
  async grant(id,args) {
    issued('grant',id,args);
    await later();
    if (fixture.unplug) await this.unplug();
    if (fixture.fail || !this.connected) throw new Error('Falta la confirmación del equipo.');
    this.items.find(d=>d.id===id).grants.push(args);
    return 'TEST-INVITATION-' + args.slot;
  }
  async invitation(id,slot) {
    issued('invitation',id,slot);
    if (slot===3) throw new Error('No tenés una copia local.');
    return 'TEST-INVITATION-' + slot;
  }
  async revoke(id,slot) {
    issued('revoke',id,slot);
    await later();
    if (fixture.fail) throw new Error('No se confirmó la revocación.');
    const d=this.items.find(d=>d.id===id);
    d.grants=d.grants.filter(g=>g.slot!==slot);
  }
}
