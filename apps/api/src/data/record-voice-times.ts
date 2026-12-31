import { isCalendarDate } from './daily-record-groups/fields.ts';
import { fieldLabel } from './document-fields.ts';
import { clockReadings, spokenNumber } from './record-voice-evidence.ts';

export const dates = new Set(['reportDueDate', 'entryDate', 'exitDate', 'acceptanceDate', 'annualInspectionUntil',
  'nextCheckDate', 'checkDate', 'replyDate', 'claimDate', 'approvalDate', 'validUntil']);
export const times = new Set(['reminderTime', 'startAt', 'endAt', 'startTime', 'endTime', 'sampledAt', 'sentAt',
  'acceptedAt', 'acceptanceTime', 'meetingAt']);

const cues: Record<string, RegExp> = {
  reminderTime: /提醒(?:我)?(?:时间)?(?:设置)?|闹钟/u,
  meetingAt: /(?:召开)?(?:例会|会议|开会)(?:时间)?/u,
  acceptedAt: /验收(?:时间)?/u, acceptanceTime: /验收(?:时间)?/u,
  startAt: /(?:旁站)?开始(?:时间)?/u, startTime: /(?:旁站)?开始(?:时间)?/u,
  endAt: /(?:旁站)?结束(?:时间)?/u, endTime: /(?:旁站)?结束(?:时间)?/u,
  sampledAt: /(?:取样|采样)(?:时间)?/u, sentAt: /(?:送样|送检)(?:时间)?/u,
  entryDate: /(?:进场|入场)(?:日期|时间)?/u, exitDate: /(?:退场|离场)(?:日期|时间)?/u,
  acceptanceDate: /验收(?:日期|时间)?/u, annualInspectionUntil: /年检(?:有效期)?(?:至|到)?/u,
  nextCheckDate: /(?:下次检查|下次检验|复检)(?:日期|时间)?/u,
  reportDueDate: /(?:复检\/监测|复检|监测)?报告(?:日期|时间)?/u,
  checkDate: /检查(?:日期|时间)?/u, replyDate: /(?:回复|答复)(?:日期|时间)?/u,
  claimDate: /索赔(?:日期|时间)?/u, approvalDate: /(?:审批日期|批准日期|批复日期|已批复|已批准|审批通过)/u,
  validUntil: /(?:证书)?(?:有效期限?|到期日)(?:至|到)?/u,
};

const dayPattern = /(?:(?:[\d零〇一二三四五六七八九]{4}|今|明|去)年)?[\d一二三四五六七八九十]{1,2}月[\d一二三四五六七八九十]{1,3}[号日]?|\d{4}[-/]\d{1,2}[-/]\d{1,2}|(?:本|这|下|上)?(?:周|星期)[一二三四五六日天]|前天|昨天|昨日|今天|今日|当天|当日|明天|明日|次日|后天|[昨今明](?=[早晚])/gu;
const offsets: Record<string, number> = { 前天: -2, 昨: -1, 昨天: -1, 昨日: -1, 今天: 0, 今日: 0, 今: 0,
  当天: 0, 当日: 0, 明天: 1, 明日: 1, 明: 1, 次日: 1, 后天: 2 };

// 按填写日期做日历运算，避免服务器本地时区改变表单里的日期。
function calendarDay(raw: string, base: string) {
  let offset = offsets[raw];
  if (/周|星期/u.test(raw)) {
    const weekday = '一二三四五六日'.indexOf(raw.slice(-1).replace('天', '日'));
    offset = weekday - (new Date(base).getUTCDay() + 6) % 7;
    if (raw.startsWith('下') || (/^(?:周|星期)/u.test(raw) && offset < 0)) offset += 7;
    if (raw.startsWith('上')) offset -= 7;
  }
  if (offset !== undefined) {
    const day = new Date(base);
    day.setUTCDate(day.getUTCDate() + offset);
    return day.toISOString().slice(0, 10);
  }
  const parts = raw.replace(/[日号]/u, '').split(/[-/年月]/u);
  const [year, month, day] = parts.length === 2 ? [base.slice(0, 4), ...parts] : parts;
  const years: Record<string, number> = { 去: -1, 今: 0, 明: 1 };
  const y = year! in years ? Number(base.slice(0, 4)) + years[year!]! : spokenNumber(year!);
  const date = [y, spokenNumber(month!), spokenNumber(day!)].map(n => String(n).padStart(2, '0')).join('-');
  return isCalendarDate(date) ? date : undefined;
}

const uncertain = /是否|不确定|大约|左右|暂定|待定|可能|或者|还是|[或吗？?]|不要|暂不|不改|不设|下个月|下星期再/u;
const filler = /请|帮我|把|将|改成|改为|调整为|设置为|设置|设为|设成|修改为|改到|改|填入|填|为|是|在|从|至|到|时间|日期|旁站|进行|安排|举行|召开|我|整|钟|了|[：:—-]/gu;

// 只在同一句内能唯一对应人员和日期时填写证书有效期。
export function certificateExpiry(text: string, name: string, names: string[], base: string) {
  const sentences = text.split(/[。；;！\n]/u).filter(sentence => sentence.includes(name) && cues.validUntil!.test(sentence));
  const sentence = sentences[0];
  if (!sentence || sentences.length !== 1 || uncertain.test(sentence) ||
      names.filter(person => sentence.includes(person)).length !== 1 || /第.+行/u.test(sentence)) return;
  const days = sentence.match(dayPattern);
  if (days?.length === 1) return calendarDay(days[0]!, base);
}

// 填写日期属于记录本身。只接受明确点名的指令，与业务日期和模型生成的内容分开处理。
const recordLabel = /(?:填写|填报|填表|(?:这条|本)?记录)的?日期/u;
const dateInstruction = new RegExp(
  '^(?:请)?(?:帮我)?(?:把|将)?' + recordLabel.source +
  '(?:修改|更改|调整|设置|设|改|填写|填)?(?:为|成|到|是)?[：:,，]?(' + dayPattern.source + ')(?:吧)?(.*)$', 'u',
);

function splitRecordDate(text: string, base: string) {
  if (!recordLabel.test(text)) return { source: text };
  const clauses = text.replace(/日期[，,]\s*/gu, '日期').split(/([，,。；;！、\n])/u);
  let recordDate: string | undefined;
  for (let i = 0; i < clauses.length; i += 2) {
    const clause = clauses[i]!.replace(/\s+/gu, '');
    if (!recordLabel.test(clause)) continue;
    const match = dateInstruction.exec(clause);
    if (!match || uncertain.test(clause)) return { source: text };
    // 转写可能省略停顿，如“填写日期改为昨天下午两点到四点旁站”。
    const rest = match[2]!;
    if (rest && clockReadings(rest)[0]?.index !== 0) return { source: text };
    const date = calendarDay(match[1]!, base);
    if (!date || !isCalendarDate(date) || (recordDate && date !== recordDate)) return { source: text };
    recordDate = date;
    clauses[i] = rest;
    if (rest) continue;
    if (i > 0) clauses[i - 1] = '';
    else clauses[1] = '';
  }
  return { recordDate, source: clauses.join('').trim() };
}

export function voiceTimes(keys: string[], form: string, text: string, base: string) {
  const { recordDate, source } = splitRecordDate(text, base);
  const fields = keys.filter(key => dates.has(key) || times.has(key));
  if (keys.includes('personnel')) fields.push('validUntil');
  const primary = fields.filter(key => times.has(key) && key !== 'reminderTime');
  const start = fields.find(key => key === 'startAt' || key === 'startTime');
  const end = fields.find(key => key === 'endAt' || key === 'endTime');
  const found = new Map<string, string | null>();
  const clockOnly = new Set<string>();
  const set = (key: string, value: string, implicit = false) => {
    found.set(key, found.has(key) && found.get(key) !== value ? null : value);
    if (implicit) clockOnly.add(key);
    else clockOnly.delete(key);
  };
  let commandsOnly = true;
  let explicitDay = recordDate;
  let afternoon = false;
  let leadMinutes: number | undefined;
  for (const clause of source.split(/[，,。；;！、\n]/u).map(s => s.replace(/\s+/gu, '')).filter(Boolean)) {
    if (uncertain.test(clause)) { commandsOnly = false; continue; }
    const lead = /^(?:请)?提前(半个?小时|[一二两三四五六七八九十\d]{1,3}(?:分钟|个?小时))提醒(?:我)?$/u.exec(clause);
    if (lead && fields.includes('reminderTime')) {
      const duration = lead[1]!;
      const minutes = duration.startsWith('半') ? 30 :
        spokenNumber(duration.replace(/分钟|个?小时/u, '')) * (duration.endsWith('小时') ? 60 : 1);
      leadMinutes = leadMinutes === undefined || leadMinutes === minutes ? minutes : 0;
      continue;
    }
    const days = [...clause.matchAll(dayPattern)];
    const clocks = clockReadings(clause);
    const matches = fields.filter(key => cues[key]!.test(clause));
    const clear = /清空|清除|取消|删除/u.test(clause);
    const row = /第([一二两三四五六七八九十\d]+)行/u.exec(clause);
    let rest = clause.replace(dayPattern, '').replace(/清空|清除|取消|删除/u, '');
    for (const clock of clocks) rest = rest.replace(clock.raw, '');
    for (const key of matches) rest = rest.replace(cues[key]!, '');
    if (row) rest = rest.replace(row[0], '');
    const simple = !rest.replace(filler, '');
    if (!simple) commandsOnly = false;
    if (days.length === 1 && clause === days[0]![0]) {
      explicitDay = calendarDay(clause, base);
      if (!explicitDay) commandsOnly = false;
      continue;
    }
    const day = days[0] ? calendarDay(days[0][0], base) : explicitDay ?? base;
    const implicit = !days.length && !explicitDay;
    if (!day || clocks.some(clock => !clock.value)) { commandsOnly = false; continue; }
    if (start && end && clocks.length === 2 && days.length <= 2 && !clear &&
        /到|至|—|[-~～]/u.test(clause.slice(clocks[0]!.index + clocks[0]!.raw.length, clocks[1]!.index)) &&
        (simple || clause.includes('旁站'))) {
      const last = days[1] ? calendarDay(days[1][0], base) : day;
      if (!last) { commandsOnly = false; continue; }
      set(start, day + 'T' + clocks[0]!.value, implicit);
      set(end, last + 'T' + clocks[1]!.value, implicit);
      continue;
    }
    let key = matches.length === 1 ? matches[0] : undefined;
    if (matches.includes('reminderTime') && /提醒我(?:去|参加|开会|验收)/u.test(clause)) key = 'reminderTime';
    if (!matches.length && simple && clocks.length === 1) {
      key = primary.length === 1 ? primary[0] : fields.length === 1 ? fields[0] : undefined;
    }
    if (!key || days.length > 1 || clocks.length > 1) { commandsOnly = false; continue; }
    if (key === 'validUntil') {
      const index = row && spokenNumber(row[1]!);
      if (!index || index < 1 || index > 50) { commandsOnly = false; continue; }
      key = 'row' + index;
    }
    if (clear && simple && !days.length && !clocks.length) set(key, '');
    else if (!clear && times.has(key) && clocks.length) {
      let clock = clocks[0]!.value!;
      if (key === start) afternoon = /下午|傍晚|晚/u.test(clocks[0]!.raw);
      if (key === end && afternoon && !days.length && !/早|午|晚|凌晨/u.test(clocks[0]!.raw) &&
          !/[:：]/u.test(clocks[0]!.raw) && clock < '12:00') {
        clock = String(Number(clock.slice(0, 2)) + 12) + clock.slice(2);
      }
      set(key, day + 'T' + clock, implicit);
      if (days.length) explicitDay = day;
    } else if (!clear && !times.has(key) && days.length) set(key, day);
    else commandsOnly = false;
  }
  if (leadMinutes && primary.length === 1) {
    const event = found.get(primary[0]!);
    if (event) {
      const time = new Date(event + ':00Z').getTime() - leadMinutes * 60000;
      set('reminderTime', new Date(time).toISOString().slice(0, 16));
    }
  }
  for (const [first, last] of [['startAt', 'endAt'], ['startTime', 'endTime'], ['sampledAt', 'sentAt'],
    ['entryDate', 'exitDate'], ['entryDate', 'nextCheckDate'], ['checkDate', 'replyDate'], ['claimDate', 'approvalDate']] as const) {
    const a = found.get(first);
    const b = found.get(last);
    if (a && b && a > b) { found.delete(first); found.delete(last); }
  }
  const content: Record<string, string> = {};
  const clear: string[] = [];
  const personnelDates: Record<string, string> = {};
  const summary: string[] = recordDate ? ['填写日期：' + recordDate] : [];
  for (const [key, value] of found) {
    if (value === null) continue;
    const row = key.startsWith('row');
    if (row) personnelDates[key.slice(3)] = value;
    else if (!value) clear.push(key);
    else content[key] = value;
    const label = row ? '第' + key.slice(3) + '行证书有效期' : fieldLabel(key, form);
    summary.push(label + '：' + (value ? value.replace('T', ' ') : '清空'));
  }
  const implicit = [...clockOnly].filter(key => content[key]);
  const timeEdits = {
    ...(recordDate ? { recordDate } : {}),
    ...(clear.length ? { clear } : {}),
    ...(implicit.length ? { clockOnly: implicit } : {}),
    ...(Object.keys(personnelDates).length ? { personnelDates } : {}),
  };
  return { base, source, content, summary: summary.join('；'), commandsOnly, extra: Object.keys(timeEdits).length ? { timeEdits } : {} };
}
