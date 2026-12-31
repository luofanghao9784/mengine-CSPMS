// 口述里的数字可能同时指项目编号、期数和金额。逐项核对数字前的业务含义，禁止横向抄填。
const moneyLabels: Record<string, RegExp> = {
  totalInvestment: /总投资|投资总额/u,
  contractAmount: /合同(?:总)?(?:金额|价款|造价|价|额)|签约金额/u,
  declaredValue: /申报产值|报送产值/u,
  supervisorApprovedValue: /监理(?:单位)?(?:审核|审定|核准|核定)/u,
  auditApprovedValue: /(?<!业主)审计(?:单位)?(?:审核|审定|核定)/u,
  ownerAuditValue: /业主(?:单位)?(?:审计|审核|审定|核定)/u,
  payableAmount: /应付|应支付|应拨付/u,
  actualPaidAmount: /实付|已付|已支付|实际(?:本期)?(?:支付|付款|拨付)|实收|到账/u,
  paymentRatio: /%|支付比|付款比|支付至/u,
  amount: /金额|费用|造价|节约|节省|增减/u,
  claimAmount: /索赔/u,
  approvedAmount: /批复金额|核准金额|批准金额|同意支付|核定金额/u,
  confirmedPrice: /单价|价格|询价|报价|定价/u,
};

export const amountKeys = new Set(Object.keys(moneyLabels));

const digits = '零一二三四五六七八九';
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000, 亿: 100000000 };

// 只核对明确的读数，不猜测“一万二”等省略单位的说法。
export function spokenNumber(raw: string): number {
  const normalized = raw.replace(/[两〇]/gu, c => c === '两' ? '二' : '零');
  const numeric = /^(\d+(?:\.\d+)?)([十百千万亿]?)$/u.exec(normalized);
  if (numeric) return Number(numeric[1]) * (units[numeric[2]!] ?? 1);
  if (/[百千万亿][一二三四五六七八九]$/u.test(normalized)) return NaN;
  let total = 0;
  let group = 0;
  let digit = 0;
  for (const char of normalized) {
    const unit = units[char];
    if (!unit) {
      const next = digits.indexOf(char);
      if (next < 0) return NaN;
      digit = digit * 10 + next;
    } else if (unit < 10000) {
      group += (digit || 1) * unit;
      digit = 0;
    } else {
      total += (group + digit) * unit;
      group = 0;
      digit = 0;
    }
  }
  return total + group + digit;
}

function groundedAmount(key: string, amount: number, original: string) {
  const text = original.replace(/百分之/gu, '%').replace(/\s+/gu, '').replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/gu, '');
  const numbers = /[负+-]?(?:\d+(?:\.\d+)?[十百千万亿]?|[零〇一二两三四五六七八九十百千万亿]+)/gu;
  let start = 0;
  for (const item of text.matchAll(numbers)) {
    const prefix = text.slice(start, item.index).split(/[,，。；;]/u).pop() ?? '';
    start = item.index + item[0].length;
    if (!moneyLabels[key]?.test(prefix)) continue;
    if (key !== 'paymentRatio' && (text.startsWith('%', start) || prefix.includes('%'))) continue;
    if (spokenNumber(item[0]) === amount) return true;
  }
  return false;
}

const sourceCues: Record<string, RegExp> = {
  annualInspectionUntil: /年检/u, nextCheckDate: /复检|下次检查|下次检验/u, exitDate: /退场|离场/u,
  entryDate: /进场|入场/u, acceptanceDate: /验收/u, replyDate: /回复日期|回复时间|已回复|已答复|收到回复/u,
  sentAt: /送检|送样/u, sampledAt: /取样|采样/u, reportDueDate: /报告/u,
  reminderTime: /提醒|闹钟/u, reminderContent: /提醒|闹钟/u,
  approvalDate: /批复日期|批准日期|批准时间|已批准|已批复|审批通过/u,
  approvedDays: /批准工期|同意延期|批复天数|批准延期|核准天数/u,
  supervisorOpinion: /监理(?:单位)?(?:的)?(?:意见|建议|认为|要求|审核意见|同意|不同意)/u,
  ownerOpinion: /业主(?:单位)?(?:的)?(?:意见|认为|同意|不同意)/u, auditOpinion: /审计意见|审计单位认为/u,
  rectificationStatus: /已整改|未整改|整改中|整改完|已完成整改|尚未整改|正在整改/u,
  replyStatus: /已(?:经)?回复|未(?:收到)?回复|没(?:有)?回复|收到回复|已答复/u,
};

// 在同一个短句中核对主题与肯定、否定含义。“要求交底”不能被当作“已经交底”。
const atWork = /到岗|在岗|到位|在场|履职/u;
const absent = /[未没不缺](?:有)?(?:到岗|在岗|到位|在场|履职)|缺岗|离岗/u;
const booleanCues: Record<string, readonly [RegExp, RegExp, RegExp]> = {
  safetyManagerPresent: [/安全员|安全管理人员|安全负责人/u, atWork, absent],
  managersPresent: [/管理人员|管理岗|管理人/u, atWork, absent],
  safetyBriefingDone: [/交底/u, /已.*交底|完成.*交底|交底.*(?:完成|已做|已进行)/u, /未.*交底|没.*交底|交底.*(?:未|没)/u],
  specialWorkerQualified: [/特种|持证上岗/u, /持证|具备资格|资格符合|资格合格/u, /无证|(?:未|没(?:有)?|不)(?:持证|具备|符合|合格)|证件过期/u],
  meetsDesign: [/设计/u, /(?:满足|符合)设计/u, /(?:[不未]|没(?:有)?)(?:满足|符合)设计/u],
  entryApproved: [/进场/u, /同意|允许|准予/u, /(?:[不未]|没(?:有)?)(?:同意|允许|准予)|禁止|拒绝/u],
  replied: [/回复|答复/u, /(?:已(?:经)?|收到)(?:回复|答复)/u, /(?:未|没|没有)(?:收到)?(?:回复|答复)/u],
  replyRequired: [/回复|答复/u, /需|要求|请/u, /无需|不需|不用|不要求/u],
  archived: [/归档/u, /已.*归档|归档完成/u, /未.*归档|没.*归档|待归档/u],
  majorQualityDefect: [/重大质量/u, /存在|有|属于|发现|发生/u, /无|未发现|没有|不存在|不属于/u],
  majorSafetyHazard: [/重大安全/u, /存在|有|属于|发现|发生/u, /无|未发现|没有|不存在|不属于/u],
};

// 因果关系可以跨逗号，但不跨句拼接天气和其他原因导致的停工。
export function weatherStatus(text: string) {
  let status: boolean | undefined;
  // 口述开关标签本身带有“不影响施工”，不能用它抵消用户随后说明的停工原因。
  const facts = text.replace(/天气状况良好(?:[，,]?不影响施工)?(?:选择|改为|改成|设为|选|填)?(是|否|开启|打开|关闭)(?=[，,。；;！\s]|$)/gu,
    (_, answer: string) => /^(否|关闭)$/u.test(answer) ? '天气影响施工；' : '天气不影响施工；');
  for (const line of facts.split(/[。！？；;\n]/u)) {
    if (!/天气|雨|雪|风|晴|气候|高温|低温/u.test(line) || /是否|待核实|待确认|不确定|预计|可能/u.test(line)) continue;
    const normal = /不受影响|未受影响|未受.{0,8}影响|不受.{0,8}影响|没有影响|无影响|不影响|未影响|正常施工|施工正常|(?:没有|没|未)停工/u.test(line);
    const impacted = /(?<!未|没|没有)(?:停工|暂停)|无法施工|不能施工|不宜施工|没法(?:干|施工)|(?<!不|未|没有)影响施工/u.test(line);
    if (normal && impacted) return undefined;
    if (!impacted && !normal && !/天气良好|适宜施工|天气状况良好/u.test(line)) continue;
    const weatherOk = !impacted;
    if (status !== undefined && status !== weatherOk) return undefined;
    status = weatherOk;
  }
  return status;
}

// 仅提取说清楚的时刻。连续时段如“下午两点到四点”沿用前一个时段的上下午。
export function spokenClocks(text: string) {
  return clockReadings(text).flatMap(item => item.value ? [item.value] : []);
}

export function clockReadings(text: string) {
  const clocks: { raw: string; index: number; value?: string }[] = [];
  const pattern = /(?<!\d)(凌晨|早上|上午|中午|下午|傍晚|晚上|早|晚)?([零〇一二两三四五六七八九十\d]{1,3})(?:[：:](\d{2})(?!\d)|[点时](半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}分?)?)(?![.\d米吨万])/gu;
  let last = 0;
  let period: string | undefined;
  for (const match of text.matchAll(pattern)) {
    period = match[1] ?? (/^\s*(?:到|至|—|-)\s*$/u.test(text.slice(last, match.index)) ? period : undefined);
    last = match.index + match[0].length;
    let hour = spokenNumber(match[2]!);
    if (period && ['下午', '傍晚', '晚上', '晚'].includes(period) && hour >= 1 && hour < 12) hour += 12;
    if (period === '中午' && hour >= 1 && hour <= 3) hour += 12;
    if (period === '凌晨' && hour === 12) hour = 0;
    const suffix = match[3] ?? match[4] ?? '0';
    const minute = suffix === '半' ? 30 : suffix === '一刻' ? 15 : suffix === '三刻' ? 45 : spokenNumber(suffix.replace(/分$/u, ''));
    const value = hour < 24 && minute < 60 ? String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') : undefined;
    clocks.push({ raw: match[0], index: match.index, value });
  }
  return clocks;
}

export function spokenDeadlines(text: string) {
  return text.match(/(?:今[日天]|明[日天]|当[天日]|后天)?(?:下班|收工|开工|复工|进场|离场)之?前/gu) ?? [];
}

function groundedBoolean(key: string, value: boolean, text: string) {
  if (key === 'weatherOk') return weatherStatus(text) === value;
  const cues = booleanCues[key];
  if (!cues) return false;
  const [topic, positive, negative] = cues;
  let found = false;
  for (const clause of text.split(/[，,。；;！？\n]/u)) {
    if (!topic.test(clause) || /是否|待核实|待确认|不确定|尚不清楚/u.test(clause)) continue;
    const denied = negative.test(clause);
    if (!denied && !positive.test(clause)) continue;
    if (denied === value) return false;
    found = true;
  }
  return found;
}

// 允许“三号楼、两处”写成“3号楼、2处”，但不能增加、遗漏或更换带单位的读数。
function readings(text: string) {
  const normalized = text.replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/gu, '');
  return [...normalized.matchAll(/(\d+(?:\.\d+)?[十百千万亿]?|[零〇一二两三四五六七八九十百千万亿]+)\s*(?:个(?=小时))?(元|号楼|处(?!理|置|罚)|小时|分钟)/gu)]
    .map(match => ({ value: spokenNumber(match[1]!), unit: match[2] }));
}

/** 润色不能把未办事项写成既成事实，也不能改变明确的业务判断。 */
export function consistentPolish(source: string, polished: string): boolean {
  if (spokenClocks(source).join(',') !== spokenClocks(polished).join(',')) return false;
  const deadlines = (text: string) => spokenDeadlines(text).join(',').replace(/([今明当])天/gu, '$1日').replace(/之前/gu, '前');
  if (deadlines(source) !== deadlines(polished)) return false;
  const weather = weatherStatus(source);
  if (weather !== undefined && weatherStatus(polished) === !weather) return false;
  for (const key of Object.keys(booleanCues)) {
    if ((groundedBoolean(key, false, source) && groundedBoolean(key, true, polished)) ||
      (groundedBoolean(key, true, source) && groundedBoolean(key, false, polished))) return false;
  }
  const completed = [
    /已(?:经)?(?:完成|落实)?整改|整改(?:已)?(?:完毕|完成|到位)/u,
    /(?:未|没有|拒绝)(?:按要求)?(?:进行|完成|落实)?整改|整改不到位/u,
    /验收(?:已)?(?:通过|合格)|(?<!未|不|没有)通过验收/u,
    /已(?:经)?(?:恢复施工|复工)|(?<!未)恢复正常施工/u,
    /(?:已|确认)(?:完成)?复查|复查合格/u,
  ];
  if (completed.some(pattern => pattern.test(polished) && !pattern.test(source))) return false;
  const original = readings(source);
  const current = readings(polished);
  return original.length === current.length &&
    original.every(({ value, unit }, i) => value === current[i]?.value && unit === current[i]?.unit);
}

const literalFields = new Set(['number', 'inspectionUnit', 'applicantUnit', 'responsibleUnit', 'constructionUnit',
  'organizer', 'checkUnit', 'issuer', 'recipient', 'cc', 'contractor', 'siteContractor', 'requestUnit',
  'visaParty', 'claimUnit', 'ownerUnit', 'installUnit', 'agency', 'manufacturer', 'department', 'unit']);

/** 对容易误填的结论、款项和日期做原文核对，无法确定时返回空白给用户填写。 */
export function hasVoiceSource(key: string, value: unknown, text: string): boolean {
  if (typeof value === 'boolean') return groundedBoolean(key, value, text);
  if (amountKeys.has(key)) return groundedAmount(key, Number(value), text);
  if (sourceCues[key] && !sourceCues[key].test(text)) return false;
  if (typeof value !== 'string') return true;
  if (/未(?:明确|具体)?(?:提及|提供|说明|提到|给出)|^(?:未知|待补充|暂无信息|null|undefined|N\/A)[。.]?$/iu.test(value)) return false;
  if (/^(?:无|没有|暂无|无异常|无问题)[。.]?$/u.test(value) && !/无|没有|未发现|未见/u.test(text)) return false;
  if (literalFields.has(key)) return value.split(/[、,，\s]+/u).every(item => text.includes(item));
  if (key === 'result' || key === 'acceptanceResult') {
    const negative = /(?:不|没能|没有|未能|未)(?:予|能)?(?:通过|合格)|验收失败/u.test(text);
    if (value === 'fail') return negative;
    if (value === 'pass') return !negative && /通过|合格/u.test(text);
  }
  if (key === 'conclusion') {
    const rejected = /(?:[不未]|没(?:有)?)(?:同意|允许)进场|禁止进场|拒绝进场/u.test(text);
    if (value === 'approved') return !rejected && /同意进场|允许进场|准予进场/u.test(text);
    if (value === 'rejected') return rejected;
    return /审核结论|审查结论|审核通过|审查通过|未通过|不同意|同意|驳回/u.test(text);
  }
  return true;
}
