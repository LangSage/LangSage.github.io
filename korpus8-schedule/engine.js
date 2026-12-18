export const DAYS = ['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота'];
export const SHORT_DAYS = ['Пн','Вт','Ср','Чт','Пт','Сб'];
export const WEEKS = ['numerator','denominator'];
export const WEEK_LABEL = {both:'Каждую неделю',numerator:'Числитель',denominator:'Знаменатель'};
export const teacherKey = name => (name || '').toLocaleLowerCase('ru').replace(/[\s.,]/g,'');
export const roomKey = name => (name || '').toLocaleLowerCase('ru').replace(/[\s.,]/g,'').replace(/([0-9])a$/,'$1а');
export const campusKey = lesson => String(lesson?.campus ?? '');
export const locationCampus = lesson => String(lesson?.roomCampus ?? lesson?.campus ?? '');
export const locationKey = lesson => roomKey(lesson?.room) ? `${locationCampus(lesson)}|${roomKey(lesson.room)}` : '';
export const isSharedRoom = room => /спортзал|спортивн.*зал/i.test(room || '');
export const applies = (lesson, week) => week === 'both' || lesson.week === 'both' || lesson.week === week;
export const toMinutes = s => s.split(':').reduce((a,v,i) => a + Number(v)*(i === 0 ? 60 : 1),0);
export function timeFor(day, period) {
  const starts = ['08:30','10:15','12:15','13:50'];
  const ends = ['10:00','11:45','13:45','15:20'];
  const shift = time => { const m = toMinutes(time) + (day === 0 ? 30 : 0); return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`; };
  return {start:shift(starts[period-1]), end:shift(ends[period-1])};
}

const flowError = (code, error) => ({ok:false, code, error});
const validWeekList = weeks => Array.isArray(weeks) && weeks.length > 0 &&
  weeks.every(week => WEEKS.includes(week)) && new Set(weeks).size === weeks.length;
const validIdList = ids => Array.isArray(ids) && ids.length > 0 &&
  ids.every(id => typeof id === 'string' && id.trim()) &&
  new Set(ids.map(id => id.trim())).size === ids.length;
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Validate a proposed confirmed stream without mutating any input. */
export function validateFlow(data, candidate, existingFlows = []) {
  if (!data || !Array.isArray(data.lessons)) {
    return flowError('invalid_schedule', 'Не удалось прочитать занятия исходного расписания.');
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return flowError('invalid_candidate', 'Поток должен быть отдельной записью с занятиями и неделями.');
  }
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    return flowError('invalid_id', 'У потока отсутствует корректный идентификатор.');
  }
  if (!validIdList(candidate.lessonIds) || candidate.lessonIds.length < 2) {
    return flowError('invalid_lesson_ids', 'Выберите минимум два разных занятия.');
  }
  if (!validWeekList(candidate.weeks)) {
    return flowError('invalid_weeks', 'Укажите числитель, знаменатель или обе недели отдельными значениями без повторов.');
  }
  if (!Array.isArray(existingFlows) || existingFlows.some(flow =>
    !flow || typeof flow !== 'object' || typeof flow.id !== 'string' || !flow.id.trim() ||
    !validIdList(flow.lessonIds) || !validWeekList(flow.weeks))) {
    return flowError('invalid_existing_flows', 'Список существующих потоков повреждён. Проверьте сохранённые записи.');
  }

  const id = candidate.id.trim();
  const lessonIds = candidate.lessonIds.map(value => value.trim()).sort();
  const weeks = WEEKS.filter(week => candidate.weeks.includes(week));
  const byId = new Map(data.lessons.map(lesson => [lesson.id, lesson]));
  if (byId.size !== data.lessons.length) {
    return flowError('invalid_schedule', 'В исходном расписании повторяются идентификаторы занятий.');
  }
  const unknownId = lessonIds.find(lessonId => !byId.has(lessonId));
  if (unknownId) {
    return flowError('unknown_lesson', `Занятие «${unknownId}» отсутствует в этом расписании.`);
  }
  const lessons = lessonIds.map(lessonId => byId.get(lessonId));
  if (new Set(lessons.map(campusKey)).size > 1) {
    return flowError('different_campuses', 'Расписания корпусов проверяются отдельно. Между разными расписаниями поток не создаётся.');
  }
  if (lessons.some(lesson => typeof lesson.group !== 'string' || !lesson.group.trim())) {
    return flowError('missing_group', 'У одного из выбранных занятий не указана группа.');
  }
  const groups = new Set(lessons.map(lesson => lesson.group.trim().toLocaleLowerCase('ru')));
  if (groups.size < 2) {
    return flowError('too_few_groups', 'Для потока нужны занятия минимум двух разных групп.');
  }
  if (lessons.some(lesson => typeof lesson.teacher !== 'string' || !teacherKey(lesson.teacher))) {
    return flowError('missing_teacher', 'У каждого занятия в потоке должен быть указан преподаватель.');
  }
  if (new Set(lessons.map(lesson => teacherKey(lesson.teacher))).size !== 1) {
    return flowError('different_teachers', 'В один поток можно объединить занятия только одного преподавателя.');
  }
  const first = lessons[0];
  if (lessons.some(lesson => !Number.isInteger(lesson.day) || lesson.day < 0 || lesson.day > 5 ||
    !validTime(lesson.start) || !validTime(lesson.end) || toMinutes(lesson.start) >= toMinutes(lesson.end))) {
    return flowError('invalid_time', 'В выбранных занятиях некорректно указан день или время.');
  }
  if (lessons.some(lesson => lesson.day !== first.day || lesson.start !== first.start || lesson.end !== first.end)) {
    return flowError('different_times', 'Занятия потока должны проходить в один день с точно одинаковым временем начала и окончания.');
  }
  if (lessons.some(lesson => weeks.some(week => !applies(lesson, week)))) {
    return flowError('inactive_week', 'Не все выбранные занятия проходят в каждую из указанных недель.');
  }
  if (new Set(lessons.map(locationCampus).filter(Boolean)).size > 1) {
    return flowError('different_buildings', 'В занятиях указаны разные корпуса проведения. Такой поток нельзя подтвердить.');
  }
  const knownRooms = new Set(lessons.filter(lesson => typeof lesson.room === 'string' && lesson.room.trim())
    .map(locationKey));
  if (knownRooms.size > 1) {
    return flowError('different_rooms', 'В занятиях указаны разные кабинеты. Сначала уточните место проведения; такой поток скроет накладку между кабинетами.');
  }
  if (existingFlows.some(flow => flow.id.trim() === id)) {
    return flowError('duplicate_flow_id', 'Поток с таким идентификатором уже существует.');
  }
  const selectedIds = new Set(lessonIds);
  const occupied = existingFlows.find(flow => flow.weeks.some(week => weeks.includes(week)) &&
    flow.lessonIds.some(lessonId => selectedIds.has(lessonId.trim())));
  if (occupied) {
    return flowError('lesson_already_in_flow', 'Одно из занятий уже входит в поток на выбранной неделе. Отмените прежнее объединение перед созданием нового.');
  }
  let createdAt;
  if (candidate.createdAt === undefined) createdAt = new Date().toISOString();
  else if (typeof candidate.createdAt !== 'string' || !Number.isFinite(Date.parse(candidate.createdAt))) {
    return flowError('invalid_created_at', 'У потока некорректно указана дата создания.');
  } else createdAt = new Date(candidate.createdAt).toISOString();

  const unknownRooms = lessons.filter(lesson => typeof lesson.room !== 'string' || !lesson.room.trim());
  const warnings = unknownRooms.length
    ? [`У ${unknownRooms.length} из ${lessons.length} занятий не указан кабинет. Проверьте место проведения потока.`]
    : [];
  return {ok:true, flow:{id, lessonIds, weeks, createdAt}, warnings};
}

/** Prefer the validated analysis.flows list when reading memberships. */
export function getLessonFlows(flows, lessonId, week = 'both') {
  if (!Array.isArray(flows) || (week !== 'both' && !WEEKS.includes(week))) return [];
  return flows.filter(flow => Array.isArray(flow?.lessonIds) && flow.lessonIds.includes(lessonId) &&
    Array.isArray(flow.weeks) && (week === 'both' || flow.weeks.includes(week)));
}

function logicalSignature(l) {
  return [campusKey(l), l.group, teacherKey(l.teacher), l.subject.trim().toLocaleLowerCase('ru'), locationKey(l)].join('|');
}
export function analyzeSchedule(data, flows = [], options = {}) {
  const lessons = data.lessons;
  const validFlows = [], invalidFlows = [], flowWarnings = [];
  if (!Array.isArray(flows)) {
    invalidFlows.push({id:null, index:null, code:'invalid_flows', error:'Список потоков должен быть массивом записей.'});
  } else {
    flows.forEach((candidate, index) => {
      const result = validateFlow(data, candidate, validFlows);
      if (!result.ok) invalidFlows.push({id:typeof candidate?.id === 'string' ? candidate.id : null, index, code:result.code, error:result.error});
      else {
        validFlows.push(result.flow);
        if (result.warnings.length) flowWarnings.push({id:result.flow.id, warnings:result.warnings});
      }
    });
  }
  const membership = new Map(WEEKS.map(week => [week, new Map()]));
  for (const flow of validFlows) for (const week of flow.weeks) {
    for (const lessonId of flow.lessonIds) membership.get(week).set(lessonId, flow.id);
  }
  const perWeek = [];
  for (const week of WEEKS) {
    for (const type of ['teacher','room']) {
      const byEntity = new Map();
      for (const l of lessons.filter(x=>applies(x,week))) {
        const key = type === 'teacher' ? teacherKey(l.teacher) : locationKey(l);
        if (!key) continue;
        const bucket = `${key}|${l.day}`;
        if (!byEntity.has(bucket)) byEntity.set(bucket,[]);
        byEntity.get(bucket).push(l);
      }
      for (const bucket of byEntity.values()) {
        const edges = new Map();
        for(let i=0;i<bucket.length;i++) for(let j=i+1;j<bucket.length;j++) {
          const a=bucket[i], b=bucket[j];
          if (options.crossCampusOnly && campusKey(a) === campusKey(b)) continue;
          if (logicalSignature(a) === logicalSignature(b)) continue;
          if (toMinutes(a.start) >= toMinutes(b.end) || toMinutes(b.start) >= toMinutes(a.end)) continue;
          // Only the edge inside this confirmed stream disappears. Both lessons
          // remain in the graph so collisions with a third lesson stay visible.
          const aFlow = membership.get(week).get(a.id);
          if (aFlow && aFlow === membership.get(week).get(b.id)) continue;
          if (!edges.has(a.id)) edges.set(a.id,new Set());
          if (!edges.has(b.id)) edges.set(b.id,new Set());
          edges.get(a.id).add(b.id); edges.get(b.id).add(a.id);
        }
        const visited = new Set();
        for(const first of edges.keys()) {
          if(visited.has(first)) continue;
          const stack=[first], ids=[];
          while(stack.length) { const id=stack.pop(); if(visited.has(id))continue; visited.add(id); ids.push(id); for(const other of edges.get(id)||[])stack.push(other); }
          const items=bucket.filter(l=>ids.includes(l.id)).sort((a,b)=>a.group.localeCompare(b.group,'ru')||a.subgroup.localeCompare(b.subgroup));
          const start=items.map(x=>x.start).sort().at(-1);
          const end=items.map(x=>x.end).sort()[0];
          const entity=type==='teacher'?items[0].teacher:items[0].room;
          const kind=type==='room'&&isSharedRoom(entity)?'shared':type;
          const campuses=[...new Set(items.map(campusKey))].sort();
          perWeek.push({type:kind,entity,entityKey:type==='teacher'?teacherKey(entity):locationKey(items[0]),roomCampus:type==='teacher'?null:locationCampus(items[0]),campuses,crossCampus:campuses.length>1,day:items[0].day,period:items[0].period,start,end,weeks:[week],lessonIds:ids.sort(),lessons:items});
        }
      }
    }
  }
  const combined=new Map();
  for(const event of perWeek) {
    const key=[event.type,event.entityKey,event.day,event.start,event.end,event.lessonIds.join(',')].join('|');
    if(combined.has(key)) combined.get(key).weeks.push(...event.weeks);
    else combined.set(key,event);
  }
  const events=[...combined.values()].sort((a,b)=>a.day-b.day||a.period-b.period||a.entity.localeCompare(b.entity,'ru'));
  events.forEach((e,i)=>e.id=`conflict-${i+1}`);
  const byLesson = new Map(lessons.map(l=>[l.id,[]]));
  for(const event of events) for(const id of event.lessonIds)byLesson.get(id)?.push(event);
  return {
    events,byLesson,teacher:events.filter(e=>e.type==='teacher'),room:events.filter(e=>e.type==='room'),shared:events.filter(e=>e.type==='shared'),
    missingRooms:lessons.filter(l=>!l.room),missingTeachers:lessons.filter(l=>!l.teacher),
    flows:validFlows,invalidFlows,flowWarnings,
    getLessonFlows:(lessonId, week = 'both') => getLessonFlows(validFlows, lessonId, week),
  };
}
export const eventApplies = (event, week) => week === 'both' || event.weeks.includes(week);
export const eventWeekLabel = event => event.weeks.length===2 ? 'Обе недели' : WEEK_LABEL[event.weeks[0]];
export function distinctSlots(lessons,week) {
  return new Set(lessons.filter(l=>applies(l,week)).map(l=>`${l.day}-${l.period}`)).size;
}
