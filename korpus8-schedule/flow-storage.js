/**
 * Browser-local flow persistence. No network, backend, or shared mutable state.
 *
 * loadFlows(data, storage?) -> {ok, flows, warnings, raw, storageKey, dataset, error?, code?}
 * saveFlows(data, flows, storage?, {expectedRaw}) -> the same result, after persistence
 * parseImport(data, existingFlows, rawJSON) -> {ok, flows, added, deduplicated, warnings, error?, code?}
 * buildExport(data, flows) -> {ok, json, filename, warnings, error?, code?}
 * resetFlows(data, storage?, {expectedRaw, confirmed:true}) -> persisted empty set
 *
 * Keep the `raw` returned by a successful load/save as the next expectedRaw.
 * Apply returned flows to UI state only after saveFlows returns ok:true.
 * Import is a pure preview/validation step; persist its complete merged result once.
 */
import {validateFlow} from './engine.js?v=20261218.1';

export const FLOW_STORAGE_FORMAT = 'schedule-flows';
export const FLOW_STORAGE_VERSION = 1;
export const FLOW_STORAGE_LIMITS = Object.freeze({
  maxBytes: 512 * 1024,
  maxFlows: 1000,
  maxLessonsPerFlow: 250,
  maxIdLength: 256,
});

const encoder = new TextEncoder();
const CRITICAL_FIELDS = ['id','group','day','period','week','subgroup','subject','teacher','room','start','end'];
const FLOW_FIELDS = new Set(['id','lessonIds','weeks','createdAt']);
const ENVELOPE_FIELDS = new Set(['format','version','dataset','flows','source','exportedAt','savedAt']);

class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function requireThat(condition, code, message) {
  if (!condition) throw new StoreError(code, message);
}
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function unique(values) { return [...new Set(values)]; }
function failure(error, extras = {}) {
  return {
    ok: false, warnings: [],
    error: error instanceof StoreError ? error.message : 'Не удалось обработать потоки. Данные не применены.',
    code: error instanceof StoreError ? error.code : 'UNEXPECTED_ERROR',
    ...extras,
  };
}

// Synchronous SHA-256 over UTF-8. This fingerprints a dataset; it is not a signature
// or a claim that imported JSON is trusted. Every imported flow is revalidated.
function sha256(text) {
  const bytes = encoder.encode(text);
  const length = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(length);
  padded.set(bytes); padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bits = bytes.length * 8;
  view.setUint32(length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(length - 4, bits >>> 0);
  const constants = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
  ];
  const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const words = new Uint32Array(64);
  const rotate = (x,n) => (x >>> n) | (x << (32 - n));
  for (let offset=0; offset<length; offset+=64) {
    for (let i=0;i<16;i++) words[i]=view.getUint32(offset+i*4);
    for (let i=16;i<64;i++) {
      const x=words[i-15], y=words[i-2];
      words[i]=(words[i-16]+(rotate(x,7)^rotate(x,18)^(x>>>3))+words[i-7]+(rotate(y,17)^rotate(y,19)^(y>>>10)))>>>0;
    }
    let [a,b,c,d,e,f,g,h]=hash;
    for (let i=0;i<64;i++) {
      const t1=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+constants[i]+words[i])>>>0;
      const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    [a,b,c,d,e,f,g,h].forEach((v,i)=>{hash[i]=(hash[i]+v)>>>0;});
  }
  return hash.map(x=>x.toString(16).padStart(8,'0')).join('');
}

export function flowDatasetFingerprint(data) {
  requireThat(isObject(data) && Array.isArray(data.lessons), 'DATASET_INVALID', 'Не удалось определить исходное расписание.');
  const ids=new Set();
  for (const l of data.lessons) {
    requireThat(isObject(l) && typeof l.id==='string' && l.id.length>0 && !ids.has(l.id), 'DATASET_INVALID', 'В расписании отсутствуют или повторяются идентификаторы занятий.');
    ids.add(l.id);
  }
  const fields=data.lessons.some(l=>l.campus!==undefined || l.roomCampus!==undefined)
    ? [...CRITICAL_FIELDS,'campus','roomCampus'] : CRITICAL_FIELDS;
  const records=[...data.lessons].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
    .map(l=>fields.map(key=>l[key] ?? null));
  return `sha256:${sha256(JSON.stringify(records))}`;
}

export function flowStorageKey(data) {
  const source=JSON.stringify([data?.source?.storageSourceName ?? data?.source?.name ?? '',data?.source?.semester ?? '']);
  return `schedule-flows:v1:${sha256(source)}`;
}
function context(data) { return {dataset:flowDatasetFingerprint(data),storageKey:flowStorageKey(data)}; }
function storageFor(storage) {
  try {
    const value=storage === undefined ? globalThis.localStorage : storage;
    requireThat(value && typeof value.getItem==='function', 'STORAGE_UNAVAILABLE', 'Хранилище браузера недоступно. Потоки не сохранены; используйте экспорт JSON.');
    return value;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError('STORAGE_UNAVAILABLE','Браузер запретил доступ к локальному хранилищу. Потоки не сохранены; используйте экспорт JSON.');
  }
}
function readRaw(storage,key) {
  try {
    const raw=storage.getItem(key);
    requireThat(raw===null || typeof raw==='string','STORAGE_READ_FAILED','Хранилище вернуло некорректные данные. Сохранённые потоки не изменены.');
    return raw;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError('STORAGE_READ_FAILED','Не удалось прочитать потоки из хранилища браузера. Сохранённые данные не изменены.');
  }
}

function checkFlowShape(flow,index) {
  const prefix=`Поток ${index+1}: `;
  requireThat(isObject(flow),'INVALID_FLOW',prefix+'ожидается объект.');
  requireThat(Object.keys(flow).every(k=>FLOW_FIELDS.has(k)),'UNSUPPORTED_FLOW_FIELDS',prefix+'есть неизвестные поля. Импорт отменён, чтобы не потерять их.');
  requireThat(typeof flow.id==='string' && flow.id.length>0 && flow.id.length<=FLOW_STORAGE_LIMITS.maxIdLength,'INVALID_FLOW',prefix+'неверный идентификатор.');
  requireThat(Array.isArray(flow.lessonIds) && flow.lessonIds.length<=FLOW_STORAGE_LIMITS.maxLessonsPerFlow,'FLOW_LIMIT',prefix+`допустимо не более ${FLOW_STORAGE_LIMITS.maxLessonsPerFlow} занятий.`);
  requireThat(flow.lessonIds.every(id=>typeof id==='string' && id.length>0 && id.length<=FLOW_STORAGE_LIMITS.maxIdLength),'INVALID_FLOW',prefix+'неверный идентификатор занятия.');
  requireThat(Array.isArray(flow.weeks) && flow.weeks.length<=2,'INVALID_FLOW',prefix+'неверный список недель.');
  requireThat(flow.createdAt===undefined || (typeof flow.createdAt==='string' && flow.createdAt.length<=128),'INVALID_FLOW',prefix+'неверная дата создания.');
}
function checkFlowList(flows) {
  requireThat(Array.isArray(flows),'INVALID_FLOWS','Список потоков должен быть массивом.');
  requireThat(flows.length<=FLOW_STORAGE_LIMITS.maxFlows,'FLOW_LIMIT',`Допустимо не более ${FLOW_STORAGE_LIMITS.maxFlows} потоков. Данные не применены.`);
}
function validateOne(data,candidate,existing,index) {
  checkFlowShape(candidate,index);
  const result=validateFlow(data,candidate,existing);
  requireThat(result?.ok===true,'INVALID_FLOW',`Поток ${index+1}: ${result?.error || 'не прошёл проверку расписания.'}`);
  return {flow:result.flow,warnings:result.warnings || []};
}
function signature(flow) { return JSON.stringify([flow.lessonIds,flow.weeks]); }
function normalizeAll(data,flows) {
  checkFlowList(flows);
  const normalized=[],warnings=[];
  for (let i=0;i<flows.length;i++) {
    const result=validateOne(data,flows[i],normalized,i);
    normalized.push(result.flow);warnings.push(...result.warnings);
  }
  return {flows:normalized,warnings:unique(warnings)};
}
function checkTextSize(raw) {
  requireThat(typeof raw==='string','INVALID_JSON','Ожидается содержимое JSON-файла.');
  requireThat(raw.length<=FLOW_STORAGE_LIMITS.maxBytes && encoder.encode(raw).byteLength<=FLOW_STORAGE_LIMITS.maxBytes,
    'FILE_TOO_LARGE',`Файл потоков превышает ${FLOW_STORAGE_LIMITS.maxBytes/1024} КБ. Данные не применены.`);
}
function decodeEnvelope(raw,dataset) {
  checkTextSize(raw);
  let envelope;
  try {envelope=JSON.parse(raw.replace(/^\uFEFF/,''));}
  catch {throw new StoreError('INVALID_JSON','JSON повреждён или имеет неверный синтаксис. Данные не применены.');}
  requireThat(isObject(envelope),'INVALID_FORMAT','Ожидается JSON-файл настроек потоков.');
  requireThat(envelope.format===FLOW_STORAGE_FORMAT,'INVALID_FORMAT','Это не файл потоков расписания.');
  requireThat(envelope.version===FLOW_STORAGE_VERSION,'UNSUPPORTED_VERSION','Версия файла потоков не поддерживается. Данные не применены.');
  requireThat(Object.keys(envelope).every(k=>ENVELOPE_FIELDS.has(k)),'UNSUPPORTED_FIELDS','В файле есть неизвестные поля. Импорт отменён, чтобы не потерять их.');
  requireThat(typeof envelope.dataset==='string','INVALID_FORMAT','В файле отсутствует отпечаток исходного расписания.');
  requireThat(envelope.dataset===dataset,'SOURCE_CHANGED','Потоки относятся к другой версии расписания. Они не применены и не удалены.');
  checkFlowList(envelope.flows);
  return envelope;
}
function envelopeFor(data,flows,dataset,timeField) {
  return {format:FLOW_STORAGE_FORMAT,version:FLOW_STORAGE_VERSION,dataset,
    source:data.source?.name || null,[timeField]:new Date().toISOString(),flows};
}
function stringifyEnvelope(envelope) {
  const raw=JSON.stringify(envelope,null,2);
  checkTextSize(raw);
  return raw;
}

export function loadFlows(data,storage) {
  let ctx={},raw=null;
  try {
    ctx=context(data);
    const target=storageFor(storage);
    raw=readRaw(target,ctx.storageKey);
    if(raw===null)return {ok:true,flows:[],warnings:[],raw,...ctx};
    const envelope=decodeEnvelope(raw,ctx.dataset);
    const normalized=normalizeAll(data,envelope.flows);
    return {ok:true,...normalized,raw,...ctx};
  } catch(error) {return failure(error,{flows:[],raw,...ctx});}
}

export function parseImport(data,existingFlows,rawJSON) {
  try {
    const {dataset}=context(data);
    const envelope=decodeEnvelope(rawJSON,dataset);
    const previous=normalizeAll(data,existingFlows);
    const merged=[...previous.flows],warnings=[...previous.warnings];
    const byId=new Map(merged.map(f=>[f.id,f]));
    const bySignature=new Map(merged.map(f=>[signature(f),f]));
    let added=0,deduplicated=0;
    for(let i=0;i<envelope.flows.length;i++) {
      const standalone=validateOne(data,envelope.flows[i],[],i);
      const candidate=standalone.flow, sig=signature(candidate), sameId=byId.get(candidate.id);
      if(sameId && signature(sameId)!==sig)throw new StoreError('FLOW_ID_CONFLICT',`Поток «${candidate.id}» уже существует с другими занятиями или неделями. Импорт целиком отменён.`);
      if(sameId || bySignature.has(sig)) {deduplicated++;continue;}
      const checked=validateOne(data,candidate,merged,i);
      merged.push(checked.flow);warnings.push(...checked.warnings);
      byId.set(checked.flow.id,checked.flow);bySignature.set(sig,checked.flow);added++;
      requireThat(merged.length<=FLOW_STORAGE_LIMITS.maxFlows,'FLOW_LIMIT',`После объединения будет больше ${FLOW_STORAGE_LIMITS.maxFlows} потоков. Импорт целиком отменён.`);
    }
    if(deduplicated)warnings.push(`Совпадающих записей пропущено: ${deduplicated}. Существующие идентификаторы и даты сохранены.`);
    // Check the size of the complete result before offering it for persistence.
    stringifyEnvelope(envelopeFor(data,merged,dataset,'savedAt'));
    return {ok:true,flows:merged,added,deduplicated,warnings:unique(warnings),dataset};
  } catch(error) {return failure(error,{flows:null,added:0,deduplicated:0});}
}

export function buildExport(data,flows) {
  try {
    const {dataset}=context(data);
    const normalized=normalizeAll(data,flows);
    const envelope=envelopeFor(data,normalized.flows,dataset,'exportedAt');
    const json=stringifyEnvelope(envelope);
    const filename=`schedule-flows-${envelope.exportedAt.slice(0,10)}.json`;
    return {ok:true,json,filename,warnings:normalized.warnings,dataset};
  } catch(error) {return failure(error,{json:null,filename:null});}
}

function persist(data,flows,storage,options,reset) {
  let ctx={},currentRaw=null;
  try {
    ctx=context(data);
    requireThat(options && Object.hasOwn(options,'expectedRaw') && (options.expectedRaw===null || typeof options.expectedRaw==='string'),
      'REVISION_REQUIRED','Сначала загрузите текущие потоки. Сохранение без проверки версии отменено.');
    if(reset)requireThat(options.confirmed===true,'RESET_NOT_CONFIRMED','Сброс потоков не подтверждён. Сохранённые данные не изменены.');
    const normalized=normalizeAll(data,flows);
    const target=storageFor(storage);
    currentRaw=readRaw(target,ctx.storageKey);
    requireThat(currentRaw===options.expectedRaw,'STORAGE_CHANGED','Потоки изменились в другой вкладке. Сохранение отменено; обновите данные перед повторным изменением.');
    if(currentRaw!==null && !reset) {
      const current=decodeEnvelope(currentRaw,ctx.dataset);
      normalizeAll(data,current.flows);
    }
    const raw=stringifyEnvelope(envelopeFor(data,normalized.flows,ctx.dataset,'savedAt'));
    try {
      requireThat(typeof target.setItem==='function','STORAGE_WRITE_FAILED','Хранилище браузера недоступно для записи. Потоки не сохранены.');
      target.setItem(ctx.storageKey,raw);
    } catch(error) {
      if(error instanceof StoreError)throw error;
      throw new StoreError(error?.name==='QuotaExceededError'?'STORAGE_FULL':'STORAGE_WRITE_FAILED',
        error?.name==='QuotaExceededError'?'В хранилище браузера недостаточно места. Потоки не сохранены; используйте экспорт JSON.':'Браузер не разрешил сохранить потоки. Изменения не применены; используйте экспорт JSON.');
    }
    let verified;
    try {verified=readRaw(target,ctx.storageKey);}
    catch {return failure(new StoreError('STORAGE_VERIFY_FAILED','Запись отправлена в браузер, но подтвердить сохранение не удалось. Загрузите потоки заново, прежде чем повторять изменение.'),{flows:null,raw:currentRaw,writeOutcome:'unknown',...ctx});}
    if(verified!==raw)return failure(new StoreError('STORAGE_CHANGED_AFTER_WRITE','Сохранённые данные уже изменились, возможно в другой вкладке. Загрузите потоки заново; прежнее состояние интерфейса сохранено.'),{flows:null,raw:currentRaw,writeOutcome:'unknown',...ctx});
    return {ok:true,...normalized,raw,...ctx,...(reset?{previousRaw:currentRaw}:{})};
  } catch(error) {return failure(error,{flows:null,raw:currentRaw,...ctx});}
}

export function saveFlows(data,flows,storage,options={}) {return persist(data,flows,storage,options,false);}
export function resetFlows(data,storage,options={}) {return persist(data,[],storage,options,true);}
