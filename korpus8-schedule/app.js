import {DAYS,SHORT_DAYS,WEEK_LABEL,applies,analyzeSchedule,eventApplies,eventWeekLabel,distinctSlots,timeFor,teacherKey,validateFlow,getLessonFlows} from './engine.js?v=20261218.1';
import {loadFlows,saveFlows,parseImport,buildExport,resetFlows,FLOW_STORAGE_LIMITS} from './flow-storage.js?v=20261218.1';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normalize = s => String(s||'').toLocaleLowerCase('ru').replace(/ё/g,'е');
const subLabel = l => l.subgroup === 'all' ? 'Вся группа' : `${l.subgroup}-я подгруппа`;
const subShort = l => l.subgroup === 'all' ? 'Вся группа' : `${l.subgroup}-я п/г`;
const timeLabel = l => `${l.start}–${l.end}`;
const noun = (n,one,few,many) => n%10===1&&n%100!==11?one:n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?few:many;
const campusOf = l => String(l?.campus || '8');
const roomLabel = l => `${l.room || 'Кабинет не указан'}${l.roomCampus ? ` · корпус ${l.roomCampus}` : ''}`;
const state = {campus:'8',view:'groups',week:'both',selectedGroup:'ПО.22А',selectedTeacher:'Федотов А.С.',search:'',layout:matchMedia('(max-width:600px)').matches?'list':'matrix',conflictType:'teacher'};
const campusData = new Map(), campusFlowStates = new Map(), campusSelections = new Map();
let allData, data, audit, crossAudit, lessonById, ready=false;
let flows=[], storageRaw=null, storageNotice='', flowWarnings=[], storageBlocked=false, storageKey='', flowDraft=null, lastRemovedFlow=null, toastTimer;

function sourceFor(campus=state.campus) { return allData.sources?.[String(campus)] || campusData.get(String(campus))?.source || allData.source; }
function pdfUrl(campus=state.campus) { return sourceFor(campus).pdfUrl || './source.pdf'; }
function pageUrl(campus,page) { return `${sourceFor(campus).pagePrefix || './pages/page-'}${String(page).padStart(2,'0')}.webp`; }
function campusLabel(campus=state.campus) { return allData.campuses?.find(c=>String(c.id)===String(campus))?.name || `Корпус ${campus}`; }
function campusFlows(campus) { return campusFlowStates.get(String(campus))?.flows || []; }
function prepareCampusData() {
  const campuses=allData.campuses?.map(c=>String(c.id)) || [...new Set(allData.lessons.map(campusOf))];
  for(const campus of campuses) {
    const lessons=allData.lessons.filter(l=>campusOf(l)===campus);
    const teacherNames=new Map();
    for(const l of lessons)if(l.teacher){const key=teacherKey(l.teacher);const previous=teacherNames.get(key);teacherNames.set(key,{id:previous?.id||l.teacher,name:previous?.name||l.teacher,lessonCount:(previous?.lessonCount||0)+1});}
    const lessonIds=new Set(lessons.map(l=>l.id));
    const issues=(allData.issues||[]).filter(i=>String(i.campus||'')===campus||lessonIds.has(i.lessonId));
    const scoped={...allData,source:sourceFor(campus),groups:allData.groups.filter(g=>campusOf(g)===campus),lessons,teachers:[...teacherNames.values()].sort((a,b)=>a.name.localeCompare(b.name,'ru')),issues,commonNotes:(allData.commonNotes||[]).filter(n=>campusOf(n)===campus)};
    campusData.set(campus,scoped);
    campusFlowStates.set(campus,loadFlows(scoped));
  }
}
function refreshCrossAudit() {
  crossAudit=analyzeSchedule(allData,[...campusFlowStates.values()].flatMap(r=>r.ok?r.flows:[]),{crossCampusOnly:true});
}
function activateCampus(campus,renderAfter=true) {
  campus=String(campus);
  if(!campusData.has(campus))campus=campusData.keys().next().value;
  if(data)campusSelections.set(state.campus,{selectedGroup:state.selectedGroup,selectedTeacher:state.selectedTeacher});
  state.campus=campus;data=campusData.get(campus);
  const remembered=campusSelections.get(campus)||{};
  state.selectedGroup=data.groups.some(g=>g.id===remembered.selectedGroup)?remembered.selectedGroup:data.groups[0]?.id||'';
  state.selectedTeacher=data.teachers.some(t=>t.id===remembered.selectedTeacher)?remembered.selectedTeacher:data.teachers.some(t=>t.id==='Федотов А.С.')?'Федотов А.С.':data.teachers[0]?.id||'';
  state.search='';flowDraft=null;lastRemovedFlow=null;
  clearTimeout(toastTimer);$('#toast').hidden=true;
  $('#detail-dialog').close();reloadFlowStorage(false);
  if(renderAfter){if(state.view==='cross')state.view='groups';render();}
}
function saveLocation() {
  const params = new URLSearchParams({campus:state.campus,week:state.week});
  if(state.view==='groups')params.set('entity',state.selectedGroup);
  if(state.view==='teachers')params.set('entity',state.selectedTeacher);
  if(state.view==='conflicts'||state.view==='cross')params.set('type',state.conflictType);
  history.replaceState(null,'',`#${state.view}?${params}`);
}
function readLocation() {
  const [view,query] = location.hash.slice(1).split('?');
  const p=new URLSearchParams(query||'');
  const campus=campusData.has(p.get('campus'))?p.get('campus'):'8';
  if(!data||state.campus!==campus)activateCampus(campus,false);
  state.view=['groups','teachers','conflicts','flows','source','cross'].includes(view)?view:'groups';
  if(['both','numerator','denominator'].includes(p.get('week')))state.week=p.get('week');
  if(state.view==='groups'&&data.groups.some(g=>g.id===p.get('entity')))state.selectedGroup=p.get('entity');
  if(state.view==='teachers'&&data.teachers.some(t=>t.id===p.get('entity')))state.selectedTeacher=p.get('entity');
  if(['teacher','room','shared'].includes(p.get('type')))state.conflictType=p.get('type');
}
function currentAudit() { return state.view==='cross'?crossAudit:audit; }
function currentEvents(type) { return currentAudit()[type].filter(e=>eventApplies(e,state.week)); }
function lessonEvents(l,type) { return (currentAudit().byLesson.get(l.id)||[]).filter(e=>e.type===type&&eventApplies(e,state.week)); }
function selectedLessons() {
  return data.lessons.filter(l=>state.view==='groups'?l.group===state.selectedGroup:teacherKey(l.teacher)===teacherKey(state.selectedTeacher));
}
function renderCampusContext() {
  document.querySelectorAll('[data-campus]').forEach(button=>{
    const active=button.dataset.campus===state.campus;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  });
  $('#active-campus-label').textContent=state.view==='cross'?'КОРПУСА 8 И 9 · ДОПОЛНИТЕЛЬНАЯ ПРОВЕРКА':`${campusLabel().toLocaleUpperCase('ru')} · 2 ПОЛУГОДИЕ 2026–2027`;
  $('#sidebar-campus-label').textContent=campusLabel();
  $('#top-source-link').href=pdfUrl();$('#top-source-link').textContent=`PDF · корпус ${state.campus}`;
  $('#review-stamp').innerHTML=state.view==='cross'?'<span aria-hidden="true">↔</span>Два независимых расписания<br><small>Проверка общих назначений</small>':`<span aria-hidden="true">✓</span>По PDF корпуса ${esc(state.campus)}<br><small>${data.source.pages} страниц исходника</small>`;
  document.title=state.view==='cross'?'Между корпусами · Матрица расписания':`Матрица расписания · ${campusLabel()}`;
}
function renderStats() {
  const teachers=audit.teacher.filter(e=>eventApplies(e,state.week)), rooms=audit.room.filter(e=>eventApplies(e,state.week));
  const impacted=new Set(teachers.map(e=>e.entityKey)).size;
  $('#stats').hidden=state.view==='cross';
  $('#stats').innerHTML = [
    {label:'Учебные группы',value:data.groups.length,note:`Матрицы · корпус ${state.campus}`,view:'groups'},
    {label:'Преподаватели',value:data.teachers.length,note:'Персональное расписание',view:'teachers'},
    {label:'Накладки преподавателей',value:teachers.length,note:`Затронуто ${impacted} ${noun(impacted,'преподаватель','преподавателя','преподавателей')}`,type:'teacher',cls:'danger'},
    {label:'Совпадения кабинетов',value:rooms.length,note:'Спортзал учитывается отдельно',type:'room',cls:'amber'},
  ].map(s=>`<button class="stat ${s.cls||''}" ${s.type?`data-stat-type="${s.type}"`:`data-view="${s.view}"`}><span class="stat-label">${s.label}</span><strong class="stat-value">${s.value}</strong><span class="stat-note">${s.note}</span></button>`).join('');
  $('#group-nav-count').textContent=data.groups.length;
  $('#teacher-nav-count').textContent=data.teachers.length;
  $('#conflict-nav-count').textContent=teachers.length;
  $('#flow-nav-count').textContent=flows.filter(f=>eventApplies(f,state.week)).length;
  $('#cross-nav-count').textContent=crossAudit.teacher.filter(e=>eventApplies(e,state.week)).length;
  renderFlowStatus();
}
function updateToolbar() {
  $('.toolbar').hidden=state.view==='source';
  $('#entity-search').value=state.search;
  const isConflicts=['conflicts','flows','cross'].includes(state.view);
  $('#entity-select').hidden=isConflicts;
  $('#entity-search').style.width=isConflicts?'100%':'';
  $('#entity-label').textContent=state.view==='flows'?'Поиск по потокам':isConflicts?'Поиск по накладкам':state.view==='teachers'?'Преподаватель':'Группа';
  $('#entity-search').placeholder=isConflicts?'Преподаватель, группа или кабинет':state.view==='teachers'?'Найти преподавателя':'Найти группу';
  $('#entity-search').setAttribute('aria-label',$('#entity-search').placeholder);
  $('#entity-select').setAttribute('aria-label',state.view==='teachers'?'Преподаватель':'Группа');
  if(!isConflicts&&state.view!=='source') updateEntityOptions();
  for(const b of document.querySelectorAll('[data-week]')) {
    const active=b.dataset.week===state.week;
    b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));
  }
}
function updateEntityOptions() {
  const entities=state.view==='teachers'?data.teachers:data.groups;
  const filtered=entities.filter(x=>normalize(x.name).includes(normalize(state.search)));
  const key=state.view==='teachers'?'selectedTeacher':'selectedGroup';
  if(filtered.length&&!filtered.some(x=>x.id===state[key]))state[key]=filtered[0].id;
  $('#entity-select').innerHTML=filtered.length?filtered.map(x=>`<option value="${esc(x.id)}"${x.id===state[key]?' selected':''}>${esc(x.name)}</option>`).join(''):'<option value="">Ничего не найдено</option>';
  $('#entity-select').disabled=!filtered.length;
}
function render() {
  if(!ready)return;
  const titles={groups:['Матрица расписания',`Группы и занятия корпуса ${state.campus}. Накладки проверяются внутри этого расписания.`],teachers:['Расписание преподавателей',`Занятость преподавателей в расписании корпуса ${state.campus} по неделям.`],conflicts:['Накладки в расписании',`Пересечения внутри корпуса ${state.campus}. Совместные занятия можно подтвердить как поток.`],flows:['Потоковые пары',`Подтверждённые совместные занятия групп корпуса ${state.campus}.`],source:['Данные и правила проверки','Исходный документ, полнота данных и правила сравнения занятий.'],cross:['Между корпусами','Дополнительная проверка двух расписаний. Основные матрицы и накладки каждого корпуса остаются отдельными.']};
  $('#page-title').textContent=titles[state.view][0];$('#page-description').textContent=titles[state.view][1];
  document.querySelectorAll('.nav-button').forEach(b=>{b.classList.toggle('active',b.dataset.view===state.view);b.setAttribute('aria-current',b.dataset.view===state.view?'page':'false');});
  renderCampusContext();renderStats();updateToolbar();renderView();saveLocation();
}
function renderView() {
  if(state.view==='groups'||state.view==='teachers')renderSchedule();
  else if(state.view==='conflicts'||state.view==='cross')renderConflicts();
  else if(state.view==='flows')renderFlows();
  else renderSource();
}
function emptyState(title,text,neutral=false) { return `<div class="empty-state"><span class="empty-symbol">${neutral?'—':'✓'}</span><h3>${title}</h3><p>${text}</p></div>`; }
function lessonCard(l) {
  const teacherConflicts=lessonEvents(l,'teacher'), roomConflicts=lessonEvents(l,'room');
  const teacherView=state.view==='teachers';
  const week=l.week!=='both'?`<span class="week-badge ${l.week}">${l.week==='numerator'?'Числитель':'Знаменатель'}</span>`:'';
  return `<button class="lesson-card ${teacherConflicts.length?'has-teacher-conflict':''} ${roomConflicts.length?'has-room-conflict':''} ${!l.teacher?'missing-teacher':''}" data-lesson="${esc(l.id)}" aria-label="${esc(`${l.group}, ${DAYS[l.day]}, ${l.period}-я пара, ${l.subject}, ${l.teacher||'Преподаватель не указан'}, ${WEEK_LABEL[l.week]}`)}"><strong>${esc(teacherView?l.group:l.subject)}</strong>${teacherView?`<span class="subject-secondary">${esc(l.subject)}</span>`:`<span class="teacher-name">${esc(l.teacher||'Преподаватель не указан')}</span>`}<span class="lesson-meta"><span>${esc(subShort(l))}</span>${week}</span><span class="lesson-meta"><span>${esc(roomLabel(l))}</span></span>${flowBadges(l)}${teacherConflicts.length||roomConflicts.length?`<span class="lesson-indicators">${teacherConflicts.length?'<span>! Преподаватель</span>':''}${roomConflicts.length?'<span class="room-indicator">! Кабинет</span>':''}</span>`:''}</button>`;
}
function weekStack(items) {
  if(state.week==='both'&&items.some(l=>l.week!=='both'))return `<div class="week-stack">${['numerator','denominator'].map(week=>{
    const active=items.filter(l=>applies(l,week));
    return `<section class="week-half ${week}" aria-label="${WEEK_LABEL[week]}"><span class="half-label">${WEEK_LABEL[week]}</span>${active.length?active.map(lessonCard).join(''):'<span class="empty-half">Нет занятий</span>'}</section>`;
  }).join('')}</div>`;
  return items.length?`<div class="whole-week-stack">${state.week==='both'?'<span class="whole-week-label">Каждую неделю</span>':''}${items.map(lessonCard).join('')}</div>`:'<span class="empty-slot" aria-label="Нет занятий">—</span>';
}
function scheduleTime(day,period) {
  const known=data.lessons.find(l=>l.day===day&&l.period===period);
  return known?{start:known.start,end:known.end}:timeFor(day,period);
}
function renderSchedule() {
  if($('#entity-select').disabled) { $('#view-content').innerHTML=emptyState('Ничего не найдено','Попробуйте другую часть названия или фамилии.',true);return; }
  const all=selectedLessons(), list=all.filter(l=>applies(l,state.week));
  const title=state.view==='groups'?state.selectedGroup:state.selectedTeacher;
  const group=data.groups.find(g=>g.id===state.selectedGroup);
  const ids=new Set(all.map(l=>l.id));
  const teacherConflicts=currentEvents('teacher').filter(e=>e.lessonIds.some(id=>ids.has(id)));
  const roomConflicts=currentEvents('room').filter(e=>e.lessonIds.some(id=>ids.has(id)));
  const description=state.view==='groups'?[group?.course?`${group.course}-й курс`:null,group?.specialty].filter(Boolean).join(' · '):`${new Set(all.map(l=>l.group)).size} ${noun(new Set(all.map(l=>l.group)).size,'группа','группы','групп')} · Числитель: ${distinctSlots(all,'numerator')} занятых пар · Знаменатель: ${distinctSlots(all,'denominator')} занятых пар`;
  const missingTeachers=list.filter(l=>!l.teacher).length;
  const badges=[teacherConflicts.length?`<span class="badge red">${teacherConflicts.length} ${noun(teacherConflicts.length,'накладка','накладки','накладок')} преподавателя</span>`:`<span class="badge ${missingTeachers?'amber':'green'}">${state.view==='teachers'?'Пересечений преподавателя нет':'Нет накладок по указанным преподавателям'}</span>`,roomConflicts.length?`<span class="badge amber">${roomConflicts.length} ${noun(roomConflicts.length,'совпадение','совпадения','совпадений')} кабинета</span>`:'',missingTeachers?`<span class="badge amber">Без преподавателя: ${missingTeachers}</span>`:''].join('');
  let html=`<div class="view-heading"><div><h2>${esc(title)}</h2><p>${esc(description)}</p><div class="inline-badges">${badges}</div></div><div class="view-actions">${state.view==='groups'?`<button class="button" data-source-page="${group.page}" data-source-campus="${state.campus}">Страница ${group.page}</button>`:''}<div class="segmented segment-small" role="group" aria-label="Вид расписания"><button data-layout="matrix" class="${state.layout==='matrix'?'active':''}" aria-pressed="${state.layout==='matrix'}">Матрица</button><button data-layout="list" class="${state.layout==='list'?'active':''}" aria-pressed="${state.layout==='list'}">Список</button></div></div></div><p class="schedule-note">Понедельник: учебные пары сдвинуты на ${data.source.mondayShift??30} минут. «Разговоры о важном» — 08:30–09:00.${state.week==='both'?' В разделённых ячейках числитель всегда сверху, знаменатель снизу. Целое занятие проходит каждую неделю.':''} Нажмите занятие, чтобы увидеть его ячейку в PDF.</p>`;
  const slot = (day,period)=>list.filter(l=>l.day===day&&l.period===period).sort((a,b)=>({both:0,numerator:1,denominator:2}[a.week]-{both:0,numerator:1,denominator:2}[b.week])||a.subgroup.localeCompare(b.subgroup));
  const periods=[...new Set(data.lessons.map(l=>l.period))].sort((a,b)=>a-b);
  if(state.layout==='matrix') {
    html+='<p class="mobile-scroll-hint">Таблицу можно прокручивать по горизонтали.</p><div class="matrix-scroll"><div class="matrix" role="table" aria-label="Матрица расписания"><div class="matrix-header">Пара</div>';
    html+=DAYS.map((day,i)=>`<div class="matrix-header">${day}${i===0?`<small>Время +${data.source.mondayShift??30} минут</small>`:''}</div>`).join('');
    for(const period of periods) {
      html+=`<div class="pair-label"><strong>${period}</strong><small>пара</small></div>`;
      for(let day=0;day<6;day++) {
        const time=scheduleTime(day,period), items=slot(day,period);
        html+=`<div class="matrix-slot"><div class="slot-time">${time.start}–${time.end}</div>${weekStack(items)}</div>`;
      }
    }
    html+='</div></div>';
  } else {
    html+='<div class="day-list">';
    for(let day=0;day<6;day++) {
      const dayLessons=list.filter(l=>l.day===day);
      html+=`<section class="day-section"><h3>${DAYS[day]}</h3>`;
      if(!dayLessons.length)html+='<p class="empty-day">Нет занятий</p>';
      else for(const period of periods) {
        const items=slot(day,period);if(!items.length)continue;
        const t=scheduleTime(day,period);
        html+=`<div class="list-period"><div class="list-period-label"><strong>${period}-я пара</strong><span>${t.start}–${t.end}</span></div><div class="list-lesson-stack">${weekStack(items)}</div></div>`;
      }
      html+='</section>';
    }
    html+='</div>';
  }
  $('#view-content').innerHTML=html;
}
function filteredConflicts() {
  const query=normalize(state.search);
  return currentEvents(state.conflictType).filter(e=>!query||normalize([e.entity,...e.lessons.map(l=>[l.group,l.teacher,l.subject,roomLabel(l),campusLabel(campusOf(l))].join(' '))].join(' ')).includes(query));
}
function renderConflicts() {
  const filtered=filteredConflicts(),cross=state.view==='cross';
  const teacher=state.conflictType==='teacher', shared=state.conflictType==='shared';
  const help=cross?'Здесь сравниваются только занятия из разных исходных расписаний с совпадающими днём, временем и неделей. Совпадение ФИО требует проверки, что это один человек. Корпус проведения занятия берётся из ячейки PDF, а при отсутствии — из названия расписания.':teacher?'Один преподаватель указан у нескольких занятий в одно время. Если группы занимаются вместе, нажмите «Объединить в поток» и подтвердите состав и недели.':shared?'«Спортзал» в исходнике — общий ярлык. Параллельные подгруппы и занятия могут быть запланированы совместно, поэтому эти совпадения не включены в накладки кабинетов.':'Два занятия назначены в один кабинет одного физического корпуса в одно время. УПМ 2 и УПМ 2а различаются. Записи без номера кабинета не участвуют в этом сравнении. Потоковые занятия можно объединить в пересечениях преподавателей.';
  const sharedTeachers=[...new Set([...campusData.values()][0].teachers.map(t=>teacherKey(t.name)))].filter(key=>[...campusData.values()].slice(1).some(d=>d.teachers.some(t=>teacherKey(t.name)===key))).length;
  const incomplete=[...campusFlowStates.values()].some(r=>!r.ok);
  let html=cross?`<div class="cross-summary"><div><span class="mini-label">Дополнительная проверка</span><strong>Общих ФИО преподавателей: ${sharedTeachers}</strong><p>Накладки каждого корпуса отображаются в его собственной вкладке. Здесь — возможные пересечения между двумя расписаниями.</p></div><div class="source-actions">${[...campusData.keys()].map(c=>`<a class="button" href="${esc(pdfUrl(c))}" target="_blank" rel="noopener">PDF · корпус ${esc(c)}</a>`).join('')}</div>${incomplete?'<p class="cross-warning">Часть сохранённых потоков не применена. Подробности доступны в разделе «Потоки» соответствующего корпуса.</p>':''}</div>`:'';
  html+=`<div class="conflict-tabs" role="group" aria-label="Тип накладок">${[['teacher','Преподаватели'],['room','Кабинеты'],['shared','Спортзал']].map(([type,label])=>`<button class="filter-chip ${state.conflictType===type?'active':''}" data-conflict-type="${type}" aria-pressed="${state.conflictType===type}">${label}<span>${currentEvents(type).length}</span></button>`).join('')}</div><div class="view-heading"><div><h2>${shared?'Совместное использование':teacher?'Пересечения преподавателей':'Совпадения кабинетов'}</h2><p>Показано ${filtered.length} ${noun(filtered.length,'событие','события','событий')} · ${state.week==='both'?'Обе недели':WEEK_LABEL[state.week]}</p></div><div class="view-actions">${cross?'':`<button class="button" data-view="flows">Потоки · ${flows.length}</button>`}<button class="button" id="export-conflicts">Скачать CSV</button></div></div><p class="schedule-note">${help} Одинаковое пересечение в двух неделях объединено в одну карточку.</p>`;
  if(!filtered.length)html+=emptyState('Накладок не найдено',state.search?'По этому поиску и выбранной неделе совпадений нет.':'Для выбранного вида и недели пересечений по указанным данным нет.');
  else html+='<div class="conflict-list">'+filtered.map((e,i)=>`<details class="conflict-card" data-type="${e.type}"${i<3?' open':''}><summary><div><strong>${esc(e.entity)}${!teacher&&e.lessons[0]?.roomCampus?` · корпус ${esc(e.lessons[0].roomCampus)}`:''}</strong><span class="conflict-slot">${DAYS[e.day]}, ${e.period}-я пара · ${e.start}–${e.end}<br>${e.lessons.map(l=>esc(l.group)).filter((v,i,a)=>a.indexOf(v)===i).join(' + ')}</span></div><span class="conflict-summary-right"><span class="badge ${teacher?'red':shared?'':'amber'}">${eventWeekLabel(e)}</span><span class="expand-mark" aria-hidden="true">+</span></span></summary><div class="conflict-body">${e.lessons.map(l=>`<div class="conflict-lesson"><div>${cross?`<span class="campus-badge">Расписание корпуса ${esc(campusOf(l))}</span>`:''}<strong>${esc(l.group)}</strong><small>${subLabel(l)} · ${esc(roomLabel(l))}</small>${flowBadges(l)}</div><div class="conflict-subject">${esc(l.subject)}${teacher?'':`<br><b>${esc(l.teacher||'Преподаватель не указан')}</b>`}</div><button class="button" data-lesson="${esc(l.id)}">Стр. ${l.page}</button></div>`).join('')}${teacher&&!cross?`<div class="conflict-actions"><span>Это совместное занятие групп?</span><button class="button flow-action" data-merge-conflict="${esc(e.id)}">Объединить в поток</button></div>`:''}</div></details>`).join('')+'</div>';
  $('#view-content').innerHTML=html;
}
function qualityTable(lessons,missingTeacher=false) {
  if(!lessons.length)return '<p class="source-description">Таких записей нет.</p>';
  return `<div class="quality-table-wrap"><table class="quality-table"><thead><tr><th>Группа</th><th>День / пара</th><th>${missingTeacher?'Предмет':'Преподаватель'}</th><th>Неделя</th><th>Источник</th></tr></thead><tbody>${lessons.map(l=>`<tr><td>${esc(l.group)}</td><td>${SHORT_DAYS[l.day]}, ${l.period}</td><td>${esc(missingTeacher?l.subject:l.teacher||'Не указан')}</td><td>${WEEK_LABEL[l.week]}</td><td><button class="text-button" data-lesson="${esc(l.id)}">Стр. ${l.page}</button></td></tr>`).join('')}</tbody></table></div>`;
}
function renderSource() {
  const otherIssues=(data.issues||[]).filter(i=>!['missing_room','missing_teacher','teacher_unparsed'].includes(i.type));
  const issueText=i=>i.message||i.note||i.description||i.rawText||i.rawRoom||i.type;
  $('#view-content').innerHTML=`<div class="source-content"><div class="source-grid"><section class="info-panel"><h2>Исходное расписание</h2><p>${esc(campusLabel())} · 2 полугодие 2026–2027 учебного года.<br><b>${data.groups.length} групп · ${data.teachers.length} преподавателей · ${data.lessons.length} записей занятий.</b></p><p>Каждая запись связана со страницей и ячейкой исходного PDF. Записи по подгруппам и отдельным неделям учитываются отдельно; ${data.lessons.length} — число назначений, а не количество пар в неделю.</p><div class="source-actions"><a class="button primary" href="${esc(pdfUrl())}" target="_blank" rel="noopener">Открыть PDF корпуса ${esc(state.campus)}</a><button class="button" id="export-lessons">Скачать занятия CSV</button></div></section><section class="info-panel"><h2>Как выявляются накладки</h2><ul><li>Сравниваем день, время и общую неделю занятий внутри выбранного корпуса.</li><li>Верхняя половина — числитель, нижняя — знаменатель; целая ячейка — обе недели.</li><li>Колонки 1 и 2 — разные подгруппы. Цельная ячейка группы не дублируется.</li><li>В понедельник время учебных пар сдвинуто на ${data.source.mondayShift??30} минут.</li><li>Одинаковые назначения преподавателю той же группы не создают ложную накладку.</li><li>Для кабинетов учитываются номер и физический корпус. Если корпус не указан в ячейке, предполагается корпус данного расписания; это допущение требует уточнения при необычном месте проведения.</li><li>Занятия без указанного преподавателя или кабинета нельзя полностью проверить по отсутствующему признаку.</li><li>Подтверждённые потоки исключают только пересечения внутри выбранного состава и выбранных недель. Пересечения с другими занятиями сохраняются.</li><li>Межкорпусная проверка находится в отдельном разделе. Она сравнивает два исходника и не входит в счётчики каждого корпуса.</li><li>Потоки сохраняются отдельно для каждого расписания в этом браузере. После изменения исходных данных прежние отметки требуют проверки.</li></ul></section></div><h2>Страницы групп</h2><div class="source-index">${data.groups.map(g=>`<button data-source-page="${g.page}" data-source-campus="${state.campus}">${esc(g.name)}<small>Страница ${g.page}</small></button>`).join('')}</div><h2>Преподаватель не указан или не определён: ${audit.missingTeachers.length} записей</h2><p class="source-description">Эти занятия сохранены в матрице и связаны с исходной ячейкой. Для проверки занятости преподавателя необходимо уточнить ФИО.</p>${qualityTable(audit.missingTeachers,true)}<h2>Кабинет не указан: ${audit.missingRooms.length} записей</h2><p class="source-description">В исходной ячейке отсутствует номер кабинета или указан только корпус. Проверка указанного преподавателя выполняется; занятость конкретного кабинета установить нельзя. Спортзал рассматривается отдельно как возможное совместное использование.</p>${qualityTable(audit.missingRooms)}${otherIssues.length?`<h2>Уточнения исходных данных: ${otherIssues.length}</h2><div class="source-issues">${otherIssues.map(i=>{const l=lessonById.get(i.lessonId);return `<article class="source-issue"><p>${esc(issueText(i))}</p>${l?`<button class="text-button" data-lesson="${esc(l.id)}">${esc(l.group)} · ${SHORT_DAYS[l.day]}, ${l.period}-я пара · стр. ${l.page}</button>`:i.page?`<button class="text-button" data-source-page="${Number(i.page)}" data-source-campus="${state.campus}">Страница ${Number(i.page)}</button>`:''}</article>`;}).join('')}</div>`:''}</div>`;
}
function cropMarkup(l) {
  const source=sourceFor(campusOf(l));
  const size=source.pageSizes?.[l.page-1];
  const metrics=source.pageMetrics?.[l.page]||(Array.isArray(size)?{width:size[0],height:size[1]}:{width:841.92,height:595.32});
  const [x0,y0,x1,y1]=l.bbox;
  const x=Math.max(0,x0-2),y=Math.max(0,y0-2),w=Math.min(metrics.width,x1+2)-x,h=Math.min(metrics.height,y1+2)-y;
  return `<div class="source-snippet" style="width:min(100%,${Math.max(170,Math.min(600,w/h*330))}px);aspect-ratio:${w}/${h}"><img alt="Ячейка исходного расписания: ${esc(l.group)}, ${DAYS[l.day]}, ${l.period}-я пара" src="${esc(pageUrl(campusOf(l),l.page))}" style="width:${100*metrics.width/w}%;left:${-100*x/w}%;top:${-100*y/h}%"></div>`;
}
function openLesson(id) {
  const l=lessonById.get(id);if(!l)return;
  const campus=campusOf(l),source=sourceFor(campus),cross=state.view==='cross';
  $('#dialog-eyebrow').textContent=`Корпус ${campus} · ${l.group} · ${DAYS[l.day]} · ${l.period}-я пара`;
  $('#dialog-title').textContent=l.subject;
  const teacherConflicts=lessonEvents(l,'teacher'),roomConflicts=lessonEvents(l,'room');
  const groupButton=`data-go-group="${esc(l.group)}" data-target-campus="${esc(campus)}"`;
  const teacherButton=`data-go-teacher="${esc(l.teacher)}" data-target-campus="${esc(campus)}"`;
  $('#dialog-content').innerHTML=`<section class="dialog-section"><dl class="detail-grid"><div class="detail-item"><dt>Группа</dt><dd><button class="text-button" ${groupButton}>${esc(l.group)}</button> · ${subLabel(l)}</dd></div><div class="detail-item"><dt>Преподаватель</dt><dd>${l.teacher?`<button class="text-button" ${teacherButton}>${esc(l.teacher)}</button>`:'Не указан в исходнике'}</dd></div><div class="detail-item"><dt>День и время</dt><dd>${DAYS[l.day]}, ${timeLabel(l)}</dd></div><div class="detail-item"><dt>Неделя</dt><dd>${WEEK_LABEL[l.week]}</dd></div><div class="detail-item"><dt>Кабинет</dt><dd>${esc(roomLabel(l))}${l.roomCampus&&!l.roomCampusExplicit?'<small class="location-assumption">Корпус принят по названию расписания.</small>':''}</dd></div><div class="detail-item"><dt>Источник</dt><dd>Корпус ${esc(campus)} · страница ${l.page} из ${source.pages}</dd></div></dl>${getLessonFlows(campusFlows(campus),l.id,state.week).map(f=>`<div class="dialog-flow"><span class="flow-badge">Поток · ${eventWeekLabel(f)}</span><p>${esc(flowGroups(f))}</p><div class="source-actions"><button class="button" data-view="flows" data-target-campus="${campus}">Потоки корпуса ${campus}</button>${cross?'':`<button class="button" data-remove-flow="${esc(f.id)}">Разъединить</button>`}</div></div>`).join('')}${!l.teacher?'<div class="dialog-alert amber">Преподаватель не указан или требует уточнения. Проверить его занятость по этой записи нельзя.</div>':''}${teacherConflicts.map(e=>`<div class="dialog-alert"><b>${cross?'Между расписаниями · ':''}Пересечение преподавателя · ${eventWeekLabel(e)}</b><br>Одновременно: ${e.lessons.filter(x=>x.id!==l.id).map(x=>`${esc(x.group)}${cross?` · расписание корпуса ${esc(campusOf(x))}`:''} (${esc(roomLabel(x))})`).join(', ')}.${cross?'':`<br><button class="button flow-action" data-merge-conflict="${esc(e.id)}">Объединить в поток</button>`}</div>`).join('')}${roomConflicts.map(e=>`<div class="dialog-alert amber"><b>Совпадение кабинета · ${eventWeekLabel(e)}</b><br>${esc(e.entity)} также указан у ${e.lessons.filter(x=>x.id!==l.id).map(x=>`${esc(x.group)}, ${esc(x.teacher||'преподаватель не указан')}${cross?` · расписание корпуса ${esc(campusOf(x))}`:''}`).join('; ')}</div>`).join('')}</section><section class="dialog-section"><div class="source-snippet-label"><strong>Фрагмент исходного PDF · корпус ${esc(campus)}</strong><a class="button" href="${esc(pdfUrl(campus))}#page=${l.page}" target="_blank" rel="noopener">Открыть страницу ${l.page}</a></div>${cropMarkup(l)}<details class="raw-details"><summary>Текст исходной ячейки</summary><div class="raw-text">${esc(l.rawText)}</div></details></section><div class="dialog-footer"><button class="button" ${groupButton}>Матрица группы</button>${l.teacher?`<button class="button" ${teacherButton}>Матрица преподавателя</button>`:''}</div>`;
  if(!$('#detail-dialog').open)$('#detail-dialog').showModal();
}
function openPage(page,campus=state.campus) {
  page=Number(page);campus=String(campus);
  const group=campusData.get(campus)?.groups.find(g=>g.page===page);
  if(!group)return;
  $('#dialog-eyebrow').textContent=`ИСХОДНЫЙ PDF · КОРПУС ${campus} · СТРАНИЦА ${page}`;
  $('#dialog-title').textContent=group.name;
  $('#dialog-content').innerHTML=`<section class="dialog-section"><img src="${esc(pageUrl(campus,page))}" alt="Страница ${page} расписания группы ${esc(group.name)}" style="width:100%;height:auto;border:1px solid #dce3ed"></section><div class="dialog-footer"><a class="button primary" href="${esc(pdfUrl(campus))}#page=${page}" target="_blank" rel="noopener">Открыть в PDF</a><button class="button" data-go-group="${esc(group.id)}" data-target-campus="${campus}">Матрица группы</button></div>`;
  if(!$('#detail-dialog').open)$('#detail-dialog').showModal();
}
function downloadCSV(name,rows) {
  const text='\ufeff'+rows.map(row=>row.map(v=>`"${String(v??'').replace(/"/g,'""')}"`).join(';')).join('\r\n');
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function exportConflicts() {
  const rows=[['Вид','Преподаватель / кабинет','День','Пара','Время','Недели','Корпус расписания','Группа','Подгруппа','Предмет','Преподаватель','Кабинет','Корпус проведения','Страница PDF']];
  for(const e of filteredConflicts())for(const l of e.lessons)rows.push([e.type==='teacher'?'Преподаватель':e.type==='room'?'Кабинет':'Совместное использование',e.entity,DAYS[e.day],e.period,`${e.start}–${e.end}`,eventWeekLabel(e),campusOf(l),l.group,subLabel(l),l.subject,l.teacher,l.room,l.roomCampus,l.page]);
  downloadCSV(`Накладки_${state.view==='cross'?'между_корпусами':`корпус_${state.campus}`}_${state.conflictType}_${state.week}.csv`,rows);
}
function exportLessons() {
  const rows=[['Корпус расписания','Группа','День','Пара','Начало','Конец','Неделя','Подгруппа','Предмет','Преподаватель','Кабинет','Корпус проведения','Страница PDF','Поток — числитель','Поток — знаменатель']];
  for(const l of [...data.lessons].sort((a,b)=>a.page-b.page||a.day-b.day||a.period-b.period))rows.push([campusOf(l),l.group,DAYS[l.day],l.period,l.start,l.end,WEEK_LABEL[l.week],subLabel(l),l.subject,l.teacher,l.room,l.roomCampus,l.page,getLessonFlows(flows,l.id,'numerator').map(flowGroups).join('; '),getLessonFlows(flows,l.id,'denominator').map(flowGroups).join('; ')]);
  downloadCSV(`Расписание_корпус_${state.campus}_2026-2027.csv`,rows);
}
function showToast(message,restore=false) {
  clearTimeout(toastTimer);
  const toast=$('#toast');
  toast.innerHTML=`<span>${esc(message)}</span>${restore?'<button type="button" data-restore-flow="true">Восстановить</button>':''}`;
  toast.hidden=false;
  toastTimer=setTimeout(()=>toast.hidden=true,restore?10000:6500);
}
function flowGroups(flow) {
  return [...new Set(flow.lessonIds.map(id=>lessonById.get(id)?.group).filter(Boolean))].join(' + ');
}
function flowLessons(flow) { return flow.lessonIds.map(id=>lessonById.get(id)).filter(Boolean); }
function flowBadges(lesson) {
  return getLessonFlows(campusFlows(campusOf(lesson)),lesson.id,state.week).map(f=>`<span class="flow-badge">Поток${state.week==='both'&&f.weeks.length===1?` · ${WEEK_LABEL[f.weeks[0]].toLocaleLowerCase('ru')}`:''}</span>`).join('');
}
function renderFlowStatus() {
  const box=$('#flow-status');
  box.hidden=state.view==='cross'||(!flows.length&&!storageNotice);
  box.classList.toggle('has-warning',Boolean(storageNotice)||flowWarnings.length>0);
  if(box.hidden)return;
  box.innerHTML=`<div>${storageNotice?`<strong>Не удалось применить сохранённые отметки</strong><span>${esc(storageNotice)}</span>`:`<strong>Учтены подтверждённые потоки: ${flows.length}</strong><span>Отметки сохранены в этом браузере. Счётчики учитывают выбранную неделю.</span>${flowWarnings.map(w=>`<span class="flow-warning">${esc(w)}</span>`).join('')}`}</div><button class="button" data-view="flows">${storageNotice?'Проверить отметки':'Управлять потоками'}</button>`;
}
function renderFlows() {
  const q=normalize(state.search);
  const visible=flows.filter(f=>eventApplies(f,state.week)&&(!q||normalize(flowLessons(f).map(l=>[l.group,l.teacher,l.room,l.subject].join(' ')).join(' ')).includes(q)));
  let html=`<div class="view-heading"><div><h2>Подтверждённые потоки · корпус ${state.campus}</h2><p>Показано ${visible.length} из ${flows.length} · ${state.week==='both'?'Обе недели':WEEK_LABEL[state.week]}</p></div><div class="view-actions"><button class="button" id="export-flows"${!flows.length?' disabled':''}>Скачать отметки</button><button class="button" id="import-flows">Загрузить отметки</button></div></div><p class="schedule-note">Объединения сохраняются отдельно для расписания корпуса ${state.campus} после обновления страницы в этом браузере. Для другого устройства скачайте отметки и загрузите файл там. Общая ссылка открывает исходное расписание; ваши потоки автоматически другим посетителям не передаются.</p>`;
  if(storageBlocked&&storageNotice)html+=`<section class="storage-recovery"><p role="alert">${esc(storageNotice)}</p><div class="source-actions">${storageRaw!==null?'<button class="button" id="export-raw-flows">Скачать сохранённые данные</button>':''}<button class="button" id="retry-flow-storage">Повторить чтение</button>${storageRaw!==null?'<button class="button danger-button" id="reset-flow-storage">Сбросить повреждённые отметки</button>':''}</div></section>`;
  if(!visible.length)html+=emptyState(flows.length?'Потоков по этому фильтру нет':'Пока нет подтверждённых потоков',flows.length?'Измените поиск или выбранную неделю.':'В разделе «Накладки» откройте пересечение преподавателя и нажмите «Объединить в поток».',true)+`<div class="empty-actions"><button class="button primary" data-go-conflicts="true">Перейти к накладкам</button></div>`;
  else html+='<div class="flow-list">'+visible.map(f=>{
    const lessons=flowLessons(f), l=lessons[0];
    return `<article class="flow-card"><div class="flow-card-heading"><div><span class="flow-badge">Подтверждённый поток</span><h3>${esc(flowGroups(f))}</h3><p><b>${esc(l.teacher)}</b> · ${DAYS[l.day]}, ${l.period}-я пара · ${timeLabel(l)}</p></div><span class="badge green">${eventWeekLabel(f)}</span></div><div class="flow-members">${lessons.map(item=>`<button class="flow-member" data-lesson="${esc(item.id)}"><strong>${esc(item.group)} · ${subShort(item)}</strong><span>${esc(item.subject)}</span><small>${esc(roomLabel(item))} · стр. ${item.page}</small></button>`).join('')}</div><div class="flow-card-footer"><span>Совместное занятие учтено в проверке.</span><button class="button" data-remove-flow="${esc(f.id)}">Разъединить</button></div></article>`;
  }).join('')+'</div>';
  $('#view-content').innerHTML=html;
}
function openFlowDialog(eventId) {
  if(state.view==='cross')return;
  const e=audit.events.find(x=>x.id===eventId&&x.type==='teacher');if(!e)return;
  const weeks=state.week==='both'?e.weeks:[state.week].filter(w=>e.weeks.includes(w));
  flowDraft={id:globalThis.crypto?.randomUUID?.()||`flow-${Date.now()}-${Math.random().toString(16).slice(2)}`,eventId,lessonIds:[...e.lessonIds],createdAt:new Date().toISOString()};
  $('#dialog-eyebrow').textContent='ПОТОКОВАЯ ПАРА';$('#dialog-title').textContent='Объединить в поток';
  const options=e.weeks.length===2?['both',...e.weeks]:e.weeks;
  $('#dialog-content').innerHTML=`<form id="flow-form"><section class="dialog-section"><p class="flow-dialog-intro"><strong>${esc(e.entity)}</strong><br>${DAYS[e.day]}, ${e.period}-я пара · ${timeLabel(e)}</p><label class="field-label" for="flow-weeks">Когда группы занимаются вместе?</label><select id="flow-weeks" name="flow-weeks">${options.map(w=>`<option value="${w}"${w===(weeks.length===2?'both':weeks[0])?' selected':''}>${w==='both'?'Обе недели':WEEK_LABEL[w]}</option>`).join('')}</select><fieldset class="flow-choices"><legend>Выберите группы и подгруппы потока</legend>${e.lessons.map(l=>`<label class="flow-choice"><input type="checkbox" name="flow-lesson" value="${esc(l.id)}" checked><span><strong>${esc(l.group)} · ${subLabel(l)}</strong><span>${esc(l.subject)}</span><small>${esc(roomLabel(l))} · ${WEEK_LABEL[l.week]} · стр. ${l.page}</small><span class="flow-choice-existing" data-membership-for="${esc(l.id)}"></span></span></label>`).join('')}</fieldset><p class="flow-explanation">Подтвердите, что выбранные группы действительно занимаются вместе. В исходном PDF потоки не обозначены. Время, преподаватель и известный кабинет должны совпадать.</p><div id="flow-validation" class="flow-validation" role="status" aria-live="polite"></div><p class="flow-local-note">Отметка сохранится в этом браузере. Исходное расписание и фрагменты PDF остаются доступны.</p></section><div class="dialog-footer"><button type="submit" class="button primary" id="save-flow">Подтвердить поток</button><button type="button" class="button" data-cancel-flow="true">Отмена</button></div></form>`;
  if(!$('#detail-dialog').open)$('#detail-dialog').showModal();
  updateFlowForm();
}
function draftWeeks() {
  const selected=$('#flow-weeks').value;
  return selected==='both'?['numerator','denominator']:[selected];
}
function draftCandidate() {
  return {...flowDraft,weeks:draftWeeks(),lessonIds:[...document.querySelectorAll('input[name="flow-lesson"]:checked')].map(x=>x.value)};
}
function updateFlowForm() {
  if(!$('#flow-form')||!flowDraft)return;
  const weeks=draftWeeks();
  for(const input of document.querySelectorAll('input[name="flow-lesson"]')) {
    const memberships=getLessonFlows(flows,input.value).filter(f=>f.weeks.some(w=>weeks.includes(w)));
    const occupied=memberships.length>0;
    if(occupied)input.checked=false;
    else if(input.disabled)input.checked=true;
    input.disabled=occupied;
    input.closest('.flow-choice').classList.toggle('unavailable',occupied);
    const label=[...document.querySelectorAll('[data-membership-for]')].find(x=>x.dataset.membershipFor===input.value);
    label.textContent=occupied?'Уже в потоке. Чтобы изменить состав, сначала разъедините его в разделе «Потоки».':'';
  }
  const result=validateFlow(data,draftCandidate(),flows);
  const box=$('#flow-validation');
  box.classList.toggle('invalid',!result.ok||storageBlocked);
  $('#save-flow').disabled=!result.ok||storageBlocked;
  if(storageBlocked){box.textContent='Сохранённые отметки недоступны. Откройте раздел «Потоки», чтобы восстановить их перед изменениями.';return;}
  if(!result.ok){box.textContent=result.error;return;}
  const next=analyzeSchedule(data,[...flows,result.flow]);
  const selectedWeek=$('#flow-weeks').value;
  const count=(a,t)=>a[t].filter(x=>eventApplies(x,selectedWeek)).length;
  box.innerHTML=`<strong>${esc(flowGroups(result.flow))}</strong><span>${eventWeekLabel(result.flow)} · пересечения внутри потока исключаются.</span><span>Накладки преподавателей: ${count(audit,'teacher')} → ${count(next,'teacher')}. Совпадения кабинетов: ${count(audit,'room')} → ${count(next,'room')}.</span>${result.warnings.map(w=>`<span class="flow-warning">${esc(w)}</span>`).join('')}`;
}
function commitFlows(next) {
  const result=saveFlows(data,next,undefined,{expectedRaw:storageRaw});
  if(!result.ok) {
    showToast(result.error||'Не удалось сохранить отметки. Изменения не применены.');
    if(result.code==='STORAGE_CHANGED'||result.writeOutcome==='unknown'){reloadFlowStorage();if($('#flow-form'))updateFlowForm();}
    return result;
  }
  flows=result.flows;storageRaw=result.raw;storageKey=result.storageKey;storageNotice='';flowWarnings=result.warnings||[];storageBlocked=false;
  campusFlowStates.set(state.campus,result);audit=analyzeSchedule(data,flows);refreshCrossAudit();render();
  return result;
}
function saveDraftFlow() {
  const result=validateFlow(data,draftCandidate(),flows);
  if(!result.ok){updateFlowForm();return;}
  const saved=commitFlows([...flows,result.flow]);
  if(!saved.ok){$('#flow-validation').textContent=saved.error;$('#flow-validation').classList.add('invalid');return;}
  $('#detail-dialog').close();flowDraft=null;
  showToast(`Поток создан: ${eventWeekLabel(result.flow).toLocaleLowerCase('ru')}. Накладки пересчитаны.`);
}
function removeFlow(id) {
  const flow=flows.find(f=>f.id===id);if(!flow)return;
  const result=commitFlows(flows.filter(f=>f.id!==id));
  if(!result.ok)return;
  lastRemovedFlow=flow;$('#detail-dialog').close();
  showToast('Поток разъединён. Занятия снова проверяются отдельно.',true);
}
function restoreRemovedFlow() {
  if(!lastRemovedFlow)return;
  const checked=validateFlow(data,lastRemovedFlow,flows);
  if(!checked.ok){showToast(checked.error);return;}
  if(commitFlows([...flows,checked.flow]).ok){lastRemovedFlow=null;showToast('Поток восстановлен.');}
}
function downloadText(name,text,type='application/json;charset=utf-8') {
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function exportFlows() {
  const result=buildExport(data,flows);
  if(!result.ok){showToast(result.error);return;}
  downloadText(`corpus-${state.campus}-${result.filename}`,result.json);
  showToast('Отметки скачаны. Их можно загрузить в разделе «Потоки» на другом устройстве.');
}
async function importFlowFile(file) {
  if(!file)return;
  const importCampus=state.campus;
  if(file.size>FLOW_STORAGE_LIMITS.maxBytes){showToast(`Файл слишком большой. Выберите JSON с отметками потоков до ${FLOW_STORAGE_LIMITS.maxBytes/1024} КБ.`);return;}
  try {
    const text=await file.text();
    if(state.campus!==importCampus){showToast(`Корпус переключён. Вернитесь к корпусу ${importCampus} и выберите файл ещё раз.`);return;}
    const parsed=parseImport(data,flows,text);
    if(!parsed.ok){showToast(parsed.error);return;}
    if(!parsed.added){showToast(`Все отметки из файла уже добавлены (${parsed.deduplicated}).`);return;}
    if(commitFlows(parsed.flows).ok)showToast(`Добавлено потоков: ${parsed.added}. Уже существовали: ${parsed.deduplicated}.`);
  } catch {showToast('Не удалось прочитать файл. Попробуйте выбрать его ещё раз.');}
}
function reloadFlowStorage(renderAfter=true) {
  const result=loadFlows(data);
  campusFlowStates.set(state.campus,result);
  storageRaw=result.raw??null;storageKey=result.storageKey||storageKey;
  if(result.ok){flows=result.flows;storageNotice='';flowWarnings=result.warnings||[];storageBlocked=false;}
  else{flows=[];flowWarnings=[];storageNotice=result.error||'Отметки не удалось прочитать. Исходные накладки показаны без объединений.';storageBlocked=true;}
  audit=analyzeSchedule(data,flows);refreshCrossAudit();
  if(ready&&renderAfter)render();
  return result;
}
function openStorageReset() {
  $('#dialog-eyebrow').textContent='ВОССТАНОВЛЕНИЕ ОТМЕТОК';$('#dialog-title').textContent='Сбросить сохранённые отметки?';
  $('#dialog-content').innerHTML='<section class="dialog-section"><p>Это сбросит сохранённые отметки только выбранного корпуса в этом браузере и вернёт исходные накладки. Перед сбросом можно скачать сохранённые данные.</p><button class="button" id="export-raw-flows">Скачать сохранённые данные</button></section><div class="dialog-footer"><button class="button danger-button" id="confirm-reset-flows">Сбросить отметки</button><button class="button" data-cancel-flow="true">Отмена</button></div>';
  if(!$('#detail-dialog').open)$('#detail-dialog').showModal();
}
function confirmStorageReset() {
  const result=resetFlows(data,undefined,{expectedRaw:storageRaw,confirmed:true});
  if(!result.ok){showToast(result.error);return;}
  $('#detail-dialog').close();reloadFlowStorage();showToast('Сохранённые отметки сброшены. Исходные накладки восстановлены.');
}

function navigate(view) { state.view=view;state.search='';$('#detail-dialog').close();render(); }
document.addEventListener('click',event=>{
  const b=event.target.closest('button');if(!b||!ready)return;
  if(b.dataset.targetCampus&&b.dataset.targetCampus!==state.campus)activateCampus(b.dataset.targetCampus,false);
  if(b.dataset.campus)activateCampus(b.dataset.campus);
  else if(b.dataset.view)navigate(b.dataset.view);
  else if(b.dataset.statType){state.conflictType=b.dataset.statType;navigate('conflicts');}
  else if(b.dataset.week){state.week=b.dataset.week;render();}
  else if(b.dataset.layout){state.layout=b.dataset.layout;renderView();}
  else if(b.dataset.conflictType){state.conflictType=b.dataset.conflictType;renderView();saveLocation();}
  else if(b.dataset.mergeConflict)openFlowDialog(b.dataset.mergeConflict);
  else if(b.dataset.removeFlow)removeFlow(b.dataset.removeFlow);
  else if(b.dataset.restoreFlow)restoreRemovedFlow();
  else if(b.dataset.cancelFlow)$('#detail-dialog').close();
  else if(b.dataset.goConflicts){state.conflictType='teacher';navigate('conflicts');}
  else if(b.dataset.lesson)openLesson(b.dataset.lesson);
  else if(b.dataset.sourcePage)openPage(b.dataset.sourcePage,b.dataset.sourceCampus||state.campus);
  else if(b.dataset.goGroup){state.selectedGroup=b.dataset.goGroup;navigate('groups');}
  else if(b.dataset.goTeacher){state.selectedTeacher=b.dataset.goTeacher;navigate('teachers');}
  else if(b.id==='export-conflicts')exportConflicts();
  else if(b.id==='export-lessons')exportLessons();
  else if(b.id==='export-flows')exportFlows();
  else if(b.id==='import-flows')$('#import-flows-file').click();
  else if(b.id==='export-raw-flows'&&storageRaw!==null)downloadText('Потоки_сохранённые_данные.json',storageRaw);
  else if(b.id==='retry-flow-storage'){const result=reloadFlowStorage();showToast(result.ok?'Отметки прочитаны.':result.error);}
  else if(b.id==='reset-flow-storage')openStorageReset();
  else if(b.id==='confirm-reset-flows')confirmStorageReset();
});
$('#entity-search').addEventListener('input',event=>{state.search=event.target.value;if(!['conflicts','flows','cross'].includes(state.view))updateEntityOptions();renderView();saveLocation();});
$('#entity-select').addEventListener('change',event=>{state[state.view==='teachers'?'selectedTeacher':'selectedGroup']=event.target.value;renderView();saveLocation();});
document.addEventListener('change',event=>{if(event.target.closest('#flow-form'))updateFlowForm();});
document.addEventListener('submit',event=>{if(event.target.id==='flow-form'){event.preventDefault();saveDraftFlow();}});
$('#import-flows-file').addEventListener('change',event=>{const file=event.target.files[0];event.target.value='';importFlowFile(file);});
window.addEventListener('storage',event=>{if(ready&&(event.key===null||typeof event.key==='string'&&event.key.startsWith('schedule-flows:'))){for(const [campus,scoped] of campusData)campusFlowStates.set(campus,loadFlows(scoped));reloadFlowStorage();if($('#flow-form'))updateFlowForm();showToast('Отметки обновлены из другой вкладки.');}});
$('#print-button').addEventListener('click',()=>window.print());
$('#close-dialog').addEventListener('click',()=>$('#detail-dialog').close());
$('#detail-dialog').addEventListener('close',()=>{flowDraft=null;});
$('#detail-dialog').addEventListener('click',event=>{if(event.target===$('#detail-dialog'))$('#detail-dialog').close();});
window.addEventListener('hashchange',()=>{if(ready){readLocation();state.search='';render();}});

try {
  const response=await fetch('./data.json?v=20261218.1');if(!response.ok)throw new Error('Не удалось загрузить данные расписания.');
  allData=await response.json();lessonById=new Map(allData.lessons.map(l=>[l.id,l]));prepareCampusData();
  readLocation();ready=true;$('#loading').hidden=true;$('#app-content').hidden=false;render();
}catch(error){$('#loading').innerHTML=`<h2>Не удалось открыть расписание</h2><p>${esc(error.message)}</p><button class="button" onclick="location.reload()">Повторить загрузку</button>`;}
