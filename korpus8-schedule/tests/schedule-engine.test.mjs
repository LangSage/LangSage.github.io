import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeSchedule,validateFlow,locationKey} from '../engine.js';
import {flowDatasetFingerprint,flowStorageKey,saveFlows,loadFlows,parseImport,buildExport} from '../flow-storage.js';

const lesson=(id,changes={})=>({id,campus:'8',group:id,day:0,period:1,week:'both',subgroup:'all',subject:'Математика',teacher:'Иванов И.И.',room:'Ауд. 25',roomCampus:'8',start:'09:00',end:'10:30',...changes});
const dataset=lessons=>({source:{name:'source8.pdf',semester:'2026-2027'},lessons});
const flow=(lessonIds,weeks=['numerator','denominator'])=>({id:'flow-test',lessonIds,weeks,createdAt:'2026-12-18T12:00:00Z'});
const store=()=>{const values=new Map();return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};};

test('Одинаковые номера в разных физических корпусах не совпадают',()=>{
  const d=dataset([lesson('a'),lesson('b',{campus:'9',roomCampus:'9',teacher:'Петров П.П.'})]);
  assert.equal(analyzeSchedule(d).room.length,0);
  assert.notEqual(locationKey(d.lessons[0]),locationKey(d.lessons[1]));
});
test('Явный корпус аудитории учитывается независимо от файла расписания',()=>{
  const d=dataset([lesson('a'),lesson('b',{campus:'9',roomCampus:'8',teacher:'Петров П.П.'})]);
  const a=analyzeSchedule(d,[],{crossCampusOnly:true});
  assert.equal(a.room.length,1);assert.equal(a.room[0].roomCampus,'8');
  assert.deepEqual(a.room[0].campuses,['8','9']);
});
test('Основные проверки независимы, общие преподаватели проверяются дополнительно',()=>{
  const a=lesson('a'),b=lesson('b',{campus:'9',roomCampus:'9'}),c=lesson('c',{teacher:'Сидоров С.С.'});
  assert.equal(analyzeSchedule(dataset([a,c])).teacher.length,0);
  assert.equal(analyzeSchedule(dataset([b])).teacher.length,0);
  const cross=analyzeSchedule(dataset([a,b,c]),[],{crossCampusOnly:true});
  assert.equal(cross.teacher.length,1);assert.deepEqual(cross.teacher[0].lessonIds,['a','b']);
});
test('Межкорпусная проверка не содержит внутренних пересечений',()=>{
  const d=dataset([lesson('a'),lesson('b'),lesson('c',{campus:'9',roomCampus:'9',teacher:'Сидоров С.С.'})]);
  assert.equal(analyzeSchedule(d).teacher.length,1);
  assert.equal(analyzeSchedule(d,[],{crossCampusOnly:true}).teacher.length,0);
});
test('Противоположные недели не пересекаются',()=>{
  assert.equal(analyzeSchedule(dataset([lesson('a',{week:'numerator'}),lesson('b',{campus:'9',week:'denominator'})]),[],{crossCampusOnly:true}).teacher.length,0);
});
test('Соседние интервалы без общих минут не создают накладку',()=>{
  assert.equal(analyzeSchedule(dataset([lesson('a'),lesson('b',{start:'10:30',end:'12:00',period:2})])).teacher.length,0);
});
test('Одинаковое название группы в разных расписаниях не объединяется молча',()=>{
  const d=dataset([lesson('a',{group:'Группа А'}),lesson('b',{group:'Группа А',campus:'9'})]);
  assert.equal(analyzeSchedule(d,[],{crossCampusOnly:true}).teacher.length,1);
});
test('Повтор одной пары в двух подгруппах той же группы не удваивает накладку',()=>{
  const d=dataset([lesson('a',{group:'Группа А',subgroup:'1'}),lesson('b',{group:'Группа А',subgroup:'2'})]);
  assert.equal(analyzeSchedule(d).teacher.length,0);assert.equal(analyzeSchedule(d).room.length,0);
});
test('Поток скрывает только выбранные занятия и выбранную неделю',()=>{
  const d=dataset([lesson('a'),lesson('b')]);
  const a=analyzeSchedule(d,[flow(['a','b'],['numerator'])]);
  assert.equal(a.teacher.length,1);assert.deepEqual(a.teacher[0].weeks,['denominator']);
  assert.equal(a.room.length,1);assert.deepEqual(a.room[0].weeks,['denominator']);
});
test('Третье занятие продолжает конфликтовать с подтверждённым потоком',()=>{
  const a=analyzeSchedule(dataset([lesson('a'),lesson('b'),lesson('c')]),[flow(['a','b'])]);
  assert.equal(a.teacher.length,1);assert.deepEqual(a.teacher[0].lessonIds,['a','b','c']);
});
test('Поток между независимыми расписаниями не подтверждается',()=>{
  assert.equal(validateFlow(dataset([lesson('a'),lesson('b',{campus:'9'})]),flow(['a','b'])).code,'different_campuses');
});
test('Поток в разных физических корпусах не подтверждается',()=>{
  assert.equal(validateFlow(dataset([lesson('a',{campus:'9'}),lesson('b',{campus:'9',roomCampus:'7'})]),flow(['a','b'])).code,'different_buildings');
});
test('Отсутствующее ФИО не превращается в одного общего преподавателя',()=>{
  const a=analyzeSchedule(dataset([lesson('a',{teacher:null}),lesson('b',{teacher:null})]));
  assert.equal(a.teacher.length,0);assert.equal(a.missingTeachers.length,2);assert.equal(a.room.length,1);
});
test('Корпуса раздельно определяют ключи сохранения',()=>{
  const a=dataset([lesson('a')]),b={...dataset([lesson('b',{campus:'9'})]),source:{name:'source9.pdf',semester:'2026-2027'}};
  assert.notEqual(flowStorageKey(a),flowStorageKey(b));
});
test('Изменение реального корпуса аудитории меняет отпечаток расписания',()=>{
  const a=dataset([lesson('a')]),b=dataset([lesson('a',{roomCampus:'7'})]);
  assert.notEqual(flowDatasetFingerprint(a),flowDatasetFingerprint(b));
});
test('Старые отметки обнаруживаются после переименования PDF и сохраняются без применения',()=>{
  const old=dataset([lesson('a'),lesson('b')]),storage=store();
  const saved=saveFlows(old,[flow(['a','b'])],storage,{expectedRaw:null});assert.equal(saved.ok,true);
  const next={...dataset([lesson('a'),lesson('b',{room:'Ауд. 26'})]),source:{...old.source,name:'new.pdf',storageSourceName:'source8.pdf'}};
  assert.equal(flowStorageKey(next),flowStorageKey(old));
  const loaded=loadFlows(next,storage);assert.equal(loaded.code,'SOURCE_CHANGED');assert.deepEqual(loaded.flows,[]);
  assert.equal(storage.getItem(flowStorageKey(old)),saved.raw);
});
test('Импорт потоков другого корпуса отклоняется целиком',()=>{
  const a=dataset([lesson('a'),lesson('b')]);const b=dataset([lesson('c',{campus:'9'}),lesson('d',{campus:'9'})]);
  const exported=buildExport(a,[flow(['a','b'])]);assert.equal(exported.ok,true);
  assert.equal(parseImport(b,[],exported.json).code,'SOURCE_CHANGED');
});
