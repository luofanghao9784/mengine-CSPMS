import { z } from 'zod';
import { HAZARD_INSPECTION_ITEMS as questions } from './daily-record-groups/inspection.ts';
import { REVIEW_ITEM_RESULT_OPTIONS } from './daily-record-groups/review.ts';
import { fieldLabel, fieldText } from './document-fields.ts';
import { hasVoiceSource } from './record-voice-evidence.ts';

type Rule = readonly [RegExp, ...RegExp[]];

// 每组只在对应问题内解释近义说法，输出始终取自表单选项。
const inspectionRules: Rule[] = [
  [/勘察|设计文件/u, /(?:已具备|文件齐全|资料齐全)$/u, /(?:不齐全|未具备|不齐|缺失)$/u, /不涉及$/u],
  [/专项(?:施工)?方案|方案交底/u, /(?:完善了|已经完善|已完成|已齐全)$/u, /(?:没完善|不完善|未完成)$/u],
  [/安全员|安全管理人员|安全负责人/u, /(?:已到岗|在岗|到岗|正常履职|在岗履职正常)$/u, /履职(?:较差|不好|不到位)$/u, /(?:没(?:有)?到岗|未到岗|不在岗(?:履职)?|缺岗|脱岗|没在岗|没有在岗|不在现场)$/u],
  [/班前|交底/u, /(?:交底已(?:经)?完成|交底完成|已完成交底|交底已做|已经交底|交底做了)$/u, /(?:没交底|没有交底|未交底|交底未做|未开展交底)$/u],
  [/特种作业|持证上岗/u, /(?:均持证上岗|全部持证|都持证上岗|未发现违规)$/u, /(?:无证上岗|证件过期|未持证|不符合要求)$/u],
  [/安全防护|违章作业|劳动纪律/u, /(?:正常落实|无异常|无违章作业)$/u, /(?:违反纪律|存在违章作业|未落实)$/u],
  [/环境|天气|气候/u, /(?:没有影响|不影响施工|没有影响施工)$/u, /影响(?:较小|很小)$/u, /天气恶劣$/u],
  [/施工活动|对周边|周边影响/u, /(?:影响可控|可控范围内)$/u, /影响很大$/u],
  [/上(?:一)?道工序|前道工序/u, /(?:已经验收|验收完成|验收通过|验收合格)$/u, /(?:没验收|没有验收|尚未验收)$/u],
  [/材料|构件/u, /(?:已(?:经)?验收|验收完成|验收合格|验收通过)$/u, /(?:未验收|没验收|没有验收|还没验收)$/u],
  [/机械|设备/u, /(?:验收通过|验收合格)$/u, /未通知验收已投入使用$/u],
  [/机械|设备/u, /(?:运行正常|运转正常|无明显异常)$/u, /(?:运行异常|使用异常|违规使用)$/u],
  [/方案设计|施工工艺|强制规范|强制性标准/u, /(?:符合设计方案|符合方案要求|符合方案设计)$/u, /(?:不符合方案设计|违反强制性标准)$/u],
  [/应急|预案/u, /(?:预案已制定|有应急预案|已制定预案)$/u, /(?:无预案|没有应急预案|没有准备)$/u],
  [/监测|预警/u, /(?:按时监测|按期开展|按时开展监测)$/u, /(?:未监测|没有开展|没开展监测)$/u],
  [/整改/u, /(?:整改完成|整改完毕|完成整改|整改已完成)$/u, /(?:整改中|整改(?:还)?在?进行中|正在进行整改)$/u, /(?:没有整改|没整改|尚未整改)$/u],
];

const uncertain = /还是|或者|有没有|能否|待定|待核实|待确认|不确定|不清楚|可能|预计|暂不选|不要|(?<!类)别选|取消|不选|不能确定|还不知道|建议|计划|应当|要求(?:尽快|立即)|[吗呢？?]/u;
const order = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
const numberOf = (value: string) => /^\d+$/u.test(value) ? Number(value) : order.indexOf(value.replace('两', '二'));
const indexPattern = /第([零一二两三四五六七八九十\d]+)(?:个)?(项|题|条|行)/u;
const command = /(?:请选择|选择|选中|改为|改成|设为|勾选|切换到|选|填入|填|打勾|打开|关闭)/u;
const badPrefix = /(?:不|未|没|没有|不能|并非|不是|尚未|待|要|需|应|将|没有按|尚未完成)$/u;

function itemAnswer(i: number, clause: string, numbered: boolean) {
  const item = questions[i];
  const rule = inspectionRules[i];
  if (!item || !rule || (!numbered && !rule[0].test(clause))) return;
  if (/是否|并非|不是|尚待|不能|还需要|有待|需要|务必|请尽快|要求|未确认|未确定|并未完成/u.test(clause)) return;
  const optionNumber = clause.match(/(?:选(?:择)?|改成|改为)?第([一二两三四五六七八九十\d]+)(?:个|项|个选项)$/u);
  if (optionNumber) return item.options[numberOf(optionNumber[1]!) - 1];
  const compact = (s: string) => s.replaceAll('，', '');
  const exact = [...item.options].sort((a, b) => b.length - a.length).find(o => clause.endsWith(compact(o)));
  if (exact) {
    const left = clause.slice(0, -compact(exact).length);
    if (!badPrefix.test(left)) return exact;
  }
  for (const [j, alias] of rule.slice(1).entries()) {
    const match = clause.match(alias);
    if (match && !badPrefix.test(clause.slice(0, match.index))) return item.options[j];
  }
  return;
}

function labelVariants(key: string, form: string) {
  const label = fieldLabel(key, form).replace(/[，,]/gu, '');
  return [label, label.replace(/^是否/u, ''), ...(key === 'weatherOk' ? ['天气状况良好'] : [])];
}

function directValue(clause: string, labels: string[]) {
  for (const label of labels) {
    const rest = clause.replace(/^(?:请把|请|把|将)/u, '');
    if (rest === '打开' + label || rest === '关闭' + label) return rest.slice(0, 2);
    if (!rest.startsWith(label)) continue;
    return rest.slice(label.length).replace(/^(?:选择|设为|改成|改为|勾选|切换到|填入|选|填|为|是(?=.))/u, '');
  }
  return undefined;
}

export function voiceSelections(fields: Record<string, z.ZodType>, form: string, source: string) {
  const values = new Map<string, string | boolean | null>();
  const descriptions = new Map<string, string>();
  const add = (id: string, value: string | boolean, label: string) => {
    values.set(id, values.has(id) && values.get(id) !== value ? null : value);
    descriptions.set(id, label);
  };
  const choices = Object.entries(fields).flatMap(([key, schema]) => {
    const type = schema instanceof z.ZodOptional ? schema.unwrap() : schema;
    return type instanceof z.ZodEnum || type instanceof z.ZodBoolean ? [{ key, type }] : [];
  });
  const evidence = new Map<string, unknown>();
  const clauses = source.replace(/\s+/gu, '').replace(/未通知验收[，,]已投入使用/gu, '未通知验收已投入使用')
    .replace(/天气状况良好[，,]不影响施工/gu, '天气状况良好不影响施工')
    .replace(/(?<!选|选择|改为|改成)(第[零一二两三四五六七八九十\d]+个?[项条题行])[，,:：]/gu, '$1')
    .replace(/(?<!选|选择|改为|改成|第|不要|不要把|取消|别)(?=第[零一二两三四五六七八九十\d]+个?[题条行项])/gu, '；')
    .split(/[，,。；;！、]/u).filter(Boolean);
  let commandsOnly = clauses.length > 0;
  for (const clause of clauses) {
    if (uncertain.test(clause)) { commandsOnly = false; continue; }
    const indexed = clause.match(indexPattern);
    const index = indexed ? numberOf(indexed[1]!) - 1 : -1;
    let answered = false;
    if (fields.inspectionItems && indexed?.[2] !== '行') {
      const rest = indexed ? clause.slice(indexed.index! + indexed[0].length) : clause;
      for (let i = 0; i < questions.length; i++) {
        if (indexed && index !== i) continue;
        const value = itemAnswer(i, rest, !!indexed);
        if (value) {
          add('item' + i, value, '第' + (i + 1) + '项：' + value);
          answered = true;
        }
      }
    } else if (form === 'review.company_qualification' && indexed?.[2] === '行' && index >= 0 && index < 20) {
      const result = clause.slice(indexed.index! + indexed[0].length).replace(/^(?:审查)?(?:结果)?(?:选择|选|填|改为|为)?/u, '');
      const option = REVIEW_ITEM_RESULT_OPTIONS.find(o => o.label === result);
      if (option) {
        add('row' + (index + 1), option.value, '第' + (index + 1) + '行：' + result);
        answered = true;
      }
    }
    for (const { key, type } of choices) {
      const labels = labelVariants(key, form);
      const direct = directValue(clause, labels);
      if (type instanceof z.ZodBoolean) {
        const value = direct && /^(?:是|否|打开|关闭|开启|关|开|是的|打勾)$/u.test(direct)
          ? /^(?:是|是的|打开|开启|开|打勾)$/u.test(direct) : undefined;
        if (value !== undefined) {
          add(key, value, labels[0] + '：' + (value ? '是' : '否'));
          answered = true;
        } else if (key !== 'weatherOk' && !/是否|待定|并非|不是/u.test(clause)) {
          if (key !== 'replyRequired' && /需要|应当|(?<!设计)要求|必须|应该|务必|请尽快|即将|将要/u.test(clause)) continue;
          for (const flag of [true, false]) {
            if (hasVoiceSource(key, flag, clause)) add(key, flag, labels[0] + '：' + (flag ? '是' : '否'));
          }
        }
      } else {
        const selected = direct ?? clause.replace(/^(?:请选择|选择|改为|选)/u, '');
        const position = /^第([一二两三四五六七八九十\d]+)(?:个|项|个选项)$/u.exec(selected);
        for (const [index, option] of type.options.entries()) {
          const label = fieldText(key, option, form);
          const short = label.replace(/^验收/u, '');
          // 自然描述仍由模型区分验收对象，保留逐句核验依据，冲突时不回填。
          if (['result', 'acceptanceResult', 'conclusion'].includes(key) &&
              !/是否|待定|并非|不是/u.test(clause) && hasVoiceSource(key, option, clause)) {
            evidence.set(key, evidence.has(key) && evidence.get(key) !== option ? null : option);
          }
          const category = key === 'category' && label.endsWith('类') &&
            clause.replace(/^(?:本次|此次)?(?:检查|会议|专题会议)?(?:属于|为|是)/u, '') === label;
          const matches = selected === label || selected === short ||
            (key === 'category' && selected === label.replace(/类$/u, '')) ||
            (position && numberOf(position[1]!) === index + 1);
          if (category || (matches && (direct !== undefined || clause === label || command.test(clause)))) {
            add(key, String(option), labels[0] + '：' + label);
            answered = true;
          }
        }
      }
    }
    if (!answered || (!indexed && !command.test(clause))) commandsOnly = false;
  }
  const content: Record<string, unknown> = {};
  const rows: Record<string, string> = {};
  const summaries: string[] = [];
  for (const [key, value] of values) {
    if (evidence.has(key) && evidence.get(key) !== value) {
      evidence.set(key, null);
      continue;
    }
    evidence.set(key, value);
    if (value === null) continue;
    summaries.push(descriptions.get(key)!);
    if (key.startsWith('row')) rows[key.slice(3)] = String(value);
    else if (!key.startsWith('item')) content[key] = value;
  }
  const items = questions.map((_, i) => values.get('item' + i) ?? null);
  if (items.some(Boolean)) content.inspectionItems = items;
  return {
    content, commandsOnly, evidence, summary: summaries.join('；'),
    extra: Object.keys(rows).length ? { rowChoices: rows } : {},
  };
}
