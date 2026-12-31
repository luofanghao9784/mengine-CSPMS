import { pinyin } from 'pinyin-pro';

export interface VoiceMember { name: string; position: string }
export class VoiceIdentityError extends Error {}

export function isVoiceTitle(name: string) {
  return /^(?:\p{Script=Han}(?:工|总|老师|师傅|经理)|总监|专监|监理员|安全员|负责人|主持人|记录人)$/u.test(name);
}

const titles: Record<string, string> = {
  总监: 'chief_supervisor', 总监理工程师: 'chief_supervisor',
  专监: 'prof_supervisor', 专业监理工程师: 'prof_supervisor',
  安全监理工程师: 'safety_supervisor', 监理员: 'inspector',
};
const roleBefore = new RegExp('(' + Object.keys(titles).join('|') + ')[：:\\s]*$', 'u');
const roleAfter = new RegExp('^(' + Object.keys(titles).join('|') + ')', 'u');
const before = /(?:主持人|记录人|检查人|检验人|验收人|见证人|审查人|审核人|审批人|负责人|姓名|通知|安排|由)(?:为|是)?[：:\s]*$/u;
const after = /^(?:负责|主持|记录|检查|参加|见证|验收|检验|审查|审核|审批|工程师|复查|签字|到场)/u;
const sound = (value: string) => pinyin(value, { toneType: 'none', type: 'array' });

function uncertain(): never {
  throw new VoiceIdentityError('人名或职责无法核实，请说清岗位和全名或手动填写');
}

/** 只比较完整姓名。保留重复候选，避免重名被去重后变成唯一命中。 */
export function resolveVoiceNames(source: string, members: readonly VoiceMember[], recorded: boolean) {
  const candidates = new Map<string, VoiceMember[]>();
  const names = new Set<string>();
  for (const member of members) {
    names.add(member.name);
    if (!/^[\p{Script=Han}]{2,4}$/u.test(member.name)) continue;
    const key = sound(member.name).join('/');
    const group = candidates.get(key) ?? [];
    group.push(member);
    candidates.set(key, group);
  }
  const text = candidates.size === 0 ? source : source.replace(/[\p{Script=Han}]{2,}/gu, (chunk, offset: number) => {
    const chars = Array.from(chunk);
    const syllables = sound(chunk);
    let result = '';
    let start = offset;
    for (let i = 0; i < chars.length;) {
      let width = 1;
      let replacement = chars[i]!;
      for (let size = Math.min(4, chars.length - i); size >= 2; size--) {
        const matches = candidates.get(syllables.slice(i, i + size).join('/'));
        if (!matches) continue;
        const original = chars.slice(i, i + size).join('');
        if (isVoiceTitle(original)) continue;
        const left = source.slice(Math.max(0, start - 20), start);
        const right = source.slice(start + original.length, start + original.length + 12);
        const role = left.match(roleBefore)?.[1] ?? right.match(roleAfter)?.[1];
        if (!role && !before.test(left) && !after.test(right)) continue;
        // 不能把更长姓名的开头或结尾当成另一个人的全名。
        if (i > 0 && !roleBefore.test(left) && !before.test(left) && !/[和与及、，\s]$/u.test(left)) continue;
        if (/^\p{Script=Han}/u.test(right) && !roleAfter.test(right) && !after.test(right) &&
          !/^(?:和|与|及|在|对|已|进行|并|担任|要求|提出|表示|说|于|是|为)/u.test(right)) continue;
        const eligible = matches.filter(item => recorded || item.name === original);
        if (!eligible.length) continue;
        const selected = role ? eligible.filter(item => item.position === titles[role]) : eligible;
        if (selected.length !== 1) uncertain();
        replacement = selected[0]!.name;
        width = size;
        break;
      }
      result += replacement;
      start += chars.slice(i, i + width).join('').length;
      i += width;
    }
    return result;
  });

  function mentions(value: string) {
    return [...names].filter(name => name && value.includes(name))
      .sort((a, b) => value.indexOf(a) - value.indexOf(b));
  }
  const spoken = mentions(text);
  // 人员也可能来自施工单位。原话之外，不能凭空添加任何主持、记录或签字人员。
  function checkNarrative(value: string) {
    if (mentions(value).some(name => !spoken.includes(name))) uncertain();
    for (const match of value.matchAll(/(?:由|(?:^|[，,。；;、\s])由?)([\p{Script=Han}]{2,4}?)(?:负责)?(?:主持|签字|担任记录人)/gu)) {
      if (!text.includes(match[1]!)) uncertain();
    }
    for (const match of value.matchAll(/(?:主持人|记录人|见证人|签字人|审核人|验收人)(?:是|为)?[：:\s]*([\p{Script=Han}]{2,4})(?=[，,。；;、\s]|$)/gu)) {
      if (!text.includes(match[1]!)) uncertain();
    }
  }

  function checkPolish(value: string) {
    checkNarrative(value);
    if (mentions(value).join('|') !== spoken.join('|')) uncertain();
  }
  function checkFields(content: Record<string, unknown>) {
    function checkValue(value: unknown) {
      if (typeof value === 'string') checkNarrative(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(checkValue);
    }
    checkValue(content);
    const duties = {
      host: ['主持'], recorder: ['记录'], reviewer: ['审查'], approver: ['审核', '审批'],
      witness: ['见证'], acceptor: ['验收'],
    };
    for (const [key, labels] of Object.entries(duties)) {
      const field = content[key];
      if (typeof field !== 'string') continue;
      // 有的模型会把“总监”和姓名一起填入主持人栏，只拆出已在本项目核实的姓名。
      const value = spoken.find(name => members.some(person => person.name === name &&
        Object.entries(titles).some(([title, position]) => person.position === position &&
          (field === title + name || field === name + title)))) ?? field;
      const supported = labels.some(label => {
        if (text.includes(value + label) || text.includes(value + '负责' + label)) return true;
        return text.split(label + '人').slice(1).some(tail =>
          tail.replace(/^[是为：:\s]*/u, '').replace(roleAfter, '').trimStart().startsWith(value));
      });
      if (!supported) uncertain();
      content[key] = value;
    }
  }
  return { text, checkPolish, checkFields };
}
